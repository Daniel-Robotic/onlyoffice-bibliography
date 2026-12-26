import { describe, expect, it, vi } from 'vitest';
import { encode } from '../src/document/codec';
import { createDefaultState } from '../src/document/defaults';
import type { Citation, DocumentState, Source } from '../src/document/model';
import { buildSnapshotFromRaw } from '../src/onlyoffice/document';
import { diagnose, diagnoseReport, setWarningIgnored } from '../src/checks/local';
import { planUpdate } from '../src/citations/update';

function src(id: string, type: Source['type'], fields: Source['fields'], extra: Partial<Source> = {}): Source {
  return { id, type, mode: 'structured', fields, ...extra };
}

function makeStateAndSnapshot() {
  const state = createDefaultState('doc-checks');
  state.sources = [
    src('A', 'journalArticle', {
      title: 'Статья A',
      authors: [{ family: 'Иванов', given: 'И.И.' }],
      containerTitle: 'Журнал',
      year: '2024',
      pages: '10-20',
      doi: '10.1000/a',
      language: 'ru',
    }),
    src('A-dup', 'journalArticle', {
      title: 'Статья A',
      authors: [{ family: 'Иванов', given: 'И.И.' }],
      year: '2024',
      doi: '10.1000/a',
      language: 'ru',
    }),
    src('B', 'webpage', {
      title: 'Страница без даты обращения',
      url: 'https://example.org/page',
      language: 'ru',
    }),
    src('C', 'softwareCertificate', {
      title: 'Свидетельство без номера',
      language: 'ru',
      authors: [{ family: 'Петров', given: 'П.П.' }],
    }),
    {
      id: 'D',
      type: 'electronicDocument',
      mode: 'free',
      fields: { language: 'ru' },
      free: { text: 'Свободная неразобранная запись' },
    },
    src('E', 'journalArticle', { title: 'Не используется', authors: [{ family: 'Сидоров', given: 'С.С.' }], containerTitle: 'Журнал', year: '2020', pages: '1-2', language: 'ru' }),
    src('I', 'book', {}, {}),
  ];
  const citations: Citation[] = [
    { id: 'g1', items: [{ sourceId: 'A' }] },
    { id: 'g2', items: [{ sourceId: 'missing-source' }] },
    { id: 'g4', items: [{ sourceId: 'D' }] },
  ];
  state.citations = citations;
  const raw = {
    documentId: state.documentId,
    stateXml: encode(state),
    stateXmlCount: 1,
    paragraphs: [
      {
        text: 'Упоминание [1] и свободной записи [4].',
        inlineControls: [
          { tag: 'bibg:g1', internalId: '1_1', text: '[1]' },
          { tag: 'bibg:g4', internalId: '1_2', text: '[4]' },
        ],
      },
      {
        text: 'Повреждённая ссылка [9] и битая группа [?] и чужая метка.',
        inlineControls: [
          { tag: 'bibg:missing-group', internalId: '1_3', text: '[9]' },
          { tag: 'bibg:g2', internalId: '1_4', text: '[?]' },
          { tag: 'other:control', internalId: '1_5', text: 'чужое' },
        ],
      },
      {
        text: 'Текст с ручной ссылкой [5] и математическим интервалом x ∈ [2, 5], а также $[7]$.',
        inlineControls: [],
      },
    ],
    blockControls: [
      { tag: 'biblist', internalId: '2_1', paragraphCount: 2 },
      { tag: 'biblist', internalId: '2_2', paragraphCount: 1 },
    ],
  };
  const snapshot = buildSnapshotFromRaw(raw);
  return { state, snapshot };
}

describe('локальная диагностика библиографии (задача 6.1)', () => {
  it('находит ошибки, предупреждения и сведения, считает источники, группы и упоминания', () => {
    const { snapshot } = makeStateAndSnapshot();
    const report = diagnoseReport(snapshot);
    const codes = (list: typeof report.findings) => list.map((f) => f.code);

    // Ошибки: отсутствующий источник, отсутствующая группа, неполная карточка
    expect(codes(report.findings.filter((f) => f.severity === 'error'))).toEqual(
      expect.arrayContaining(['missing_source', 'missing_citation', 'invalid_source']),
    );
    // Предупреждения: дубликат, пропуски полей, дата обращения, свободная запись, ручная ссылка, дубли списков
    const warnCodes = codes(report.findings.filter((f) => f.severity === 'warning'));
    expect(warnCodes).toEqual(
      expect.arrayContaining([
        'possible_duplicate',
        'missing_field',
        'missing_access_date',
        'free_record',
        'possible_manual_citation',
        'multiple_lists',
      ]),
    );
    // Математический интервал и формула не считаются ручными ссылками
    const manual = report.findings.filter((f) => f.code === 'possible_manual_citation');
    expect(manual).toHaveLength(1);
    expect(manual[0].message).toContain('[5]');
    expect(manual.some((f) => f.message.includes('[2, 5]') || f.message.includes('$[7]$'))).toBe(false);
    // Информационный раздел: неиспользуемые источники остаются в библиотеке
    expect(codes(report.findings.filter((f) => f.severity === 'info'))).toContain('unused_source');
    // Счётчики
    expect(report.counts.sources).toBe(7);
    expect(report.counts.groups).toBe(4); // g1, g2 (битый), g4, неизвестная группа
    expect(report.counts.mentions).toBe(3); // A + missing-source + D (у неизвестной группы нет данных)
    expect(report.counts.errors).toBeGreaterThanOrEqual(3);
    expect(report.counts.warnings).toBeGreaterThanOrEqual(6);
    expect(report.counts.info).toBeGreaterThanOrEqual(1);
  });

  it('можно игнорировать отдельное предупреждение; другие проблемы остаются видны; изменение данных возвращает предупреждение', () => {
    const { snapshot } = makeStateAndSnapshot();
    const first = diagnose(snapshot);
    const freeFinding = first.find((f) => f.code === 'free_record' && f.sourceId === 'D')!;
    expect(freeFinding).toBeDefined();
    const updatedState: DocumentState = setWarningIgnored(snapshot.state, freeFinding, true);
    expect(updatedState.ignoredWarnings).toHaveLength(1);
    expect(JSON.stringify(updatedState.ignoredWarnings[0])).toContain(freeFinding.fingerprint);

    // Снимок с тем же документом, но обновлённым состоянием
    const snap2 = { ...snapshot, state: updatedState, revision: updatedState.revision };
    const second = diagnose(snap2);
    expect(second.some((f) => f.key === freeFinding.key)).toBe(false);
    // другие предупреждения и ошибки не затронуты
    expect(second.some((f) => f.code === 'possible_duplicate')).toBe(true);
    expect(second.some((f) => f.code === 'missing_source')).toBe(true);
    const report2 = diagnoseReport(snap2);
    expect(report2.counts.ignored).toBe(1);

    // Изменили текст свободной записи — отпечаток изменился, предупреждение вернулось
    const changed: DocumentState = JSON.parse(JSON.stringify(updatedState));
    changed.sources.find((s) => s.id === 'D')!.free!.text = 'Свободная запись после ручной правки';
    const snap3 = { ...snapshot, state: changed, revision: changed.revision };
    const third = diagnose(snap3);
    expect(third.some((f) => f.code === 'free_record' && f.sourceId === 'D')).toBe(true);
    // с includeIgnored видно и игнорируемое предупреждение
    const withIgnored = diagnose(snap2, { includeIgnored: true });
    expect(withIgnored.some((f) => f.key === freeFinding.key)).toBe(true);
  });

  it('битая группа не перезаписывается планом обновления, чужие метки не меняются', () => {
    const { snapshot } = makeStateAndSnapshot();
    const plan = planUpdate(snapshot);
    const writes = plan.groupWrites.map((w) => w.citationId);
    expect(writes).not.toContain('g2'); // отсутствующий источник
    expect(snapshot.foreignControls.some((f) => f.tag === 'other:control')).toBe(true);
    expect(snapshot.foreignControls.some((f) => f.tag === 'bibg:missing-group')).toBe(false);
    // неизвестная группа помечена для разбора и не перезаписывается
    const unknown = snapshot.groups.find((g) => g.tag === 'bibg:missing-group');
    expect(unknown?.known).toBe(false);
    // план не содержит операций для неизвестной группы
    expect(writes).not.toContain('missing-group');
  });

  it('диагностика локальна: не вызывает сетевые API', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { snapshot } = makeStateAndSnapshot();
    diagnose(snapshot);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
