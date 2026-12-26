import { cloneState } from '../document/defaults';
import type {
  DocumentState,
  Finding,
  IgnoredWarning,
  Snapshot,
  Source,
  SourceType,
} from '../document/model';
import { formatGroup } from '../citations/groups';
import { resolveOrder } from '../citations/order';
import { findDuplicatePairs } from '../library/merge';
import {
  authorDisplayName,
  fieldHasValue,
  getTypeDef,
  validateSource,
} from '../library/types';
import type { Profile } from '../styles/profile';

export interface DiagnosticsOptions {
  includeIgnored?: boolean;
}

export interface DiagnosticsReport {
  findings: Finding[];
  counts: {
    sources: number;
    groups: number;
    mentions: number;
    errors: number;
    warnings: number;
    info: number;
    ignored: number;
  };
  ignoredFindings: Finding[];
}

function fnv1a(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function sourceFingerprintForWarnings(source: Source): string {
  return fnv1a(
    JSON.stringify({
      id: source.id,
      type: source.type,
      mode: source.mode,
      fields: source.fields,
      free: source.free,
      marked: source.marked,
    }),
  );
}

const RECOMMENDED_FIELDS: Partial<Record<SourceType, string[]>> = {
  journalArticle: ['authors', 'containerTitle', 'year'],
  conferencePaper: ['authors', 'conferenceName', 'year'],
  conferenceAbstract: ['authors', 'conferenceName', 'year'],
  preprint: ['authors', 'archiveId'],
  dissertation: ['authors', 'degree', 'organization', 'year'],
  dissertationAbstract: ['authors', 'degree', 'organization', 'year'],
  researchReport: ['organization', 'year'],
  book: ['authors', 'publisher', 'year'],
  monograph: ['authors', 'publisher', 'year'],
  textbook: ['authors', 'publisher', 'year'],
  studyGuide: ['authors', 'publisher', 'year'],
  reference: ['publisher', 'year'],
  encyclopedia: ['publisher', 'year'],
  multivolume: ['publisher', 'year'],
  bookChapter: ['authors', 'bookTitle', 'year'],
  patent: ['patentNumber', 'publicationDate'],
  utilityModel: ['patentNumber', 'publicationDate'],
  industrialDesign: ['patentNumber', 'publicationDate'],
  softwareCertificate: ['certificateNumber', 'filingDate', 'publicationDate', 'authors'],
  databaseCertificate: ['certificateNumber', 'filingDate', 'publicationDate', 'authors'],
  software: ['version', 'url'],
  repository: ['url'],
  dataset: ['url'],
  webpage: ['url'],
  electronicDocument: ['url'],
  gostStandard: ['designation', 'year'],
  isoStandard: ['designation', 'year'],
  otherStandard: ['designation', 'year'],
  law: ['documentKind', 'documentNumber'],
  decree: ['documentKind', 'documentNumber'],
  order: ['documentKind', 'documentNumber'],
  technicalDocumentation: ['organization', 'year'],
};

const FIELD_LABEL: Record<string, string> = {
  authors: 'авторы',
  containerTitle: 'журнал/сборник',
  year: 'год',
  conferenceName: 'конференция',
  archiveId: 'идентификатор архива',
  degree: 'учёная степень',
  organization: 'организация',
  publisher: 'издательство',
  bookTitle: 'книга/сборник',
  patentNumber: 'номер патента',
  publicationDate: 'дата публикации',
  certificateNumber: 'номер свидетельства',
  filingDate: 'дата подачи заявки',
  version: 'версия',
  url: 'URL',
  designation: 'обозначение',
  documentKind: 'вид документа',
  documentNumber: 'номер документа',
  pages: 'страницы',
  accessed: 'дата обращения',
};

function effectiveProfile(state: DocumentState): Profile {
  return { ...state.styleSnapshot.profile, mode: state.styleSnapshot.mode };
}

function missingRecommendedFields(source: Source): string[] {
  if (source.mode === 'free') return [];
  const f = source.fields || {};
  const rec = RECOMMENDED_FIELDS[source.type] || ['authors', 'year'];
  const missing: string[] = [];
  for (const field of rec) {
    if (!fieldHasValue(f[field])) missing.push(field);
  }
  // Альтернативы для страниц статьи.
  if (source.type === 'journalArticle' && !fieldHasValue(f.pages) && !fieldHasValue(f.articleNumber)) {
    missing.push('pages');
  }
  return missing;
}

function manualCitationMatches(text: string): { text: string; index: number; math: boolean }[] {
  const out: { text: string; index: number; math: boolean }[] = [];
  // Маскируем формулы $...$ и \(...\), чтобы не принимать математические интервалы за ссылки.
  const maskedRanges: [number, number][] = [];
  const mathRe = /\$[^$]*\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g;
  let mm: RegExpExecArray | null;
  while ((mm = mathRe.exec(text))) maskedRanges.push([mm.index, mm.index + mm[0].length]);

  const re = /\[([^\[\]]{1,60})\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const inner = m[1].trim();
    const valid =
      /^\d{1,4}(?:\s*[-–—]\s*\d{1,4})?(?:\s*[,;]\s*(?:(?:с|гл|т|разд|п|ст)\.\s*)?\d{1,4}(?:\s*[-–—]\s*\d{1,4})?)*$/i.test(inner) ||
      /^\d{1,4}(?:,\s*(?:с|гл|т|разд|п|ст)\.\s*\d{1,4}(?:\s*[-–—]\s*\d{1,4})?)$/i.test(inner);
    if (!valid) continue;
    const inMasked = maskedRanges.some(([a, b]) => m!.index >= a && m!.index < b);
    const before = text.slice(Math.max(0, m.index - 6), m.index);
    const mathContext = /(?:∈|=|≤|≥|<|>|\+|\-|\*|\/|\^|\\in)\s*$/.test(before);
    if (inMasked || mathContext) {
      out.push({ text: m[0], index: m.index, math: true });
    } else {
      out.push({ text: m[0], index: m.index, math: false });
    }
  }
  return out;
}

function ignoredMatches(state: DocumentState, key: string, fingerprint: string): boolean {
  return state.ignoredWarnings.some((w) => w.key === key && w.fingerprint === fingerprint);
}

function collectFindings(snapshot: Snapshot): Finding[] {
  const findings: Finding[] = [];
  const state = snapshot.state;
  const profile = effectiveProfile(state);
  const order = resolveOrder(snapshot);
  const sourceById = new Map(state.sources.map((s) => [s.id, s]));
  const citationById = new Map(state.citations.map((c) => [c.id, c]));

  // 1. Проблемы снимка: отсутствующие карточки и повреждённые привязки.
  snapshot.issues.forEach((issue, index) => {
    const key = `issue:${issue.code}:${issue.groupTag || issue.citationId || issue.sourceId || index}`;
    const fp = fnv1a(JSON.stringify({ issue, sources: state.sources.length, groups: snapshot.groups.length }));
    findings.push({
      id: key,
      key,
      severity: issue.severity,
      code: issue.code,
      message: issue.message,
      sourceId: issue.sourceId,
      citationId: issue.citationId,
      groupTag: issue.groupTag,
      fingerprint: fp,
    });
  });

  // 2. Группы с отсутствующими источниками / неизвестными тегами.
  for (const g of snapshot.groups) {
    if (g.known && g.broken) {
      for (const sid of g.sourceIds) {
        if (!sourceById.has(sid)) {
          const key = `missing_source:${sid}:${g.citationId || g.tag}`;
          findings.push({
            id: key,
            key,
            severity: 'error',
            code: 'missing_source',
            message: `Ссылка «${g.tag}» указывает на отсутствующую карточку ${sid}. Текст ссылки не перезаписывается до исправления.`,
            sourceId: sid,
            citationId: g.citationId || undefined,
            groupTag: g.tag,
            fingerprint: fnv1a(`${sid}|${g.citationId}|${g.tag}`),
          });
        }
      }
    }
  }

  // 3. Несогласованная нумерация видимых групп.
  for (const g of snapshot.groups) {
    if (!g.known || g.broken || !g.citationId) continue;
    const cit = citationById.get(g.citationId);
    if (!cit) continue;
    const expectedText = formatGroup(cit, order, profile)
      .map((r) => r.text)
      .join('');
    if (g.text !== undefined && g.text !== expectedText && expectedText) {
      const key = `inconsistent_numbering:${g.citationId}:${g.tag}`;
      findings.push({
        id: key,
        key,
        severity: 'error',
        code: 'inconsistent_numbering',
        message: `Текст ссылки «${g.text || g.citationId}» не совпадает с ожидаемым «${expectedText}». Выполните «Обновить всё».`,
        citationId: g.citationId,
        groupTag: g.tag,
        fingerprint: fnv1a(`${g.tag}|${g.text}|${expectedText}`),
      });
    }
  }

  // 4. Некорректные/неполные карточки, свободные записи, дата обращения.
  for (const src of state.sources) {
    const validErrors = validateSource(src).filter((i) => i.severity === 'error');
    for (const err of validErrors) {
      const key = `invalid_source:${src.id}:${err.code}`;
      findings.push({
        id: key,
        key,
        severity: 'error',
        code: 'invalid_source',
        message: `Карточка «${src.id}»: ${err.message}`,
        sourceId: src.id,
        field: err.field,
        fingerprint: sourceFingerprintForWarnings(src),
      });
    }
    if (src.mode === 'free') {
      const key = `free_record:${src.id}`;
      findings.push({
        id: key,
        key,
        severity: 'warning',
        code: 'free_record',
        message:
          'Свободная запись: смена стиля не изменит её внутренний текст. Проверьте и при необходимости разберите запись вручную.',
        sourceId: src.id,
        fingerprint: sourceFingerprintForWarnings(src),
      });
    } else {
      const missing = missingRecommendedFields(src);
      for (const field of missing) {
        const key = `missing_field:${src.id}:${field}`;
        const def = getTypeDef(src.type);
        findings.push({
          id: key,
          key,
          severity: 'warning',
          code: 'missing_field',
          message: `В карточке «${def.label}» не заполнено поле: ${FIELD_LABEL[field] || field}.`,
          sourceId: src.id,
          field,
          fingerprint: fnv1a(`${sourceFingerprintForWarnings(src)}|${field}`),
        });
      }
    }
    const isWeb = src.type === 'webpage' || src.type === 'electronicDocument';
    if (isWeb && fieldHasValue(src.fields?.url) && !fieldHasValue(src.fields?.accessed)) {
      const key = `missing_access_date:${src.id}`;
      findings.push({
        id: key,
        key,
        severity: 'warning',
        code: 'missing_access_date',
        message: 'Для электронного ресурса не указана дата обращения.',
        sourceId: src.id,
        field: 'accessed',
        fingerprint: fnv1a(`${sourceFingerprintForWarnings(src)}|accessed`),
      });
    }
  }

  // 5. Возможные дубликаты (не объединяются автоматически).
  const pairs = findDuplicatePairs(state.sources);
  for (const p of pairs) {
    const a = sourceById.get(p.aId);
    const b = sourceById.get(p.bId);
    if (!a || !b) continue;
    const key = `possible_duplicate:${[p.aId, p.bId].sort().join('|')}`;
    const fp = fnv1a([sourceFingerprintForWarnings(a), sourceFingerprintForWarnings(b)].sort().join('|'));
    findings.push({
      id: key,
      key,
      severity: 'warning',
      code: 'possible_duplicate',
      message: `Возможный дубликат (${p.strength === 'strong' ? 'сильный признак' : 'возможное совпадение'}): ${p.reasons.join(', ')}.`,
      sourceId: p.aId,
      fingerprint: fp,
    });
  }

  // 6. Возможные ручные ссылки вне управляемых групп и математические интервалы.
  const paragraphs = snapshot.paragraphTexts || [];
  paragraphs.forEach((para, pi) => {
    let outside = para.text || '';
    // Убираем видимый текст наших content controls, чтобы не считать их ручными ссылками.
    for (const ct of para.controlTexts || []) {
      if (ct && ct.trim()) outside = outside.split(ct).join(' ');
    }
    const matches = manualCitationMatches(outside);
    let normalIdx = 0;
    for (const m of matches) {
      if (m.math) continue; // математические интервалы не считаются ссылками и не меняются
      const key = `manual_citation:${pi}:${normalIdx}`;
      normalIdx += 1;
      findings.push({
        id: key,
        key,
        severity: 'warning',
        code: 'possible_manual_citation',
        message: `Возможна ручная числовая ссылка ${m.text} в абзаце ${pi + 1}: «${outside.slice(
          Math.max(0, m.index - 25),
          m.index + m.text.length + 25,
        )}». Сопоставьте её вручную или исключите.`,
        fingerprint: fnv1a(`${outside}|${m.text}|${m.index}`),
      });
    }
  });

  // 7. Неиспользуемые источники — информационный раздел.
  const cited = new Set(order.citedIds);
  for (const src of state.sources) {
    if (!cited.has(src.id)) {
      const key = `unused_source:${src.id}`;
      findings.push({
        id: key,
        key,
        severity: 'info',
        code: 'unused_source',
        message: `Источник не цитируется в документе: «${
          src.mode === 'free' ? src.free?.text || src.originalText || src.id : src.fields?.title || src.id
        }».`,
        sourceId: src.id,
        fingerprint: fnv1a(`unused|${sourceFingerprintForWarnings(src)}`),
      });
    }
  }

  // Уникальность id/key (на случай совпадения формулировок).
  const seen = new Map<string, number>();
  for (const f of findings) {
    const baseKey = f.key || f.id;
    if (!baseKey) continue;
    const n = seen.get(baseKey) || 0;
    seen.set(baseKey, n + 1);
    if (n > 0) {
      f.key = `${baseKey}#${n}`;
      f.id = f.key;
    } else {
      f.key = baseKey;
      f.id = baseKey;
    }
  }
  return findings;
}

export function diagnoseReport(snapshot: Snapshot, options: DiagnosticsOptions = {}): DiagnosticsReport {
  const all = collectFindings(snapshot);
  const ignored = all.filter(
    (f) => f.severity === 'warning' && f.key && f.fingerprint && ignoredMatches(snapshot.state, f.key, f.fingerprint),
  );
  const ignoredKeys = new Set(ignored.map((f) => `${f.key}|${f.fingerprint}`));
  const visible = options.includeIgnored
    ? all
    : all.filter(
        (f) =>
          !(
            f.severity === 'warning' &&
            f.key &&
            f.fingerprint &&
            ignoredKeys.has(`${f.key}|${f.fingerprint}`)
          ),
      );
  const findings = visible;
  let mentions = 0;
  for (const g of snapshot.groups) {
    if (g.known) mentions += g.sourceIds.length;
  }
  const counts = {
    sources: snapshot.state.sources.length,
    groups: snapshot.groups.length,
    mentions,
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
    info: findings.filter((f) => f.severity === 'info').length,
    ignored: ignored.length,
  };
  const result: DiagnosticsReport = { findings, counts, ignoredFindings: ignored };
  if (options.includeIgnored) {
    result.findings = all;
    result.counts = {
      sources: snapshot.state.sources.length,
      groups: snapshot.groups.length,
      mentions,
      errors: all.filter((f) => f.severity === 'error').length,
      warnings: all.filter((f) => f.severity === 'warning').length,
      info: all.filter((f) => f.severity === 'info').length,
      ignored: ignored.length,
    };
  }
  return result;
}

/** Локальная диагностика без сетевых запросов. */
export function diagnose(snapshot: Snapshot, options: DiagnosticsOptions = {}): Finding[] {
  return diagnoseReport(snapshot, options).findings;
}

/** Игнорирует отдельное предупреждение, сохраняя отпечаток данных. */
export function setWarningIgnored(
  state: DocumentState,
  finding: Finding,
  ignored = true,
): DocumentState {
  const next = cloneState(state);
  const key = finding.key || finding.id;
  const fp = finding.fingerprint || fnv1a(finding.message + (finding.sourceId || ''));
  next.ignoredWarnings = (next.ignoredWarnings || []).filter(
    (w) => !(w.key === key && w.fingerprint === fp),
  );
  if (ignored) {
    const rec: IgnoredWarning = {
      key,
      fingerprint: fp,
      ignoredAt: new Date().toISOString(),
    };
    next.ignoredWarnings.push(rec);
  }
  return next;
}

export function describeFindingTarget(finding: Finding): string {
  if (finding.sourceId) return `source:${finding.sourceId}`;
  if (finding.citationId) return `citation:${finding.citationId}`;
  if (finding.groupTag) return `group:${finding.groupTag}`;
  return '';
}

export { authorDisplayName };
