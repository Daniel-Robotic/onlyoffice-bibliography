import { cloneState } from '../document/defaults';
import {
  CITATION_TAG_PREFIX,
  LIST_TAG,
  type Citation,
  type GroupWrite,
  type ListWrite,
  type Snapshot,
  type Source,
  type WritePlan,
} from '../document/model';
import { renderBibliography, runsToText } from '../styles/render';
import type { Profile } from '../styles/profile';
import { formatGroup } from './groups';
import { resolveOrder } from './order';

function effectiveProfile(state: Snapshot['state']): Profile {
  return { ...state.styleSnapshot.profile, mode: state.styleSnapshot.mode };
}

export function listParagraphsForOrder(
  snapshot: Snapshot,
  profile: Profile,
  order = resolveOrder(snapshot),
): { paragraphs: import('../styles/profile').TextRun[][]; heading: string } {
  const state = snapshot.state;
  const heading = (state.bibliography.heading || '').trim();
  const entries = renderBibliography(order, profile);
  const paragraphs: import('../styles/profile').TextRun[][] = [];
  // Заголовок — отдельный абзац внутри управляемого блока (если задан).
  if (heading) paragraphs.push([{ text: heading, bold: true }]);
  for (const entry of entries) {
    paragraphs.push(entry.length ? entry : [{ text: '' }]);
  }
  return { paragraphs, heading };
}

export interface PlanUpdateOptions {
  /** Создать список, если его ещё нет (у курсора). */
  createList?: boolean;
  /** Переместить существующий список к курсору. */
  moveList?: boolean;
}

/**
 * Собирает план обновления всех групп цитирования и единого списка литературы.
 * Тексты пересчитываются по документному порядку групп и настройкам списка.
 */
export function planUpdate(snapshot: Snapshot, options: PlanUpdateOptions = {}): WritePlan {
  const state = cloneState(snapshot.state);
  state.revision = snapshot.revision + 1;
  const profile = effectiveProfile(state);
  state.styleSnapshot.profile.mode = state.styleSnapshot.mode;
  const order = resolveOrder(snapshot);
  const citationById = new Map<string, Citation>();
  for (const c of state.citations) citationById.set(c.id, c);

  const groupWrites: GroupWrite[] = [];
  const expectedGroupTexts: Record<string, string> = {};

  for (const group of snapshot.groups) {
    if (!group.known || group.broken || !group.citationId) continue;
    const citation = citationById.get(group.citationId);
    if (!citation) continue;
    const runs = formatGroup(citation, order, profile);
    const text = runsToText(runs);
    const newTag = `${CITATION_TAG_PREFIX}${group.citationId}`;
    const needsTagFix = group.tag !== newTag;
    const needsText = group.text === undefined || group.text !== text || group.copied === true || needsTagFix;
    if (!needsText && !needsTagFix) continue;
    groupWrites.push({
      kind: 'update',
      citationId: group.citationId,
      internalId: group.internalId,
      oldTag: group.tag,
      newTag,
      occurrence: group.occurrence,
      runs,
    });
    expectedGroupTexts[group.citationId] = text;
  }

  // Удаляем из состояния группы, которых больше нет в документе (например, удалены вручную).
  const presentCitationIds = new Set<string>();
  for (const g of snapshot.groups) {
    if (g.known && g.citationId) presentCitationIds.add(g.citationId);
  }
  state.citations = state.citations.filter((c) => presentCitationIds.has(c.id));

  let listWrite: ListWrite | undefined;
  const listControl = snapshot.listControls[0];
  if (listControl) {
    if (options.moveList) {
      const { paragraphs } = listParagraphsForOrder(snapshot, profile, order);
      listWrite = {
        action: 'move',
        tag: listControl.tag || LIST_TAG,
        internalId: listControl.internalId,
        heading: state.bibliography.heading,
        paragraphs,
        paragraphFormat: state.bibliography.paragraph,
      };
    } else {
      const { paragraphs } = listParagraphsForOrder(snapshot, profile, order);
      listWrite = {
        action: 'update',
        tag: listControl.tag || LIST_TAG,
        internalId: listControl.internalId,
        heading: state.bibliography.heading,
        paragraphs,
        paragraphFormat: state.bibliography.paragraph,
      };
    }
  } else if (options.createList) {
    const { paragraphs } = listParagraphsForOrder(snapshot, profile, order);
    listWrite = {
      action: 'create',
      tag: LIST_TAG,
      heading: state.bibliography.heading,
      paragraphs,
      paragraphFormat: state.bibliography.paragraph,
    };
  }

  return {
    expectedRevision: snapshot.revision,
    documentId: state.documentId,
    state,
    kind: 'update',
    groupWrites,
    listWrite: listWrite || null,
    expectedGroupTexts,
    groupsExpected: snapshot.groups
      .filter((g) => g.known && g.citationId && !g.broken)
      .map((g) => ({
        citationId: g.citationId as string,
        tag: `${CITATION_TAG_PREFIX}${g.citationId}`,
        internalId: g.internalId,
      })),
  };
}

/**
 * План вставки новой группы цитирования (в позицию курсора) с обновлением списка.
 * Новые источники должны уже быть добавлены в state, а citation — в state.citations.
 */
export function planInsertCitationGroup(
  snapshot: Snapshot,
  citation: Citation,
  options: { createList?: boolean; updateList?: boolean } = {},
): WritePlan {
  const base = planUpdate(snapshot, { createList: options.createList });
  const state = base.state;
  if (!state.citations.some((c) => c.id === citation.id)) {
    state.citations.push(JSON.parse(JSON.stringify(citation)));
  }
  const profile = effectiveProfile(state);
  const order = resolveOrder({ ...snapshot, state });
  const runs = formatGroup(citation, order, profile);
  const text = runsToText(runs);
  const tag = `${CITATION_TAG_PREFIX}${citation.id}`;
  // Удаляем возможные старые записи для этой группы из базового плана.
  const writes = base.groupWrites.filter((g) => g.citationId !== citation.id);
  writes.push({
    kind: 'insert',
    citationId: citation.id,
    newTag: tag,
    runs,
  });
  const expected = { ...(base.expectedGroupTexts || {}), [citation.id]: text };
  if (options.updateList !== false && base.listWrite) {
    const { paragraphs } = listParagraphsForOrder({ ...snapshot, state }, profile, order);
    base.listWrite = { ...base.listWrite, paragraphs };
  }
  return {
    ...base,
    state,
    kind: 'insertCitation',
    groupWrites: writes,
    expectedGroupTexts: expected,
    groupsExpected: [
      ...(base.groupsExpected || []),
      { citationId: citation.id, tag, internalId: undefined as unknown as string },
    ],
  };
}

/**
 * План редактирования существующей группы (состав, страницы, удаление).
 * Если группа становится пустой — она удаляется из документа (подтверждение делает UI).
 */
export function planEditCitationGroup(
  snapshot: Snapshot,
  citationId: string,
  updated: Citation | null,
): WritePlan {
  const base = planUpdate(snapshot);
  const state = base.state;
  if (updated && updated.items.length > 0) {
    const idx = state.citations.findIndex((c) => c.id === citationId);
    if (idx >= 0) state.citations[idx] = JSON.parse(JSON.stringify(updated));
    else state.citations.push(JSON.parse(JSON.stringify(updated)));
    // Пересчитать порядок и тексты после изменения состава.
    const profile = effectiveProfile(state);
    const order = resolveOrder({ ...snapshot, state });
    const targetGroup = snapshot.groups.find((g) => g.citationId === citationId);
    const runs = formatGroup(updated, order, profile);
    const text = runsToText(runs);
    const filter = base.groupWrites.filter((g) => g.citationId !== citationId);
    if (targetGroup) {
      filter.push({
        kind: 'update',
        citationId,
        internalId: targetGroup.internalId,
        oldTag: targetGroup.tag,
        newTag: `${CITATION_TAG_PREFIX}${citationId}`,
        occurrence: targetGroup.occurrence,
        runs,
      });
    }
    if (base.listWrite) {
      const { paragraphs } = listParagraphsForOrder({ ...snapshot, state }, profile, order);
      base.listWrite = { ...base.listWrite, paragraphs };
    }
    return {
      ...base,
      state,
      kind: 'editCitation',
      groupWrites: filter,
      expectedGroupTexts: { ...(base.expectedGroupTexts || {}), [citationId]: text },
    };
  }
  // Удаление группы.
  state.citations = state.citations.filter((c) => c.id !== citationId);
  const targetGroup = snapshot.groups.find((g) => g.citationId === citationId);
  const writes = base.groupWrites.filter((g) => g.citationId !== citationId);
  if (targetGroup) {
    writes.push({
      kind: 'remove',
      citationId,
      internalId: targetGroup.internalId,
      oldTag: targetGroup.tag,
      occurrence: targetGroup.occurrence,
    });
  }
  const profile = effectiveProfile(state);
  const order = resolveOrder({ ...snapshot, state });
  if (base.listWrite) {
    const { paragraphs } = listParagraphsForOrder({ ...snapshot, state }, profile, order);
    base.listWrite = { ...base.listWrite, paragraphs };
  }
  const expected = { ...(base.expectedGroupTexts || {}) };
  delete expected[citationId];
  return {
    ...base,
    state,
    kind: 'editCitation',
    groupWrites: writes,
    expectedGroupTexts: expected,
  };
}

export { LIST_TAG };

export type { Source };
