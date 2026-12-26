import type { LocatorType, ParagraphFormat, SourceType } from '../document/model';

/** Форматированный фрагмент текста: используется и для DOCX, и для предпросмотра. */
export interface TextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikeout?: boolean;
  smallCaps?: boolean;
  vertAlign?: 'baseline' | 'superscript' | 'subscript';
  fontFamily?: string;
  fontSizePt?: number;
  color?: string;
}

export type ProfileMode = 'strict' | 'extended';

export interface LocatorLabels {
  page?: string;
  chapter?: string;
  section?: string;
  volume?: string;
  paragraph?: string;
  note?: string;
  line?: string;
  figure?: string;
  table?: string;
  part?: string;
}

export interface CitationFormat {
  /** numeric — собственный числовой формат групп; csl — правила citation-layout исходного CSL. */
  engine: 'numeric' | 'csl';
  /** Текст вне скобок, например «см. ». */
  prefix: string;
  suffix: string;
  openBracket: string;
  closeBracket: string;
  separator: string;
  locatorSeparator: string;
  rangeDelimiter: string;
  rangeThreshold: number;
  sortInsideGroup: boolean;
  superscript: boolean;
  locatorDelimiter: string;
  locatorLabels: LocatorLabels;
}

export interface TemplateField {
  /** Имя поля SourceFields или вычисляемое поле (authors, year, containerTitle, ...). */
  field: string;
  label?: string;
  prefix?: string;
  suffix?: string;
  italic?: boolean;
  bold?: boolean;
  maxAuthors?: number;
  initials?: boolean;
  abbreviate?: boolean;
  /** Показывать только если условие выполнено (имя поля, которое должно быть непусто). */
  onlyIf?: string;
}

export interface TypeTemplate {
  type: SourceType | 'free' | 'default';
  fields: TemplateField[];
  separator: string;
  prefix?: string;
  suffix?: string;
  /** Разделитель между областями (например, « – »). Если не задан, используется separator. */
  partSeparator?: string;
}

/** Пользовательские переопределения и дополнения расширенного режима. */
export interface ProfileOverrides {
  typeTemplates?: Partial<Record<string, TypeTemplate>>;
  includeDoi?: boolean;
  includeEdn?: boolean;
  specialTemplates?: Partial<Record<SourceType, boolean>>;
  maxAuthors?: number;
  initials?: boolean;
  abbreviations?: Record<string, string>;
  languageVariants?: Record<string, Record<string, string>>;
  fieldOrder?: Partial<Record<string, string[]>>;
  separator?: string;
  italicFields?: string[];
  textBefore?: Partial<Record<string, string>>;
  textAfter?: Partial<Record<string, string>>;
  citationFormat?: Partial<CitationFormat>;
}

export interface Profile {
  id: string;
  name: string;
  description: string;
  family: 'gost' | 'ieee' | 'vancouver' | 'nature' | 'elsevier' | 'springer' | 'acs' | 'custom';
  verification: 'verified' | 'experimental';
  verificationNote?: string;
  sources?: string[];
  license?: string;
  attribution?: string;
  cslXml?: string;
  cslLocale?: string;
  cslUpdated?: string;
  citationFormat: CitationFormat;
  paragraph: ParagraphFormat;
  overrides?: ProfileOverrides;
  builtin?: boolean;
  /** Профиль по умолчанию для новых документов. */
  defaultProfile?: boolean;
  /** Режим, с которым профиль применяется в документе (дублируется в StyleSnapshot). */
  mode?: ProfileMode;
}

export interface StyleSnapshot {
  profileId: string;
  name: string;
  mode: ProfileMode;
  baseProfileId?: string;
  profile: Profile;
  sourceCsl?: {
    id?: string;
    title?: string;
    authors?: string;
    license?: string;
    updated?: string;
    fileName?: string;
    sourceUrl?: string;
  };
  derivedProfile?: ProfileOverrides;
  updatedAt?: string;
}

export const DEFAULT_LOCATOR_LABELS_RU: Required<LocatorLabels> = {
  page: 'с.',
  chapter: 'гл.',
  section: 'разд.',
  volume: 'т.',
  paragraph: 'п.',
  note: 'прим.',
  line: 'л.',
  figure: 'рис.',
  table: 'табл.',
  part: 'ч.',
};

export const DEFAULT_LOCATOR_LABELS_EN: Required<LocatorLabels> = {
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
};

export const DEFAULT_NUMERIC_CITATION: CitationFormat = {
  engine: 'numeric',
  prefix: '',
  suffix: '',
  openBracket: '[',
  closeBracket: ']',
  separator: ', ',
  locatorSeparator: '; ',
  rangeDelimiter: '–',
  rangeThreshold: 3,
  sortInsideGroup: false,
  superscript: false,
  locatorDelimiter: ', ',
  locatorLabels: { ...DEFAULT_LOCATOR_LABELS_RU },
};

export const DEFAULT_PARAGRAPH_FORMAT: ParagraphFormat = {
  fontFamily: 'Times New Roman',
  fontSizePt: 14,
  lineSpacing: 1.5,
  spaceBeforePt: 0,
  spaceAfterPt: 0,
  leftIndentPt: 0,
  hangingIndentPt: 0,
  firstLineIndentPt: 0,
  alignment: 'justify',
  numbering: 'auto',
};

export const DEFAULT_CITATION_FORMAT: CitationFormat = {
  engine: 'numeric',
  prefix: '',
  suffix: '',
  openBracket: '[',
  closeBracket: ']',
  separator: ', ',
  locatorSeparator: '; ',
  rangeDelimiter: '–',
  rangeThreshold: 3,
  sortInsideGroup: false,
  superscript: false,
  locatorDelimiter: ', ',
  locatorLabels: { ...DEFAULT_LOCATOR_LABELS_RU },
};

export function defaultProfile(): Profile {
  return {
    id: 'gost-r-7-0-100-2018-numeric',
    name: 'Российский научный список (ГОСТ Р 7.0.100–2018)',
    description:
      'Числовой список в порядке первого упоминания на основе стороннего CSL-стиля ГОСТ Р 7.0.100–2018.',
    family: 'gost',
    verification: 'experimental',
    verificationNote:
      'Стиль основан на стороннем CSL-файле (Roman Raspopov, Рычков В.А., bibliostyle.ru); соответствие официальному тексту ГОСТ не гарантируется.',
    sources: [
      'https://bibliostyle.ru/stil-gost-7-0-100-2018-dlya-mendeley-i-zotero-style-russian-gost-r-7-0-100-2018-csl/',
      'https://docs.citationstyles.org/',
    ],
    citationFormat: { ...DEFAULT_CITATION_FORMAT, locatorLabels: { ...DEFAULT_LOCATOR_LABELS_RU } },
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
  };
}

export function cloneProfile(profile: Profile): Profile {
  return JSON.parse(JSON.stringify(profile)) as Profile;
}

/** Применяет переопределения к базовому профилю (для расширенного режима/конструктора). */
export function mergeProfile(base: Profile, overrides?: ProfileOverrides): Profile {
  const merged = cloneProfile(base);
  if (!overrides) return merged;
  merged.overrides = { ...(merged.overrides || {}), ...JSON.parse(JSON.stringify(overrides)) };
  if (overrides.citationFormat) {
    merged.citationFormat = {
      ...merged.citationFormat,
      ...overrides.citationFormat,
      locatorLabels: {
        ...merged.citationFormat.locatorLabels,
        ...(overrides.citationFormat.locatorLabels || {}),
      },
    };
  }
  return merged;
}

export function locatorLabel(format: CitationFormat, type?: LocatorType | string): string {
  if (!type || type === 'none') return format.locatorLabels.page || 'с.';
  const key = type as keyof LocatorLabels;
  return format.locatorLabels[key] || format.locatorLabels.page || 'с.';
}
