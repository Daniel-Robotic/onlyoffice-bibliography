import type {
  Citation,
  DocumentState,
  OrderedLibrary,
  Snapshot,
  Source,
} from '../document/model';
import {
  sourceLanguageCategory,
  sourceTitle,
  sourceYear,
} from '../library/types';
import type { Profile } from '../styles/profile';
import { computeCslOrder } from '../styles/render';

function effectiveProfile(state: DocumentState): Profile {
  const snap = state.styleSnapshot;
  return { ...snap.profile, mode: snap.mode };
}

function normKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sourceSortTitle(source: Source): string {
  if (source.mode === 'free') return source.free?.sortKey || source.free?.text || source.originalText || '';
  return sourceTitle(source);
}

export function sourceFirstAuthorKey(source: Source): string {
  const authors = source.fields?.authors;
  if (Array.isArray(authors) && authors.length) {
    const a = authors[0];
    return normKey(a.literal || a.family || a.given || '');
  }
  if (source.mode === 'free') return normKey(source.free?.sortKey || source.free?.text || '');
  return normKey(sourceTitle(source));
}

function compareTitle(a: Source, b: Source): number {
  return normKey(sourceSortTitle(a)).localeCompare(normKey(sourceSortTitle(b)), 'ru');
}

function yearNumber(source: Source): number | null {
  const y = sourceYear(source);
  if (!y) return null;
  const n = Number(y);
  return Number.isFinite(n) ? n : null;
}

function languageBucket(source: Source): 'ru' | 'foreign' | 'unknown' {
  if (source.mode === 'free') {
    const lang = String(source.fields?.language || '').trim();
    if (!lang) return 'unknown';
    return sourceLanguageCategory(source);
  }
  return sourceLanguageCategory(source);
}

export function resolveOrder(snapshot: Snapshot): OrderedLibrary {
  const state = snapshot.state;
  const sources = state.sources;
  const sourcesById: Record<string, Source> = {};
  for (const s of sources) sourcesById[s.id] = s;

  const citationById = new Map<string, Citation>();
  for (const c of state.citations) citationById.set(c.id, c);

  // Порядок первого упоминания по реальному порядку групп в документе.
  const firstMentionIds: string[] = [];
  const seenCitation = new Set<string>();
  for (const cid of snapshot.orderedGroupIds) {
    if (seenCitation.has(cid)) continue;
    seenCitation.add(cid);
    const cit = citationById.get(cid);
    if (!cit) continue;
    for (const item of cit.items) {
      if (sourcesById[item.sourceId] && !firstMentionIds.includes(item.sourceId)) {
        firstMentionIds.push(item.sourceId);
      }
    }
  }
  const citedSet = new Set(firstMentionIds);

  const bib = state.bibliography;
  const includeIds: string[] = [];
  for (const src of sources) {
    if (bib.includeMode === 'cited') {
      if (citedSet.has(src.id)) includeIds.push(src.id);
    } else if (bib.includeMode === 'all') {
      includeIds.push(src.id);
    } else {
      if (citedSet.has(src.id) || src.marked) includeIds.push(src.id);
    }
  }
  const includedSet = new Set(includeIds);
  const profile = effectiveProfile(state);

  // Базовый порядок внутри одной языковой группы.
  const cslOrder = bib.sortMode === 'csl' ? computeCslOrder(includeIds.map((id) => sourcesById[id]).filter(Boolean), profile) : [];
  const cslIndex = new Map<string, number>();
  cslOrder.forEach((id, i) => cslIndex.set(id, i));
  const mentionIndex = new Map<string, number>();
  firstMentionIds.forEach((id, i) => mentionIndex.set(id, i));
  const manualIndex = new Map<string, number>();
  bib.manualOrder.forEach((id, i) => manualIndex.set(id, i));
  const includeIndex = new Map<string, number>();
  includeIds.forEach((id, i) => includeIndex.set(id, i));

  const cmpBase = (aId: string, bId: string): number => {
    const a = sourcesById[aId];
    const b = sourcesById[bId];
    if (!a || !b) return 0;
    switch (bib.sortMode) {
      case 'firstMention': {
        const am = mentionIndex.get(aId);
        const bm = mentionIndex.get(bId);
        if (am !== undefined && bm !== undefined) return am - bm;
        if (am !== undefined) return -1;
        if (bm !== undefined) return 1;
        return (
          normKey(sourceFirstAuthorKey(a) || sourceSortTitle(a)).localeCompare(
            normKey(sourceFirstAuthorKey(b) || sourceSortTitle(b)),
            'ru',
          ) ||
          compareTitle(a, b) ||
          aId.localeCompare(bId)
        );
      }
      case 'author': {
        const c = sourceFirstAuthorKey(a).localeCompare(sourceFirstAuthorKey(b), 'ru');
        return c || compareTitle(a, b) || aId.localeCompare(bId);
      }
      case 'title': {
        return compareTitle(a, b) || aId.localeCompare(bId);
      }
      case 'yearAsc':
      case 'yearDesc': {
        const ya = yearNumber(a);
        const yb = yearNumber(b);
        // Неизвестный год всегда в конце.
        if (ya === null && yb === null) return compareTitle(a, b) || aId.localeCompare(bId);
        if (ya === null) return 1;
        if (yb === null) return -1;
        const c = bib.sortMode === 'yearAsc' ? ya - yb : yb - ya;
        return c || sourceFirstAuthorKey(a).localeCompare(sourceFirstAuthorKey(b), 'ru') || compareTitle(a, b) || aId.localeCompare(bId);
      }
      case 'csl': {
        const ai = cslIndex.has(aId) ? cslIndex.get(aId)! : Number.MAX_SAFE_INTEGER;
        const bi = cslIndex.has(bId) ? cslIndex.get(bId)! : Number.MAX_SAFE_INTEGER;
        if (ai !== bi) return ai - bi;
        if (!sourcesById[aId] || !sourcesById[bId]) return 0;
        if (a.mode === 'free' && b.mode !== 'free') return 1;
        if (a.mode !== 'free' && b.mode === 'free') return -1;
        return compareTitle(a, b) || aId.localeCompare(bId);
      }
      case 'manual': {
        const ai = manualIndex.has(aId) ? manualIndex.get(aId)! : Number.MAX_SAFE_INTEGER;
        const bi = manualIndex.has(bId) ? manualIndex.get(bId)! : Number.MAX_SAFE_INTEGER;
        if (ai !== bi) return ai - bi;
        return includeIndex.get(aId)! - includeIndex.get(bId)!;
      }
      default:
        return 0;
    }
  };

  const groupOrder: ('ru' | 'foreign' | 'unknown')[] =
    bib.languageGrouping === 'ruFirst'
      ? ['ru', 'foreign', 'unknown']
      : bib.languageGrouping === 'foreignFirst'
        ? ['foreign', 'ru', 'unknown']
        : ['ru', 'foreign', 'unknown'];

  let finalOrder: string[];
  if (bib.languageGrouping === 'none') {
    finalOrder = includeIds.slice().sort(cmpBase);
  } else {
    const buckets: Record<'ru' | 'foreign' | 'unknown', string[]> = { ru: [], foreign: [], unknown: [] };
    for (const id of includeIds) {
      const src = sourcesById[id];
      if (!src) continue;
      buckets[languageBucket(src)].push(id);
    }
    finalOrder = [];
    for (const bucket of groupOrder) {
      finalOrder.push(...buckets[bucket].sort(cmpBase));
    }
  }

  // В ручном порядке новые записи дописываются в конец своей языковой группы (или всего списка).
  if (bib.sortMode === 'manual') {
    const known = new Set(bib.manualOrder);
    const leftovers = includeIds.filter((id) => !known.has(id));
    if (leftovers.length) {
      if (bib.languageGrouping === 'none') {
        finalOrder = [...bib.manualOrder.filter((id) => includedSet.has(id)), ...leftovers];
      } else {
        const buckets: Record<'ru' | 'foreign' | 'unknown', string[]> = { ru: [], foreign: [], unknown: [] };
        for (const id of includeIds) {
          const src = sourcesById[id];
          if (src) buckets[languageBucket(src)].push(id);
        }
        finalOrder = [];
        for (const bucket of groupOrder) {
          const list = buckets[bucket];
          const existing = bib.manualOrder.filter((id) => list.includes(id));
          const rest = list.filter((id) => !existing.includes(id));
          finalOrder.push(...existing, ...rest);
        }
      }
    }
  }

  // Дубликаты ID исключаются на всякий случай.
  finalOrder = Array.from(new Set(finalOrder)).filter((id) => Boolean(sourcesById[id]));
  const numbers: Record<string, number> = {};
  finalOrder.forEach((id, i) => {
    numbers[id] = i + 1;
  });

  return {
    order: finalOrder,
    numbers,
    sourcesById,
    citedIds: firstMentionIds,
    firstMentionIds,
    includedIds: finalOrder.slice(),
  };
}
