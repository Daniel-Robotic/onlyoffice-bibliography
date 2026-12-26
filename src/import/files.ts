import { generateId } from '../document/defaults';
import type {
  Author,
  Source,
  SourceFields,
  SourceType,
} from '../document/model';
import {
  FIELD_DEFS,
  TYPE_BY_ID,
  cloneSource,
  extractDoi,
  getTypeDef,
  makeFreeSource,
  normalizeArxivId,
  normalizeDoi,
  parseAuthorsInput,
  fieldHasValue,
  sourceAuthors,
  sourceTitle,
  sourceYear,
  validateSource,
} from '../library/types';

export type ExchangeFormat = 'bibtex' | 'ris' | 'csl-json';

export interface LossReport {
  format: ExchangeFormat;
  records: number;
  /** Уникальные имена полей, которые не удалось перенести в формат. */
  lostFields: string[];
  notes: string[];
}

export interface ExportResult {
  format: ExchangeFormat;
  filename: string;
  mime: string;
  content: string;
  report: LossReport;
}

export interface ImportResult {
  format: ExchangeFormat;
  sources: Source[];
  warnings: string[];
  report: LossReport;
}

const META_KEYS = ['originalText', 'originalNumber', 'provenance', 'extensions', 'marked'];

function presentKeys(source: Source): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(source.fields || {})) {
    if (fieldHasValue(v as never)) keys.push(k);
  }
  if (source.mode === 'free') keys.push('free');
  for (const meta of META_KEYS) {
    const val = (source as unknown as Record<string, unknown>)[meta];
    if (val !== undefined && val !== null && val !== '' && !(Array.isArray(val) && val.length === 0)) {
      keys.push(meta);
    }
  }
  return keys;
}

function calcLostFields(sources: Source[], preserved: Set<string>[]): string[] {
  const lost = new Set<string>();
  sources.forEach((src, i) => {
    const used = preserved[i] || new Set<string>();
    for (const key of presentKeys(src)) {
      if (!used.has(key)) lost.add(key);
    }
  });
  return Array.from(lost).sort();
}

function authorToBib(a: Author): string {
  if (a.literal && a.literal.trim()) return `{${a.literal.trim()}}`;
  const family = a.family || '';
  const given = a.given || '';
  if (family && given) return `${family}, ${given}`;
  return family || given;
}

function authorsToBib(list: Author[] | undefined): string {
  if (!list || !list.length) return '';
  return list.map(authorToBib).join(' and ');
}

function parseBibAuthors(value: string): Author[] {
  if (!value.trim()) return [];
  return value
    .split(/\s+and\s+/i)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      let p = part;
      let literal = false;
      if (/^\{.*\}$/.test(p)) {
        p = p.slice(1, -1).trim();
        literal = true;
      }
      if (literal || !p.includes(',')) {
        if (literal) return { literal: p };
        const words = p.split(/\s+/);
        if (words.length >= 2) {
          return { family: words[words.length - 1], given: words.slice(0, -1).join(' ') };
        }
        return { literal: p };
      }
      const idx = p.indexOf(',');
      const family = p.slice(0, idx).trim();
      const given = p.slice(idx + 1).trim();
      return { family, given };
    });
}

function bibEscape(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/([{}])/g, '\\$1').trim();
}

function risLine(tag: string, value: string): string {
  return `${tag}  - ${String(value).replace(/\r?\n/g, ' ').trim()}`;
}

function datePartsFromYear(year?: string, date?: string): string | undefined {
  if (date && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(date)) return date;
  if (year && /^\d{4}$/.test(year)) return year;
  if (year) {
    const m = /(\d{4})/.exec(year);
    if (m) return m[1];
  }
  return undefined;
}

function sourceTypeToBibType(type: SourceType): string {
  switch (type) {
    case 'journalArticle':
      return 'article';
    case 'conferencePaper':
    case 'conferenceAbstract':
      return 'inproceedings';
    case 'bookChapter':
      return 'incollection';
    case 'book':
    case 'monograph':
    case 'textbook':
    case 'studyGuide':
    case 'reference':
    case 'encyclopedia':
    case 'multivolume':
      return 'book';
    case 'dissertation':
    case 'dissertationAbstract':
      return 'phdthesis';
    case 'researchReport':
      return 'techreport';
    default:
      return 'misc';
  }
}

function bibTypeToSourceType(entryType: string, rec: Record<string, string>, explicit?: string): SourceType {
  if (explicit && TYPE_BY_ID[explicit as SourceType]) return explicit as SourceType;
  const ep = rec.eprint || rec.arxiv;
  if (ep && /arxiv/i.test(rec.archiveprefix || '') && !entryType.includes('article')) return 'preprint';
  switch (entryType.toLowerCase()) {
    case 'article':
      return 'journalArticle';
    case 'inproceedings':
    case 'conference':
      return 'conferencePaper';
    case 'incollection':
    case 'inbook':
      return 'bookChapter';
    case 'book':
      return 'book';
    case 'phdthesis':
    case 'mastersthesis':
      return 'dissertation';
    case 'techreport':
      return 'researchReport';
    case 'unpublished':
    case 'misc':
      return rec.eprint ? 'preprint' : rec.url ? 'webpage' : 'electronicDocument';
    default:
      return rec.journal ? 'journalArticle' : 'webpage';
  }
}

function mapSourceToBib(source: Source, index: number): { entry: string; used: Set<string> } {
  const used = new Set<string>();
  const fields: Record<string, string> = {};
  const f = source.fields || {};
  const put = (bibKey: string, value: string | undefined, sourceKey?: string) => {
    if (value && value.trim()) {
      fields[bibKey] = value.trim();
      if (sourceKey) used.add(sourceKey);
    }
  };
  const type = source.type;
  const entryType = sourceTypeToBibType(type);
  const key = /^[A-Za-z0-9_:.-]+$/.test(source.id) ? source.id : `ref${index + 1}`;
  if (source.mode === 'free') {
    used.add('free');
    put('title', source.free?.text || source.originalText || '');
    fields['onlyoffice-type'] = 'free';
    const entry = formatBibEntry(entryType, key, fields);
    return { entry, used };
  }
  put('title', f.title, 'title');
  put('subtitle', f.subtitle, 'subtitle');
  put('author', authorsToBib(f.authors), 'authors');
  put('editor', authorsToBib(f.editors), 'editors');
  put('translator', authorsToBib(f.translators), 'translators');
  const year = sourceYear(source);
  put('year', year, f.year ? 'year' : undefined);
  if (f.date) put('date', f.date, 'date');
  put('language', f.language, 'language');
  put('doi', normalizeDoi(f.doi || '') || f.doi, 'doi');
  put('url', f.url, 'url');
  put('urldate', f.accessed, 'accessed');
  put('isbn', f.isbn, 'isbn');
  put('issn', f.issn, 'issn');
  put('edition', f.edition, 'edition');
  put('series', f.series, 'series');
  put('note', f.note, 'note');
  put('abstract', typeof f.abstract === 'string' ? f.abstract : undefined, 'abstract');
  put('publisher', f.publisher, 'publisher');
  put('address', f.publisherPlace, 'publisherPlace');
  put('pages', f.pages, 'pages');
  if (type === 'journalArticle') {
    put('journal', f.containerTitle, 'containerTitle');
    put('volume', f.volume, 'volume');
    put('number', f.issue, 'issue');
  } else if (type === 'bookChapter') {
    put('booktitle', f.bookTitle || f.containerTitle, f.bookTitle ? 'bookTitle' : f.containerTitle ? 'containerTitle' : undefined);
    put('pages', f.pages, 'pages');
  } else if (type === 'conferencePaper' || type === 'conferenceAbstract') {
    put('booktitle', f.containerTitle || f.conferenceName, f.containerTitle ? 'containerTitle' : f.conferenceName ? 'conferenceName' : undefined);
    put('address', f.conferencePlace || f.publisherPlace, f.conferencePlace ? 'conferencePlace' : f.publisherPlace ? 'publisherPlace' : undefined);
  } else if (type === 'book' || type === 'monograph' || type === 'textbook' || type === 'studyGuide' || type === 'reference' || type === 'encyclopedia' || type === 'multivolume') {
    put('volume', f.volumeNumber, 'volumeNumber');
  }
  if (type === 'dissertation' || type === 'dissertationAbstract') {
    put('school', f.organization, 'organization');
    put('address', f.city || f.publisherPlace, f.city ? 'city' : f.publisherPlace ? 'publisherPlace' : undefined);
    put('type', f.degree, 'degree');
    put('number', f.specialty, 'specialty');
  } else if (type === 'researchReport') {
    put('institution', f.organization, 'organization');
    put('number', f.regNumber, 'regNumber');
    put('type', f.stage, 'stage');
    put('titleaddon', f.designation, 'designation');
    put('howpublished', authorsToBib(f.supervisor), 'supervisor');
  } else if (type === 'patent' || type === 'utilityModel' || type === 'industrialDesign') {
    put('number', f.patentNumber, 'patentNumber');
    put('type', f.patentKind, 'patentKind');
    put('location', f.country, 'country');
    put('howpublished', authorsToBib(f.applicant), 'applicant');
    put('note', [f.note, f.patentee ? `Патентообладатель: ${authorsToBib(f.patentee)}` : '', f.publicationDate ? `опубл. ${f.publicationDate}` : ''].filter(Boolean).join('; ') || f.note, 'note');
  } else if (type === 'softwareCertificate' || type === 'databaseCertificate') {
    put('number', f.certificateNumber, 'certificateNumber');
    put('type', f.objectKind, 'objectKind');
    put('location', f.country, 'country');
    put('year', year, f.year ? 'year' : undefined);
    put('howpublished', authorsToBib(f.applicant), 'applicant');
    put('note', [f.note, f.edn ? `EDN ${f.edn}` : '', f.filingDate ? `заявл. ${f.filingDate}` : '', f.publicationDate ? `опубл. ${f.publicationDate}` : ''].filter(Boolean).join('; ') || undefined, 'note');
  } else if (type === 'software' || type === 'repository' || type === 'dataset') {
    put('version', f.version, 'version');
    put('organization', f.organization || f.platform || f.repository, f.organization ? 'organization' : f.platform ? 'platform' : f.repository ? 'repository' : undefined);
    put('howpublished', authorsToBib(f.developer), 'developer');
    put('year', year, f.year ? 'year' : undefined);
  } else if (type === 'preprint') {
    put('archiveprefix', f.archive || 'arXiv', 'archive');
    put('eprint', f.archiveId || f.arxiv || normalizeArxivId(f.url || '') || undefined, f.archiveId ? 'archiveId' : f.arxiv ? 'arxiv' : undefined);
    put('urldate', f.accessed, 'accessed');
  } else if (type === 'webpage' || type === 'electronicDocument') {
    put('howpublished', f.siteTitle, 'siteTitle');
    put('organization', f.organization, 'organization');
    put('year', year, f.year ? 'year' : undefined);
  } else if (
    type === 'gostStandard' ||
    type === 'isoStandard' ||
    type === 'otherStandard' ||
    type === 'law' ||
    type === 'decree' ||
    type === 'order' ||
    type === 'technicalDocumentation'
  ) {
    put('number', f.designation || f.documentNumber, f.designation ? 'designation' : f.documentNumber ? 'documentNumber' : undefined);
    put('type', f.documentKind, 'documentKind');
    put('institution', f.authority, 'authority');
    put('pubstate', f.revision, 'revision');
  }
  put('onlyoffice-type', type);
  const entry = formatBibEntry(entryType, key, fields);
  return { entry, used };
}

function formatBibEntry(entryType: string, key: string, fields: Record<string, string>): string {
  const lines = Object.entries(fields)
    .filter(([, v]) => v !== undefined && String(v).trim() !== '')
    .map(([k, v]) => `  ${k} = {${bibEscape(v)}}`);
  return `@${entryType}{${key},\n${lines.join(',\n')}\n}`;
}

export function exportBibTeX(sources: Source[]): ExportResult {
  const entries: string[] = [];
  const preserved: Set<string>[] = [];
  sources.forEach((src, i) => {
    const { entry, used } = mapSourceToBib(src, i);
    entries.push(entry);
    preserved.push(used);
  });
  const lostFields = calcLostFields(sources, preserved);
  return {
    format: 'bibtex',
    filename: 'bibliography.bib',
    mime: 'text/plain;charset=utf-8',
    content: entries.join('\n\n') + (entries.length ? '\n' : ''),
    report: {
      format: 'bibtex',
      records: sources.length,
      lostFields,
      notes: [
        'BibTeX не хранит служебные поля плагина и часть российских реквизитов; перечисленные поля не переносятся.',
      ],
    },
  };
}

interface BibEntry {
  type: string;
  key: string;
  fields: Record<string, string>;
}

function splitBibEntries(text: string): BibEntry[] {
  const entries: BibEntry[] = [];
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf('@', i);
    if (at < 0) break;
    let p = at + 1;
    while (p < text.length && /[A-Za-z]/.test(text[p])) p++;
    const type = text.slice(at + 1, p).toLowerCase();
    while (p < text.length && /\s/.test(text[p])) p++;
    if (p >= text.length || (text[p] !== '{' && text[p] !== '(')) {
      i = p;
      continue;
    }
    const open = text[p];
    const close = open === '{' ? '}' : ')';
    let depth = 1;
    let inQuote = false;
    let q = p + 1;
    const startBody = q;
    while (q < text.length && depth > 0) {
      const ch = text[q];
      if (ch === '\\') {
        q += 2;
        continue;
      }
      if (ch === '"' && depth === 1) inQuote = !inQuote;
      if (!inQuote) {
        if (ch === open) depth++;
        else if (ch === close) depth--;
      }
      if (depth === 0) break;
      q++;
    }
    const body = text.slice(startBody, q);
    i = q + 1;
    if (type === 'comment' || type === 'preamble' || type === 'string') continue;
    // key до первой запятой верхнего уровня
    let comma = -1;
    let d = 0;
    for (let k = 0; k < body.length; k++) {
      const ch = body[k];
      if (ch === '{') d++;
      else if (ch === '}') d--;
      else if (ch === ',' && d === 0) {
        comma = k;
        break;
      }
    }
    if (comma < 0) continue;
    const key = body.slice(0, comma).trim();
    const rest = body.slice(comma + 1);
    const fields: Record<string, string> = {};
    let j = 0;
    while (j < rest.length) {
      while (j < rest.length && /[\s,]/.test(rest[j])) j++;
      if (j >= rest.length) break;
      const nameStart = j;
      while (j < rest.length && /[A-Za-z0-9_:-]/.test(rest[j])) j++;
      const name = rest.slice(nameStart, j).toLowerCase();
      while (j < rest.length && /\s/.test(rest[j])) j++;
      if (rest[j] !== '=') {
        while (j < rest.length && rest[j] !== ',') j++;
        j++;
        continue;
      }
      j++;
      while (j < rest.length && /\s/.test(rest[j])) j++;
      let value = '';
      if (rest[j] === '{') {
        let bd = 1;
        let k = j + 1;
        while (k < rest.length && bd > 0) {
          if (rest[k] === '\\') {
            value += rest.slice(k, k + 2);
            k += 2;
            continue;
          }
          if (rest[k] === '{') bd++;
          else if (rest[k] === '}') bd--;
          if (bd > 0) value += rest[k];
          k++;
        }
        j = k;
      } else if (rest[j] === '"') {
        let k = j + 1;
        while (k < rest.length && rest[k] !== '"') {
          if (rest[k] === '\\') {
            value += rest.slice(k, k + 2);
            k += 2;
            continue;
          }
          value += rest[k];
          k++;
        }
        j = k + 1;
      } else {
        let k = j;
        while (k < rest.length && rest[k] !== ',' && !/\s/.test(rest[k])) k++;
        value = rest.slice(j, k);
        j = k;
      }
      if (name) fields[name] = unescapeBibValue(value);
    }
    entries.push({ type, key, fields });
  }
  return entries;
}

function unescapeBibValue(v: string): string {
  return v
    .replace(/\\([{}&%_$#])/g, '$1')
    .replace(/\\textendash\b/g, '–')
    .replace(/\\textemdash\b/g, '—')
    .replace(/\s+/g, ' ')
    .trim();
}

function numberFromField(fields: Record<string, string>): string | undefined {
  if (fields.year) return fields.year;
  if (fields.publicationdate) return fields.publicationdate;
  if (fields.filingdate) return fields.filingdate;
  return undefined;
}

export function parseBibTeX(text: string): { sources: Source[]; warnings: string[] } {
  const warnings: string[] = [];
  const entries = splitBibEntries(text);
  const sources: Source[] = [];
  for (const entry of entries) {
    const rec = entry.fields;
    const explicit = rec['onlyoffice-type'];
    if (explicit === 'free') {
      const freeText = (rec.title || rec.note || '').trim();
      if (freeText) {
        const src = makeFreeSource({
          text: freeText,
          id: /^[A-Za-z0-9_:.-]+$/.test(entry.key) ? entry.key : undefined,
        });
        sources.push(src);
      } else warnings.push(`Пропущена пустая запись BibTeX ${entry.key}.`);
      continue;
    }
    const type = bibTypeToSourceType(entry.type, rec, explicit);
    const fields: SourceFields = {};
    const set = (k: keyof SourceFields, v: string | undefined) => {
      if (v !== undefined && v !== null && String(v).trim() !== '') fields[k] = String(v).trim();
    };
    set('title', rec.title);
    set('subtitle', rec.subtitle);
    if (rec.author) fields.authors = parseBibAuthors(rec.author);
    if (rec.editor) fields.editors = parseBibAuthors(rec.editor);
    if (rec.translator) fields.translators = parseBibAuthors(rec.translator);
    if (rec.year) set('year', /(\d{4})/.exec(rec.year)?.[1] || rec.year);
    if (rec.date) {
      set('date', rec.date);
      if (!fields.year) {
        const y = /(\d{4})/.exec(rec.date);
        if (y) fields.year = y[1];
      }
    }
    set('containerTitle', rec.journal);
    if (type === 'bookChapter') set('bookTitle', rec.booktitle || rec.journal);
    else if (type === 'conferencePaper' || type === 'conferenceAbstract') set('conferenceName', rec.booktitle || rec.journal);
    else if (rec.booktitle) set('containerTitle', rec.booktitle);
    if (type === 'book' || type === 'monograph' || type === 'textbook' || type === 'studyGuide' || type === 'reference' || type === 'encyclopedia' || type === 'multivolume') {
      set('volumeNumber', rec.volume);
    } else set('volume', rec.volume);
    if (type === 'journalArticle' || type === 'conferencePaper' || type === 'conferenceAbstract') {
      set('issue', rec.number);
    } else if (type === 'softwareCertificate' || type === 'databaseCertificate') {
      set('certificateNumber', rec.number);
    } else if (type === 'patent' || type === 'utilityModel' || type === 'industrialDesign') {
      set('patentNumber', rec.number);
    } else if (type === 'researchReport') {
      set('regNumber', rec.number);
    } else if (type === 'dissertation' || type === 'dissertationAbstract') {
      set('specialty', rec.number);
    } else if (rec.number) set('issue', rec.number);
    set('pages', rec.pages?.replace(/\s*--\s*/g, '-').replace(/\s*[–—]\s*/g, '-'));
    set('publisher', rec.publisher);
    set('publisherPlace', rec.address);
    set('edition', rec.edition);
    set('series', rec.series);
    set('isbn', rec.isbn);
    set('issn', rec.issn);
    const doi = normalizeDoi(rec.doi || '') || extractDoi(rec.doi || '');
    if (doi) fields.doi = doi;
    set('url', rec.url);
    set('accessed', rec.urldate);
    set('note', rec.note);
    set('language', rec.language);
    if (type === 'dissertation' || type === 'dissertationAbstract') {
      set('organization', rec.school);
      set('city', rec.address);
      set('degree', rec.type);
    } else if (type === 'researchReport') {
      set('organization', rec.institution);
      set('stage', rec.type);
      set('designation', rec.titleaddon);
      if (rec.howpublished) fields.supervisor = parseBibAuthors(rec.howpublished);
    } else if (type === 'patent' || type === 'utilityModel' || type === 'industrialDesign') {
      set('patentKind', rec.type);
      set('country', rec.location);
      if (rec.howpublished) fields.applicant = parseBibAuthors(rec.howpublished);
    } else if (type === 'softwareCertificate' || type === 'databaseCertificate') {
      set('objectKind', rec.type);
      set('country', rec.location);
      if (rec.howpublished) fields.applicant = parseBibAuthors(rec.howpublished);
    } else if (type === 'software' || type === 'repository' || type === 'dataset') {
      set('version', rec.version);
      set('organization', rec.organization);
      if (rec.howpublished) fields.developer = parseBibAuthors(rec.howpublished);
    } else if (type === 'preprint') {
      const id = normalizeArxivId(rec.eprint || '') || rec.eprint;
      if (id) {
        if (rec.eprint && /arxiv/i.test(rec.archiveprefix || '')) fields.arxiv = id;
        else fields.archiveId = id;
      }
      set('archive', rec.archiveprefix);
    } else if (type === 'webpage' || type === 'electronicDocument') {
      set('siteTitle', rec.howpublished);
      set('organization', rec.organization);
    } else if (
      type === 'gostStandard' ||
      type === 'isoStandard' ||
      type === 'otherStandard' ||
      type === 'law' ||
      type === 'decree' ||
      type === 'order' ||
      type === 'technicalDocumentation'
    ) {
      if (rec.number) {
        if (type === 'gostStandard' || type === 'isoStandard' || type === 'otherStandard') fields.designation = rec.number;
        else fields.documentNumber = rec.number;
      }
      set('documentKind', rec.type);
      set('authority', rec.institution);
      set('revision', rec.pubstate);
      if (!fields.title && fields.designation) fields.title = undefined;
    }
    if (!fields.language) fields.language = /[А-Яа-яЁё]/.test(rec.title || '') ? 'ru' : 'en';
    const id = /^[A-Za-z0-9_:.-]+$/.test(entry.key) && !sources.some((s) => s.id === entry.key) ? entry.key : generateId('s');
    const source: Source = {
      id,
      type,
      mode: 'structured',
      fields,
      provenance: { origin: 'import', provider: 'bibtex' },
    };
    // Если обязательные поля не заполнены — сохраняем как свободную запись.
    if (!validateSource(source).some((i) => i.severity === 'error')) {
      sources.push(source);
    } else {
      const freeText = [rec.title, rec.note, sourceTitle(source)].filter(Boolean).join('. ').trim() || entry.key;
      sources.push(makeFreeSource({ text: freeText, id }));
      warnings.push(`Запись BibTeX ${entry.key} не содержит обязательных полей и сохранена как свободная.`);
    }
  }
  return { sources, warnings };
}

function sourceTypeToRis(type: SourceType): string {
  switch (type) {
    case 'journalArticle':
      return 'JOUR';
    case 'conferencePaper':
    case 'conferenceAbstract':
      return 'CPAPER';
    case 'bookChapter':
      return 'CHAP';
    case 'book':
    case 'monograph':
    case 'textbook':
    case 'studyGuide':
    case 'reference':
    case 'encyclopedia':
    case 'multivolume':
      return 'BOOK';
    case 'dissertation':
    case 'dissertationAbstract':
      return 'THES';
    case 'researchReport':
      return 'RPRT';
    case 'patent':
    case 'utilityModel':
    case 'industrialDesign':
      return 'PAT';
    case 'softwareCertificate':
    case 'databaseCertificate':
      return 'GEN';
    case 'software':
    case 'repository':
    case 'dataset':
      return 'COMP';
    case 'webpage':
    case 'electronicDocument':
      return 'ELEC';
    case 'gostStandard':
    case 'isoStandard':
    case 'otherStandard':
      return 'STAND';
    case 'law':
    case 'decree':
    case 'order':
      return 'STAT';
    default:
      return 'GEN';
  }
}

function risTypeToSourceType(ty: string, explicit?: string): SourceType {
  if (explicit && TYPE_BY_ID[explicit as SourceType]) return explicit as SourceType;
  switch (ty.toUpperCase()) {
    case 'JOUR':
    case 'JFULL':
      return 'journalArticle';
    case 'CONF':
    case 'CPAPER':
      return 'conferencePaper';
    case 'CHAP':
    case 'BOOKSEC':
      return 'bookChapter';
    case 'BOOK':
    case 'EBOOK':
      return 'book';
    case 'THES':
      return 'dissertation';
    case 'RPRT':
      return 'researchReport';
    case 'PAT':
      return 'patent';
    case 'COMP':
      return 'software';
    case 'DATA':
      return 'dataset';
    case 'ELEC':
      return 'electronicDocument';
    case 'STAND':
      return 'gostStandard';
    case 'STAT':
      return 'law';
    default:
      return 'webpage';
  }
}

function mapSourceToRis(source: Source, index: number): { lines: string[]; used: Set<string> } {
  const used = new Set<string>();
  const lines: string[] = [];
  const f = source.fields || {};
  const add = (tag: string, value: string | undefined, sourceKey?: string) => {
    if (value !== undefined && String(value).trim() !== '') {
      lines.push(risLine(tag, String(value)));
      if (sourceKey) used.add(sourceKey);
    }
  };
  if (source.mode === 'free') {
    used.add('free');
    lines.push(risLine('TY', 'GEN'));
    add('TI', source.free?.text || source.originalText || '', undefined);
    lines.push(risLine('OO', 'free'));
    if (/^[A-Za-z0-9_:.-]+$/.test(source.id)) add('ID', source.id);
    lines.push('ER  - ');
    return { lines, used };
  }
  lines.push(risLine('TY', sourceTypeToRis(source.type)));
  lines.push(risLine('OO', source.type));
  if (/^[A-Za-z0-9_:.-]+$/.test(source.id)) add('ID', source.id);
  add('TI', f.title, 'title');
  add('ST', f.subtitle, 'subtitle');
  for (const a of f.authors || []) add('AU', authorToRis(a), 'authors');
  for (const a of f.editors || []) add('A2', authorToRis(a), 'editors');
  for (const a of f.translators || []) add('A4', authorToRis(a), 'translators');
  const year = sourceYear(source);
  add('PY', year, f.year ? 'year' : undefined);
  if (f.date) add('DA', f.date, 'date');
  add('LA', f.language, 'language');
  add('DO', normalizeDoi(f.doi || '') || f.doi, 'doi');
  add('UR', f.url, 'url');
  add('Y2', f.accessed, 'accessed');
  add('PB', f.publisher, 'publisher');
  add('CY', f.publisherPlace, 'publisherPlace');
  add('ET', f.edition, 'edition');
  add('T3', f.series, 'series');
  add('SN', f.isbn, 'isbn');
  add('SN', f.issn, 'issn');
  add('N1', f.note, 'note');
  add('VL', f.volume, 'volume');
  add('IS', f.issue, 'issue');
  if (f.pages) {
    const [sp, ep] = f.pages.split(/\s*[-–—]\s*/);
    add('SP', sp, 'pages');
    if (ep) lines.push(risLine('EP', ep));
  }
  if (source.type === 'journalArticle' || source.type === 'conferencePaper' || source.type === 'conferenceAbstract') {
    add('JO', f.containerTitle, 'containerTitle');
    if (source.type === 'conferencePaper' || source.type === 'conferenceAbstract') add('T2', f.conferenceName, 'conferenceName');
    add('C1', f.conferencePlace, 'conferencePlace');
  } else if (source.type === 'bookChapter') {
    add('T2', f.bookTitle || f.containerTitle, f.bookTitle ? 'bookTitle' : f.containerTitle ? 'containerTitle' : undefined);
  } else if (source.type === 'book' || source.type === 'monograph' || source.type === 'textbook' || source.type === 'studyGuide' || source.type === 'reference' || source.type === 'encyclopedia' || source.type === 'multivolume') {
    add('VL', f.volumeNumber, 'volumeNumber');
  } else if (source.type === 'dissertation' || source.type === 'dissertationAbstract') {
    add('PB', f.organization, 'organization');
    add('CY', f.city, 'city');
    add('M1', f.degree, 'degree');
    add('M2', f.specialty, 'specialty');
  } else if (source.type === 'researchReport') {
    add('PB', f.organization, 'organization');
    add('M1', f.regNumber, 'regNumber');
    add('M2', f.stage, 'stage');
    add('T1', f.designation, 'designation');
    add('A5', authorsToRisList(f.supervisor), 'supervisor');
  } else if (source.type === 'patent' || source.type === 'utilityModel' || source.type === 'industrialDesign') {
    add('M1', f.patentNumber, 'patentNumber');
    add('M2', f.patentKind, 'patentKind');
    add('CY', f.country, 'country');
    add('A5', authorsToRisList(f.applicant), 'applicant');
  } else if (source.type === 'softwareCertificate' || source.type === 'databaseCertificate') {
    add('M1', f.certificateNumber, 'certificateNumber');
    add('M2', f.objectKind, 'objectKind');
    add('CY', f.country, 'country');
    add('A5', authorsToRisList(f.applicant), 'applicant');
    add('Y1', f.filingDate, 'filingDate');
    add('Y3', f.publicationDate, 'publicationDate');
  } else if (source.type === 'software' || source.type === 'repository' || source.type === 'dataset') {
    add('ET', f.version, 'version');
    add('PB', f.organization || f.platform, f.organization ? 'organization' : f.platform ? 'platform' : undefined);
    add('A5', authorsToRisList(f.developer), 'developer');
  } else if (source.type === 'preprint') {
    add('PB', f.archive, 'archive');
    add('M1', f.archiveId || f.arxiv, f.archiveId ? 'archiveId' : f.arxiv ? 'arxiv' : undefined);
  } else if (source.type === 'webpage' || source.type === 'electronicDocument') {
    add('T2', f.siteTitle, 'siteTitle');
    add('A5', f.organization, 'organization');
  } else if (
    source.type === 'gostStandard' ||
    source.type === 'isoStandard' ||
    source.type === 'otherStandard' ||
    source.type === 'law' ||
    source.type === 'decree' ||
    source.type === 'order' ||
    source.type === 'technicalDocumentation'
  ) {
    add('M1', f.designation || f.documentNumber, f.designation ? 'designation' : f.documentNumber ? 'documentNumber' : undefined);
    add('M2', f.documentKind, 'documentKind');
    add('PB', f.authority, 'authority');
    add('ET', f.revision, 'revision');
  }
  lines.push('ER  - ');
  return { lines, used };
}

function authorToRis(a: Author): string {
  if (a.literal) return a.literal;
  if (a.family && a.given) return `${a.family}, ${a.given}`;
  return a.family || a.given || '';
}

function authorsToRisList(list: Author[] | undefined): string | undefined {
  if (!list || !list.length) return undefined;
  return list.map(authorToRis).join('; ');
}

export function exportRis(sources: Source[]): ExportResult {
  const out: string[] = [];
  const preserved: Set<string>[] = [];
  sources.forEach((s, i) => {
    const { lines, used } = mapSourceToRis(s, i);
    out.push(lines.join('\n'));
    preserved.push(used);
  });
  const lostFields = calcLostFields(sources, preserved);
  return {
    format: 'ris',
    filename: 'bibliography.ris',
    mime: 'application/x-research-info-systems;charset=utf-8',
    content: out.join('\n\n') + (out.length ? '\n' : ''),
    report: {
      format: 'ris',
      records: sources.length,
      lostFields,
      notes: ['RIS не хранит служебные поля плагина и часть российских реквизитов; перечисленные поля не переносятся.'],
    },
  };
}

export function parseRis(text: string): { sources: Source[]; warnings: string[] } {
  const warnings: string[] = [];
  const sources: Source[] = [];
  const records: { tag: string; value: string }[][] = [];
  let cur: { tag: string; value: string }[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\uFEFF/g, '');
    if (!line.trim()) continue;
    const m = /^([A-Z0-9]{2})\s{1,2}-\s?(.*)$/.exec(line);
    if (!m) {
      if (cur.length) cur[cur.length - 1].value += ` ${line.trim()}`;
      continue;
    }
    const tag = m[1];
    const value = m[2].trim();
    if (tag === 'ER') {
      if (cur.length) records.push(cur);
      cur = [];
      continue;
    }
    cur.push({ tag, value });
  }
  if (cur.length) records.push(cur);

  for (const rec of records) {
    const vals: Record<string, string[]> = {};
    for (const { tag, value } of rec) {
      if (!vals[tag]) vals[tag] = [];
      if (!vals[tag].includes(value)) vals[tag].push(value);
    }
    const first = (tag: string): string | undefined => vals[tag]?.[0];
    const all = (tag: string): string[] => vals[tag] || [];
    const type = risTypeToSourceType(first('TY') || 'GEN', first('OO'));
    const id = first('ID') || first('ID');
    const fields: SourceFields = {};
    const set = (k: keyof SourceFields, v: string | undefined) => {
      if (v !== undefined && v.trim() !== '') fields[k] = v.trim();
    };
    if (first('OO') === 'free') {
      const text = first('TI') || first('T1') || first('N1') || '';
      if (text) {
        sources.push(makeFreeSource({ text, id: id && /^[A-Za-z0-9_:.-]+$/.test(id) ? id : undefined }));
      } else warnings.push('Пропущена пустая запись RIS.');
      continue;
    }
    set('title', first('TI') || first('T1'));
    set('subtitle', first('ST'));
    const authors = all('AU');
    if (authors.length) fields.authors = authors.map(parseRisAuthor);
    const editors = all('A2');
    if (editors.length) fields.editors = editors.map(parseRisAuthor);
    const translators = all('A4');
    if (translators.length) fields.translators = translators.map(parseRisAuthor);
    if (first('PY')) fields.year = /(\d{4})/.exec(first('PY')!)![1];
    if (first('DA')) {
      const raw = first('DA')!;
      const ym = /(\d{4})(?:\/(\d{2})(?:\/(\d{2}))?)?/.exec(raw);
      if (ym) {
        fields.date = ym[3] ? `${ym[1]}-${ym[2]}-${ym[3]}` : ym[2] ? `${ym[1]}-${ym[2]}` : ym[1];
        if (!fields.year) fields.year = ym[1];
      }
    }
    set('language', first('LA'));
    const doi = normalizeDoi(first('DO') || '') || extractDoi(first('DO') || '');
    if (doi) fields.doi = doi;
    set('url', first('UR'));
    set('accessed', first('Y2'));
    set('publisher', first('PB'));
    set('publisherPlace', first('CY'));
    set('edition', first('ET'));
    set('series', first('T3'));
    const sn = all('SN');
    for (const s of sn) {
      const clean = s.replace(/[-\s]/g, '');
      if (/^97[89]\d{10}$/.test(clean) || /^\d{13}$/.test(clean)) set('isbn', s);
      else if (/^\d{4}-?\d{3}[\dXx]$/.test(s)) set('issn', s);
    }
    set('note', first('N1'));
    if (type === 'book' || type === 'monograph' || type === 'textbook' || type === 'studyGuide' || type === 'reference' || type === 'encyclopedia' || type === 'multivolume') {
      if (first('VL')) {
        fields.volumeNumber = first('VL');
      }
    } else {
      set('volume', first('VL'));
    }
    set('issue', first('IS'));
    const sp = first('SP');
    const ep = first('EP');
    if (sp) fields.pages = ep ? `${sp}-${ep}` : sp;
    set('containerTitle', first('JO') || first('JF'));
    if (type === 'bookChapter') {
      set('bookTitle', first('T2'));
    } else if (type === 'conferencePaper' || type === 'conferenceAbstract') {
      set('conferenceName', first('T2'));
      set('conferencePlace', first('C1'));
    } else if (type === 'webpage' || type === 'electronicDocument') {
      set('siteTitle', first('T2'));
      set('organization', first('A5') || first('T2'));
    } else if (type === 'dissertation' || type === 'dissertationAbstract') {
      set('organization', first('PB'));
      set('city', first('CY'));
      set('degree', first('M1'));
      set('specialty', first('M2'));
    } else if (type === 'researchReport') {
      set('organization', first('PB'));
      set('regNumber', first('M1'));
      set('stage', first('M2'));
      set('designation', first('T1'));
      if (first('A5')) fields.supervisor = parseRisAuthors(first('A5')!);
    } else if (type === 'patent' || type === 'utilityModel' || type === 'industrialDesign') {
      set('patentNumber', first('M1'));
      set('patentKind', first('M2'));
      set('country', first('CY'));
      if (first('A5')) fields.applicant = parseRisAuthors(first('A5')!);
    } else if (type === 'softwareCertificate' || type === 'databaseCertificate') {
      set('certificateNumber', first('M1'));
      set('objectKind', first('M2'));
      set('country', first('CY'));
      if (first('A5')) fields.applicant = parseRisAuthors(first('A5')!);
      set('filingDate', first('Y1'));
      set('publicationDate', first('Y3'));
    } else if (type === 'software' || type === 'repository' || type === 'dataset') {
      set('version', first('ET'));
      set('organization', first('PB'));
      if (first('A5')) fields.developer = parseRisAuthors(first('A5')!);
    } else if (type === 'preprint') {
      set('archive', first('PB'));
      set('archiveId', first('M1'));
    } else if (
      type === 'gostStandard' ||
      type === 'isoStandard' ||
      type === 'otherStandard' ||
      type === 'law' ||
      type === 'decree' ||
      type === 'order' ||
      type === 'technicalDocumentation'
    ) {
      if (type === 'gostStandard' || type === 'isoStandard' || type === 'otherStandard') set('designation', first('M1'));
      else set('documentNumber', first('M1'));
      set('documentKind', first('M2'));
      set('authority', first('PB'));
      set('revision', first('ET'));
    }
    if (!fields.language) fields.language = /[А-Яа-яЁё]/.test(first('TI') || '') ? 'ru' : 'en';
    const key = id && /^[A-Za-z0-9_:.-]+$/.test(id) && !sources.some((s) => s.id === id) ? id : generateId('s');
    const source: Source = {
      id: key,
      type,
      mode: 'structured',
      fields,
      provenance: { origin: 'import', provider: 'ris' },
    };
    if (!validateSource(source).some((i) => i.severity === 'error')) {
      sources.push(source);
    } else {
      const freeText = [first('TI'), first('N1')].filter(Boolean).join('. ').trim() || key;
      sources.push(makeFreeSource({ text: freeText, id: key }));
      warnings.push(`Запись RIS ${key} сохранена как свободная.`);
    }
  }
  return { sources, warnings };
}

function parseRisAuthor(raw: string): Author {
  const s = raw.trim();
  if (s.includes(',')) {
    const idx = s.indexOf(',');
    const family = s.slice(0, idx).trim();
    const given = s.slice(idx + 1).trim();
    if (!family && given) return { literal: given };
    return { ...(family ? { family } : {}), ...(given ? { given } : {}) };
  }
  const initialsFirst = /^(?:[A-ZА-ЯЁ]\.\s*)+(.*)$/.exec(s);
  if (initialsFirst && initialsFirst[1]) {
    return { family: initialsFirst[1].trim(), given: (s.slice(0, s.length - initialsFirst[1].length)).trim() };
  }
  const familyFirst = /^([A-Za-zА-Яа-яЁё'’\-]+)\s+((?:[A-ZА-ЯЁ]\.\s*){1,3})$/.exec(s);
  if (familyFirst) return { family: familyFirst[1], given: familyFirst[2].trim() };
  // Организация или неразобранное имя без запятой сохраняются целиком.
  return { literal: s };
}

function parseRisAuthors(raw: string): Author[] {
  return raw
    .split(/\s*;\s*/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map(parseRisAuthor);
}

// ---------- CSL-JSON ----------

function sourceToCsl(source: Source): Record<string, unknown> {
  if (source.mode === 'free') {
    return {
      id: source.id,
      type: 'document',
      title: source.free?.text || source.originalText || '',
      note: source.free?.text || '',
      onlyoffice_bibliography: { schemaVersion: 1, source: cloneSource(source) },
    };
  }
  const f = source.fields || {};
  const def = getTypeDef(source.type);
  const entry: Record<string, unknown> = {
    id: source.id,
    type: def.cslType,
  };
  if (f.title) entry.title = f.title;
  if (f.subtitle) entry['title-short'] = f.subtitle;
  if (f.language) entry.language = f.language;
  const authors = (f.authors || []).map(authorToCsl);
  if (authors.length) entry.author = authors;
  const editors = (f.editors || []).map(authorToCsl);
  if (editors.length) entry.editor = editors;
  const translators = (f.translators || []).map(authorToCsl);
  if (translators.length) entry.translator = translators;
  if (f.containerTitle) entry['container-title'] = f.containerTitle;
  if (f.bookTitle) entry['container-title'] = f.bookTitle;
  if (f.conferenceName) entry['event-title'] = f.conferenceName;
  if (f.conferencePlace) entry['event-place'] = f.conferencePlace;
  if (f.conferenceDate) {
    const parts = dateToParts(f.conferenceDate);
    if (parts) entry['event-date'] = { 'date-parts': [parts] };
  }
  if (f.publisher) entry.publisher = f.publisher;
  if (f.publisherPlace) entry['publisher-place'] = f.publisherPlace;
  if (f.volume) entry.volume = f.volume;
  if (f.issue) entry.issue = f.issue;
  if (f.pages) entry.page = f.pages.replace(/\s*[-–—]\s*/g, '-');
  if (f.articleNumber) entry['article-number'] = f.articleNumber;
  if (f.numberOfVolumes) entry['number-of-volumes'] = f.numberOfVolumes;
  if (f.volumeNumber) entry['volume-title'] = f.volumeNumber;
  if (f.extent) entry['number-of-pages'] = f.extent;
  if (f.edition) entry.edition = f.edition;
  if (f.series) entry['collection-title'] = f.series;
  if (f.doi) entry.DOI = normalizeDoi(f.doi) || f.doi;
  if (f.isbn) entry.ISBN = f.isbn;
  if (f.issn) entry.ISSN = f.issn;
  if (f.url) entry.URL = f.url;
  if (f.note) entry.note = f.note;
  if (f.archive) entry.archive = f.archive;
  if (f.archiveId || f.arxiv) entry['archive_location'] = f.arxiv || f.archiveId;
  if (f.version) entry.version = f.version;
  if (f.patentNumber) entry.number = f.patentNumber;
  if (f.certificateNumber) entry.number = f.certificateNumber;
  if (f.designation) entry.number = f.designation;
  if (f.documentNumber) entry.number = f.documentNumber;
  if (f.regNumber) entry.number = f.regNumber;
  if (f.objectKind) entry.genre = f.objectKind;
  if (f.degree) entry.genre = f.degree;
  if (f.documentKind) entry.genre = f.documentKind;
  if (f.patentKind) entry.genre = f.patentKind;
  if (f.organization) entry.publisher = entry.publisher || f.organization;
  const issued = datePartsFromYear(f.year, f.date);
  if (issued) entry.issued = { 'date-parts': [issued.split('-').map((x) => Number(x))] };
  if (f.accessed) {
    const parts = dateToParts(f.accessed);
    if (parts) entry.accessed = { 'date-parts': [parts] };
  }
  entry.onlyoffice_bibliography = { schemaVersion: 1, source: cloneSource(source) };
  return entry;
}

function dateToParts(date: string): number[] | null {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/.exec(date.trim());
  if (!m) return null;
  const parts = [Number(m[1])];
  if (m[2]) parts.push(Number(m[2]));
  if (m[3]) parts.push(Number(m[3]));
  return parts;
}

function authorToCsl(a: Author): Record<string, unknown> {
  if (a.literal) return { literal: a.literal };
  const o: Record<string, unknown> = {};
  if (a.family) o.family = a.family;
  if (a.given) o.given = a.given;
  if (a.affiliation) o.affiliation = [{ name: a.affiliation }];
  return o;
}

function cslAuthorToAuthor(raw: unknown): Author | null {
  if (typeof raw === 'string') return parseAuthorsInput(raw)[0] || null;
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.literal === 'string') return { literal: o.literal };
  const family = typeof o.family === 'string' ? o.family : '';
  const given = typeof o.given === 'string' ? o.given : '';
  if (family || given) return { ...(family ? { family } : {}), ...(given ? { given } : {}) };
  if (typeof o.name === 'string') return { literal: o.name };
  return null;
}

function cslDateToString(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const dp = o['date-parts'];
  if (Array.isArray(dp) && Array.isArray(dp[0])) {
    const p = dp[0] as number[];
    if (!p.length) return undefined;
    const y = String(p[0]).padStart(4, '0');
    if (p.length >= 3) return `${y}-${String(p[1]).padStart(2, '0')}-${String(p[2]).padStart(2, '0')}`;
    if (p.length === 2) return `${y}-${String(p[1]).padStart(2, '0')}`;
    return y;
  }
  if (typeof o.raw === 'string') {
    const y = /(\d{4})/.exec(o.raw);
    if (y) return y[1];
  }
  return undefined;
}

function cslTypeToSourceType(type: string, entry: Record<string, unknown>): SourceType {
  switch ((type || '').toLowerCase()) {
    case 'article-journal':
    case 'article-magazine':
    case 'article-newspaper':
    case 'article':
      return 'journalArticle';
    case 'paper-conference':
    case 'speech':
      return 'conferencePaper';
    case 'chapter':
      return 'bookChapter';
    case 'book':
      return 'book';
    case 'monograph':
      return 'monograph';
    case 'thesis':
      return 'dissertation';
    case 'report':
      return 'researchReport';
    case 'patent':
      return 'patent';
    case 'software':
      return 'software';
    case 'dataset':
      return 'dataset';
    case 'standard':
      return 'otherStandard';
    case 'legislation':
    case 'regulation':
      return 'law';
    case 'webpage':
    case 'post-weblog':
      return 'webpage';
    case 'document':
      return typeof entry.note === 'string' && !entry.title ? 'electronicDocument' : 'electronicDocument';
    default:
      return 'electronicDocument';
  }
}

export function parseCslJson(text: string): { sources: Source[]; warnings: string[] } {
  const warnings: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Повреждённый JSON CSL-JSON.');
  }
  let items: unknown[];
  if (Array.isArray(parsed)) items = parsed;
  else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.items)) items = obj.items;
    else items = [parsed];
  } else throw new Error('CSL-JSON должен быть массивом или объектом.');
  const sources: Source[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') {
      warnings.push('Пропущена некорректная запись CSL-JSON.');
      continue;
    }
    const entry = raw as Record<string, unknown>;
    const ext = entry.onlyoffice_bibliography as Record<string, unknown> | undefined;
    if (ext && ext.schemaVersion === 1 && ext.source && typeof ext.source === 'object') {
      const s = ext.source as Source;
      if (s.id && s.type && s.mode && s.fields) {
        const restored = cloneSource(s);
        // Внешний id записи CSL-JSON имеет приоритет, если расширение устарело.
        if (typeof entry.id === 'string' && entry.id && entry.id !== restored.id) {
          restored.id = entry.id;
        }
        sources.push(restored);
        continue;
      }
    }
    const typeStr = typeof entry.type === 'string' ? entry.type : 'document';
    const title = typeof entry.title === 'string' ? entry.title : '';
    const note = typeof entry.note === 'string' ? entry.note : '';
    if ((typeStr === 'document' || typeStr === 'pamphlet') && !title && note) {
      const src = makeFreeSource({
        text: note,
        id: typeof entry.id === 'string' && /^[A-Za-z0-9_:.-]+$/.test(entry.id) ? entry.id : undefined,
      });
      sources.push(src);
      continue;
    }
    const type = cslTypeToSourceType(typeStr, entry);
    const fields: SourceFields = {};
    const set = (k: keyof SourceFields, v: unknown) => {
      if (v === undefined || v === null) return;
      if (typeof v === 'string' && v.trim()) fields[k] = v.trim();
    };
    set('title', entry.title);
    set('subtitle', entry['title-short']);
    set('language', entry.language);
    const authors = (Array.isArray(entry.author) ? entry.author : []).map(cslAuthorToAuthor).filter(Boolean) as Author[];
    if (authors.length) fields.authors = authors;
    const editors = (Array.isArray(entry.editor) ? entry.editor : []).map(cslAuthorToAuthor).filter(Boolean) as Author[];
    if (editors.length) fields.editors = editors;
    const translators = (Array.isArray(entry.translator) ? entry.translator : []).map(cslAuthorToAuthor).filter(Boolean) as Author[];
    if (translators.length) fields.translators = translators;
    set('containerTitle', entry['container-title']);
    if (type === 'bookChapter') set('bookTitle', entry['container-title']);
    set('conferenceName', entry['event-title']);
    set('conferencePlace', entry['event-place']);
    const eventDate = cslDateToString(entry['event-date']);
    if (eventDate) fields.conferenceDate = eventDate;
    set('publisher', entry.publisher);
    set('publisherPlace', entry['publisher-place']);
    set('volume', entry.volume);
    set('issue', entry.issue);
    if (typeof entry.page === 'string') fields.pages = entry.page.replace(/\s*[–—]\s*/g, '-');
    set('articleNumber', entry['article-number']);
    set('numberOfVolumes', entry['number-of-volumes']);
    set('volumeNumber', entry['volume-title']);
    set('extent', entry['number-of-pages']);
    set('edition', entry.edition);
    set('series', entry['collection-title']);
    const doi = normalizeDoi(typeof entry.DOI === 'string' ? entry.DOI : '');
    if (doi) fields.doi = doi;
    set('isbn', entry.ISBN);
    set('issn', entry.ISSN);
    set('url', entry.URL);
    set('note', entry.note);
    set('archive', entry.archive);
    set('archiveId', entry['archive_location']);
    set('arxiv', normalizeArxivId(typeof entry['archive_location'] === 'string' ? entry['archive_location'] : '') || undefined);
    set('version', entry.version);
    const num = typeof entry.number === 'string' ? entry.number : '';
    if (num) {
      if (type === 'patent') fields.patentNumber = num;
      else if (type === 'softwareCertificate' || type === 'databaseCertificate') fields.certificateNumber = num;
      else if (type === 'gostStandard' || type === 'isoStandard' || type === 'otherStandard') fields.designation = num;
      else if (type === 'law' || type === 'decree' || type === 'order' || type === 'technicalDocumentation') fields.documentNumber = num;
      else if (type === 'researchReport') fields.regNumber = num;
      else fields.issue = num;
    }
    const genre = typeof entry.genre === 'string' ? entry.genre : '';
    if (genre) {
      if (type === 'softwareCertificate' || type === 'databaseCertificate') fields.objectKind = genre;
      else if (type === 'dissertation' || type === 'dissertationAbstract') fields.degree = genre;
      else if (type === 'patent' || type === 'utilityModel' || type === 'industrialDesign') fields.patentKind = genre;
      else if (type === 'gostStandard' || type === 'isoStandard' || type === 'otherStandard' || type === 'law') fields.documentKind = genre;
    }
    const issued = cslDateToString(entry.issued);
    if (issued) {
      fields.date = issued;
      const y = /(\d{4})/.exec(issued);
      if (y) fields.year = y[1];
    }
    const accessed = cslDateToString(entry.accessed);
    if (accessed) fields.accessed = accessed;
    if (!fields.language) fields.language = /[А-Яа-яЁё]/.test(title) ? 'ru' : 'en';
    const id = typeof entry.id === 'string' && /^[A-Za-z0-9_:.-]+$/.test(entry.id) && !sources.some((s) => s.id === entry.id) ? entry.id : generateId('s');
    const source: Source = {
      id,
      type,
      mode: 'structured',
      fields,
      provenance: { origin: 'import', provider: 'csl-json' },
    };
    if (!validateSource(source).some((i) => i.severity === 'error')) {
      sources.push(source);
    } else {
      sources.push(makeFreeSource({ text: [title, note].filter(Boolean).join('. ') || id, id }));
      warnings.push(`Запись CSL-JSON ${id} сохранена как свободная.`);
    }
  }
  return { sources, warnings };
}

export function exportCslJson(sources: Source[]): ExportResult {
  const entries = sources.map(sourceToCsl);
  return {
    format: 'csl-json',
    filename: 'bibliography.csl.json',
    mime: 'application/json;charset=utf-8',
    content: JSON.stringify(entries, null, 2),
    report: {
      format: 'csl-json',
      records: sources.length,
      lostFields: [],
      notes: [
        'CSL-JSON сохраняет стандартные поля CSL; полная карточка плагина (включая свободные записи и реквизиты) сохраняется в расширении onlyoffice_bibliography.',
      ],
    },
  };
}

export function exportSources(format: ExchangeFormat, sources: Source[]): ExportResult {
  switch (format) {
    case 'bibtex':
      return exportBibTeX(sources);
    case 'ris':
      return exportRis(sources);
    case 'csl-json':
      return exportCslJson(sources);
  }
}

export function importSources(format: ExchangeFormat, text: string): ImportResult {
  let parsed: { sources: Source[]; warnings: string[] };
  try {
    if (format === 'bibtex') parsed = parseBibTeX(text);
    else if (format === 'ris') parsed = parseRis(text);
    else parsed = parseCslJson(text);
  } catch (e) {
    return {
      format,
      sources: [],
      warnings: [e instanceof Error ? e.message : String(e)],
      report: { format, records: 0, lostFields: [], notes: [] },
    };
  }
  return {
    format,
    sources: parsed.sources,
    warnings: parsed.warnings,
    report: {
      format,
      records: parsed.sources.length,
      lostFields: [],
      notes: ['При импорте поля, отсутствующие в формате, не восстанавливаются; отчёт о потерях формируется при экспорте.'],
    },
  };
}

export function detectFormatFromFilename(filename: string): ExchangeFormat | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.bib') || lower.endsWith('.bibtex')) return 'bibtex';
  if (lower.endsWith('.ris')) return 'ris';
  if (lower.endsWith('.json')) return 'csl-json';
  return null;
}

export function formatLabelRu(format: ExchangeFormat): string {
  switch (format) {
    case 'bibtex':
      return 'BibTeX';
    case 'ris':
      return 'RIS';
    case 'csl-json':
      return 'CSL-JSON';
  }
}

export { FIELD_DEFS };
