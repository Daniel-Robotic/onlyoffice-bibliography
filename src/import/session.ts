import { cloneState, generateId } from '../document/defaults';
import type {
  Citation,
  CitationItem,
  DocumentState,
  Source,
  SourceType,
} from '../document/model';
import { cloneSource, sourceFingerprint, validateSource } from '../library/types';
import {
  compareDuplicate,
  mergeTwoSources,
  type DuplicatePair,
} from '../library/merge';
import {
  candidateToSource,
  parseCandidate,
  type Candidate,
} from './parse';
import { enrich as defaultEnrich, type ProviderOptions } from './providers';

export type DuplicateDecision = 'merge' | 'new' | 'skip';

export interface ImportEntry {
  candidate: Candidate;
  selected: boolean;
  deferred: boolean;
  savedAsFree?: boolean;
  duplicateDecision?: DuplicateDecision;
  mergeTargetId?: string;
}

export interface CandidateDuplicateMatch {
  candidateId: string;
  sourceId?: string;
  candidateId2?: string;
  strength: 'strong' | 'possible';
  reasons: string[];
}

export interface CandidateBoundaryValidation {
  ok: boolean;
  message?: string;
  start?: number;
  end?: number;
}

export function validateCandidateBoundaries(
  fullText: string,
  start: number,
  end: number,
): CandidateBoundaryValidation {
  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    return { ok: false, message: 'Границы должны быть целыми числами.' };
  }
  if (start < 0 || end > fullText.length || start >= end) {
    return { ok: false, message: 'Границы выходят за пределы текста или пусты.' };
  }
  if (!fullText.slice(start, end).trim()) {
    return { ok: false, message: 'Выделенный фрагмент не содержит текста.' };
  }
  return { ok: true, start, end };
}

export interface ApplyImportOptions {
  /** Куда сохранять: только библиотека или библиотека + вставка общей ссылки. */
  mode: 'library' | 'libraryAndCite' | 'free';
  /** Для mode='library' можно явно запросить цитирование выбранных. */
  cite?: boolean;
  state: DocumentState;
  /** Явные решения по дубликатам для кандидатов (по candidate.id). */
  duplicateDecisions?: Record<string, DuplicateDecision>;
  mergeTargets?: Record<string, string>;
  fieldChoices?: Record<string, Record<string, 'primary' | 'duplicate'>>;
  /** Если true, кандидаты с неразрешёнными дубликатами сохраняются как новые (по умолчанию false). */
  allowUnresolvedDuplicates?: boolean;
}

export interface ApplyImportResult {
  state: DocumentState;
  undoState: DocumentState;
  addedSourceIds: string[];
  mergedSourceIds: string[];
  skippedIds: string[];
  deferredIds: string[];
  unresolvedDuplicateIds: string[];
  citationId?: string;
  citation?: Citation;
  duplicateMatches: CandidateDuplicateMatch[];
}

export class DuplicateConfirmationRequiredError extends Error {
  readonly candidateIds: string[];
  constructor(ids: string[]) {
    super(`Требуется подтверждение дубликатов: ${ids.join(', ')}`);
    this.name = 'DuplicateConfirmationRequiredError';
    this.candidateIds = ids;
  }
}

export interface EnrichmentProgress {
  total: number;
  processed: number;
  currentId?: string;
  cancelled: boolean;
}

export class ImportSession {
  readonly fullText: string;
  private entries: ImportEntry[];
  private selectionOrder: string[] = [];
  private lastUndoState: DocumentState | null = null;
  private lastResult: ApplyImportResult | null = null;

  constructor(fullText: string, candidates: Candidate[], options: { selectedAll?: boolean } = {}) {
    this.fullText = fullText;
    this.entries = candidates.map((candidate) => ({
      candidate: JSON.parse(JSON.stringify(candidate)) as Candidate,
      selected: options.selectedAll !== false,
      deferred: false,
    }));
    if (options.selectedAll !== false) {
      this.selectionOrder = this.entries.map((e) => e.candidate.id);
    }
  }

  list(): Candidate[] {
    return this.entries.map((e) => JSON.parse(JSON.stringify(e.candidate)) as Candidate);
  }

  getEntry(id: string): ImportEntry | undefined {
    const e = this.entries.find((x) => x.candidate.id === id);
    return e ? (JSON.parse(JSON.stringify(e)) as ImportEntry) : undefined;
  }

  select(id: string, selected = true): void {
    const entry = this.entries.find((e) => e.candidate.id === id);
    if (!entry) return;
    if (selected && !entry.selected) {
      entry.selected = true;
      if (!this.selectionOrder.includes(id)) this.selectionOrder.push(id);
    } else if (!selected) {
      entry.selected = false;
      this.selectionOrder = this.selectionOrder.filter((x) => x !== id);
    }
  }

  selectAll(selected = true): void {
    for (const e of this.entries) e.selected = selected;
    this.selectionOrder = selected ? this.entries.map((e) => e.candidate.id) : [];
  }

  selected(): Candidate[] {
    const map = new Map(this.entries.map((e) => [e.candidate.id, e]));
    const ordered = this.selectionOrder
      .map((id) => map.get(id))
      .filter((e): e is ImportEntry => Boolean(e && e.selected && !e.deferred));
    const seen = new Set(ordered.map((e) => e.candidate.id));
    for (const e of this.entries) {
      if (e.selected && !e.deferred && !seen.has(e.candidate.id)) ordered.push(e);
    }
    return ordered.map((e) => JSON.parse(JSON.stringify(e.candidate)) as Candidate);
  }

  selectedIds(): string[] {
    return this.selected().map((c) => c.id);
  }

  setDeferred(id: string, deferred = true): void {
    const entry = this.entries.find((e) => e.candidate.id === id);
    if (entry) entry.deferred = deferred;
  }

  deferred(): Candidate[] {
    return this.entries
      .filter((e) => e.deferred)
      .map((e) => JSON.parse(JSON.stringify(e.candidate)) as Candidate);
  }

  setBoundaries(id: string, start: number, end: number): Candidate {
    const entry = this.entries.find((e) => e.candidate.id === id);
    if (!entry) throw new Error(`Кандидат ${id} не найден.`);
    const v = validateCandidateBoundaries(this.fullText, start, end);
    if (!v.ok) throw new Error(v.message || 'Некорректные границы.');
    const raw = this.fullText.slice(start, end).trim();
    const reparsed = parseCandidate(raw, start, end);
    reparsed.id = id;
    const oldEnrichment = entry.candidate.enrichment;
    const selected = entry.selected;
    const deferred = entry.deferred;
    const decision = entry.duplicateDecision;
    const mergeTargetId = entry.mergeTargetId;
    const savedAsFree = entry.savedAsFree;
    entry.candidate = { ...reparsed, ...(oldEnrichment ? { enrichment: oldEnrichment } : {}) };
    entry.selected = selected;
    entry.deferred = deferred;
    entry.duplicateDecision = decision;
    entry.mergeTargetId = mergeTargetId;
    entry.savedAsFree = savedAsFree;
    return JSON.parse(JSON.stringify(entry.candidate)) as Candidate;
  }

  updateCandidate(id: string, mutator: (candidate: Candidate) => void): Candidate {
    const entry = this.entries.find((e) => e.candidate.id === id);
    if (!entry) throw new Error(`Кандидат ${id} не найден.`);
    mutator(entry.candidate);
    return JSON.parse(JSON.stringify(entry.candidate)) as Candidate;
  }

  reparseRaw(id: string, raw: string): Candidate {
    const entry = this.entries.find((e) => e.candidate.id === id);
    if (!entry) throw new Error(`Кандидат ${id} не найден.`);
    if (!raw.trim()) throw new Error('Запись не может быть пустой.');
    const reparsed = parseCandidate(raw);
    reparsed.id = id;
    entry.candidate = reparsed;
    return JSON.parse(JSON.stringify(reparsed)) as Candidate;
  }

  /** Объединяет запись с предыдущей (перенос строки внутри записи). */
  mergeWithPrevious(id: string): Candidate | null {
    const idx = this.entries.findIndex((e) => e.candidate.id === id);
    if (idx <= 0) return null;
    const prev = this.entries[idx - 1];
    const cur = this.entries[idx];
    const mergedRaw = `${prev.candidate.raw}\n${cur.candidate.raw}`;
    const reparsed = parseCandidate(mergedRaw);
    reparsed.id = prev.candidate.id;
    prev.candidate = reparsed;
    prev.duplicateDecision = undefined;
    prev.mergeTargetId = undefined;
    this.entries.splice(idx, 1);
    this.selectionOrder = this.selectionOrder.filter((x) => x !== id);
    return JSON.parse(JSON.stringify(reparsed)) as Candidate;
  }

  /** Разделяет запись на две по позиции (относительно raw). */
  splitAt(id: string, rawOffset: number): [Candidate, Candidate] | null {
    const entry = this.entries.find((e) => e.candidate.id === id);
    if (!entry) return null;
    const raw = entry.candidate.raw;
    if (rawOffset <= 0 || rawOffset >= raw.length) throw new Error('Позиция разделения вне записи.');
    const leftRaw = raw.slice(0, rawOffset).trim();
    const rightRaw = raw.slice(rawOffset).trim();
    if (!leftRaw || !rightRaw) throw new Error('Обе части записи должны быть непустыми.');
    const left = parseCandidate(leftRaw);
    left.id = entry.candidate.id;
    const right = parseCandidate(rightRaw);
    right.id = generateId('cand-');
    entry.candidate = left;
    this.entries.splice(this.entries.indexOf(entry) + 1, 0, {
      candidate: right,
      selected: true,
      deferred: false,
    });
    if (!this.selectionOrder.includes(right.id)) this.selectionOrder.push(right.id);
    return [
      JSON.parse(JSON.stringify(left)) as Candidate,
      JSON.parse(JSON.stringify(right)) as Candidate,
    ];
  }

  setDuplicateDecision(id: string, decision: DuplicateDecision | undefined, mergeTargetId?: string): void {
    const entry = this.entries.find((e) => e.candidate.id === id);
    if (!entry) throw new Error(`Кандидат ${id} не найден.`);
    entry.duplicateDecision = decision;
    entry.mergeTargetId = mergeTargetId;
  }

  setSavedAsFree(id: string, free = true): void {
    const entry = this.entries.find((e) => e.candidate.id === id);
    if (entry) entry.savedAsFree = free;
  }

  duplicateMatches(state: DocumentState): CandidateDuplicateMatch[] {
    const matches: CandidateDuplicateMatch[] = [];
    const selectedEntries = this.entries.filter((e) => e.selected && !e.deferred);
    for (const entry of selectedEntries) {
      const cand = entry.candidate;
      if (cand.mode === 'free' && !cand.fields.title) {
        // свободная запись сравнивается по тексту
      }
      for (const src of state.sources) {
        const fakeSource = candidateToSource(cand, {
          saveAsIs: cand.mode === 'free',
          id: cand.id,
        });
        const pair = compareDuplicate(fakeSource, src);
        if (pair) {
          matches.push({
            candidateId: cand.id,
            sourceId: src.id,
            strength: pair.strength,
            reasons: pair.reasons,
          });
        }
      }
    }
    return matches;
  }

  private async enrichInternal(
    ids: string[],
    signal: AbortSignal | undefined,
    onProgress: ((p: EnrichmentProgress) => void) | undefined,
    enricher: (c: Candidate, s?: AbortSignal) => Promise<Candidate>,
  ): Promise<EnrichmentProgress> {
    const total = ids.length;
    const progress: EnrichmentProgress = { total, processed: 0, cancelled: false };
    for (const id of ids) {
      if (signal?.aborted) {
        progress.cancelled = true;
        break;
      }
      const entry = this.entries.find((e) => e.candidate.id === id);
      if (!entry) continue;
      progress.currentId = id;
      onProgress?.({ ...progress });
      try {
        const enriched = await enricher(entry.candidate, signal);
        if (signal?.aborted) {
          progress.cancelled = true;
          break;
        }
        entry.candidate = enriched;
      } catch (e) {
        if (signal?.aborted) {
          progress.cancelled = true;
          break;
        }
        entry.candidate = {
          ...entry.candidate,
          warnings: [
            ...entry.candidate.warnings,
            `Ошибка получения метаданных: ${e instanceof Error ? e.message : String(e)}`,
          ],
        };
      }
      progress.processed += 1;
      progress.currentId = undefined;
      onProgress?.({ ...progress });
    }
    progress.currentId = undefined;
    return progress;
  }

  async enrichSelected(
    signal: AbortSignal | undefined,
    onProgress?: (p: EnrichmentProgress) => void,
    options: ProviderOptions = {},
  ): Promise<EnrichmentProgress> {
    const ids = this.selectedIds();
    return this.enrichInternal(ids, signal, onProgress, (c, s) => defaultEnrich(c, s, options));
  }

  async enrichWith(
    ids: string[],
    enricher: (c: Candidate, s?: AbortSignal) => Promise<Candidate>,
    signal: AbortSignal | undefined,
    onProgress?: (p: EnrichmentProgress) => void,
  ): Promise<EnrichmentProgress> {
    return this.enrichInternal(ids, signal, onProgress, enricher);
  }

  /** Собирает новое состояние из выбранных записей, не изменяя исходное. */
  apply(options: ApplyImportOptions): ApplyImportResult {
    const undoState = cloneState(options.state);
    const state = cloneState(options.state);
    const addedSourceIds: string[] = [];
    const mergedSourceIds: string[] = [];
    const skippedIds: string[] = [];
    const unresolvedDuplicateIds: string[] = [];
    const deferredIds = this.entries.filter((e) => e.deferred).map((e) => e.candidate.id);
    const duplicateMatches = this.duplicateMatches(options.state);
    const citationItems: CitationItem[] = [];
    const cite = options.mode === 'libraryAndCite' || options.cite === true;
    const entries = this.selectedEntriesInternal(options);

    for (const entry of entries) {
      const cand = entry.candidate;
      const decision = options.duplicateDecisions?.[cand.id] ?? entry.duplicateDecision;
      const mergeTarget = options.mergeTargets?.[cand.id] ?? entry.mergeTargetId;
      let sourceId: string | null = null;

      if (decision === 'skip') {
        skippedIds.push(cand.id);
        continue;
      }

      // Поиск дубликата среди уже существующих источников состояния.
      const candidateSource = candidateToSource(cand, {
        saveAsIs:
          options.mode === 'free' ||
          entry.savedAsFree === true ||
          cand.mode === 'free',
        id: cand.id,
      });
      const matches = state.sources
        .map((src) => ({ src, pair: compareDuplicate(candidateSource, src) }))
        .filter((x): x is { src: Source; pair: DuplicatePair } => Boolean(x.pair));

      if (decision === 'merge') {
        const targetId = mergeTarget || matches[0]?.src.id;
        const target = targetId ? state.sources.find((s) => s.id === targetId) : undefined;
        if (!target) {
          unresolvedDuplicateIds.push(cand.id);
          continue;
        }
        const merged = mergeTwoSources(target, candidateSource, options.fieldChoices?.[cand.id] || {});
        state.sources = state.sources.map((s) => (s.id === target.id ? merged : s));
        mergedSourceIds.push(target.id);
        sourceId = target.id;
      } else if (matches.length > 0 && decision !== 'new' && !options.allowUnresolvedDuplicates) {
        // Не объединяем автоматически и не создаём дубль без подтверждения.
        unresolvedDuplicateIds.push(cand.id);
        continue;
      } else {
        let newId = candidateSource.id;
        if (state.sources.some((s) => s.id === newId)) newId = generateId('s');
        const newSource: Source = { ...cloneSource(candidateSource, false), id: newId };
        if (!newSource.provenance) {
          newSource.provenance = { origin: 'import', importedAt: new Date().toISOString() };
        }
        // Если запись всё же невалидна, сохраняем как свободную (без потери текста).
        if (validateSource(newSource).some((i) => i.severity === 'error')) {
          const free = candidateToSource(cand, { saveAsIs: true, id: newId });
          free.id = newId;
          state.sources.push(free);
          sourceId = newId;
        } else {
          state.sources.push(newSource);
          sourceId = newId;
        }
        addedSourceIds.push(newId);
      }

      if (cite && sourceId) {
        citationItems.push({ sourceId });
      }
    }

    let citation: Citation | undefined;
    if (cite && citationItems.length > 0) {
      citation = { id: generateId('g'), items: citationItems };
      state.citations = [...state.citations, citation];
    }

    // Ручной порядок: новые записи дописываются в конец.
    if (state.bibliography.manualOrder.length > 0) {
      state.bibliography.manualOrder = Array.from(
        new Set([...state.bibliography.manualOrder, ...addedSourceIds]),
      );
    }

    this.lastUndoState = undoState;
    const result: ApplyImportResult = {
      state,
      undoState,
      addedSourceIds,
      mergedSourceIds,
      skippedIds,
      deferredIds,
      unresolvedDuplicateIds,
      citationId: citation?.id,
      citation,
      duplicateMatches,
    };
    this.lastResult = result;
    return result;
  }

  private selectedEntriesInternal(options: ApplyImportOptions): ImportEntry[] {
    const map = new Map(this.entries.map((e) => [e.candidate.id, e]));
    const ordered = this.selectionOrder
      .map((id) => map.get(id))
      .filter((e): e is ImportEntry => Boolean(e && e.selected && !e.deferred));
    const seen = new Set(ordered.map((e) => e.candidate.id));
    for (const e of this.entries) {
      if (e.selected && !e.deferred && !seen.has(e.candidate.id)) ordered.push(e);
    }
    void options;
    return ordered;
  }

  /** Отменяет последнюю подтверждённую операцию импорта (возвращает состояние до неё). */
  rollback(): DocumentState | null {
    if (!this.lastUndoState) return null;
    this.lastResult = null;
    return cloneState(this.lastUndoState);
  }

  lastApply(): ApplyImportResult | null {
    return this.lastResult;
  }
}

export function candidateAsFree(candidate: Candidate): Candidate {
  return {
    ...candidate,
    mode: 'free',
    free: { text: candidate.free?.text || candidate.raw.replace(/^\s*\[?\d+\]?[.)]?\s+/, '') },
    fields: { ...candidate.fields },
  };
}

export function candidateTypeSuggestion(candidate: Candidate): SourceType {
  return candidate.type;
}

export { sourceFingerprint };
