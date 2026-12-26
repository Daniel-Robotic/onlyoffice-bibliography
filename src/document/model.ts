import type { Profile, StyleSnapshot, TextRun } from '../styles/profile';

export const SCHEMA_VERSION = 1;
export const BIB_NAMESPACE = 'urn:onlyoffice:bibliography:v1';
export const STATE_ROOT_TAG = 'bib:state';
export const STATE_PAYLOAD_TAG = 'bib:payload';
export const CITATION_TAG_PREFIX = 'bibg:';
export const LIST_TAG = 'biblist';
export const LIST_TAG_PREFIX = 'biblist';

export type { TextRun };

export type SourceType =
  | 'journalArticle'
  | 'conferencePaper'
  | 'conferenceAbstract'
  | 'preprint'
  | 'dissertation'
  | 'dissertationAbstract'
  | 'researchReport'
  | 'book'
  | 'monograph'
  | 'textbook'
  | 'studyGuide'
  | 'reference'
  | 'encyclopedia'
  | 'multivolume'
  | 'bookChapter'
  | 'patent'
  | 'utilityModel'
  | 'industrialDesign'
  | 'softwareCertificate'
  | 'databaseCertificate'
  | 'software'
  | 'repository'
  | 'dataset'
  | 'webpage'
  | 'electronicDocument'
  | 'gostStandard'
  | 'isoStandard'
  | 'otherStandard'
  | 'law'
  | 'decree'
  | 'order'
  | 'technicalDocumentation';

export type AuthorRole =
  | 'author'
  | 'editor'
  | 'translator'
  | 'supervisor'
  | 'applicant'
  | 'rightsholder'
  | 'patentee'
  | 'developer';

export interface Author {
  family?: string;
  given?: string;
  /** Организация или неразобранное имя целиком. */
  literal?: string;
  affiliation?: string;
}

export type FieldValue = string | string[] | Author[] | number | boolean | null;

export interface SourceFields {
  title?: string;
  subtitle?: string;
  language?: string;
  authors?: Author[];
  editors?: Author[];
  translators?: Author[];
  publisher?: string;
  publisherPlace?: string;
  year?: string;
  date?: string;
  accessed?: string;
  doi?: string;
  edn?: string;
  isbn?: string;
  issn?: string;
  arxiv?: string;
  url?: string;
  note?: string;
  edition?: string;
  series?: string;
  numberOfVolumes?: string;
  volumeNumber?: string;
  extent?: string;
  pages?: string;
  volume?: string;
  issue?: string;
  articleNumber?: string;
  containerTitle?: string;
  conferenceName?: string;
  conferencePlace?: string;
  conferenceDate?: string;
  archive?: string;
  archiveId?: string;
  version?: string;
  degree?: string;
  specialty?: string;
  organization?: string;
  city?: string;
  supervisor?: Author[];
  designation?: string;
  regNumber?: string;
  stage?: string;
  bookTitle?: string;
  responsible?: Author[];
  country?: string;
  patentKind?: string;
  patentNumber?: string;
  classification?: string;
  applicationNumber?: string;
  priorityDate?: string;
  filingDate?: string;
  publicationDate?: string;
  bulletin?: string;
  applicant?: Author[];
  patentee?: Author[];
  objectKind?: string;
  certificateNumber?: string;
  registrationDate?: string;
  rightsholder?: Author[];
  developer?: Author[];
  releaseDate?: string;
  platform?: string;
  repository?: string;
  siteTitle?: string;
  modifiedDate?: string;
  documentKind?: string;
  authority?: string;
  documentNumber?: string;
  approvalDate?: string;
  effectiveDate?: string;
  revision?: string;
  publicationSource?: string;
  /** Дополнительные/скрытые поля, сохраняемые при смене типа. */
  [key: string]: unknown;
}

export interface FreeRecord {
  /** Выводимый текст свободной записи без подтверждённого старого номера. */
  text: string;
  /** Необязательный ключ сортировки. */
  sortKey?: string;
}

export interface SourceProvenance {
  origin?: string;
  provider?: string;
  importedAt?: string;
  candidateId?: string;
  note?: string;
  raw?: string;
  favoriteId?: string;
}

export interface Source {
  id: string;
  type: SourceType;
  mode: 'structured' | 'free';
  fields: SourceFields;
  /** Полный исходный библиографический текст (включая старый номер, если был). */
  originalText?: string;
  /** Старый номер при миграции/импорте. */
  originalNumber?: number;
  extensions?: Record<string, unknown>;
  provenance?: SourceProvenance;
  free?: FreeRecord;
  marked?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type LocatorType =
  | 'page'
  | 'chapter'
  | 'section'
  | 'volume'
  | 'paragraph'
  | 'note'
  | 'line'
  | 'figure'
  | 'table'
  | 'part'
  | 'none';

export interface CitationItem {
  sourceId: string;
  locatorType?: LocatorType;
  locator?: string;
  prefix?: string;
  suffix?: string;
}

export interface Citation {
  id: string;
  items: CitationItem[];
}

export type IncludeMode = 'cited' | 'all' | 'citedMarked';
export type SortMode = 'firstMention' | 'author' | 'title' | 'yearAsc' | 'yearDesc' | 'csl' | 'manual';
export type LanguageGrouping = 'none' | 'ruFirst' | 'foreignFirst';
export type ListNumberStyle = 'dot' | 'none' | 'bracket' | 'number' | 'auto';

export interface ParagraphFormat {
  fontFamily?: string;
  fontSizePt?: number;
  lineSpacing?: number;
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  leftIndentPt?: number;
  hangingIndentPt?: number;
  firstLineIndentPt?: number;
  alignment?: 'left' | 'justify' | 'center' | 'right';
  numbering?: ListNumberStyle;
  bold?: boolean;
  italic?: boolean;
}

export interface BibliographyState {
  heading: string;
  includeMode: IncludeMode;
  sortMode: SortMode;
  languageGrouping: LanguageGrouping;
  manualOrder: string[];
  paragraph: ParagraphFormat;
}

export interface AppSettings {
  uiLanguage: 'ru' | 'en';
  confirmRemoveLast: boolean;
  quickSearchHotkey?: string;
  autoUpdateOnEvents?: boolean;
  lastExportFormat?: string;
  [key: string]: unknown;
}

export interface IgnoredWarning {
  key: string;
  fingerprint: string;
  ignoredAt?: string;
}

export interface DocumentState {
  schemaVersion: number;
  documentId: string;
  revision: number;
  sources: Source[];
  citations: Citation[];
  bibliography: BibliographyState;
  styleSnapshot: StyleSnapshot;
  settings: AppSettings;
  ignoredWarnings: IgnoredWarning[];
  updatedAt?: string;
}

export interface DocumentGroupRef {
  tag: string;
  citationId: string | null;
  sourceIds: string[];
  internalId?: string;
  text?: string;
  occurrence: number;
  order: number;
  /** Индекс абзаца в документе (для определения позиции вставки). */
  paragraphIndex?: number;
  known: boolean;
  copied?: boolean;
  broken?: boolean;
  /** Для скопированной группы — исходный ID, из которого сделана копия. */
  copiedFrom?: string;
}

export interface ListControlRef {
  tag: string;
  internalId?: string;
  paragraphCount?: number;
  text?: string;
  order?: number;
}

export interface SnapshotIssue {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  groupTag?: string;
  citationId?: string;
  sourceId?: string;
  data?: Record<string, unknown>;
}

export interface Snapshot {
  state: DocumentState;
  revision: number;
  hasStateXml: boolean;
  rawStateXml?: string;
  groups: DocumentGroupRef[];
  orderedGroupIds: string[];
  listControls: ListControlRef[];
  foreignControls: { kind: string; tag?: string; internalId?: string }[];
  issues: SnapshotIssue[];
  /** Тексты абзацев документа в порядке следования (для диагностики ручных ссылок). */
  paragraphTexts?: { text: string; controlTexts: string[] }[];
  pendingNormalization?: boolean;
  readOnly?: boolean;
}

export type WriteStage = 'validate' | 'snapshot' | 'guard' | 'text' | 'list' | 'xml' | 'verify' | 'commit';

export interface GroupWrite {
  kind: 'update' | 'insert' | 'remove';
  citationId: string;
  /** Селектор существующего элемента (internalId, затем tag+occurrence). */
  internalId?: string;
  oldTag?: string;
  occurrence?: number;
  newTag?: string;
  runs?: TextRun[];
  /** Для миграции: заменить старую ручную ссылку в абзаце на управляемую группу. */
  replaceText?: {
    paragraphIndex: number;
    matchIndex: number;
    oldText: string;
  };
}

export interface ListWrite {
  action: 'create' | 'update' | 'move' | 'delete' | 'replace';
  tag: string;
  internalId?: string;
  heading?: string;
  paragraphs: TextRun[][];
  paragraphFormat?: ParagraphFormat;
  /** Для миграции: абзацы старого списка, которые заменяются единым списком. */
  replaceParagraphIndexes?: number[];
  /** Тексты заменяемых абзацев (для точного поиска в редакторе). */
  replaceParagraphTexts?: string[];
}

export type PlainCopyMode = 'citation' | 'list';

export interface PlainCopyPlan {
  /** Развернуть inline content control в обычные run, сохранив видимое форматирование. */
  unwrapGroupTags: string[];
  /** Развернуть блочный список, сохранив абзацы. */
  unwrapListTag?: string;
  /** Удалить нашу XML-часть. */
  removeStateXml: boolean;
}

export interface WriteGuard {
  /** Требуется подтверждение, что работа идёт с отдельной копией (миграция/публикационная копия). */
  requiresCopyConfirmation?: boolean;
  confirmedCopy?: boolean;
  /** Требуется подтверждение резервной копии, если backend не гарантирует атомарный откат. */
  requiresBackupConfirmation?: boolean;
  confirmedBackup?: boolean;
  reason?: string;
}

export interface WritePlan {
  expectedRevision: number;
  documentId: string;
  state: DocumentState;
  kind?: 'normal' | 'update' | 'insertCitation' | 'editCitation' | 'migration' | 'plainCopy' | 'libraryEdit';
  groupWrites: GroupWrite[];
  listWrite?: ListWrite | null;
  plainCopy?: PlainCopyPlan | null;
  /** Ожидаемые тексты затронутых групп для проверки после записи. */
  expectedGroupTexts?: Record<string, string>;
  /** Ожидаемые группы, которые должны присутствовать в документе после записи. */
  groupsExpected?: { citationId: string; tag: string; internalId?: string }[];
  guard?: WriteGuard;
}

export type WriteErrorCode =
  | 'OK'
  | 'INVALID_PLAN'
  | 'READ_ONLY'
  | 'SCHEMA_VERSION_UNSUPPORTED'
  | 'REVISION_MISMATCH'
  | 'DOCUMENT_MISMATCH'
  | 'COPY_CONFIRMATION_REQUIRED'
  | 'BACKUP_REQUIRED'
  | 'WRITE_FAILED'
  | 'VERIFY_FAILED'
  | 'ROLLED_BACK'
  | 'RECOVERY_REQUIRED';

export interface WriteResult {
  ok: boolean;
  code: WriteErrorCode;
  /** Были ли фактически применены изменения в документе. */
  wrote: boolean;
  rolledBack?: boolean;
  revision?: number;
  failedStage?: WriteStage;
  recoveryRequired?: boolean;
  message?: string;
  snapshot?: Snapshot;
}

export interface OrderedLibrary {
  /** ID источников в порядке списка (нумерация 1..N). */
  order: string[];
  /** Карточки источников по ID для форматирования. */
  sourcesById?: Record<string, Source>;
  /** Номер каждого включённого источника. */
  numbers: Record<string, number>;
  /** Все источники, присутствующие в документе (для диагностики). */
  citedIds: string[];
  firstMentionIds: string[];
  includedIds: string[];
}

export interface Finding {
  id: string;
  key?: string;
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  sourceId?: string;
  citationId?: string;
  groupTag?: string;
  field?: string;
  fingerprint?: string;
}

export type { Profile, StyleSnapshot };
