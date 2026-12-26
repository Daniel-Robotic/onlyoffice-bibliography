import { describe, expect, it } from 'vitest';
import type { Source } from '../src/document/model';
import {
  detectFormatFromFilename,
  exportBibTeX,
  exportCslJson,
  exportRis,
  importSources,
  parseBibTeX,
  parseCslJson,
  parseRis,
} from '../src/import/files';
import { normalizeDoi, validateSource } from '../src/library/types';

function sampleSources(): Source[] {
  return [
    {
      id: 's-journal',
      type: 'journalArticle',
      mode: 'structured',
      fields: {
        title: 'Термометрия живой клетки',
        subtitle: 'Краткое сообщение',
        authors: [
          { family: 'Иванов', given: 'И.И.' },
          { family: 'Kucsko', given: 'M. A.' },
        ],
        language: 'ru',
        containerTitle: 'Nature',
        year: '2013',
        volume: '500',
        issue: '7460',
        pages: '54-58',
        doi: '10.1038/nature12373',
        url: 'https://doi.org/10.1038/nature12373',
        accessed: '2026-12-26',
        note: 'Примечание с фигурными скобками {и запятой, внутри}',
        edn: 'ABCD1234',
      },
      originalText: 'Исходный текст статьи [1]',
      provenance: { origin: 'manual' },
    },
    {
      id: 's-book',
      type: 'book',
      mode: 'structured',
      fields: {
        title: 'Основы моделирования',
        authors: [{ family: 'Смирнов', given: 'А. В.' }],
        language: 'ru',
        publisher: 'Наука',
        publisherPlace: 'Москва',
        year: '2020',
        edition: '2-е изд.',
        isbn: '978-5-02-000000-0',
        pages: '320',
        series: 'Библиотека инженера',
        doi: '10.1000/book.1',
      },
    },
    {
      id: 's-cert',
      type: 'softwareCertificate',
      mode: 'structured',
      fields: {
        title: 'Программа расчёта режимов',
        objectKind: 'Программа для ЭВМ',
        country: 'Российская Федерация',
        certificateNumber: '2026611766',
        filingDate: '2026-01-14',
        publicationDate: '2026-01-22',
        authors: [{ family: 'Сидоров', given: 'С.С.' }],
        applicant: [{ literal: 'ООО «Ромашка»' }],
        edn: 'PIKSZZ',
      },
      originalText: 'Свидетельство … – EDN PIKSZZ.',
    },
    {
      id: 's-free',
      type: 'electronicDocument',
      mode: 'free',
      fields: { language: 'ru' },
      originalText: '[7] Неразобранное описание источника.',
      originalNumber: 7,
      free: { text: 'Неразобранное описание источника.' },
    },
  ];
}

function fieldsEqual(actual: Source['fields'], expected: Source['fields'], keys: string[]) {
  const a: Record<string, unknown> = {};
  const e: Record<string, unknown> = {};
  for (const k of keys) {
    a[k] = actual[k];
    e[k] = expected[k];
  }
  expect(a).toEqual(e);
}

describe('обмен BibTeX, RIS и CSL-JSON (задача 3.6)', () => {
  it('CSL-JSON: экспорт и импорт полностью восстанавливают карточки и отчёт пуст', () => {
    const sources = sampleSources();
    const exp = exportCslJson(sources);
    expect(exp.filename).toBe('bibliography.csl.json');
    expect(exp.report.lostFields).toEqual([]);
    const json = JSON.parse(exp.content);
    expect(Array.isArray(json)).toBe(true);
    expect(json[0].DOI).toBe('10.1038/nature12373');
    expect(json[0].onlyoffice_bibliography.source.id).toBe('s-journal');
    const imp = importSources('csl-json', exp.content);
    expect(imp.warnings).toEqual([]);
    expect(imp.sources).toEqual(sources);
    expect(imp.sources.every((s) => validateSource(s).filter((i) => i.severity === 'error').length === 0)).toBe(true);
  });

  it('BibTeX: поддерживаемые поля восстанавливаются, потери перечислены', () => {
    const sources = sampleSources();
    const exp = exportBibTeX(sources);
    expect(exp.content).toContain('@article{s-journal,');
    expect(exp.content).toContain('@book{s-book,');
    expect(exp.report.lostFields).toEqual(
      expect.arrayContaining(['edn', 'originalText', 'provenance', 'filingDate', 'publicationDate']),
    );
    const imp = parseBibTeX(exp.content);
    expect(imp.sources).toHaveLength(4);
    const [j, b, c, f] = imp.sources;
    expect(j.type).toBe('journalArticle');
    expect(j.id).toBe('s-journal');
    fieldsEqual(
      j.fields,
      sources[0].fields,
      ['title', 'subtitle', 'authors', 'language', 'containerTitle', 'year', 'volume', 'issue', 'pages', 'doi', 'url', 'accessed', 'note'],
    );
    expect(j.fields.edn).toBeUndefined();
    expect(b.type).toBe('book');
    fieldsEqual(
      b.fields,
      sources[1].fields,
      ['title', 'authors', 'language', 'publisher', 'publisherPlace', 'year', 'edition', 'isbn', 'pages', 'series', 'doi'],
    );
    expect(c.type).toBe('softwareCertificate');
    expect(c.fields.title).toBe('Программа расчёта режимов');
    expect(c.fields.certificateNumber).toBe('2026611766');
    expect(c.fields.objectKind).toBe('Программа для ЭВМ');
    expect(c.fields.country).toBe('Российская Федерация');
    expect(c.fields.authors).toEqual([{ family: 'Сидоров', given: 'С.С.' }]);
    expect(c.fields.applicant).toEqual([{ literal: 'ООО «Ромашка»' }]);
    expect(c.fields.filingDate).toBeUndefined();
    expect(c.fields.publicationDate).toBeUndefined();
    expect(c.fields.registrationDate).toBeUndefined();
    expect(f.mode).toBe('free');
    expect(f.free?.text).toBe('Неразобранное описание источника.');
    expect(f.originalText).toBe('Неразобранное описание источника.');
  });

  it('BibTeX: разбирает стандартный внешний файл с вложенными скобками и авторами', () => {
    const bib = `@article{key1,
  author = {Petrov, P. P. and Smith, John},
  title = {A {Nested {Brace}} Study},
  journal = {Journal of Tests},
  year = {2021},
  volume = {12},
  number = {3},
  pages = {45--67},
  doi = {https://doi.org/10.1000/test.1},
  url = {https://example.org/a},
  urldate = {2026-12-26}
}
@misc{key2,
  title = {Свободная запись},
  onlyoffice-type = {free}
}`;
    const { sources, warnings } = parseBibTeX(bib);
    expect(warnings).toEqual([]);
    expect(sources).toHaveLength(2);
    const s = sources[0];
    expect(s.id).toBe('key1');
    expect(s.type).toBe('journalArticle');
    expect(s.fields.title).toBe('A {Nested {Brace}} Study');
    expect(s.fields.authors).toEqual([
      { family: 'Petrov', given: 'P. P.' },
      { family: 'Smith', given: 'John' },
    ]);
    expect(s.fields.pages).toBe('45-67');
    expect(normalizeDoi(String(s.fields.doi))).toBe('10.1000/test.1');
    expect(sources[1].mode).toBe('free');
    expect(sources[1].free?.text).toBe('Свободная запись');
  });

  it('RIS: поддерживаемые поля восстанавливаются, потери перечислены', () => {
    const sources = sampleSources();
    const exp = exportRis(sources);
    expect(exp.content).toContain('TY  - JOUR');
    expect(exp.content).toContain('ER  -');
    expect(exp.report.lostFields).toEqual(expect.arrayContaining(['edn', 'originalText', 'provenance']));
    const imp = parseRis(exp.content);
    expect(imp.warnings).toEqual([]);
    expect(imp.sources).toHaveLength(4);
    const [j, b, c, f] = imp.sources;
    expect(j.type).toBe('journalArticle');
    expect(j.id).toBe('s-journal');
    fieldsEqual(
      j.fields,
      sources[0].fields,
      ['title', 'subtitle', 'authors', 'language', 'containerTitle', 'year', 'volume', 'issue', 'pages', 'doi', 'url', 'accessed', 'note'],
    );
    expect(b.type).toBe('book');
    fieldsEqual(
      b.fields,
      sources[1].fields,
      ['title', 'authors', 'language', 'publisher', 'publisherPlace', 'year', 'edition', 'isbn', 'pages', 'series', 'doi'],
    );
    expect(c.type).toBe('softwareCertificate');
    expect(c.fields.certificateNumber).toBe('2026611766');
    expect(c.fields.objectKind).toBe('Программа для ЭВМ');
    expect(c.fields.country).toBe('Российская Федерация');
    expect(c.fields.filingDate).toBe('2026-01-14');
    expect(c.fields.publicationDate).toBe('2026-01-22');
    expect(c.fields.registrationDate).toBeUndefined();
    expect(c.fields.applicant).toEqual([{ literal: 'ООО «Ромашка»' }]);
    expect(c.fields.authors).toEqual([{ family: 'Сидоров', given: 'С.С.' }]);
    expect(f.mode).toBe('free');
    expect(f.free?.text).toBe('Неразобранное описание источника.');
  });

  it('RIS: разбирает несколько записей и повторяющихся авторов', () => {
    const ris = `TY  - JOUR
AU  - Иванов, И.И.
AU  - Петров, П.П.
TI  - Название статьи
JO  - Журнал
PY  - 2024
VL  - 12
IS  - 3
SP  - 10
EP  - 20
DO  - 10.1000/ris.1
ER  - 

TY  - BOOK
AU  - Smith, John
TI  - A Book
PB  - Publisher
PY  - 2020
SN  - 978-5-02-000000-0
ER  - `;
    const { sources } = parseRis(ris);
    expect(sources).toHaveLength(2);
    expect(sources[0].fields.authors).toEqual([
      { family: 'Иванов', given: 'И.И.' },
      { family: 'Петров', given: 'П.П.' },
    ]);
    expect(sources[0].fields.pages).toBe('10-20');
    expect(sources[0].fields.containerTitle).toBe('Журнал');
    expect(sources[1].type).toBe('book');
    expect(sources[1].fields.publisher).toBe('Publisher');
    expect(sources[1].fields.isbn).toBe('978-5-02-000000-0');
  });

  it('CSL-JSON: читает внешний файл без расширения плагина', () => {
    const json = JSON.stringify([
      {
        id: 'ext-1',
        type: 'article-journal',
        title: 'External article',
        author: [{ family: 'Petrov', given: 'P. P.' }],
        'container-title': 'Journal',
        volume: '3',
        issue: '2',
        page: '11-19',
        issued: { 'date-parts': [[2022, 4, 5]] },
        DOI: '10.1000/ext.1',
        URL: 'https://example.org/ext',
        language: 'en',
      },
      {
        id: 'ext-2',
        type: 'document',
        note: 'Свободная внешняя запись',
      },
    ]);
    const { sources, warnings } = parseCslJson(json);
    expect(warnings).toEqual([]);
    expect(sources).toHaveLength(2);
    expect(sources[0].type).toBe('journalArticle');
    expect(sources[0].fields.title).toBe('External article');
    expect(sources[0].fields.authors).toEqual([{ family: 'Petrov', given: 'P. P.' }]);
    expect(sources[0].fields.containerTitle).toBe('Journal');
    expect(sources[0].fields.pages).toBe('11-19');
    expect(sources[0].fields.year).toBe('2022');
    expect(sources[0].fields.date).toBe('2022-04-05');
    expect(sources[0].fields.doi).toBe('10.1000/ext.1');
    expect(sources[1].mode).toBe('free');
    expect(sources[1].free?.text).toBe('Свободная внешняя запись');
  });

  it('определяет формат по расширению и сообщает о повреждённом файле', () => {
    expect(detectFormatFromFilename('refs.bib')).toBe('bibtex');
    expect(detectFormatFromFilename('refs.ris')).toBe('ris');
    expect(detectFormatFromFilename('refs.json')).toBe('csl-json');
    expect(detectFormatFromFilename('refs.txt')).toBeNull();
    const bad = importSources('csl-json', '{not json');
    expect(bad.sources).toEqual([]);
    expect(bad.warnings[0]).toMatch(/JSON/i);
  });
});
