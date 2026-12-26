import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import CSL from 'citeproc';
import type { Citation, OrderedLibrary, Source, SourceType } from '../src/document/model';
import { createDefaultState } from '../src/document/defaults';
import { SOURCE_TYPES, getTypeDef, validateSource } from '../src/library/types';
import {
  exportProfileBundle,
  exportProfileCsl,
  importProfileBundle,
  parseCslStyle,
} from '../src/styles/csl';
import {
  computeCslOrder,
  defaultTemplateForType,
  parseCslHtml,
  renderBibliography,
  runsToText,
  sourceToCslItem,
} from '../src/styles/render';
import { getBundledProfile, listBundledProfiles, BUNDLED_PROFILES, getDefaultBundledProfile } from '../src/styles/profiles';
import {
  cloneProfile,
  DEFAULT_CITATION_FORMAT,
  mergeProfile,
  type Profile,
  type TextRun,
} from '../src/styles/profile';
import { getLocaleXml } from '../src/styles/locales';

const records: Source[] = JSON.parse(
  readFileSync(resolve(__dirname, 'fixtures/styles/records.json'), 'utf8'),
);

function makeOrder(sources: Source[], orderIds?: string[]): OrderedLibrary {
  const sourcesById: Record<string, Source> = {};
  for (const s of sources) sourcesById[s.id] = s;
  const order = orderIds || sources.map((s) => s.id);
  const numbers: Record<string, number> = {};
  order.forEach((id, i) => {
    numbers[id] = i + 1;
  });
  return {
    order,
    numbers,
    sourcesById,
    citedIds: order,
    firstMentionIds: order,
    includedIds: order,
  };
}

function text(runs: TextRun[]): string {
  return runs.map((r) => r.text).join('');
}

function directCiteprocBibliography(items: Record<string, unknown>[], ids: string[], profile: Profile): string[] {
  const map = new Map(items.map((i) => [String(i.id), i]));
  const engine = new CSL.Engine(
    {
      retrieveLocale: (lang: string) => getLocaleXml(lang || profile.cslLocale || 'ru-RU'),
      retrieveItem: (id: string) => map.get(id),
    },
    profile.cslXml!,
    profile.cslLocale || 'ru-RU',
  );
  engine.setOutputFormat('html');
  engine.updateItems(ids);
  const bib = engine.makeBibliography();
  return (bib?.[1] || []) as string[];
}

function directCiteprocById(items: Record<string, unknown>[], ids: string[], profile: Profile): Map<string, string> {
  const map = new Map(items.map((i) => [String(i.id), i]));
  const engine = new CSL.Engine(
    {
      retrieveLocale: (lang: string) => getLocaleXml(lang || profile.cslLocale || 'ru-RU'),
      retrieveItem: (id: string) => map.get(id),
    },
    profile.cslXml!,
    profile.cslLocale || 'ru-RU',
  );
  engine.setOutputFormat('html');
  engine.updateItems(ids);
  const bib = engine.makeBibliography();
  const out = new Map<string, string>();
  const entryIds: unknown[] = bib?.[0]?.entry_ids || [];
  const entries: string[] = bib?.[1] || [];
  entryIds.forEach((entry, i) => {
    const id = Array.isArray(entry) ? String(entry[0]) : String(entry);
    out.set(id, entries[i] || '');
  });
  return out;
}

describe('профили стилей и нормативная база (задачи 5.1–5.2)', () => {
  it('включает все заявленные профили с атрибуцией, лицензией и статусом проверки', () => {
    const ids = BUNDLED_PROFILES.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'gost-r-7-0-100-2018-numeric',
        'gost-r-7-0-100-2018-alphabetical',
        'gost-dissertation',
        'gost-research-report',
        'ieee',
        'vancouver',
        'nature',
        'elsevier',
        'springer',
        'acs',
      ]),
    );
    for (const p of BUNDLED_PROFILES) {
      expect(p.cslXml, p.id).toBeTruthy();
      expect(p.sources?.length, p.id).toBeGreaterThan(0);
      expect(p.license, p.id).toBeTruthy();
      expect(p.attribution, p.id).toBeTruthy();
      expect(p.verification, p.id).toBe('experimental');
      expect(p.verificationNote, p.id).toMatch(/эксперимент|ГОСТ|не гарантирует/i);
    }
    // исходный приложенный CSL не изменён
    const attached = readFileSync(resolve(__dirname, '../src/styles/csl/gost-r-7-0-100-2018-numeric-alphabetical.csl'), 'utf8');
    expect(getBundledProfile('gost-r-7-0-100-2018-numeric')!.cslXml).toBe(attached);
    expect(attached).toContain('Roman Raspopov');
    expect(attached).toContain('Creative Commons Attribution-Share Alike 3.0');
  });

  it('разбирает приложенный CSL, отклоняет авторско-годовые и повреждённые стили без изменения документа', () => {
    const attached = readFileSync(resolve(__dirname, '../src/styles/csl/gost-r-7-0-100-2018-numeric-alphabetical.csl'), 'utf8');
    const ok = parseCslStyle(attached);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.info.citationFormat).toBe('numeric');
      expect(ok.info.title).toContain('gost-r-7-0-100-2018');
      expect(ok.info.authors.join(' ')).toContain('Roman Raspopov');
      expect(ok.profile.cslXml).toBe(attached);
      expect(ok.profile.verification).toBe('experimental');
    }

    const state = createDefaultState('doc-style-unchanged');
    const before = JSON.parse(JSON.stringify(state));

    const authorDate = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
  <info><title>Author Date Style</title><id>http://example.org/author-date</id>
    <category citation-format="author-date"/></info>
  <citation><layout><text variable="author"/><date variable="issued"/></layout></citation>
  <bibliography><layout><text variable="title"/></layout></bibliography>
</style>`;
    const rejected = parseCslStyle(authorDate);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error).toMatch(/только с числовыми|numeric/i);

    const noteStyle = `<?xml version="1.0"?><style xmlns="http://purl.org/net/xbiblio/csl" class="note" version="1.0"><info><title>Note</title><id>x</id><category citation-format="note"/></info><citation><layout><text variable="citation-number"/></layout></citation><bibliography><layout><text variable="title"/></layout></bibliography></style>`;
    expect(parseCslStyle(noteStyle).ok).toBe(false);

    const brokenXml = `<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0"><info><title>Broken</title>`;
    expect(parseCslStyle(brokenXml).ok).toBe(false);

    const withEntity = `<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>${attached}`;
    expect(parseCslStyle(withEntity).ok).toBe(false);

    const future = attached.replace('version="1.0"', 'version="2.0"');
    expect(parseCslStyle(future).ok).toBe(false);

    // документ не изменился
    expect(state).toEqual(before);
  });

  it('строгий режим приложенного CSL: вывод совпадает с эталоном процессора, DOI не добавляется', () => {
    const profile = cloneProfile(getBundledProfile('gost-r-7-0-100-2018-numeric')!);
    profile.mode = 'strict';
    const order = makeOrder(records);
    const rendered = renderBibliography(order, profile);
    expect(rendered).toHaveLength(records.length);
    // Сверка с прямым запуском citeproc-js на тех же элементах CSL.
    const items = records
      .filter((s) => s.mode !== 'free')
      .map((s) => ({ ...sourceToCslItem(s, profile), id: s.id }));
    const ids = records.filter((s) => s.mode !== 'free').map((s) => s.id);
    const byId = directCiteprocById(items, ids, profile);
    const previewOrder = makeOrder(records);
    for (let i = 0; i < records.length; i++) {
      const src = records[i];
      if (src.mode === 'free') {
        expect(text(rendered[i]).endsWith(src.free!.text)).toBe(true);
        expect(text(rendered[i]).startsWith(`${previewOrder.numbers[src.id]}.`)).toBe(true);
      } else {
        const refRuns = parseCslHtml(byId.get(src.id) || '', { stripNumber: true });
        const body = text(refRuns.runs);
        const out = text(rendered[i]);
        // Форматирование записи (без номера) совпадает с выводом процессора CSL.
        expect(out.endsWith(body)).toBe(true);
        // Номер берётся из логического порядка списка (в т.ч. первый упоминание).
        const prefix = out.slice(0, out.length - body.length);
        expect(prefix).toMatch(new RegExp(`^\\s*${previewOrder.numbers[src.id]}\\b`));
      }
    }
    // DOI есть в карточке, но исходный стиль его не выводит.
    const enArticleIdx = records.findIndex((r) => r.id === 'en-article-4');
    expect(records[enArticleIdx].fields.doi).toBe('10.1038/nature12373');
    expect(text(rendered[enArticleIdx])).not.toContain('10.1038/nature12373');
    expect(text(rendered[enArticleIdx])).not.toMatch(/DOI/i);
    // Русский остаётся в канонических данных, но адаптируется для CSL (пустой язык).
    const ruItem = sourceToCslItem(records[0], profile);
    expect(ruItem.language).toBeUndefined();
    expect(records[0].fields.language).toBe('ru');
    const freeIdx = records.findIndex((r) => r.id === 'free-1');
    expect(text(rendered[freeIdx]).endsWith('Свободная запись, которая не меняется при смене стиля.')).toBe(true);
  });

  it('фикстуры 1, 3, 4 и 5 авторов дают осмысленный вывод по правилам стиля', () => {
    const profile = cloneProfile(getBundledProfile('gost-r-7-0-100-2018-numeric')!);
    profile.mode = 'strict';
    const rendered = renderBibliography(makeOrder(records), profile);
    const byId = new Map(records.map((r, i) => [r.id, text(rendered[i])]));
    // 1 автор — описание начинается с автора
    expect(byId.get('ru-book-1')).toContain('Гильберт');
    expect(byId.get('ru-article-3')).toContain('Иванов');
    // 4 и 5 авторов ([и др.] при 4+): заглавие/авторы по правилам стиля
    expect(byId.get('en-article-4')).toContain('Kucsko');
    expect(byId.get('en-article-5')).toContain('Vaswani');
    expect(byId.get('en-article-5')).toMatch(/и др\.|\[et al\.\]/);
    // Веб-ресурс содержит URL и дату обращения
    expect(byId.get('ru-web')).toContain('https://elibrary.ru/');
    expect(byId.get('ru-web')).toContain('26.12.2026');
  });

  it('все профили форматируют смешанную библиотеку без ошибок; IEEE/Nature/ACS дают числовые описания', () => {
    const order = makeOrder(records.filter((r) => r.id !== 'free-1'));
    for (const p of listBundledProfiles()) {
      p.mode = 'strict';
      const rendered = renderBibliography(order, p);
      expect(rendered, p.id).toHaveLength(order.order.length);
      expect(rendered.every((entry) => text(entry).length > 0), p.id).toBe(true);
    }
    const ieee = cloneProfile(getBundledProfile('ieee')!);
    ieee.mode = 'strict';
    const ieeeOut = renderBibliography(makeOrder(records.filter((r) => r.id === 'en-article-4')), ieee);
    expect(text(ieeeOut[0])).toContain('Nanometre-scale thermometry');
    expect(text(ieeeOut[0])).toContain('Nature');
  });

  it('сортировка CSL возвращает стабильный порядок процессора', () => {
    const profile = cloneProfile(getBundledProfile('gost-r-7-0-100-2018-alphabetical')!);
    const sources = records.filter((r) => r.mode !== 'free');
    const o1 = computeCslOrder(sources, profile);
    const o2 = computeCslOrder(sources, profile);
    expect(o1).toEqual(o2);
    expect(new Set(o1).size).toBe(sources.length);
    // Русскоязычные идут раньше иностранных по правилам приложенного стиля.
    const ru = sources.find((s) => s.id === 'ru-book-1')!;
    const en = sources.find((s) => s.id === 'en-article-4')!;
    expect(o1.indexOf(ru.id)).toBeLessThan(o1.indexOf(en.id));
  });
});

describe('расширенный режим, DOI/EDN и специальные шаблоны (задачи 5.2–5.3)', () => {
  it('строгий режим скрывает дополнения, расширенный показывает DOI, EDN и шаблон свидетельства; возврат сохраняет настройки', () => {
    const base = cloneProfile(getBundledProfile('gost-r-7-0-100-2018-numeric')!);
    base.mode = 'extended';
    base.overrides = {
      ...(base.overrides || {}),
      includeDoi: true,
      includeEdn: true,
      specialTemplates: { softwareCertificate: true, patent: true, gostStandard: true },
    };
    const order = makeOrder(records);
    const extended = renderBibliography(order, base);
    const extendedById = new Map(records.map((r, i) => [r.id, text(extended[i])]));
    // Свидетельство: номер, обе даты, авторы, заявитель, EDN, DOI; дата регистрации не выдумана.
    const cert = extendedById.get('cert-1')!;
    expect(cert).toContain('Свидетельство о государственной регистрации программы для ЭВМ');
    expect(cert).toContain('№ 2026611766');
    expect(cert).toContain('Российская Федерация');
    expect(cert).toContain('«Программа расчёта режимов»');
    expect(cert).toContain('заявл. 14.01.2026');
    expect(cert).toContain('опубл. 22.01.2026');
    expect(cert).toContain('Сидоров');
    expect(cert).toContain('заявитель');
    expect(cert).toContain('ООО «Ромашка»');
    expect(cert).toContain('EDN PIKSZZ');
    expect(cert).toContain('DOI: 10.1000/cert.1');
    expect(cert).not.toContain('зарегистр.');
    // Статья с DOI получает DOI только в расширенном режиме
    expect(extendedById.get('en-article-4')).toContain('DOI: 10.1038/nature12373');
    const strict = cloneProfile(base);
    strict.mode = 'strict';
    const strictOut = renderBibliography(order, strict);
    const strictById = new Map(records.map((r, i) => [r.id, text(strictOut[i])]));
    expect(strictById.get('en-article-4')).not.toContain('DOI');
    expect(strictById.get('cert-1')).not.toContain('EDN');
    expect(strictById.get('cert-1')).not.toContain('Свидетельство о государственной регистрации');
    // Возврат в строгий режим не удаляет настройки из производного профиля
    expect(strict.overrides?.includeDoi).toBe(true);
    expect(strict.overrides?.specialTemplates?.softwareCertificate).toBe(true);
    // Повторное включение расширенного режима даёт тот же результат
    const again = cloneProfile(strict);
    again.mode = 'extended';
    expect(text(renderBibliography(order, again)[records.findIndex((r) => r.id === 'cert-1')])).toBe(cert);
  });

  it('расширенные шаблоны патента, ГОСТ, диссертации, отчёта, ПО и веб-ресурса содержат реквизиты', () => {
    const profile = cloneProfile(getBundledProfile('gost-r-7-0-100-2018-numeric')!);
    profile.mode = 'extended';
    profile.overrides = {
      ...(profile.overrides || {}),
      includeDoi: true,
      includeEdn: true,
      specialTemplates: {
        patent: true,
        gostStandard: true,
        dissertation: true,
        researchReport: true,
        software: true,
        webpage: true,
      },
    };
    const rendered = renderBibliography(makeOrder(records), profile);
    const byId = new Map(records.map((r, i) => [r.id, text(rendered[i])]));
    expect(byId.get('patent-1')).toContain('2801234');
    expect(byId.get('patent-1')).toContain('заявитель');
    expect(byId.get('patent-1')).toContain('опубл. 10.03.2023');
    expect(byId.get('gost-1')).toContain('ГОСТ Р 7.0.100–2018');
    expect(byId.get('gost-1')).toContain('введ. 01.07.2019');
    expect(byId.get('diss-1')).toContain('дис.');
    expect(byId.get('diss-1')).toContain('05.13.01');
    expect(byId.get('diss-1')).toContain('150 с.');
    expect(byId.get('report-1')).toContain('отчёт о НИР');
    expect(byId.get('report-1')).toContain('рук. Сидоров');
    expect(byId.get('software-1')).toContain('Версия 1.0.0');
    expect(byId.get('ru-web')).toContain('URL: https://elibrary.ru/');
    expect(byId.get('ru-web')).toContain('дата обращения: 26.12.2026');
    // свободная запись не меняется даже в расширенном режиме
    expect((byId.get('free-1') || '').endsWith('Свободная запись, которая не меняется при смене стиля.')).toBe(true);
  });

  it('конструктор: порядок полей, курсив, пунктуация, пустое поле и сохранение/импорт профиля', () => {
    const base = cloneProfile(getBundledProfile('gost-r-7-0-100-2018-numeric')!);
    base.mode = 'extended';
    base.overrides = {
      ...(base.overrides || {}),
      includeDoi: false,
      includeEdn: false,
      typeTemplates: {
        journalArticle: {
          type: 'journalArticle',
          separator: '. ',
          fields: [
            { field: 'authors', maxAuthors: 2, initials: true },
            { field: 'title' },
            { field: 'containerTitle', italic: true },
            { field: 'volume', prefix: 'Т. ' },
            { field: 'pages', prefix: 'С. ' },
          ],
        },
      },
    };
    const source: Source = {
      id: 'art-custom',
      type: 'journalArticle',
      mode: 'structured',
      fields: {
        title: 'Пользовательское название',
        authors: [
          { family: 'Иванов', given: 'Иван Иванович' },
          { family: 'Петров', given: 'Пётр Петрович' },
          { family: 'Сидоров', given: 'Сергей Сергеевич' },
        ],
        containerTitle: 'Журнал',
        volume: '',
        issue: '3',
        pages: '10-20',
        year: '2024',
        language: 'ru',
      },
    };
    const order = makeOrder([source]);
    const runs = renderBibliography(order, base)[0];
    const out = text(runs);
    // авторы: первые два + и др., инициалы; поле volume пустое — префикс «Т.» и разделитель не появляются
    expect(out).toBe('1. Иванов И. И., Петров П. П. и др. Пользовательское название. Журнал. С. 10-20');
    expect(out).not.toContain('Т.');
    expect(out).not.toContain('.  С.');
    const italicRun = runs.find((r) => r.italic);
    expect(italicRun?.text).toBe('Журнал');
    // Уберём необязательное поле pages — исчезнет и префикс, и лишний разделитель
    base.overrides!.typeTemplates!.journalArticle!.fields = base.overrides!.typeTemplates!.journalArticle!.fields.filter(
      (f) => f.field !== 'pages',
    );
    const out2 = text(renderBibliography(order, base)[0]);
    expect(out2).toBe('1. Иванов И. И., Петров П. П. и др. Пользовательское название. Журнал');
    expect(out2.endsWith('.')).toBe(false);
    // Английский язык: et al. и инициалы
    const enSource: Source = {
      ...source,
      id: 'art-en',
      fields: { ...source.fields, language: 'en', authors: [{ family: 'Ivanov', given: 'Ivan' }, { family: 'Petrov', given: 'Petr' }, { family: 'Sidorov', given: 'Sergey' }] },
    };
    const enOut = text(renderBibliography(makeOrder([enSource]), base)[0]);
    expect(enOut).toContain('Ivanov I., Petrov P. et al.');

    // Экспорт и импорт профиля (версионированный формат; исходный CSL отдельно, без изменений)
    const bundleJson = exportProfileBundle(base, '2026-12-26T12:00:00.000Z');
    const parsed = JSON.parse(bundleJson);
    expect(parsed.format).toBe('onlyoffice-bibliography-profile');
    expect(parsed.version).toBe(1);
    expect(parsed.originalCsl).toBe(base.cslXml);
    expect(parsed.profile.cslXml).toBeUndefined();
    expect(parsed.profile.overrides.typeTemplates.journalArticle.fields[2].italic).toBe(true);
    expect(exportProfileCsl(base)).toBe(base.cslXml);
    const imported = importProfileBundle(bundleJson);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.profile.cslXml).toBe(base.cslXml);
      expect(imported.profile.overrides).toEqual(base.overrides);
      expect(imported.profile.mode).toBe('extended');
      const importedOut = text(renderBibliography(order, imported.profile)[0]);
      expect(importedOut).toBe(out2);
      expect(imported.profile.builtin).toBe(false);
    }
    const badVersion = JSON.parse(bundleJson);
    badVersion.version = 99;
    expect(importProfileBundle(JSON.stringify(badVersion)).ok).toBe(false);
    expect(importProfileBundle('{oops').ok).toBe(false);

    // Сброс на базовый профиль: восстановленный bundled-профиль не содержит пользовательских шаблонов
    const reset = cloneProfile(getDefaultBundledProfile());
    expect(reset.overrides?.typeTemplates?.journalArticle).toBeUndefined();
  });

  it('условное скрытие пустых групп, сокращения и язык вариантов в конструкторе', () => {
    const p = cloneProfile(getBundledProfile('gost-r-7-0-100-2018-numeric')!);
    p.mode = 'extended';
    p.overrides = {
      ...(p.overrides || {}),
      abbreviations: { 'Вестник науки': 'Вестн. науки' },
      typeTemplates: {
        article: {
          type: 'default',
          separator: '. ',
          fields: [
            { field: 'authors', maxAuthors: 1, initials: true },
            { field: 'title' },
            { field: 'containerTitle', abbreviate: true, label: '//', onlyIf: 'title' },
            { field: 'issue', prefix: '№ ' },
            { field: 'articleNumber', prefix: 'Арт. ' },
          ],
        },
        journalArticle: {
          type: 'journalArticle',
          separator: '. ',
          fields: [
            { field: 'authors', maxAuthors: 1, initials: true },
            { field: 'title' },
            { field: 'containerTitle', abbreviate: true, prefix: '// ', onlyIf: 'title' },
            { field: 'issue', prefix: '№ ' },
            { field: 'articleNumber', prefix: 'Арт. ' },
          ],
        },
      },
    };
    const src: Source = {
      id: 'empty-fields',
      type: 'journalArticle',
      mode: 'structured',
      fields: {
        title: 'Заглавие',
        authors: [{ family: 'Иванов', given: 'Иван' }],
        containerTitle: 'Вестник науки',
        issue: '',
        articleNumber: '',
        language: 'ru',
      },
    };
    const out = text(renderBibliography(makeOrder([src]), p)[0]);
    expect(out).toBe('1. Иванов И. Заглавие. // Вестн. науки');
    expect(out).not.toContain('№');
    expect(out).not.toContain('Арт.');
    expect(out).not.toContain('..');
    // Поля с onlyIf не выводятся, если условие пустое
    const srcNoTitle: Source = { ...src, id: 'no-title', fields: { ...src.fields, title: '' } };
    const outNoTitle = text(renderBibliography(makeOrder([srcNoTitle]), p)[0]);
    expect(outNoTitle).not.toContain('Вестн. науки');
  });

  it('шаблон по умолчанию для каждого типа и ручной ввод/вывод для всех типов из §3', () => {
    const p = cloneProfile(getBundledProfile('gost-r-7-0-100-2018-numeric')!);
    p.mode = 'extended';
    p.overrides = { ...(p.overrides || {}), includeDoi: false, includeEdn: false, specialTemplates: {} };
    for (const def of SOURCE_TYPES) {
      const fields: Source['fields'] = {
        title: `Пример: ${def.label}`,
        authors: [{ family: 'Иванов', given: 'Иван Иванович' }],
        year: '2024',
        language: 'ru',
      };
      if (def.fields.includes('designation')) fields.designation = `${def.label} 1.0`;
      if (def.id === 'softwareCertificate' || def.id === 'databaseCertificate') {
        fields.objectKind = def.id === 'softwareCertificate' ? 'Программа для ЭВМ' : 'База данных';
        fields.certificateNumber = '2026611766';
      }
      const src: Source = { id: `type-${def.id}`, type: def.id as SourceType, mode: 'structured', fields };
      expect(validateSource(src).filter((i) => i.severity === 'error'), def.id).toEqual([]);
      const template = defaultTemplateForType(def.id, p);
      expect(template.fields.length, def.id).toBeGreaterThan(0);
      // Проверяем и шаблон по умолчанию, и вывод через CSL/специальные шаблоны
      p.overrides!.typeTemplates = { [def.id]: template };
      const out = renderBibliography(makeOrder([src]), p)[0];
      expect(text(out).length, def.id).toBeGreaterThan(3);
      expect(text(out), def.id).toContain('Пример');
      // Профиль с включённым специальным шаблоном (если есть) тоже даёт непустой вывод
      p.overrides!.typeTemplates = {};
      p.overrides!.specialTemplates = { [def.id]: true };
      const outSpecial = renderBibliography(makeOrder([src]), p)[0];
      expect(text(outSpecial).length, `special:${def.id}`).toBeGreaterThan(3);
    }
  });

  it('mergeProfile и правка citationFormat работают в расширенном режиме', () => {
    const base = getBundledProfile('gost-r-7-0-100-2018-numeric')!;
    const merged = mergeProfile(base, { includeDoi: true, citationFormat: { openBracket: '(', closeBracket: ')' } });
    expect(merged.overrides?.includeDoi).toBe(true);
    expect(merged.citationFormat.openBracket).toBe('(');
    expect(merged.citationFormat.locatorLabels.page).toBe('с.');
    expect(base.citationFormat.openBracket).toBe('[');
    expect(getBundledProfile('does-not-exist')).toBeUndefined();
    expect(getDefaultBundledProfile().id).toBe('gost-r-7-0-100-2018-numeric');
  });

  it('вывод CSL и шаблонов не содержит неразрывных пробелов и не склеивает авторов', () => {
    const cert: Source = {
      id: 'cert-test',
      type: 'softwareCertificate',
      mode: 'structured',
      fields: {
        language: 'ru',
        title: 'Программа одноэтапного обнаружения объектов',
        certificateNumber: '2026681234',
        objectKind: 'Программа для ЭВМ',
        filingDate: '2026-01-14',
        publicationDate: '2026-01-22',
        authors: [
          { family: 'Грабаров', given: 'Д. М.' },
          { family: 'Иванов', given: 'Ю. С.' },
          { family: 'Горькавый', given: 'М. А.' },
          { family: 'Ворощенко', given: 'В. Д.' },
        ],
        applicant: [{ literal: 'Российская Федерация' }],
        edn: 'PIKSZZ',
      },
    };
    for (const base of BUNDLED_PROFILES) {
      const p = cloneProfile(base);
      p.mode = 'extended';
      p.overrides = {
        ...(p.overrides || {}),
        includeDoi: true,
        includeEdn: true,
        specialTemplates: { ...(p.overrides?.specialTemplates || {}), softwareCertificate: true },
      };
      const out = text(renderBibliography(makeOrder([cert]), p)[0]);
      expect(out, base.id).not.toMatch(/[\u00a0\u2007\u202f]/);
      expect(out, base.id).not.toContain('ГрабаровЮ');
      expect(out, base.id).toContain('Грабаров');
      expect(out, base.id).toContain('Иванов');
    }
  });

});
