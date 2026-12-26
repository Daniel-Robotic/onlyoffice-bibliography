import { cloneState } from '../document/defaults';
import {
  LIST_TAG,
  type PlainCopyPlan,
  type Snapshot,
  type WritePlan,
} from '../document/model';

export interface PlainCopyOptions {
  confirmedCopy?: boolean;
}

/**
 * План публикационной копии: управляемые ссылки и список становятся обычным
 * текстом с сохранением видимого форматирования, служебная XML-часть удаляется.
 * Выполняется только в подтверждённой отдельной копии документа.
 */
export function planPlainCopy(snapshot: Snapshot, options: PlainCopyOptions = {}): WritePlan {
  const state = cloneState(snapshot.state);
  state.revision = snapshot.revision + 1;
  const groupTags = Array.from(new Set(snapshot.groups.map((g) => g.tag).filter(Boolean)));
  const listControl = snapshot.listControls[0];
  const plainCopy: PlainCopyPlan = {
    unwrapGroupTags: groupTags,
    ...(listControl ? { unwrapListTag: listControl.tag || LIST_TAG } : {}),
    removeStateXml: true,
  };
  return {
    expectedRevision: snapshot.revision,
    documentId: state.documentId,
    state,
    kind: 'plainCopy',
    groupWrites: [],
    listWrite: null,
    plainCopy,
    guard: {
      requiresCopyConfirmation: true,
      confirmedCopy: options.confirmedCopy === true,
      reason:
        'Публикационная копия удаляет управляемые элементы и служебные данные плагина. Сначала сохраните отдельную копию («Сохранить как») и подтвердите работу в ней.',
    },
  };
}
