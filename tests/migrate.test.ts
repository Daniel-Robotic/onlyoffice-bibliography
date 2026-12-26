import { describe, expect, it } from 'vitest';
import { encode } from '../src/document/codec';
import { createDefaultState } from '../src/document/defaults';
import {
  CITATION_TAG_PREFIX,
  LIST_TAG,
  type DocumentState,
  type Snapshot,
  type WritePlan,
} from '../src/document/model';
import { buildSnapshotFromRaw } from '../src/onlyoffice/document';
import type { ApplyOutcome, RawDocument, WriteBackend } from '../src/onlyoffice/bridge';
import { applyPlan } from '../src/onlyoffice/write';
import { parseBatch, type Candidate } from '../src/import/parse';
import { previewMigration } from '../src/conversion/migrate';
import { planPlainCopy } from '../src/conversion/plain';
import { resolveOrder } from '../src/citations/order';

class EditBackend implements WriteBackend {
  raw: RawDocument;
  capabilities = { atomicTransaction: true, undo: false };
  applyCalls = 0;

  constructor(raw: RawDocument) {
    this.raw = JSON.parse(JSON.stringify(raw));
  }

  async readRaw(): Promise<RawDocument> {
    return JSON.parse(JSON.stringify(this.raw));
  }

  async readSnapshot(): Promise<Snapshot> {
    return buildSnapshotFromRaw(JSON.parse(JSON.stringify(this.raw)));
  }

  async apply(plan: WritePlan): Promise<ApplyOutcome> {
    this.applyCalls += 1;
    const raw = JSON.parse(JSON.stringify(this.raw)) as RawDocument;
    if (plan.kind === 'plainCopy' && plan.plainCopy) {
      raw.stateXml = null;
      raw.stateXmlCount = 0;
      const tags = new Set(plan.plainCopy.unwrapGroupTags);
      for (const p of raw.paragraphs) {
        p.inlineControls = p.inlineControls.filter((c) => !tags.has(c.tag));
        // Видимый текст абзаца сохраняется.
      }
      if (plan.plainCopy.unwrapListTag) {
        raw.blockControls = raw.blockControls.filter((b) => b.tag !== plan.plainCopy!.unwrapListTag);
      }
      this.raw = raw;
      return { ok: true };
    }

    let newInternal = 1;
    for (const gw of plan.groupWrites) {
      if (gw.kind === 'insert') {
        const runsText = (gw.runs || []).map((r) => r.text).join('');
        if (gw.replaceText) {
          const para = raw.paragraphs[gw.replaceText.paragraphIndex];
          if (para) {
            let idx = -1;
            let searchFrom = 0;
            for (let n = 0; n <= (gw.replaceText.matchIndex || 0); n++) {
              idx = para.text!.indexOf(gw.replaceText.oldText, searchFrom);
              if (idx < 0) break;
              searchFrom = idx + gw.replaceText.oldText.length;
            }
            if (idx >= 0) {
              para.text =
                para.text!.slice(0, idx) +
                runsText +
                para.text!.slice(idx + gw.replaceText.oldText.length);
            }
            para.inlineControls.push({
              tag: gw.newTag || `${CITATION_TAG_PREFIX}${gw.citationId}`,
              internalId: `ins_${newInternal++}`,
              text: runsText,
            });
          }
        } else {
          raw.paragraphs[raw.paragraphs.length - 1]?.inlineControls.push({
            tag: gw.newTag || `${CITATION_TAG_PREFIX}${gw.citationId}`,
            internalId: `ins_${newInternal++}`,
            text: runsText,
          });
        }
      } else if (gw.kind === 'update') {
        const runsText = (gw.runs || []).map((r) => r.text).join('');
        for (const p of raw.paragraphs) {
          for (const c of p.inlineControls) {
            if (
              (gw.internalId && c.internalId === gw.internalId) ||
              (!gw.internalId && c.tag === gw.oldTag)
            ) {
              if (gw.newTag) c.tag = gw.newTag;
              c.text = runsText;
            }
          }
        }
      } else if (gw.kind === 'remove') {
        for (const p of raw.paragraphs) {
          p.inlineControls = p.inlineControls.filter(
            (c) =>
              !(
                (gw.internalId && c.internalId === gw.internalId) ||
                (!gw.internalId && c.tag === gw.oldTag)
              ),
          );
        }
      }
    }

    if (plan.listWrite) {
      const lw = plan.listWrite;
      if (lw.action === 'replace' || lw.action === 'update') {
        if (lw.action === 'replace' && lw.replaceParagraphIndexes?.length) {
          const remove = new Set(lw.replaceParagraphIndexes);
          raw.paragraphs = raw.paragraphs.filter((_, i) => !remove.has(i));
        }
        raw.blockControls = raw.blockControls.filter((b) => b.tag !== lw.tag);
        raw.blockControls.push({
          tag: lw.tag,
          internalId: lw.internalId || 'list_1',
          paragraphCount: lw.paragraphs.length,
        });
      } else if (lw.action === 'create' || lw.action === 'move') {
        raw.blockControls = raw.blockControls.filter((b) => b.tag !== lw.tag);
        raw.blockControls.push({
          tag: lw.tag,
          internalId: lw.internalId || 'list_1',
          paragraphCount: lw.paragraphs.length,
        });
      } else if (lw.action === 'delete') {
        raw.blockControls = raw.blockControls.filter((b) => b.tag !== lw.tag);
      }
    }
    raw.stateXml = encode(plan.state);
    raw.stateXmlCount = 1;
    this.raw = raw;
    return { ok: true };
  }

  async undo(): Promise<boolean> {
    return false;
  }
}

function makeOldListText(): { text: string; entries: Candidate[]; paragraphs: string[] } {
  const lines: string[] = [];
  for (let i = 1; i <= 100; i++) {
    if (i <= 95) {
      lines.push(
        `[${i}] Иванов И.И. Название монографии ${i}. – Москва: Наука, ${2000 + (i % 20)}. – ${100 + i} с.`,
      );
    } else {
      lines.push(`[${i}] Неразобранное описание позиции ${i} без библиографических полей.`);
    }
  }
  const text = lines.join('\n');
  const entries = parseBatch(text);
  return { text, entries, paragraphs: lines };
}

function makeMigrationDocument(paragraphs: string[], extraParagraphs: string[] = []): RawDocument {
  const state = createDefaultState('doc-migration');
  return {
    documentId: state.documentId,
    stateXml: encode(state),
    stateXmlCount: 1,
    paragraphs: [...paragraphs, ...extraParagraphs].map((text) => ({ text, inlineControls: [] })),
    blockControls: [],
  };
}

describe('миграция старого списка (задачи 6.3–6.4)', () => {
  it('100 позиций: 95 структурированных и 5 свободных, диапазоны [2, 5] и [7–12], математический интервал не тронут', async () => {
    const { entries, paragraphs } = makeOldListText();
    expect(entries).toHaveLength(100);
    const manual1 = 'См. также [2, 5], [97] и далее [7–12].';
    const manual2 = 'Математический интервал x ∈ [2, 5] и формула $[7–12]$ не трогаем.';
    const raw = makeMigrationDocument(paragraphs, [manual1, manual2]);
    const snapshot = buildSnapshotFromRaw(raw);
    const before = JSON.stringify(snapshot.state);

    const preview = previewMigration(snapshot, entries);
    expect(preview.ok).toBe(true);
    expect(preview.entries).toHaveLength(100);
    expect(preview.entries.filter((e) => e.mode === 'structured')).toHaveLength(95);
    expect(preview.entries.filter((e) => e.mode === 'free')).toHaveLength(5);
    expect(Object.keys(preview.oldNumberToSourceId)).toHaveLength(100);
    expect(Object.values(preview.oldNumberToSourceId).every((id, idx) => id)).toBe(true);
    // старые номера сохранены на карточках
    expect(preview.entries[0].source.originalNumber).toBe(1);
    expect(preview.entries[99].source.originalNumber).toBe(100);
    expect(preview.entries[96].source.mode).toBe('free');
    expect(preview.entries[96].source.free?.text).toContain('Неразобранное описание позиции 97');

    // Ручные ссылки: [2, 5] и [7–12] распознаны, математический интервал и формула — нет
    expect(preview.citations).toHaveLength(3);
    const c25 = preview.citations.find((c) => c.oldText === '[2, 5]')!;
    expect(c25.oldNumbers).toEqual([2, 5]);
    expect(c25.paragraphIndex).toBe(100);
    expect(c25.items.map((i) => i.sourceId)).toEqual([
      preview.oldNumberToSourceId[2],
      preview.oldNumberToSourceId[5],
    ]);
    const cRange = preview.citations.find((c) => c.oldText === '[7–12]')!;
    expect(cRange.oldNumbers).toEqual([7, 8, 9, 10, 11, 12]);
    expect(cRange.items).toHaveLength(6);
    const cFree = preview.citations.find((c) => c.oldText === '[97]')!;
    expect(cFree.items).toHaveLength(1);
    expect(preview.entries.find((e) => e.oldNumber === 97)!.source.id).toBe(cFree.items[0].sourceId);
    expect(preview.citations.some((c) => c.paragraphIndex === 101)).toBe(false);

    // Старый список заменяется одним управляемым списком
    expect(preview.oldListParagraphIndexes).toHaveLength(100);
    expect(preview.plan).not.toBeNull();
    expect(preview.plan!.kind).toBe('migration');
    expect(preview.plan!.guard?.requiresCopyConfirmation).toBe(true);
    expect(preview.plan!.guard?.confirmedCopy).toBe(false);
    expect(preview.plan!.listWrite?.action).toBe('replace');
    expect(preview.plan!.listWrite?.tag).toBe(LIST_TAG);
    expect(preview.plan!.listWrite?.replaceParagraphIndexes).toEqual(
      Array.from({ length: 100 }, (_, i) => i),
    );
    expect(preview.plan!.listWrite?.paragraphs.length).toBe(101); // заголовок + 100 записей
    const listText = preview.plan!.listWrite!.paragraphs
      .map((p) => p.map((r) => r.text).join(''))
      .join('\n');
    expect(listText).toContain('Список литературы');
    expect(listText).toContain('Неразобранное описание позиции 96');
    expect(listText).toContain('Неразобранное описание позиции 100');
    // Все записи включены в список, включая непроцитированные
    expect(preview.plan!.state.bibliography.includeMode).toBe('all');
    // Нумерация в списке без двойных номеров (каждый номер 1..100 встречается один раз в начале строки)
    const entryLines = preview.plan!.listWrite!.paragraphs
      .slice(1)
      .map((p) => p.map((r) => r.text).join(''));
    expect(entryLines).toHaveLength(100);
    const nums = entryLines
      .map((l) => /^(\d+)\./.exec(l)?.[1])
      .filter(Boolean)
      .map(Number);
    expect(new Set(nums).size).toBe(nums.length);
    expect(Math.max(...nums)).toBe(100);

    // После пересортировки ссылка на свободную запись указывает на тот же источник
    const freeOldNumber = 97;
    const freeSourceId = preview.oldNumberToSourceId[freeOldNumber];
    const freeCitation = preview.nextState.citations.find((c) =>
      c.items.some((i) => i.sourceId === freeSourceId),
    );
    expect(freeCitation).toBeDefined();
    const synthetic: Snapshot = {
      ...snapshot,
      state: { ...preview.nextState, bibliography: { ...preview.nextState.bibliography, sortMode: 'title' } },
      orderedGroupIds: preview.nextState.citations.map((c) => c.id),
    };
    const reordered = resolveOrder(synthetic);
    expect(reordered.order).toContain(freeSourceId);
    expect(
      reordered.sourcesById![freeCitation!.items.find((i) => i.sourceId === freeSourceId)!.sourceId].originalNumber,
    ).toBe(freeOldNumber);

    // Отмена до подтверждения ничего не меняет
    expect(JSON.stringify(snapshot.state)).toBe(before);

    // Без подтверждения копии запись отклоняется, backend не вызывается
    const backend = new EditBackend(raw);
    const refused = await applyPlan(preview.plan!, backend);
    expect(refused.ok).toBe(false);
    expect(refused.code).toBe('COPY_CONFIRMATION_REQUIRED');
    expect(refused.wrote).toBe(false);
    expect(backend.applyCalls).toBe(0);

    // После подтверждения копии план применяется через applyPlan
    const confirmedPlan: WritePlan = {
      ...preview.plan!,
      guard: { ...preview.plan!.guard, confirmedCopy: true },
    };
    const applied = await applyPlan(confirmedPlan, backend);
    expect(applied.ok).toBe(true);
    expect(applied.wrote).toBe(true);
    expect(applied.snapshot?.state).toEqual(preview.nextState);
    expect(applied.snapshot?.listControls).toHaveLength(1);
    const tags = new Set((applied.snapshot?.groups || []).map((g) => g.tag));
    for (const mapping of preview.citations) {
      expect(tags.has(`${CITATION_TAG_PREFIX}${mapping.citationId}`)).toBe(true);
    }
    // видимый текст в абзацах обновился, старый список удалён
    const snapshotAfter = applied.snapshot!;
    expect(snapshotAfter.listControls).toHaveLength(1);
    expect(snapshotAfter.paragraphTexts?.some((p) => p.text.includes('См. также'))).toBe(true);
  });

  it('пропуск номера в диапазоне и повтор номера приостанавливают замену до решения автора', () => {
    const lines = [
      '[1] Автор1 А.А. Книга один. – Москва: Наука, 2020. – 100 с.',
      '[2] Автор2 А.А. Книга два. – Москва: Наука, 2021. – 110 с.',
      '[4] Автор4 А.А. Книга четыре. – Москва: Наука, 2022. – 120 с.',
    ];
    const entries = parseBatch(lines.join('\n'));
    const raw = makeMigrationDocument(lines, ['Ссылка [1, 2].']);
    const snapshot = buildSnapshotFromRaw(raw);
    const preview = previewMigration(snapshot, entries);
    expect(preview.ok).toBe(false);
    expect(preview.plan).toBeNull();
    expect(preview.issues.some((i) => i.code === 'numbering_gap' && i.severity === 'error')).toBe(true);
    // неоднозначная нумерация в документе ничего не меняет — план не создан
    expect(snapshot.state.sources).toEqual([]);

    // Повтор номера
    const dupLines = [
      '[1] Автор1 А.А. Первая книга. – Москва: Наука, 2020. – 100 с.',
      '[1] Автор2 А.А. Вторая книга. – Москва: Наука, 2021. – 110 с.',
      '[2] Автор3 А.А. Третья книга. – Москва: Наука, 2022. – 120 с.',
    ];
    const dupEntries = parseBatch(dupLines.join('\n'));
    const dupPreview = previewMigration(
      buildSnapshotFromRaw(makeMigrationDocument(dupLines, [])),
      dupEntries,
    );
    expect(dupPreview.ok).toBe(false);
    expect(dupPreview.plan).toBeNull();
    expect(dupPreview.issues.some((i) => i.code === 'duplicate_old_number')).toBe(true);
  });

  it('конфликт ручной ссылки с отсутствующим номером требует сопоставления или явного исключения', () => {
    const lines = [
      '[1] Автор1 А.А. Книга один. – Москва: Наука, 2020. – 100 с.',
      '[2] Автор2 А.А. Книга два. – Москва: Наука, 2021. – 110 с.',
    ];
    const entries = parseBatch(lines.join('\n'));
    const raw = makeMigrationDocument(lines, ['Ссылка [9] — вне старого списка.', 'Ссылка [2] корректна.']);
    const snapshot = buildSnapshotFromRaw(raw);
    const preview = previewMigration(snapshot, entries);
    expect(preview.ok).toBe(false);
    expect(preview.plan).toBeNull();
    expect(preview.issues.some((i) => i.code === 'unresolved_citation_number')).toBe(true);
    expect(preview.citations.find((c) => c.oldText === '[2]')?.items).toHaveLength(1);
    // Исключение посторонней ссылки по решению автора позволяет продолжить
    const allowed = previewMigration(snapshot, entries, { excludeManualTexts: ['[9]'] });
    // [9] всё равно разбирается как ручная ссылка с отсутствующим номером, если не помечен как посторонний текст;
    // проверяем, что явное исключение убирает её из преобразования
    expect(allowed.citations.some((c) => c.oldText === '[9]')).toBe(false);
    expect(allowed.ok).toBe(true);
    expect(allowed.plan).not.toBeNull();
  });

  it('неполный разбор сохраняет оригинал и номер свободной записи', () => {
    const lines = [
      '[1] Иванов И.И. Книга. – Москва: Наука, 2020. – 100 с.',
      '[2] Странный текст без полей и без автора',
    ];
    const entries = parseBatch(lines.join('\n'));
    const snapshot = buildSnapshotFromRaw(makeMigrationDocument(lines));
    const preview = previewMigration(snapshot, entries);
    expect(preview.ok).toBe(true);
    const partial = preview.entries.find((e) => e.oldNumber === 2)!;
    expect(partial.mode).toBe('free');
    expect(partial.source.originalText).toBe(lines[1]);
    expect(partial.source.originalNumber).toBe(2);
    expect(partial.source.free?.text).toContain('Странный текст');
    expect(partial.source.id).toBe(preview.oldNumberToSourceId[2]);
  });
});

describe('публикационная копия (задача 6.5)', () => {
  it('план требует подтверждённой копии и удаляет только служебные данные, сохраняя видимый текст', async () => {
    const state = createDefaultState('doc-plain');
    state.sources = [
      { id: 's1', type: 'book', mode: 'structured', fields: { title: 'Книга', authors: [{ family: 'Иванов', given: 'И.И.' }], year: '2020', language: 'ru' } },
    ];
    state.citations = [{ id: 'g1', items: [{ sourceId: 's1' }] }];
    state.bibliography.includeMode = 'all';
    const raw: RawDocument = {
      documentId: state.documentId,
      stateXml: encode(state),
      stateXmlCount: 1,
      paragraphs: [
        {
          text: 'Текст статьи [1] и чужой элемент.',
          inlineControls: [
            { tag: `${CITATION_TAG_PREFIX}g1`, internalId: '1_1', text: '[1]' },
            { tag: 'other:foreign', internalId: '1_2', text: 'чужой' },
          ],
        },
      ],
      blockControls: [
        { tag: LIST_TAG, internalId: '2_1', paragraphCount: 2 },
        { tag: 'foreign-block', internalId: '2_2' },
      ],
    };
    const snapshot = buildSnapshotFromRaw(raw);
    const plan = planPlainCopy(snapshot);
    expect(plan.kind).toBe('plainCopy');
    expect(plan.guard?.requiresCopyConfirmation).toBe(true);
    expect(plan.guard?.confirmedCopy).toBe(false);
    expect(plan.plainCopy?.removeStateXml).toBe(true);
    expect(plan.plainCopy?.unwrapGroupTags).toEqual([`${CITATION_TAG_PREFIX}g1`]);
    expect(plan.plainCopy?.unwrapGroupTags).not.toContain('other:foreign');
    expect(plan.plainCopy?.unwrapListTag).toBe(LIST_TAG);
    expect(plan.state.revision).toBe(snapshot.revision + 1);

    const backend = new EditBackend(raw);
    const refused = await applyPlan(plan, backend);
    expect(refused.ok).toBe(false);
    expect(refused.code).toBe('COPY_CONFIRMATION_REQUIRED');
    expect(backend.applyCalls).toBe(0);

    const applied = await applyPlan(
      { ...plan, guard: { ...plan.guard, confirmedCopy: true } },
      backend,
    );
    expect(applied.ok).toBe(true);
    expect(applied.wrote).toBe(true);
    const after = applied.snapshot!;
    expect(after.hasStateXml).toBe(false);
    expect(after.groups).toEqual([]);
    expect(after.listControls).toEqual([]);
    // видимый текст сохранён, чужие элементы не удалены
    expect(after.paragraphTexts?.[0].text).toBe('Текст статьи [1] и чужой элемент.');
    expect(after.foreignControls.some((f) => f.tag === 'other:foreign')).toBe(true);
    expect(after.foreignControls.some((f) => f.tag === 'foreign-block')).toBe(true);
    // исходный снимок и его данные не изменились
    expect(snapshot.hasStateXml).toBe(true);
    expect(snapshot.groups).toHaveLength(1);
  });
});
