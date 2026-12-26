import { describe, expect, it } from 'vitest';
import {
  candidateToFreeSource,
  candidateToSource,
  candidatesToSources,
  parseBatch,
  parseCandidate,
  splitRecords,
} from '../src/import/parse';
import { normalizeDoi, validateSource } from '../src/library/types';

const CERT =
  'Свидетельство о государственной регистрации программы для ЭВМ № 2026611766 Российская Федерация. «Программа расчёта режимов» : заявл. 14.01.2026 : опубл. 22.01.2026 / Сидоров С.С. ; заявитель ООО «Ромашка» – EDN PIKSZZ.';

function expectBoundaries(text: string, candidates: { raw: string; boundaries: { start: number; end: number } }[]) {
  for (const c of candidates) {
    expect(text.slice(c.boundaries.start, c.boundaries.end)).toBe(c.raw);
  }
}

describe('разбор смешанного списка и локальные правила (задачи 3.3–3.4)', () => {
  it('разбирает свидетельство о регистрации программы: номер, обе даты, авторов, заявителя, EDN и не выдумывает дату регистрации', () => {
    const [c] = parseBatch(CERT);
    expect(c.type).toBe('softwareCertificate');
    expect(c.mode).toBe('structured');
    expect(c.oldNumber).toBeUndefined();
    expect(c.fields.objectKind).toBe('Программа для ЭВМ');
    expect(c.fields.certificateNumber).toBe('2026611766');
    expect(c.fields.country).toBe('Российская Федерация');
    expect(c.fields.title).toBe('Программа расчёта режимов');
    expect(c.fields.filingDate).toBe('2026-01-14');
    expect(c.fields.publicationDate).toBe('2026-01-22');
    expect(c.fields.registrationDate).toBeUndefined();
    expect(c.fields.authors).toEqual([{ family: 'Сидоров', given: 'С.С.' }]);
    expect(c.fields.applicant).toEqual([{ literal: 'ООО «Ромашка»' }]);
    expect(c.fields.edn).toBe('PIKSZZ');
    expect(c.identifiers.edn).toBe('PIKSZZ');
    expect(c.fields.language).toBe('ru');
    expect(c.originalText).toBe(CERT);
    const src = candidateToSource(c);
    expect(src.type).toBe('softwareCertificate');
    expect(src.fields.registrationDate).toBeUndefined();
    expect(validateSource(src).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('свидетельство с многоточиями сохраняет неизвестные поля пустыми, а не выдуманными', () => {
    const sample =
      'Свидетельство о государственной регистрации программы для ЭВМ № 2026611766 Российская Федерация. «…» : заявл. 14.01.2026 : опубл. 22.01.2026 / … ; заявитель … – EDN PIKSZZ.';
    const [c] = parseBatch(sample);
    expect(c.type).toBe('softwareCertificate');
    expect(c.fields.certificateNumber).toBe('2026611766');
    expect(c.fields.filingDate).toBe('2026-01-14');
    expect(c.fields.publicationDate).toBe('2026-01-22');
    expect(c.fields.registrationDate).toBeUndefined();
    expect(c.fields.edn).toBe('PIKSZZ');
    expect(c.fields.title).toBeUndefined();
    expect(c.fields.authors).toBeUndefined();
    expect(c.fields.applicant).toBeUndefined();
    expect(c.uncertainFields).toEqual(expect.arrayContaining(['title', 'authors', 'applicant']));
  });

  it('разбирает ГОСТ-статью, книгу, APA, IEEE и веб-описание', () => {
    const gostArticle =
      'Иванов И.И., Петров П.П. Методика оценки надёжности // Вестник науки. – 2024. – Т. 12, № 3. – С. 45–67.';
    const [a] = parseBatch(gostArticle);
    expect(a.type).toBe('journalArticle');
    expect(a.fields.title).toBe('Методика оценки надёжности');
    expect(a.fields.authors).toEqual([
      { family: 'Иванов', given: 'И.И.' },
      { family: 'Петров', given: 'П.П.' },
    ]);
    expect(a.fields.containerTitle).toBe('Вестник науки');
    expect(a.fields.year).toBe('2024');
    expect(a.fields.volume).toBe('12');
    expect(a.fields.issue).toBe('3');
    expect(a.fields.pages).toBe('45-67');
    expect(a.fields.language).toBe('ru');

    const gostBook = 'Смирнов А.В. Основы моделирования. – Москва: Наука, 2020. – 320 с.';
    const [b] = parseBatch(gostBook);
    expect(b.type).toBe('book');
    expect(b.fields.title).toBe('Основы моделирования');
    expect(b.fields.publisherPlace).toBe('Москва');
    expect(b.fields.publisher).toBe('Наука');
    expect(b.fields.year).toBe('2020');
    expect(b.fields.extent).toBe('320 с.');

    const apa =
      'Petrov, P. P., & Smith, J. (2021). A study of things. Journal of Tests, 12(3), 45-67. https://doi.org/10.1000/test.123';
    const [p] = parseBatch(apa);
    expect(p.type).toBe('journalArticle');
    expect(p.fields.authors).toEqual([
      { family: 'Petrov', given: 'P. P.' },
      { family: 'Smith', given: 'J.' },
    ]);
    expect(p.fields.year).toBe('2021');
    expect(p.fields.title).toBe('A study of things');
    expect(p.fields.containerTitle).toBe('Journal of Tests');
    expect(p.fields.volume).toBe('12');
    expect(p.fields.issue).toBe('3');
    expect(p.fields.pages).toBe('45-67');
    expect(normalizeDoi(String(p.fields.doi))).toBe('10.1000/test.123');
    expect(p.fields.language).toBe('en');

    const ieee =
      '[1] I. Ivanov and P. Petrov, "Reliable systems," Journal of Systems, vol. 12, no. 3, pp. 45–67, 2021, doi: 10.1109/TEST.2021.1.';
    const [i] = parseBatch(ieee);
    expect(i.oldNumber).toBe(1);
    expect(i.type).toBe('journalArticle');
    expect(i.fields.authors).toEqual([
      { family: 'Ivanov', given: 'I.' },
      { family: 'Petrov', given: 'P.' },
    ]);
    expect(i.fields.title).toBe('Reliable systems');
    expect(i.fields.containerTitle).toBe('Journal of Systems');
    expect(i.fields.volume).toBe('12');
    expect(i.fields.issue).toBe('3');
    expect(i.fields.pages).toBe('45-67');
    expect(i.fields.year).toBe('2021');
    expect(i.fields.doi).toBe('10.1109/TEST.2021.1');

    const web =
      'Научная электронная библиотека [Электронный ресурс]. – URL: https://elibrary.ru/ (дата обращения: 26.12.2026).';
    const [w] = parseBatch(web);
    expect(w.type).toBe('electronicDocument');
    expect(w.fields.title).toBe('Научная электронная библиотека');
    expect(w.fields.url).toBe('https://elibrary.ru/');
    expect(w.fields.accessed).toBe('2026-12-26');
  });

  it('распознаёт DOI, arXiv и URL и сохраняет исходные границы', () => {
    const text = [
      'https://doi.org/10.1038/nature12373',
      'https://arxiv.org/abs/1706.03762',
      'https://example.com/page',
    ].join('\n');
    const cs = parseBatch(text);
    expect(cs).toHaveLength(3);
    expect(cs[0].fields.doi).toBe('10.1038/nature12373');
    expect(cs[0].type).toBe('journalArticle');
    expect(cs[1].fields.arxiv).toBe('1706.03762');
    expect(cs[1].type).toBe('preprint');
    expect(cs[2].fields.url).toBe('https://example.com/page');
    expect(cs[2].type).toBe('webpage');
    expectBoundaries(text, cs);
  });

  it('поддерживает переносы строк внутри записи и сохраняет оригинал', () => {
    const text = [
      'Петров П.П. Название статьи о важном :',
      '  продолжение названия // Журнал науки. – 2023. – Т. 5, № 2. – С. 10–20.',
      '',
      '[7] Неопознанный текст без библиографических полей,',
      '  просто заметка для проверки.',
      '',
      'Ещё одна свободная запись без полей.',
    ].join('\n');
    const cs = parseBatch(text);
    expect(cs).toHaveLength(3);
    expect(cs[0].raw).toContain('\n  продолжение');
    expect(cs[0].fields.title).toContain('продолжение названия');
    expect(cs[0].fields.containerTitle).toBe('Журнал науки');
    expect(cs[1].oldNumber).toBe(7);
    expect(cs[1].mode).toBe('free');
    expect(cs[1].free?.text).toContain('просто заметка для проверки');
    expect(cs[1].originalText).toContain('[7]');
    expect(cs[2].mode).toBe('free');
    expect(cs[2].confidence).toBe('low');
    expectBoundaries(text, cs);
  });

  it('«Сохранить как есть» работает без заглавия и убирает старый номер из выводимого текста', () => {
    const [c] = parseBatch('[42] Совершенно неразборчивое описание источника без названия.');
    const free = candidateToSource(c, { saveAsIs: true });
    expect(free.mode).toBe('free');
    expect(free.fields.title).toBeUndefined();
    expect(free.free?.text).toBe('Совершенно неразборчивое описание источника без названия.');
    expect(free.originalText).toBe('[42] Совершенно неразборчивое описание источника без названия.');
    expect(free.originalNumber).toBe(42);
    expect(validateSource(free).filter((i) => i.severity === 'error')).toEqual([]);
    const rawFree = candidateToFreeSource(parseCandidate('Текст без полей.'));
    expect(rawFree.mode).toBe('free');
    expect(rawFree.free?.text).toBe('Текст без полей.');
  });

  it('разбирает 150 смешанных записей без потерь и молчаливых пропусков', () => {
    const entries: string[] = [];
    for (let i = 1; i <= 45; i++) {
      entries.push(
        `Иванов И.И., Петров П.П. Исследование процесса № ${i} // Вестник науки. – ${2015 + (i % 10)}. – Т. ${1 + (i % 20)}, № ${1 + (i % 6)}. – С. ${10 + i}–${30 + i}.`,
      );
    }
    for (let i = 1; i <= 25; i++) {
      entries.push(`Смирнов А.В. Монография номер ${i}. – Москва: Наука, ${2005 + (i % 15)}. – ${100 + i} с.`);
    }
    for (let i = 1; i <= 20; i++) {
      entries.push(
        `Petrov, P. P., & Smith, J. (${2010 + (i % 12)}). Study number ${i} of systems. Journal of Tests, ${1 + (i % 9)}(${1 + (i % 4)}), ${10 + i}-${40 + i}. https://doi.org/10.1000/test.${i}`,
      );
    }
    for (let i = 1; i <= 20; i++) {
      entries.push(
        `[${100 + i}] I. Ivanov and P. Petrov, "Reliable systems ${i}," Journal of Systems, vol. ${1 + (i % 10)}, no. ${1 + (i % 5)}, pp. ${10 + i}–${50 + i}, ${2012 + (i % 8)}, doi: 10.1109/TEST.${i}.`,
      );
    }
    for (let i = 1; i <= 15; i++) {
      entries.push(
        `Электронный ресурс ${i} [Электронный ресурс]. – URL: https://example.org/resource/${i} (дата обращения: 26.12.2026).`,
      );
    }
    entries.push('https://doi.org/10.1038/nature12373');
    entries.push('https://arxiv.org/abs/1706.03762');
    entries.push('https://example.com/page');
    entries.push(CERT);
    entries.push(
      'Патент РФ № 2801234 на изобретение. Способ обработки данных / Иванов И.И. ; заявитель ООО «Ромашка» ; патентообладатель ООО «Ромашка» ; опубл. 10.03.2023.',
    );
    entries.push('ГОСТ Р 7.0.100–2018. Библиографическая запись. Библиографическое описание. – М.: Стандартинформ, 2018.');
    entries.push('Иванов И.И. Диссертация о системах : дис. ... канд. техн. наук : 05.13.01. – Москва, 2020. – 150 с.');
    entries.push('Отчёт о НИР «Исследование алгоритмов» / Институт прикладной математики ; рук. Сидоров С.С. – 2021.');
    entries.push('Просто свободная запись без библиографических полей.');
    entries.push('Свидетельство о государственной регистрации базы данных № 2025611111 Российская Федерация. «База данных организаций» : заявл. 10.02.2025 : опубл. 20.02.2025 / Иванов И.И. ; заявитель ООО «Ромашка» – EDN ABCD12.');
    entries.push('ISO 9001:2015. Системы менеджмента качества. Требования. – М.: Стандартинформ, 2016.');
    entries.push('Федеральный закон от 27.07.2006 № 149-ФЗ «Об информации, информационных технологиях и о защите информации».');
    entries.push('Программа расчёта режимов. – Москва: ООО «Ромашка», 2026. – URL: https://example.org/software (дата обращения: 26.12.2026).');
    entries.push('Набор данных наблюдений [Электронный ресурс]. – URL: https://example.org/dataset (дата обращения: 26.12.2026).');
    // 45+25+20+20+15+14 = 139; добавим ещё 11 многострочных записей
    for (let i = 1; i <= 11; i++) {
      entries.push(
        `Многострочная запись ${i} :\n  продолжение описания ${i} // Сборник трудов конференции по информатике. – ${2018 + (i % 5)}. – С. ${1 + i}–${12 + i}.`,
      );
    }
    expect(entries).toHaveLength(150);
    const text = entries.join('\n\n');
    const candidates = parseBatch(text);
    expect(candidates).toHaveLength(150);
    expectBoundaries(text, candidates);
    expect(candidates.every((c) => c.originalText.length > 0)).toBe(true);
    // все исходные записи вошли в originalText
    for (let i = 0; i < entries.length; i++) {
      expect(candidates[i].originalText.replace(/\s+/g, ' ').trim()).toBe(entries[i].replace(/\s+/g, ' ').trim());
    }
    const cert = candidates.find((c) => c.fields.edn === 'PIKSZZ');
    expect(cert?.fields.certificateNumber).toBe('2026611766');
    expect(cert?.fields.filingDate).toBe('2026-01-14');
    expect(cert?.fields.publicationDate).toBe('2026-01-22');
    expect(cert?.fields.registrationDate).toBeUndefined();
    const sources = candidatesToSources(candidates.filter((c) => !c.uncertainFields.includes('title') || c.mode === 'free'));
    expect(sources.length).toBeGreaterThanOrEqual(145);
    for (const s of sources) {
      expect(validateSource(s).filter((i) => i.severity === 'error')).toEqual([]);
    }
    // дубликаты не удаляются молча: все 150 кандидатов присутствуют
    expect(candidates.filter((c) => c.mode === 'free').length).toBeGreaterThanOrEqual(1);
    expect(candidates.filter((c) => c.fields.doi || c.identifiers.doi).length).toBeGreaterThanOrEqual(21);
  });

  it('splitRecords не теряет текст после неудачного разбора', () => {
    const text = 'Первая строка\n\nВторая запись\nпродолжение\n\nТретья';
    const recs = splitRecords(text);
    expect(recs.map((r) => r.raw)).toEqual(['Первая строка', 'Вторая запись\nпродолжение', 'Третья']);
  });
});

describe('eLibrary и ГОСТ-разбор: авторы, свидетельства, хвосты описаний', () => {
  it('eLibrary-свидетельство в форме «Название : свидетельство …»: авторы инициалы+фамилия, даты, заявитель, EDN', () => {
    const sample =
      'Программа одноэтапного обнаружения объектов для роботизированного комплекса в виртуальной среде Webots : свидетельство о государственной регистрации программы для ЭВМ № 2026681234 : заявл. 14.01.2026 : опубл. 22.01.2026 / Д. М. Грабаров, Ю. С. Иванов, М. А. Горькавый, В. Д. Ворощенко ; заявитель Российская Федерация, от имени которой выступает Федеральная служба по интеллектуальной собственности – EDN PIKSZZ.';
    const [c] = parseBatch(sample);
    expect(c.type).toBe('softwareCertificate');
    expect(c.mode).toBe('structured');
    expect(c.fields.certificateNumber).toBe('2026681234');
    expect(c.fields.title).toBe('Программа одноэтапного обнаружения объектов для роботизированного комплекса в виртуальной среде Webots');
    expect(c.fields.filingDate).toBe('2026-01-14');
    expect(c.fields.publicationDate).toBe('2026-01-22');
    expect(c.fields.registrationDate).toBeUndefined();
    expect(c.fields.authors).toEqual([
      { family: 'Грабаров', given: 'Д. М.' },
      { family: 'Иванов', given: 'Ю. С.' },
      { family: 'Горькавый', given: 'М. А.' },
      { family: 'Ворощенко', given: 'В. Д.' },
    ]);
    expect(c.fields.applicant).toEqual([
      { literal: 'Российская Федерация, от имени которой выступает Федеральная служба по интеллектуальной собственности' },
    ]);
    expect(c.fields.edn).toBe('PIKSZZ');
    const src = candidateToSource(c);
    expect(src.type).toBe('softwareCertificate');
    expect(validateSource(src).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('eLibrary-статья с заголовком авторов «Фамилия, И. О. Название / И. О. Фамилия // …»', () => {
    const sample =
      'Грабаров, Д. М. Структурно-функциональное представление распределённой системы контроля поведения оператора для автоматизации технологических процессов / Д. М. Грабаров // Информационные технологии. — 2025. — Т. 31, № 4. — С. 12–20. — EDN XNTHAJ.';
    const [c] = parseBatch(sample);
    expect(c.type).toBe('journalArticle');
    expect(c.fields.title).toBe('Структурно-функциональное представление распределённой системы контроля поведения оператора для автоматизации технологических процессов');
    expect(c.fields.authors).toEqual([{ family: 'Грабаров', given: 'Д. М.' }]);
    expect(c.fields.containerTitle).toBe('Информационные технологии');
    expect(c.fields.year).toBe('2025');
    expect(c.fields.volume).toBe('31');
    expect(c.fields.issue).toBe('4');
    expect(c.fields.pages).toBe('12-20');
    expect(c.fields.edn).toBe('XNTHAJ');
  });

  it('eLibrary-статья с несколькими авторами после «/» в форме инициалы+фамилия', () => {
    const sample =
      'Оценка архитектур трансформеров и CNN для One-Shot классификации инструментов в коллаборативных системах технического обслуживания судов / С. В. Жиганов, Ю. С. Иванов, Д. М. Грабаров, А. С. Гудимин // Вестник науки. — 2025. — Т. 8, № 2. — С. 5–18. — DOI: 10.37220/MIT.2025.70.4.013. — EDN SKZGII.';
    const [c] = parseBatch(sample);
    expect(c.type).toBe('journalArticle');
    expect(c.fields.authors).toEqual([
      { family: 'Жиганов', given: 'С. В.' },
      { family: 'Иванов', given: 'Ю. С.' },
      { family: 'Грабаров', given: 'Д. М.' },
      { family: 'Гудимин', given: 'А. С.' },
    ]);
    expect(c.fields.doi).toBe('10.37220/MIT.2025.70.4.013');
    expect(c.fields.edn).toBe('SKZGII');
    expect(c.fields.title).not.toContain('Жиганов');
    const src = candidateToSource(c);
    expect(src.fields.authors?.length).toBe(4);
  });

  it('ведущее свидетельство с авторами «Д. М. Грабаров, Ю. С. Иванов» не склеивает авторов в одного', () => {
    const sample =
      'Свидетельство о государственной регистрации программы для ЭВМ № 2026611766 Российская Федерация. «Программа расчёта режимов» : заявл. 14.01.2026 : опубл. 22.01.2026 / Д. М. Грабаров, Ю. С. Иванов ; заявитель ООО «Ромашка» – EDN PIKSZZ.';
    const [c] = parseBatch(sample);
    expect(c.fields.authors).toEqual([
      { family: 'Грабаров', given: 'Д. М.' },
      { family: 'Иванов', given: 'Ю. С.' },
    ]);
    expect(c.fields.applicant).toEqual([{ literal: 'ООО «Ромашка»' }]);
  });

  it('хвост «. — 2026. — EDN …» не попадает в заглавие, авторы «Фамилия И. О.» разбираются', () => {
    const sample =
      'Горькавый М. А., Мельниченко М. А., Соловьев А. А., Грабаров Д. М. Оптимизация режимов работы роботизированных технологических процессов средствами вычислительного интеллекта. — 2026. — EDN ZLWGHG.';
    const [c] = parseBatch(sample);
    expect(c.fields.title).toBe('Оптимизация режимов работы роботизированных технологических процессов средствами вычислительного интеллекта');
    expect(c.fields.authors).toEqual([
      { family: 'Горькавый', given: 'М. А.' },
      { family: 'Мельниченко', given: 'М. А.' },
      { family: 'Соловьев', given: 'А. А.' },
      { family: 'Грабаров', given: 'Д. М.' },
    ]);
    expect(c.fields.year).toBe('2026');
    expect(c.fields.edn).toBe('ZLWGHG');
  });

  it('книга eLibrary с заголовком авторов и «: монография» очищает заглавие и авторов', () => {
    const sample =
      'Грабаров, Д. М. Программный комплекс управления : монография / Д. М. Грабаров, Ю. С. Иванов. – Москва : Наука, 2026. – 180 с.';
    const [c] = parseBatch(sample);
    expect(c.type).toBe('monograph');
    expect(c.fields.title).toBe('Программный комплекс управления');
    expect(c.fields.authors).toEqual([
      { family: 'Грабаров', given: 'Д. М.' },
      { family: 'Иванов', given: 'Ю. С.' },
    ]);
    expect(c.fields.publisherPlace).toBe('Москва');
    expect(c.fields.publisher).toBe('Наука');
    expect(c.fields.year).toBe('2026');
  });

  it('eLibrary: «и др.», сборник, патент и автореферат в форме «Название : …»', () => {
    const [article] = parseBatch('Иванов И.И., Петров П.П. и др. Название статьи о важном // Вестник науки. – 2024. – Т. 12, № 3. – С. 45–67.');
    expect(article.fields.title).toBe('Название статьи о важном');
    expect(article.fields.authors).toEqual([
      { family: 'Иванов', given: 'И.И.' },
      { family: 'Петров', given: 'П.П.' },
    ]);

    const [chapter] = parseBatch('Иванов И.И. Название доклада // В сборнике: Информационные технологии в науке. – Москва : Наука, 2020. – С. 10–15.');
    expect(chapter.type).toBe('bookChapter');
    expect(chapter.fields.containerTitle).toBe('В сборнике: Информационные технологии в науке');
    expect(chapter.fields.year).toBe('2020');
    expect(chapter.fields.pages).toBe('10-15');

    const [patent] = parseBatch('Название изобретения : патент на изобретение № 2800000 Российская Федерация : заявл. 10.01.2022 : опубл. 20.02.2023 / И. И. Иванов, П. П. Петров ; патентообладатель ООО «Ромашка».');
    expect(patent.type).toBe('patent');
    expect(patent.fields.patentNumber).toBe('2800000');
    expect(patent.fields.title).toBe('Название изобретения');
    expect(patent.fields.authors).toEqual([
      { family: 'Иванов', given: 'И. И.' },
      { family: 'Петров', given: 'П. П.' },
    ]);
    expect(patent.fields.patentee).toEqual([{ literal: 'ООО «Ромашка»' }]);
    expect(patent.fields.filingDate).toBe('2022-01-10');
    expect(patent.fields.publicationDate).toBe('2023-02-20');

    const [diss] = parseBatch('Название работы : автореферат дис. ... канд. техн. наук : 05.13.01 / Иванов И.И. – Москва, 2020. – 24 с.');
    expect(diss.type).toBe('dissertationAbstract');
    expect(diss.fields.title).toBe('Название работы');
    expect(diss.fields.authors).toEqual([{ family: 'Иванов', given: 'И.И.' }]);
    expect(diss.fields.degree).toBe('кандидат техн. наук');
    expect(diss.fields.specialty).toBe('05.13.01');
    expect(diss.fields.city).toBe('Москва');
    expect(diss.fields.year).toBe('2020');
    expect(diss.fields.extent).toBe('24 с.');
  });
});
