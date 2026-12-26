import { generateId } from '../document/defaults';
import type {
  Author,
  FreeRecord,
  Source,
  SourceFields,
  SourceType,
} from '../document/model';
import {
  extractDoi,
  makeFreeSource,
  normalizeArxivId,
  normalizeDoi,
  parseAuthorsInput,
  sourceTitle,
  validateSource,
} from '../library/types';

export interface TextBoundaries {
  start: number;
  end: number;
}

export interface ProviderEnrichment {
  provider: string;
  status:
    | 'ok'
    | 'not_found'
    | 'timeout'
    | 'forbidden'
    | 'network'
    | 'blocked'
    | 'http_error'
    | 'too_large'
    | 'invalid';
  message?: string;
  fields?: SourceFields;
  filled?: string[];
  conflicts?: { field: string; current: unknown; proposed: unknown }[];
  notes?: string[];
  proposedType?: SourceType;
}

export interface Candidate {
  id: string;
  raw: string;
  originalText: string;
  boundaries: TextBoundaries;
  oldNumber?: number;
  type: SourceType;
  mode: 'structured' | 'free';
  fields: SourceFields;
  free?: FreeRecord;
  uncertainFields: string[];
  warnings: string[];
  identifiers: {
    doi?: string;
    arxiv?: string;
    url?: string;
    isbn?: string;
    issn?: string;
    edn?: string;
  };
  sourceKindGuess?: 'gost' | 'apa' | 'ieee' | 'certificate' | 'patent' | 'standard' | 'web' | 'identifier' | 'free' | 'mixed';
  confidence: 'high' | 'medium' | 'low';
  duplicateOf?: string;
  deferred?: boolean;
  enrichment?: ProviderEnrichment;
}

const CYRILLIC_RE = /[А-Яа-яЁё]/g;
const LATIN_RE = /[A-Za-z]/g;

export function stripOldNumber(raw: string): { oldNumber?: number; body: string } {
  const m = /^\s*(?:\[(\d{1,4})\]|(\d{1,4})[.)])\s+/.exec(raw);
  if (!m) return { body: raw.trim() };
  const num = Number(m[1] || m[2]);
  if (num >= 1900 && num <= 2099) return { body: raw.trim() };
  return { oldNumber: num, body: raw.slice(m[0].length).trim() };
}

function detectLanguage(text: string): string {
  const cyr = (text.match(CYRILLIC_RE) || []).length;
  const lat = (text.match(LATIN_RE) || []).length;
  if (cyr > 4 && cyr >= lat * 0.4) return 'ru';
  if (lat > 4) return 'en';
  return '';
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function stripTrailingPunct(s: string, extra = ''): string {
  return s
    .trim()
    .replace(new RegExp(`[\\s.,;:!?${extra.replace(/[\]\\^-]/g, '\\$&')}]+$`), '')
    .trim();
}

function cleanPlaceholder(value: string | undefined): { value?: string; placeholder: boolean } {
  if (value === undefined) return { placeholder: false };
  const t = value.trim().replace(/^[«"„“]+|[»"”]+$/g, '').trim();
  if (!t || /^(?:…+|\.{3,}|-+|—+)$/.test(t)) return { placeholder: true };
  return { value: t, placeholder: false };
}

export function parseDateToIso(input: string): string | undefined {
  if (!input) return undefined;
  const t = input.trim();
  let m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(t);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) return t;
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(t);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return undefined;
}

function normalizeDoiList(text: string): string[] {
  const out: string[] = [];
  const re = /(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)?(10\.\d{4,9}\/[^\s"'<>]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const doi = normalizeDoi(m[1].replace(/[.,;)\]]+$/g, ''));
    if (doi && !out.includes(doi)) out.push(doi);
  }
  return out;
}

function extractUrlsClean(text: string): string[] {
  const out: string[] = [];
  const re = /https?:\/\/[^\s<>"'«»]+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const url = m[0].replace(/[.,;)\]]+$/g, '');
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

function extractEdn(text: string): string | undefined {
  const m = /(?:[–—-]\s*)?EDN\s*[:№]?\s*([A-Z0-9]{3,})/i.exec(text);
  return m ? m[1].toUpperCase() : undefined;
}

function normalizeIsbn(raw: string): string | undefined {
  const m = /ISBN\s*[:—-]?\s*([\dXx\-–]{10,20})/i.exec(raw);
  if (!m) return undefined;
  const v = m[1].replace(/[–—]/g, '-').replace(/\s+/g, '').replace(/-+/g, '-');
  return v.length >= 10 ? v : undefined;
}

function normalizeIssn(raw: string): string | undefined {
  const m = /ISSN\s*[:—-]?\s*(\d{4}-?\d{3}[\dXx])/i.exec(raw);
  return m ? m[1].replace(/^(\d{4})(\d{3}[\dXx])$/, '$1-$2') : undefined;
}

function makeCandidateBase(raw: string, start: number, end: number): Candidate {
  return {
    id: generateId('cand-'),
    raw,
    originalText: raw,
    boundaries: { start, end },
    type: 'electronicDocument',
    mode: 'structured',
    fields: {},
    uncertainFields: [],
    warnings: [],
    identifiers: {},
    confidence: 'medium',
  };
}

function assignIdentifiers(candidate: Candidate, text: string): void {
  const dois = normalizeDoiList(text);
  if (dois.length) {
    candidate.fields.doi = dois[0];
    candidate.identifiers.doi = dois[0];
  }
  const edn = extractEdn(text);
  if (edn) {
    candidate.fields.edn = edn;
    candidate.identifiers.edn = edn;
  }
  const isbn = normalizeIsbn(text);
  if (isbn) {
    candidate.fields.isbn = isbn;
    candidate.identifiers.isbn = isbn;
  }
  const issn = normalizeIssn(text);
  if (issn) {
    candidate.fields.issn = issn;
    candidate.identifiers.issn = issn;
  }
  const urls = extractUrlsClean(text);
  if (urls.length) {
    candidate.identifiers.url = urls[0];
    // URL вставляем в поле, если это не ссылка DOI/arXiv (их храним в doi/arxiv).
    if (
      !/doi\.org\//i.test(urls[0]) &&
      !/arxiv\.org\/(?:abs|pdf)\//i.test(urls[0])
    ) {
      candidate.fields.url = urls[0];
    }
  }
  const arxivMatch = /arXiv\s*:\s*([\w./-]+)|arxiv\.org\/(?:abs|pdf)\/([\w./-]+)/i.exec(text);
  if (arxivMatch) {
    const id = normalizeArxivId(arxivMatch[1] || arxivMatch[2]);
    if (id) {
      candidate.fields.arxiv = id;
      candidate.identifiers.arxiv = id;
    }
  }
}

/** Извлекает авторов из начала ГОСТ-описания: «Иванов И.И., Петров П.П. Название…». */
export function consumeGostAuthors(text: string): { authors: Author[]; rest: string } {
  const authors: Author[] = [];
  let pos = 0;
  const re = /^([А-ЯЁA-Z][A-Za-zА-Яа-яЁё'’\-]+)\s+((?:[А-ЯЁA-Z]\.\s*){1,2})(?=\s|,|$)/;
  for (let guard = 0; guard < 20; guard++) {
    const chunk = text.slice(pos);
    const m = re.exec(chunk);
    if (!m) break;
    authors.push({ family: m[1], given: m[2].replace(/\s+/g, ' ').trim() });
    pos += m[0].length;
    const sep = /^\s*(?:,\s*|\s+(?:и|and)\s+)/.exec(text.slice(pos));
    if (!sep) break;
    const next = text.slice(pos + sep[0].length);
    if (!re.test(next)) break;
    pos += sep[0].length;
  }
  if (authors.length === 0) return { authors: [], rest: text };
  let rest = text.slice(pos).trim();
  rest = rest.replace(/^[.,]\s*/, '');
  rest = rest.replace(/^(?:и\s+др\.?|et\s+al\.?)[\s,.:;]+/i, '');
  return { authors, rest };
}

const AUTHOR_WORD = "[A-ZА-ЯЁ][A-Za-zА-Яа-яЁё'’\\-]+";
const AUTHOR_INITIALS_RE = "(?:[A-ZА-ЯЁ]\\.\\s*){1,3}";

/**
 * Нормализует строку авторов из ГОСТ/eLibrary:
 * - «Иванов И.И., Петров П.П.»,
 * - «Иванов, И.И., Петров, П.П.» (фамилия, инициалы),
 * - «И.И. Иванов, П.П. Петров» (инициалы, фамилия),
 * - «и др.» / «et al.» в конце,
 * - перечисления через «и»/«and».
 */
function normalizeAuthorString(raw: string): string {
  let s = raw.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^[\s/;,:–—-]+/, '').replace(/[\s;,:–—-]+$/g, '').trim();
  s = s.replace(/\[(?:и\s+др\.?|et\s+al\.?)\]/gi, ' ');
  s = s.replace(/(?:^|\s)(?:и\s+др\.?|et\s+al\.?)\s*$/i, ' ');
  s = s.replace(/\s+(?:и|and)\s+/gi, ', ');
  // «Фамилия, И. О.» -> «Фамилия И. О.» (только когда после инициалов конец,
  // запятая или точка с запятой, то есть это не перечисление авторов).
  const commaName = new RegExp(
    `(${AUTHOR_WORD}(?:\\s+${AUTHOR_WORD})?)\\s*,\\s*(${AUTHOR_INITIALS_RE})(?=\\s*(?:,|;|$))`,
    'gu',
  );
  s = s.replace(commaName, '$1 $2');
  return s.replace(/\s+/g, ' ').trim();
}

function parseAuthorToken(token: string): Author | null {
  const t = token.trim().replace(/^[,;:–—\-\s]+/, '').replace(/[,;:–—\-\s]+$/, '').trim();
  if (!t) return null;
  const surnameFirst = new RegExp(`^(${AUTHOR_WORD}(?:\\s+${AUTHOR_WORD})?)\\s+(${AUTHOR_INITIALS_RE})$`, 'u').exec(t);
  if (surnameFirst) {
    return { family: surnameFirst[1].trim(), given: surnameFirst[2].replace(/\s+/g, ' ').trim() };
  }
  const initialsFirst = new RegExp(`^(${AUTHOR_INITIALS_RE})(${AUTHOR_WORD}(?:\\s+${AUTHOR_WORD})?)$`, 'u').exec(t);
  if (initialsFirst) {
    return { family: initialsFirst[2].trim(), given: initialsFirst[1].replace(/\s+/g, ' ').trim() };
  }
  return null;
}

function parseAuthorsLoose(raw: string): Author[] {
  const s = normalizeAuthorString(raw);
  if (!s) return [];
  const tokens = s.split(/\s*[;,]\s*/).map((x) => x.trim()).filter((x) => x && !/^(?:и|and)$/i.test(x));
  if (!tokens.length) return [];
  const authors: Author[] = [];
  const unmatched: string[] = [];
  for (const token of tokens) {
    const parsed = parseAuthorToken(token);
    if (parsed) authors.push(parsed);
    else unmatched.push(token);
  }
  if (!authors.length) {
    // Организация, коллективный автор или неразобранное имя целиком — не дробим по запятым.
    return [{ literal: s }];
  }
  for (const u of unmatched) {
    const literal = u.trim();
    if (literal) authors.push({ literal });
  }
  return authors;
}

function parseOrganizationLoose(raw: string): Author[] {
  const t = raw.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim().replace(/[\s.;,]+$/g, '').trim();
  if (!t || /^(?:…+|\.{3,}|-+)$/.test(t)) return [];
  return [{ literal: t }];
}

/**
 * Выделяет блок авторов в начале описания в форме eLibrary/ГОСТ:
 * «Грабаров, Д. М. Название…» или «Грабаров, Д. М., Иванов, Ю. С. Название…».
 * Возвращает остаток (заглавие и далее), не трогая обычные заглавия.
 */
export function consumeHeadingAuthors(text: string): { authors: Author[]; rest: string } {
  const input = text.trim();
  if (!input) return { authors: [], rest: text };
  const headingRe = new RegExp(`^(${AUTHOR_WORD}(?:\\s+${AUTHOR_WORD})?)\\s*,\\s*(${AUTHOR_INITIALS_RE})`, 'u');
  let pos = 0;
  let matchedAny = false;
  for (let guard = 0; guard < 30; guard++) {
    const m = headingRe.exec(input.slice(pos));
    if (!m) break;
    const consumed = m[0];
    // Нужен непустой остаток после блока авторов (заглавие), иначе это не заголовок описания.
    const after = input.slice(pos + consumed.length);
    if (!after.trim()) break;
    matchedAny = true;
    pos += consumed.length;
    // Следующий автор в той же форме отделён запятой.
    const sep = /^\s*,\s*/.exec(after);
    if (sep) {
      const next = after.slice(sep[0].length);
      if (headingRe.test(next)) {
        pos += sep[0].length;
        continue;
      }
    }
    break;
  }
  if (!matchedAny) return { authors: [], rest: text };
  const prefix = input.slice(0, pos).replace(/[\s,]+$/, '').trim();
  let rest = input.slice(pos).trim();
  rest = rest.replace(/^[.,;:\-–—]+\s*/, '').trim();
  rest = rest.replace(/^(?:и\s+др\.?|et\s+al\.?)[\s,.:;]+/i, '').trim();
  if (!rest) return { authors: [], rest: text };
  return { authors: parseAuthorsLoose(prefix), rest };
}

/** Убирает из заглавия хвосты «. — 2026. — EDN …», «: монография» и т. п. */
function cleanTitleTail(title: string): string {
  return title
    .replace(/\s*[.,]?\s*[–—-]\s*(?:19|20)\d{2}(?:\s*[.]?\s*[–—-]\s*EDN\b[\s\S]*)?\s*$/i, '')
    .replace(/\s*[–—-]\s*EDN\b[\s\S]*$/i, '')
    .replace(
      /\s*:\s*(?:монография|учебник|учебное\s+пособие|справочник|энциклопедия|сборник\s+научных\s+трудов|материалы\s+конференции)\s*$/i,
      '',
    )
    .replace(/\s*[.:;,\-–—]+\s*$/, '')
    .trim();
}

function populateCertificate(
  single: string,
  candidate: Candidate,
  kind: 'программа для ЭВМ' | 'база данных',
  numberRaw: string | undefined,
  countryRaw: string | undefined,
  titleRaw: string | undefined,
  tailRaw: string,
): boolean {
  candidate.sourceKindGuess = 'certificate';
  const isDb = /базы\s+данных|база\s+данных/i.test(kind);
  candidate.type = isDb ? 'databaseCertificate' : 'softwareCertificate';
  candidate.fields.objectKind = isDb ? 'База данных' : 'Программа для ЭВМ';
  candidate.fields.language = 'ru';
  if (numberRaw) candidate.fields.certificateNumber = numberRaw.trim();
  else candidate.uncertainFields.push('certificateNumber');
  const country = cleanPlaceholder(countryRaw);
  if (country.value) candidate.fields.country = country.value;
  const title = cleanPlaceholder(titleRaw);
  if (title.value) candidate.fields.title = stripTrailingPunct(title.value);
  else candidate.uncertainFields.push('title');

  let tail = tailRaw || '';
  // Отсекаем EDN и всё после него, чтобы организации не захватывали идентификатор.
  const ednAt = tail.search(/\s*[–—-]\s*EDN\b/i);
  if (ednAt >= 0) tail = tail.slice(0, ednAt);
  tail = tail.replace(/^[\s:;.–—-]+/, '').trim();

  const filing = /заявл\.?\s*(\d{2}\.\d{2}\.\d{4})/i.exec(tail);
  if (filing) candidate.fields.filingDate = parseDateToIso(filing[1]);
  else candidate.uncertainFields.push('filingDate');
  const pub = /опубл\.?\s*(\d{2}\.\d{2}\.\d{4})/i.exec(tail);
  if (pub) candidate.fields.publicationDate = parseDateToIso(pub[1]);
  else candidate.uncertainFields.push('publicationDate');
  const reg = /(?:зарегистр|регистрац)[^.:]*[.:]?\s*(\d{2}\.\d{2}\.\d{4})/i.exec(tail);
  if (reg) candidate.fields.registrationDate = parseDateToIso(reg[1]);
  const app = /заявк[аи]?\s*№\s*([\w/-]+)/i.exec(tail);
  if (app) candidate.fields.applicationNumber = app[1];

  // Авторы идут после «/» до «;» (заявитель/правообладатель) или конца.
  const slash = /\/([\s\S]*?)(?=;\s*(?:заявител|правообладател)|$)/i.exec(tail);
  if (slash) {
    const rawAuthors = slash[1].trim();
    if (rawAuthors && !/^(?:…+|\.{3,}|-+)$/.test(rawAuthors)) {
      const parsed = parseAuthorsLoose(rawAuthors);
      if (parsed.length) candidate.fields.authors = parsed;
      else candidate.uncertainFields.push('authors');
    } else {
      candidate.uncertainFields.push('authors');
    }
  } else {
    candidate.uncertainFields.push('authors');
  }

  const applicant = /заявител[ья]?\s*:?\s*([\s\S]*?)(?=;\s*(?:правообладател|заявител)|$)/i.exec(tail);
  if (applicant) {
    const a = applicant[1].trim();
    if (a && !/^(?:…+|\.{3,}|-+)$/.test(a)) candidate.fields.applicant = parseOrganizationLoose(a);
    else candidate.uncertainFields.push('applicant');
  } else {
    candidate.uncertainFields.push('applicant');
  }
  const rightsholder = /правообладател[ья]?\s*:?\s*([\s\S]*?)(?=;\s*(?:заявител|правообладател)|$)/i.exec(tail);
  if (rightsholder && rightsholder[1].trim() && !/^(?:…+|\.{3,}|-+)$/.test(rightsholder[1].trim())) {
    candidate.fields.rightsholder = parseOrganizationLoose(rightsholder[1]);
  }
  if (candidate.fields.applicant?.length && candidate.fields.rightsholder?.length) {
    // оба поля сохранены раздельно
  } else if (!candidate.fields.applicant && candidate.fields.rightsholder) {
    candidate.warnings.push('Заявитель не указан; правообладатель сохранён отдельно.');
  }
  const edn = extractEdn(single);
  if (edn) {
    candidate.fields.edn = edn;
    candidate.identifiers.edn = edn;
  }
  candidate.confidence =
    candidate.fields.certificateNumber && candidate.fields.filingDate && candidate.fields.publicationDate
      ? 'high'
      : 'medium';
  if (candidate.uncertainFields.length) candidate.confidence = 'medium';
  return true;
}

function parseCertificate(single: string, candidate: Candidate): boolean {
  // Вариант 1 (название после «Свидетельство…»): как в ГОСТ-примере.
  let m =
    /^Свидетельство\s+о\s+(?:государственной|гос\.?)\s+регистрации\s+(программы\s+для\s+ЭВМ|базы\s+данных)\s+№\s*(\d+)\s*,?\s*([^.«]*?)\s*\.\s*«([^»]*)»\s*:?(.*)$/i.exec(
      single,
    );
  if (m) {
    return populateCertificate(single, candidate, /базы\s+данных/i.test(m[1]) ? 'база данных' : 'программа для ЭВМ', m[2], m[3], m[4], m[5] || '');
  }

  // Вариант 2 (eLibrary/ГОСТ 7.0.100): «Название : свидетельство о гос. регистрации
  // программы для ЭВМ № … : заявл. … : опубл. … / Авторы ; заявитель … – EDN …».
  m =
    /^(.+?)\s*:\s*свидетельство\s+о\s+(?:государственной|гос\.?)\s+регистрации\s+(программы\s+для\s+ЭВМ|базы\s+данных)\s*[:.]?\s*([\s\S]*)$/i.exec(
      single,
    );
  if (m) {
    const title = m[1].trim();
    const kind = /базы\s+данных/i.test(m[2]) ? 'база данных' : 'программа для ЭВМ';
    let rest = (m[3] || '').trim();
    const numMatch = /№\s*([\w/-]*\d[\w/-]*)/.exec(rest);
    const number = numMatch ? numMatch[1] : undefined;
    if (numMatch) rest = (rest.slice(0, numMatch.index) + ' ' + rest.slice(numMatch.index + numMatch[0].length)).trim();
    // Страна может стоять между номером и первым «:» (Российская Федерация и т. п.).
    let country: string | undefined;
    const firstColon = rest.indexOf(':');
    const countryPart = (firstColon >= 0 ? rest.slice(0, firstColon) : rest).trim().replace(/^[.,;–—\s]+|[.,;–—\s]+$/g, '');
    if (countryPart && /^(?:Российская\s+Федерация|РФ|Россия|[А-ЯЁ][А-Яа-яЁё\-]+(?:\s+[А-ЯЁ][А-Яа-яЁё\-]+)?)$/.test(countryPart)) {
      country = countryPart;
      rest = firstColon >= 0 ? rest.slice(firstColon + 1).trim() : '';
    }
    return populateCertificate(single, candidate, kind, number, country, title, rest);
  }
  return false;
}

function parsePatent(single: string, candidate: Candidate): boolean {
  // Форма eLibrary: «Название : патент на изобретение № … Российская Федерация : заявл. … : опубл. … / Авторы ; патентообладатель …»
  const tf = /^(.+?)\s*:\s*патент\s*(?:РФ|Российской\s+Федерации|Российская\s+Федерация|RU|[A-Z]{2})?\s*на\s+(изобретение|полезную\s+модель|промышленный\s+образец)\s*№\s*([\w/-]*\d[\w/-]*)\s*([\s\S]*)$/i.exec(single);
  if (tf) {
    candidate.sourceKindGuess = 'patent';
    const kind = tf[2].toLowerCase();
    candidate.type = /полезн/.test(kind) ? 'utilityModel' : /промышленн/.test(kind) ? 'industrialDesign' : 'patent';
    candidate.fields.patentKind = kind;
    candidate.fields.patentNumber = tf[3];
    candidate.fields.title = cleanTitleTail(stripTrailingPunct(collapse(tf[1])));
    const rest = tf[4].replace(/^[\s:;.–—-]+/, '').trim();
    if (/Российск|РФ|Россия/i.test(single)) candidate.fields.country = 'Российская Федерация';
    let noEdn = rest;
    const ednAt = noEdn.search(/\s*[–—-]\s*EDN\b/i);
    if (ednAt >= 0) noEdn = noEdn.slice(0, ednAt);
    const slash = /\/\s*([\s\S]*?)(?=;\s*(?:заявител|патентообладател)|$)/i.exec(noEdn);
    if (slash) candidate.fields.authors = parseAuthorsLoose(slash[1]);
    const app = /заявител[ья]?\s*:?\s*([\s\S]*?)(?=;\s*патентообладател|$)/i.exec(noEdn);
    if (app && app[1].trim()) candidate.fields.applicant = parseOrganizationLoose(app[1]);
    const pat = /патентообладател[ья]?\s*:?\s*([\s\S]*)$/i.exec(noEdn);
    if (pat && pat[1].trim()) candidate.fields.patentee = parseOrganizationLoose(pat[1]);
    const filing = /заявл\.?\s*(\d{2}\.\d{2}\.\d{4})/i.exec(noEdn);
    if (filing) candidate.fields.filingDate = parseDateToIso(filing[1]);
    const pub = /опубл\.?\s*(\d{2}\.\d{2}\.\d{4})/i.exec(noEdn);
    if (pub) candidate.fields.publicationDate = parseDateToIso(pub[1]);
    const priority = /приоритет[^:]*:?\s*(\d{2}\.\d{2}\.\d{4})/i.exec(noEdn);
    if (priority) candidate.fields.priorityDate = parseDateToIso(priority[1]);
    const year = /((?:19|20)\d{2})/.exec(noEdn);
    if (year) candidate.fields.year = year[1];
    const edn = extractEdn(single);
    if (edn) candidate.fields.edn = edn;
    candidate.fields.language = detectLanguage(single) || 'ru';
    candidate.confidence = candidate.fields.title && candidate.fields.patentNumber ? 'high' : 'medium';
    return true;
  }
  const m =
    /^Патен?т\s*(РФ|Российская\s+Федерация|Российской\s+Федерации|RU|[A-Z]{2})?\s*(?:на\s+(изобретение|полезную\s+модель|промышленный\s+образец))?\s*[:№]?\s*([\w/-]*\d[\w/-]*)?\s*(.*)$/i.exec(
      single,
    );
  if (!m) return false;
  candidate.sourceKindGuess = 'patent';
  const kind = (m[2] || '').toLowerCase();
  candidate.type = /полезн/.test(kind) ? 'utilityModel' : /промышленн/.test(kind) ? 'industrialDesign' : 'patent';
  if (m[1]) candidate.fields.country = /РФ|Росси/i.test(m[1]) ? 'Российская Федерация' : m[1].trim();
  if (kind) candidate.fields.patentKind = kind;
  if (m[3]) candidate.fields.patentNumber = m[3];
  let rest = (m[4] || '').replace(/^[.:\s–-]+/, '').trim();
  const titleMatch = /^(.+?)(?:\s+\/|;\s*заявител|$)/i.exec(rest);
  let title = titleMatch ? titleMatch[1] : rest;
  title = stripTrailingPunct(title);
  if (title) candidate.fields.title = title;
  else candidate.uncertainFields.push('title');
  const auth = /\/(.*?)(?:;|$)/.exec(rest);
  if (auth && auth[1].trim()) candidate.fields.authors = parseAuthorsLoose(auth[1]);
  const app = /заявител[ья]?\s*:?\s*(.*?)(?:;|$)/i.exec(rest);
  if (app && app[1].trim()) candidate.fields.applicant = parseAuthorsLoose(app[1]);
  const pat = /патентообладател[ья]?\s*:?\s*(.*?)(?:[.;]|$)/i.exec(rest);
  if (pat && pat[1].trim()) candidate.fields.patentee = parseAuthorsLoose(pat[1]);
  const filing = /заявл\.?\s*(\d{2}\.\d{2}\.\d{4})/i.exec(rest);
  if (filing) candidate.fields.filingDate = parseDateToIso(filing[1]);
  const pub = /опубл\.?\s*(\d{2}\.\d{2}\.\d{4})/i.exec(rest);
  if (pub) candidate.fields.publicationDate = parseDateToIso(pub[1]);
  const priority = /приоритет[^:]*:?\s*(\d{2}\.\d{2}\.\d{4})/i.exec(rest);
  if (priority) candidate.fields.priorityDate = parseDateToIso(priority[1]);
  const year = /(?:^|\D)((?:19|20)\d{2})(?:\D|$)/.exec(rest);
  if (year) candidate.fields.year = year[1];
  candidate.fields.language = detectLanguage(single) || 'ru';
  candidate.confidence = candidate.fields.patentNumber && candidate.fields.title ? 'high' : 'medium';
  return true;
}

function parseStandard(single: string, candidate: Candidate): boolean {
  const m = /^(ГОСТ(?:\s+Р)?\s*[\d.\-–]+|ISO\s*[\d.\-–]+)\s*[.:]?\s*(.*)$/i.exec(single);
  if (!m) return false;
  candidate.sourceKindGuess = 'standard';
  candidate.type = /^ГОСТ/i.test(m[1]) ? 'gostStandard' : 'isoStandard';
  candidate.fields.designation = collapse(m[1]).replace(/–/g, '–');
  let rest = m[2].trim();
  const sep = /(?:\.\s*[–—-]\s*|\s+[–—-]\s+)(?=[А-ЯЁA-Z][^:]*:\s*)/.exec(rest);
  let title = rest;
  if (sep) {
    title = rest.slice(0, sep.index);
    rest = rest.slice(sep.index + sep[0].length);
  }
  title = stripTrailingPunct(title);
  if (title) candidate.fields.title = title;
  const pub = /([А-ЯЁ][А-Яа-яЁё\-]+)\s*:\s*([^,;]+),?\s*((?:19|20)\d{2})/.exec(rest);
  if (pub) {
    candidate.fields.publisherPlace = pub[1];
    candidate.fields.publisher = pub[2].trim();
    candidate.fields.year = pub[3];
  } else {
    const y = /((?:19|20)\d{2})/.exec(rest);
    if (y) candidate.fields.year = y[1];
  }
  const auth = /(?:утв\.|принят|введен)[^.]*?(?:[А-ЯЁ][А-Яа-яЁё\- ]+)?/i.exec(rest);
  if (auth) candidate.fields.authority = collapse(auth[0]);
  candidate.fields.language = detectLanguage(single) || 'ru';
  candidate.confidence = candidate.fields.title || candidate.fields.designation ? 'high' : 'medium';
  return true;
}

function parseDissertation(single: string, body: string, candidate: Candidate): boolean {
  if (!/(?:автореф\.?\s*дис|автореферат\s+дис|:\s*дис\.|диссертац)/i.test(single)) return false;
  candidate.sourceKindGuess = 'gost';
  candidate.type = /автореферат|автореф/i.test(single) ? 'dissertationAbstract' : 'dissertation';
  // Форма eLibrary: «Название : автореферат дис. … канд. техн. наук : 05.13.01 / Иванов И.И. – Москва, 2020. – 24 с.»
  const titleFirst = /^(.+?)\s*:\s*(?:автореферат\s+|автореф\.?\s*)?дис\.?\s*[.:]?\s*([\s\S]+)$/i.exec(single);
  if (titleFirst) {
    candidate.fields.title = cleanTitleTail(stripTrailingPunct(collapse(titleFirst[1])));
    const details = titleFirst[2];
    const degree = /(канд(?:идата)?\.?\s+[^,:;/]+?наук|д-?ра\s+[^,:;/]+?наук|доктора\s+[^,:;/]+?наук)/i.exec(details);
    if (degree) candidate.fields.degree = collapse(degree[1].replace(/^канд\./i, 'кандидат'));
    const specialty = /(\d{2}\.\d{2}\.\d{2}(?:\/\d{2})?)/.exec(details);
    if (specialty) candidate.fields.specialty = specialty[1];
    const slash = /\/\s*([\s\S]*?)(?=\s*[–—-]\s*(?:[А-ЯЁ][^,;]+,\s*)?(?:19|20)\d{2}|\s*$)/.exec(details);
    if (slash) candidate.fields.authors = parseAuthorsLoose(slash[1]);
    const year = /((?:19|20)\d{2})/.exec(details);
    if (year) candidate.fields.year = year[1];
    const city = /[–—-]\s*([А-ЯЁ][А-Яа-яЁё\-]+)\s*,\s*(?:19|20)\d{2}/.exec(details);
    if (city) candidate.fields.city = city[1];
    const extent = /(\d+\s*с\.)/.exec(single);
    if (extent) candidate.fields.extent = extent[1];
    candidate.fields.language = detectLanguage(single) || 'ru';
    candidate.confidence = candidate.fields.title && candidate.fields.authors?.length ? 'high' : 'medium';
    return true;
  }
  const { authors, rest } = consumeGostAuthors(body);
  if (authors.length) candidate.fields.authors = authors;
  const splitIdx = rest.search(/\s+:\s+(?:автореферат\s+|автореф\.?\s*)?дис/i);
  let titlePart = splitIdx >= 0 ? rest.slice(0, splitIdx) : rest;
  const details = splitIdx >= 0 ? rest.slice(splitIdx) : rest;
  const title = stripTrailingPunct(collapse(titlePart));
  if (title) candidate.fields.title = title;
  const degree = /(канд(?:идата)?\.?\s+[^,:;]+?наук|д-?ра\s+[^,:;]+?наук|доктора\s+[^,:;]+?наук)/i.exec(details);
  if (degree) candidate.fields.degree = collapse(degree[1].replace(/^канд\./i, 'кандидат'));
  const specialty = /(\d{2}\.\d{2}\.\d{2}(?:\/\d{2})?)/.exec(details);
  if (specialty) candidate.fields.specialty = specialty[1];
  const year = /((?:19|20)\d{2})/.exec(details);
  if (year) candidate.fields.year = year[1];
  const city = /(?:[–—-]\s*|,\s*)([А-ЯЁ][А-Яа-яЁё\-]+)\s*,\s*(?:19|20)\d{2}/.exec(details);
  if (city) candidate.fields.city = city[1];
  const extent = /(\d+\s*с\.)/.exec(single);
  if (extent) candidate.fields.extent = extent[1];
  const org = /:\s*([^:]+?)\s*[,;]?\s*(?:19|20)\d{2}/.exec(details);
  if (org && !city) candidate.fields.organization = collapse(org[1]);
  candidate.fields.language = detectLanguage(single) || 'ru';
  candidate.confidence = candidate.fields.title ? 'high' : 'low';
  if (!candidate.fields.title) candidate.uncertainFields.push('title');
  return true;
}

function parseResearchReport(single: string, body: string, candidate: Candidate): boolean {
  if (!/(?:отч[её]т\s+о\s+НИР|о\s+научно-исследовательской\s+работе|научно-исследовательский\s+отч[её]т)/i.test(single)) {
    return false;
  }
  candidate.sourceKindGuess = 'gost';
  candidate.type = 'researchReport';
  let rest = body;
  const quoted = /[«"]([^»"]+)[»"]/.exec(rest);
  if (quoted) candidate.fields.title = quoted[1];
  if (!candidate.fields.title) {
    const m = /отч[её]т\s+о\s+НИР\s*[:—-]?\s*([^./]+)/i.exec(rest);
    if (m) candidate.fields.title = stripTrailingPunct(m[1]);
  }
  if (!candidate.fields.title) candidate.uncertainFields.push('title');
  const org = /\/(.*?)(?:;|$)/.exec(rest);
  if (org && org[1].trim()) candidate.fields.organization = collapse(org[1]);
  const sup = /рук\.?\s*:?\s*([^,;/]+)/i.exec(rest);
  if (sup) candidate.fields.supervisor = parseAuthorsLoose(sup[1]);
  const reg = /(?:рег\.?\s*№|№\s*гос\.?\s*регистрации|регистрационный\s+номер)\s*[:№]?\s*([\w/-]+)/i.exec(rest);
  if (reg) candidate.fields.regNumber = reg[1];
  const stage = /этап\s*[:№]?\s*(\d+|[IVX]+)/i.exec(rest);
  if (stage) candidate.fields.stage = stage[1];
  const year = /((?:19|20)\d{2})/.exec(single);
  if (year) candidate.fields.year = year[1];
  candidate.fields.language = detectLanguage(single) || 'ru';
  candidate.confidence = candidate.fields.title ? 'high' : 'low';
  return true;
}

function splitArticleRight(right: string): { container: string; tail: string } {
  const patterns = [
    /\s*[–—-]\s*(?=(?:19|20)\d{2})/,
    /\s*[.,]?\s*[–—-]\s*(?=[А-ЯЁA-Z][^,;:]{1,80}(?::|,\s*(?:19|20)\d{2}))/,
    /\s*\.\s+(?=(?:19|20)\d{2})/,
  ];
  let idx = right.length;
  for (const p of patterns) {
    p.lastIndex = 0;
    const m = p.exec(right);
    if (m && m.index < idx) idx = m.index;
  }
  return { container: right.slice(0, idx).trim(), tail: right.slice(idx) };
}

function parseGostArticle(single: string, body: string, candidate: Candidate): boolean {
  // Двойная косая черта «//» в библиографическом описании, но не в URL «https://».
  const doubleSlashMatch = /(?<!:)\/\//.exec(body);
  if (!doubleSlashMatch) return false;
  const doubleSlash = doubleSlashMatch.index;
  candidate.sourceKindGuess = 'gost';
  const left = body.slice(0, doubleSlash).trim();
  const right = body.slice(doubleSlash + 2).trim();
  const heading = consumeHeadingAuthors(left);
  const { authors, rest } = heading.authors.length ? heading : consumeGostAuthors(left);
  let finalAuthors = authors;
  let title = stripTrailingPunct(collapse(rest));
  title = cleanTitleTail(title);
  // Ответственность после «/» в левой части (например, «Название / И.И. Иванов»).
  // В eLibrary там часто полный список авторов, даже если перед заглавием указан только первый.
  const slashResponsible = /\s+\/\s+(.+)$/.exec(title);
  if (slashResponsible) {
    title = title.slice(0, slashResponsible.index).trim();
    const resp = parseAuthorsLoose(slashResponsible[1]);
    if (resp.length && (resp.length >= finalAuthors.length || !finalAuthors.length)) finalAuthors = resp;
  }
  if (finalAuthors.length) candidate.fields.authors = finalAuthors;
  title = cleanTitleTail(title);
  if (title) candidate.fields.title = title;
  else candidate.uncertainFields.push('title');
  const container = splitArticleRight(right).container;
  if (container) candidate.fields.containerTitle = stripTrailingPunct(collapse(container));
  const year = /((?:19|20)\d{2})/.exec(right);
  if (year) candidate.fields.year = year[1];
  const vol = /(?:Т\.|Vol\.)\s*(\d+)/i.exec(right);
  if (vol) candidate.fields.volume = vol[1];
  const issue = /(?:№|No\.?)\s*(\d+)/i.exec(right);
  if (issue) candidate.fields.issue = issue[1];
  const pages = /(?:С\.|P\.|pp\.?|Pp\.?)\s*([\dA-Za-z]+(?:\s*[–—-]\s*[\dA-Za-z]+)?)/.exec(right);
  if (pages) candidate.fields.pages = pages[1].replace(/\s*[–—-]\s*/g, '-');
  if (/тезис|abstract/i.test(single)) candidate.type = 'conferenceAbstract';
  else if (/конф|съезд|симпозиум|сборник\s+трудов|материалы\s+конф/i.test(right)) candidate.type = 'conferencePaper';
  else if (/^В\s+сборнике(?=[\s:.,])/i.test(right)) candidate.type = 'bookChapter';
  else candidate.type = 'journalArticle';
  if (/конф|съезд|симпозиум/i.test(right)) {
    const confName = /(?:им\.\s*)?([^.,;]+(?:конф|съезд|симпозиум)[^.,;]*)/i.exec(right);
    if (confName) candidate.fields.conferenceName = collapse(confName[1]);
  }
  candidate.fields.language = detectLanguage(single) || 'ru';
  candidate.confidence = candidate.fields.title && (candidate.fields.containerTitle || candidate.fields.year) ? 'high' : 'medium';
  return true;
}

function parseGostBook(single: string, body: string, candidate: Candidate): boolean {
  const heading = consumeHeadingAuthors(body);
  let { authors, rest } = heading.authors.length ? heading : consumeGostAuthors(body);
  if (!authors.length) {
    // Формат с заглавием впереди: «Название / Автор. – М.: Издательство, 2020. – 100 с.»
    const slashMatch = /\s+\/\s+/.exec(body);
    if (!slashMatch) return false;
    const titlePart = body.slice(0, slashMatch.index).trim();
    const after = body.slice(slashMatch.index + slashMatch[0].length).trim();
    const pubSplit = /\s*\.\s*[–—-]\s*/.exec(after);
    const authPart = (pubSplit ? after.slice(0, pubSplit.index) : after).replace(/\.\s*$/, '').trim();
    if (!authPart) return false;
    authors = parseAuthorsLoose(authPart);
    if (!authors.length) return false;
    rest = titlePart + (pubSplit ? after.slice(pubSplit.index) : '');
  }
  // Полный список авторов часто стоит после «/» в заглавии (eLibrary):
  // «Название : монография / Д. М. Грабаров, Ю. С. Иванов. – Москва : Наука, 2026. – 180 с.».
  const slashResp = /\s+\/\s+([\s\S]+?)(?=\s*\.\s*[–—-]\s*|\s*$)/.exec(rest);
  if (slashResp) {
    const resp = parseAuthorsLoose(slashResp[1].trim());
    if (resp.length && (resp.length >= authors.length || !authors.length)) authors = resp;
  }
  const pubRe =
    /(?:^|[\s.–—-])([А-ЯЁA-Z][А-Яа-яЁёa-z\-]*(?:\.[А-Яа-яЁёa-z]?)?(?:\s+[А-ЯЁA-Z][А-Яа-яЁёa-z\-]*)*)\s*:\s*([^,;]+),\s*((?:19|20)\d{2})/;
  const pub = pubRe.exec(rest);
  candidate.sourceKindGuess = 'gost';
  candidate.type = 'book';
  candidate.fields.authors = authors;
  let title = rest;
  if (pub) title = rest.slice(0, pub.index);
  title = title
    .replace(/\s*\.\s*[–—-]\s*$/, '')
    .replace(/\s*\/\s*.+$/, '')
    .trim();
  title = cleanTitleTail(stripTrailingPunct(collapse(title)));
  if (title) candidate.fields.title = title;
  else candidate.uncertainFields.push('title');
  if (pub) {
    candidate.fields.publisherPlace = collapse(pub[1]).replace(/^[–—\-\s]+/, '');
    candidate.fields.publisher = stripTrailingPunct(pub[2]);
    candidate.fields.year = pub[3];
  } else {
    const y = /((?:19|20)\d{2})/.exec(rest);
    if (y) candidate.fields.year = y[1];
  }
  const edition = /(\d+-?е?\s*изд\.[^.,;]*|\d+(?:st|nd|rd|th)\s+ed\.[^.,;]*)/i.exec(single);
  if (edition) candidate.fields.edition = collapse(edition[1]);
  const extent = /(\d+\s*с\.)/.exec(single);
  if (extent) candidate.fields.extent = extent[1];
  const volume = /Т\.\s*(\d+)/.exec(single);
  if (volume) candidate.fields.volumeNumber = volume[1];
  if (/монограф/i.test(single)) candidate.type = 'monograph';
  else if (/учебник/i.test(single)) candidate.type = 'textbook';
  else if (/учебн(?:ое|\.)\s+пособ/i.test(single)) candidate.type = 'studyGuide';
  else if (/справочник/i.test(single)) candidate.type = 'reference';
  else if (/энциклопед/i.test(single)) candidate.type = 'encyclopedia';
  candidate.fields.language = detectLanguage(single) || 'ru';
  candidate.confidence = candidate.fields.title && candidate.fields.year ? 'high' : 'medium';
  return Boolean(title);
}

function parseApaAuthors(prefix: string): Author[] {
  const authors: Author[] = [];
  const re = /([A-ZА-ЯЁ][A-Za-zА-Яа-яЁё'’\-]+),\s*((?:[A-ZА-ЯЁ]\.\s*(?:[A-ZА-ЯЁ]\.)?\s*)+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(prefix))) {
    authors.push({ family: m[1], given: m[2].replace(/\s+/g, ' ').trim() });
  }
  return authors;
}

function parseApa(single: string, candidate: Candidate): boolean {
  const m = /^(.+?)\s*\(((?:19|20)\d{2})[a-z]?\)\.\s*(.+)$/.exec(single);
  if (!m) return false;
  const authors = parseApaAuthors(m[1]);
  if (!authors.length) return false;
  candidate.sourceKindGuess = 'apa';
  candidate.fields.authors = authors;
  candidate.fields.year = m[2];
  candidate.fields.language = detectLanguage(single);
  if (!candidate.fields.language) candidate.fields.language = 'en';
  let rest = m[3].trim();
  const titleMatch = /^(.+?[.?!])\s+(.*)$/.exec(rest);
  let title = titleMatch ? titleMatch[1] : rest;
  let after = titleMatch ? titleMatch[2] : '';
  title = stripTrailingPunct(title);
  if (title) candidate.fields.title = title;
  if (/doi\.org|https?:\/\//i.test(single)) {
    after = after.replace(/(?:https?:\/\/doi\.org\/\S+|https?:\/\/\S+)/gi, '').trim();
  }
  if (after) {
    const journal = /^(.+?),\s*(\d+)\s*(?:\(([^)]+)\))?\s*,\s*([\dA-Za-z]+(?:\s*[–—-]\s*[\dA-Za-z]+)?)/.exec(after);
    if (journal) {
      candidate.type = 'journalArticle';
      candidate.fields.containerTitle = stripTrailingPunct(journal[1]);
      candidate.fields.volume = journal[2];
      if (journal[3]) candidate.fields.issue = journal[3];
      candidate.fields.pages = journal[4].replace(/\s*[–—-]\s*/g, '-');
    } else {
      candidate.type = /ер\.|ed\.|press/i.test(after) ? 'book' : 'book';
      const ed = /\((\d+[a-z]{2}\s+ed\.)\)/i.exec(after);
      if (ed) candidate.fields.edition = ed[1];
      const pub = stripTrailingPunct(after.replace(/\([^)]*ed\.[^)]*\)/gi, '').trim());
      if (pub) candidate.fields.publisher = pub;
    }
  } else {
    candidate.type = 'book';
  }
  candidate.confidence = candidate.fields.title ? 'high' : 'medium';
  return true;
}

function splitIeeeAuthors(text: string): Author[] {
  const parts = text
    .split(/\s*,\s*(?:and\s+)?|\s+and\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: Author[] = [];
  for (const p of parts) {
    const m = /^((?:[A-ZА-Я]\.\s*)+)(.+)$/.exec(p);
    if (m) out.push({ family: m[2].trim(), given: m[1].replace(/\s+/g, ' ').trim() });
    else out.push({ literal: p });
  }
  return out;
}

function parseIeee(single: string, candidate: Candidate): boolean {
  const quote = /^(.+?),\s*[“"]([^”"]+)[”"]\s*,?\s*(.*)$/.exec(single);
  if (!quote) return false;
  const authors = splitIeeeAuthors(quote[1]);
  if (!authors.length) return false;
  candidate.sourceKindGuess = 'ieee';
  candidate.fields.authors = authors;
  candidate.fields.title = stripTrailingPunct(quote[2]);
  candidate.fields.language = detectLanguage(single) || 'en';
  const rest = quote[3];
  const year = /(?:^|,\s*)((?:19|20)\d{2})(?=,|$|\.\s*$)/.exec(rest) || /((?:19|20)\d{2})/.exec(rest);
  if (year) candidate.fields.year = year[1];
  const vol = /\bvol\.\s*(\d+)/i.exec(rest);
  if (vol) candidate.fields.volume = vol[1];
  const no = /\bno\.\s*(\d+)/i.exec(rest);
  if (no) candidate.fields.issue = no[1];
  const pp = /\bpp\.\s*([\d–\-]+)/i.exec(rest);
  if (pp) candidate.fields.pages = pp[1].replace(/\s*[–—-]\s*/g, '-');
  const first = rest.split(/,\s*(?:vol\.|no\.|pp\.|(?:19|20)\d{2})/i)[0];
  if (/\b(?:proc|conf|symposium|workshop)/i.test(rest)) {
    candidate.type = 'conferencePaper';
    candidate.fields.containerTitle = stripTrailingPunct(first);
    const conf = /\bin\s+Proc\.?\s*([^,]+)/i.exec(rest);
    if (conf) candidate.fields.conferenceName = collapse(conf[1]);
  } else if (/\bvol\.|\bno\.|\bpp\.|journal|trans\./i.test(rest)) {
    candidate.type = 'journalArticle';
    candidate.fields.containerTitle = stripTrailingPunct(first);
  } else {
    candidate.type = 'book';
    const pub = /([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*:\s*([^,]+)/.exec(rest);
    if (pub) {
      candidate.fields.publisherPlace = pub[1];
      candidate.fields.publisher = pub[2].trim();
    } else if (first) {
      candidate.fields.publisher = stripTrailingPunct(first);
    }
  }
  if (!candidate.fields.title) {
    candidate.uncertainFields.push('title');
    candidate.confidence = 'medium';
  } else candidate.confidence = 'high';
  return true;
}

function parseWeb(single: string, candidate: Candidate): boolean {
  if (!candidate.fields.url && !/\[Электронный\s+ресурс\]/i.test(single)) return false;
  candidate.sourceKindGuess = 'web';
  if (/\[Электронный\s+ресурс\]|электронн/i.test(single)) candidate.type = 'electronicDocument';
  else candidate.type = 'webpage';
  const urlIdx = single.search(/https?:\/\//i);
  let titlePart = single;
  if (urlIdx >= 0) titlePart = single.slice(0, urlIdx);
  titlePart = titlePart
    .replace(/\[Электронный\s+ресурс\]/gi, '')
    .replace(/\s*[–—-]\s*URL\s*:?\s*$/i, '')
    .replace(/\s*[–—-]\s*$/, '')
    .trim();
  // Отделяем авторов, если есть.
  const webHeading = consumeHeadingAuthors(titlePart);
  const { authors, rest } = webHeading.authors.length ? webHeading : consumeGostAuthors(titlePart);
  if (authors.length) candidate.fields.authors = authors;
  let title = rest || titlePart;
  const siteSplit = /\s+\/\/\s+/.exec(title);
  if (siteSplit) {
    candidate.fields.siteTitle = stripTrailingPunct(collapse(title.slice(siteSplit.index + 4)));
    title = title.slice(0, siteSplit.index);
  }
  title = stripTrailingPunct(collapse(title.replace(/^[–—:\s]+/, '')));
  title = title.replace(/^[^:]{0,80}?\[Электронный ресурс\]\.?\s*/, '').trim();
  if (title && !/^URL$/i.test(title)) candidate.fields.title = title;
  else candidate.uncertainFields.push('title');
  const accessed = /дата\s+обращения\s*:?\s*(\d{1,2}[./]\d{1,2}[./]\d{4})/i.exec(single);
  if (accessed) candidate.fields.accessed = parseDateToIso(accessed[1]);
  const pubDate = /(?:опубликовано|дата\s+публикации)\s*:?\s*(\d{1,2}[./]\d{1,2}[./]\d{4})/i.exec(single);
  if (pubDate) candidate.fields.publicationDate = parseDateToIso(pubDate[1]);
  const year = /((?:19|20)\d{2})/.exec(single.replace(/https?:\/\/\S+/g, ''));
  if (year) candidate.fields.year = year[1];
  candidate.fields.language = detectLanguage(single);
  if (!candidate.fields.title) {
    candidate.confidence = 'low';
    candidate.mode = 'free';
    candidate.sourceKindGuess = 'free';
    candidate.free = { text: bodyWithoutOldNumber(single) };
  } else {
    candidate.confidence = 'medium';
  }
  return true;
}

function bodyWithoutOldNumber(body: string): string {
  return collapse(body);
}

export function looksLikeIdentifier(text: string): 'doi' | 'arxiv' | 'url' | null {
  const t = text.trim();
  const doi = normalizeDoi(t);
  if (doi) return 'doi';
  if (/^(?:doi:\s*)?10\.\d{4,9}\/\S+$/i.test(t)) return 'doi';
  if (normalizeArxivId(t) && /arxiv/i.test(t)) return 'arxiv';
  if (/^https?:\/\/\S+$/i.test(t)) {
    if (/arxiv\.org\/(?:abs|pdf)\//i.test(t)) return 'arxiv';
    if (/doi\.org\//i.test(t)) return 'doi';
    return 'url';
  }
  return null;
}

function parseIdentifierCandidate(body: string, candidate: Candidate): boolean {
  const kind = looksLikeIdentifier(body);
  if (!kind) return false;
  candidate.sourceKindGuess = 'identifier';
  if (kind === 'doi') {
    const doi = normalizeDoi(body) || extractDoi(body);
    if (!doi) return false;
    candidate.fields.doi = doi;
    candidate.identifiers.doi = doi;
    candidate.type = 'journalArticle';
    candidate.uncertainFields.push('title', 'authors', 'year');
    candidate.confidence = 'medium';
    return true;
  }
  if (kind === 'arxiv') {
    const id = normalizeArxivId(body);
    if (!id) return false;
    candidate.fields.arxiv = id;
    candidate.identifiers.arxiv = id;
    candidate.fields.archive = 'arXiv';
    candidate.type = 'preprint';
    candidate.uncertainFields.push('title', 'authors');
    candidate.confidence = 'medium';
    return true;
  }
  const url = extractUrlsClean(body)[0];
  if (!url) return false;
  candidate.type = 'webpage';
  candidate.fields.url = url;
  candidate.identifiers.url = url;
  candidate.uncertainFields.push('title');
  candidate.confidence = 'low';
  return true;
}

/** Разбирает одну запись (без разбиения на несколько). */
export function parseCandidate(rawInput: string, start = 0, end = rawInput.length): Candidate {
  const raw = rawInput;
  const candidate = makeCandidateBase(raw, start, end);
  const { oldNumber, body } = stripOldNumber(raw);
  if (oldNumber !== undefined) candidate.oldNumber = oldNumber;
  const single = collapse(body);
  candidate.fields.language = detectLanguage(single);
  assignIdentifiers(candidate, single);

  if (!single) {
    candidate.mode = 'free';
    candidate.free = { text: '' };
    candidate.type = 'electronicDocument';
    return candidate;
  }

  if (parseCertificate(single, candidate)) return candidate;
  if (parsePatent(single, candidate)) return candidate;
  if (parseStandard(single, candidate)) return candidate;
  if (parseDissertation(single, body, candidate)) return candidate;
  if (parseResearchReport(single, body, candidate)) return candidate;
  if (parseApa(single, candidate)) return candidate;
  if (parseIeee(single, candidate)) return candidate;
  if (parseGostArticle(single, body, candidate)) return candidate;
  if (parseGostBook(single, body, candidate)) return candidate;
  if (parseIdentifierCandidate(single, candidate)) return candidate;
  if (parseWeb(single, candidate)) return candidate;

  // Fallback: свободная запись без требования заглавия.
  candidate.mode = 'free';
  candidate.type = 'electronicDocument';
  candidate.sourceKindGuess = 'free';
  candidate.free = { text: collapse(body) };
  candidate.uncertainFields.push('title');
  candidate.warnings.push('Запись не распознана по полям; сохранена как есть.');
  candidate.confidence = 'low';
  if (!candidate.fields.language) candidate.fields.language = 'ru';
  return candidate;
}

function isContinuationLine(prevLine: string, line: string): boolean {
  const trimmed = line.trim();
  const prev = prevLine.trim();
  if (!trimmed) return false;
  if (/^\s{2,}\S/.test(line) || /^\t/.test(line)) return true;
  if (/^(?:\/\/|:\s|–\s|—\s|-\s|С\.\s|Т\.\s|№\s|URL\b|doi\b|EDN\b|vol\.|no\.|pp\.|https?:\/\/|10\.\d{4,9}\/)/i.test(trimmed)) {
    return true;
  }
  if (/^[а-яёa-z]/.test(trimmed)) return true;
  if (!/[.!?»"]\s*$/.test(prev)) return true;
  if (/[,;:–—\-\/]\s*$/.test(prev)) return true;
  return false;
}

function startsNewRecordLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (/^(?:\[\d{1,4}\]|\d{1,4}[.)])\s+/.test(t)) return true;
  if (looksLikeIdentifier(t)) return true;
  return false;
}

interface RawRecord {
  raw: string;
  start: number;
  end: number;
}

/** Разбивает смешанный текст на записи, сохраняя границы и переносы строк. */
export function splitRecords(text: string): RawRecord[] {
  if (!text || !text.trim()) return [];
  const records: RawRecord[] = [];
  const lines: { text: string; start: number; end: number }[] = [];
  const re = /([^\r\n]*)(\r\n|\n|\r|$)/g;
  let m: RegExpExecArray | null;
  // Ручной обход строк с точными смещениями.
  let idx = 0;
  while (idx <= text.length) {
    let nl = text.indexOf('\n', idx);
    let lineEnd = nl < 0 ? text.length : nl;
    if (lineEnd > idx && text[lineEnd - 1] === '\r') lineEnd -= 1;
    const lineText = text.slice(idx, lineEnd);
    lines.push({ text: lineText, start: idx, end: lineEnd });
    if (nl < 0) break;
    idx = nl + 1;
  }
  void re;

  let current: { lines: typeof lines } | null = null;
  const finalize = () => {
    if (!current || current.lines.length === 0) {
      current = null;
      return;
    }
    const first = current.lines[0];
    const last = current.lines[current.lines.length - 1];
    let start = first.start;
    while (start < first.end && /\s/.test(text[start])) start += 1;
    let end = last.end;
    while (end > start && /\s/.test(text[end - 1])) end -= 1;
    if (end > start) {
      records.push({ raw: text.slice(start, end), start, end });
    }
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].text;
    if (!line.trim()) {
      finalize();
      continue;
    }
    if (!current) {
      current = { lines: [lines[i]] };
      continue;
    }
    const prevLine = current.lines[current.lines.length - 1].text;
    if (startsNewRecordLine(line)) {
      finalize();
      current = { lines: [lines[i]] };
    } else if (isContinuationLine(prevLine, line)) {
      current.lines.push(lines[i]);
    } else {
      finalize();
      current = { lines: [lines[i]] };
    }
  }
  finalize();
  return records;
}

/** Разбирает смешанный список/текст в массив кандидатов с исходниками и границами. */
export function parseBatch(text: string): Candidate[] {
  const records = splitRecords(text);
  return records.map((r) => parseCandidate(r.raw, r.start, r.end));
}

/** Текст свободной записи из кандидата (без старого номера). */
export function candidateFreeText(candidate: Candidate): string {
  if (candidate.mode === 'free' && candidate.free?.text) return candidate.free.text;
  const { body } = stripOldNumber(candidate.originalText);
  return collapse(body);
}

/** Преобразует кандидата в «Сохранить как есть» (свободная запись без требования заглавия). */
export function candidateToFreeSource(candidate: Candidate, id?: string): Source {
  const source = makeFreeSource({
    text: candidateFreeText(candidate),
    originalText: candidate.originalText,
    originalNumber: candidate.oldNumber,
    id,
    sortKey: candidate.fields.title || undefined,
  });
  return source;
}

/** Преобразует кандидата в карточку источника. */
export function candidateToSource(candidate: Candidate, options: { saveAsIs?: boolean; id?: string } = {}): Source {
  if (options.saveAsIs || candidate.mode === 'free') {
    return candidateToFreeSource(candidate, options.id);
  }
  const source: Source = {
    id: options.id || generateId('s'),
    type: candidate.type,
    mode: 'structured',
    fields: { ...candidate.fields },
    originalText: candidate.originalText,
    originalNumber: candidate.oldNumber,
    provenance: {
      origin: 'import',
      provider: candidate.sourceKindGuess,
      raw: candidate.originalText,
    },
  };
  if (!validateSource(source).some((i) => i.severity === 'error')) return source;
  // Если обязательные поля не заполнены, сохраняем как свободную запись.
  return candidateToFreeSource(candidate, source.id);
}

export function candidateDisplayTitle(candidate: Candidate): string {
  if (candidate.fields.title) return candidate.fields.title;
  if (candidate.fields.designation) return candidate.fields.designation;
  const free = candidateFreeText(candidate);
  return free.length > 80 ? `${free.slice(0, 77)}…` : free || 'Без названия';
}

export function candidatesToSources(
  candidates: Candidate[],
  options: { saveAsIs?: boolean } = {},
): Source[] {
  return candidates.map((c) => candidateToSource(c, options));
}

export function detectCandidateLanguage(candidate: Candidate): string {
  return (
    candidate.fields.language ||
    (candidate.free ? detectLanguage(candidate.free.text) : '') ||
    detectLanguage(candidate.originalText)
  );
}

// Реэкспорт для удобства UI: источник, созданный из кандидата, всегда имеет валидное заглавие или свободный текст.
export function candidateValidity(candidate: Candidate): { ok: boolean; errors: string[] } {
  const source = candidateToSource(candidate);
  const errors = validateSource(source)
    .filter((i) => i.severity === 'error')
    .map((i) => i.message);
  return { ok: errors.length === 0, errors };
}

export { makeFreeSource, parseAuthorsInput, sourceTitle };
