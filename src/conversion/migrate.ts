import { cloneState } from '../document/defaults';
import {
  CITATION_TAG_PREFIX,
  LIST_TAG,
  type Citation,
  type CitationItem,
  type DocumentState,
  type GroupWrite,
  type ListWrite,
  type LocatorType,
  type Snapshot,
  type Source,
  type WritePlan,
} from '../document/model';
import {
  candidateFreeText,
  candidateToFreeSource,
  candidateToSource,
  type Candidate,
} from '../import/parse';
import { formatGroup } from '../citations/groups';
import { resolveOrder } from '../citations/order';
import { renderBibliography, runsToText } from '../styles/render';
import type { Profile } from '../styles/profile';

export interface MigrationOptions {
  /** Индексы абзацев старого списка (в порядке snapshot.paragraphTexts). */
  oldListParagraphIndexes?: number[];
  /** Пользователь подтвердил работу в отдельной копии. */
  confirmedCopy?: boolean;
  /** Разрешить пропуски в нумерации (по явному решению автора). */
  allowNumberingGaps?: boolean;
  /** Явно исключить ручные фрагменты из преобразования (по id или тексту). */
  excludeManualTexts?: string[];
}

export interface MigrationEntryPreview {
  candidateId: string;
  oldNumber: number;
  mode: 'structured' | 'free';
  source: Source;
  originalText: string;
  warnings: string[];
  uncertainFields: string[];
}

export interface MigrationCitationMapping {
  id: string;
  paragraphIndex: number;
  matchIndex: number;
  oldText: string;
  context: string;
  kind: 'simple' | 'group' | 'range';
  oldNumbers: number[];
  items: CitationItem[];
  unresolvedNumbers: number[];
  citationId: string;
}

export interface MigrationIssue {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  oldNumber?: number;
  mappingId?: string;
  candidateId?: string;
}

export interface MigrationPreview {
  ok: boolean;
  entries: MigrationEntryPreview[];
  oldNumberToSourceId: Record<number, string>;
  citations: MigrationCitationMapping[];
  issues: MigrationIssue[];
  nextState: DocumentState;
  plan: WritePlan | null;
  oldListParagraphIndexes: number[];
  includeAllEntries: boolean;
}

const LOCATOR_WORDS: Record<string, LocatorType> = {
  'с': 'page',
  'с.': 'page',
  'гл': 'chapter',
  'гл.': 'chapter',
  'т': 'volume',
  'т.': 'volume',
  'разд': 'section',
  'разд.': 'section',
  'п': 'paragraph',
  'п.': 'paragraph',
  'ст': 'page',
  'ст.': 'page',
};

function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function normalizeRangeDashes(s: string): string {
  return s.replace(/(\d)\s*[–—-]\s*(\d)/g, '$1–$2');
}

interface ParsedCitationToken {
  numbers: CitationItem[];
  unresolved: number[];
  kind: 'simple' | 'group' | 'range';
}

function parseCitationInner(inner: string): { items: { oldNumber: number; locator?: string; locatorType?: LocatorType }[]; kind: 'simple' | 'group' | 'range' } | null {
  const text = inner.trim();
  if (!text) return null;
  // Разрешённые символы: цифры, пробелы, запятые, точки с запятой, тире и сокращения локаторов.
  if (/[A-Za-zА-Яа-яЁё]/.test(text.replace(/(?:с|гл|т|разд|п|ст)\./gi, ''))) return null;
  if (/[=<>+*/^[\]{}()]/.test(text)) return null;

  const parts = text.split(';').map((x) => x.trim()).filter(Boolean);
  const result: { oldNumber: number; locator?: string; locatorType?: LocatorType }[] = [];
  let kind: 'simple' | 'group' | 'range' = 'simple';
  if (parts.length > 1) kind = 'group';

  for (const part of parts) {
    // «1, с. 25–30»
    const loc = /^(\d{1,4})\s*,\s*(с|гл|т|разд|п|ст)\.\s*(.+)$/i.exec(part);
    if (loc) {
      kind = kind === 'simple' ? 'group' : kind;
      const type = LOCATOR_WORDS[loc[2].toLowerCase()] || 'page';
      result.push({ oldNumber: Number(loc[1]), locator: normalizeRangeDashes(loc[3].trim()), locatorType: type });
      continue;
    }
    // Диапазон «7–12»
    const range = /^(\d{1,4})\s*[–—-]\s*(\d{1,4})$/.exec(part);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (a <= 0 || b < a || b - a > 500) return null;
      kind = 'range';
      for (let n = a; n <= b; n++) result.push({ oldNumber: n });
      continue;
    }
    // Перечисление «2, 5»
    if (/^\d{1,4}(?:\s*,\s*\d{1,4})*$/.test(part)) {
      const nums = part.split(',').map((x) => Number(x.trim()));
      if (nums.length > 1) kind = kind === 'simple' ? 'group' : kind;
      for (const n of nums) result.push({ oldNumber: n });
      continue;
    }
    // «2, с. 25, 3» — неоднозначная смесь; отклоняем как нечисловую ссылку.
    return null;
  }
  if (!result.length) return null;
  return { items: result, kind };
}

function maskRanges(text: string, patterns: RegExp[]): [number, number][] {
  const ranges: [number, number][] = [];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}

function sourceForMigrationEntry(candidate: Candidate, oldNumber: number): Source {
  // Частично распознанные записи без заглавия/обозначения сохраняются как свободные.
  let source: Source;
  const looksStructured =
    candidate.mode === 'structured' &&
    Boolean(candidate.fields.title || candidate.fields.designation) &&
    candidate.type !== 'electronicDocument';
  if (looksStructured) {
    source = candidateToSource(candidate);
    if (source.mode === 'free') {
      // candidateToSource сам перевёл в free при нехватке обязательных полей
    }
  } else {
    source = candidateToFreeSource(candidate);
    if (candidate.fields.language) source.fields.language = candidate.fields.language;
  }
  source.originalNumber = oldNumber;
  source.originalText = candidate.originalText || candidate.raw;
  source.provenance = {
    ...(source.provenance || {}),
    origin: 'migration',
    provider: candidate.sourceKindGuess || 'migration',
  };
  return source;
}

function syntheticSnapshot(snapshot: Snapshot, state: DocumentState, orderedGroupIds: string[]): Snapshot {
  return {
    ...snapshot,
    state,
    revision: state.revision,
    orderedGroupIds,
    pendingNormalization: false,
  };
}

function effectiveProfile(state: DocumentState): Profile {
  return { ...state.styleSnapshot.profile, mode: state.styleSnapshot.mode };
}

/**
 * Предварительный просмотр миграции старого списка и ручных числовых ссылок.
 * Ничего не изменяет в документе; при блокирующих неоднозначностях plan = null.
 */
export function previewMigration(
  snapshot: Snapshot,
  entries: Candidate[],
  options: MigrationOptions = {},
): MigrationPreview {
  const issues: MigrationIssue[] = [];
  const nextState = cloneState(snapshot.state);
  nextState.revision = snapshot.revision + 1;

  // 1. Нумерация старых записей и проверка пропусков/повторов.
  let nextAuto = 1;
  const numbered: { candidate: Candidate; oldNumber: number }[] = [];
  for (const c of entries) {
    let n = Number.isInteger(c.oldNumber) && (c.oldNumber as number) > 0 ? (c.oldNumber as number) : nextAuto;
    if (!Number.isInteger(c.oldNumber) || !(c.oldNumber as number)) n = nextAuto;
    else n = c.oldNumber as number;
    nextAuto = Math.max(nextAuto, n + 1);
    numbered.push({ candidate: c, oldNumber: n });
  }
  const numberCounts = new Map<number, number>();
  for (const e of numbered) numberCounts.set(e.oldNumber, (numberCounts.get(e.oldNumber) || 0) + 1);
  for (const [n, count] of numberCounts) {
    if (count > 1) {
      issues.push({
        code: 'duplicate_old_number',
        severity: 'error',
        oldNumber: n,
        message: `Старый номер ${n} встречается ${count} раз(а). Требуется решение автора до замены.`,
      });
    }
  }
  if (numbered.length) {
    const maxN = Math.max(...numbered.map((e) => e.oldNumber));
    const missing: number[] = [];
    for (let n = 1; n <= maxN; n++) if (!numberCounts.has(n)) missing.push(n);
    if (missing.length && !options.allowNumberingGaps) {
      issues.push({
        code: 'numbering_gap',
        severity: 'error',
        oldNumber: missing[0],
        message: `В нумерации старого списка пропущены номера: ${missing.slice(0, 20).join(', ')}${missing.length > 20 ? '…' : ''}. Замена приостановлена до решения автора.`,
      });
    } else if (missing.length) {
      issues.push({
        code: 'numbering_gap_allowed',
        severity: 'warning',
        message: `Пропуски в нумерации разрешены решением автора: ${missing.join(', ')}.`,
      });
    }
  }

  // 2. Карточки источников (частичный разбор сохраняется как свободные записи).
  const entryPreviews: MigrationEntryPreview[] = [];
  const oldNumberToSourceId: Record<number, string> = {};
  const usedIds = new Set(nextState.sources.map((s) => s.id));
  for (const { candidate, oldNumber } of numbered) {
    let source = sourceForMigrationEntry(candidate, oldNumber);
    if (usedIds.has(source.id)) {
      source = { ...source, id: `${source.id}-${oldNumber}` };
      let k = 1;
      while (usedIds.has(source.id)) source = { ...source, id: `${source.id}-${k++}` };
    }
    usedIds.add(source.id);
    nextState.sources.push(source);
    oldNumberToSourceId[oldNumber] = source.id;
    entryPreviews.push({
      candidateId: candidate.id,
      oldNumber,
      mode: source.mode,
      source,
      originalText: source.originalText || candidate.originalText || candidate.raw,
      warnings: candidate.warnings.slice(),
      uncertainFields: candidate.uncertainFields.slice(),
    });
  }
  const freeCount = entryPreviews.filter((e) => e.mode === 'free').length;
  if (freeCount > 0) {
    issues.push({
      code: 'partial_parse',
      severity: 'info',
      message: `Не разобрано по полям ${freeCount} из ${entryPreviews.length} записей; они сохранены как свободные записи без потери текста.`,
    });
  }

  // 3. Границы старого списка.
  const paragraphTexts = snapshot.paragraphTexts || [];
  let oldListParagraphIndexes: number[] = [];
  if (options.oldListParagraphIndexes?.length) {
    for (const idx of options.oldListParagraphIndexes) {
      if (Number.isInteger(idx) && idx >= 0 && idx < Math.max(paragraphTexts.length, idx + 1)) {
        oldListParagraphIndexes.push(idx);
      } else {
        issues.push({
          code: 'invalid_list_boundary',
          severity: 'error',
          message: `Индекс абзаца старого списка ${idx} вне границ документа.`,
        });
      }
    }
    oldListParagraphIndexes = Array.from(new Set(oldListParagraphIndexes)).sort((a, b) => a - b);
  } else if (paragraphTexts.length) {
    const entryNorm = new Set(entries.map((e) => collapse(e.originalText || e.raw)));
    paragraphTexts.forEach((p, idx) => {
      const norm = collapse(p.text || '');
      if (!norm) return;
      for (const en of entryNorm) {
        if (!en) continue;
        if (norm === en || norm.includes(en)) {
          oldListParagraphIndexes.push(idx);
          break;
        }
      }
    });
    oldListParagraphIndexes = Array.from(new Set(oldListParagraphIndexes));
    if (entries.length && !oldListParagraphIndexes.length) {
      issues.push({
        code: 'old_list_not_located',
        severity: 'warning',
        message: 'Границы старого списка не найдены автоматически. Выделите список или укажите абзацы перед заменой.',
      });
    }
  }
  // Если прямо перед старым списком уже стоит абзац-заголовок «Список литературы»,
  // заменяем и его: новый управляемый список создаст заголовок сам, дубль не нужен.
  if (oldListParagraphIndexes.length && !options.oldListParagraphIndexes?.length) {
    const first = oldListParagraphIndexes[0];
    if (first > 0) {
      const prevNorm = collapse(paragraphTexts[first - 1]?.text || '').toLowerCase().replace(/[.:]$/, '');
      const headingNorm = collapse(nextState.bibliography.heading || '').toLowerCase().replace(/[.:]$/, '');
      const common = new Set([
        'список литературы',
        'список использованной литературы',
        'список использованных источников',
        'литература',
        'библиография',
        'references',
        'bibliography',
      ]);
      if (prevNorm && (prevNorm === headingNorm || common.has(prevNorm))) {
        oldListParagraphIndexes.push(first - 1);
        oldListParagraphIndexes = Array.from(new Set(oldListParagraphIndexes)).sort((a, b) => a - b);
      }
    }
  }
  const oldSet = new Set(oldListParagraphIndexes);
  const listOriginalTextNorm = new Set(entries.map((e) => collapse(e.originalText || e.raw)));

  // 4. Ручные числовые ссылки вне старого списка.
  const mappings: MigrationCitationMapping[] = [];
  const newCitations: Citation[] = [];
  const exclude = new Set(options.excludeManualTexts || []);
  paragraphTexts.forEach((para, pi) => {
    if (oldSet.has(pi)) return;
    if (listOriginalTextNorm.has(collapse(para.text || ''))) return;
    let text = para.text || '';
    // Исключаем видимый текст уже управляемых content controls.
    for (const ct of para.controlTexts || []) {
      if (ct && ct.trim()) text = text.split(ct).join(' ');
    }
    const masked = maskRanges(text, [/\$[^$]*\$/g, /\\\([\s\S]*?\\\)/g, /\\\[[\s\S]*?\\\]/g]);
    const re = /\[([^\[\]]{1,120})\]/g;
    let m: RegExpExecArray | null;
    const seenOldTextCounts = new Map<string, number>();
    while ((m = re.exec(text))) {
      const oldText = m[0];
      const matchIndex = seenOldTextCounts.get(oldText) || 0;
      seenOldTextCounts.set(oldText, matchIndex + 1);
      const inMask = masked.some(([a, b]) => m!.index >= a && m!.index < b);
      const before = text.slice(Math.max(0, m.index - 8), m.index);
      const mathContext = /(?:∈|=|≤|≥|<|>|\+|-|\*|\/|\^|\\in)\s*$/.test(before);
      if (inMask || mathContext) continue; // формулы и математические интервалы не трогаем
      if (exclude.has(oldText) || exclude.has(`p${pi}:${oldText}`)) continue;
      const parsed = parseCitationInner(m[1]);
      if (!parsed) continue;
      const context = collapse(
        `${text.slice(Math.max(0, m.index - 35), m.index)}${oldText}${text.slice(m.index + oldText.length, m.index + oldText.length + 35)}`,
      );
      const unresolved: number[] = [];
      const items: CitationItem[] = [];
      for (const it of parsed.items) {
        const sourceId = oldNumberToSourceId[it.oldNumber];
        if (!sourceId) {
          unresolved.push(it.oldNumber);
          continue;
        }
        items.push({
          sourceId,
          ...(it.locator ? { locator: it.locator, locatorType: it.locatorType || 'page' } : {}),
        });
      }
      const citationId = `mig${mappings.length + 1}-${Math.floor(Math.random() * 1e9)
        .toString(36)
        .slice(0, 6)}`;
      const mapping: MigrationCitationMapping = {
        id: `map${mappings.length + 1}`,
        paragraphIndex: pi,
        matchIndex,
        oldText,
        context,
        kind: parsed.kind,
        oldNumbers: parsed.items.map((i) => i.oldNumber),
        items,
        unresolvedNumbers: unresolved,
        citationId,
      };
      mappings.push(mapping);
      if (unresolved.length) {
        issues.push({
          code: 'unresolved_citation_number',
          severity: 'error',
          mappingId: mapping.id,
          oldNumber: unresolved[0],
          message: `Ручная ссылка ${oldText} содержит номер(а) ${unresolved.join(', ')}, отсутствующие в старом списке. Сопоставьте её или явно исключите как посторонний текст.`,
        });
      } else if (items.length) {
        newCitations.push({ id: citationId, items });
      }
    }
  });

  // 5. Состояние после миграции: все перенесённые записи включаются в список.
  const existingCitations = nextState.citations.filter((c) => snapshot.groups.some((g) => g.citationId === c.id));
  nextState.citations = [...existingCitations, ...newCitations];
  const includeAllEntries = options.allowNumberingGaps !== undefined ? true : true;
  nextState.bibliography.includeMode = 'all';
  issues.push({
    code: 'migration_includes_all',
    severity: 'info',
    message: `При миграции в единый список включаются все перенесённые позиции (${entryPreviews.length}), в том числе непроцитированные.`,
  });

  const synthetic = syntheticSnapshot(snapshot, nextState, [
    ...snapshot.orderedGroupIds.filter((id) => existingCitations.some((c) => c.id === id)),
    ...newCitations.map((c) => c.id),
  ]);
  const order = resolveOrder(synthetic);
  const profile = effectiveProfile(nextState);
  const heading = (nextState.bibliography.heading || '').trim();
  const renderedEntries = renderBibliography(order, profile);
  const listParagraphs: import('../styles/profile').TextRun[][] = [];
  if (heading) listParagraphs.push([{ text: heading, bold: true }]);
  for (const entry of renderedEntries) listParagraphs.push(entry.length ? entry : [{ text: '' }]);

  const blockingErrors = issues.filter((i) => i.severity === 'error');
  const ok = blockingErrors.length === 0;

  if (!ok) {
    return {
      ok: false,
      entries: entryPreviews,
      oldNumberToSourceId,
      citations: mappings,
      issues,
      nextState,
      plan: null,
      oldListParagraphIndexes,
      includeAllEntries,
    };
  }

  // 6. План записи: заменяем старый список единым управляемым списком и ручные ссылки.
  const citationById = new Map(nextState.citations.map((c) => [c.id, c]));
  const groupWrites: GroupWrite[] = [];
  const expectedGroupTexts: Record<string, string> = {};
  const groupsExpected: { citationId: string; tag: string; internalId?: string }[] = [];

  // Существующие группы, текст которых изменился после миграции.
  for (const g of snapshot.groups) {
    if (!g.known || g.broken || !g.citationId) continue;
    const cit = citationById.get(g.citationId);
    if (!cit) continue;
    const runs = formatGroup(cit, order, profile);
    const txt = runsToText(runs);
    if (g.text === undefined || g.text !== txt) {
      groupWrites.push({
        kind: 'update',
        citationId: g.citationId,
        internalId: g.internalId,
        oldTag: g.tag,
        newTag: `${CITATION_TAG_PREFIX}${g.citationId}`,
        occurrence: g.occurrence,
        runs,
      });
      expectedGroupTexts[g.citationId] = txt;
    }
    groupsExpected.push({ citationId: g.citationId, tag: `${CITATION_TAG_PREFIX}${g.citationId}`, internalId: g.internalId });
  }

  for (const mapping of mappings) {
    if (mapping.unresolvedNumbers.length) continue;
    const cit = citationById.get(mapping.citationId);
    if (!cit) continue;
    const runs = formatGroup(cit, order, profile);
    const txt = runsToText(runs);
    const tag = `${CITATION_TAG_PREFIX}${cit.id}`;
    groupWrites.push({
      kind: 'insert',
      citationId: cit.id,
      newTag: tag,
      runs,
      replaceText: {
        paragraphIndex: mapping.paragraphIndex,
        matchIndex: mapping.matchIndex,
        oldText: mapping.oldText,
      },
    });
    expectedGroupTexts[cit.id] = txt;
    groupsExpected.push({ citationId: cit.id, tag });
  }

  const listWrite: ListWrite = {
    action: 'replace',
    tag: LIST_TAG,
    heading,
    paragraphs: listParagraphs,
    paragraphFormat: nextState.bibliography.paragraph,
    replaceParagraphIndexes: oldListParagraphIndexes.slice(),
    replaceParagraphTexts: oldListParagraphIndexes.map((idx) => snapshot.paragraphTexts?.[idx]?.text || ''),
  };

  const plan: WritePlan = {
    expectedRevision: snapshot.revision,
    documentId: nextState.documentId,
    state: nextState,
    kind: 'migration',
    groupWrites,
    listWrite,
    expectedGroupTexts,
    groupsExpected,
    guard: {
      requiresCopyConfirmation: true,
      confirmedCopy: options.confirmedCopy === true,
      reason:
        'Миграция заменяет старый список и ручные ссылки. Выполняйте её только в отдельной копии документа (сохраните копию через «Сохранить как»).',
    },
  };

  return {
    ok: true,
    entries: entryPreviews,
    oldNumberToSourceId,
    citations: mappings,
    issues,
    nextState,
    plan,
    oldListParagraphIndexes,
    includeAllEntries,
  };
}

export function describeMigrationEntry(entry: MigrationEntryPreview): string {
  const title = entry.mode === 'free' ? entry.source.free?.text || '' : entry.source.fields.title || entry.source.fields.designation || '';
  return `[${entry.oldNumber}] ${title.slice(0, 100)}`;
}
