import { describe, expect, it } from 'vitest';
import { encode } from '../src/document/codec';
import { createDefaultState } from '../src/document/defaults';
import type { Citation, DocumentState, Source } from '../src/document/model';
import { buildSnapshotFromRaw } from '../src/onlyoffice/document';
import type { RawDocument } from '../src/onlyoffice/bridge';
import { resolveOrder } from '../src/citations/order';
import { planUpdate } from '../src/citations/update';
import { computeCslOrder } from '../src/styles/render';
import { getBundledProfile } from '../src/styles/profiles';

function makeSource(id: string, type: Source['type'], fields: Source['fields'], extra: Partial<Source> = {}): Source {
  return { id, type, mode: 'structured', fields, ...extra };
}

function makeSnapshot(state: DocumentState, groups: { citation: Citation; paragraphs?: string[] }[]) {
  const citations = groups.map((g) => g.citation);
  state.citations = JSON.parse(JSON.stringify(citations));
  const paragraphs = groups.map((g) => ({
    text: `Текст [${g.citation.id}]`,
    inlineControls: [{ tag: `bibg:${g.citation.id}`, internalId: `1_${g.citation.id}`, text: '' }],
  }));
  const raw: RawDocument = {
    documentId: state.documentId,
    stateXml: encode(state),
    stateXmlCount: 1,
    paragraphs,
    blockControls: [],
  };
  return buildSnapshotFromRaw(raw);
}

function baseSources(): Source[] {
  return [
    makeSource('A', 'book', { title: 'Альфа', authors: [{ family: 'Алексеев', given: 'А.А.' }], year: '2020', language: 'ru' }),
    makeSource('B', 'journalArticle', { title: 'Бета', authors: [{ family: 'Борисов', given: 'Б.Б.' }], year: '2021', language: 'ru' }),
    makeSource('C', 'book', { title: 'Гамма', authors: [{ family: 'Ветров', given: 'В.В.' }], year: '2019', language: 'ru' }),
    makeSource('D', 'journalArticle', { title: 'Delta', authors: [{ family: 'Smith', given: 'J.' }], year: '2022', language: 'en' }),
    makeSource('E', 'book', { title: 'Epsilon', authors: [{ family: 'Brown', given: 'B.' }], year: '', language: 'en' }),
  ];
}

describe('порядок и нумерация (задачи 4.1–4.2)', () => {
  it('после вставки В перед Б, А, Б номера равны [1,2,3,2]', () => {
    const state = createDefaultState('doc-order');
    state.sources = baseSources().slice(0, 3).map((s) => ({ ...s, id: s.id }));
    // сопоставим ID: A=Алексеев, B=Борисов, C=Ветров
    state.bibliography.includeMode = 'cited';
    state.bibliography.sortMode = 'firstMention';
    const snapshot = makeSnapshot(state, [
      { citation: { id: 'gC', items: [{ sourceId: 'C' }] } },
      { citation: { id: 'gB', items: [{ sourceId: 'B' }] } },
      { citation: { id: 'gA', items: [{ sourceId: 'A' }] } },
      { citation: { id: 'gB2', items: [{ sourceId: 'B' }] } },
    ]);
    const order = resolveOrder(snapshot);
    expect(order.order).toEqual(['C', 'B', 'A']);
    expect(snapshot.state.citations.map((c) => order.numbers[c.items[0].sourceId])).toEqual([1, 2, 3, 2]);
    expect(order.numbers).toEqual({ C: 1, B: 2, A: 3 });
  });

  it('три режима состава списка: только процитированные, все, процитированные плюс отмеченные', () => {
    const state = createDefaultState('doc-include');
    state.sources = baseSources();
    state.sources[2].marked = true; // C
    const make = () =>
      makeSnapshot(JSON.parse(JSON.stringify(state)), [
        { citation: { id: 'g1', items: [{ sourceId: 'B' }, { sourceId: 'A' }] } },
      ]);
    state.bibliography.includeMode = 'cited';
    let order = resolveOrder(make());
    expect(order.order).toEqual(['B', 'A']);

    state.bibliography.includeMode = 'all';
    order = resolveOrder(make());
    expect(order.order).toHaveLength(5);
    expect(order.order.slice(0, 2)).toEqual(['B', 'A']); // процитированные первыми
    const rest = order.order.slice(2);
    // Непроцитированные добавляются следом по алфавиту автора/заглавия (локаль ru).
    expect(new Set(rest)).toEqual(new Set(['C', 'D', 'E']));
    expect(rest[0]).toBe('C');

    state.bibliography.includeMode = 'citedMarked';
    order = resolveOrder(make());
    expect(order.order).toEqual(['B', 'A', 'C']);
  });

  it('сортировки: автор, заглавие, год в обе стороны (неизвестный год в конце), ручной порядок', () => {
    const state = createDefaultState('doc-sort');
    state.sources = baseSources();
    const make = () =>
      makeSnapshot(JSON.parse(JSON.stringify(state)), [
        { citation: { id: 'g1', items: [{ sourceId: 'A' }, { sourceId: 'B' }, { sourceId: 'C' }, { sourceId: 'D' }, { sourceId: 'E' }] } },
      ]);
    state.bibliography.includeMode = 'all';
    state.bibliography.sortMode = 'author';
    expect(resolveOrder(make()).order).toEqual(['A', 'B', 'C', 'E', 'D']); // Алексеев, Борисов, Ветров, Brown, Smith
    state.bibliography.sortMode = 'title';
    expect(resolveOrder(make()).order).toEqual(['A', 'B', 'C', 'D', 'E']); // Альфа, Бета, Гамма, Delta, Epsilon (локаль ru)
    state.bibliography.sortMode = 'yearAsc';
    expect(resolveOrder(make()).order).toEqual(['C', 'A', 'B', 'D', 'E']); // 2019,2020,2021,2022,unknown
    state.bibliography.sortMode = 'yearDesc';
    expect(resolveOrder(make()).order).toEqual(['D', 'B', 'A', 'C', 'E']); // 2022,2021,2020,2019,unknown
    state.bibliography.sortMode = 'manual';
    state.bibliography.manualOrder = ['D', 'A'];
    expect(resolveOrder(make()).order).toEqual(['D', 'A', 'B', 'C', 'E']);
  });

  it('языковые группы имеют приоритет, неизвестный язык всегда в конце', () => {
    const state = createDefaultState('doc-lang');
    state.sources = baseSources(); // A ru Альфа, B ru Бета, C ru Гамма, D en Delta, E en Epsilon
    state.sources.push(makeSource('F', 'book', { title: 'Без языка', authors: [{ family: 'Иванов', given: 'И.И.' }], year: '2020' }));
    state.sources.push(makeSource('G', 'book', { title: 'Zulu', authors: [{ family: 'Zed', given: 'Z.' }], year: '2020', language: 'en' }));
    state.bibliography.includeMode = 'all';
    state.bibliography.sortMode = 'title';
    const snapshot = makeSnapshot(state, [
      { citation: { id: 'g1', items: [{ sourceId: 'A' }] } },
    ]);
    state.bibliography.languageGrouping = 'ruFirst';
    const ruFirst = resolveOrder(makeSnapshot(JSON.parse(JSON.stringify(state)), [{ citation: { id: 'g1', items: [{ sourceId: 'A' }] } }]));
    expect(ruFirst.order).toEqual(['A', 'B', 'C', 'D', 'E', 'G', 'F']);
    state.bibliography.languageGrouping = 'foreignFirst';
    const foreignFirst = resolveOrder(makeSnapshot(JSON.parse(JSON.stringify(state)), [{ citation: { id: 'g1', items: [{ sourceId: 'A' }] } }]));
    expect(foreignFirst.order).toEqual(['D', 'E', 'G', 'A', 'B', 'C', 'F']);
  });

  it('ручной порядок с группировкой дописывает новые записи в конец своей языковой группы', () => {
    const state = createDefaultState('doc-manual');
    state.sources = baseSources(); // A,B,C ru; D,E en
    state.bibliography.includeMode = 'all';
    state.bibliography.sortMode = 'manual';
    state.bibliography.languageGrouping = 'ruFirst';
    state.bibliography.manualOrder = ['C', 'D'];
    const snapshot = makeSnapshot(state, [{ citation: { id: 'g1', items: [{ sourceId: 'A' }] } }]);
    const order = resolveOrder(snapshot);
    expect(order.order).toEqual(['C', 'A', 'B', 'D', 'E']);
  });

  it('сортировка CSL берёт порядок процессора и не смешивает свободные записи в середину', () => {
    const state = createDefaultState('doc-csl');
    const profile = getBundledProfile('gost-r-7-0-100-2018-alphabetical')!;
    state.styleSnapshot = {
      profileId: profile.id,
      name: profile.name,
      mode: 'strict',
      profile,
    };
    state.sources = [
      makeSource('ru1', 'book', { title: 'Яблоко', authors: [{ family: 'Яковлев', given: 'Я.Я.' }], year: '2020', language: 'ru' }),
      makeSource('ru2', 'book', { title: 'Арбуз', authors: [{ family: 'Абрамов', given: 'А.А.' }], year: '2020', language: 'ru' }),
      makeSource('en1', 'book', { title: 'Zebra', authors: [{ family: 'Zed', given: 'Z.' }], year: '2020', language: 'en' }),
      makeSource('en2', 'book', { title: 'Apple', authors: [{ family: 'Adams', given: 'A.' }], year: '2020', language: 'en' }),
      { id: 'free1', type: 'electronicDocument', mode: 'free', fields: { language: 'ru' }, free: { text: 'Свободная запись' } },
    ];
    state.bibliography.includeMode = 'all';
    state.bibliography.sortMode = 'csl';
    const snapshot = makeSnapshot(state, [{ citation: { id: 'g1', items: [{ sourceId: 'ru1' }] } }]);
    const order = resolveOrder(snapshot);
    const expectedCsl = computeCslOrder(state.sources, profile);
    expect(order.order.slice(0, expectedCsl.length)).toEqual(expectedCsl);
    expect(order.order[order.order.length - 1]).toBe('free1');
    // По стилю ГОСТ сначала русские (Арбуз → Абрамов, затем Яблоко → Яковлев), затем иностранные.
    expect(order.order.indexOf('ru2')).toBeLessThan(order.order.indexOf('ru1'));
    expect(order.order.indexOf('ru1')).toBeLessThan(order.order.indexOf('en2'));
    expect(order.order.indexOf('en2')).toBeLessThan(order.order.indexOf('en1'));
  });

  it('удаление последней ссылки убирает источник из списка, но сохраняет карточку в библиотеке', () => {
    const state = createDefaultState('doc-delete');
    state.sources = baseSources().slice(0, 2);
    state.bibliography.includeMode = 'cited';
    const snapshot = makeSnapshot(state, [{ citation: { id: 'g1', items: [{ sourceId: 'A' }] } }]);
    const plan = planUpdate(snapshot);
    expect(plan.listWrite).toBeNull();
    // Снимок без группы A (удалена) — библиотека по-прежнему содержит A.
    const snapshot2 = makeSnapshot(JSON.parse(JSON.stringify(state)), []);
    const order = resolveOrder(snapshot2);
    expect(order.order).toEqual([]);
    expect(snapshot2.state.sources.map((s) => s.id)).toEqual(['A', 'B']);
    // Обновление с существующим списком исключает A из списка, но не из библиотеки.
    const stateWithList = JSON.parse(JSON.stringify(state));
    const rawSnapshot = buildSnapshotFromRaw({
      documentId: stateWithList.documentId,
      stateXml: encode({ ...stateWithList, citations: [] }),
      stateXmlCount: 1,
      paragraphs: [],
      blockControls: [{ tag: 'biblist', internalId: '2_1', paragraphCount: 1 }],
    });
    const plan2 = planUpdate(rawSnapshot);
    expect(plan2.state.sources.map((s) => s.id)).toEqual(['A', 'B']);
    const paragraphsText = (plan2.listWrite?.paragraphs || []).map((p) => p.map((r) => r.text).join('')).join('\n');
    expect(paragraphsText).not.toContain('Альфа');
  });

  it('равенство фамилий и отсутствие года разрешаются стабильно по заглавию и ID', () => {
    const state = createDefaultState('doc-tie');
    state.sources = [
      makeSource('z', 'book', { title: 'Одинаковые', authors: [{ family: 'Иванов', given: 'И.И.' }], year: '', language: 'ru' }),
      makeSource('a', 'book', { title: 'Одинаковые', authors: [{ family: 'Иванов', given: 'И.И.' }], year: '2020', language: 'ru' }),
      makeSource('m', 'book', { title: 'Другое', authors: [{ family: 'Иванов', given: 'И.И.' }], year: '', language: 'ru' }),
    ];
    state.bibliography.includeMode = 'all';
    state.bibliography.sortMode = 'author';
    const snap = makeSnapshot(state, [{ citation: { id: 'g1', items: [{ sourceId: 'z' }] } }]);
    const o1 = resolveOrder(snap);
    const o2 = resolveOrder(snap);
    expect(o1.order).toEqual(o2.order);
    expect(o1.order).toEqual(['m', 'a', 'z']); // заглавие: Другое < Одинаковые; при равенстве — ID
    state.bibliography.sortMode = 'yearAsc';
    const y = resolveOrder(makeSnapshot(JSON.parse(JSON.stringify(state)), [{ citation: { id: 'g1', items: [{ sourceId: 'z' }] } }]));
    expect(y.order[0]).toBe('a');
    // записи без года в конце, стабильно по заглавию/id
    expect(y.order.slice(1)).toEqual(['m', 'z']);
  });
});
