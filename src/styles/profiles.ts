import {
  DEFAULT_CITATION_FORMAT,
  DEFAULT_LOCATOR_LABELS_EN,
  DEFAULT_LOCATOR_LABELS_RU,
  DEFAULT_PARAGRAPH_FORMAT,
  cloneProfile,
  type CitationFormat,
  type Profile,
} from './profile';

import gostCsl from './csl/gost-r-7-0-100-2018-numeric-alphabetical.csl?raw';
import ieeeCsl from './csl/ieee.csl?raw';
import nlmCsl from './csl/nlm-citation-sequence.csl?raw';
import natureCsl from './csl/nature.csl?raw';
import elsevierCsl from './csl/elsevier-vancouver.csl?raw';
import springerCsl from './csl/springer-vancouver.csl?raw';
import acsCsl from './csl/american-chemical-society.csl?raw';

export const GOSТ_CSL_ATTRIBUTION =
  'Roman Raspopov, Рычков В.А., bibliostyle.ru; https://bibliostyle.ru/stil-gost-7-0-100-2018-dlya-mendeley-i-zotero-style-russian-gost-r-7-0-100-2018-csl/';
export const GOSТ_CSL_LICENSE = 'CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/)';
const CSL_STYLES_REPO = 'https://github.com/citation-style-language/styles';

function cslUpdated(xml: string): string | undefined {
  return /<updated>([^<]+)<\/updated>/.exec(xml)?.[1]?.trim();
}

function numericCitation(localeRu = true): CitationFormat {
  return {
    ...DEFAULT_CITATION_FORMAT,
    locatorLabels: { ...(localeRu ? DEFAULT_LOCATOR_LABELS_RU : DEFAULT_LOCATOR_LABELS_EN) },
  };
}

export function makeBundledProfiles(): Profile[] {
  const gostNote =
    'Сторонний CSL-стиль (Roman Raspopov, Рычков В.А., bibliostyle.ru, CC BY-SA 3.0). Соответствие официальному тексту ГОСТ Р 7.0.100–2018 не проверялось по официальному изданию; профиль экспериментальный.';
  const baseGost = (id: string, name: string, description: string): Profile => ({
    id,
    name,
    description,
    family: 'gost',
    verification: 'experimental',
    verificationNote: gostNote,
    sources: [
      'https://bibliostyle.ru/stil-gost-7-0-100-2018-dlya-mendeley-i-zotero-style-russian-gost-r-7-0-100-2018-csl/',
      'https://docs.citationstyles.org/',
    ],
    license: GOSТ_CSL_LICENSE,
    attribution: GOSТ_CSL_ATTRIBUTION,
    cslXml: gostCsl,
    cslLocale: 'ru-RU',
    cslUpdated: cslUpdated(gostCsl),
    citationFormat: numericCitation(true),
    paragraph: { ...DEFAULT_PARAGRAPH_FORMAT },
    overrides: {
      includeDoi: false,
      includeEdn: false,
      specialTemplates: {},
      maxAuthors: 3,
      initials: true,
      abbreviations: { 'и др.': 'и др.', 'et al.': 'et al.' },
    },
    builtin: true,
  });

  const defaultGost = baseGost(
    'gost-r-7-0-100-2018-numeric',
    'Российский научный список (ГОСТ Р 7.0.100–2018)',
    'Числовой список в порядке первого упоминания; описание по стороннему CSL-стилю ГОСТ Р 7.0.100–2018.',
  );
  defaultGost.defaultProfile = true;
  defaultGost.verificationNote =
    'Экспериментальный профиль: сторонний CSL-стиль (Roman Raspopov, Рычков В.А., bibliostyle.ru, CC BY-SA 3.0). Порядок списка — по первому упоминанию; полное соответствие официальному ГОСТ не заявляется без сверки по официальному изданию.';

  const alphabeticalGost = baseGost(
    'gost-r-7-0-100-2018-alphabetical',
    'ГОСТ Р 7.0.100–2018 — алфавитный (исходный CSL)',
    'Исходный приложенный CSL-стиль без изменения правил: сортировка язык → автор/заглавие → дата, ссылки по правилам CSL.',
  );
  alphabeticalGost.citationFormat = {
    ...numericCitation(true),
    engine: 'csl',
    separator: '; ',
  };
  alphabeticalGost.verificationNote =
    'Экспериментальный профиль: исходный сторонний CSL-файл Roman Raspopov, Рычков В.А., bibliostyle.ru (CC BY-SA 3.0) без изменений.';

  const dissertation = baseGost(
    'gost-dissertation',
    'Диссертация и автореферат (ГОСТ Р 7.0.11–2011, эксперимент.)',
    'Профиль для диссертаций и авторефератов на основе CSL ГОСТ Р 7.0.100–2018 с расширенными шаблонами; экспериментальный.',
  );
  dissertation.verificationNote =
    'Экспериментальный профиль: ГОСТ Р 7.0.11–2011 и ГОСТ Р 7.0.100–2018 не сверены по официальным изданиям; базовый CSL — сторонний (bibliostyle.ru, CC BY-SA 3.0).';
  dissertation.sources?.push('https://lib.tpu.ru/html/bibliographic-list-standarts');

  const report = baseGost(
    'gost-research-report',
    'Отчёт о НИР (ГОСТ 7.32–2017, эксперимент.)',
    'Профиль для отчётов о НИР на основе CSL ГОСТ Р 7.0.100–2018 с расширенными шаблонами; экспериментальный.',
  );
  report.verificationNote =
    'Экспериментальный профиль: ГОСТ 7.32–2017 не сверен по официальному изданию; базовый CSL — сторонний (bibliostyle.ru, CC BY-SA 3.0).';
  report.sources?.push('https://lib.tpu.ru/html/bibliographic-list-standarts');

  const intl = (
    id: string,
    name: string,
    description: string,
    family: Profile['family'],
    cslXml: string,
    attribution: string,
    locale = 'en-US',
    note?: string,
  ): Profile => ({
    id,
    name,
    description,
    family,
    verification: 'experimental',
    verificationNote:
      note ||
      'Экспериментальный профиль: стиль взят из официального репозитория Citation Style Language; соответствие требованиям конкретного журнала или издательства не гарантируется.',
    sources: [CSL_STYLES_REPO, 'https://docs.citationstyles.org/'],
    license: /Creative Commons Attribution-ShareAlike 3\.0/i.test(cslXml)
      ? 'CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/)'
      : 'Creative Commons (см. info/rights в CSL)',
    attribution,
    cslXml,
    cslLocale: locale,
    cslUpdated: cslUpdated(cslXml),
    citationFormat: { ...numericCitation(locale.startsWith('ru')), engine: 'csl' },
    paragraph: { ...DEFAULT_PARAGRAPH_FORMAT },
    overrides: {
      includeDoi: false,
      includeEdn: false,
      specialTemplates: {},
      maxAuthors: 3,
      initials: true,
      abbreviations: {},
    },
    builtin: true,
  });

  return [
    defaultGost,
    alphabeticalGost,
    dissertation,
    report,
    intl(
      'ieee',
      'IEEE (числовой, CSL)',
      'Стиль IEEE Reference Guide (версия CSL из официального репозитория). Числовые ссылки в квадратных скобках.',
      'ieee',
      ieeeCsl,
      'Michael Berkowitz, Julian Onions и соавторы CSL',
    ),
    intl(
      'vancouver',
      'Vancouver / NLM (числовой, CSL)',
      'Стиль NLM/Vancouver: Citing Medicine 2nd edition (citation-sequence).',
      'vancouver',
      nlmCsl,
      'Michael Berkowitz, Andrew Dunning и соавторы CSL',
    ),
    intl(
      'nature',
      'Nature (числовой, CSL)',
      'Стиль Nature из официального репозитория CSL; не гарантирует соответствие всем журналам Nature Portfolio.',
      'nature',
      natureCsl,
      'Michael Berkowitz, Patrick O\'Brien и соавторы CSL',
    ),
    intl(
      'elsevier',
      'Elsevier — Vancouver (числовой, CSL)',
      'Стиль Elsevier — NLM/Vancouver (citation-sequence); не гарантирует соответствие всем журналам Elsevier.',
      'elsevier',
      elsevierCsl,
      'Richard Karnesky и соавторы CSL',
    ),
    intl(
      'springer',
      'Springer — Vancouver (числовой, CSL)',
      'Стиль Springer — NLM/Vancouver (citation-sequence); не гарантирует соответствие всем журналам Springer.',
      'springer',
      springerCsl,
      'Sebastian Karcher, Jens Allmer и соавторы CSL',
    ),
    intl(
      'acs',
      'ACS (числовой, CSL)',
      'Стиль ACS Guide (american-chemical-society) из официального репозитория CSL.',
      'acs',
      acsCsl,
      'Julian Onions, Ivan Bushmarinov и соавторы CSL',
    ),
  ];
}

export const BUNDLED_PROFILES: Profile[] = makeBundledProfiles();
export const DEFAULT_PROFILE_ID = 'gost-r-7-0-100-2018-numeric';

export function getBundledProfile(id: string): Profile | undefined {
  const found = BUNDLED_PROFILES.find((p) => p.id === id);
  return found ? cloneProfile(found) : undefined;
}

export function getDefaultBundledProfile(): Profile {
  return cloneProfile(BUNDLED_PROFILES.find((p) => p.id === DEFAULT_PROFILE_ID) || BUNDLED_PROFILES[0]);
}

export function listBundledProfiles(): Profile[] {
  return BUNDLED_PROFILES.map((p) => cloneProfile(p));
}

export function bundledProfileSummaries(): { id: string; name: string; verification: string; family: string }[] {
  return BUNDLED_PROFILES.map((p) => ({
    id: p.id,
    name: p.name,
    verification: p.verification,
    family: p.family,
  }));
}
