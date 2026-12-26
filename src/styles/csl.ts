import { DOMParser } from '@xmldom/xmldom';
import CSL from 'citeproc';
import {
  DEFAULT_CITATION_FORMAT,
  DEFAULT_LOCATOR_LABELS_EN,
  DEFAULT_LOCATOR_LABELS_RU,
  DEFAULT_PARAGRAPH_FORMAT,
  cloneProfile,
  type Profile,
} from './profile';
import { getLocaleXml } from './locales';

export interface CslStyleInfo {
  title: string;
  id: string;
  authors: string[];
  license: string;
  updated: string;
  citationFormat: string;
  categories: string[];
  defaultLocale?: string;
  selfLink?: string;
  version: string;
  className: string;
}

export const PROFILE_BUNDLE_FORMAT = 'onlyoffice-bibliography-profile';
export const PROFILE_BUNDLE_VERSION = 1;

function stripBom(xml: string): string {
  return xml.replace(/^\uFEFF/, '');
}

function xmlHasDomErrors(xml: string): string | null {
  if (typeof xml !== 'string' || !xml.trim()) return 'Файл стиля пуст.';
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)) return 'CSL-файл содержит запрещённые объявления DTD/сущностей.';
  if (xml.length > 2 * 1024 * 1024) return 'CSL-файл слишком большой (более 2 МБ).';
  const errors: string[] = [];
  try {
    const clean = stripBom(xml).trim();
    const parser = new DOMParser({
      onError: (level: string, msg: string) => {
        if (level === 'error' || level === 'fatalError') errors.push(String(msg));
      },
    } as never);
    const doc = parser.parseFromString(clean, 'text/xml');
    const root = doc.documentElement;
    if (!root) return 'CSL-файл не содержит XML-элементов.';
    if (root.localName !== 'style') return `Ожидался корневой элемент <style>, получен <${root.localName}>.`;
    const ns = root.namespaceURI || '';
    if (ns && ns !== 'http://purl.org/net/xbiblio/csl') {
      return `Неизвестное пространство имён CSL: ${ns}.`;
    }
    if (errors.length) return errors[0];
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Проверяет, что CSL-стиль числовой, корректный и поддерживается процессором. */
export function parseCslStyle(
  xml: string,
  options: { locale?: string; fileName?: string } = {},
): { ok: true; info: CslStyleInfo; profile: Profile } | { ok: false; error: string } {
  const err = xmlHasDomErrors(xml);
  if (err) return { ok: false, error: err };
  const cleanXml = stripBom(xml).trim();
  const doc = new DOMParser().parseFromString(cleanXml, 'text/xml');
  const root: any = doc.documentElement;
  if (!root) return { ok: false, error: 'CSL-файл не содержит корневого элемента.' };
  const version = root.getAttribute('version') || '';
  if (!/^1\.0(?:\.\d+)?$/.test(version)) {
    return { ok: false, error: `Неподдерживаемая версия CSL: ${version || '(не указана)'}. Поддерживается 1.0.x.` };
  }
  if (version !== '1.0' && version !== '1.0.1' && version !== '1.0.2') {
    return { ok: false, error: `Версия CSL ${version} не поддерживается этим процессором (поддерживаются 1.0, 1.0.1, 1.0.2).` };
  }
  const className = root.getAttribute('class') || '';
  const citeEls = root.getElementsByTagName('citation');
  if (!citeEls.length) return { ok: false, error: 'В CSL-стиле отсутствует раздел <citation>.' };
  const infoElForFormat: any = root.getElementsByTagName('info')[0];
  let citationFormat = '';
  if (infoElForFormat) {
    const cats = Array.from(infoElForFormat.getElementsByTagName('category') as ArrayLike<any>);
    for (const cat of cats) {
      const f = cat.getAttribute('citation-format');
      if (f) citationFormat = f;
    }
  }
  if (!citationFormat) citationFormat = (citeEls[0] as any).getAttribute('citation-format') || '';
  if (citationFormat !== 'numeric') {
    return {
      ok: false,
      error: `Стиль с форматом ссылок «${citationFormat || 'неизвестно'}» не поддерживается: плагин работает только с числовыми стилями (citation-format="numeric").`,
    };
  }
  if (className && className !== 'in-text') {
    return {
      ok: false,
      error: `Неподдерживаемый класс CSL «${className}»: требуются внутритекстовые числовые ссылки (class="in-text").`,
    };
  }
  if (!root.getElementsByTagName('bibliography').length) {
    return { ok: false, error: 'В CSL-стиле отсутствует раздел <bibliography>.' };
  }

  const infoEl: any = root.getElementsByTagName('info')[0];
  const textOf = (el: any): string => (el ? String(el.textContent || '').trim() : '');
  const title = textOf(infoEl?.getElementsByTagName('title')[0]) || options.fileName || 'Импортированный CSL';
  const id = textOf(infoEl?.getElementsByTagName('id')[0]) || `imported-csl-${title}`;
  const authors: string[] = [];
  if (infoEl) {
    const authorEls = infoEl.getElementsByTagName('author');
    for (let i = 0; i < authorEls.length; i++) {
      const names = authorEls[i].getElementsByTagName('name');
      for (let j = 0; j < names.length; j++) {
        const n = textOf(names[j]);
        if (n) authors.push(n);
      }
    }
  }
  const rightsEl = infoEl?.getElementsByTagName('rights')[0];
  const license = textOf(rightsEl);
  const updated = textOf(infoEl?.getElementsByTagName('updated')[0]);
  let selfLink = '';
  if (infoEl) {
    const links = Array.from(infoEl.getElementsByTagName('link') as ArrayLike<any>);
    const self = links.find((l: any) => l.getAttribute('rel') === 'self');
    selfLink = self ? self.getAttribute('href') || '' : '';
  }
  const categories: string[] = [];
  if (infoEl) {
    const cats = infoEl.getElementsByTagName('category');
    for (let i = 0; i < cats.length; i++) categories.push(cats[i].getAttribute('citation-format') || cats[i].getAttribute('field') || '');
  }
  const defaultLocale = root.getAttribute('default-locale') || undefined;
  const hasCyrillic = /[А-Яа-яЁё]/.test((infoEl ? infoEl.textContent || '' : '') + title);
  const locale = options.locale || defaultLocale || (hasCyrillic ? 'ru-RU' : 'en-US');

  // Пробный запуск процессора CSL: неподдерживаемые/несовместимые правила отклоняются.
  try {
    const engine = new CSL.Engine(
      {
        retrieveLocale: (lang: string) => getLocaleXml(lang || locale),
        retrieveItem: () => ({
          id: 'test',
          type: 'book',
          title: 'Test',
          author: [{ family: 'Author', given: 'A.' }],
          issued: { 'date-parts': [[2020]] },
        }),
      },
      cleanXml,
      locale,
    );
    engine.setOutputFormat('html');
    engine.updateItems(['test']);
    engine.makeBibliography();
    const cite = engine.makeCitationCluster([{ id: 'test' }]);
    if (typeof cite !== 'string') throw new Error('нет результата ссылки');
  } catch (e) {
    return {
      ok: false,
      error: `Процессор CSL не смог применить стиль: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  const info: CslStyleInfo = {
    title,
    id,
    authors,
    license,
    updated,
    citationFormat,
    categories,
    defaultLocale,
    selfLink,
    version,
    className,
  };
  const safeIdBase = (title || 'style')
    .toLowerCase()
    .replace(/[^a-zа-яё0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'style';
  const profile: Profile = {
    id: `custom-csl-${safeIdBase}`,
    name: title,
    description: `Импортированный числовой CSL-стиль${authors.length ? ` (${authors.join(', ')})` : ''}.`,
    family: 'custom',
    verification: 'experimental',
    verificationNote:
      'Стиль импортирован пользователем; правильность оформления и соответствие требованиям издания не гарантируются. Исходный CSL сохранён без изменений.',
    sources: [selfLink || id, 'https://docs.citationstyles.org/'],
    license: license || 'не указана в CSL (проверьте права перед распространением)',
    attribution: authors.join(', ') || 'автор не указан в CSL',
    cslXml: xml,
    cslLocale: locale,
    cslUpdated: updated || undefined,
    citationFormat: {
      ...DEFAULT_CITATION_FORMAT,
      engine: 'csl',
      locatorLabels: { ...(locale.startsWith('ru') ? DEFAULT_LOCATOR_LABELS_RU : DEFAULT_LOCATOR_LABELS_EN) },
    },
    paragraph: { ...DEFAULT_PARAGRAPH_FORMAT },
    overrides: {
      includeDoi: false,
      includeEdn: false,
      specialTemplates: {},
      maxAuthors: 3,
      initials: true,
      abbreviations: {},
    },
    builtin: false,
  };
  return { ok: true, info, profile };
}

export function parseCslStyleXml(xml: string): { ok: boolean; error?: string; info?: CslStyleInfo } {
  const res = parseCslStyle(xml);
  return res.ok ? { ok: true, info: res.info } : { ok: false, error: res.error };
}

export interface ProfileBundle {
  format: typeof PROFILE_BUNDLE_FORMAT;
  version: number;
  exportedAt?: string;
  /** Производный профиль (без исходного CSL — он хранится отдельно в originalCsl). */
  profile: Omit<Profile, 'cslXml'> & { cslXml?: undefined };
  /** Исходный CSL-файл без изменений. */
  originalCsl?: string;
}

/** Экспортирует профиль с переопределениями в версионированный JSON; исходный CSL — отдельным полем. */
export function exportProfileBundle(profile: Profile, exportedAt = new Date().toISOString()): string {
  const derived = cloneProfile(profile);
  const originalCsl = derived.cslXml;
  delete derived.cslXml;
  const bundle: ProfileBundle = {
    format: PROFILE_BUNDLE_FORMAT,
    version: PROFILE_BUNDLE_VERSION,
    exportedAt,
    profile: derived as ProfileBundle['profile'],
    ...(originalCsl ? { originalCsl } : {}),
  };
  return JSON.stringify(bundle, null, 2);
}

export function exportProfileCsl(profile: Profile): string {
  return profile.cslXml || '';
}

export function importProfileBundle(json: string): { ok: true; profile: Profile } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, error: 'Файл профиля не является корректным JSON.' };
  }
  if (!parsed || typeof parsed !== 'object') return { ok: false, error: 'Повреждённый файл профиля.' };
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== PROFILE_BUNDLE_FORMAT) {
    return { ok: false, error: 'Неизвестный формат файла профиля (ожидается onlyoffice-bibliography-profile).' };
  }
  if (obj.version !== PROFILE_BUNDLE_VERSION) {
    return { ok: false, error: `Неподдерживаемая версия профиля: ${String(obj.version)}.` };
  }
  if (!obj.profile || typeof obj.profile !== 'object') return { ok: false, error: 'В файле отсутствует профиль.' };
  const rawProfile = obj.profile as Record<string, unknown>;
  if (typeof rawProfile.id !== 'string' || typeof rawProfile.name !== 'string') {
    return { ok: false, error: 'Профиль повреждён: отсутствует id или name.' };
  }
  if (!rawProfile.citationFormat || typeof rawProfile.citationFormat !== 'object') {
    return { ok: false, error: 'Профиль повреждён: отсутствует citationFormat.' };
  }
  if (!rawProfile.paragraph || typeof rawProfile.paragraph !== 'object') {
    return { ok: false, error: 'Профиль повреждён: отсутствует paragraph.' };
  }
  const profile = cloneProfile(rawProfile as unknown as Profile);
  const originalCsl = typeof obj.originalCsl === 'string' ? obj.originalCsl : '';
  if (originalCsl) {
    const validation = xmlHasDomErrors(originalCsl);
    if (validation) return { ok: false, error: `Исходный CSL в профиле повреждён: ${validation}` };
    profile.cslXml = originalCsl;
  } else if (profile.cslXml) {
    const validation = xmlHasDomErrors(profile.cslXml);
    if (validation) return { ok: false, error: `CSL в профиле повреждён: ${validation}` };
  }
  profile.builtin = false;
  return { ok: true, profile };
}

export function profileSummaryLine(profile: Profile): string {
  const bits = [
    profile.verification === 'experimental' ? 'экспериментальный' : 'проверенный',
    profile.cslLocale || 'ru-RU',
    profile.overrides?.includeDoi ? 'DOI' : null,
    profile.overrides?.includeEdn ? 'EDN' : null,
  ].filter(Boolean);
  return bits.join(' · ');
}
