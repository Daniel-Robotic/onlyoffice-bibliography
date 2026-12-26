import type { App } from '../app/app';
import type { Source, SourceType } from '../document/model';
import {
  AUTHOR_ARRAY_FIELDS,
  DATE_FIELDS,
  FIELD_DEFS,
  SOURCE_TYPES,
  formatAuthorsInput,
  formatAuthorsShort,
  getTypeDef,
  makeFreeSource,
  parseAuthorsInput,
  sourceMatchesQuery,
  sourceTitle,
  sourceYear,
  validateSource,
} from '../library/types';
import { FavoritesStore } from '../library/favorites';
import { exportPersonalBackup } from '../library/personal';
import { parseBatch, type Candidate } from '../import/parse';
import { esc } from './dom';

export function sourceCitationCount(app: App, sourceId: string): number {
  let count = 0;
  for (const c of app.snapshot?.state.citations || []) {
    for (const it of c.items) if (it.sourceId === sourceId) count += 1;
  }
  return count;
}

export function renderTopEntryBar(app: App): string {
  return `
    <div class="entry-bar">
      <textarea id="top-input" rows="2" placeholder="DOI, URL или готовая запись…" data-bind="topInput">${esc(app.state.topInput)}</textarea>
      <div class="row gap-4">
        <button class="btn primary" data-action="recognize-top" title="Разобрать DOI, URL или библиографический текст">Распознать</button>
        <button class="btn" data-action="manual-new" title="Новая карточка источника">Вручную</button>
        <button class="btn" data-action="import-file" title="Импорт BibTeX, RIS или CSL-JSON">Импорт файла</button>
      </div>
    </div>`;
}

export function renderLibraryFilters(app: App): string {
  const st = app.state;
  const source = app.snapshot?.state.sources || [];
  const favs = app.favorites.list();
  const citedIds = new Set(app.order?.citedIds || []);
  const selectedCount = st.selectedSourceIds.length;
  return `
    <div class="tabs-row">
      <button class="tab ${st.mainTab === 'document' ? 'active' : ''}" data-action="switch-main-tab" data-tab="document">В документе <span class="badge">${source.length}</span></button>
      <button class="tab ${st.mainTab === 'favorites' ? 'active' : ''}" data-action="switch-main-tab" data-tab="favorites">Избранное <span class="badge">${favs.length}</span></button>
    </div>
    <div class="filters">
      <input id="filter-search" type="search" placeholder="Поиск: автор, название, год, DOI, EDN…" value="${esc(st.libraryQuery)}" data-bind="libraryQuery">
      <div class="row gap-4">
        <select data-bind="filterType" title="Фильтр по типу">
          <option value="">Все типы</option>
          ${SOURCE_TYPES.map((t) => `<option value="${t.id}" ${st.filterType === t.id ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
        </select>
        <select data-bind="filterUsage" title="Фильтр по использованию">
          <option value="all" ${st.filterUsage === 'all' ? 'selected' : ''}>Все</option>
          <option value="cited" ${st.filterUsage === 'cited' ? 'selected' : ''}>Процитированные</option>
          <option value="uncited" ${st.filterUsage === 'uncited' ? 'selected' : ''}>Непроцитированные</option>
        </select>
      </div>
    </div>
    ${st.mainTab === 'document' && selectedCount > 0 ? `
      <div class="selection-bar">
        <span>Выбрано: ${selectedCount}</span>
        <button class="btn small primary" data-action="cite-selected">Вставить выбранные (${selectedCount})</button>
        <button class="btn small" data-action="clear-selection">Снять выбор</button>
      </div>` : ''}
    ${st.mainTab === 'favorites' ? `
      <div class="selection-bar">
        <button class="btn small" data-action="backup-export" title="Экспорт избранного и личных стилей">Резервная копия</button>
        <button class="btn small" data-action="backup-import" title="Восстановление избранного и личных стилей">Восстановить</button>
      </div>` : ''}`;
}

export function renderDocumentSources(app: App): string {
  const st = app.state;
  const sources = app.snapshot?.state.sources || [];
  const cited = new Set(app.order?.citedIds || []);
  const filtered = sources.filter((s) => {
    if (!sourceMatchesQuery(s, st.libraryQuery)) return false;
    if (st.filterType && s.type !== st.filterType) return false;
    if (st.filterUsage === 'cited' && !cited.has(s.id)) return false;
    if (st.filterUsage === 'uncited' && cited.has(s.id)) return false;
    return true;
  });
  if (!sources.length) {
    return `<div class="empty-state">
      <div class="empty-title">Библиотека документа пуста</div>
      <div class="muted">Вставьте DOI, URL или готовую запись в поле ниже и нажмите «Распознать», создайте карточку вручную или импортируйте файл. Новый документ всегда начинается с пустой библиотеки.</div>
    </div>`;
  }
  if (!filtered.length) return `<div class="empty-state">Ничего не найдено по текущему фильтру.</div>`;
  return `<div class="source-list">${filtered.map((s) => renderSourceCard(app, s, cited.has(s.id))).join('')}</div>`;
}

function renderSourceCard(app: App, s: Source, isCited: boolean): string {
  const selected = app.state.selectedSourceIds.includes(s.id);
  const fav = app.favorites.isFavorite(s);
  const mentions = sourceCitationCount(app, s.id);
  const def = getTypeDef(s.type);
  const authors = formatAuthorsShort(s.fields?.authors, 3);
  const year = sourceYear(s);
  const invalid = validateSource(s).some((i) => i.severity === 'error');
  const title = s.mode === 'free' ? s.free?.text || s.originalText || 'Свободная запись' : sourceTitle(s);
  return `
    <div class="card source-card ${selected ? 'selected' : ''} ${invalid ? 'invalid' : ''}" data-source-id="${esc(s.id)}">
      <div class="card-head">
        <label class="check"><input type="checkbox" data-action="toggle-select" data-id="${esc(s.id)}" ${selected ? 'checked' : ''} title="Выбрать для общей ссылки"> </label>
        <div class="card-main">
          <div class="card-title" title="${esc(title)}">${esc(title)}</div>
          <div class="card-meta">
            <span class="tag">${esc(s.mode === 'free' ? 'Свободная запись' : def.shortLabel)}</span>
            ${authors ? `<span class="muted">${esc(authors)}</span>` : ''}
            ${year ? `<span class="muted">${esc(year)}</span>` : ''}
            ${s.marked ? `<span class="tag mark">Отмечен</span>` : ''}
            <span class="tag mentions" title="Число упоминаний">${mentions} ${mentions === 1 ? 'упоминание' : mentions >= 2 && mentions <= 4 ? 'упоминания' : 'упоминаний'}</span>
          </div>
        </div>
        <button class="icon-btn star ${fav ? 'active' : ''}" data-action="toggle-favorite" data-id="${esc(s.id)}" title="${fav ? 'Убрать из избранного (данные документа сохранятся)' : 'Сохранить копию в избранное'}">${fav ? '★' : '☆'}</button>
      </div>
      <div class="card-actions">
        <button class="btn small primary" data-action="cite-source" data-id="${esc(s.id)}" title="Вставить ссылку на этот источник в позицию курсора">Вставить ссылку</button>
        <button class="btn small" data-action="edit-source" data-id="${esc(s.id)}">Изменить</button>
        <button class="btn small ${s.marked ? 'active' : ''}" data-action="toggle-mark" data-id="${esc(s.id)}" title="Отметить для режима «процитированные плюс отмеченные»">${s.marked ? 'Снять отметку' : 'Отметить'}</button>
        ${mentions > 0 ? `
          <button class="btn small" data-action="goto-mention" data-source-id="${esc(s.id)}" data-dir="prev" title="Предыдущее упоминание">‹</button>
          <button class="btn small" data-action="goto-mention" data-source-id="${esc(s.id)}" data-dir="next" title="Следующее упоминание">›</button>
          <button class="btn small" data-action="goto-list" data-source-id="${esc(s.id)}" title="Перейти к записи в списке литературы">К списку</button>` : ''}
        ${!isCited && mentions === 0 ? `<button class="btn small danger" data-action="delete-source" data-id="${esc(s.id)}" title="Удалить неиспользуемую карточку">Удалить</button>` : ''}
      </div>
      ${s.fields?.doi || s.fields?.edn ? `<div class="card-ids muted">${s.fields.doi ? `DOI: ${esc(s.fields.doi)}` : ''}${s.fields.doi && s.fields.edn ? ' · ' : ''}${s.fields.edn ? `EDN: ${esc(s.fields.edn)}` : ''}</div>` : ''}
    </div>`;
}

export function renderFavoritesList(app: App): string {
  const st = app.state;
  const favs = app.favorites.list().filter((f) => sourceMatchesQuery(f.source, st.libraryQuery) && (!st.filterType || f.source.type === st.filterType));
  if (!app.favorites.list().length) {
    return `<div class="empty-state">
      <div class="empty-title">Избранное пусто</div>
      <div class="muted">Звезда сохраняет независимую копию карточки в локальное хранилище плагина. В документ эти данные не попадают. Использование избранного создаёт новую независимую карточку.</div>
    </div>`;
  }
  if (!favs.length) return `<div class="empty-state">Ничего не найдено.</div>`;
  return `<div class="source-list">${favs
    .map((f) => {
      const fav = f.source;
      const title = fav.mode === 'free' ? fav.free?.text || fav.originalText || 'Свободная запись' : sourceTitle(fav);
      return `
      <div class="card source-card" data-favorite-id="${esc(f.id)}">
        <div class="card-head">
          <div class="card-main">
            <div class="card-title" title="${esc(title)}">${esc(title)}</div>
            <div class="card-meta">
              <span class="tag">${esc(fav.mode === 'free' ? 'Свободная' : getTypeDef(fav.type).shortLabel)}</span>
              ${formatAuthorsShort(fav.fields?.authors, 3) ? `<span class="muted">${esc(formatAuthorsShort(fav.fields?.authors, 3))}</span>` : ''}
              ${sourceYear(fav) ? `<span class="muted">${esc(sourceYear(fav))}</span>` : ''}
            </div>
          </div>
          <button class="icon-btn star active" data-action="remove-favorite" data-fav-id="${esc(f.id)}" title="Убрать из избранного (документ не изменится)">★</button>
        </div>
        <div class="card-actions">
          <button class="btn small primary" data-action="cite-favorite" data-fav-id="${esc(f.id)}">Вставить в документ</button>
          <button class="btn small" data-action="edit-favorite" data-fav-id="${esc(f.id)}">Изменить</button>
        </div>
      </div>`;
    })
    .join('')}</div>`;
}

export function renderSourceEditorModal(app: App): string {
  const ed = app.state.sourceEditor;
  if (!ed) return '';
  const src = ed.source;
  const def = getTypeDef(src.type);
  const allowed = new Set(def.fields);
  const hidden = Object.keys(src.fields || {}).filter(
    (k) => !allowed.has(k) && k !== 'language' && src.fields[k] !== undefined && src.fields[k] !== '' && FIELD_DEFS[k],
  );
  const renderField = (key: string): string => {
    const fdef = FIELD_DEFS[key];
    if (!fdef) return '';
    const val = src.fields?.[key];
    const inputId = `f_${key}`;
    if (AUTHOR_ARRAY_FIELDS.has(key)) {
      return `<label class="field"><span>${esc(fdef.label)}</span><textarea id="${inputId}" name="f_${key}" rows="2" placeholder="${esc(fdef.placeholder || 'Фамилия И. О.; организация')}">${esc(formatAuthorsInput(val as never))}</textarea></label>`;
    }
    if (DATE_FIELDS.has(key)) {
      const dv = typeof val === 'string' ? /^\d{4}-\d{2}-\d{2}/.test(val) ? val.slice(0, 10) : '' : '';
      return `<label class="field"><span>${esc(fdef.label)}</span><input id="${inputId}" name="f_${key}" type="date" value="${esc(dv)}"></label>`;
    }
    if (fdef.kind === 'textarea') {
      return `<label class="field"><span>${esc(fdef.label)}</span><textarea id="${inputId}" name="f_${key}" rows="2" placeholder="${esc(fdef.placeholder || '')}">${esc(typeof val === 'string' ? val : '')}</textarea></label>`;
    }
    return `<label class="field"><span>${esc(fdef.label)}</span><input id="${inputId}" name="f_${key}" type="text" value="${esc(typeof val === 'string' ? val : '')}" placeholder="${esc(fdef.placeholder || '')}"></label>`;
  };
  const hiddenFields = Object.keys(src.fields || {}).filter(
    (k) => !allowed.has(k) && k !== 'language' && src.fields[k] !== undefined && src.fields[k] !== '' && !Array.isArray(src.fields[k]) && typeof src.fields[k] === 'string' && FIELD_DEFS[k],
  );
  const errors = validateSource(src).filter((i) => i.severity === 'error');
  return `
    <div class="modal-backdrop">
      <div class="modal wide" role="dialog" aria-label="Карточка источника">
        <div class="modal-head">
          <strong>${ed.mode === 'new' ? 'Новый источник' : 'Редактирование источника'}</strong>
          <button class="icon-btn" data-action="close-modal" title="Закрыть">✕</button>
        </div>
        <div class="modal-body">
          ${ed.hiddenWarning?.length ? `<div class="warning-box">При смене типа скрыты непустые поля (значения сохранены): ${esc(ed.hiddenWarning.map((k) => FIELD_DEFS[k]?.label || k).join(', '))}.</div>` : ''}
          ${errors.length ? `<div class="error-box">${esc(errors.map((e) => e.message).join(' '))}</div>` : ''}
          <div class="form-grid">
            <label class="field"><span>Тип источника</span>
              <select data-action="source-type-change" id="source-type-select">
                ${SOURCE_TYPES.map((t) => `<option value="${t.id}" ${src.type === t.id ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
              </select>
            </label>
            <label class="field"><span>Режим</span>
              <select id="source-mode-select" data-action="source-mode-change">
                <option value="structured" ${src.mode === 'structured' ? 'selected' : ''}>Структурированная карточка</option>
                <option value="free" ${src.mode === 'free' ? 'selected' : ''}>Свободная запись («как есть»)</option>
              </select>
            </label>
          </div>
          ${src.mode === 'free' ? `
            <label class="field"><span>Текст свободной записи (выводится без старого номера)</span>
              <textarea id="free-text-input" rows="4">${esc(src.free?.text || src.originalText || '')}</textarea>
            </label>
            <div class="muted small-text">Смена стиля не изменит этот текст. При ручном разборе ID источника и оригинал сохранятся.</div>
          ` : `
            <div class="form-grid two-col">
              ${def.fields.map(renderField).join('')}
            </div>
            ${hiddenFields.length ? `<details class="hidden-fields"><summary>Скрытые поля типа (${hiddenFields.length}) — сохранены в карточке</summary><div class="form-grid two-col">${hiddenFields.map(renderField).join('')}</div></details>` : ''}
          `}
          ${src.originalText ? `<details class="original-text"><summary>Исходный текст</summary><pre>${esc(src.originalText)}</pre></details>` : ''}
          ${ed.candidateId ? `<div class="muted small-text">Редактирование кандидата импорта. Изменения применятся к кандидату; сохранить его можно кнопкой ниже.</div>` : ''}
        </div>
        <div class="modal-foot">
          <button class="btn" data-action="close-modal">Отмена</button>
          ${ed.mode === 'new' && !ed.candidateId && src.mode === 'structured' ? `<button class="btn" data-action="save-source-free" title="Сохранить введённый текст без требования заглавия">Сохранить как есть</button>` : ''}
          <button class="btn primary" data-action="${ed.candidateId ? 'save-candidate-edit' : ed.favoriteId ? 'save-favorite-edit' : 'save-source'}" data-save-mode="library">${ed.candidateId ? 'Применить к кандидату' : 'Сохранить'}</button>
          ${!ed.candidateId && !ed.favoriteId ? `<button class="btn primary" data-action="save-source-and-cite" data-save-mode="cite">Сохранить и вставить ссылку</button>` : ''}
        </div>
      </div>
    </div>`;
}

export function readSourceFormFromDom(formRoot: ParentNode, existing: Source): Source {
  const typeSel = formRoot.querySelector('#source-type-select') as HTMLSelectElement | null;
  const modeSel = formRoot.querySelector('#source-mode-select') as HTMLSelectElement | null;
  const type = (typeSel?.value || existing.type) as SourceType;
  const mode = (modeSel?.value || existing.mode) as 'structured' | 'free';
  const fields: Source['fields'] = JSON.parse(JSON.stringify(existing.fields || {}));
  formRoot.querySelectorAll('[name^="f_"]').forEach((el) => {
    const input = el as HTMLInputElement | HTMLTextAreaElement;
    const key = input.name.slice(2);
    if (AUTHOR_ARRAY_FIELDS.has(key)) {
      fields[key] = parseAuthorsInput(input.value);
    } else if (DATE_FIELDS.has(key)) {
      fields[key] = input.value || '';
    } else {
      fields[key] = input.value;
    }
  });
  let free = existing.free;
  const freeTa = formRoot.querySelector('#free-text-input') as HTMLTextAreaElement | null;
  if (mode === 'free') {
    const text = (freeTa?.value || '').trim();
    free = { ...(existing.free || {}), text };
    if (!existing.originalText) existing.originalText = text;
  }
  return {
    ...existing,
    type,
    mode,
    fields,
    ...(mode === 'free' ? { free } : {}),
    updatedAt: new Date().toISOString(),
  };
}

export function renderPersonalDataActions(): string {
  return '';
}

export function rerenderFavoritesBackup(favorites: FavoritesStore): string {
  return JSON.stringify(favorites.exportBackup());
}

/** Преобразует импортированный из файла Source в кандидата для проверки/подтверждения. */
export function sourceToCandidate(source: Source): Candidate {
  const fields = JSON.parse(JSON.stringify(source.fields || {})) as Source['fields'];
  const original = source.originalText || source.free?.text || sourceTitle(source);
  return {
    id: `file-${Math.random().toString(36).slice(2, 10)}`,
    raw: original,
    originalText: original,
    boundaries: { start: 0, end: original.length },
    type: source.type,
    mode: source.mode,
    fields,
    ...(source.free ? { free: JSON.parse(JSON.stringify(source.free)) } : {}),
    uncertainFields: [],
    warnings: [],
    identifiers: {
      ...(typeof fields.doi === 'string' ? { doi: fields.doi } : {}),
      ...(typeof fields.url === 'string' ? { url: fields.url } : {}),
      ...(typeof fields.edn === 'string' ? { edn: fields.edn } : {}),
    },
    sourceKindGuess: source.mode === 'free' ? 'free' : 'gost',
    confidence: source.mode === 'free' ? 'low' : 'high',
  };
}

export function parseFileTextAsCandidates(text: string): Candidate[] {
  // Для простого текстового импорта: использовать общий разбор.
  return parseBatch(text);
}

export function makeFreeDraft(text: string): Source {
  return makeFreeSource({ text, originalText: text });
}

export { FIELD_DEFS, getTypeDef, parseAuthorsInput, validateSource };
