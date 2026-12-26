import { describe, expect, it } from 'vitest';
import {
  CodecError,
  UnsupportedSchemaVersionError,
  decode,
  encode,
  readSchemaVersion,
} from '../src/document/codec';
import { createDefaultState } from '../src/document/defaults';
import {
  BIB_NAMESPACE,
  CITATION_TAG_PREFIX,
  LIST_TAG,
  SCHEMA_VERSION,
  type DocumentState,
  type Source,
} from '../src/document/model';
import { buildSnapshotFromRaw, readSnapshot } from '../src/onlyoffice/document';
import { setOfficeBridge, type OfficeBridge, type RawDocument } from '../src/onlyoffice/bridge';
import { cloneProfile } from '../src/styles/profile';

function richState(): DocumentState {
  const base = createDefaultState('doc-fixed-1');
  const sources: Source[] = [
    {
      id: 's-a',
      type: 'monograph',
      mode: 'structured',
      originalText: 'Иванов И.И. Книга. — М.: Наука, 2020. — 320 с.',
      originalNumber: 7,
      fields: {
        title: 'Книга первая',
        subtitle: 'подзаголовок',
        language: 'ru',
        authors: [
          { family: 'Иванов', given: 'Иван Иванович' },
          { literal: 'Институт прикладной математики' },
        ],
        editors: [{ family: 'Петров', given: 'П.П.' }],
        translators: [{ family: 'Smith', given: 'J.' }],
        publisher: 'Наука',
        publisherPlace: 'Москва',
        year: '2020',
        date: '2020-05-01',
        accessed: '2026-12-26',
        edition: '2-е изд., перераб. и доп.',
        series: 'Библиотека учёного',
        numberOfVolumes: '3',
        volumeNumber: '2',
        extent: '320 с.',
        doi: '10.1000/test.1',
        edn: 'ABCD1234',
        isbn: '978-5-02-000000-0',
        issn: '0000-0000',
        arxiv: '2001.00001',
        url: 'https://example.org/book',
        note: 'Примечание < & "кавычки"',
        customHiddenField: 'сохранённое скрытое значение',
      },
      extensions: { custom: { nested: [1, 2, 3] } },
      provenance: { origin: 'manual', importedAt: '2026-12-26T10:00:00.000Z', raw: 'raw' },
      marked: true,
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T10:01:00.000Z',
    },
    {
      id: 's-free',
      type: 'webpage',
      mode: 'free',
      fields: { language: 'ru' },
      originalText: '[5] Неразобранное описание без полей.',
      originalNumber: 5,
      free: { text: 'Неразобранное описание без полей.', sortKey: 'Неразобранное' },
      provenance: { origin: 'import', provider: 'gost-local' },
    },
    {
      id: 's-cert',
      type: 'softwareCertificate',
      mode: 'structured',
      fields: {
        title: 'Программа для расчёта',
        objectKind: 'Программа для ЭВМ',
        country: 'Российская Федерация',
        certificateNumber: '2026611766',
        applicationNumber: '2026611001',
        filingDate: '2026-01-14',
        publicationDate: '2026-01-22',
        registrationDate: '2026-01-20',
        authors: [{ family: 'Сидоров', given: 'Сергей Сергеевич' }],
        applicant: [{ literal: 'ООО «Ромашка»' }],
        rightsholder: [{ literal: 'ООО «Ромашка»' }],
        edn: 'PIKSZZ',
      },
    },
  ];
  const profile = cloneProfile(base.styleSnapshot.profile);
  profile.name = 'Пользовательский профиль';
  profile.overrides = {
    ...profile.overrides,
    includeDoi: true,
    abbreviations: { journal: 'ж.' },
    typeTemplates: {
      journalArticle: {
        type: 'journalArticle',
        separator: '. ',
        fields: [
          { field: 'authors', maxAuthors: 2, initials: true },
          { field: 'title', italic: true },
          { field: 'containerTitle', prefix: '// ', abbreviate: true },
          { field: 'year', prefix: '— ' },
        ],
      },
    },
  };
  return {
    ...base,
    revision: 12,
    sources,
    citations: [
      {
        id: 'g1',
        items: [
          { sourceId: 's-a', locatorType: 'page', locator: '25-30', prefix: 'см. ', suffix: '' },
          { sourceId: 's-free', locatorType: 'chapter', locator: '2' },
        ],
      },
      { id: 'g2', items: [{ sourceId: 's-cert' }] },
    ],
    bibliography: {
      heading: 'Литература',
      includeMode: 'citedMarked',
      sortMode: 'author',
      languageGrouping: 'ruFirst',
      manualOrder: ['s-cert', 's-a'],
      paragraph: {
        fontFamily: 'Times New Roman',
        fontSizePt: 14,
        lineSpacing: 1.5,
        spaceAfterPt: 6,
        leftIndentPt: 12,
        hangingIndentPt: -12,
        alignment: 'justify',
        numbering: 'bracket',
      },
    },
    styleSnapshot: {
      profileId: 'custom-profile-1',
      name: 'Пользовательский профиль',
      mode: 'extended',
      baseProfileId: 'gost-r-7-0-100-2018-numeric',
      profile,
      sourceCsl: {
        id: 'http://example.org/style',
        title: 'Custom',
        authors: 'Author',
        license: 'CC BY-SA 3.0',
        updated: '2026-01-01',
        fileName: 'custom.csl',
      },
      derivedProfile: { includeDoi: true, includeEdn: true, maxAuthors: 3 },
      updatedAt: '2026-12-26T11:00:00.000Z',
    },
    settings: {
      uiLanguage: 'ru',
      confirmRemoveLast: true,
      quickSearchHotkey: 'Ctrl+K',
      autoUpdateOnEvents: true,
      lastExportFormat: 'csl-json',
      customSetting: { nested: true },
    },
    ignoredWarnings: [
      { key: 'dup:s-a:s-b', fingerprint: 'fp-1', ignoredAt: '2026-12-26T11:01:00.000Z' },
    ],
    updatedAt: '2026-12-26T12:00:00.000Z',
  };
}

describe('codec состояния документа', () => {
  it('roundtrip encode/decode сохраняет все поля, свободные записи и стиль', () => {
    const state = richState();
    const xml = encode(state);
    expect(xml).toContain(`xmlns:bib="${BIB_NAMESPACE}"`);
    expect(xml).toContain(`schemaVersion="${SCHEMA_VERSION}"`);
    expect(readSchemaVersion(xml)).toBe(SCHEMA_VERSION);
    const decoded = decode(xml);
    expect(decoded).toEqual(state);
    expect(decoded.styleSnapshot.profile.overrides?.typeTemplates?.journalArticle).toBeDefined();
    expect(decoded.sources[0].fields.language).toBe('ru');
    expect(decoded.sources[1].mode).toBe('free');
    expect(decoded.sources[1].free?.text).toBe('Неразобранное описание без полей.');
  });

  it('roundtrip выдерживает специальные символы и большой объём', () => {
    const state = richState();
    state.sources[0].fields.note = '& < > " \' \u2028\u2029 ' + 'x'.repeat(60000);
    const decoded = decode(encode(state));
    expect(decoded).toEqual(state);
  });

  it('неизвестная версия схемы запрещает чтение и запись', () => {
    const state = richState();
    const xml = encode(state).replace(`schemaVersion="${SCHEMA_VERSION}"`, 'schemaVersion="2"');
    expect(() => decode(xml)).toThrow(UnsupportedSchemaVersionError);
    const future = { ...state, schemaVersion: 2 };
    expect(() => decode(encode(future))).toThrow(UnsupportedSchemaVersionError);
  });

  it('отклоняет DTD/сущности, повреждённый JSON и неверный namespace', () => {
    const xml = encode(richState());
    expect(() => decode(`<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>${xml}`)).toThrow(CodecError);
    expect(() => decode(xml.replace('encoding="json">', 'encoding="json">{bad'))).toThrow(CodecError);
    expect(() => decode(xml.replace(BIB_NAMESPACE, 'urn:foreign'))).toThrow(CodecError);
    expect(() => decode('<other/>')).toThrow(CodecError);
    expect(() => decode('')).toThrow(CodecError);
  });

  it('не принимает повреждённое состояние без обязательных полей', () => {
    const state = richState();
    const broken = { ...state, citations: undefined };
    const xml = `<bib:state xmlns:bib="${BIB_NAMESPACE}" schemaVersion="1"><bib:payload encoding="json">${JSON.stringify(
      broken,
    ).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</bib:payload></bib:state>`;
    expect(() => decode(xml)).toThrow(CodecError);
  });
});

function rawDoc(stateXml: string | null, overrides: Partial<RawDocument> = {}): RawDocument {
  return {
    documentId: 'doc-fixed-1',
    stateXml,
    stateXmlCount: stateXml ? 1 : 0,
    paragraphs: [],
    blockControls: [],
    ...overrides,
  };
}

describe('readSnapshot: порядок, копии и чужие метки', () => {
  it('возвращает ревизию и реальный порядок групп; копия получает новый ID при том же источнике', async () => {
    const state = richState();
    state.citations = [
      { id: 'g1', items: [{ sourceId: 's-a', locatorType: 'page', locator: '42' }] },
      { id: 'g2', items: [{ sourceId: 's-cert' }] },
    ];
    state.citations.push({ id: 'g3', items: [{ sourceId: 's-a' }] });
    state.citations = state.citations.filter((c) => c.id !== 'g3');
    const raw = rawDoc(encode(state), {
      paragraphs: [
        {
          text: 'Первый абзац',
          inlineControls: [{ tag: `${CITATION_TAG_PREFIX}g1`, internalId: '1_1', text: '[10]' }],
        },
        {
          text: 'Таблица',
          inTable: true,
          inlineControls: [{ tag: 'foreign:keep', internalId: '1_2', text: 'чужой' }],
        },
        {
          text: 'Второй абзац',
          inlineControls: [
            { tag: `${CITATION_TAG_PREFIX}g2`, internalId: '1_3', text: '[2]' },
            { tag: `${CITATION_TAG_PREFIX}g1`, internalId: '1_4', text: '[10]' },
          ],
        },
      ],
      blockControls: [
        { tag: 'foreign-block', internalId: '2_1', text: 'чужой блок' },
        { tag: LIST_TAG, internalId: '2_2', paragraphCount: 2 },
      ],
    });
    const fr = buildSnapshotFromRaw(raw);
    expect(fr.revision).toBe(12);
    expect(fr.hasStateXml).toBe(true);
    expect(fr.groups.map((g) => g.citationId)).toEqual(['g1', 'g2', 'g1c1']);
    expect(fr.orderedGroupIds).toEqual(['g1', 'g2', 'g1c1']);
    expect(fr.pendingNormalization).toBe(true);
    const original = fr.groups[0];
    const copy = fr.groups[2];
    expect(copy.citationId).not.toBe(original.citationId);
    expect(copy.copied).toBe(true);
    expect(copy.copiedFrom).toBe('g1');
    expect(copy.sourceIds).toEqual(original.sourceIds);
    expect(copy.sourceIds).toEqual(['s-a']);
    expect(copy.text).toBe('[10]');
    expect(fr.foreignControls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'inline', tag: 'foreign:keep' }),
        expect.objectContaining({ kind: 'block', tag: 'foreign-block' }),
      ]),
    );
    expect(fr.listControls).toHaveLength(1);
    expect(fr.listControls[0].tag).toBe(LIST_TAG);
    // состояние клонировано: в citations появилась новая группа с тем же sourceId
    const cloned = fr.state.citations.find((c) => c.id === 'g1c1');
    expect(cloned?.items[0].sourceId).toBe('s-a');
    expect(cloned?.items[0].locator).toBe('42');
  });

  it('неизвестный тег группы помечается для разбора и не перезаписывается', () => {
    const state = richState();
    const raw = rawDoc(encode(state), {
      paragraphs: [
        {
          text: 'Текст',
          inlineControls: [
            { tag: `${CITATION_TAG_PREFIX}unknown99`, internalId: '1_1', text: '[9]' },
            { tag: 'word:control', internalId: '1_2', text: 'чужое' },
          ],
        },
      ],
    });
    const fr = buildSnapshotFromRaw(raw);
    expect(fr.groups).toHaveLength(1);
    expect(fr.groups[0]).toMatchObject({ known: false, broken: true, tag: `${CITATION_TAG_PREFIX}unknown99` });
    expect(fr.orderedGroupIds).toEqual([]);
    expect(fr.issues.some((i) => i.code === 'missing_citation' && i.severity === 'error')).toBe(true);
    expect(fr.foreignControls.some((f) => f.tag === 'word:control')).toBe(true);
  });

  it('пустой документ без XML состояния даёт пустую библиотеку', async () => {
    const fake: OfficeBridge = {
      capabilities: { atomicTransaction: true, undo: true },
      async readRaw() {
        return rawDoc(null, { documentId: undefined });
      },
    };
    setOfficeBridge(fake);
    const snapshot = await readSnapshot();
    expect(snapshot.hasStateXml).toBe(false);
    expect(snapshot.state.sources).toEqual([]);
    expect(snapshot.state.citations).toEqual([]);
    expect(snapshot.state.styleSnapshot.mode).toBe('strict');
    expect(snapshot.state.bibliography.includeMode).toBe('cited');
    setOfficeBridge(null);
  });

  it('неизвестная версия состояния в документе останавливает чтение', async () => {
    const xml = encode(richState()).replace('schemaVersion="1"', 'schemaVersion="99"');
    const fake: OfficeBridge = {
      capabilities: { atomicTransaction: true, undo: true },
      async readRaw() {
        return rawDoc(xml);
      },
    };
    setOfficeBridge(fake);
    await expect(readSnapshot()).rejects.toThrow(UnsupportedSchemaVersionError);
    setOfficeBridge(null);
  });

  it('дублирующиеся XML-части помечают документ только для чтения', () => {
    const fr = buildSnapshotFromRaw(rawDoc(encode(richState()), { stateXmlCount: 2 }));
    expect(fr.readOnly).toBe(true);
    expect(fr.issues.some((i) => i.code === 'duplicate_state_parts')).toBe(true);
  });
});
