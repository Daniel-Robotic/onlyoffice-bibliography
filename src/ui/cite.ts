import type { App } from '../app/app';
import type { Citation, CitationItem, LocatorType, Source } from '../document/model';
import { formatGroup } from '../citations/groups';
import { resolveOrder } from '../citations/order';
import { sourceAuthors, sourceMatchesQuery, sourceTitle, sourceYear, getTypeDef } from '../library/types';
import { esc, renderRunsHtml } from './dom';

export function renderQuickSearch(app: App): string {
  const qs = app.state.quickSearch;
  if (!qs) return '';
  const q = qs.query.trim();
  const docResults = (app.snapshot?.state.sources || [])
    .filter((s) => sourceMatchesQuery(s, q))
    .slice(0, 12);
  const favResults = app.favorites
    .list()
    .filter((f) => sourceMatchesQuery(f.source, q))
    .slice(0, 8);
  const results: { kind: 'doc' | 'fav'; id: string; title: string; meta: string; source: Source }[] = [];
  for (const s of docResults) {
    results.push({
      kind: 'doc',
      id: s.id,
      title: s.mode === 'free' ? s.free?.text || s.originalText || 'Свободная запись' : sourceTitle(s),
      meta: `${getTypeDef(s.type).shortLabel} · ${sourceYear(s) || 'год не указан'}`,
      source: s,
    });
  }
  for (const f of favResults) {
    results.push({
      kind: 'fav',
      id: f.id,
      title: f.source.mode === 'free' ? f.source.free?.text || '' : sourceTitle(f.source),
      meta: `Избранное · ${getTypeDef(f.source.type).shortLabel}`,
      source: f.source,
    });
  }
  const stagedHtml = qs.staged
    .map(
      (it, idx) => `
      <div class="staged-item" data-staged-index="${idx}">
        <div class="staged-title">${esc(it.title)}</div>
        <div class="row gap-4">
          <select data-action="qs-locator-type" data-index="${idx}" title="Тип уточнения">
            ${(['page', 'chapter', 'section', 'volume', 'paragraph', 'note', 'line', 'figure', 'table', 'part', 'none'] as LocatorType[])
              .map((lt) => `<option value="${lt}" ${it.locatorType === lt ? 'selected' : ''}>${locatorLabel(lt)}</option>`)
              .join('')}
          </select>
          <input type="text" data-action="qs-locator" data-index="${idx}" value="${esc(it.locator || '')}" placeholder="Страница / уточнение">
          <button class="btn small" data-action="qs-remove" data-index="${idx}" title="Убрать из группы">✕</button>
        </div>
      </div>`,
    )
    .join('');
  return `
    <div class="modal-backdrop qs-backdrop">
      <div class="modal qs-modal" role="dialog" aria-label="Быстрый поиск">
        <div class="modal-head">
          <strong>Быстрый поиск</strong>
          <span class="muted small-text">↑↓ выбор · Enter добавить/вставить · Esc отмена</span>
          <button class="icon-btn" data-action="qs-cancel" title="Закрыть (Esc)">✕</button>
        </div>
        <div class="modal-body">
          <input id="qs-input" type="search" autofocus placeholder="Начните вводить автора, название, год, DOI…" value="${esc(qs.query)}" data-bind="qsQuery" autocomplete="off">
          <div class="qs-results">
            ${results.length ? results
              .map(
                (r, idx) => `<div class="qs-result ${qs.highlight === idx ? 'active' : ''}" data-action="qs-pick" data-index="${idx}">
                  <span class="qs-title">${esc(r.title)}</span>
                  <span class="muted small-text">${esc(r.meta)}</span>
                </div>`,
              )
              .join('') : `<div class="muted small-text pad">Ничего не найдено. Создайте источник кнопкой «Вручную».</div>`}
          </div>
          ${qs.staged.length ? `
          <div class="qs-staged">
            <div class="muted small-text">Группа цитирования (${qs.staged.length})</div>
            ${stagedHtml}
          </div>` : ''}
          <div class="row gap-4 wrap">
            <button class="btn" data-action="qs-pick-highlighted">Добавить выбранный</button>
            <button class="btn primary" data-action="qs-insert" ${qs.staged.length ? '' : 'disabled'}>Вставить ссылку${qs.staged.length ? ` (${qs.staged.length})` : ''}</button>
            <button class="btn" data-action="qs-cancel">Отмена</button>
          </div>
          <div class="muted small-text">Если позиция курсора утеряна, плагин попросит установить её повторно. После вставки фокус возвращается в документ.</div>
        </div>
      </div>
    </div>`;
}

export function locatorLabel(type: LocatorType): string {
  switch (type) {
    case 'page':
      return 'Страница (с.)';
    case 'chapter':
      return 'Глава (гл.)';
    case 'section':
      return 'Раздел (разд.)';
    case 'volume':
      return 'Том (т.)';
    case 'paragraph':
      return 'Пункт (п.)';
    case 'note':
      return 'Примечание';
    case 'line':
      return 'Строка';
    case 'figure':
      return 'Рисунок';
    case 'table':
      return 'Таблица';
    case 'part':
      return 'Часть';
    default:
      return 'Без уточнения';
  }
}

export function renderCitationEditor(app: App): string {
  const editor = app.state.citationEditor;
  if (!editor) return '';
  const citation = app.snapshot?.state.citations.find((c) => c.id === editor.citationId);
  const items = editor.items;
  const sources = app.snapshot?.state.sources || [];
  const available = sources.filter((s) => !items.some((it) => it.sourceId === s.id));
  return `
    <div class="modal-backdrop">
      <div class="modal wide" role="dialog" aria-label="Редактирование ссылки">
        <div class="modal-head">
          <strong>Ссылка ${citation ? `(${esc(citation.id)})` : ''}</strong>
          <button class="icon-btn" data-action="close-modal" title="Закрыть">✕</button>
        </div>
        <div class="modal-body">
          ${items.length ? items
            .map((it, idx) => {
              const src = sources.find((s) => s.id === it.sourceId);
              return `<div class="cite-item-row" data-item-index="${idx}">
                <div class="cite-item-title">${esc(src ? sourceTitle(src) : `Неизвестный источник ${it.sourceId}`)}</div>
                <div class="row gap-4 wrap">
                  <select data-action="ce-item-type" data-index="${idx}">
                    ${(['page', 'chapter', 'section', 'volume', 'paragraph', 'note', 'line', 'figure', 'table', 'part', 'none'] as LocatorType[])
                      .map((lt) => `<option value="${lt}" ${(it.locatorType || 'page') === lt ? 'selected' : ''}>${locatorLabel(lt)}</option>`)
                      .join('')}
                  </select>
                  <input type="text" data-action="ce-item-locator" data-index="${idx}" value="${esc(it.locator || '')}" placeholder="Уточнение (например 42)">
                  <input type="text" data-action="ce-item-prefix" data-index="${idx}" value="${esc(it.prefix || '')}" placeholder="Префикс">
                  <input type="text" data-action="ce-item-suffix" data-index="${idx}" value="${esc(it.suffix || '')}" placeholder="Суффикс">
                  <button class="btn small danger" data-action="ce-remove-item" data-index="${idx}" title="Удалить элемент из ссылки">✕</button>
                </div>
              </div>`;
            })
            .join('') : `<div class="muted pad">В группе нет элементов. Добавьте источник или удалите ссылку.</div>`}
          <div class="row gap-4 wrap">
            <select id="ce-add-source">
              ${available.map((s) => `<option value="${esc(s.id)}">${esc(sourceTitle(s))}</option>`).join('')}
            </select>
            <button class="btn" data-action="ce-add-item" ${available.length ? '' : 'disabled'}>Добавить источник</button>
          </div>
          ${citation ? `<div class="preview-line"><span class="muted">Будет: </span>${renderRunsHtml(formatGroup({ id: citation.id, items }, resolveOrder(app.snapshot!), app.getEffectiveProfile()))}</div>` : ''}
        </div>
        <div class="modal-foot">
          <button class="btn danger" data-action="ce-delete" title="Удалить ссылку и её текст из документа">Удалить ссылку</button>
          <span class="spacer"></span>
          <button class="btn" data-action="close-modal">Отмена</button>
          <button class="btn primary" data-action="ce-save">Сохранить</button>
        </div>
      </div>
    </div>`;
}

export function renderListPanel(app: App): string {
  if (!app.state.listPanelOpen) return '';
  const st = app.state;
  const bib = app.snapshot?.state.bibliography;
  if (!bib) return '';
  const listExists = (app.snapshot?.listControls.length || 0) > 0;
  const order = resolveOrder(app.snapshot!);
  const manual = order.order;
  return `
    <div class="modal-backdrop">
      <div class="modal wide" role="dialog" aria-label="Список литературы">
        <div class="modal-head">
          <strong>Единый список литературы</strong>
          <button class="icon-btn" data-action="close-modal" title="Закрыть">✕</button>
        </div>
        <div class="modal-body">
          <div class="form-grid two-col">
            <label class="field"><span>Заголовок</span><input id="list-heading" type="text" value="${esc(bib.heading)}"></label>
            <label class="field"><span>Состав списка</span>
              <select id="list-include-mode">
                <option value="cited" ${bib.includeMode === 'cited' ? 'selected' : ''}>Только процитированные</option>
                <option value="all" ${bib.includeMode === 'all' ? 'selected' : ''}>Все записи</option>
                <option value="citedMarked" ${bib.includeMode === 'citedMarked' ? 'selected' : ''}>Процитированные плюс отмеченные</option>
              </select>
            </label>
            <label class="field"><span>Порядок</span>
              <select id="list-sort-mode">
                <option value="firstMention" ${bib.sortMode === 'firstMention' ? 'selected' : ''}>Порядок первого упоминания</option>
                <option value="author" ${bib.sortMode === 'author' ? 'selected' : ''}>Фамилия первого автора</option>
                <option value="title" ${bib.sortMode === 'title' ? 'selected' : ''}>Заглавие</option>
                <option value="yearAsc" ${bib.sortMode === 'yearAsc' ? 'selected' : ''}>Год по возрастанию</option>
                <option value="yearDesc" ${bib.sortMode === 'yearDesc' ? 'selected' : ''}>Год по убыванию</option>
                <option value="csl" ${bib.sortMode === 'csl' ? 'selected' : ''}>Порядок исходного CSL</option>
                <option value="manual" ${bib.sortMode === 'manual' ? 'selected' : ''}>Ручной порядок</option>
              </select>
            </label>
            <label class="field"><span>Группировка по языку</span>
              <select id="list-language-grouping">
                <option value="none" ${bib.languageGrouping === 'none' ? 'selected' : ''}>Без группировки</option>
                <option value="ruFirst" ${bib.languageGrouping === 'ruFirst' ? 'selected' : ''}>Русские первыми</option>
                <option value="foreignFirst" ${bib.languageGrouping === 'foreignFirst' ? 'selected' : ''}>Иностранные первыми</option>
              </select>
            </label>
          </div>
          ${bib.sortMode === 'manual' ? `
            <div class="manual-order">
              <div class="muted small-text">Ручной порядок (новые записи дописываются в конец):</div>
              ${manual.map((id, idx) => {
                const s = app.snapshot?.state.sources.find((x) => x.id === id);
                return `<div class="manual-row"><span>${idx + 1}. ${esc(s ? sourceTitle(s) : id)}</span>
                  <span class="row gap-4"><button class="btn small" data-action="manual-up" data-id="${esc(id)}" ${idx === 0 ? 'disabled' : ''}>↑</button>
                  <button class="btn small" data-action="manual-down" data-id="${esc(id)}" ${idx === manual.length - 1 ? 'disabled' : ''}>↓</button></span></div>`;
              }).join('')}
            </div>` : ''}
          <details class="format-details" open>
            <summary>Формат абзацев списка</summary>
            <div class="form-grid three-col">
              <label class="field"><span>Шрифт</span><input id="list-font" type="text" value="${esc(bib.paragraph.fontFamily || 'Times New Roman')}"></label>
              <label class="field"><span>Размер, пт</span><input id="list-font-size" type="number" step="0.5" min="6" max="36" value="${esc(bib.paragraph.fontSizePt ?? 14)}"></label>
              <label class="field"><span>Междустрочный интервал</span><input id="list-line-spacing" type="number" step="0.1" min="0.5" max="4" value="${esc(bib.paragraph.lineSpacing ?? 1.5)}"></label>
              <label class="field"><span>Интервал до, пт</span><input id="list-space-before" type="number" step="1" min="0" value="${esc(bib.paragraph.spaceBeforePt ?? 0)}"></label>
              <label class="field"><span>Интервал после, пт</span><input id="list-space-after" type="number" step="1" min="0" value="${esc(bib.paragraph.spaceAfterPt ?? 0)}"></label>
              <label class="field"><span>Отступ слева, пт</span><input id="list-left-indent" type="number" step="1" value="${esc(bib.paragraph.leftIndentPt ?? 0)}"></label>
              <label class="field"><span>Висячий отступ, пт</span><input id="list-hanging" type="number" step="1" value="${esc(bib.paragraph.hangingIndentPt ?? 0)}"></label>
              <label class="field"><span>Выравнивание</span>
                <select id="list-align">
                  ${(['justify', 'left', 'center', 'right'] as const).map((a) => `<option value="${a}" ${(bib.paragraph.alignment || 'justify') === a ? 'selected' : ''}>${({ justify: 'По ширине', left: 'По левому краю', center: 'По центру', right: 'По правому краю' } as Record<string, string>)[a]}</option>`).join('')}
                </select>
              </label>
              <label class="field"><span>Вид номера</span>
                <select id="list-numbering">
                  ${(['auto', 'dot', 'bracket', 'number', 'none'] as const).map((n) => `<option value="${n}" ${(bib.paragraph.numbering || 'auto') === n ? 'selected' : ''}>${({ auto: 'Как в стиле', dot: '1.', bracket: '[1]', number: '1', none: 'Без номера' } as Record<string, string>)[n]}</option>`).join('')}
                </select>
              </label>
            </div>
          </details>
          <div class="list-preview">
            <div class="muted small-text">Предпросмотр списка (${order.order.length} записей):</div>
            <div class="list-preview-body">
              ${bib.heading ? `<div class="list-heading-line">${esc(bib.heading)}</div>` : ''}
              ${order.order.slice(0, 8).map((id) => {
                const s = order.sourcesById?.[id];
                return s ? `<div class="list-entry">${esc(s.mode === 'free' ? s.free?.text || '' : sourceTitle(s))}</div>` : '';
              }).join('')}
              ${order.order.length > 8 ? `<div class="muted small-text">… и ещё ${order.order.length - 8}</div>` : ''}
            </div>
          </div>
        </div>
        <div class="modal-foot">
          ${listExists ? `<button class="btn danger" data-action="list-delete">Удалить список</button>` : ''}
          <span class="spacer"></span>
          <button class="btn" data-action="close-modal">Отмена</button>
          ${listExists ? `<button class="btn" data-action="list-move-to-cursor" title="Переместить список к позиции курсора">Переместить к курсору</button>` : ''}
          ${listExists ? `<button class="btn primary" data-action="list-apply">Обновить список</button>` : `<button class="btn primary" data-action="list-insert">Вставить список у курсора</button>`}
        </div>
      </div>
    </div>`;
}

export function renderCitationsSummary(app: App): string {
  const groups = app.snapshot?.groups || [];
  if (!groups.length) return '';
  return `<details class="groups-details">
    <summary>Ссылки в документе (${groups.length})</summary>
    <div class="groups-list">
      ${groups
        .map((g) => {
          const cit = app.snapshot?.state.citations.find((c) => c.id === g.citationId);
          const text = cit && typeof g.text === 'string' ? g.text : '';
          const label = cit ? cit.id : g.tag;
          return `<div class="group-row ${g.broken ? 'broken' : ''}">
            <span class="group-text">${esc(text || (g.broken ? '⚠ повреждена' : '—'))}</span>
            <span class="muted small-text">${esc(label)}</span>
            ${g.known && g.citationId && !g.broken ? `<button class="btn small" data-action="edit-citation" data-id="${esc(g.citationId)}">Изменить</button>
            <button class="btn small" data-action="goto-group" data-id="${esc(g.internalId || '')}" data-citation-id="${esc(g.citationId)}">Перейти</button>` : ''}
          </div>`;
        })
        .join('')}
    </div>
  </details>`;
}

export function citationItemsFromEditor(items: CitationItem[]): CitationItem[] {
  return items.map((it) => ({
    sourceId: it.sourceId,
    ...(it.locator ? { locator: it.locator } : {}),
    ...(it.locatorType ? { locatorType: it.locatorType } : {}),
    ...(it.prefix ? { prefix: it.prefix } : {}),
    ...(it.suffix ? { suffix: it.suffix } : {}),
  }));
}
