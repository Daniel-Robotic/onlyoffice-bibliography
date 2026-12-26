import { describe, expect, it } from 'vitest';
import { createDefaultState } from '../src/document/defaults';
import type { Source } from '../src/document/model';
import {
  FavoritesStore,
  MemoryStorage,
  type KeyValueStorage,
} from '../src/library/favorites';
import {
  FIELD_DEFS,
  SOURCE_TYPES,
  analyzeTypeChange,
  applyParsedFields,
  changeSourceType,
  cloneSource,
  fieldHasValue,
  getTypeDef,
  makeFreeSource,
  makeStructuredSource,
  normalizeArxivId,
  normalizeDoi,
  parseAuthorsInput,
  sourceMatchesQuery,
  sourceSearchText,
  sourceTitle,
  validateSource,
} from '../src/library/types';

describe('матрица типов document-library', () => {
  it('содержит все типы из design.md и поля с определениями', () => {
    const ids = SOURCE_TYPES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining([
        'journalArticle',
        'conferencePaper',
        'conferenceAbstract',
        'preprint',
        'dissertation',
        'dissertationAbstract',
        'researchReport',
        'book',
        'monograph',
        'textbook',
        'studyGuide',
        'reference',
        'encyclopedia',
        'multivolume',
        'bookChapter',
        'patent',
        'utilityModel',
        'industrialDesign',
        'softwareCertificate',
        'databaseCertificate',
        'software',
        'repository',
        'dataset',
        'webpage',
        'electronicDocument',
        'gostStandard',
        'isoStandard',
        'otherStandard',
        'law',
        'decree',
        'order',
        'technicalDocumentation',
      ]),
    );
    for (const def of SOURCE_TYPES) {
      expect(def.label.length).toBeGreaterThan(2);
      expect(def.requiredAny.length).toBeGreaterThan(0);
      for (const field of def.fields) {
        expect(FIELD_DEFS[field], `${def.id}.${field}`).toBeDefined();
      }
      for (const field of def.requiredAny) {
        expect(def.fields).toContain(field);
      }
    }
  });

  it('особые поля типов из матрицы присутствуют', () => {
    expect(getTypeDef('softwareCertificate').fields).toEqual(
      expect.arrayContaining(['certificateNumber', 'applicationNumber', 'filingDate', 'registrationDate', 'publicationDate', 'applicant', 'rightsholder', 'edn', 'objectKind']),
    );
    expect(getTypeDef('researchReport').fields).toEqual(
      expect.arrayContaining(['organization', 'supervisor', 'designation', 'regNumber', 'stage']),
    );
    expect(getTypeDef('patent').fields).toEqual(
      expect.arrayContaining(['patentNumber', 'applicant', 'patentee', 'priorityDate', 'filingDate', 'publicationDate', 'bulletin']),
    );
    expect(getTypeDef('dissertation').fields).toEqual(
      expect.arrayContaining(['degree', 'specialty', 'organization', 'city', 'extent']),
    );
    expect(getTypeDef('gostStandard').fields).toEqual(
      expect.arrayContaining(['designation', 'authority', 'approvalDate', 'effectiveDate', 'revision']),
    );
  });

  it('обязательные поля: заглавие/обозначение для структурированных, текст для свободных', () => {
    for (const def of SOURCE_TYPES) {
      const minimal = makeStructuredSource(def.id, { title: 'Пример названия' });
      expect(validateSource(minimal).some((i) => i.severity === 'error'), def.id).toBe(false);
      const empty = makeStructuredSource(def.id, {});
      expect(validateSource(empty).some((i) => i.severity === 'error'), def.id).toBe(true);
    }
    const standard = makeStructuredSource('gostStandard', { designation: 'ГОСТ Р 7.0.100–2018' });
    expect(validateSource(standard).some((i) => i.severity === 'error')).toBe(false);
    const emptyFree = makeFreeSource({ text: '   ' });
    expect(validateSource(emptyFree).some((i) => i.severity === 'error')).toBe(true);
    const free = makeFreeSource({ text: 'Произвольное описание источника.' });
    expect(validateSource(free).some((i) => i.severity === 'error')).toBe(false);
    expect(free.mode).toBe('free');
    expect(free.free?.text).toBe('Произвольное описание источника.');
  });

  it('смена типа сохраняет общие поля и не удаляет скрытые значения без предупреждения', () => {
    const original = makeStructuredSource(
      'journalArticle',
      {
        title: 'Статья',
        authors: [{ family: 'Иванов', given: 'И.И.' }],
        containerTitle: 'Журнал',
        volume: '12',
        issue: '3',
        pages: '45-67',
        year: '2025',
        doi: '10.1000/abc',
        language: 'ru',
      },
      { id: 's-fixed' },
    );
    const { source: cert, hiddenFields } = analyzeTypeChange(original, 'softwareCertificate');
    expect(cert.type).toBe('softwareCertificate');
    expect(cert.id).toBe('s-fixed');
    expect(cert.fields.title).toBe('Статья');
    expect(cert.fields.authors).toEqual(original.fields.authors);
    expect(cert.fields.doi).toBe('10.1000/abc');
    expect(cert.fields.language).toBe('ru');
    // скрытые значения не удалены, но перечислены
    expect(cert.fields.containerTitle).toBe('Журнал');
    expect(cert.fields.volume).toBe('12');
    expect(hiddenFields).toEqual(expect.arrayContaining(['containerTitle', 'volume', 'issue']));

    const book = changeSourceType(cert, 'book');
    expect(book.fields.containerTitle).toBe('Журнал');
    expect(book.fields.certificateNumber).toBeUndefined();
  });

  it('одноимённые программа и свидетельство — две разные карточки', () => {
    const title = 'Программа расчёта режимов';
    const software = makeStructuredSource('software', {
      title,
      authors: [{ family: 'Сидоров', given: 'С.С.' }],
      version: '1.0',
      releaseDate: '2026-01-10',
    });
    const certificate = makeStructuredSource('softwareCertificate', {
      title,
      objectKind: 'Программа для ЭВМ',
      certificateNumber: '2026611766',
      filingDate: '2026-01-14',
      publicationDate: '2026-01-22',
      authors: [{ family: 'Сидоров', given: 'С.С.' }],
      applicant: [{ literal: 'ООО «Ромашка»' }],
      edn: 'PIKSZZ',
    });
    expect(software.id).not.toBe(certificate.id);
    expect(software.type).toBe('software');
    expect(certificate.type).toBe('softwareCertificate');
    expect(validateSource(software).filter((i) => i.severity === 'error')).toEqual([]);
    expect(validateSource(certificate).filter((i) => i.severity === 'error')).toEqual([]);
    // у свидетельства есть отдельные даты; дата регистрации не выдумывается
    expect(certificate.fields.filingDate).toBe('2026-01-14');
    expect(certificate.fields.publicationDate).toBe('2026-01-22');
    expect(certificate.fields.registrationDate).toBeUndefined();
    // заявитель хранится отдельно от авторов
    expect(certificate.fields.authors).toHaveLength(1);
    expect(certificate.fields.applicant).toEqual([{ literal: 'ООО «Ромашка»' }]);
  });

  it('разбор свободной записи сохраняет ID источника и исходник', () => {
    const free = makeFreeSource({
      text: 'Неопознанное описание без названия.',
      originalText: '[7] Неопознанное описание без названия.',
      originalNumber: 7,
      id: 's-free-1',
    });
    expect(free.id).toBe('s-free-1');
    const parsed = applyParsedFields(free, 'book', {
      title: 'Восстановленное название',
      authors: [{ family: 'Петров', given: 'П.П.' }],
      year: '2020',
      language: 'ru',
    });
    expect(parsed.id).toBe('s-free-1');
    expect(parsed.mode).toBe('structured');
    expect(parsed.originalText).toBe('[7] Неопознанное описание без названия.');
    expect(parsed.originalNumber).toBe(7);
    expect(parsed.fields.title).toBe('Восстановленное название');
    expect(parsed.fields.language).toBe('ru');
  });
});

describe('поиск и нормализация полей', () => {
  it('ищет по автору, названию, году, идентификаторам и свободному тексту', () => {
    const s = makeStructuredSource('journalArticle', {
      title: 'Термометрия живой клетки',
      authors: [{ family: 'Иванов', given: 'Иван' }],
      year: '2024',
      doi: '10.1038/nature12373',
      edn: 'PIKSZZ',
      isbn: '978-5-02-000000-0',
    });
    expect(sourceMatchesQuery(s, 'иванов 2024')).toBe(true);
    expect(sourceMatchesQuery(s, 'термометрия')).toBe(true);
    expect(sourceMatchesQuery(s, 'nature12373')).toBe(true);
    expect(sourceMatchesQuery(s, 'pikszz')).toBe(true);
    expect(sourceMatchesQuery(s, 'несуществующее')).toBe(false);
    const free = makeFreeSource({ text: 'Свободная запись про сверхпроводимость' });
    expect(sourceMatchesQuery(free, 'сверхпроводимость')).toBe(true);
    expect(sourceSearchText(s)).toContain('10.1038/nature12373');
  });

  it('нормализует DOI, arXiv ID и ввод авторов', () => {
    expect(normalizeDoi('https://doi.org/10.1038/NATURE12373.')).toBe('10.1038/NATURE12373');
    expect(normalizeDoi('doi: 10.1000/xyz')).toBe('10.1000/xyz');
    expect(normalizeDoi('не doi')).toBeNull();
    expect(normalizeArxivId('arXiv:1706.03762v5')).toBe('1706.03762');
    expect(normalizeArxivId('https://arxiv.org/abs/1706.03762')).toBe('1706.03762');
    expect(parseAuthorsInput('Иванов И.И.; Петров П. П.\nООО «Ромашка»')).toEqual([
      { family: 'Иванов', given: 'И.И.' },
      { family: 'Петров', given: 'П. П.' },
      { literal: 'ООО «Ромашка»' },
    ]);
  });

  it('cloneSource с новым ID не меняет исходник', () => {
    const src = makeStructuredSource('book', { title: 'Книга' }, { id: 's1' });
    const copy = cloneSource(src, true);
    expect(copy.id).not.toBe('s1');
    expect(copy.fields.title).toBe('Книга');
    expect(src.id).toBe('s1');
    expect(fieldHasValue(src.fields.title)).toBe(true);
    expect(sourceTitle(src)).toBe('Книга');
  });
});

describe('избранное независимо от документа', () => {
  it('звезда сохраняет независимую копию, использование копирует запись, снятие не трогает документ', () => {
    const storage = new MemoryStorage();
    const store = new FavoritesStore(storage, { now: () => '2026-12-26T12:00:00.000Z' });
    const docSource = makeStructuredSource(
      'journalArticle',
      { title: 'Оригинал', authors: [{ family: 'Иванов', given: 'И.И.' }], year: '2024' },
      { id: 's-doc' },
    );
    expect(store.isFavorite(docSource)).toBe(false);
    const fav = store.add(docSource);
    expect(store.isFavorite(docSource)).toBe(true);
    expect(fav.source.id).not.toBe(docSource.id);
    // правка документа не меняет избранное
    docSource.fields.title = 'Изменено в документе';
    expect(store.list()[0].source.fields.title).toBe('Оригинал');
    // использование избранного в новом документе даёт независимую копию с новым ID
    const doc2 = FavoritesStore.copyToDocument(fav);
    expect(doc2.id).not.toBe(fav.source.id);
    expect(doc2.fields.title).toBe('Оригинал');
    expect(doc2.provenance?.favoriteId).toBe(fav.id);
    doc2.fields.title = 'Изменено в другом документе';
    expect(store.list()[0].source.fields.title).toBe('Оригинал');
    // снятие звезды не изменяет карточки документов
    const doc3State = createDefaultState('doc-3');
    doc3State.sources = [cloneSource(doc2)];
    store.remove(fav.id);
    expect(store.list()).toHaveLength(0);
    expect(doc3State.sources[0].fields.title).toBe('Изменено в другом документе');
    expect(docSource.fields.title).toBe('Изменено в документе');
  });

  it('новый документ пуст, избранные профили/записи не попадают в DOCX', () => {
    const state = createDefaultState('doc-new');
    expect(state.sources).toEqual([]);
    expect(state.citations).toEqual([]);
    expect(state.bibliography.heading).toBe('Список литературы');
    const store = new FavoritesStore(new MemoryStorage());
    const fav = store.add(makeStructuredSource('book', { title: 'Только в избранном' }));
    expect(state.sources.find((s) => s.id === fav.source.id)).toBeUndefined();
  });

  it('резервный экспорт и импорт избранного; независимые хранилища не пересекаются', () => {
    const now = () => '2026-12-26T12:30:00.000Z';
    const s1 = new FavoritesStore(new MemoryStorage(), { now });
    const s2 = new FavoritesStore(new MemoryStorage(), { now });
    const fav = s1.add(makeStructuredSource('book', { title: 'Книга для резервной копии' }));
    expect(s2.list()).toHaveLength(0);
    const backup = JSON.parse(JSON.stringify(s1.exportBackup()));
    const res = s2.importBackup(backup, 'merge');
    expect(res.imported).toBe(1);
    expect(res.skipped).toBe(0);
    expect(s2.list()[0].source.fields.title).toBe('Книга для резервной копии');
    expect(() => s2.importBackup({ version: 99, favorites: [] })).toThrow();
    s2.list()[0].source.fields.title = 'Изменено после импорта';
    expect(s1.list()[0].source.fields.title).toBe('Книга для резервной копии');
    const docCopy = FavoritesStore.copyToDocument(fav);
    expect(docCopy.id).not.toBe(fav.source.id);
    expect(docCopy.id).not.toBe(s2.list()[0].source.id);
    // хранилище действительно пишет в KeyValueStorage
    const kv: KeyValueStorage = new MemoryStorage();
    const s3 = new FavoritesStore(kv);
    s3.add(makeStructuredSource('book', { title: 'Сохранённая' }));
    const raw = kv.getItem('bibliography.favorites.v1');
    expect(raw).toContain('Сохранённая');
  });
});
