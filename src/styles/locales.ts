import ruRu from './locales/locales-ru-RU.xml?raw';
import enUs from './locales/locales-en-US.xml?raw';

export const LOCALES: Record<string, string> = {
  'ru-RU': ruRu,
  'ru': ruRu,
  'en-US': enUs,
  'en': enUs,
};

export function getLocaleXml(lang?: string): string {
  if (!lang) return ruRu;
  const norm = lang.replace('_', '-');
  if (LOCALES[norm]) return LOCALES[norm];
  const base = norm.split('-')[0];
  if (LOCALES[base]) return LOCALES[base];
  return enUs;
}
