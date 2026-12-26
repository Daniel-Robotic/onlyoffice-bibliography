import { cloneState } from '../document/defaults';
import type { Citation, DocumentState, Source, SourceFields } from '../document/model';
import {
  normalizeArxivId,
  normalizeDoi,
  sourceAuthors,
  sourceFingerprint,
  sourceLanguageCategory,
  sourceTitle,
  sourceYear,
} from './types';

export interface DuplicatePair {
  aId: string;
  bId: string;
  strength: 'strong' | 'possible';
  reasons: string[];
}

export interface FieldDiff {
  field: string;
  a?: unknown;
  b?: unknown;
  same: boolean;
}

function normText(s: string): string {
  return s
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(s: string): Set<string> {
  return new Set(normText(s).split(' ').filter(Boolean));
}

function titleSimilarity(a: string, b: string): number {
  const na = normText(a);
  const nb = normText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.length >= 10 && nb.length >= 10 && (na.includes(nb) || nb.includes(na))) return 0.9;
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  return inter / (ta.size + tb.size - inter);
}

function authorKeys(source: Source): string[] {
  return sourceAuthors(source)
    .map((a) => normText(a.literal || a.family || a.given || ''))
    .filter(Boolean);
}

function strongKeys(source: Source): { key: string; kind: string }[] {
  const f = source.fields || {};
  const out: { key: string; kind: string }[] = [];
  const doi = normalizeDoi(String(f.doi || ''));
  if (doi) out.push({ key: `doi:${doi.toLowerCase()}`, kind: 'DOI' });
  const edn = String(f.edn || '').trim();
  if (edn) out.push({ key: `edn:${edn.toUpperCase()}`, kind: 'EDN' });
  const arxiv = normalizeArxivId(String(f.arxiv || ''));
  if (arxiv) out.push({ key: `arxiv:${arxiv}`, kind: 'arXiv' });
  const isbn = String(f.isbn || '').replace(/[^0-9Xx]/g, '').toUpperCase();
  if (isbn.length >= 10) out.push({ key: `isbn:${isbn}`, kind: 'ISBN' });
  const cert = String(f.certificateNumber || '').trim();
  if (cert) out.push({ key: `cert:${source.type}:${cert}`, kind: 'номер свидетельства' });
  const patent = String(f.patentNumber || '').trim();
  if (patent) out.push({ key: `patent:${source.type}:${patent}`, kind: 'номер патента' });
  const docNum = String(f.documentNumber || '').trim();
  if (docNum) out.push({ key: `docnum:${source.type}:${docNum}`, kind: 'номер документа' });
  const reg = String(f.regNumber || '').trim();
  if (reg) out.push({ key: `reg:${source.type}:${reg}`, kind: 'регистрационный номер' });
  return out;
}

/** Сравнивает две карточки и объясняет, почему они могут быть дубликатами. */
export function compareDuplicate(a: Source, b: Source): DuplicatePair | null {
  const reasons: string[] = [];
  const sa = strongKeys(a);
  const sb = strongKeys(b);
  let strong = false;
  for (const ka of sa) {
    for (const kb of sb) {
      if (ka.key === kb.key) {
        strong = true;
        reasons.push(`совпадает ${ka.kind}`);
      }
    }
  }
  if (strong) return { aId: a.id, bId: b.id, strength: 'strong', reasons };

  // Свидетельство и программа (или иные разные типы) не объединяются по общему названию.
  if (a.type !== b.type) return null;

  const titleA = a.mode === 'free' ? a.free?.text || '' : sourceTitle(a);
  const titleB = b.mode === 'free' ? b.free?.text || '' : sourceTitle(b);
  const sim = titleSimilarity(titleA, titleB);
  // Свободные записи сравниваем только по полному совпадению текста, а не по отдельным словам.
  if (a.mode === 'free' || b.mode === 'free') {
    if (sim !== 1) return null;
    return { aId: a.id, bId: b.id, strength: 'possible', reasons: ['совпадает текст свободной записи'] };
  }
  if (sim < 0.78) return null;
  const yearA = sourceYear(a);
  const yearB = sourceYear(b);
  if (yearA && yearB && yearA !== yearB) return null;
  const authorsA = authorKeys(a);
  const authorsB = authorKeys(b);
  let authorOverlap = false;
  if (authorsA.length && authorsB.length) {
    authorOverlap = authorsA.some((x) => authorsB.some((y) => x === y || x.includes(y) || y.includes(x)));
    if (!authorOverlap) return null;
  }
  if (yearA && yearB) reasons.push('совпадает год');
  if (authorOverlap) reasons.push('совпадают авторы');
  if (sim === 1) reasons.push('совпадает название');
  else if (sim >= 0.78) reasons.push('близкое название');
  if (reasons.length === 0) reasons.push('близкое название');
  return { aId: a.id, bId: b.id, strength: 'possible', reasons };
}

/** Находит возможные дубликаты, но никогда не объединяет и не удаляет автоматически. */
export function findDuplicatePairs(sources: Source[]): DuplicatePair[] {
  const pairs: DuplicatePair[] = [];
  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      const pair = compareDuplicate(sources[i], sources[j]);
      if (pair) pairs.push(pair);
    }
  }
  return pairs;
}

export function findDuplicatesForSource(source: Source, existing: Source[]): DuplicatePair[] {
  const out: DuplicatePair[] = [];
  for (const other of existing) {
    if (other.id === source.id) continue;
    const pair = compareDuplicate(source, other);
    if (pair) out.push({ ...pair, aId: source.id, bId: other.id });
  }
  return out;
}

export function sourceFieldDiffs(a: Source, b: Source): FieldDiff[] {
  const keys = new Set([...Object.keys(a.fields || {}), ...Object.keys(b.fields || {})]);
  const diffs: FieldDiff[] = [];
  for (const key of Array.from(keys).sort()) {
    const va = a.fields?.[key];
    const vb = b.fields?.[key];
    const same = JSON.stringify(va ?? null) === JSON.stringify(vb ?? null);
    if (!same) diffs.push({ field: key, a: va, b: vb, same });
  }
  if (a.type !== b.type) diffs.push({ field: 'type', a: a.type, b: b.type, same: false });
  if (a.mode !== b.mode) diffs.push({ field: 'mode', a: a.mode, b: b.mode, same: false });
  return diffs;
}

function isEmptyVal(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return !v.trim();
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

/** Объединяет две карточки: выбирает значения по правилам или явным решениям. */
export function mergeTwoSources(
  primary: Source,
  duplicate: Source,
  choices: Record<string, 'primary' | 'duplicate'> = {},
): Source {
  const fields: SourceFields = { ...(primary.fields || {}) };
  const keys = new Set([...Object.keys(primary.fields || {}), ...Object.keys(duplicate.fields || {})]);
  for (const key of keys) {
    const choice = choices[key];
    const pv = primary.fields?.[key];
    const dv = duplicate.fields?.[key];
    if (choice === 'duplicate') {
      if (dv !== undefined) fields[key] = JSON.parse(JSON.stringify(dv));
    } else if (choice === 'primary') {
      if (pv !== undefined) fields[key] = JSON.parse(JSON.stringify(pv));
      else delete fields[key];
    } else if (isEmptyVal(pv) && !isEmptyVal(dv)) {
      fields[key] = JSON.parse(JSON.stringify(dv));
    }
  }
  const merged: Source = {
    ...JSON.parse(JSON.stringify(primary)),
    fields,
    type: choices.type === 'duplicate' ? duplicate.type : primary.type,
    mode: choices.mode === 'duplicate' ? duplicate.mode : primary.mode,
    extensions: {
      ...(duplicate.extensions || {}),
      ...(primary.extensions || {}),
    },
    originalText: primary.originalText || duplicate.originalText,
    marked: primary.marked || duplicate.marked,
    updatedAt: new Date().toISOString(),
  };
  if (!merged.free && duplicate.free) merged.free = JSON.parse(JSON.stringify(duplicate.free));
  else if (duplicate.free && choices.free === 'duplicate') merged.free = JSON.parse(JSON.stringify(duplicate.free));
  return merged;
}

export interface MergeResult {
  state: DocumentState;
  primaryId: string;
  duplicateId: string;
  reassignedItems: number;
  reassignedGroups: string[];
  mergedSource: Source;
  diffs: FieldDiff[];
}

/**
 * Переназначает все упоминания duplicateId на primaryId, сохраняя страницы/локаторы
 * и порядок элементов, и удаляет дублирующую карточку из библиотеки.
 */
export function mergeSourcesInState(
  state: DocumentState,
  primaryId: string,
  duplicateId: string,
  options: { choices?: Record<string, 'primary' | 'duplicate'>; fieldChoices?: Record<string, 'primary' | 'duplicate'> } = {},
): MergeResult {
  if (primaryId === duplicateId) throw new Error('Нельзя объединить карточку саму с собой.');
  const primaryIdx = state.sources.findIndex((s) => s.id === primaryId);
  const dupIdx = state.sources.findIndex((s) => s.id === duplicateId);
  if (primaryIdx < 0) throw new Error(`Основная карточка ${primaryId} не найдена.`);
  if (dupIdx < 0) throw new Error(`Дублирующая карточка ${duplicateId} не найдена.`);
  const primary = state.sources[primaryIdx];
  const duplicate = state.sources[dupIdx];
  const diffs = sourceFieldDiffs(primary, duplicate);
  const choices = { ...(options.choices || {}), ...(options.fieldChoices || {}) };
  const merged = mergeTwoSources(primary, duplicate, choices);
  const next = cloneState(state);
  next.sources = next.sources
    .filter((s) => s.id !== duplicateId)
    .map((s) => (s.id === primaryId ? merged : s));

  let reassignedItems = 0;
  const reassignedGroups: string[] = [];
  next.citations = next.citations.map((cit) => {
    let touched = false;
    const items = cit.items.map((item) => {
      if (item.sourceId === duplicateId) {
        reassignedItems += 1;
        touched = true;
        // Все остальные свойства (locatorType, locator, prefix, suffix) сохраняются.
        return { ...item, sourceId: primaryId };
      }
      return item;
    });
    if (touched) reassignedGroups.push(cit.id);
    return { ...cit, items };
  });
  next.bibliography = {
    ...next.bibliography,
    manualOrder: Array.from(
      new Set(
        next.bibliography.manualOrder.map((id) => (id === duplicateId ? primaryId : id)),
      ),
    ),
  };
  return {
    state: next,
    primaryId,
    duplicateId,
    reassignedItems,
    reassignedGroups,
    mergedSource: merged,
    diffs,
  };
}

export { sourceFingerprint, sourceLanguageCategory };
