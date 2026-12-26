import { decode, UnsupportedSchemaVersionError } from '../document/codec';
import { createDefaultState, generateId } from '../document/defaults';
import {
  CITATION_TAG_PREFIX,
  LIST_TAG,
  LIST_TAG_PREFIX,
  type Citation,
  type DocumentGroupRef,
  type DocumentState,
  type ListControlRef,
  type Snapshot,
  type SnapshotIssue,
} from '../document/model';
import { getOfficeBridge } from './bridge';
import type { RawDocument } from './bridge';

function isOurListTag(tag: string): boolean {
  return tag === LIST_TAG || tag === LIST_TAG_PREFIX || tag.startsWith(`${LIST_TAG_PREFIX}:`);
}

function makeCopyId(originalId: string, used: Set<string>): string {
  let n = 1;
  let candidate = `${originalId}c${n}`;
  while (used.has(candidate)) {
    n += 1;
    candidate = `${originalId}c${n}`;
  }
  return candidate;
}

/**
 * Преобразует сырые данные документа (порядок абзацев, inline/block controls, XML)
 * в снимок состояния. Копии групп внутри документа получают новые ID групп,
 * сохраняя те же ID источников. Чужие элементы не изменяются.
 */
export function buildSnapshotFromRaw(raw: RawDocument, fallbackDocumentId?: string): Snapshot {
  const issues: SnapshotIssue[] = [];
  const readOnly = (raw.stateXmlCount || 0) > 1;
  if (readOnly) {
    issues.push({
      code: 'duplicate_state_parts',
      severity: 'error',
      message: `В документе найдено несколько XML-частей состояния (${raw.stateXmlCount}). Запись заблокирована до устранения дубля.`,
    });
  }

  let state: DocumentState;
  if (raw.stateXml) {
    state = decode(raw.stateXml);
  } else {
    state = createDefaultState(raw.documentId || fallbackDocumentId || generateId('doc-'));
  }

  const sourceIds = new Set(state.sources.map((s) => s.id));
  const citationsById = new Map<string, Citation>();
  for (const c of state.citations) citationsById.set(c.id, c);
  const usedIds = new Set(state.citations.map((c) => c.id));
  const seen = new Set<string>();
  const groups: DocumentGroupRef[] = [];
  const foreignControls: Snapshot['foreignControls'] = [...(raw.foreignControls || [])];
  const occurrenceByTag = new Map<string, number>();
  let pendingNormalization = false;
  let order = 0;

  for (let paragraphIndex = 0; paragraphIndex < raw.paragraphs.length; paragraphIndex++) {
    const p = raw.paragraphs[paragraphIndex];
    const controls = p.inlineControls || [];
    for (const ctrl of controls) {
      const tag = ctrl.tag || '';
      if (!tag) {
        foreignControls.push({ kind: 'inline', tag: '', internalId: ctrl.internalId });
        continue;
      }
      if (!tag.startsWith(CITATION_TAG_PREFIX)) {
        foreignControls.push({ kind: 'inline', tag, internalId: ctrl.internalId });
        continue;
      }
      const rawId = tag.slice(CITATION_TAG_PREFIX.length);
      const occurrence = occurrenceByTag.get(tag) || 0;
      occurrenceByTag.set(tag, occurrence + 1);
      const orderIndex = order++;

      const existing = citationsById.get(rawId);
      if (!existing) {
        groups.push({
          tag,
          citationId: rawId || null,
          sourceIds: [],
          internalId: ctrl.internalId,
          text: ctrl.text,
          occurrence,
          order: orderIndex,
          paragraphIndex,
          known: false,
          broken: true,
        });
        issues.push({
          code: 'missing_citation',
          severity: 'error',
          message: `Группа цитирования с тегом «${tag}» отсутствует в состоянии документа (копия из другой работы или повреждённая привязка).`,
          groupTag: tag,
          citationId: rawId || undefined,
        });
        continue;
      }

      if (seen.has(rawId)) {
        const newId = makeCopyId(rawId, usedIds);
        usedIds.add(newId);
        const clone: Citation = {
          id: newId,
          items: existing.items.map((item) => ({ ...item })),
        };
        state.citations.push(clone);
        citationsById.set(newId, clone);
        const missingSources = clone.items
          .map((i) => i.sourceId)
          .filter((sid) => !sourceIds.has(sid));
        groups.push({
          tag,
          citationId: newId,
          sourceIds: clone.items.map((i) => i.sourceId),
          internalId: ctrl.internalId,
          text: ctrl.text,
          occurrence,
          order: orderIndex,
          paragraphIndex,
          known: true,
          copied: true,
          copiedFrom: rawId,
          broken: missingSources.length > 0,
        });
        pendingNormalization = true;
        for (const sid of missingSources) {
          issues.push({
            code: 'missing_source',
            severity: 'error',
            message: `Группа «${tag}» ссылается на отсутствующий источник ${sid}.`,
            groupTag: tag,
            citationId: newId,
            sourceId: sid,
          });
        }
        continue;
      }

      seen.add(rawId);
      const missingSources = existing.items
        .map((i) => i.sourceId)
        .filter((sid) => !sourceIds.has(sid));
      groups.push({
        tag,
        citationId: rawId,
        sourceIds: existing.items.map((i) => i.sourceId),
        internalId: ctrl.internalId,
        text: ctrl.text,
        occurrence,
        order: orderIndex,
        paragraphIndex,
        known: true,
        broken: missingSources.length > 0,
      });
      for (const sid of missingSources) {
        issues.push({
          code: 'missing_source',
          severity: 'error',
          message: `Ссылка на отсутствующий источник ${sid} (тег «${tag}»). Текст ссылки не будет перезаписан до исправления.`,
          groupTag: tag,
          citationId: rawId,
          sourceId: sid,
        });
      }
    }
  }

  const listControls: ListControlRef[] = [];
  for (const b of raw.blockControls || []) {
    const tag = b.tag || '';
    if (!tag) {
      foreignControls.push({ kind: 'block', tag: '', internalId: b.internalId });
      continue;
    }
    if (isOurListTag(tag)) {
      listControls.push({
        tag,
        internalId: b.internalId,
        paragraphCount: b.paragraphCount,
        text: b.text,
        order: b.order,
      });
      continue;
    }
    foreignControls.push({ kind: 'block', tag, internalId: b.internalId });
  }
  if (listControls.length > 1) {
    issues.push({
      code: 'multiple_lists',
      severity: 'warning',
      message: `В документе найдено несколько управляемых списков литературы (${listControls.length}). Обновляется только первый; лишний список следует удалить вручную.`,
    });
  }

  for (const c of state.citations) {
    if (!seen.has(c.id)) {
      issues.push({
        code: 'orphan_citation',
        severity: 'info',
        message: `В состоянии есть группа ${c.id}, которой нет в тексте документа (возможно, удалена вручную).`,
        citationId: c.id,
      });
    }
  }

  const orderedGroupIds = groups
    .filter((g) => g.known && !g.broken && g.citationId)
    .map((g) => g.citationId as string);

  return {
    state,
    revision: state.revision,
    hasStateXml: raw.stateXml !== null && raw.stateXml !== undefined,
    rawStateXml: raw.stateXml || undefined,
    groups,
    orderedGroupIds,
    listControls,
    foreignControls,
    issues,
    paragraphTexts: raw.paragraphs.map((p) => ({
      text: p.text || '',
      controlTexts: (p.inlineControls || []).map((c) => c.text || ''),
    })),
    pendingNormalization,
    readOnly,
  };
}

/** Читает снимок документа через активный адаптер ONLYOFFICE. */
export async function readSnapshot(): Promise<Snapshot> {
  const bridge = getOfficeBridge();
  const raw = await bridge.readRaw();
  return buildSnapshotFromRaw(raw);
}

export { UnsupportedSchemaVersionError };
