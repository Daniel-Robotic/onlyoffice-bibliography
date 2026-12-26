import type { Citation, CitationItem, OrderedLibrary } from '../document/model';
import {
  DEFAULT_CITATION_FORMAT,
  type CitationFormat,
  type Profile,
  type TextRun,
} from '../styles/profile';
import { renderCslCitationGroup } from '../styles/render';

export function effectiveCitationFormat(profile: Profile): { format: CitationFormat; hasOverride: boolean } {
  const base = profile.citationFormat || DEFAULT_CITATION_FORMAT;
  const override = profile.mode === 'extended' ? profile.overrides?.citationFormat : undefined;
  if (!override) {
    return { format: { ...DEFAULT_CITATION_FORMAT, ...base, locatorLabels: { ...DEFAULT_CITATION_FORMAT.locatorLabels, ...base.locatorLabels } }, hasOverride: false };
  }
  return {
    format: {
      ...DEFAULT_CITATION_FORMAT,
      ...base,
      ...override,
      locatorLabels: { ...base.locatorLabels, ...(override.locatorLabels || {}) },
    },
    hasOverride: true,
  };
}

interface Entry {
  number: number;
  hasLocator: boolean;
  prefix: string;
  suffix: string;
  locatorText: string;
  originalIndex: number;
}

function normalizeLocatorRange(locator: string, delimiter: string): string {
  return locator.replace(/(\d)\s*[-–—]\s*(\d)/g, `$1${delimiter}$2`);
}

function buildEntry(item: CitationItem, number: number, format: CitationFormat, index: number): Entry {
  const hasLocator = Boolean(item.locator && String(item.locator).trim());
  let locatorText = '';
  if (hasLocator) {
    const type = item.locatorType && item.locatorType !== 'none' ? item.locatorType : 'page';
    const label = (format.locatorLabels as Record<string, string>)[type] || format.locatorLabels.page || 'с.';
    const value = normalizeLocatorRange(String(item.locator).trim(), format.rangeDelimiter);
    locatorText = `${label} ${value}`;
  }
  return {
    number,
    hasLocator,
    prefix: item.prefix || '',
    suffix: item.suffix || '',
    locatorText,
    originalIndex: index,
  };
}

function renderEntry(entry: Entry, format: CitationFormat): string {
  const core = entry.hasLocator ? `${entry.number}${format.locatorDelimiter}${entry.locatorText}` : `${entry.number}`;
  return `${entry.prefix}${core}${entry.suffix}`;
}

export function formatNumericGroup(group: Citation, order: OrderedLibrary, format: CitationFormat): TextRun[] {
  const rawItems: { item: CitationItem; number: number; index: number }[] = [];
  group.items.forEach((item, index) => {
    const num = order.numbers[item.sourceId];
    if (num === undefined) return; // отсутствующий/повреждённый источник не нумеруем
    rawItems.push({ item, number: num, index });
  });
  if (!rawItems.length) return [];
  if (format.sortInsideGroup) {
    rawItems.sort((a, b) => a.number - b.number || a.index - b.index);
  }
  const entries = rawItems.map((x) => buildEntry(x.item, x.number, format, x.index));

  // Сворачивание диапазонов только для простых последовательных номеров без уточнений.
  const pieces: { text: string; hasLocator: boolean }[] = [];
  let i = 0;
  while (i < entries.length) {
    const e = entries[i];
    if (e.hasLocator || e.prefix || e.suffix) {
      pieces.push({ text: renderEntry(e, format), hasLocator: e.hasLocator });
      i += 1;
      continue;
    }
    // Набрать серию простых последовательных уникальных номеров.
    const run: Entry[] = [e];
    let j = i + 1;
    while (j < entries.length) {
      const cur = entries[j];
      if (cur.hasLocator || cur.prefix || cur.suffix) break;
      const prev = run[run.length - 1];
      if (cur.number !== prev.number + 1) break;
      if (run.some((x) => x.number === cur.number)) break;
      run.push(cur);
      j += 1;
    }
    const threshold = Math.max(2, format.rangeThreshold || 3);
    if (run.length >= threshold) {
      pieces.push({
        text: `${run[0].number}${format.rangeDelimiter}${run[run.length - 1].number}`,
        hasLocator: false,
      });
    } else {
      for (const r of run) pieces.push({ text: `${r.number}`, hasLocator: false });
    }
    i = j;
  }

  let body = '';
  pieces.forEach((piece, idx) => {
    if (idx > 0) {
      const prev = pieces[idx - 1];
      body += prev.hasLocator || piece.hasLocator ? format.locatorSeparator : format.separator;
    }
    body += piece.text;
  });
  const bracketed = `${format.openBracket}${body}${format.closeBracket}`;
  const full = `${format.prefix || ''}${bracketed}${format.suffix || ''}`;
  if (!full) return [];
  if (format.superscript) return [{ text: full, vertAlign: 'superscript' }];
  return [{ text: full }];
}

/**
 * Форматирует группу числовых ссылок. В строгом режиме CSL-профиля используются
 * правила citation-layout исходного CSL; иначе — настраиваемый числовой формат.
 */
export function formatGroup(
  group: Citation,
  order: OrderedLibrary,
  profile: Profile,
): TextRun[] {
  const { format, hasOverride } = effectiveCitationFormat(profile);
  if (format.engine === 'csl' && !hasOverride) {
    const cslRuns = renderCslCitationGroup(group.items, order, profile);
    if (cslRuns.length) {
      const cslText = cslRuns.map((r) => r.text).join('');
      // Некоторые исходные CSL-стили (например, Vancouver/NLM) не выводят locator
      // в citation-layout. В строгом режиме сохраняем правила CSL, а в расширенном
      // не теряем введённые пользователем страницы/префиксы/суффиксы.
      const missingExtra = group.items.some((it) => {
        const loc = it.locator !== undefined && it.locator !== null ? String(it.locator).trim() : '';
        if (loc && !cslText.includes(loc)) return true;
        if (it.prefix && !cslText.includes(it.prefix)) return true;
        if (it.suffix && !cslText.includes(it.suffix)) return true;
        return false;
      });
      if (profile.mode !== 'extended' || !missingExtra) return cslRuns;
      // Сохраняем скобки/надстрочность исходного citation-layout, даже если
      // падаем на числовой формат из-за невыводимого стилем locator.
      let fallbackFormat: CitationFormat = { ...format, engine: 'numeric' };
      const sampleId = group.items.find((it) => order.sourcesById?.[it.sourceId])?.sourceId;
      if (sampleId) {
        const sampleRuns = renderCslCitationGroup([{ sourceId: sampleId }], order, profile);
        if (sampleRuns.length === 1 && sampleRuns[0].vertAlign === 'superscript') {
          fallbackFormat = { ...fallbackFormat, superscript: true, openBracket: '', closeBracket: '' };
        } else if (sampleRuns.length) {
          const sampleText = sampleRuns.map((r) => r.text).join('');
          const m = /^([^\d]*)\d+([^\d]*)$/.exec(sampleText.trim());
          if (m) fallbackFormat = { ...fallbackFormat, superscript: false, openBracket: m[1], closeBracket: m[2] };
        }
      }
      return formatNumericGroup(group, order, fallbackFormat);
    }
    // Если процессор не смог построить ссылку, откатываемся на числовой формат.
    return formatNumericGroup(group, order, { ...format, engine: 'numeric' });
  }
  return formatNumericGroup(group, order, format);
}

export function groupVisibleText(group: Citation, order: OrderedLibrary, profile: Profile): string {
  return formatGroup(group, order, profile)
    .map((r) => r.text)
    .join('');
}
