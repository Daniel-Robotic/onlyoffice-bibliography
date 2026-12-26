// Контроллер импорта и UI проверки границ/подтверждения дублей.
import type { App } from '../app/app';
import { parseAuthorsInput, sourceTitle, getTypeDef } from '../library/types';
import { esc, formatDateRu } from './dom';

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
import { sourceAuthors } from '../library/types';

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

export function renderImportModal(app: App): string {
  const draft = app.state.importDraft;
  if (!draft) return '';
  if (draft.step === 'input') {
    return `
      <div class="modal-backdrop">
        <div class="modal wide" role="dialog" aria-label="Импорт и распознавание">
          <div class="modal-head">
            <strong>Импорт и распознавание записей</strong>
            <button class="icon-btn" data-action="close-import" title="Закрыть">✕</button>
          </div>
          <div class="modal-body">
            <div class="muted small-text">Вставьте DOI, DOI URL, arXiv ID/URL, HTTP(S) URL или готовые библиографические записи (ГОСТ, APA, IEEE). Записи можно разделять пустыми строками, номерами [1] или 1. Многострочные описания сохраняются.</div>
            <textarea id="import-text" rows="10" placeholder="Например:
[1] Иванов И.И. Название статьи // Журнал. – 2024. – Т. 12, № 3. – С. 45–67.

https://doi.org/10.1038/nature12373
Свидетельство о государственной регистрации программы для ЭВМ № … : заявл. … : опубл. … / … ; заявитель … – EDN …">${esc(draft.text)}</textarea>
            ${draft.fileNote ? `<div class="info-box">${esc(draft.fileNote)}</div>` : ''}
            ${draft.message ? `<div class="error-box">${esc(draft.message)}</div>` : ''}
          </div>
          <div class="modal-foot">
            <button class="btn" data-action="close-import">Отмена</button>
            <button class="btn primary" data-action="import-parse">Разобрать</button>
          </div>
        </div>
      </div>`;
  }
  const session = draft.session;
  if (!session) return '';
  const candidates = session.list();
  const selectedIds = new Set(session.selectedIds());
  const deferredIds = new Set(session.deferred().map((c) => c.id));
  const boundaryCheck = validateAllBoundaries(session.fullText, candidates);
  const matches = app.snapshot ? session.duplicateMatches(app.snapshot.state) : [];
  const progress = draft.progress;
  const pct = progress && progress.total ? Math.round((progress.processed / progress.total) * 100) : 0;
  return `
    <div class="modal-backdrop">
      <div class="modal extra-wide" role="dialog" aria-label="Проверка импорта">
        <div class="modal-head">
          <strong>Проверка импорта: ${candidates.length} записей</strong>
          <span class="muted small-text">выбрано ${selectedIds.size}${deferredIds.size ? `, отложено ${deferredIds.size}` : ''}</span>
          <button class="icon-btn" data-action="close-import" title="Закрыть">✕</button>
        </div>
        <div class="modal-body">
          ${draft.message ? `<div class="error-box">${esc(draft.message)}</div>` : ''}
          ${!boundaryCheck.ok ? `<div class="error-box">Границы записей: ${esc(boundaryCheck.errors.join('; '))}</div>` : `<div class="ok-box">Границы записей корректны. Их можно исправить вручную: изменить текст, объединить или разделить запись.</div>`}
          ${draft.unresolvedIds?.length ? `<div class="warning-box">Не подтверждены дубликаты для записей: ${draft.unresolvedIds.length}. Примите решение «объединить», «создать новую» или «пропустить».</div>` : ''}
          <div class="row gap-4 wrap import-toolbar">
            <button class="btn small" data-action="import-select-all">Выбрать все</button>
            <button class="btn small" data-action="import-select-none">Снять выбор</button>
            <button class="btn small" data-action="import-enrich" ${draft.enriching ? 'disabled' : ''} title="Запросить метаданные только для выбранных записей с DOI/arXiv/URL">Распознать метаданные</button>
            ${draft.enriching ? `<button class="btn small danger" data-action="import-enrich-cancel">Отменить запрос</button>` : ''}
            <span class="spacer"></span>
            <label class="inline-field">Сохранить: <select id="import-mode">
              <option value="library" ${draft.mode === 'library' ? 'selected' : ''}>В библиотеку</option>
              <option value="libraryAndCite" ${draft.mode === 'libraryAndCite' ? 'selected' : ''}>В библиотеку и вставить ссылку</option>
              <option value="free" ${draft.mode === 'free' ? 'selected' : ''}>Только свободные записи («как есть»)</option>
            </select></label>
          </div>
          ${draft.enriching || (progress && progress.total) ? `
            <div class="progress-wrap">
              <div class="progress-bar"><div class="progress-fill" style="width:${draft.enriching ? pct : 100}%"></div></div>
              <span class="muted small-text">${progress ? `${progress.processed} / ${progress.total}${progress.cancelled ? ' (отменено)' : ''}` : ''}</span>
            </div>` : ''}
          <div class="import-list">
            ${candidates.map((c) => renderCandidateCard(app, c, selectedIds.has(c.id), deferredIds.has(c.id), matches.filter((m) => m.candidateId === c.id))).join('')}
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn" data-action="close-import">Отмена (ничего не менять)</button>
          <button class="btn" data-action="import-back-input">Изменить текст</button>
          <span class="spacer"></span>
          <button class="btn primary" data-action="import-save">Сохранить выбранные (${selectedIds.size})</button>
        </div>
      </div>
    </div>`;
}

function renderCandidateCard(
  app: App,
  c: Candidate,
  selected: boolean,
  deferred: boolean,
  matches: { sourceId?: string; strength: string; reasons: string[]; candidateId2?: string }[],
): string {
  const draft = app.state.importDraft!;
  const def = getTypeDef(c.type);
  const title = c.mode === 'free' ? c.free?.text || c.originalText : c.fields.title || c.fields.designation || c.raw;
  const decision = draft.duplicateDecisions[c.id] || { decision: '' as const };
  const state = app.snapshot?.state;
  const targetOptions = matches
    .map((m) => {
      const src = m.sourceId ? state?.sources.find((s) => s.id === m.sourceId) : undefined;
      return src ? `<option value="merge:${esc(src.id)}" ${decision.decision === 'merge' && decision.targetId === src.id ? 'selected' : ''}>Объединить: ${esc(sourceTitle(src))} (${esc(m.strength === 'strong' ? 'сильный признак' : 'возможно')})</option>` : '';
    })
    .join('');
  return `
    <div class="import-card ${selected ? 'selected' : ''} ${deferred ? 'deferred' : ''}" data-candidate-id="${esc(c.id)}">
      <div class="import-card-head">
        <label class="check"><input type="checkbox" data-action="import-toggle-select" data-id="${esc(c.id)}" ${selected ? 'checked' : ''}></label>
        <div class="import-card-title">
          ${c.oldNumber ? `<span class="tag num">№ ${c.oldNumber}</span>` : ''}
          <span class="tag">${esc(c.mode === 'free' ? 'Свободная запись' : def.shortLabel)}</span>
          ${c.enrichment ? `<span class="tag ${c.enrichment.status === 'ok' ? 'ok' : 'warn'}">${esc(c.enrichment.provider)}: ${esc(c.enrichment.status)}</span>` : ''}
          ${deferred ? `<span class="tag warn">Отложена</span>` : ''}
          ${draft.saveAsIs[c.id] ? `<span class="tag">Как есть</span>` : ''}
          <strong title="${esc(title)}">${esc(String(title).slice(0, 160))}</strong>
        </div>
        <div class="import-card-buttons">
          <button class="btn small" data-action="import-edit-candidate" data-id="${esc(c.id)}">Изменить</button>
          <button class="btn small" data-action="import-merge-prev" data-id="${esc(c.id)}" title="Объединить с предыдущей записью">↑ Объединить</button>
          <button class="btn small" data-action="import-split" data-id="${esc(c.id)}" title="Разделить запись на две по переносу строки или середине">Разделить</button>
          <button class="btn small" data-action="import-toggle-free" data-id="${esc(c.id)}" title="Сохранить как есть без требования заглавия">Как есть</button>
          <button class="btn small" data-action="import-defer" data-id="${esc(c.id)}">${deferred ? 'Вернуть' : 'Отложить'}</button>
        </div>
      </div>
      <div class="import-fields">
        ${c.fields.authors?.length ? `<div><span class="muted">Авторы:</span> ${esc(c.fields.authors.map((a) => a.literal || [a.family, a.given].filter(Boolean).join(' ')).join('; '))}</div>` : ''}
        ${c.fields.year ? `<div><span class="muted">Год:</span> ${esc(c.fields.year)}</div>` : ''}
        ${c.fields.volume || c.fields.issue || c.fields.pages ? `<div><span class="muted">Том/выпуск/страницы:</span> ${esc([c.fields.volume, c.fields.issue, c.fields.pages].filter(Boolean).join(' / '))}</div>` : ''}
        ${c.fields.filingDate || c.fields.publicationDate || c.fields.registrationDate ? `<div><span class="muted">Даты:</span> ${esc([c.fields.filingDate ? `заявл. ${formatDateRu(String(c.fields.filingDate))}` : '', c.fields.registrationDate ? `зарегистр. ${formatDateRu(String(c.fields.registrationDate))}` : '', c.fields.publicationDate ? `опубл. ${formatDateRu(String(c.fields.publicationDate))}` : ''].filter(Boolean).join(' : '))}</div>` : ''}
        ${c.fields.applicant?.length ? `<div><span class="muted">Заявитель:</span> ${esc(c.fields.applicant.map((a) => a.literal || a.family || '').join(', '))}</div>` : ''}
        ${c.fields.edn ? `<div><span class="muted">EDN:</span> ${esc(c.fields.edn)}</div>` : ''}
        ${c.fields.doi ? `<div><span class="muted">DOI:</span> ${esc(c.fields.doi)}</div>` : ''}
      </div>
      ${c.raw ? `<details class="raw-details"><summary>Исходный текст и границы</summary><textarea rows="3" class="raw-edit" data-action="import-raw-input" data-id="${esc(c.id)}">${esc(c.raw)}</textarea><div class="muted small-text">Границы: ${c.boundaries.start}…${c.boundaries.end}${c.oldNumber ? ` · старый номер ${c.oldNumber}` : ''}. Измените текст и снимите фокус, чтобы переразобрать запись.</div></details>` : ''}
      ${c.warnings.length ? `<div class="warning-box small">${esc(c.warnings.join(' '))}</div>` : ''}
      ${c.uncertainFields.length ? `<div class="muted small-text">Сомнительные/пустые поля: ${esc(c.uncertainFields.join(', '))}</div>` : ''}
      ${c.enrichment?.conflicts?.length ? `<div class="warning-box small">Провайдер предложил другие значения (не заменены без подтверждения): ${esc(c.enrichment.conflicts.map((x) => x.field).join(', '))}</div>` : ''}
      ${matches.length ? `
        <div class="duplicate-box">
          <div><strong>Возможный дубликат:</strong> ${esc(matches.map((m) => m.reasons.join(', ')).join('; '))}</div>
          <select data-action="import-dup-decision" data-id="${esc(c.id)}">
            <option value="" ${!decision.decision ? 'selected' : ''}>Требуется решение…</option>
            ${targetOptions}
            <option value="new" ${decision.decision === 'new' ? 'selected' : ''}>Создать новую карточку</option>
            <option value="skip" ${decision.decision === 'skip' ? 'selected' : ''}>Пропустить</option>
          </select>
        </div>` : ''}
    </div>`;
}

export function parseCandidateEditToForm(c: Candidate): { type: Candidate['type']; fields: Candidate['fields'] } {
  return { type: c.type, fields: c.fields };
}

export { parseAuthorsInput, sourceAuthors };
