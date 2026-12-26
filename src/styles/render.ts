import CSL from 'citeproc';
import type {
  Author,
  CitationItem,
  OrderedLibrary,
  Source,
  SourceFields,
  SourceType,
} from '../document/model';
import { getTypeDef, normalizeDoi, sourceYear } from '../library/types';
import { getLocaleXml } from './locales';
import {
  DEFAULT_CITATION_FORMAT,
  type Profile,
  type TemplateField,
  type TextRun,
  type TypeTemplate,
} from './profile';
import { BUNDLED_PROFILES, getBundledProfile } from './profiles';

// ---------- Преобразование источника в CSL-JSON ----------

function dateParts(value?: string): number[][] | undefined {
  if (!value) return undefined;
  const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?/.exec(String(value).trim());
  if (!m) return undefined;
  const p = [Number(m[1])];
  if (m[2]) p.push(Number(m[2]));
  if (m[3]) p.push(Number(m[3]));
  return [p];
}

function cslName(a: Author): Record<string, unknown> {
  if (a.literal) return { literal: a.literal };
  const o: Record<string, unknown> = {};
  if (a.family) o.family = a.family;
  if (a.given) o.given = a.given;
  return o;
}

export function sourceToCslItem(source: Source, profile?: Profile): Record<string, unknown> {
  const f = source.fields || {};
  const def = getTypeDef(source.type);
  const item: Record<string, unknown> = {
    id: source.id,
    type: def.cslType,
  };
  if (f.title) item.title = f.title;
  if (f.subtitle) item['title-short'] = f.subtitle;
  const lang = String(f.language || '').trim();
  if (lang) {
    // В стиле ГОСТ русскоязычные источники определяются пустым полем language.
    // В данных карточки каноническое значение «ru» сохраняется.
    if (profile?.family === 'gost' && /^ru(?:[-_]|$)/i.test(lang)) {
      // не передаём language в CSL
    } else {
      item.language = lang;
    }
  }
  if (f.authors?.length) item.author = f.authors.map(cslName);
  if (f.editors?.length) item.editor = f.editors.map(cslName);
  if (f.translators?.length) item.translator = f.translators.map(cslName);
  if (f.containerTitle) item['container-title'] = f.containerTitle;
  if (f.bookTitle) item['container-title'] = f.bookTitle;
  if (f.series) item['collection-title'] = f.series;
  if (f.conferenceName) item['event-title'] = f.conferenceName;
  if (f.conferencePlace) item['event-place'] = f.conferencePlace;
  if (f.conferenceDate) {
    const dp = dateParts(f.conferenceDate);
    if (dp) item['event-date'] = { 'date-parts': dp };
  }
  const publisher = f.publisher || f.organization;
  if (publisher) item.publisher = publisher;
  const place = f.publisherPlace || f.city;
  if (place) item['publisher-place'] = place;
  if (f.volume) item.volume = f.volume;
  else if (f.volumeNumber) item.volume = f.volumeNumber;
  if (f.issue) item.issue = f.issue;
  if (f.pages) item.page = String(f.pages).replace(/\s*[–—]\s*/g, '-');
  if (f.articleNumber) item['article-number'] = f.articleNumber;
  if (f.numberOfVolumes) item['number-of-volumes'] = f.numberOfVolumes;
  if (f.extent) {
    const pages = String(f.extent).match(/\d[\d\s–-]*/);
    item['number-of-pages'] = pages ? pages[0].trim() : String(f.extent);
  }
  if (f.edition) item.edition = f.edition;
  const doi = normalizeDoi(String(f.doi || ''));
  if (doi) item.DOI = doi;
  if (f.isbn) item.ISBN = f.isbn;
  if (f.issn) item.ISSN = f.issn;
  if (f.url) item.URL = f.url;
  if (f.note) item.note = f.note;
  if (f.archive) item.archive = f.archive;
  const archiveLoc = f.arxiv || f.archiveId;
  if (archiveLoc) item.archive_location = archiveLoc;
  if (f.version) item.version = f.version;

  const number =
    f.patentNumber ||
    f.certificateNumber ||
    f.designation ||
    f.documentNumber ||
    f.regNumber ||
    '';
  if (number) item.number = number;
  const genre = f.objectKind || f.degree || f.documentKind || f.patentKind || '';
  if (genre) item.genre = genre;

  const issuedRaw = f.date || f.year || f.publicationDate || f.filingDate || f.releaseDate || '';
  const issued = dateParts(issuedRaw);
  if (issued) item.issued = { 'date-parts': issued };
  const accessed = dateParts(f.accessed);
  if (accessed) item.accessed = { 'date-parts': accessed };
  return item;
}

export function profileCslXml(profile: Profile): string {
  if (profile.cslXml) return profile.cslXml;
  const bundled = getBundledProfile(profile.id);
  if (bundled?.cslXml) return bundled.cslXml;
  return BUNDLED_PROFILES[0]?.cslXml || '';
}

function profileLocale(profile: Profile): string {
  return profile.cslLocale || 'ru-RU';
}

function createEngine(profile: Profile, items: Map<string, Record<string, unknown>>, ids: string[]): any {
  const sys = {
    retrieveLocale: (lang: string) => getLocaleXml(lang || profileLocale(profile)),
    retrieveItem: (id: string) => items.get(id),
  };
  const engine = new CSL.Engine(sys, profileCslXml(profile), profileLocale(profile));
  engine.setOutputFormat('html');
  engine.updateItems(ids);
  return engine;
}

/** Возвращает порядок источников по правилам сортировки CSL-стиля (без свободных записей). */
export function computeCslOrder(sources: Source[], profile: Profile): string[] {
  const structured = sources.filter((s) => s.mode !== 'free');
  const ids = structured.map((s) => s.id);
  if (ids.length <= 1) return ids;
  try {
    const items = new Map<string, Record<string, unknown>>();
    for (const s of structured) items.set(s.id, sourceToCslItem(s, profile));
    const engine = createEngine(profile, items, ids);
    const bib = engine.makeBibliography();
    const rawIds: unknown[] = bib?.[0]?.entry_ids || [];
    const ordered: string[] = [];
    for (const entry of rawIds) {
      const id = Array.isArray(entry) ? String(entry[0]) : String(entry);
      if (items.has(id) && !ordered.includes(id)) ordered.push(id);
    }
    for (const s of structured) if (!ordered.includes(s.id)) ordered.push(s.id);
    return ordered;
  } catch {
    return ids;
  }
}

// ---------- Разбор HTML результата citeproc в TextRun[] ----------

export function decodeHtmlEntities(text: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '–',
    mdash: '—',
    laquo: '«',
    raquo: '»',
    hellip: '…',
    minus: '−',
    thinsp: ' ',
    ensp: ' ',
    emsp: ' ',
    bull: '•',
    middot: '·',
  };
  const decoded = text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, ent: string) => {
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const cp = parseInt(ent.slice(2), 16);
      if (cp === 160) return ' ';
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    if (ent.startsWith('#')) {
      const cp = parseInt(ent.slice(1), 10);
      if (cp === 160) return ' ';
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    if (named[ent]) return named[ent];
    if (named[ent.toLowerCase()]) return named[ent.toLowerCase()];
    return m;
  });
  // Неразрывные пробелы из CSL (&#160; / U+00A0) в DOCX выглядят как посторонний символ;
  // выводим обычные пробелы, чтобы текст оставался предсказуемым для пользователя и поиска.
  return decoded.replace(/[\u00a0\u2007\u202f]/g, ' ');
}

export interface ParsedCslEntry {
  runs: TextRun[];
  text: string;
  numberPrefix?: string;
}

export interface ParseCslHtmlOptions {
  /** Для списка литературы: отделить ведущий номер и вернуть его в numberPrefix. */
  stripNumber?: boolean;
}

function pushRun(runs: TextRun[], text: string, fmt: Partial<TextRun>): void {
  if (!text) return;
  const last = runs[runs.length - 1];
  if (
    last &&
    !last.italic === !fmt.italic &&
    !last.bold === !fmt.bold &&
    last.vertAlign === fmt.vertAlign &&
    !last.smallCaps === !fmt.smallCaps &&
    last.underline === fmt.underline &&
    last.strikeout === fmt.strikeout &&
    last.fontFamily === fmt.fontFamily &&
    last.fontSizePt === fmt.fontSizePt &&
    last.color === fmt.color
  ) {
    last.text += text;
  } else {
    runs.push({ text, ...fmt });
  }
}

/** Преобразует HTML-вывод citeproc в безопасные TextRun (без выполнения разметки). */
export function parseCslHtml(html: string, options: ParseCslHtmlOptions = {}): ParsedCslEntry {
  const stripNumber = options.stripNumber === true;
  let sourceHtml = String(html || '');
  let numberPrefix: string | undefined;
  // Внешняя обёртка csl-entry и левое поле (второе поле выравнивания).
  const leftM = /<div\s+class="csl-left-margin"[^>]*>([\s\S]*?)<\/div>/.exec(sourceHtml);
  if (leftM) {
    const leftText = decodeHtmlEntities(leftM[1].replace(/<[^>]*>/g, '')).trim();
    if (stripNumber) {
      numberPrefix = leftText ? `${leftText} ` : undefined;
      sourceHtml = sourceHtml.replace(leftM[0], '');
    } else {
      // Для ссылок левое поле не встречается; на всякий случай оставляем текст.
      sourceHtml = sourceHtml.replace(leftM[0], `<span>${leftM[1]}</span>`);
    }
  }
  sourceHtml = sourceHtml
    .replace(/<\/?div[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, ' ');

  const runs: TextRun[] = [];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>|([^<]+)/g;
  const stack: { tag: string; fmt: Partial<TextRun> }[] = [];
  let m: RegExpExecArray | null;
  const htmlText = sourceHtml;
  while ((m = re.exec(htmlText))) {
    if (m[4] !== undefined) {
      let text = decodeHtmlEntities(m[4]);
      text = text.replace(/\r\n/g, '\n');
      if (!text) continue;
      if (!runs.length && !text.trim()) continue;
      let fmt: Partial<TextRun> = {};
      for (const st of stack) fmt = { ...fmt, ...st.fmt };
      // Ведущий номер списка (например, «1.\t» или «[1] ») отделяем от текста записи.
      if (stripNumber && !runs.length && !numberPrefix) {
        const nm = /^(\s*)(\[\d+\]|\(\d+\)|\d+[.)])([ \t]*)/.exec(text);
        if (nm && nm[0].length < text.length + 1) {
          numberPrefix = `${nm[2]}${nm[3] || ' '}`;
          text = text.slice(nm[0].length);
          if (!text) continue;
        }
      }
      pushRun(runs, text, fmt);
      continue;
    }
    const closing = m[1] === '/';
    const tag = (m[2] || '').toLowerCase();
    const attrs = m[3] || '';
    if (!closing) {
      let fmt: Partial<TextRun> | null = null;
      if (tag === 'i' || tag === 'em') fmt = { italic: true };
      else if (tag === 'b' || tag === 'strong') fmt = { bold: true };
      else if (tag === 'sup') fmt = { vertAlign: 'superscript' };
      else if (tag === 'sub') fmt = { vertAlign: 'subscript' };
      else if (tag === 'u') fmt = { underline: true };
      else if (tag === 's' || tag === 'del') fmt = { strikeout: true };
      else if (tag === 'span' && /small-caps/i.test(attrs)) fmt = { smallCaps: true };
      if (fmt && !/\/\s*$/.test(attrs)) stack.push({ tag, fmt });
    } else {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          stack.splice(i, 1);
          break;
        }
      }
    }
  }
  // Убираем внешние пробелы/переводы строк из концов
  while (runs.length && !runs[0].text.trim()) runs.shift();
  while (runs.length && !runs[runs.length - 1].text.trim()) runs.pop();
  if (runs.length) {
    runs[0].text = runs[0].text.replace(/^\s+/, '');
    runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\s+$/, '');
  }
  const text = runs.map((r) => r.text).join('');
  return { runs, text, numberPrefix };
}

function replaceNumberInPrefix(prefix: string, n: number): string {
  if (!/\d/.test(prefix)) return `${prefix}${n}. `;
  return prefix.replace(/\d+/, String(n));
}

// ---------- Форматирование шаблонов (расширенный режим и конструктор) ----------

function toInitials(given: string): string {
  if (!given) return '';
  if (/\b[A-ZА-ЯЁ]\.[\sA-ZА-ЯЁ.]*$/.test(given.trim()) && !/[a-zа-яё]{2,}/.test(given)) {
    return given.trim();
  }
  const tokens = given.match(/[A-Za-zА-Яа-яЁё]+/g) || [];
  if (!tokens.length) return given;
  return tokens.map((t) => `${t[0].toUpperCase()}.`).join(' ');
}

function formatAuthorName(a: Author, opts: { initials?: boolean }): string {
  if (a.literal) return a.literal;
  const family = a.family || '';
  let given = a.given || '';
  if (opts.initials !== false && given) given = toInitials(given);
  return [family, given].filter(Boolean).join(' ').trim();
}

export function formatAuthorList(
  list: Author[] | undefined,
  opts: { maxAuthors?: number; initials?: boolean; language?: string; etAl?: string } = {},
): string {
  if (!list || !list.length) return '';
  const max = opts.maxAuthors && opts.maxAuthors > 0 ? opts.maxAuthors : list.length;
  const names = list.map((a) => formatAuthorName(a, opts));
  if (list.length > max) {
    const suffix = opts.etAl
      ? ` ${opts.etAl}`
      : /^en/i.test(opts.language || '')
        ? ' et al.'
        : ' и др.';
    return `${names.slice(0, max).join(', ')}${suffix}`;
  }
  return names.join(', ');
}

export function formatDateRu(iso?: string): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!m) return iso.trim();
  return `${m[3]}.${m[2]}.${m[1]}`;
}

function applyAbbreviations(value: string, abbr?: Record<string, string>): string {
  if (!abbr) return value;
  let out = value;
  for (const [k, v] of Object.entries(abbr)) {
    if (!k || !v) continue;
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'g'), v);
  }
  return out;
}

function valueToText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    if (value.length && typeof value[0] === 'object' && (value[0] as Author).family !== undefined || (value[0] as Author)?.literal !== undefined) {
      return formatAuthorList(value as Author[]);
    }
    return value.map(valueToText).filter(Boolean).join(', ');
  }
  return '';
}

function fieldValue(source: Source, field: TemplateField, profile: Profile): string {
  const f = source.fields || {};
  const overrides = profile.overrides || {};
  const lang = String(f.language || '');
  const authorsKey = field.field as keyof SourceFields;
  if (['authors', 'editors', 'translators', 'supervisor', 'applicant', 'patentee', 'rightsholder', 'developer', 'responsible'].includes(field.field)) {
    const list = f[authorsKey] as Author[] | undefined;
    const baseLang = String(lang || profile.cslLocale || 'ru-RU').toLowerCase();
    const shortLang = baseLang.split(/[-_]/)[0];
    const variant =
      overrides.languageVariants?.[baseLang] ||
      overrides.languageVariants?.[shortLang] ||
      overrides.languageVariants?.default;
    return formatAuthorList(list, {
      maxAuthors: field.maxAuthors ?? overrides.maxAuthors ?? 3,
      initials: field.initials ?? overrides.initials ?? true,
      language: lang,
      etAl: variant?.etAl,
    });
  }
  if (field.field === 'year') return sourceYear(source);
  const raw = f[authorsKey];
  let text = valueToText(raw);
  if (/(Date|accessed)$/.test(field.field)) {
    text = formatDateRu(text) || text;
  }
  if (field.abbreviate) text = applyAbbreviations(text, overrides.abbreviations);
  return text;
}

function smartJoin(prev: string, next: string, sep: string): string {
  if (!prev) return next;
  if (!next) return prev;
  let s = sep;
  const lastPrev = prev[prev.length - 1];
  if (s.startsWith('.') && /[.!?]/.test(lastPrev)) s = s.replace(/^\./, '');
  else if (s.startsWith(',') && /[,;:]/.test(lastPrev)) s = s.replace(/^,/, '');
  if (s.endsWith(' ') && /^[.!?,;:]/.test(next)) next = next.replace(/^[.!?,;:]\s*/, '');
  return `${prev}${s}${next}`;
}

function typeTemplateFor(profile: Profile, type: SourceType): TypeTemplate | undefined {
  const templates = profile.overrides?.typeTemplates;
  if (!templates) return undefined;
  return templates[type] || templates.default;
}

function renderTemplateRuns(
  source: Source,
  template: TypeTemplate,
  profile: Profile,
  index: number,
): TextRun[] {
  const sep = profile.overrides?.separator || template.separator || '. ';
  const segments: { text: string; runs: TextRun[]; italic: boolean; bold: boolean }[] = [];
  for (const field of template.fields || []) {
    if (field.onlyIf) {
      const cond = fieldValue(source, { field: field.onlyIf }, profile);
      if (!cond) continue;
    }
    const val = fieldValue(source, field, profile);
    if (!val) continue; // пустое поле полностью скрывает группу, разделитель и пунктуацию
    const label = field.label ? (/[\s:.,;]$/.test(field.label) ? field.label : `${field.label} `) : '';
    const prefix = field.prefix || '';
    const suffix = field.suffix || '';
    const text = `${prefix}${label}${val}${suffix}`;
    if (!text.trim()) continue;
    const italic = Boolean(field.italic || profile.overrides?.italicFields?.includes(field.field));
    const bold = Boolean(field.bold);
    segments.push({ text, runs: [{ text, italic, bold }], italic, bold });
  }
  if (!segments.length) return [];
  const typeKey = source.type;
  const before = profile.overrides?.textBefore?.[typeKey] || profile.overrides?.textBefore?.default || template.prefix || '';
  const after = profile.overrides?.textAfter?.[typeKey] || profile.overrides?.textAfter?.default || template.suffix || '';
  const runs: TextRun[] = [];
  if (before) runs.push({ text: before });
  let acc = '';
  segments.forEach((seg, i) => {
    if (i === 0) {
      acc = seg.text;
    } else {
      const joined = smartJoin(acc, seg.text, sep);
      const addSep = joined.slice(acc.length, joined.length - seg.text.length);
      if (addSep) runs.push({ text: addSep });
      acc = joined;
    }
    runs.push(...seg.runs);
  });
  if (after) runs.push({ text: after });
  return withNumberPrefix(runs, index, profile.paragraph.numbering === 'auto' ? 'dot' : profile.paragraph.numbering || 'dot');
}

export function formatEntryNumber(index: number, numbering?: string): string {
  switch (numbering) {
    case 'none':
      return '';
    case 'bracket':
      return `[${index}] `;
    case 'number':
      return `${index} `;
    case 'dot':
    case 'auto':
    default:
      return `${index}. `;
  }
}

function withNumberPrefix(runs: TextRun[], index: number, numbering: string): TextRun[] {
  const prefix = formatEntryNumber(index, numbering);
  if (!prefix) return runs;
  return [{ text: prefix }, ...runs];
}

export function defaultTemplateForType(type: SourceType, profile?: Profile): TypeTemplate {
  const def = getTypeDef(type);
  const fields: TemplateField[] = [];
  const order = def.fields;
  const italicFields = profile?.overrides?.italicFields || [];
  for (const key of order) {
    if (key === 'language' || key === 'note' || key === 'subtitle') continue;
    const f: TemplateField = { field: key };
    if (key === 'containerTitle' || key === 'bookTitle' || key === 'siteTitle' || italicFields.includes(key)) {
      f.italic = true;
    }
    if (['authors', 'editors', 'translators', 'supervisor', 'applicant', 'patentee', 'rightsholder', 'developer', 'responsible'].includes(key)) {
      f.maxAuthors = profile?.overrides?.maxAuthors ?? 3;
      f.initials = profile?.overrides?.initials ?? true;
    }
    fields.push(f);
  }
  return {
    type,
    separator: '. ',
    fields,
  };
}

// ---------- Специальные российские шаблоны (расширенный режим) ----------

function authorsText(list: Author[] | undefined, profile: Profile, lang?: string): string {
  return formatAuthorList(list, {
    maxAuthors: profile.overrides?.maxAuthors ?? 3,
    initials: profile.overrides?.initials ?? true,
    language: lang,
  });
}

function ensureList(runs: TextRun[]): TextRun[] {
  return runs.length ? runs : [];
}

function buildCertificateRuns(source: Source, profile: Profile, index: number): TextRun[] {
  const f = source.fields || {};
  const isDb = source.type === 'databaseCertificate';
  const kind = f.objectKind || (isDb ? 'База данных' : 'Программа для ЭВМ');
  const parts: string[] = [];
  parts.push(`Свидетельство о государственной регистрации ${isDb ? 'базы данных' : 'программы для ЭВМ'}`);
  if (f.certificateNumber) parts.push(`№ ${f.certificateNumber}`);
  let head = parts.join(' ');
  if (f.country) head += ` ${f.country}`;
  head += '.';
  let text = head;
  if (f.title) text += ` «${f.title}»`;
  const dates: string[] = [];
  if (f.filingDate) dates.push(`заявл. ${formatDateRu(f.filingDate)}`);
  if (f.registrationDate) dates.push(`зарегистр. ${formatDateRu(f.registrationDate)}`);
  if (f.publicationDate) dates.push(`опубл. ${formatDateRu(f.publicationDate)}`);
  if (dates.length) text += ` : ${dates.join(' : ')}`;
  if (f.applicationNumber) text += ` : заявка № ${f.applicationNumber}`;
  const auth = authorsText(f.authors, profile, f.language);
  if (auth) text += ` / ${auth}`;
  if (f.applicant?.length) text += ` ; заявитель ${authorsText(f.applicant, profile, f.language)}`;
  if (f.rightsholder?.length) text += ` ; правообладатель ${authorsText(f.rightsholder, profile, f.language)}`;
  if (f.edn) text += ` – EDN ${f.edn}`;
  if (profile.overrides?.includeDoi && f.doi) text += ` – DOI: ${normalizeDoi(f.doi) || f.doi}`;
  text += '.';
  return withNumberPrefix([{ text }], index, profile.paragraph.numbering === 'auto' ? 'dot' : profile.paragraph.numbering || 'dot');
}

function buildPatentRuns(source: Source, profile: Profile, index: number): TextRun[] {
  const f = source.fields || {};
  const kind =
    f.patentKind ||
    (source.type === 'utilityModel' ? 'полезная модель' : source.type === 'industrialDesign' ? 'промышленный образец' : 'изобретение');
  let text = 'Патент';
  if (f.country) text += ` ${f.country}`;
  if (f.patentNumber) text += ` № ${f.patentNumber}`;
  if (f.classification) text += ` (${f.classification})`;
  text += ` на ${kind}`;
  if (f.title) text += `. ${f.title}`;
  const auth = authorsText(f.authors, profile, f.language);
  if (auth) text += ` / ${auth}`;
  if (f.applicationNumber) text += ` : заявка № ${f.applicationNumber}`;
  if (f.priorityDate) text += ` : приоритет ${formatDateRu(f.priorityDate)}`;
  if (f.filingDate) text += ` : заявл. ${formatDateRu(f.filingDate)}`;
  if (f.publicationDate) text += ` : опубл. ${formatDateRu(f.publicationDate)}`;
  if (f.bulletin) text += ` : бюл. ${f.bulletin}`;
  if (f.applicant?.length) text += ` ; заявитель ${authorsText(f.applicant, profile, f.language)}`;
  if (f.patentee?.length) text += ` ; патентообладатель ${authorsText(f.patentee, profile, f.language)}`;
  if (f.edn) text += ` – EDN ${f.edn}`;
  if (profile.overrides?.includeDoi && f.doi) text += ` – DOI: ${normalizeDoi(f.doi) || f.doi}`;
  text += '.';
  return withNumberPrefix([{ text }], index, profile.paragraph.numbering === 'auto' ? 'dot' : profile.paragraph.numbering || 'dot');
}

function buildStandardRuns(source: Source, profile: Profile, index: number): TextRun[] {
  const f = source.fields || {};
  let text = '';
  if (f.designation) text += `${f.designation}. `;
  if (f.title) text += `${f.title}`;
  if (f.documentKind) text += ` : ${f.documentKind}`;
  if (f.documentNumber && !f.designation) text += ` № ${f.documentNumber}`;
  if (f.authority) text += ` / ${f.authority}`;
  if (f.approvalDate) text += ` : утв. ${formatDateRu(f.approvalDate)}`;
  if (f.effectiveDate) text += ` : введ. ${formatDateRu(f.effectiveDate)}`;
  if (f.revision) text += ` : ред. ${f.revision}`;
  if (f.publicationSource) text += ` – ${f.publicationSource}`;
  if (f.year) text += `, ${f.year}`;
  if (f.url) text += ` – URL: ${f.url}`;
  if (f.accessed) text += ` (дата обращения: ${formatDateRu(f.accessed)})`;
  if (f.edn) text += ` – EDN ${f.edn}`;
  if (profile.overrides?.includeDoi && f.doi) text += ` – DOI: ${normalizeDoi(f.doi) || f.doi}`;
  if (!/[.!?]$/.test(text)) text += '.';
  return withNumberPrefix([{ text }], index, profile.paragraph.numbering === 'auto' ? 'dot' : profile.paragraph.numbering || 'dot');
}

function buildDissertationRuns(source: Source, profile: Profile, index: number): TextRun[] {
  const f = source.fields || {};
  const auth = authorsText(f.authors, profile, f.language);
  let text = '';
  if (auth) text += `${auth}. `;
  if (f.title) text += `${f.title} : `;
  text += source.type === 'dissertationAbstract' ? 'автореф. дис. ' : 'дис. ';
  if (f.degree) text += `${f.degree} `;
  if (f.specialty) text += `: ${f.specialty}`;
  const org = f.organization || '';
  if (org) text += ` / ${org}`;
  if (f.city) text += `. – ${f.city}`;
  if (f.year) text += `${f.city ? ', ' : '. – '}${f.year}`;
  if (f.extent) text += `. – ${f.extent}`;
  if (f.url) text += ` – URL: ${f.url}`;
  if (f.accessed) text += ` (дата обращения: ${formatDateRu(f.accessed)})`;
  if (profile.overrides?.includeDoi && f.doi) text += ` – DOI: ${normalizeDoi(f.doi) || f.doi}`;
  if (!/[.!?]$/.test(text)) text += '.';
  return withNumberPrefix([{ text }], index, profile.paragraph.numbering === 'auto' ? 'dot' : profile.paragraph.numbering || 'dot');
}

function buildReportRuns(source: Source, profile: Profile, index: number): TextRun[] {
  const f = source.fields || {};
  let text = '';
  if (f.title) text += `${f.title} : `;
  text += 'отчёт о НИР';
  if (f.designation) text += ` (${f.designation})`;
  if (f.organization) text += ` / ${f.organization}`;
  const sup = authorsText(f.supervisor, profile, f.language);
  if (sup) text += ` ; рук. ${sup}`;
  if (f.regNumber) text += ` : рег. № ${f.regNumber}`;
  if (f.stage) text += ` : этап ${f.stage}`;
  if (f.year) text += `. – ${f.year}`;
  if (f.extent) text += `. – ${f.extent}`;
  if (f.url) text += ` – URL: ${f.url}`;
  if (f.accessed) text += ` (дата обращения: ${formatDateRu(f.accessed)})`;
  if (profile.overrides?.includeDoi && f.doi) text += ` – DOI: ${normalizeDoi(f.doi) || f.doi}`;
  if (!/[.!?]$/.test(text)) text += '.';
  return withNumberPrefix([{ text }], index, profile.paragraph.numbering === 'auto' ? 'dot' : profile.paragraph.numbering || 'dot');
}

function buildSoftwareRuns(source: Source, profile: Profile, index: number): TextRun[] {
  const f = source.fields || {};
  const dev = authorsText(f.developer?.length ? f.developer : f.authors, profile, f.language);
  let text = '';
  if (f.title) text += `${f.title}`;
  if (dev) text += ` / ${dev}`;
  if (f.version) text += `. – Версия ${f.version}`;
  if (f.organization) text += ` / ${f.organization}`;
  if (f.platform) text += ` – ${f.platform}`;
  if (f.repository) text += ` – ${f.repository}`;
  if (f.releaseDate) text += ` – ${formatDateRu(f.releaseDate)}`;
  else if (f.year) text += ` – ${f.year}`;
  if (f.url) text += ` – URL: ${f.url}`;
  if (f.accessed) text += ` (дата обращения: ${formatDateRu(f.accessed)})`;
  if (profile.overrides?.includeDoi && f.doi) text += ` – DOI: ${normalizeDoi(f.doi) || f.doi}`;
  if (!/[.!?]$/.test(text)) text += '.';
  return withNumberPrefix([{ text }], index, profile.paragraph.numbering === 'auto' ? 'dot' : profile.paragraph.numbering || 'dot');
}

function buildWebRuns(source: Source, profile: Profile, index: number): TextRun[] {
  const f = source.fields || {};
  let text = '';
  const auth = authorsText(f.authors, profile, f.language);
  if (auth) text += `${auth}. `;
  if (f.title) text += `${f.title}`;
  if (/electronicDocument/i.test(source.type)) text += ' [Электронный ресурс]';
  if (f.siteTitle) text += ` // ${f.siteTitle}`;
  if (f.organization) text += ` / ${f.organization}`;
  if (f.publicationDate) text += `. – ${formatDateRu(f.publicationDate)}`;
  else if (f.year) text += `. – ${f.year}`;
  if (f.modifiedDate) text += ` (изм. ${formatDateRu(f.modifiedDate)})`;
  if (f.url) text += ` – URL: ${f.url}`;
  if (f.accessed) text += ` (дата обращения: ${formatDateRu(f.accessed)})`;
  if (f.edn) text += ` – EDN ${f.edn}`;
  if (profile.overrides?.includeDoi && f.doi) text += ` – DOI: ${normalizeDoi(f.doi) || f.doi}`;
  if (!/[.!?]$/.test(text)) text += '.';
  return withNumberPrefix([{ text }], index, profile.paragraph.numbering === 'auto' ? 'dot' : profile.paragraph.numbering || 'dot');
}

function buildPreprintRuns(source: Source, profile: Profile, index: number): TextRun[] {
  const f = source.fields || {};
  const auth = authorsText(f.authors, profile, f.language);
  let text = '';
  if (auth) text += `${auth}. `;
  if (f.title) text += `${f.title}. `;
  text += 'Препринт';
  if (f.archive) text += ` ${f.archive}`;
  if (f.archiveId || f.arxiv) text += `: ${f.arxiv || f.archiveId}`;
  if (f.version) text += ` (версия ${f.version})`;
  if (f.date) text += `, ${formatDateRu(f.date)}`;
  else if (f.year) text += `, ${f.year}`;
  if (f.doi) text += ` – DOI: ${normalizeDoi(f.doi) || f.doi}`;
  if (f.url) text += ` – URL: ${f.url}`;
  if (f.accessed) text += ` (дата обращения: ${formatDateRu(f.accessed)})`;
  if (!/[.!?]$/.test(text)) text += '.';
  return withNumberPrefix([{ text }], index, profile.paragraph.numbering === 'auto' ? 'dot' : profile.paragraph.numbering || 'dot');
}

const SPECIAL_BUILDERS: Partial<Record<SourceType, (s: Source, p: Profile, i: number) => TextRun[]>> = {
  softwareCertificate: buildCertificateRuns,
  databaseCertificate: buildCertificateRuns,
  patent: buildPatentRuns,
  utilityModel: buildPatentRuns,
  industrialDesign: buildPatentRuns,
  gostStandard: buildStandardRuns,
  isoStandard: buildStandardRuns,
  otherStandard: buildStandardRuns,
  law: buildStandardRuns,
  decree: buildStandardRuns,
  order: buildStandardRuns,
  technicalDocumentation: buildStandardRuns,
  dissertation: buildDissertationRuns,
  dissertationAbstract: buildDissertationRuns,
  researchReport: buildReportRuns,
  software: buildSoftwareRuns,
  repository: buildSoftwareRuns,
  dataset: buildSoftwareRuns,
  webpage: buildWebRuns,
  electronicDocument: buildWebRuns,
  preprint: buildPreprintRuns,
};

export function hasSpecialTemplate(type: SourceType): boolean {
  return Boolean(SPECIAL_BUILDERS[type]);
}

function appendSupplements(runs: TextRun[], supplements: string[]): TextRun[] {
  const filtered = supplements.filter(Boolean);
  if (!filtered.length) return runs;
  const currentText = runs.map((r) => r.text).join('');
  const additions = filtered.filter((sup) => {
    const kind = sup.split(':')[0].trim().toUpperCase();
    const val = sup.split(': ').slice(1).join(': ');
    if (!val) return false;
    if (kind === 'DOI' && /DOI/i.test(currentText)) return false;
    if (kind === 'EDN' && /EDN/i.test(currentText)) return false;
    return !currentText.includes(val);
  });
  if (!additions.length) return runs;
  const out = runs.map((r) => ({ ...r }));
  if (!out.length) return [{ text: additions.join(' – ') + '.' }];
  const endsPunct = /[.!?]$/.test(out[out.length - 1].text.trim());
  let text = additions.join(' – ');
  if (endsPunct) out.push({ text: ` – ${text}${/[.]$/.test(text) ? '' : '.'}` });
  else out.push({ text: `. – ${text}${/[.]$/.test(text) ? '' : '.'}` });
  return out;
}

function stripLeadingNumberFromRuns(runs: TextRun[]): TextRun[] {
  const copy = runs.map((r) => ({ ...r }));
  if (!copy.length) return copy;
  const first = copy[0];
  const m = /^\s*(?:\[\d+\]|\(\d+\)|\d+[.)]?)\s*(?:\t|\s)?/.exec(first.text);
  if (m) {
    first.text = first.text.slice(m[0].length);
    if (!first.text) copy.shift();
  }
  return copy;
}

function detectNumberPattern(entries: ParsedCslEntry[]): string | undefined {
  for (const e of entries) {
    if (e.numberPrefix) return e.numberPrefix;
  }
  return undefined;
}

function applyNumberPrefix(runs: TextRun[], number: number, pattern: string | undefined, explicit?: string): TextRun[] {
  if (explicit && explicit !== 'auto') {
    return withNumberPrefix(runs, number, explicit);
  }
  if (pattern) {
    const prefix = replaceNumberInPrefix(pattern, number);
    return [{ text: prefix }, ...runs];
  }
  return withNumberPrefix(runs, number, 'dot');
}

function freeEntryRuns(source: Source): TextRun[] {
  const text = source.free?.text || source.originalText || '';
  return text ? [{ text }] : [];
}

/**
 * Форматирует список литературы в порядке OrderedLibrary.
 * В строгом режиме структурированные записи форматируются исходным CSL;
 * свободные записи выводятся как есть. В расширенном режиме применяются
 * шаблоны/дополнения (DOI, EDN, специальные российские шаблоны).
 */
export function renderBibliography(order: OrderedLibrary, profile: Profile): TextRun[][] {
  const sourcesById = order.sourcesById || {};
  const ids = order.order;
  if (!ids.length) return [];
  const mode = profile.mode || 'strict';
  const overrides = profile.overrides || {};
  const structuredIds = ids.filter((id) => sourcesById[id] && sourcesById[id].mode !== 'free');

  // Отрендерить все структурированные записи процессором CSL (даже если часть заменится шаблонами —
  // это также даёт шаблон нумерации для свободных записей).
  const cslParsed = new Map<string, ParsedCslEntry>();
  if (structuredIds.length > 0) {
    try {
      const items = new Map<string, Record<string, unknown>>();
      for (const id of structuredIds) items.set(id, sourceToCslItem(sourcesById[id], profile));
      const engine = createEngine(profile, items, structuredIds);
      const bib = engine.makeBibliography();
      const rawIds: unknown[] = bib?.[0]?.entry_ids || [];
      const htmlEntries: string[] = bib?.[1] || [];
      rawIds.forEach((entryId: unknown, i: number) => {
        const id = Array.isArray(entryId) ? String(entryId[0]) : String(entryId);
        if (htmlEntries[i] !== undefined) cslParsed.set(id, parseCslHtml(htmlEntries[i], { stripNumber: true }));
      });
    } catch {
      // при ошибке процессора используем резервное простое представление ниже
    }
  }
  const numberPattern = detectNumberPattern(Array.from(cslParsed.values()));
  const explicitNumbering = profile.paragraph.numbering === 'auto' ? undefined : profile.paragraph.numbering;
  const templateNumbering = profile.paragraph.numbering === 'auto' ? 'dot' : profile.paragraph.numbering || 'dot';

  const result: TextRun[][] = [];
  ids.forEach((id, i) => {
    const source = sourcesById[id];
    const index = i + 1;
    if (!source) {
      result.push([]);
      return;
    }
    const logicalNumber = order.numbers[id] ?? index;
    if (source.mode === 'free') {
      const runs = applyNumberPrefix(freeEntryRuns(source), logicalNumber, numberPattern, explicitNumbering);
      result.push(runs);
      return;
    }

    const customTemplate = typeTemplateFor(profile, source.type);
    if (mode === 'extended' && customTemplate) {
      let runs = renderTemplateRuns(source, customTemplate, profile, logicalNumber);
      const sup: string[] = [];
      if (overrides.includeDoi && source.fields.doi) sup.push(`DOI: ${normalizeDoi(source.fields.doi) || source.fields.doi}`);
      if (overrides.includeEdn && source.fields.edn) sup.push(`EDN: ${source.fields.edn}`);
      runs = appendSupplements(runs, sup);
      result.push(runs);
      return;
    }

    const specialEnabled = mode === 'extended' && Boolean(overrides.specialTemplates?.[source.type]);
    const specialBuilder = SPECIAL_BUILDERS[source.type];
    if (specialEnabled && specialBuilder) {
      let runs = specialBuilder(source, profile, logicalNumber);
      const sup: string[] = [];
      if (overrides.includeDoi && source.fields.doi && !runs.map((r) => r.text).join('').includes(String(source.fields.doi))) {
        sup.push(`DOI: ${normalizeDoi(source.fields.doi) || source.fields.doi}`);
      }
      if (overrides.includeEdn && source.fields.edn && !runs.map((r) => r.text).join('').includes(String(source.fields.edn))) {
        sup.push(`EDN: ${source.fields.edn}`);
      }
      runs = appendSupplements(runs, sup);
      result.push(runs);
      return;
    }

    const parsed = cslParsed.get(id);
    if (parsed) {
      let bodyRuns = parsed.runs.map((r) => ({ ...r }));
      if (mode === 'extended') {
        const sup: string[] = [];
        if (overrides.includeDoi && source.fields.doi) sup.push(`DOI: ${normalizeDoi(source.fields.doi) || source.fields.doi}`);
        if (overrides.includeEdn && source.fields.edn) sup.push(`EDN: ${source.fields.edn}`);
        bodyRuns = appendSupplements(bodyRuns, sup);
      }
      const runs = applyNumberPrefix(bodyRuns, logicalNumber, numberPattern, explicitNumbering);
      result.push(runs);
      return;
    }

    // Резервное представление, если CSL не вернул запись.
    const fallback = defaultTemplateForType(source.type, profile);
    let runs = renderTemplateRuns(source, fallback, profile, logicalNumber);
    if (mode === 'extended') {
      const sup: string[] = [];
      if (overrides.includeDoi && source.fields.doi) sup.push(`DOI: ${normalizeDoi(source.fields.doi) || source.fields.doi}`);
      if (overrides.includeEdn && source.fields.edn) sup.push(`EDN: ${source.fields.edn}`);
      runs = appendSupplements(runs, sup);
    }
    result.push(runs);
  });
  return result;
}

/** Формирует одну числовую ссылку по правилам citation-layout исходного CSL (строгий режим CSL). */
export function renderCslCitationGroup(
  items: CitationItem[],
  order: OrderedLibrary,
  profile: Profile,
): TextRun[] {
  const sourcesById = order.sourcesById || {};
  const itemsMap = new Map<string, Record<string, unknown>>();
  const ids: string[] = [];
  for (const id of order.order) {
    const src = sourcesById[id];
    if (!src) continue;
    if (src.mode === 'free') continue;
    itemsMap.set(id, sourceToCslItem(src, profile));
    ids.push(id);
  }
  if (!ids.length) return [];
  try {
    const engine = createEngine(profile, itemsMap, ids);
    const citItems = items
      .filter((it) => itemsMap.has(it.sourceId) || sourcesById[it.sourceId])
      .map((it) => {
        const raw: Record<string, unknown> = { id: it.sourceId };
        if (it.locator) {
          raw.locator = it.locator;
          raw.label = it.locatorType && it.locatorType !== 'none' ? it.locatorType : 'page';
        }
        if (it.prefix) raw.prefix = it.prefix;
        if (it.suffix) raw.suffix = it.suffix;
        return raw;
      });
    if (!citItems.length) return [];
    const html = engine.makeCitationCluster(citItems);
    const parsed = parseCslHtml(html);
    return parsed.runs;
  } catch {
    return [];
  }
}

export function runsToText(runs: TextRun[]): string {
  return runs.map((r) => r.text).join('');
}

export { DEFAULT_CITATION_FORMAT, ensureList };
