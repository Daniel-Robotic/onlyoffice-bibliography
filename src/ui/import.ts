// Контроллер импорта и проверки границ. DOM-представление подключается в общем UI.
export {
  DuplicateConfirmationRequiredError,
  ImportSession,
  candidateAsFree,
  candidateTypeSuggestion,
  validateCandidateBoundaries,
  type ApplyImportOptions,
  type ApplyImportResult,
  type CandidateDuplicateMatch,
  type DuplicateDecision,
  type EnrichmentProgress,
  type ImportEntry,
} from '../import/session';

export {
  compareDuplicate,
  findDuplicatePairs,
  findDuplicatesForSource,
  mergeSourcesInState,
  mergeTwoSources,
  sourceFieldDiffs,
  type DuplicatePair,
  type FieldDiff,
  type MergeResult,
} from '../library/merge';

export {
  candidateToFreeSource,
  candidateToSource,
  candidatesToSources,
  parseBatch,
  parseCandidate,
  type Candidate,
} from '../import/parse';

export { enrich } from '../import/providers';
export { exportSources, importSources, detectFormatFromFilename, type ExchangeFormat } from '../import/files';

import type { Candidate } from '../import/parse';

/** Проверяет, что все границы кандидатов корректны и не перекрываются. */
export function validateAllBoundaries(
  fullText: string,
  candidates: Candidate[],
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  let lastEnd = -1;
  for (const c of candidates) {
    const { start, end } = c.boundaries;
    if (start < 0 || end > fullText.length || start >= end) {
      errors.push(`Запись ${c.id}: границы вне текста.`);
      continue;
    }
    if (!fullText.slice(start, end).trim()) errors.push(`Запись ${c.id}: пустой фрагмент.`);
    if (start < lastEnd) errors.push(`Запись ${c.id}: перекрывается с предыдущей.`);
    lastEnd = Math.max(lastEnd, end);
  }
  return { ok: errors.length === 0, errors };
}
