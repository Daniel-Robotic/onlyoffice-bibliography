import { generateId } from '../document/defaults';
import type {
  Author,
  FieldValue,
  Source,
  SourceFields,
  SourceType,
} from '../document/model';

export interface FieldDef {
  key: string;
  label: string;
  kind: 'text' | 'textarea' | 'date' | 'authors' | 'number' | 'url';
  placeholder?: string;
}

export interface SourceTypeDef {
  id: SourceType;
  label: string;
  shortLabel: string;
  cslType: string;
  /** Поля, одно из которых обязательно для структурированной записи. */
  requiredAny: string[];
  /** Поля, показываемые в карточке (включая общие). */
  fields: string[];
  description: string;
}

export const AUTHOR_ARRAY_FIELDS = new Set([
  'authors',
  'editors',
  'translators',
  'supervisor',
  'applicant',
  'patentee',
  'rightsholder',
  'developer',
  'responsible',
]);

export const DATE_FIELDS = new Set([
  'accessed',
  'date',
  'conferenceDate',
  'priorityDate',
  'filingDate',
  'publicationDate',
  'registrationDate',
  'releaseDate',
  'modifiedDate',
  'approvalDate',
  'effectiveDate',
]);

export const FIELD_DEFS: Record<string, FieldDef> = {
  title: { key: 'title', label: 'Заглавие', kind: 'textarea', placeholder: 'Основное заглавие' },
  subtitle: { key: 'subtitle', label: 'Подзаголовок', kind: 'text' },
  language: { key: 'language', label: 'Язык (ru, en, …)', kind: 'text', placeholder: 'ru' },
  authors: { key: 'authors', label: 'Авторы', kind: 'authors', placeholder: 'Фамилия И. О.; организация' },
  editors: { key: 'editors', label: 'Редакторы', kind: 'authors' },
  translators: { key: 'translators', label: 'Переводчики', kind: 'authors' },
  publisher: { key: 'publisher', label: 'Издательство / издатель', kind: 'text' },
  publisherPlace: { key: 'publisherPlace', label: 'Место издания', kind: 'text' },
  year: { key: 'year', label: 'Год', kind: 'text', placeholder: '2026' },
  date: { key: 'date', label: 'Дата (ГГГГ-ММ-ДД)', kind: 'date' },
  accessed: { key: 'accessed', label: 'Дата обращения', kind: 'date' },
  doi: { key: 'doi', label: 'DOI', kind: 'text', placeholder: '10.xxxx/...' },
  edn: { key: 'edn', label: 'EDN', kind: 'text' },
  isbn: { key: 'isbn', label: 'ISBN', kind: 'text' },
  issn: { key: 'issn', label: 'ISSN', kind: 'text' },
  arxiv: { key: 'arxiv', label: 'arXiv ID', kind: 'text' },
  url: { key: 'url', label: 'URL', kind: 'url' },
  note: { key: 'note', label: 'Примечание', kind: 'textarea' },
  edition: { key: 'edition', label: 'Издание', kind: 'text', placeholder: '2-е изд., перераб. и доп.' },
  series: { key: 'series', label: 'Серия', kind: 'text' },
  numberOfVolumes: { key: 'numberOfVolumes', label: 'Число томов', kind: 'text' },
  volumeNumber: { key: 'volumeNumber', label: 'Том', kind: 'text' },
  extent: { key: 'extent', label: 'Объём', kind: 'text', placeholder: '320 с.' },
  pages: { key: 'pages', label: 'Страницы / диапазон', kind: 'text', placeholder: '25-30' },
  volume: { key: 'volume', label: 'Том (журнал)', kind: 'text' },
  issue: { key: 'issue', label: 'Выпуск / номер', kind: 'text' },
  articleNumber: { key: 'articleNumber', label: 'Номер статьи', kind: 'text' },
  containerTitle: { key: 'containerTitle', label: 'Журнал / сборник', kind: 'text' },
  conferenceName: { key: 'conferenceName', label: 'Конференция', kind: 'text' },
  conferencePlace: { key: 'conferencePlace', label: 'Место конференции', kind: 'text' },
  conferenceDate: { key: 'conferenceDate', label: 'Даты конференции', kind: 'date' },
  archive: { key: 'archive', label: 'Архив / репозиторий', kind: 'text' },
  archiveId: { key: 'archiveId', label: 'Идентификатор в архиве', kind: 'text' },
  version: { key: 'version', label: 'Версия', kind: 'text' },
  degree: { key: 'degree', label: 'Учёная степень', kind: 'text' },
  specialty: { key: 'specialty', label: 'Специальность', kind: 'text' },
  organization: { key: 'organization', label: 'Организация', kind: 'text' },
  city: { key: 'city', label: 'Город', kind: 'text' },
  supervisor: { key: 'supervisor', label: 'Руководитель', kind: 'authors' },
  designation: { key: 'designation', label: 'Обозначение документа', kind: 'text', placeholder: 'ГОСТ Р 7.0.100–2018' },
  regNumber: { key: 'regNumber', label: 'Регистрационный номер', kind: 'text' },
  stage: { key: 'stage', label: 'Этап', kind: 'text' },
  bookTitle: { key: 'bookTitle', label: 'Книга (сборник)', kind: 'text' },
  responsible: { key: 'responsible', label: 'Ответственные лица', kind: 'authors' },
  country: { key: 'country', label: 'Страна', kind: 'text' },
  patentKind: { key: 'patentKind', label: 'Вид патента', kind: 'text' },
  patentNumber: { key: 'patentNumber', label: 'Номер патента', kind: 'text' },
  classification: { key: 'classification', label: 'Классификация (МПК/МКПО)', kind: 'text' },
  applicationNumber: { key: 'applicationNumber', label: 'Номер заявки', kind: 'text' },
  priorityDate: { key: 'priorityDate', label: 'Дата приоритета', kind: 'date' },
  filingDate: { key: 'filingDate', label: 'Дата подачи заявки', kind: 'date' },
  publicationDate: { key: 'publicationDate', label: 'Дата публикации', kind: 'date' },
  bulletin: { key: 'bulletin', label: 'Бюллетень', kind: 'text' },
  applicant: { key: 'applicant', label: 'Заявитель', kind: 'authors' },
  patentee: { key: 'patentee', label: 'Патентообладатель', kind: 'authors' },
  objectKind: { key: 'objectKind', label: 'Вид объекта', kind: 'text', placeholder: 'Программа для ЭВМ' },
  certificateNumber: { key: 'certificateNumber', label: 'Номер свидетельства', kind: 'text' },
  registrationDate: { key: 'registrationDate', label: 'Дата регистрации', kind: 'date' },
  rightsholder: { key: 'rightsholder', label: 'Правообладатель', kind: 'authors' },
  developer: { key: 'developer', label: 'Разработчик', kind: 'authors' },
  releaseDate: { key: 'releaseDate', label: 'Дата выпуска', kind: 'date' },
  platform: { key: 'platform', label: 'Площадка / репозиторий', kind: 'text' },
  repository: { key: 'repository', label: 'Репозиторий', kind: 'text' },
  siteTitle: { key: 'siteTitle', label: 'Название сайта', kind: 'text' },
  modifiedDate: { key: 'modifiedDate', label: 'Дата изменения', kind: 'date' },
  documentKind: { key: 'documentKind', label: 'Вид документа', kind: 'text' },
  authority: { key: 'authority', label: 'Орган / издатель', kind: 'text' },
  documentNumber: { key: 'documentNumber', label: 'Номер документа', kind: 'text' },
  approvalDate: { key: 'approvalDate', label: 'Дата утверждения', kind: 'date' },
  effectiveDate: { key: 'effectiveDate', label: 'Дата введения в действие', kind: 'date' },
  revision: { key: 'revision', label: 'Редакция', kind: 'text' },
  publicationSource: { key: 'publicationSource', label: 'Источник опубликования', kind: 'text' },
};

export const COMMON_FIELDS = [
  'title',
  'subtitle',
  'language',
  'authors',
  'year',
  'publisher',
  'publisherPlace',
  'doi',
  'edn',
  'url',
  'accessed',
  'note',
];

const JOURNAL_FIELDS = [
  'title',
  'authors',
  'language',
  'containerTitle',
  'year',
  'volume',
  'issue',
  'pages',
  'articleNumber',
  'doi',
  'edn',
  'url',
  'accessed',
  'note',
];

const BOOK_FIELDS = [
  'title',
  'subtitle',
  'authors',
  'editors',
  'translators',
  'language',
  'edition',
  'publisher',
  'publisherPlace',
  'year',
  'series',
  'numberOfVolumes',
  'volumeNumber',
  'extent',
  'isbn',
  'doi',
  'edn',
  'url',
  'accessed',
  'note',
];

const PATENT_FIELDS = [
  'title',
  'authors',
  'country',
  'patentKind',
  'patentNumber',
  'classification',
  'applicationNumber',
  'priorityDate',
  'filingDate',
  'publicationDate',
  'bulletin',
  'applicant',
  'patentee',
  'edn',
  'url',
  'note',
];

const CERT_FIELDS = [
  'title',
  'objectKind',
  'country',
  'certificateNumber',
  'applicationNumber',
  'filingDate',
  'registrationDate',
  'publicationDate',
  'authors',
  'applicant',
  'rightsholder',
  'edn',
  'url',
  'note',
];

const SOFTWARE_FIELDS = [
  'title',
  'authors',
  'developer',
  'organization',
  'language',
  'version',
  'releaseDate',
  'year',
  'platform',
  'repository',
  'url',
  'doi',
  'accessed',
  'note',
];

const WEB_FIELDS = [
  'title',
  'authors',
  'language',
  'siteTitle',
  'organization',
  'publicationDate',
  'modifiedDate',
  'year',
  'url',
  'accessed',
  'edn',
  'note',
];

const STANDARD_FIELDS = [
  'designation',
  'title',
  'documentKind',
  'authority',
  'documentNumber',
  'approvalDate',
  'effectiveDate',
  'revision',
  'publicationSource',
  'year',
  'url',
  'accessed',
  'note',
];

function def(
  id: SourceType,
  label: string,
  shortLabel: string,
  cslType: string,
  fields: string[],
  description: string,
): SourceTypeDef {
  const hasDesignation = fields.includes('designation');
  return {
    id,
    label,
    shortLabel,
    cslType,
    requiredAny: hasDesignation ? ['title', 'designation'] : ['title'],
    fields: Array.from(new Set(fields)),
    description,
  };
}

export const SOURCE_TYPES: SourceTypeDef[] = [
  def('journalArticle', 'Статья в журнале', 'Статья', 'article-journal', JOURNAL_FIELDS, 'Статья в периодическом издании'),
  def(
    'conferencePaper',
    'Материалы конференции',
    'Доклад',
    'paper-conference',
    ['title', 'authors', 'language', 'containerTitle', 'conferenceName', 'conferencePlace', 'conferenceDate', 'year', 'pages', 'publisher', 'publisherPlace', 'doi', 'url', 'accessed', 'note'],
    'Доклад или статья в сборнике конференции',
  ),
  def(
    'conferenceAbstract',
    'Тезисы',
    'Тезисы',
    'paper-conference',
    ['title', 'authors', 'language', 'containerTitle', 'conferenceName', 'conferencePlace', 'conferenceDate', 'year', 'pages', 'url', 'accessed', 'note'],
    'Тезисы доклада',
  ),
  def(
    'preprint',
    'Препринт',
    'Препринт',
    'article',
    ['title', 'authors', 'language', 'archive', 'archiveId', 'version', 'date', 'year', 'doi', 'arxiv', 'url', 'accessed', 'note'],
    'Препринт в архиве',
  ),
  def('dissertation', 'Диссертация', 'Диссертация', 'thesis', ['title', 'authors', 'language', 'degree', 'specialty', 'organization', 'city', 'year', 'date', 'extent', 'url', 'accessed', 'note'], 'Диссертация на соискание учёной степени'),
  def('dissertationAbstract', 'Автореферат диссертации', 'Автореферат', 'thesis', ['title', 'authors', 'language', 'degree', 'specialty', 'organization', 'city', 'year', 'date', 'extent', 'url', 'accessed', 'note'], 'Автореферат диссертации'),
  def(
    'researchReport',
    'Отчёт о НИР',
    'Отчёт о НИР',
    'report',
    ['title', 'authors', 'organization', 'supervisor', 'designation', 'regNumber', 'stage', 'year', 'date', 'extent', 'language', 'url', 'accessed', 'note'],
    'Научно-исследовательский отчёт',
  ),
  def('book', 'Книга', 'Книга', 'book', BOOK_FIELDS, 'Книга'),
  def('monograph', 'Монография', 'Монография', 'book', BOOK_FIELDS, 'Научная монография'),
  def('textbook', 'Учебник', 'Учебник', 'book', BOOK_FIELDS, 'Учебник'),
  def('studyGuide', 'Учебное пособие', 'Уч. пособие', 'book', BOOK_FIELDS, 'Учебное пособие'),
  def('reference', 'Справочник', 'Справочник', 'book', BOOK_FIELDS, 'Справочное издание'),
  def('encyclopedia', 'Энциклопедия', 'Энциклопедия', 'book', BOOK_FIELDS, 'Энциклопедическое издание'),
  def('multivolume', 'Многотомник', 'Многотомник', 'book', BOOK_FIELDS, 'Многотомное издание'),
  def(
    'bookChapter',
    'Глава книги',
    'Глава',
    'chapter',
    ['title', 'authors', 'bookTitle', 'editors', 'responsible', 'edition', 'publisher', 'publisherPlace', 'year', 'pages', 'language', 'isbn', 'doi', 'url', 'accessed', 'note'],
    'Глава или раздел книги',
  ),
  def('patent', 'Патент на изобретение', 'Патент', 'patent', PATENT_FIELDS, 'Патент на изобретение'),
  def('utilityModel', 'Патент на полезную модель', 'Полезная модель', 'patent', PATENT_FIELDS, 'Патент на полезную модель'),
  def('industrialDesign', 'Патент на промышленный образец', 'Пром. образец', 'patent', PATENT_FIELDS, 'Патент на промышленный образец'),
  def('softwareCertificate', 'Свидетельство о регистрации программы для ЭВМ', 'Свидетельство ПО', 'document', CERT_FIELDS, 'Свидетельство Роспатента на программу для ЭВМ'),
  def('databaseCertificate', 'Свидетельство о регистрации базы данных', 'Свидетельство БД', 'document', CERT_FIELDS, 'Свидетельство Роспатента на базу данных'),
  def('software', 'Программное обеспечение', 'ПО', 'software', SOFTWARE_FIELDS, 'Программа или программный комплекс'),
  def('repository', 'Репозиторий GitHub', 'Репозиторий', 'software', SOFTWARE_FIELDS, 'Публичный репозиторий исходного кода'),
  def('dataset', 'Набор данных', 'Данные', 'dataset', SOFTWARE_FIELDS, 'Набор данных'),
  def('webpage', 'Интернет-страница', 'Страница', 'webpage', WEB_FIELDS, 'Страница сайта'),
  def('electronicDocument', 'Электронный документ', 'Эл. документ', 'webpage', WEB_FIELDS, 'Электронный документ в сети'),
  def('gostStandard', 'ГОСТ', 'ГОСТ', 'standard', STANDARD_FIELDS, 'Стандарт ГОСТ'),
  def('isoStandard', 'ISO', 'ISO', 'standard', STANDARD_FIELDS, 'Международный стандарт ISO'),
  def('otherStandard', 'Другой стандарт', 'Стандарт', 'standard', STANDARD_FIELDS, 'Иной стандарт или технический документ'),
  def('law', 'Закон', 'Закон', 'legislation', STANDARD_FIELDS, 'Законодательный акт'),
  def('decree', 'Постановление', 'Постановление', 'regulation', STANDARD_FIELDS, 'Постановление'),
  def('order', 'Приказ', 'Приказ', 'regulation', STANDARD_FIELDS, 'Ведомственный приказ'),
  def('technicalDocumentation', 'Техническая документация', 'Тех. документация', 'report', STANDARD_FIELDS, 'Техническая документация'),
];

export const TYPE_BY_ID: Record<SourceType, SourceTypeDef> = Object.fromEntries(
  SOURCE_TYPES.map((t) => [t.id, t]),
) as Record<SourceType, SourceTypeDef>;

export function getTypeDef(type: SourceType): SourceTypeDef {
  return TYPE_BY_ID[type] || TYPE_BY_ID.book;
}

export function isAuthorArray(value: unknown): value is Author[] {
  return Array.isArray(value) && (value.length === 0 || typeof value[0] === 'object');
}

export function fieldIsEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) {
    if (value.length === 0) return true;
    return value.every((item) => {
      if (typeof item === 'string') return !item.trim();
      if (item && typeof item === 'object') {
        const a = item as Author;
        return !(a.family || '').trim() && !(a.given || '').trim() && !(a.literal || '').trim();
      }
      return true;
    });
  }
  return false;
}

export function fieldHasValue(value: unknown): boolean {
  return !fieldIsEmpty(value);
}

export function authorDisplayName(author: Author): string {
  if (author.literal && author.literal.trim()) return author.literal.trim();
  const family = (author.family || '').trim();
  const given = (author.given || '').trim();
  if (family && given) {
    if (given.includes('.')) return `${family} ${given}`;
    return `${family} ${given}`;
  }
  return family || given;
}

export function formatAuthorsShort(authors: Author[] | undefined, max = 3): string {
  if (!authors || authors.length === 0) return '';
  const names = authors.map(authorDisplayName).filter(Boolean);
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} и др.`;
}

export function sourceTitle(source: Source): string {
  if (source.mode === 'free') {
    const t = source.free?.text || source.originalText || '';
    return t.trim();
  }
  const fields = source.fields || {};
  return (
    String(fields.title || '').trim() ||
    String(fields.designation || '').trim() ||
    String(fields.patentNumber || fields.certificateNumber || '').trim() ||
    (source.originalText || '').trim() ||
    'Без названия'
  );
}

export function sourceYear(source: Source): string {
  const f = source.fields || {};
  const raw = f.year || f.date || f.publicationDate || f.releaseDate || '';
  const m = /(\d{4})/.exec(String(raw));
  return m ? m[1] : '';
}

export function sourceAuthors(source: Source): Author[] {
  const authors = source.fields?.authors;
  if (Array.isArray(authors)) return authors;
  return [];
}

export function sourceLanguageCategory(source: Source): 'ru' | 'foreign' | 'unknown' {
  const lang = String(source.fields?.language || '').trim().toLowerCase();
  if (!lang) return 'unknown';
  if (lang === 'ru' || lang.startsWith('ru-') || lang.startsWith('ru_')) return 'ru';
  return 'foreign';
}

export function sourceSearchText(source: Source): string {
  const parts: string[] = [];
  const f = source.fields || {};
  parts.push(sourceTitle(source));
  parts.push(source.mode === 'free' ? source.free?.text || '' : '');
  parts.push(source.originalText || '');
  parts.push(formatAuthorsShort(sourceAuthors(source), 10));
  for (const key of [
    'subtitle',
    'language',
    'containerTitle',
    'siteTitle',
    'bookTitle',
    'publisher',
    'organization',
    'year',
    'date',
    'doi',
    'edn',
    'isbn',
    'issn',
    'arxiv',
    'url',
    'certificateNumber',
    'patentNumber',
    'designation',
    'documentNumber',
    'registrationDate',
    'filingDate',
    'publicationDate',
    'applicant',
    'rightsholder',
    'note',
  ]) {
    const v = f[key];
    if (typeof v === 'string') parts.push(v);
    if (Array.isArray(v)) {
      for (const item of v) {
        if (item && typeof item === 'object') parts.push(authorDisplayName(item as Author));
        else if (typeof item === 'string') parts.push(item);
      }
    }
  }
  return parts.join(' ').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function sourceMatchesQuery(source: Source, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = sourceSearchText(source);
  const tokens = q.split(/\s+/).filter(Boolean);
  return tokens.every((t) => hay.includes(t));
}

export interface ValidationIssue {
  field: string;
  code: string;
  message: string;
  severity: 'error' | 'warning';
}

export function validateSource(source: Source): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!source || typeof source !== 'object') {
    return [{ field: '', code: 'invalid_source', message: 'Пустая карточка источника.', severity: 'error' }];
  }
  if (source.mode === 'free') {
    const text = (source.free?.text || source.fields?.title || '').trim();
    if (!text && !(source.originalText || '').trim()) {
      issues.push({
        field: 'free.text',
        code: 'free_text_required',
        message: 'Свободная запись не может быть пустой.',
        severity: 'error',
      });
    }
  } else {
    const def = getTypeDef(source.type);
    const fields = source.fields || {};
    const ok = def.requiredAny.some((key) => fieldHasValue(fields[key]));
    if (!ok) {
      const label = def.requiredAny.includes('designation')
        ? 'заглавие или обозначение документа'
        : 'заглавие';
      issues.push({
        field: def.requiredAny[0],
        code: 'required_field_missing',
        message: `Для типа «${def.label}» требуется ${label}.`,
        severity: 'error',
      });
    }
  }
  if (!source.type || !TYPE_BY_ID[source.type]) {
    issues.push({ field: 'type', code: 'unknown_type', message: 'Неизвестный тип источника.', severity: 'error' });
  }
  return issues;
}

export function sourceIsValid(source: Source): boolean {
  return !validateSource(source).some((i) => i.severity === 'error');
}

/** Смена типа сохраняет все значения полей, возвращает список скрытых непустых полей. */
export function analyzeTypeChange(
  source: Source,
  newType: SourceType,
): { source: Source; hiddenFields: string[] } {
  const def = getTypeDef(newType);
  const allowed = new Set(def.fields);
  const hiddenFields: string[] = [];
  for (const [key, value] of Object.entries(source.fields || {})) {
    if (key === 'language') continue;
    if (FIELD_DEFS[key] && !allowed.has(key) && fieldHasValue(value)) {
      hiddenFields.push(key);
    }
  }
  const updated: Source = {
    ...source,
    type: newType,
    fields: { ...source.fields },
    updatedAt: new Date().toISOString(),
  };
  return { source: updated, hiddenFields };
}

export function changeSourceType(source: Source, newType: SourceType): Source {
  return analyzeTypeChange(source, newType).source;
}

export function makeStructuredSource(
  type: SourceType,
  fields: SourceFields,
  extra: Partial<Source> = {},
): Source {
  return {
    id: extra.id || generateId('s'),
    type,
    mode: 'structured',
    fields: { ...fields },
    ...extra,
  };
}

export function makeFreeSource(input: {
  text: string;
  originalText?: string;
  oldNumber?: number;
  id?: string;
  sortKey?: string;
  originalNumber?: number;
}): Source {
  const cleanText = input.text.trim();
  return {
    id: input.id || generateId('s'),
    type: 'electronicDocument',
    mode: 'free',
    fields: { language: '' },
    originalText: input.originalText ?? input.text,
    originalNumber: input.originalNumber ?? input.oldNumber,
    free: {
      text: cleanText.replace(/^\s*\[\d+[^\]]*\]\s*/, '').trim() || cleanText,
      ...(input.sortKey ? { sortKey: input.sortKey } : {}),
    },
  };
}

/** Разбирает многострочное поле авторов: «Иванов И.И.; ООО Ромашка» или по одному в строке. */
export function parseAuthorsInput(input: string): Author[] {
  const trimmed = input.trim();
  if (!trimmed) return [];
  const chunks = trimmed
    .split(/\n|;|\s+\/\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return chunks.map((chunk) => {
    if (chunk.includes(',')) {
      const [family, ...rest] = chunk.split(',');
      const given = rest.join(',').trim();
      if (family.trim() && given) return { family: family.trim(), given };
    }
    // «Иванов И. И.»
    const m = /^([A-ZА-ЯЁ][A-Za-zА-Яа-яЁё'’\-]+)\s+([A-ZА-ЯЁ]\.\s*(?:[A-ZА-ЯЁ]\.)?)$/.exec(chunk);
    if (m) return { family: m[1], given: m[2].replace(/\s+/g, ' ').trim() };
    return { literal: chunk };
  });
}

export function formatAuthorsInput(authors: Author[] | undefined): string {
  if (!authors || authors.length === 0) return '';
  return authors
    .map((a) => {
      if (a.literal) return a.literal;
      if (a.family && a.given) return `${a.family}, ${a.given}`;
      return a.family || a.given || '';
    })
    .filter(Boolean)
    .join('; ');
}

/** Нормализация DOI: убирает префиксы https://doi.org/ и doi:. */
export function normalizeDoi(raw: string): string | null {
  if (!raw) return null;
  let s = raw.trim().replace(/[.,;)\]]+$/g, '');
  s = s.replace(/^(?:https?:\/\/)?(?:dx\.)?doi\.org\//i, '');
  s = s.replace(/^doi:\s*/i, '');
  const m = /^(10\.\d{4,9}\/\S+)$/i.exec(s.trim());
  return m ? m[1] : null;
}

export function extractDoi(text: string): string | null {
  if (!text) return null;
  const m = /(10\.\d{4,9}\/[^\s"'<>]+)/i.exec(text);
  return m ? normalizeDoi(m[1]) : null;
}

export function normalizeArxivId(raw: string): string | null {
  if (!raw) return null;
  let s = raw.trim();
  const urlMatch = /arxiv\.org\/(?:abs|pdf)\/([^\s?#]+?)(?:\.pdf)?(?:\?|#|$)/i.exec(s);
  if (urlMatch) s = urlMatch[1];
  s = s.replace(/^arxiv:\s*/i, '').replace(/\.pdf$/i, '').trim();
  if (/^\d{4}\.\d{4,5}(?:v\d+)?$/.test(s)) return s.replace(/v\d+$/, '');
  if (/^[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?$/.test(s)) return s.replace(/v\d+$/, '');
  return null;
}

export function isHttpUrl(raw: string): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sourceFingerprint(source: Source): string {
  const norm = {
    type: source.type,
    mode: source.mode,
    title: sourceTitle(source).toLowerCase().replace(/\s+/g, ' ').trim(),
    authors: sourceAuthors(source)
      .map((a) => authorDisplayName(a).toLowerCase())
      .join('|'),
    year: sourceYear(source),
    doi: normalizeDoi(String(source.fields?.doi || '')) || '',
    edn: String(source.fields?.edn || '').trim().toLowerCase(),
    certificateNumber: String(source.fields?.certificateNumber || '').trim(),
    patentNumber: String(source.fields?.patentNumber || '').trim(),
    isbn: String(source.fields?.isbn || '').replace(/[-\s]/g, ''),
    freeText: (source.free?.text || '').toLowerCase().replace(/\s+/g, ' ').trim(),
  };
  return JSON.stringify(norm);
}

export function cloneSource(source: Source, newId = false): Source {
  const copy = JSON.parse(JSON.stringify(source)) as Source;
  if (newId) copy.id = generateId('s');
  return copy;
}

/** Превращает свободную запись в структурированную, сохраняя ID и исходный текст. */
export function applyParsedFields(
  source: Source,
  type: SourceType,
  fields: SourceFields,
): Source {
  return {
    ...source,
    type,
    mode: 'structured',
    fields: {
      ...fields,
      ...(source.fields?.language && !fields.language ? { language: source.fields.language } : {}),
    },
    originalText: source.originalText ?? source.free?.text,
    updatedAt: new Date().toISOString(),
  };
}
