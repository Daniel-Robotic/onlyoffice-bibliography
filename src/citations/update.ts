import { cloneState } from '../document/defaults';
import {
  CITATION_TAG_PREFIX,
  LIST_TAG,
  type Citation,
  type DocumentState,
  type GroupWrite,
  type ListWrite,
  type Snapshot,
  type Source,
  type WritePlan,
} from '../document/model';
import { renderBibliography, runsToText } from '../styles/render';
import type { Profile, TextRun } from '../styles/profile';
import { formatGroup } from './groups';
import { resolveOrder } from './order';

function effectiveProfile(state: DocumentState): Profile {
  return { ...state.styleSnapshot.profile, mode: state.styleSnapshot.mode };
}

export interface PlanUpdateOptions {
  /** Создать список, если его ещё нет (у курсора). */
  createList?: boolean;
  /** Переместить существующий список к курсору. */
  moveList?: boolean;
  /** Удалить существующий список (библиотека сохраняется). */
  deleteList?: boolean;
}

export function listParagraphsForOrder(
  snapshot: Snapshot,
  profile: Profile,
  order = resolveOrder(snapshot),
): { paragraphs: TextRun[][]; heading: string } {
  const state = snapshot.state;
  const heading = (state.bibliography.heading || '').trim();
  const entries = renderBibliography(order, profile);
  const paragraphs: TextRun[][] = [];
  if (heading) paragraphs.push([{ text: heading, bold: true }]);
  for (const entry of entries) paragraphs.push(entry.length ? entry : [{ text: '' }]);
  return { paragraphs, heading };
}

function buildListWrite(
  snapshot: Snapshot,
  nextState: DocumentState,
  profile: Profile,
  order: ReturnType<typeof resolveOrder>,
  options: PlanUpdateOptions,
): ListWrite | undefined {
  const listControl = snapshot.listControls[0];
  const { paragraphs, heading } = listParagraphsForOrder({ ...snapshot, state: nextState }, profile, order);
  if (options.deleteList && listControl) {
    return {
      action: 'delete',
      tag: listControl.tag || LIST_TAG,
      internalId: listControl.internalId,
      heading,
      paragraphs: [],
      paragraphFormat: nextState.bibliography.paragraph,
    };
  }
  if (listControl) {
    return {
      action: options.moveList ? 'move' : 'update',
      tag: listControl.tag || LIST_TAG,
      internalId: listControl.internalId,
      heading,
      paragraphs,
      paragraphFormat: nextState.bibliography.paragraph,
    };
  }
  if (options.createList) {
    return {
      action: 'create',
      tag: LIST_TAG,
      heading,
      paragraphs,
      paragraphFormat: nextState.bibliography.paragraph,
    };
  }
  return undefined;
}

function buildUpdatePlan(
  snapshot: Snapshot,
  nextState: DocumentState,
  options: PlanUpdateOptions = {},
): WritePlan {
  nextState.styleSnapshot.profile.mode = nextState.styleSnapshot.mode;
  const profile = effectiveProfile(nextState);
  const order = resolveOrder({ ...snapshot, state: nextState });
  const citationById = new Map<string, Citation>();
  for (const c of nextState.citations) citationById.set(c.id, c);

  const groupWrites: GroupWrite[] = [];
  const expectedGroupTexts: Record<string, string> = {};
  const groupsExpected: { citationId: string; tag: string; internalId?: string }[] = [];

  for (const group of snapshot.groups) {
    if (!group.known || !group.citationId) continue;
    groupsExpected.push({
      citationId: group.citationId,
      tag: `${CITATION_TAG_PREFIX}${group.citationId}`,
      internalId: group.internalId,
    });
    if (group.broken) continue;
    const citation = citationById.get(group.citationId);
    if (!citation) continue;
    const runs = formatGroup(citation, order, profile);
    const text = runsToText(runs);
    const newTag = `${CITATION_TAG_PREFIX}${group.citationId}`;
    const needsTagFix = group.tag !== newTag;
    const needsText = group.text === undefined || group.text !== text || needsTagFix;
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

  // Удаляем из состояния только те группы, которые были в исходном состоянии и исчезли из документа.
  const originalIds = new Set(snapshot.state.citations.map((c) => c.id));
  const presentIds = new Set<string>();
  for (const g of snapshot.groups) {
    if (g.known && g.citationId) presentIds.add(g.citationId);
  }
  nextState.citations = nextState.citations.filter(
    (c) => presentIds.has(c.id) || !originalIds.has(c.id),
  );

  const listWrite = buildListWrite(snapshot, nextState, profile, order, options);

  return {
    expectedRevision: snapshot.revision,
    documentId: nextState.documentId,
    state: nextState,
    kind: 'update',
    groupWrites,
    listWrite: listWrite || null,
    expectedGroupTexts,
    groupsExpected,
  };
}

/**
 * Собирает план обновления всех групп цитирования и единого списка литературы.
 * Тексты пересчитываются по документному порядку групп и настройкам списка.
 */
export function planUpdate(snapshot: Snapshot, options: PlanUpdateOptions = {}): WritePlan {
  const nextState = cloneState(snapshot.state);
  nextState.revision = snapshot.revision + 1;
  return buildUpdatePlan(snapshot, nextState, options);
}

/** План записи произвольного нового состояния (например, после импорта/слияния). */
export function planFromState(
  snapshot: Snapshot,
  nextStateInput: DocumentState,
  options: PlanUpdateOptions = {},
): WritePlan {
  const nextState = cloneState(nextStateInput);
  nextState.revision = snapshot.revision + 1;
  return buildUpdatePlan(snapshot, nextState, options);
}

/** План изменения состояния библиотеки/настроек/стиля с обновлением ссылок и списка. */
export function planStateMutation(
  snapshot: Snapshot,
  mutate: (state: DocumentState) => void,
  options: PlanUpdateOptions = {},
): WritePlan {
  const nextState = cloneState(snapshot.state);
  mutate(nextState);
  nextState.revision = snapshot.revision + 1;
  return buildUpdatePlan(snapshot, nextState, options);
}

/**
 * План вставки новой группы цитирования в позицию курсора, когда состояние
 * (включая новые источники и citation) уже подготовлено в nextState.
 */
export function planInsertCitationFromState(
  snapshot: Snapshot,
  nextStateInput: DocumentState,
  citationId: string,
  options: { createList?: boolean; orderedGroupIds?: string[] } = {},
): WritePlan {
  const nextState = cloneState(nextStateInput);
  nextState.revision = snapshot.revision + 1;
  const orderedGroupIds = options.orderedGroupIds || [...snapshot.orderedGroupIds, citationId];
  const snapForPlan: Snapshot = { ...snapshot, orderedGroupIds };
  const base = buildUpdatePlan(snapForPlan, nextState, { createList: options.createList });
  const citation = nextState.citations.find((c) => c.id === citationId);
  if (!citation) throw new Error(`Группа цитирования ${citationId} отсутствует в новом состоянии.`);
  const profile = effectiveProfile(nextState);
  const order = resolveOrder({ ...snapForPlan, state: nextState });
  const runs = formatGroup(citation, order, profile);
  const text = runsToText(runs);
  const tag = `${CITATION_TAG_PREFIX}${citationId}`;
  const writes = base.groupWrites.filter((g) => g.citationId !== citationId);
  writes.push({
    kind: 'insert',
    citationId,
    newTag: tag,
    runs,
  });
  let listWrite = base.listWrite;
  if (listWrite) {
    const { paragraphs } = listParagraphsForOrder({ ...snapForPlan, state: nextState }, profile, order);
    listWrite = { ...listWrite, paragraphs };
  }
  return {
    ...base,
    state: nextState,
    kind: 'insertCitation',
    groupWrites: writes,
    listWrite: listWrite || null,
    expectedGroupTexts: { ...base.expectedGroupTexts, [citationId]: text },
    groupsExpected: [...(base.groupsExpected || []), { citationId, tag }],
  };
}

/**
 * План вставки новой группы с возможным добавлением новых источников (например, из избранного).
 */
export function planInsertCitationGroup(
  snapshot: Snapshot,
  citation: Citation,
  options: { newSources?: Source[]; createList?: boolean; orderedGroupIds?: string[] } = {},
): WritePlan {
  const nextState = cloneState(snapshot.state);
  if (options.newSources?.length) {
    for (const src of options.newSources) {
      if (!nextState.sources.some((s) => s.id === src.id)) nextState.sources.push(JSON.parse(JSON.stringify(src)));
    }
  }
  if (!nextState.citations.some((c) => c.id === citation.id)) {
    nextState.citations.push(JSON.parse(JSON.stringify(citation)));
  }
  if (nextState.bibliography.manualOrder.length > 0 && options.newSources?.length) {
    nextState.bibliography.manualOrder = Array.from(
      new Set([...nextState.bibliography.manualOrder, ...options.newSources.map((s) => s.id)]),
    );
  }
  return planInsertCitationFromState(snapshot, nextState, citation.id, { createList: options.createList, orderedGroupIds: options.orderedGroupIds });
}

/**
 * План редактирования существующей группы (состав, страницы, удаление).
 * Если группа становится пустой — она удаляется из документа.
 */
export function planEditCitationGroup(
  snapshot: Snapshot,
  citationId: string,
  updated: Citation | null,
): WritePlan {
  const nextState = cloneState(snapshot.state);
  nextState.revision = snapshot.revision + 1;
  const targetGroup = snapshot.groups.find((g) => g.citationId === citationId);
  if (updated && updated.items.length > 0) {
    const idx = nextState.citations.findIndex((c) => c.id === citationId);
    if (idx >= 0) nextState.citations[idx] = JSON.parse(JSON.stringify(updated));
    else nextState.citations.push(JSON.parse(JSON.stringify(updated)));
    const profile = effectiveProfile(nextState);
    const order = resolveOrder({ ...snapshot, state: nextState });
    const base = buildUpdatePlan(snapshot, nextState, {});
    const runs = formatGroup(updated, order, profile);
    const text = runsToText(runs);
    const writes = base.groupWrites.filter((g) => g.citationId !== citationId);
    if (targetGroup) {
      writes.push({
        kind: 'update',
        citationId,
        internalId: targetGroup.internalId,
        oldTag: targetGroup.tag,
        newTag: `${CITATION_TAG_PREFIX}${citationId}`,
        occurrence: targetGroup.occurrence,
        runs,
      });
    }
    const listWrite = base.listWrite
      ? { ...base.listWrite, paragraphs: listParagraphsForOrder({ ...snapshot, state: nextState }, profile, order).paragraphs }
      : base.listWrite;
    return {
      ...base,
      state: nextState,
      kind: 'editCitation',
      groupWrites: writes,
      listWrite: listWrite || null,
      expectedGroupTexts: { ...base.expectedGroupTexts, [citationId]: text },
    };
  }
  // Удаление группы или очистка её элементов.
  nextState.citations = nextState.citations.filter((c) => c.id !== citationId);
  const profile = effectiveProfile(nextState);
  const order = resolveOrder({ ...snapshot, state: nextState });
  const base = buildUpdatePlan(snapshot, nextState, {});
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
  const listWrite = base.listWrite
    ? { ...base.listWrite, paragraphs: listParagraphsForOrder({ ...snapshot, state: nextState }, profile, order).paragraphs }
    : base.listWrite;
  const expected = { ...base.expectedGroupTexts };
  delete expected[citationId];
  return {
    ...base,
    state: nextState,
    kind: 'editCitation',
    groupWrites: writes,
    listWrite: listWrite || null,
    expectedGroupTexts: expected,
    groupsExpected: (base.groupsExpected || []).filter((g) => g.citationId !== citationId),
  };
}

export { LIST_TAG };

export type { Source };
