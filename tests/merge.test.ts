import { describe, expect, it } from 'vitest';
import { createDefaultState } from '../src/document/defaults';
import type { DocumentState, Source } from '../src/document/model';
import { parseBatch } from '../src/import/parse';
import { ImportSession } from '../src/import/session';
import {
  compareDuplicate,
  findDuplicatePairs,
  mergeSourcesInState,
  mergeTwoSources,
  sourceFieldDiffs,
} from '../src/library/merge';
import { validateAllBoundaries } from '../src/ui/import';

function src(id: string, type: Source['type'], fields: Source['fields']): Source {
  return { id, type, mode: 'structured', fields };
}

function stateWithSources(sources: Source[]): DocumentState {
  const s = createDefaultState('doc-merge');
  s.sources = sources;
  return s;
}

describe('объединение дублей (задача 3.7)', () => {
  it('переназначает все упоминания, сохраняя разные страницы и порядок, и не меняет исходное состояние', () => {
    const a = src('s-a', 'journalArticle', {
      title: 'Статья A',
      authors: [{ family: 'Иванов', given: 'И.И.' }],
      year: '2020',
      doi: '10.1000/a',
    });
    const b = src('s-b', 'journalArticle', {
      title: 'Статья A (уточнённое название)',
      authors: [{ family: 'Иванов', given: 'И.И.' }],
      year: '2020',
      doi: '10.1000/a',
      volume: '12',
      pages: '45-67',
    });
    const state = stateWithSources([a, b]);
    state.citations = [
      {
        id: 'g1',
        items: [
          { sourceId: 's-a', locatorType: 'page', locator: '5' },
          { sourceId: 's-b', locatorType: 'page', locator: '10' },
        ],
      },
      { id: 'g2', items: [{ sourceId: 's-b', locatorType: 'chapter', locator: '2' }] },
    ];
    state.bibliography.manualOrder = ['s-b', 's-a'];
    const before = JSON.parse(JSON.stringify(state));
    const res = mergeSourcesInState(state, 's-a', 's-b');
    // исходное состояние не мутировано
    expect(state).toEqual(before);
    expect(res.state.sources.map((s) => s.id)).toEqual(['s-a']);
    expect(res.state.sources[0].fields.title).toBe('Статья A');
    // пустые поля заполнены из дубликата
    expect(res.state.sources[0].fields.volume).toBe('12');
    expect(res.state.sources[0].fields.pages).toBe('45-67');
    // все упоминания переназначены, страницы/локаторы сохранены, включая два упоминания одного источника
    const g1 = res.state.citations.find((c) => c.id === 'g1')!;
    expect(g1.items).toEqual([
      { sourceId: 's-a', locatorType: 'page', locator: '5' },
      { sourceId: 's-a', locatorType: 'page', locator: '10' },
    ]);
    expect(g1.items).toHaveLength(2);
    const g2 = res.state.citations.find((c) => c.id === 'g2')!;
    expect(g2.items).toEqual([{ sourceId: 's-a', locatorType: 'chapter', locator: '2' }]);
    expect(res.reassignedItems).toBe(2);
    expect(res.reassignedGroups).toEqual(['g1', 'g2']);
    expect(res.state.bibliography.manualOrder).toEqual(['s-a']);
    expect(res.diffs.some((d) => d.field === 'volume')).toBe(true);
  });

  it('позволяет выбрать значения из дубликата при сравнении полей', () => {
    const a = src('a', 'book', { title: 'Книга', publisher: 'Старое', year: '2020', authors: [{ literal: 'Иванов' }] });
    const b = src('b', 'book', { title: 'Книга', publisher: 'Новое', year: '2021', isbn: '978-5-02-000000-0' });
    const merged = mergeTwoSources(a, b, { publisher: 'duplicate', year: 'duplicate' });
    expect(merged.fields.publisher).toBe('Новое');
    expect(merged.fields.year).toBe('2021');
    expect(merged.fields.isbn).toBe('978-5-02-000000-0');
    expect(merged.fields.title).toBe('Книга');
    expect(merged.id).toBe('a');
    const diffs = sourceFieldDiffs(a, b);
    expect(diffs.find((d) => d.field === 'publisher')?.a).toBe('Старое');
    expect(diffs.find((d) => d.field === 'publisher')?.b).toBe('Новое');
  });

  it('находит сильные и возможные дубликаты, но не смешивает программу и свидетельство', () => {
    const journal1 = src('j1', 'journalArticle', {
      title: 'Термометрия живой клетки',
      authors: [{ family: 'Иванов', given: 'И.И.' }],
      year: '2024',
      doi: '10.1038/abc',
    });
    const journal2 = src('j2', 'journalArticle', {
      title: 'Термометрия живой клетки',
      authors: [{ family: 'Иванов', given: 'И.И.' }],
      year: '2024',
      volume: '5',
    });
    const journal3 = src('j3', 'journalArticle', {
      title: 'Другое название',
      authors: [{ family: 'Петров', given: 'П.П.' }],
      year: '2024',
      doi: '10.1038/abc',
    });
    const software = src('sw', 'software', { title: 'Программа расчёта', year: '2026' });
    const cert = src('cert', 'softwareCertificate', {
      title: 'Программа расчёта',
      year: '2026',
      certificateNumber: '2026611766',
    });
    const cert2 = src('cert2', 'softwareCertificate', {
      title: 'Другое',
      certificateNumber: '2026611766',
    });
    const pairs = findDuplicatePairs([journal1, journal2, journal3, software, cert, cert2]);
    expect(pairs.find((p) => [p.aId, p.bId].sort().join('-') === 'j1-j2')?.strength).toBe('possible');
    expect(pairs.find((p) => [p.aId, p.bId].sort().join('-') === 'j1-j3')?.strength).toBe('strong');
    expect(pairs.find((p) => [p.aId, p.bId].sort().join('-') === 'cert-cert2')?.strength).toBe('strong');
    // программа и свидетельство с одинаковым названием не считаются дублями
    expect(compareDuplicate(software, cert)).toBeNull();
    expect(pairs.some((p) => (p.aId === 'sw' && p.bId === 'cert') || (p.aId === 'cert' && p.bId === 'sw'))).toBe(false);
    // дубликаты не объединяются автоматически: исходные карточки на месте
    expect([journal1, journal2, journal3].map((s) => s.id)).toEqual(['j1', 'j2', 'j3']);
  });
});

describe('сессия импорта: границы, выбор, прогресс, отмена, отложенные и откат', () => {
  it('проверяет границы, переразбирает запись с сохранением ID, объединяет и разделяет строки', () => {
    const text = [
      'Иванов И.И. Статья первая // Журнал. – 2024. – Т. 1, № 1. – С. 1–5.',
      '',
      'Неопознанная строка один',
      '',
      'Неопознанная строка два',
    ].join('\n');
    const candidates = parseBatch(text);
    expect(candidates).toHaveLength(3);
    expect(validateAllBoundaries(text, candidates).ok).toBe(true);
    const session = new ImportSession(text, candidates);
    const id = candidates[0].id;
    const updated = session.setBoundaries(id, candidates[0].boundaries.start, candidates[0].boundaries.end);
    expect(updated.id).toBe(id);
    expect(updated.fields.title).toBe('Статья первая');
    expect(() => session.setBoundaries(id, -1, 10)).toThrow();
    expect(() => session.setBoundaries(id, 5, 5)).toThrow();
    // объединение двух свободных строк в одну
    const secondId = session.list()[1].id;
    const merged = session.mergeWithPrevious(secondId);
    expect(merged?.raw).toContain('Неопознанная строка один');
    expect(merged?.raw).toContain('Статья первая');
    expect(session.list()).toHaveLength(2);
    // разделение записи
    const firstRaw = session.list()[0].raw;
    const splitOffset = firstRaw.indexOf(' // ');
    const parts = session.splitAt(session.list()[0].id, splitOffset);
    expect(parts).not.toBeNull();
    expect(parts![0].raw.trim().endsWith('Статья первая')).toBe(true);
    expect(parts![1].raw.trim().startsWith('//')).toBe(true);
    expect(session.list()).toHaveLength(3);
    expect(parts![0].id).toBe(id);
  });

  it('групповой выбор задаёт порядок будущей общей ссылки; отложенные и пропущенные не сохраняются', () => {
    const text = [
      'Книга первая / Иванов И.И. – М.: Наука, 2020. – 100 с.',
      'Книга вторая / Петров П.П. – М.: Наука, 2021. – 200 с.',
      'Книга третья / Сидоров С.С. – М.: Наука, 2022. – 300 с.',
    ].join('\n');
    const candidates = parseBatch(text);
    expect(candidates).toHaveLength(3);
    candidates[0].fields.title = 'Книга первая';
    candidates[1].fields.title = 'Книга вторая';
    candidates[2].fields.title = 'Книга третья';
    const session = new ImportSession(text, candidates);
    session.selectAll(false);
    // выбор в порядке 3 → 1 → 2
    session.select(candidates[2].id, true);
    session.select(candidates[0].id, true);
    session.select(candidates[1].id, true);
    session.setDeferred(candidates[1].id, true);
    expect(session.selectedIds()).toEqual([candidates[2].id, candidates[0].id]);
    expect(session.deferred()).toHaveLength(1);
    const before = stateWithSources([]);
    const res = session.apply({ mode: 'libraryAndCite', state: before });
    expect(res.state.sources).toHaveLength(2);
    expect(res.deferredIds).toEqual([candidates[1].id]);
    expect(res.citation?.items.map((i) => i.sourceId)).toEqual(res.addedSourceIds);
    expect(res.state.sources.find((s) => s.id === res.citation!.items[0].sourceId)?.fields.title).toBe('Книга третья');
    expect(res.state.sources.find((s) => s.id === res.citation!.items[1].sourceId)?.fields.title).toBe('Книга первая');
    expect(before.sources).toEqual([]);
  });

  it('требует подтверждения дубликата; merge сохраняет существующую карточку и переназначает ссылку', () => {
    const existing = src('s-existing', 'journalArticle', {
      title: 'Существующая статья',
      authors: [{ family: 'Иванов', given: 'И.И.' }],
      year: '2024',
      doi: '10.1000/dup',
      language: 'ru',
    });
    const state = stateWithSources([existing]);
    const text = 'https://doi.org/10.1000/dup';
    const candidates = parseBatch(text);
    // обогащаем кандидата вручную для проверки дубля по DOI
    candidates[0].fields.title = 'Статья из импорта';
    candidates[0].fields.authors = [{ family: 'Иванов', given: 'И.И.' }];
    candidates[0].fields.year = '2024';
    candidates[0].fields.volume = '12';
    const session = new ImportSession(text, candidates);
    // без решения — не сохраняем и не создаём молча
    const unresolved = session.apply({ mode: 'library', state });
    expect(unresolved.unresolvedDuplicateIds).toEqual([candidates[0].id]);
    expect(unresolved.state.sources).toHaveLength(1);
    expect(unresolved.addedSourceIds).toEqual([]);
    expect(unresolved.duplicateMatches[0]).toMatchObject({ sourceId: 's-existing', strength: 'strong' });
    // merge
    session.setDuplicateDecision(candidates[0].id, 'merge', 's-existing');
    const merged = session.apply({ mode: 'libraryAndCite', state });
    expect(merged.unresolvedDuplicateIds).toEqual([]);
    expect(merged.addedSourceIds).toEqual([]);
    expect(merged.mergedSourceIds).toEqual(['s-existing']);
    expect(merged.state.sources).toHaveLength(1);
    expect(merged.state.sources[0].fields.title).toBe('Существующая статья');
    expect(merged.state.sources[0].fields.volume).toBe('12');
    expect(merged.citation?.items[0].sourceId).toBe('s-existing');
    // new — создаём отдельную карточку
    session.setDuplicateDecision(candidates[0].id, 'new');
    const fresh = session.apply({ mode: 'library', state });
    expect(fresh.addedSourceIds).toHaveLength(1);
    expect(fresh.state.sources).toHaveLength(2);
    // skip
    session.setDuplicateDecision(candidates[0].id, 'skip');
    const skipped = session.apply({ mode: 'library', state });
    expect(skipped.skippedIds).toEqual([candidates[0].id]);
    expect(skipped.state.sources).toHaveLength(1);
  });

  it('откатывает массовый импорт 150 смешанных записей к исходному состоянию', () => {
    const entries: string[] = [];
    for (let i = 1; i <= 150; i++) {
      if (i % 3 === 0) {
        entries.push(
          `Автор${i} А.А. Запись номер ${i} // Журнал ${i % 7}. – ${2010 + (i % 15)}. – Т. ${i % 20}, № ${i % 5}. – С. ${i}–${i + 10}.`,
        );
      } else if (i % 3 === 1) {
        entries.push(`https://doi.org/10.5555/import.${i}`);
      } else {
        entries.push(`Свободная запись номер ${i} без библиографических полей.`);
      }
    }
    const text = entries.join('\n\n');
    const candidates = parseBatch(text);
    expect(candidates).toHaveLength(150);
    expect(validateAllBoundaries(text, candidates).ok).toBe(true);
    const before = stateWithSources([src('keep', 'book', { title: 'Уже была' })]);
    before.revision = 4;
    const snapshotBefore = JSON.parse(JSON.stringify(before));
    const session = new ImportSession(text, candidates);
    // свободные записи сохраняем как есть, остальные — как структурированные
    for (const c of candidates) {
      if (c.mode === 'structured' && c.fields.title) c.confidence = 'high';
    }
    const res = session.apply({ mode: 'library', state: before });
    expect(res.addedSourceIds.length).toBe(150);
    expect(res.state.sources).toHaveLength(151);
    expect(res.unresolvedDuplicateIds).toEqual([]);
    expect(before).toEqual(snapshotBefore);
    const rolledBack = session.rollback();
    expect(rolledBack).toEqual(snapshotBefore);
    expect(rolledBack?.revision).toBe(4);
    expect(session.lastApply()).toBeNull();
  });

  it('прогресс и отмена обогащения: при отмене оставшиеся записи не меняются', async () => {
    const text = [
      'https://doi.org/10.1000/one',
      'https://doi.org/10.1000/two',
      'https://doi.org/10.1000/three',
    ].join('\n');
    const candidates = parseBatch(text);
    const session = new ImportSession(text, candidates);
    const controller = new AbortController();
    const calls: string[] = [];
    const progress: number[] = [];
    const fakeEnricher = async (c: (typeof candidates)[number], signal?: AbortSignal) => {
      calls.push(c.id);
      const out = { ...c, fields: { ...c.fields, title: `Обогащено ${calls.length}` } };
      if (calls.length === 1) controller.abort();
      return out;
    };
    const res = await session.enrichWith(
      session.selectedIds(),
      fakeEnricher,
      controller.signal,
      (p) => progress.push(p.processed),
    );
    expect(res.cancelled).toBe(true);
    expect(res.total).toBe(3);
    expect(res.processed).toBeLessThan(3);
    expect(calls.length).toBeLessThan(3);
    expect(progress.length).toBeGreaterThan(0);
    // состояние документа не изменилось, поскольку импорт ещё не применялся
    const state = stateWithSources([]);
    const applied = session.apply({ mode: 'library', state });
    expect(applied.state.sources).toHaveLength(3);
  });
});
