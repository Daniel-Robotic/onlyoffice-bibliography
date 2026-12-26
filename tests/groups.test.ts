import { describe, expect, it } from 'vitest';
import type { Citation, OrderedLibrary, Source } from '../src/document/model';
import { formatGroup, formatNumericGroup, effectiveCitationFormat } from '../src/citations/groups';
import { getBundledProfile } from '../src/styles/profiles';
import { cloneProfile, DEFAULT_CITATION_FORMAT, type Profile, type TextRun } from '../src/styles/profile';

function makeOrder(count = 12): OrderedLibrary {
  const sourcesById: Record<string, Source> = {};
  const numbers: Record<string, number> = {};
  const order: string[] = [];
  for (let i = 1; i <= count; i++) {
    const id = `s${i}`;
    order.push(id);
    numbers[id] = i;
    sourcesById[id] = {
      id,
      type: 'book',
      mode: 'structured',
      fields: { title: `Книга ${i}`, authors: [{ family: `Автор${i}`, given: 'А.А.' }], year: '2020', language: 'ru' },
    };
  }
  return { order, numbers, sourcesById, citedIds: order.slice(), firstMentionIds: order.slice(), includedIds: order.slice() };
}

function profileWith(overrides: Partial<Profile['citationFormat']> = {}, mode: Profile['mode'] = 'strict'): Profile {
  const p = cloneProfile(getBundledProfile('gost-r-7-0-100-2018-numeric')!);
  p.mode = mode;
  p.citationFormat = { ...DEFAULT_CITATION_FORMAT, ...p.citationFormat, ...overrides };
  return p;
}

function text(runs: TextRun[]): string {
  return runs.map((r) => r.text).join('');
}

function group(items: Citation['items']): Citation {
  return { id: 'g1', items };
}

describe('числовые группы цитирования (задача 4.3)', () => {
  const order = makeOrder();
  const profile = profileWith();

  it('базовый вид [1] и перечисления [1, 3, 5]', () => {
    expect(text(formatGroup(group([{ sourceId: 's1' }]), order, profile))).toBe('[1]');
    expect(
      text(formatGroup(group([{ sourceId: 's1' }, { sourceId: 's3' }, { sourceId: 's5' }]), order, profile)),
    ).toBe('[1, 3, 5]');
  });

  it('сворачивает последовательные диапазоны по порогу 3: [1–3, 5, 8–12]', () => {
    const ids = [1, 2, 3, 5, 8, 9, 10, 11, 12].map((n) => ({ sourceId: `s${n}` }));
    expect(text(formatGroup(group(ids), order, profile))).toBe('[1–3, 5, 8–12]');
    // порог 4: тройка не сворачивается
    const p4 = profileWith({ rangeThreshold: 4 });
    expect(text(formatGroup(group([{ sourceId: 's1' }, { sourceId: 's2' }, { sourceId: 's3' }, { sourceId: 's4' }]), order, p4))).toBe('[1–4]');
    expect(text(formatGroup(group([{ sourceId: 's1' }, { sourceId: 's2' }, { sourceId: 's3' }]), order, p4))).toBe('[1, 2, 3]');
  });

  it('уточнения: [1, с. 25–30], [1, с. 25; 3, с. 42], разные страницы одного источника', () => {
    expect(
      text(formatGroup(group([{ sourceId: 's1', locatorType: 'page', locator: '25-30' }]), order, profile)),
    ).toBe('[1, с. 25–30]');
    expect(
      text(
        formatGroup(
          group([
            { sourceId: 's1', locatorType: 'page', locator: '25' },
            { sourceId: 's3', locatorType: 'page', locator: '42' },
          ]),
          order,
          profile,
        ),
      ),
    ).toBe('[1, с. 25; 3, с. 42]');
    // повтор одного источника с разными страницами сохраняет обе ссылки
    expect(
      text(
        formatGroup(
          group([
            { sourceId: 's1', locatorType: 'page', locator: '5' },
            { sourceId: 's1', locatorType: 'page', locator: '10' },
          ]),
          order,
          profile,
        ),
      ),
    ).toBe('[1, с. 5; 1, с. 10]');
  });

  it('страница внутри свёрнутого диапазона остаётся видимой и не меняет другие упоминания', () => {
    const items = [1, 2, 3, 5].map((n) =>
      n === 2
        ? { sourceId: `s${n}`, locatorType: 'page' as const, locator: '42' }
        : { sourceId: `s${n}` },
    );
    const out = text(formatGroup(group(items), order, profile));
    expect(out).toContain('2, с. 42');
    expect(out).not.toContain('1–3');
    // другое упоминание s2 без страницы остаётся [2]
    expect(text(formatGroup(group([{ sourceId: 's2' }]), order, profile))).toBe('[2]');
    // уточнение не сворачивается и при диапазоне из двух соседних номеров
    const out2 = text(
      formatGroup(
        group([
          { sourceId: 's1' },
          { sourceId: 's2', locatorType: 'page', locator: '42' },
          { sourceId: 's3' },
        ]),
        order,
        profile,
      ),
    );
    expect(out2).toBe('[1; 2, с. 42; 3]');
  });

  it('настройки: скобки, разделители, надстрочный текст, префикс/суффикс, сортировка внутри группы', () => {
    const p = profileWith({
      openBracket: '(',
      closeBracket: ')',
      separator: '; ',
      superscript: true,
      prefix: 'см. ',
      suffix: '!',
      sortInsideGroup: true,
    });
    const runs = formatGroup(
      group([{ sourceId: 's5' }, { sourceId: 's1' }, { sourceId: 's3' }]),
      order,
      p,
    );
    expect(text(runs)).toBe('см. (1; 3; 5)!');
    expect(runs.every((r) => r.vertAlign === 'superscript')).toBe(true);
    const p2 = profileWith({ superscript: false, openBracket: '', closeBracket: '', separator: ', ', sortInsideGroup: false });
    expect(text(formatGroup(group([{ sourceId: 's5' }, { sourceId: 's1' }]), order, p2))).toBe('5, 1');
  });

  it('префикс/суффикс уточнения и разные типы локаторов; локализация en', () => {
    expect(
      text(
        formatGroup(
          group([{ sourceId: 's1', locatorType: 'chapter', locator: '2', prefix: 'см. ', suffix: ' и далее' }]),
          order,
          profile,
        ),
      ),
    ).toBe('[см. 1, гл. 2 и далее]');
    const en = profileWith({
      locatorLabels: {
        page: 'p.',
        chapter: 'ch.',
        section: 'sec.',
        volume: 'vol.',
        paragraph: 'para.',
        note: 'n.',
        line: 'l.',
        figure: 'fig.',
        table: 'tab.',
        part: 'pt.',
      },
    });
    expect(
      text(
        formatGroup(
          group([
            { sourceId: 's1', locatorType: 'page', locator: '42' },
            { sourceId: 's2', locatorType: 'volume', locator: '3' },
          ]),
          order,
          en,
        ),
      ),
    ).toBe('[1, p. 42; 2, vol. 3]');
  });

  it('порог диапазона не применяется к элементам с префиксом/суффиксом', () => {
    const out = text(
      formatGroup(
        group([
          { sourceId: 's1', prefix: 'см. ' },
          { sourceId: 's2' },
          { sourceId: 's3' },
          { sourceId: 's4' },
        ]),
        order,
        profile,
      ),
    );
    expect(out).toBe('[см. 1, 2–4]');
  });

  it('отсутствующий источник не нумеруется и не ломает группу', () => {
    const out = text(formatGroup(group([{ sourceId: 'missing' }, { sourceId: 's2' }]), order, profile));
    expect(out).toBe('[2]');
    expect(text(formatGroup(group([{ sourceId: 'missing' }]), order, profile))).toBe('');
  });

  it('строгий CSL-профиль использует правила citation-layout исходного CSL', () => {
    const cslProfile = cloneProfile(getBundledProfile('gost-r-7-0-100-2018-alphabetical')!);
    cslProfile.mode = 'strict';
    const sourcesById: Record<string, Source> = {
      A: { id: 'A', type: 'book', mode: 'structured', fields: { title: 'Книга первая', authors: [{ family: 'Иванов', given: 'И. И.' }], publisher: 'Наука', publisherPlace: 'Москва', year: '2020', language: 'ru' } },
      B: { id: 'B', type: 'journalArticle', mode: 'structured', fields: { title: 'Статья вторая', authors: [{ family: 'Petrov', given: 'P.' }], containerTitle: 'Journal', year: '2021', language: 'en' } },
    };
    const order2: OrderedLibrary = {
      order: ['A', 'B'],
      numbers: { A: 1, B: 2 },
      sourcesById,
      citedIds: ['A', 'B'],
      firstMentionIds: ['A', 'B'],
      includedIds: ['A', 'B'],
    };
    const strictOut = text(formatGroup(group([{ sourceId: 'A' }, { sourceId: 'B', locatorType: 'page', locator: '42' }]), order2, cslProfile));
    expect(strictOut).toMatch(/^\[/);
    expect(strictOut).toMatch(/\]$/);
    expect(strictOut).toContain('с.');
    // В расширенном режиме с переопределением формата применяется числовой формат.
    const extended = cloneProfile(cslProfile);
    extended.mode = 'extended';
    extended.overrides = {
      ...(extended.overrides || {}),
      citationFormat: { openBracket: '(', closeBracket: ')', separator: '; ' },
    };
    const extFormat = effectiveCitationFormat(extended);
    expect(extFormat.hasOverride).toBe(true);
    const extOut = text(formatGroup(group([{ sourceId: 'A' }, { sourceId: 'B' }]), order2, extended));
    expect(extOut).toBe('(1; 2)');
  });

  it('formatNumericGroup детерминирован и не зависит от позиции группы в документе', () => {
    const g = group([{ sourceId: 's2', locatorType: 'page', locator: '10' }, { sourceId: 's1' }]);
    const p = profileWith({ sortInsideGroup: true });
    expect(text(formatNumericGroup(g, order, p.citationFormat))).toBe('[1; 2, с. 10]');
    expect(text(formatGroup(g, order, p))).toBe('[1; 2, с. 10]');
  });

  it('расширенный CSL-профиль (Vancouver) не теряет страницы, если citation-layout их не выводит', () => {
    const p = cloneProfile(getBundledProfile('vancouver')!);
    p.mode = 'extended';
    const order2: OrderedLibrary = {
      order: ['A', 'B'],
      numbers: { A: 1, B: 2 },
      sourcesById: {
        A: { id: 'A', type: 'book', mode: 'structured', fields: { title: 'Книга первая', authors: [{ family: 'Иванов', given: 'И. И.' }], publisher: 'Наука', publisherPlace: 'Москва', year: '2020', language: 'ru' } },
        B: { id: 'B', type: 'journalArticle', mode: 'structured', fields: { title: 'Статья вторая', authors: [{ family: 'Petrov', given: 'P.' }], containerTitle: 'Journal', year: '2021', language: 'en' } },
      },
      citedIds: ['A', 'B'],
      firstMentionIds: ['A', 'B'],
      includedIds: ['A', 'B'],
    };
    const out = text(formatGroup(group([{ sourceId: 'A', locatorType: 'page', locator: '42' }, { sourceId: 'B', locatorType: 'page', locator: '7' }]), order2, p));
    expect(out).toMatch(/^\(/);
    expect(out).toMatch(/\)$/);
    expect(out).toContain('42');
    expect(out).toContain('7');
    expect(out).not.toContain('undefined');
    // В строгом режиме действует исходный citation-layout CSL (без добавления полей).
    const strictP = cloneProfile(getBundledProfile('vancouver')!);
    strictP.mode = 'strict';
    expect(text(formatGroup(group([{ sourceId: 'A', locatorType: 'page', locator: '42' }]), order2, strictP))).toBe('(1)');
  });

});
