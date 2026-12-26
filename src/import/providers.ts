import type { Author, SourceFields, SourceType } from '../document/model';
import {
  extractDoi,
  normalizeArxivId,
  normalizeDoi,
  parseAuthorsInput,
  validateSource,
} from '../library/types';
import {
  candidateToSource,
  type Candidate,
  type ProviderEnrichment,
} from './parse';

export type FetchLike = typeof fetch;

export interface ProviderOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  now?: () => Date;
}

interface ProviderResult {
  provider: string;
  status: ProviderEnrichment['status'];
  fields?: SourceFields;
  type?: SourceType;
  message?: string;
  notes?: string[];
}

const DEFAULT_TIMEOUT_MS = 10000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 3;

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

export class ResponseTooLargeError extends Error {
  constructor(limit: number) {
    super(`Ответ превышает лимит ${limit} байт.`);
    this.name = 'ResponseTooLargeError';
  }
}

function isPrivateIPv4(host: string): boolean {
  const parts = host.split('.').map((x) => Number(x));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && parts[2] === 100) return true;
  if (a === 203 && b === 0 && parts[2] === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIPv6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === '::1' || h === '::' || h === '0:0:0:0:0:0:0:1' || h === '0:0:0:0:0:0:0:0') return true;
  if (h.startsWith('fe8') || h.startsWith('fe9') || h.startsWith('fea') || h.startsWith('feb')) return true;
  if (/^f[cd]/.test(h)) return true;
  if (h.startsWith('::ffff:')) {
    const v4 = h.slice(7);
    if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return isPrivateIPv4(v4);
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v4);
    if (hex) {
      const hi = parseInt(hex[1], 16);
      const lo = parseInt(hex[2], 16);
      const ip = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
      return isPrivateIPv4(ip);
    }
  }
  if (h.startsWith('ff')) return true;
  if (h.startsWith('2001:db8:')) return true;
  return false;
}

/** Проверяет, что URL безопасен для сетевого запроса и не ведёт во внутреннюю сеть. */
export function assertSafeHttpUrl(raw: string): URL {
  if (typeof raw !== 'string' || !raw.trim()) throw new UnsafeUrlError('Пустой URL.');
  if (raw.length > 2048) throw new UnsafeUrlError('URL слишком длинный.');
  if (/[\u0000-\u001f\u007f\s]/.test(raw)) throw new UnsafeUrlError('URL содержит управляющие символы или пробелы.');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('Некорректный URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError(`Запрещённая схема URL: ${url.protocol}`);
  }
  if (url.username || url.password) throw new UnsafeUrlError('URL с учётными данными запрещён.');
  const host = url.hostname.toLowerCase();
  if (!host) throw new UnsafeUrlError('URL без хоста.');
  if (host === 'localhost' || host.endsWith('.localhost')) throw new UnsafeUrlError('Локальный адрес запрещён.');
  const blockedSuffixes = ['.local', '.internal', '.lan', '.home', '.arpa', '.intranet', '.corp', '.home.arpa'];
  if (blockedSuffixes.some((s) => host === s.slice(1) || host.endsWith(s))) {
    throw new UnsafeUrlError('Внутренний или локальный домен запрещён.');
  }
  if (host === 'metadata.google.internal' || host === 'metadata' || host === 'instance-data') {
    throw new UnsafeUrlError('Адрес служебных метаданных запрещён.');
  }
  if (url.port && url.port !== '80' && url.port !== '443') {
    throw new UnsafeUrlError(`Порт ${url.port} запрещён для сетевых запросов плагина.`);
  }
  const bareHost = host.replace(/^\[|\]$/g, '');
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(bareHost)) {
    if (isPrivateIPv4(bareHost)) throw new UnsafeUrlError('Внутренний IPv4-адрес запрещён.');
  } else if (bareHost.includes(':')) {
    if (isPrivateIPv6(bareHost)) throw new UnsafeUrlError('Внутренний IPv6-адрес запрещён.');
  } else {
    if (!bareHost.includes('.')) throw new UnsafeUrlError('Односоставное имя хоста запрещено.');
    if (!/^[a-z0-9.-]+$/i.test(bareHost)) throw new UnsafeUrlError('Недопустимое имя хоста.');
  }
  return url;
}

function isAbortError(e: unknown): boolean {
  return Boolean(e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError');
}

class TimeoutError extends Error {
  constructor() {
    super('Превышено время ожидания запроса.');
    this.name = 'TimeoutError';
  }
}

function linkedSignal(external: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
  timedOut: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onAbort, { once: true });
  }
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    },
    timedOut: () => timedOut,
  };
}

async function readTextLimited(response: Response, maxBytes: number): Promise<string> {
  const lenHeader = response.headers?.get?.('content-length');
  if (lenHeader && Number(lenHeader) > maxBytes) {
    throw new ResponseTooLargeError(maxBytes);
  }
  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).length > maxBytes) throw new ResponseTooLargeError(maxBytes);
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          throw new ResponseTooLargeError(maxBytes);
        }
        chunks.push(value);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder('utf-8').decode(buf);
}

async function requestText(
  rawUrl: string,
  opts: ProviderOptions,
  externalSignal?: AbortSignal,
  allowCrossOriginRedirect = false,
): Promise<{ status: number; text: string; url: string; contentType: string }> {
  const fetchImpl = opts.fetchImpl || fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const linked = linkedSignal(externalSignal, timeoutMs);
  let current = assertSafeHttpUrl(rawUrl);
  try {
    for (let redirects = 0; redirects <= maxRedirects; redirects++) {
      let response: Response;
      try {
        response = await fetchImpl(current.href, {
          method: 'GET',
          redirect: 'manual',
          signal: linked.signal,
          headers: {
            Accept: 'application/json, application/atom+xml, application/xml, text/html;q=0.9, */*;q=0.1',
          },
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
        });
      } catch (e) {
        if (linked.timedOut()) throw new TimeoutError();
        if (isAbortError(e) && externalSignal?.aborted) throw e;
        if (isAbortError(e) || linked.timedOut()) throw new TimeoutError();
        throw e;
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (redirects >= maxRedirects) {
          return { status: response.status, text: '', url: current.href, contentType: 'redirect/too-many' };
        }
        const loc = response.headers?.get?.('location');
        if (!loc) {
          return { status: response.status, text: '', url: current.href, contentType: 'redirect/no-location' };
        }
        let next: URL;
        try {
          next = new URL(loc, current);
        } catch {
          throw new UnsafeUrlError('Некорректный адрес перенаправления.');
        }
        // Сначала проверяем безопасность цели, даже если перенаправление кросс-доменное.
        const safeNext = assertSafeHttpUrl(next.href);
        if (!allowCrossOriginRedirect && safeNext.origin !== current.origin) {
          return { status: response.status, text: '', url: current.href, contentType: 'redirect/cross-origin' };
        }
        current = safeNext;
        continue;
      }
      const contentType = response.headers?.get?.('content-type') || '';
      if (response.status === 204) return { status: response.status, text: '', url: current.href, contentType };
      let text = '';
      try {
        text = await readTextLimited(response, maxBytes);
      } catch (e) {
        if (e instanceof ResponseTooLargeError) throw e;
        if (linked.timedOut()) throw new TimeoutError();
        throw e;
      }
      return { status: response.status, text, url: current.href, contentType };
    }
    return { status: 0, text: '', url: current.href, contentType: 'redirect/too-many' };
  } finally {
    linked.cleanup();
  }
}

function classifyError(e: unknown, externalSignal?: AbortSignal): ProviderEnrichment['status'] {
  if (e instanceof UnsafeUrlError) return 'blocked';
  if (e instanceof ResponseTooLargeError) return 'too_large';
  if (e instanceof TimeoutError) return 'timeout';
  if (isAbortError(e)) return 'timeout';
  if (externalSignal?.aborted) return 'timeout';
  return 'network';
}

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

function classifyHttpStatus(status: number): ProviderEnrichment['status'] {
  if (status === 404 || status === 410) return 'not_found';
  if (status === 401 || status === 403 || status === 451) return 'forbidden';
  return 'http_error';
}

// ---------- Преобразование метаданных ----------

function dateFromParts(parts: unknown): { date?: string; year?: string } {
  if (!Array.isArray(parts) || !Array.isArray(parts[0])) return {};
  const p = parts[0] as number[];
  if (!p.length || !p[0]) return {};
  const year = String(p[0]);
  if (p.length >= 3) {
    return { year, date: `${year}-${String(p[1]).padStart(2, '0')}-${String(p[2]).padStart(2, '0')}` };
  }
  if (p.length === 2) return { year, date: `${year}-${String(p[1]).padStart(2, '0')}` };
  return { year };
}

function normalizeDateAny(raw: unknown): { date?: string; year?: string } {
  if (!raw) return {};
  const s = String(raw).trim();
  let m = /^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?/.exec(s);
  if (m) {
    const year = m[1];
    const month = m[2].padStart(2, '0');
    if (m[3]) return { year, date: `${year}-${month}-${m[3].padStart(2, '0')}` };
    return { year, date: `${year}-${month}` };
  }
  m = /(\d{4})/.exec(s);
  return m ? { year: m[1] } : {};
}

function authorsFromCrossref(list: unknown): Author[] {
  if (!Array.isArray(list)) return [];
  const out: Author[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const a = raw as Record<string, unknown>;
    const family = typeof a.family === 'string' ? a.family.trim() : '';
    const given = typeof a.given === 'string' ? a.given.trim() : '';
    const name = typeof a.name === 'string' ? a.name.trim() : '';
    const literal = typeof a.literal === 'string' ? a.literal.trim() : '';
    if (literal) out.push({ literal });
    else if (family || given) out.push({ ...(family ? { family } : {}), ...(given ? { given } : {}) });
    else if (name) out.push({ literal: name });
  }
  return out;
}

function authorsFromDatacite(list: unknown): Author[] {
  if (!Array.isArray(list)) return [];
  const out: Author[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const a = raw as Record<string, unknown>;
    if (a.nameType === 'Organizational' && typeof a.name === 'string') {
      out.push({ literal: a.name.trim() });
      continue;
    }
    const family = typeof a.familyName === 'string' ? a.familyName.trim() : '';
    const given = typeof a.givenName === 'string' ? a.givenName.trim() : '';
    if (family || given) {
      out.push({ ...(family ? { family } : {}), ...(given ? { given } : {}) });
    } else if (typeof a.name === 'string' && a.name.trim()) {
      const name = a.name.trim();
      if (name.includes(',')) {
        const [fam, ...rest] = name.split(',');
        out.push({ family: fam.trim(), given: rest.join(',').trim() });
      } else {
        const parts = name.split(/\s+/);
        if (parts.length > 1) out.push({ family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') });
        else out.push({ literal: name });
      }
    }
  }
  return out;
}

function crossrefType(type: unknown): SourceType {
  switch (String(type || '').toLowerCase()) {
    case 'journal-article':
    case 'journal-issue':
    case 'journal':
      return 'journalArticle';
    case 'proceedings-article':
    case 'proceedings':
      return 'conferencePaper';
    case 'book-chapter':
    case 'book-section':
    case 'book-part':
      return 'bookChapter';
    case 'book':
      return 'book';
    case 'monograph':
      return 'monograph';
    case 'edited-book':
    case 'reference-book':
      return 'reference';
    case 'posted-content':
      return 'preprint';
    case 'dissertation':
      return 'dissertation';
    case 'report':
    case 'report-series':
      return 'researchReport';
    case 'standard':
      return 'otherStandard';
    case 'dataset':
      return 'dataset';
    case 'database':
      return 'databaseCertificate';
    case 'software':
      return 'software';
    default:
      return 'journalArticle';
  }
}

function mapCrossref(msg: Record<string, unknown>): { fields: SourceFields; type: SourceType } {
  const fields: SourceFields = {};
  const message = (msg.message && typeof msg.message === 'object' ? msg.message : msg) as Record<string, unknown>;
  const titles = message.title;
  if (Array.isArray(titles) && typeof titles[0] === 'string') fields.title = cleanTitle(titles[0]);
  const subtitles = message.subtitle;
  if (Array.isArray(subtitles) && typeof subtitles[0] === 'string') fields.subtitle = cleanTitle(subtitles[0]);
  const authors = authorsFromCrossref(message.author);
  if (authors.length) fields.authors = authors;
  const editors = authorsFromCrossref(message.editor);
  if (editors.length) fields.editors = editors;
  const translators = authorsFromCrossref(message.translator);
  if (translators.length) fields.translators = translators;
  const container = message['container-title'];
  if (Array.isArray(container) && typeof container[0] === 'string') fields.containerTitle = cleanTitle(container[0]);
  if (typeof message.volume === 'string' && message.volume) fields.volume = message.volume;
  if (typeof message.issue === 'string' && message.issue) fields.issue = message.issue;
  if (typeof message.page === 'string' && message.page) fields.pages = message.page.replace(/\s*[–—-]\s*/g, '-');
  if (typeof message['article-number'] === 'string') fields.articleNumber = message['article-number'];
  if (typeof message.publisher === 'string') fields.publisher = message.publisher;
  if (typeof message['publisher-location'] === 'string') fields.publisherPlace = message['publisher-location'];
  const issued =
    dateFromParts(message['published-print'] && (message['published-print'] as Record<string, unknown>)['date-parts']) ||
    {};
  const dates: { date?: string; year?: string }[] = [];
  for (const key of ['published-print', 'published-online', 'issued', 'created', 'published']) {
    const obj = message[key] as Record<string, unknown> | undefined;
    if (obj && obj['date-parts']) dates.push(dateFromParts(obj['date-parts']));
    else if (typeof obj === 'string') dates.push(normalizeDateAny(obj));
  }
  const firstDate = dates.find((d) => d.year) || issued;
  if (firstDate.year) fields.year = firstDate.year;
  if (firstDate.date) fields.date = firstDate.date;
  const published = dates[0];
  if (published && published.date && published.date !== firstDate.date) {
    fields.publicationDate = published.date;
  }
  const doi = typeof message.DOI === 'string' ? normalizeDoi(message.DOI) : null;
  if (doi) fields.doi = doi;
  if (typeof message.URL === 'string') fields.url = message.URL;
  if (Array.isArray(message.ISBN) && typeof message.ISBN[0] === 'string') fields.isbn = message.ISBN[0];
  if (Array.isArray(message.ISSN) && typeof message.ISSN[0] === 'string') fields.issn = message.ISSN[0];
  if (typeof message.language === 'string') fields.language = message.language.toLowerCase().slice(0, 5);
  if (typeof message['event'] === 'object' && message.event) {
    const ev = message.event as Record<string, unknown>;
    if (typeof ev.name === 'string') fields.conferenceName = ev.name;
    if (typeof ev.location === 'string') fields.conferencePlace = ev.location;
    const evDates = ev.start && (ev.start as Record<string, unknown>)['date-parts'];
    const d = dateFromParts(evDates);
    if (d.date) fields.conferenceDate = d.date;
  }
  const type = crossrefType(message.type);
  return { fields, type };
}

function mapDatacite(payload: Record<string, unknown>): { fields: SourceFields; type: SourceType; notes: string[] } {
  const data = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const attrs = (data.attributes && typeof data.attributes === 'object' ? data.attributes : data) as Record<string, unknown>;
  const fields: SourceFields = {};
  const notes: string[] = [];
  const titles = attrs.titles;
  if (Array.isArray(titles)) {
    for (const t of titles) {
      if (t && typeof t === 'object') {
        const title = t as Record<string, unknown>;
        if (typeof title.title === 'string' && title.title.trim()) {
          if (!fields.title) fields.title = cleanTitle(title.title);
          else if (!fields.subtitle && /subtitle/i.test(String(title.titleType || ''))) fields.subtitle = cleanTitle(title.title);
        }
      }
    }
  }
  const authors = authorsFromDatacite(attrs.creators);
  if (authors.length) fields.authors = authors;
  const editors = authorsFromDatacite(attrs.editors);
  if (editors.length) fields.editors = editors;
  if (typeof attrs.publisher === 'string' || (attrs.publisher && typeof attrs.publisher === 'object')) {
    const p = attrs.publisher as unknown;
    if (typeof p === 'string') fields.publisher = p;
    else if (p && typeof p === 'object' && typeof (p as Record<string, unknown>).name === 'string') {
      fields.publisher = (p as Record<string, unknown>).name as string;
    }
  }
  if (attrs.publicationYear) fields.year = String(attrs.publicationYear);
  if (Array.isArray(attrs.dates)) {
    for (const dt of attrs.dates) {
      if (!dt || typeof dt !== 'object') continue;
      const d = dt as Record<string, unknown>;
      const type = String(d.dateType || '').toLowerCase();
      if (['issued', 'published', 'available', 'created'].includes(type)) {
        const nd = normalizeDateAny(d.date);
        if (nd.year && (!fields.year || type === 'issued' || type === 'published')) fields.year = nd.year;
        if (nd.date) {
          if (type === 'issued' || type === 'published' || !fields.publicationDate) fields.publicationDate = nd.date;
        }
      }
    }
  }
  const container = attrs.container as Record<string, unknown> | undefined;
  if (container && typeof container === 'object') {
    if (typeof container.title === 'string' && container.title) fields.containerTitle = container.title;
    if (container.volume) fields.volume = String(container.volume);
    if (container.issue) fields.issue = String(container.issue);
    if (container.firstPage || container.lastPage) {
      const fp = container.firstPage ? String(container.firstPage) : '';
      const lp = container.lastPage && String(container.lastPage) !== fp ? `-${container.lastPage}` : '';
      if (fp) fields.pages = `${fp}${lp}`;
    }
  }
  const doi = typeof attrs.doi === 'string' ? normalizeDoi(attrs.doi) : null;
  if (doi) fields.doi = doi;
  if (typeof attrs.url === 'string') fields.url = attrs.url;
  if (typeof attrs.language === 'string' && attrs.language) fields.language = attrs.language.toLowerCase().slice(0, 5);
  const identifiers = attrs.identifiers;
  if (Array.isArray(identifiers)) {
    for (const idRaw of identifiers) {
      if (!idRaw || typeof idRaw !== 'object') continue;
      const id = idRaw as Record<string, unknown>;
      const idType = String(id.identifierType || '').toUpperCase();
      if (idType === 'ISBN' && typeof id.identifier === 'string') fields.isbn = id.identifier;
      if (idType === 'ISSN' && typeof id.identifier === 'string') fields.issn = id.identifier;
      if (idType === 'ARXIV' && typeof id.identifier === 'string') fields.arxiv = normalizeArxivId(id.identifier) || id.identifier;
    }
  }
  const types = (attrs.types && typeof attrs.types === 'object' ? attrs.types : {}) as Record<string, unknown>;
  const general = String(types.resourceTypeGeneral || types.citeprocType || '').toLowerCase();
  const resourceType = String(types.resourceType || types.citeprocType || '').toLowerCase();
  let type: SourceType = 'journalArticle';
  if (/preprint|arxiv/.test(resourceType) || /preprint|text/.test(general) && /preprint|arxiv/.test(resourceType)) type = 'preprint';
  else if (/dataset/.test(general)) type = 'dataset';
  else if (/software/.test(general)) type = 'software';
  else if (/bookchapter|book chapter/.test(general + resourceType)) type = 'bookChapter';
  else if (/book/.test(general)) type = 'book';
  else if (/conference|proceedings/.test(general + resourceType)) type = 'conferencePaper';
  else if (/dissertation|thesis/.test(general)) type = 'dissertation';
  else if (/report/.test(general)) type = 'researchReport';
  else if (/standard/.test(general)) type = 'otherStandard';
  else if (/journal/.test(general)) type = 'journalArticle';
  else if (/text/.test(general) && fields.arxiv) type = 'preprint';
  else if (!/\w/.test(general) && fields.arxiv) type = 'preprint';
  return { fields, type, notes };
}

function cleanTitle(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function mapArxivEntry(xml: string): { fields: SourceFields; type: SourceType } {
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)) return { fields: {}, type: 'preprint' };
  const entryMatch = /<entry\b[^>]*>([\s\S]*?)<\/entry>/i.exec(xml);
  const xmlSafe = entryMatch ? entryMatch[1] : xml;
  const fields: SourceFields = {};
  const pick = (tag: string): string | null => {
    const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(xmlSafe);
    return m ? sanitizeText(decodeXmlEntities(stripTags(m[1]))) : null;
  };
  const title = pick('title');
  if (title) fields.title = cleanTitle(title);
  const summary = pick('summary');
  if (summary) fields.note = cleanTitle(summary).slice(0, 2000);
  const published = pick('published') || pick('updated');
  if (published) {
    const nd = normalizeDateAny(published);
    if (nd.year) fields.year = nd.year;
    if (nd.date) fields.date = nd.date;
  }
  const authors: Author[] = [];
  const authorRe = /<author\b[^>]*>([\s\S]*?)<\/author>/gi;
  let am: RegExpExecArray | null;
  while ((am = authorRe.exec(xmlSafe))) {
    const nameM = /<name\b[^>]*>([\s\S]*?)<\/name>/i.exec(am[1]);
    if (!nameM) continue;
    const name = sanitizeText(decodeXmlEntities(stripTags(nameM[1])));
    if (!name) continue;
    const parts = name.split(/\s+/);
    if (parts.length > 1) authors.push({ family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') });
    else authors.push({ literal: name });
  }
  if (authors.length) fields.authors = authors;
  fields.archive = 'arXiv';
  const idM = /<id\b[^>]*>([\s\S]*?)<\/id>/i.exec(xmlSafe);
  if (idM) {
    const idText = sanitizeText(decodeXmlEntities(stripTags(idM[1])));
    const arxivId = normalizeArxivId(idText);
    if (arxivId) {
      fields.arxiv = arxivId;
      fields.url = `https://arxiv.org/abs/${arxivId}`;
    }
  }
  const doi = /<arxiv:doi\b[^>]*>([\s\S]*?)<\/arxiv:doi>/i.exec(xmlSafe);
  if (doi) {
    const d = normalizeDoi(sanitizeText(decodeXmlEntities(stripTags(doi[1]))));
    if (d) fields.doi = d;
  }
  const journalRef = /<arxiv:journal_ref\b[^>]*>([\s\S]*?)<\/arxiv:journal_ref>/i.exec(xmlSafe);
  if (journalRef) {
    const jr = sanitizeText(decodeXmlEntities(stripTags(journalRef[1])));
    if (jr) {
      const comma = jr.split(',')[0].trim();
      if (comma) fields.containerTitle = comma;
      const y = /((?:19|20)\d{2})/.exec(jr);
      if (y && !fields.year) fields.year = y[1];
    }
  }
  return { fields, type: 'preprint' };
}

// ---------- Безопасный разбор HTML ----------

export function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp|ndash|mdash|laquo|raquo|#8211|#8212);/g, (m, ent) => {
    switch (ent) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      case 'nbsp':
        return ' ';
      case 'ndash':
        return '–';
      case 'mdash':
        return '—';
      case 'laquo':
        return '«';
      case 'raquo':
        return '»';
      default:
        if (ent.startsWith('#x') || ent.startsWith('#X')) {
          const cp = parseInt(ent.slice(2), 16);
          return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        }
        if (ent.startsWith('#')) {
          const cp = parseInt(ent.slice(1), 10);
          return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        }
        return m;
    }
  });
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, '');
}

export function sanitizeText(input: string, maxLen = 4000): string {
  if (!input) return '';
  let s = String(input);
  s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ');
  s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
  s = stripTags(s);
  s = decodeXmlEntities(s);
  s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > maxLen) s = s.slice(0, maxLen);
  return s;
}

function parseAttributesSafe(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag))) {
    attrs[m[1].toLowerCase()] = decodeXmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

function removeActiveBlocks(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, ' ')
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, ' ')
    .replace(/<embed\b[^>]*>/gi, ' ');
}

function parseHtmlMetadata(html: string, pageUrl: string): { fields: SourceFields; type?: SourceType; notes: string[] } {
  const fields: SourceFields = {};
  const notes: string[] = [];
  const safeHtml = removeActiveBlocks(html);

  // JSON-LD (данные, не исполняем).
  let jsonLd: Record<string, unknown> | null = null;
  const ldRe = /<script\b([^>]*)type\s*=\s*["']?application\/ld\+json["']?([^>]*)>([\s\S]*?)<\/script>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = ldRe.exec(html))) {
    try {
      const parsed = JSON.parse(lm[3].trim());
      const queue: unknown[] = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (queue.length) {
        const item = queue.shift();
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        if (Array.isArray(obj['@graph'])) queue.push(...(obj['@graph'] as unknown[]));
        const typeStr = Array.isArray(obj['@type']) ? obj['@type'].join(',') : String(obj['@type'] || '');
        if (/ScholarlyArticle|Article|NewsArticle|Book|Chapter|WebPage|SoftwareSourceCode|Dataset|Report|Thesis/i.test(typeStr)) {
          jsonLd = obj;
        }
      }
      if (jsonLd) break;
    } catch {
      notes.push('JSON-LD на странице повреждён и пропущен.');
    }
  }

  const meta: Record<string, string> = {};
  const metaRe = /<meta\b([^>]*)\/?>/gi;
  let mm: RegExpExecArray | null;
  while ((mm = metaRe.exec(safeHtml))) {
    const attrs = parseAttributesSafe(mm[1]);
    const key = (attrs.name || attrs.property || attrs.itemprop || '').toLowerCase();
    if (key && attrs.content !== undefined && meta[key] === undefined) meta[key] = attrs.content;
  }

  const titleTagMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(safeHtml);
  const titleTag = titleTagMatch ? sanitizeText(decodeXmlEntities(titleTagMatch[1])) : '';

  const set = (key: keyof SourceFields, value: unknown) => {
    if (value === undefined || value === null) return;
    const s = typeof value === 'string' ? sanitizeText(value) : String(value);
    if (s && !fields[key]) fields[key] = s;
  };

  // Highwire/citation_* (наиболее надёжные для научных страниц).
  const citationTitle = meta['citation_title'] || meta['dc.title'] || meta['og:title'];
  if (citationTitle) set('title', citationTitle);
  if (Array.isArray(meta['citation_author'])) {
    // (meta собрана как объект; ниже отдельно обработаем все citation_author)
  }
  const citationAuthors: string[] = [];
  const metaRe2 = /<meta\b([^>]*)\/?>/gi;
  let ma: RegExpExecArray | null;
  while ((ma = metaRe2.exec(safeHtml))) {
    const attrs = parseAttributesSafe(ma[1]);
    if ((attrs.name || '').toLowerCase() === 'citation_author' && attrs.content) {
      citationAuthors.push(sanitizeText(attrs.content));
    }
  }
  if (citationAuthors.length && !fields.authors) {
    fields.authors = citationAuthors.map((n) => authorFromString(n));
  }
  const dateRaw =
    meta['citation_publication_date'] ||
    meta['citation_date'] ||
    meta['citation_online_date'] ||
    meta['dc.date'] ||
    meta['article:published_time'];
  if (dateRaw) {
    const nd = normalizeDateAny(dateRaw);
    if (nd.year) set('year', nd.year);
    if (nd.date) set('date', nd.date);
  }
  const journal = meta['citation_journal_title'] || meta['citation_conference_title'] || meta['citation_inbook_title'];
  if (journal) set('containerTitle', journal);
  if (meta['citation_volume']) set('volume', meta['citation_volume']);
  if (meta['citation_issue']) set('issue', meta['citation_issue']);
  if (meta['citation_firstpage'] || meta['citation_lastpage']) {
    const fp = meta['citation_firstpage'] || '';
    const lp = meta['citation_lastpage'] && meta['citation_lastpage'] !== fp ? `-${meta['citation_lastpage']}` : '';
    set('pages', `${fp}${lp}`);
  }
  const metaDoi = meta['citation_doi'] || meta['dc.identifier'];
  if (metaDoi) {
    const d = normalizeDoi(metaDoi) || extractDoi(metaDoi);
    if (d) set('doi', d);
  }
  if (meta['citation_isbn']) set('isbn', meta['citation_isbn']);
  if (meta['citation_issn']) set('issn', meta['citation_issn']);
  if (meta['citation_publisher']) set('publisher', meta['citation_publisher']);
  if (meta['citation_language']) set('language', meta['citation_language'].toLowerCase().slice(0, 5));
  if (meta['citation_conference_title'] || meta['citation_conference']) {
    set('conferenceName', meta['citation_conference_title'] || meta['citation_conference']);
  }
  if (meta['description'] || meta['og:description']) {
    // описание не является полем заглавия; сохраняем только как примечание, если пусто
    const desc = sanitizeText(meta['description'] || meta['og:description']);
    if (desc && !fields.note) fields.note = desc.slice(0, 1000);
  }

  // JSON-LD дополняет пустые поля.
  let ldType: SourceType | undefined;
  if (jsonLd) {
    const ld = jsonLd as Record<string, unknown>;
    const name = typeof ld.headline === 'string' ? ld.headline : typeof ld.name === 'string' ? ld.name : '';
    if (name && !fields.title) set('title', name);
    const authors = extractLdAuthors(ld.author);
    if (authors.length && !fields.authors) fields.authors = authors;
    const datePub = typeof ld.datePublished === 'string' ? ld.datePublished : typeof ld.dateCreated === 'string' ? ld.dateCreated : '';
    if (datePub) {
      const nd = normalizeDateAny(datePub);
      if (nd.year && !fields.year) fields.year = nd.year;
      if (nd.date && !fields.date) fields.date = nd.date;
    }
    const periodical = (ld.isPartOf || ld.periodical || ld.publication) as Record<string, unknown> | undefined;
    if (periodical && typeof periodical === 'object') {
      if (typeof periodical.name === 'string' && !fields.containerTitle) set('containerTitle', periodical.name);
      if (typeof periodical.issn === 'string' && !fields.issn) set('issn', periodical.issn);
    }
    const pub = ld.publisher as unknown;
    if (pub && typeof pub === 'object') {
      const obj = pub as Record<string, unknown>;
      if (typeof obj.name === 'string' && !fields.publisher) set('publisher', obj.name);
    } else if (typeof pub === 'string' && !fields.publisher) set('publisher', pub);
    if (ld.volumeNumber && !fields.volume) set('volume', String(ld.volumeNumber));
    if (ld.issueNumber && !fields.issue) set('issue', String(ld.issueNumber));
    if (ld.pageStart || ld.pageEnd || ld.pagination) {
      const p = ld.pagination
        ? String(ld.pagination)
        : `${ld.pageStart || ''}${ld.pageEnd ? `-${ld.pageEnd}` : ''}`;
      if (p && !fields.pages) set('pages', p.replace(/\s*[–—-]\s*/g, '-'));
    }
    const ids = Array.isArray(ld.identifier) ? ld.identifier : ld.identifier ? [ld.identifier] : [];
    for (const idRaw of ids) {
      if (typeof idRaw === 'string') {
        const d = normalizeDoi(idRaw);
        if (d && !fields.doi) set('doi', d);
        else if (/^97[89]/.test(idRaw.replace(/[-\s]/g, '')) && !fields.isbn) set('isbn', idRaw);
      } else if (idRaw && typeof idRaw === 'object') {
        const id = idRaw as Record<string, unknown>;
        const val = String(id.value || id['@value'] || '');
        const prop = String(id.propertyID || id.name || '').toLowerCase();
        if (/doi/.test(prop) || normalizeDoi(val)) {
          const d = normalizeDoi(val);
          if (d && !fields.doi) set('doi', d);
        } else if (/isbn/.test(prop) && !fields.isbn) set('isbn', val);
        else if (/issn/.test(prop) && !fields.issn) set('issn', val);
      }
    }
    if (ld.inLanguage && !fields.language) set('language', String(ld.inLanguage).toLowerCase().slice(0, 5));
    const typeStr = Array.isArray(ld['@type']) ? ld['@type'].join(',') : String(ld['@type'] || '');
    if (/Book/i.test(typeStr)) ldType = 'book';
    else if (/Chapter/i.test(typeStr)) ldType = 'bookChapter';
    else if (/Dataset/i.test(typeStr)) ldType = 'dataset';
    else if (/SoftwareSourceCode/i.test(typeStr)) ldType = 'software';
    else if (/Report/i.test(typeStr)) ldType = 'researchReport';
    else if (/Thesis/i.test(typeStr)) ldType = 'dissertation';
    else if (/ScholarlyArticle|Article/i.test(typeStr)) ldType = 'journalArticle';
    else if (/WebPage/i.test(typeStr)) ldType = 'webpage';
  }

  const canonical = /<link\b([^>]*rel\s*=\s*["']?canonical["']?[^>]*)>/i.exec(safeHtml);
  if (canonical) {
    const attrs = parseAttributesSafe(canonical[1]);
    if (attrs.href && !fields.url) fields.url = attrs.href;
  }
  if (!fields.url) fields.url = pageUrl;
  if (!fields.title && titleTag) set('title', titleTag);
  if (!fields.year && meta['article:published_time']) {
    const nd = normalizeDateAny(meta['article:published_time']);
    if (nd.year) fields.year = nd.year;
  }
  const type = ldType || (fields.containerTitle ? 'journalArticle' : 'webpage');
  return { fields, type, notes };
}

function extractLdAuthors(raw: unknown): Author[] {
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: Author[] = [];
  for (const item of arr) {
    if (typeof item === 'string') {
      const s = sanitizeText(item);
      if (s) out.push(authorFromString(s));
    } else if (item && typeof item === 'object') {
      const a = item as Record<string, unknown>;
      const family = typeof a.familyName === 'string' ? sanitizeText(a.familyName) : '';
      const given = typeof a.givenName === 'string' ? sanitizeText(a.givenName) : '';
      const name = typeof a.name === 'string' ? sanitizeText(a.name) : '';
      if (family || given) out.push({ ...(family ? { family } : {}), ...(given ? { given } : {}) });
      else if (name) out.push(authorFromString(name));
    }
  }
  return out;
}

function authorFromString(name: string): Author {
  const s = sanitizeText(name);
  if (!s) return { literal: '' };
  if (s.includes(',')) {
    const [family, ...rest] = s.split(',');
    const given = rest.join(',').trim();
    if (family.trim() && given) return { family: family.trim(), given };
  }
  const initials = /^([A-ZА-ЯЁ][A-Za-zА-Яа-яЁё'’\-]+)\s+((?:[A-ZА-ЯЁ]\.\s*){1,3})$/.exec(s);
  if (initials) return { family: initials[1], given: initials[2].trim() };
  const parts = s.split(/\s+/);
  if (parts.length >= 2) {
    if (/\.$/.test(parts[0])) return { family: parts.slice(1).join(' '), given: parts[0] };
    return { family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') };
  }
  return { literal: s };
}

// ---------- Провайдеры ----------

async function lookupCrossrefDoi(doi: string, opts: ProviderOptions, signal?: AbortSignal): Promise<ProviderResult> {
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
  try {
    const res = await requestText(url, opts, signal);
    if (res.status === 200) {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(res.text) as Record<string, unknown>;
      } catch {
        return { provider: 'crossref', status: 'invalid', message: 'Некорректный JSON Crossref.' };
      }
      const mapped = mapCrossref(data);
      return { provider: 'crossref', status: 'ok', fields: mapped.fields, type: mapped.type };
    }
    if (res.contentType.startsWith('redirect/')) {
      return { provider: 'crossref', status: 'network', message: 'Перенаправление отклонено политикой безопасности.' };
    }
    return { provider: 'crossref', status: classifyHttpStatus(res.status), message: `HTTP ${res.status}` };
  } catch (e) {
    return { provider: 'crossref', status: classifyError(e, signal), message: errorMessage(e) };
  }
}

async function lookupDataciteDoi(doi: string, opts: ProviderOptions, signal?: AbortSignal): Promise<ProviderResult> {
  const url = `https://api.datacite.org/dois/${encodeURIComponent(doi)}`;
  try {
    const res = await requestText(url, opts, signal);
    if (res.status === 200) {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(res.text) as Record<string, unknown>;
      } catch {
        return { provider: 'datacite', status: 'invalid', message: 'Некорректный JSON DataCite.' };
      }
      const mapped = mapDatacite(data);
      return { provider: 'datacite', status: 'ok', fields: mapped.fields, type: mapped.type, notes: mapped.notes };
    }
    if (res.contentType.startsWith('redirect/')) {
      return { provider: 'datacite', status: 'network', message: 'Перенаправление отклонено политикой безопасности.' };
    }
    return { provider: 'datacite', status: classifyHttpStatus(res.status), message: `HTTP ${res.status}` };
  } catch (e) {
    return { provider: 'datacite', status: classifyError(e, signal), message: errorMessage(e) };
  }
}

async function lookupDoi(doi: string, opts: ProviderOptions, signal?: AbortSignal): Promise<ProviderResult> {
  const cr = await lookupCrossrefDoi(doi, opts, signal);
  if (cr.status === 'ok') return cr;
  if (cr.status === 'forbidden' || cr.status === 'timeout') return cr;
  const dc = await lookupDataciteDoi(doi, opts, signal);
  if (dc.status === 'ok') return dc;
  if (cr.status === 'not_found' && dc.status === 'not_found') {
    return { provider: 'crossref+datacite', status: 'not_found', message: 'DOI не найден в Crossref и DataCite.' };
  }
  if (cr.status === 'not_found' && dc.status !== 'not_found') return dc;
  if (dc.status === 'not_found' && cr.status !== 'not_found') return cr;
  return {
    provider: 'crossref+datacite',
    status: cr.status === 'network' && dc.status === 'network' ? 'network' : dc.status,
    message: `Crossref: ${cr.message || cr.status}; DataCite: ${dc.message || dc.status}`,
  };
}

async function lookupArxivDirect(id: string, opts: ProviderOptions, signal?: AbortSignal): Promise<ProviderResult> {
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`;
  try {
    const res = await requestText(url, opts, signal);
    if (res.status === 200) {
      if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(res.text)) {
        return { provider: 'arxiv', status: 'invalid', message: 'Ответ arXiv содержит запрещённые сущности.' };
      }
      const mapped = mapArxivEntry(res.text);
      if (!mapped.fields.title) return { provider: 'arxiv', status: 'not_found', message: 'Запись arXiv не найдена.' };
      return { provider: 'arxiv', status: 'ok', fields: mapped.fields, type: mapped.type };
    }
    return { provider: 'arxiv', status: classifyHttpStatus(res.status), message: `HTTP ${res.status}` };
  } catch (e) {
    return { provider: 'arxiv', status: classifyError(e, signal), message: errorMessage(e) };
  }
}

async function lookupArxiv(id: string, opts: ProviderOptions, signal?: AbortSignal): Promise<ProviderResult> {
  const direct = await lookupArxivDirect(id, opts, signal);
  if (direct.status === 'ok') return direct;
  if (direct.status === 'blocked' || direct.status === 'too_large') return direct;
  // Запасной путь: DOI arXiv в DataCite (работает при CORS, недоступном для export.arxiv.org).
  const dc = await lookupDataciteDoi(`10.48550/arXiv.${id}`, opts, signal);
  if (dc.status === 'ok') {
    return {
      ...dc,
      provider: 'datacite-arxiv',
      fields: { ...dc.fields, arxiv: id, archive: dc.fields?.archive || 'arXiv' },
      type: 'preprint' as SourceType,
      notes: [
        `Прямой запрос к arXiv API недоступен (${direct.status}${direct.message ? `: ${direct.message}` : ''}); данные получены через DataCite DOI 10.48550/arXiv.${id}.`,
      ],
    };
  }
  if (direct.status === 'not_found') {
    return { provider: 'arxiv', status: 'not_found', message: 'Запись arXiv не найдена.' };
  }
  return {
    provider: 'arxiv',
    status: dc.status === 'timeout' || direct.status === 'timeout' ? 'timeout' : direct.status === 'network' && dc.status === 'network' ? 'network' : dc.status,
    message: `arXiv API: ${direct.status} (${direct.message || ''}); DataCite: ${dc.status}`,
  };
}

async function lookupUrl(url: string, opts: ProviderOptions, signal?: AbortSignal): Promise<ProviderResult> {
  try {
    assertSafeHttpUrl(url);
  } catch (e) {
    return { provider: 'page', status: 'blocked', message: errorMessage(e) };
  }
  try {
    const res = await requestText(url, opts, signal);
    if (res.contentType.startsWith('redirect/')) {
      return {
        provider: 'page',
        status: 'network',
        message: `Перенаправление не выполнено (${res.contentType.replace('redirect/', '')}).`,
      };
    }
    if (res.status === 200) {
      const parsed = parseHtmlMetadata(res.text, res.url);
      return { provider: 'page', status: 'ok', fields: parsed.fields, type: parsed.type, notes: parsed.notes };
    }
    return { provider: 'page', status: classifyHttpStatus(res.status), message: `HTTP ${res.status}` };
  } catch (e) {
    return { provider: 'page', status: classifyError(e, signal), message: errorMessage(e) };
  }
}

function emptyField(fields: SourceFields, key: keyof SourceFields): boolean {
  const v = fields[key];
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

function applyEnrichment(
  candidate: Candidate,
  result: ProviderResult,
  proposedType?: SourceType,
): Candidate {
  const out: Candidate = JSON.parse(JSON.stringify(candidate)) as Candidate;
  const enrichment: ProviderEnrichment = {
    provider: result.provider,
    status: result.status,
    message: result.message,
    notes: result.notes,
    fields: result.fields,
    filled: [],
    conflicts: [],
    proposedType: result.type || proposedType,
  };
  if (result.status === 'ok' && result.fields) {
    const incoming = result.fields;
    for (const [key, value] of Object.entries(incoming)) {
      if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) continue;
      if (Array.isArray(value) && value.length === 0) continue;
      const current = out.fields[key];
      const isEmpty =
        current === undefined ||
        current === null ||
        (typeof current === 'string' && !current.trim()) ||
        (Array.isArray(current) && current.length === 0);
      if (isEmpty) {
        (out.fields as Record<string, unknown>)[key] = JSON.parse(JSON.stringify(value));
        enrichment.filled!.push(key);
      } else if (JSON.stringify(current) !== JSON.stringify(value)) {
        enrichment.conflicts!.push({ field: key, current, proposed: value });
      }
    }
    if (enrichment.proposedType) {
      const canSetType =
        out.sourceKindGuess === 'identifier' ||
        out.sourceKindGuess === 'web' ||
        (out.type === 'webpage' && !candidate.fields.title) ||
        (out.type === 'electronicDocument' && !candidate.fields.title);
      if (canSetType) out.type = enrichment.proposedType;
    }
    out.uncertainFields = out.uncertainFields.filter((f) => !enrichment.filled!.includes(f));
    if (enrichment.notes?.length) out.warnings.push(...enrichment.notes);
    // Если после обогащения запись стала валидной, повышаем уверенность.
    const candidateForCheck: Candidate = { ...out, mode: 'structured' };
    const src = candidateToSource({ ...candidateForCheck, mode: 'structured' });
    const hasRequired =
      out.fields.title || out.fields.designation || out.fields.patentNumber || out.fields.certificateNumber;
    if (hasRequired && validateSource(src).every((i) => i.severity !== 'error')) {
      out.confidence = enrichment.conflicts?.length ? 'medium' : 'high';
    }
  } else if (result.status === 'not_found') {
    out.warnings.push('Источник не найден у провайдера; введённые данные сохранены.');
  } else if (result.status === 'blocked') {
    out.warnings.push(`Сетевой запрос отклонён: ${result.message || 'небезопасный адрес'}.`);
  } else if (result.status === 'timeout') {
    out.warnings.push('Проверка недоступна: превышено время ожидания. Введённые данные сохранены.');
  } else if (result.status === 'network') {
    out.warnings.push('Сеть недоступна или запрос заблокирован (CORS). Введённые данные сохранены.');
  } else {
    out.warnings.push(`Провайдер вернул ошибку (${result.status}): ${result.message || ''}`);
  }
  out.enrichment = enrichment;
  return out;
}

/**
 * Обогащает кандидата метаданными по DOI, arXiv ID или URL. Никогда не заменяет
 * уже заполненные пользователем поля без подтверждения (конфликты перечисляются).
 */
export async function enrich(
  candidate: Candidate,
  signal?: AbortSignal,
  options: ProviderOptions = {},
): Promise<Candidate> {
  const fields = candidate.fields || {};
  const doi = normalizeDoi(String(fields.doi || '')) || normalizeDoi(String(candidate.identifiers?.doi || '')) || extractDoi(candidate.originalText || '');
  const arxiv =
    normalizeArxivId(String(fields.arxiv || '')) ||
    normalizeArxivId(String(candidate.identifiers?.arxiv || '')) ||
    normalizeArxivId(candidate.originalText || '');
  const url = String(fields.url || candidate.identifiers?.url || '');

  if (doi) {
    const res = await lookupDoi(doi, options, signal);
    return applyEnrichment(candidate, res, 'journalArticle');
  }
  if (arxiv) {
    const res = await lookupArxiv(arxiv, options, signal);
    return applyEnrichment(candidate, res, 'preprint');
  }
  if (url) {
    // Сетевой запрос к странице выполняется только при явном вызове enrich.
    const res = await lookupUrl(url, options, signal);
    return applyEnrichment(candidate, res, 'webpage');
  }
  return {
    ...JSON.parse(JSON.stringify(candidate)),
    enrichment: {
      provider: 'none',
      status: 'invalid',
      message: 'В записи нет DOI, arXiv ID или URL для сетевого поиска.',
      filled: [],
      conflicts: [],
      notes: [],
    },
  };
}

/** Проверка доступности DOI/URL для отдельной команды «Проверить онлайн». */
export async function checkOnline(target: { doi?: string; url?: string }, signal?: AbortSignal, options: ProviderOptions = {}): Promise<ProviderResult> {
  if (target.doi) {
    const doi = normalizeDoi(target.doi);
    if (!doi) return { provider: 'crossref+datacite', status: 'invalid', message: 'Некорректный DOI.' };
    return lookupDoi(doi, options, signal);
  }
  if (target.url) return lookupUrl(target.url, options, signal);
  return { provider: 'none', status: 'invalid', message: 'Не указан DOI или URL.' };
}
