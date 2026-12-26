import type { App } from '../app/app';
import type { Source, SourceType } from '../document/model';
import { SOURCE_TYPES, getTypeDef } from '../library/types';
import {
  DEFAULT_PARAGRAPH_FORMAT,
  cloneProfile,
  type Profile,
  type TemplateField,
  type TypeTemplate,
} from '../styles/profile';
import { defaultTemplateForType, hasSpecialTemplate } from '../styles/render';
import { esc, renderRunsHtml } from './dom';

const SPECIAL_TEMPLATE_TYPES: SourceType[] = [
  'softwareCertificate',
  'databaseCertificate',
  'patent',
  'utilityModel',
  'industrialDesign',
  'gostStandard',
  'isoStandard',
  'otherStandard',
  'law',
  'decree',
  'order',
  'technicalDocumentation',
  'dissertation',
  'dissertationAbstract',
  'researchReport',
  'software',
  'repository',
  'dataset',
  'webpage',
  'electronicDocument',
  'preprint',
];

export function verificationLabel(p: Profile): string {
  return p.verification === 'experimental' ? 'экспериментальный' : 'проверенный';
}

export function abbreviationsToText(map?: Record<string, string>): string {
  if (!map) return '';
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

export function parseAbbreviationsText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return out;
}

export function renderStylesView(app: App): string {
  if (app.state.styleEditing && app.state.styleDraft) return renderStyleBuilder(app, app.state.styleDraft);
  const state = app.snapshot?.state;
  if (!state) return '';
  const active = app.getEffectiveProfile();
  const choice = app.state.styleChoice;
  const candidate = choice ? choice.profile : active;
  const previewSource = app.getStylePreviewSource(app.state.stylePreviewSourceId);
  const previewOrder = app.buildPreviewOrder(candidate, previewSource);
  const citation = app.buildPreviewCitation(candidate, previewSource);
  const bibEntries = previewSource && previewOrder ? app.buildPreviewBibliography(candidate, previewOrder) : [];
  const allProfiles = app.getAllProfiles();
  const mode = choice ? choice.mode : state.styleSnapshot.mode;
  const currentMode = state.styleSnapshot.mode;
  return `
    <div class="view-section">
      <div class="section-title">Оформление и стили</div>
      <div class="card style-active-card">
        <div class="row gap-4 wrap">
          <strong>${esc(active.name)}</strong>
          <span class="tag ${active.verification === 'experimental' ? 'warn' : 'ok'}">${esc(verificationLabel(active))}</span>
          <span class="tag">${esc(active.mode === 'extended' ? 'расширенный режим' : 'строгий режим')}</span>
          <span class="muted small-text">${esc(active.cslLocale || 'ru-RU')}</span>
        </div>
        <div class="muted small-text">${esc(active.description)}</div>
        ${active.verificationNote ? `<div class="warning-box small">${esc(active.verificationNote)}</div>` : ''}
        <div class="muted small-text">Лицензия: ${esc(active.license || '—')} · Авторство: ${esc(active.attribution || '—')}</div>
        ${active.sources?.length ? `<div class="muted small-text">Источники: ${active.sources.map((s) => `<span title="${esc(s)}">${esc(s.length > 60 ? `${s.slice(0, 57)}…` : s)}</span>`).join(' · ')}</div>` : ''}
      </div>

      <div class="card">
        <div class="section-title small">Выбор стиля и режим</div>
        <div class="form-grid two-col">
          <label class="field"><span>Профиль</span>
            <select id="style-select-profile" data-action="style-select-profile">
              ${allProfiles.map((p) => `<option value="${esc(p.id)}" ${candidate.id === p.id ? 'selected' : ''}>${esc(p.name)}${p.builtin ? '' : ' (личный/импорт)'}</option>`).join('')}
            </select>
          </label>
          <label class="field"><span>Режим</span>
            <select id="style-select-mode" data-action="style-select-mode">
              <option value="strict" ${mode === 'strict' ? 'selected' : ''}>Строгий (правила исходного CSL)</option>
              <option value="extended" ${mode === 'extended' ? 'selected' : ''}>Расширенный (дополнения и переопределения)</option>
            </select>
          </label>
        </div>
        <label class="check-line"><input type="checkbox" id="style-transfer-overrides" data-action="style-transfer-toggle" ${choice?.transferOverrides ? 'checked' : ''}> Перенести совместимые переопределения при смене стиля (иначе сбросить)</label>
        <div class="muted small-text">Режим сохраняется в DOCX. В строгом режиме действуют правила исходного CSL; переопределения и дополнения не применяются, но сохраняются в профиле.</div>
        ${choice ? `<div class="warning-box">Предпросмотр нового стиля. Документ ещё не изменён.</div>` : ''}
        <div class="row gap-4 wrap">
          ${choice ? `<button class="btn primary" data-action="style-apply-choice">Применить стиль ко всему документу</button>
          <button class="btn" data-action="style-cancel-choice">Отменить выбор</button>` : `<button class="btn primary" data-action="style-apply-mode" ${mode !== currentMode ? '' : 'disabled'}>Сохранить режим</button>`}
          <button class="btn" data-action="style-open-builder">Конструктор стилей…</button>
          <button class="btn" data-action="style-import">Загрузить CSL или профиль…</button>
          <button class="btn" data-action="style-restore-base">Восстановить базовый профиль</button>
        </div>
        ${app.state.styleMessage ? `<div class="info-box">${esc(app.state.styleMessage)}</div>` : ''}
      </div>

      <div class="card preview-card">
        <div class="row gap-4 wrap">
          <div class="section-title small">Предпросмотр</div>
          <select id="style-preview-type" data-action="style-preview-source">
            <option value="">Пример по типу…</option>
            ${SOURCE_TYPES.map((t) => `<option value="type:${t.id}" ${app.state.stylePreviewSourceId === `type:${t.id}` ? 'selected' : ''}>Пример: ${esc(t.shortLabel)}</option>`).join('')}
            ${state.sources.map((s) => `<option value="${esc(s.id)}" ${app.state.stylePreviewSourceId === s.id ? 'selected' : ''}>${esc(s.mode === 'free' ? s.free?.text?.slice(0, 40) || s.id : s.fields.title?.slice(0, 40) || s.id)}</option>`).join('')}
          </select>
        </div>
        ${previewSource ? `
          <div class="preview-label muted small-text">Числовая ссылка:</div>
          <div class="preview-line citation-preview">${previewCitationsHtml(app, candidate, citation)}</div>
          <div class="preview-label muted small-text">Описание в списке литературы:</div>
          <div class="preview-bib">${bibEntries.map((runs) => `<div class="preview-bib-entry">${renderRunsHtml(runs)}</div>`).join('')}</div>
          <div class="muted small-text">Тип: ${esc(getTypeDef(previewSource.type).label)}${previewSource.mode === 'free' ? ' · свободная запись (внутренний текст не меняется)' : ''}</div>
        ` : `<div class="muted small-text">Выберите пример по типу или карточку из библиотеки.</div>`}
      </div>
    </div>`;
}

function previewCitationsHtml(app: App, profile: Profile, citation: unknown): string {
  if (!citation) return '<span class="muted">—</span>';
  return renderRunsHtml(citation as never);
}

function renderStyleBuilder(app: App, draft: Profile): string {
  const selectedType = app.state.styleTemplateType;
  const template = draft.overrides?.typeTemplates?.[selectedType];
  const fieldIndex = app.state.styleFieldIndex;
  const field = template?.fields[fieldIndex];
  const previewSource = app.getStylePreviewSource(app.state.stylePreviewSourceId);
  const previewOrder = app.buildPreviewOrder(draft, previewSource);
  const citation = app.buildPreviewCitation(draft, previewSource);
  const bibEntries = previewSource && previewOrder ? app.buildPreviewBibliography(draft, previewOrder) : [];
  const def = getTypeDef(selectedType);
  const availableFields = Array.from(new Set([...def.fields, 'note', 'subtitle'])) as string[];
  const para = draft.paragraph || DEFAULT_PARAGRAPH_FORMAT;
  const cf = draft.citationFormat;
  const ov = draft.overrides || {};
  return `
    <div class="view-section builder">
      <div class="row gap-4 wrap">
        <button class="btn small" data-action="style-builder-close">← К стилям</button>
        <strong>${esc(draft.name)}</strong>
        <span class="tag ${draft.builtin ? '' : 'ok'}">${draft.builtin ? 'базовый (изменения в копии)' : 'личный/импортированный'}</span>
        <span class="tag ${draft.verification === 'experimental' ? 'warn' : 'ok'}">${esc(verificationLabel(draft))}</span>
      </div>
      ${app.state.styleMessage ? `<div class="info-box">${esc(app.state.styleMessage)}</div>` : ''}
      <div class="row gap-4 wrap">
        <button class="btn small" data-action="style-builder-copy">Копировать стиль</button>
        <button class="btn small primary" data-action="style-builder-save-personal">Сохранить личный профиль</button>
        <button class="btn small primary" data-action="style-builder-apply">Применить к документу</button>
        <button class="btn small" data-action="style-builder-export-json">Экспорт профиля JSON</button>
        <button class="btn small" data-action="style-builder-export-csl" ${draft.cslXml ? '' : 'disabled'}>Экспорт CSL отдельно</button>
        <button class="btn small" data-action="style-builder-import">Импорт CSL/профиля…</button>
        <button class="btn small" data-action="style-builder-reset">Сбросить к базовому</button>
      </div>
      <div class="muted small-text">Конструктор редактирует модель плагина без XML. Непереносимые правила исходного CSL (сложные макросы, условия, нестандартные сортировки) не редактируются здесь и сохраняются в исходном CSL; их изменение требует импорта нового CSL. Изменения шаблонов и дополнений действуют в расширенном режиме.</div>

      <div class="card preview-card">
        <div class="row gap-4 wrap">
          <div class="section-title small">Живой предпросмотр</div>
          <select id="style-preview-type" data-action="style-preview-source">
            <option value="">Пример по типу…</option>
            ${SOURCE_TYPES.map((t) => `<option value="type:${t.id}" ${app.state.stylePreviewSourceId === `type:${t.id}` ? 'selected' : ''}>Пример: ${esc(t.shortLabel)}</option>`).join('')}
            ${(app.snapshot?.state.sources || []).map((s) => `<option value="${esc(s.id)}" ${app.state.stylePreviewSourceId === s.id ? 'selected' : ''}>${esc(s.mode === 'free' ? s.free?.text?.slice(0, 40) || s.id : s.fields.title?.slice(0, 40) || s.id)}</option>`).join('')}
          </select>
          <label class="inline-field">Режим:
            <select data-style-field="mode">
              <option value="strict" ${(draft.mode || 'strict') === 'strict' ? 'selected' : ''}>строгий</option>
              <option value="extended" ${draft.mode === 'extended' ? 'selected' : ''}>расширенный</option>
            </select>
          </label>
        </div>
        ${previewSource ? `
          <div class="preview-label muted small-text">Ссылка:</div>
          <div class="preview-line citation-preview">${renderRunsHtml((citation || []) as never)}</div>
          <div class="preview-label muted small-text">Запись списка:</div>
          <div class="preview-bib">${bibEntries.map((r) => `<div class="preview-bib-entry">${renderRunsHtml(r)}</div>`).join('')}</div>
        ` : `<div class="muted small-text">Выберите пример для предпросмотра.</div>`}
      </div>

      <div class="card">
        <div class="section-title small">Шаблон описания по типу</div>
        <div class="row gap-4 wrap">
          <select data-style-field="templateType">
            ${SOURCE_TYPES.map((t) => `<option value="${t.id}" ${selectedType === t.id ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
          </select>
          ${template ? `<button class="btn small danger" data-action="style-template-remove">Удалить шаблон типа</button>` : `<button class="btn small primary" data-action="style-template-create">Создать шаблон для типа</button>`}
          <button class="btn small" data-action="style-template-default">Заполнить полями типа</button>
        </div>
        ${template ? `
          <div class="row gap-4 wrap">
            <label class="inline-field">Разделитель <input type="text" data-template-prop="separator" value="${esc(template.separator || '. ')}" size="6"></label>
            <label class="inline-field">Текст до <input type="text" data-template-prop="prefix" value="${esc(template.prefix || '')}"></label>
            <label class="inline-field">Текст после <input type="text" data-template-prop="suffix" value="${esc(template.suffix || '')}"></label>
          </div>
          <div class="template-editor">
            <div class="field-list">
              ${template.fields.map((f, idx) => `
                <div class="field-row ${fieldIndex === idx ? 'selected' : ''}" data-action="style-field-select" data-index="${idx}">
                  <span><strong>${esc(f.field)}</strong>${f.italic ? ' <i>курсив</i>' : ''}${f.prefix ? ` · «${esc(f.prefix)}»` : ''}</span>
                  <span class="row gap-2">
                    <button class="btn tiny" data-action="style-field-up" data-index="${idx}" title="Выше">↑</button>
                    <button class="btn tiny" data-action="style-field-down" data-index="${idx}" title="Ниже">↓</button>
                    <button class="btn tiny danger" data-action="style-field-remove" data-index="${idx}" title="Убрать поле">✕</button>
                  </span>
                </div>`).join('') || '<div class="muted small-text pad">Полей нет — добавьте поле ниже.</div>'}
            </div>
            <div class="field-editor">
              <div class="row gap-4 wrap">
                <select id="style-add-field-select">
                  ${availableFields.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('')}
                </select>
                <button class="btn small" data-action="style-field-add">Добавить поле</button>
              </div>
              ${field ? renderFieldEditor(app, field, template, idxOrZero(fieldIndex)) : '<div class="muted small-text pad">Выберите поле в списке слева для настройки.</div>'}
            </div>
          </div>
          <details class="muted small-text"><summary>JSON-модель шаблона (только просмотр)</summary><pre>${esc(JSON.stringify(template, null, 2))}</pre></details>
        ` : `<div class="muted small-text">Для этого типа используется исходный CSL-стиль. Создайте шаблон, чтобы задать порядок полей, курсив, разделители и условное скрытие пустых полей без XML.</div>`}
      </div>

      <div class="card">
        <div class="section-title small">Расширения и сокращения</div>
        <div class="row gap-4 wrap">
          <label class="check-line"><input type="checkbox" data-override-check="includeDoi" ${ov.includeDoi ? 'checked' : ''}> Выводить DOI (если стиль его не выводит)</label>
          <label class="check-line"><input type="checkbox" data-override-check="includeEdn" ${ov.includeEdn ? 'checked' : ''}> Выводить EDN</label>
          <label class="inline-field">Авторов не более <input type="number" min="1" max="20" data-override-number="maxAuthors" value="${esc(ov.maxAuthors ?? 3)}" style="width:64px"></label>
          <label class="check-line"><input type="checkbox" data-override-check="initials" ${ov.initials !== false ? 'checked' : ''}> Инициалы в шаблонах</label>
        </div>
        <details class="special-templates" open>
          <summary>Специальные шаблоны российских типов</summary>
          <div class="checks-grid">
            ${SPECIAL_TEMPLATE_TYPES.filter((t) => hasSpecialTemplate(t)).map((t) => `<label class="check-line"><input type="checkbox" data-special-template="${t}" ${ov.specialTemplates?.[t] ? 'checked' : ''}> ${esc(getTypeDef(t).shortLabel)}</label>`).join('')}
          </div>
        </details>
        <div class="form-grid two-col">
          <label class="field"><span>Сокращения (строка «ключ=значение»)</span><textarea rows="3" data-style-field="abbreviations" placeholder="Вестник науки=Вестн. науки">${esc(abbreviationsToText(ov.abbreviations))}</textarea></label>
          <label class="field"><span>Языковые варианты окончания авторов</span>
            <div class="row gap-4">
              <input type="text" data-lang-variant="ru" value="${esc(ov.languageVariants?.ru?.etAl || 'и др.')}" title="Русский вариант">
              <input type="text" data-lang-variant="en" value="${esc(ov.languageVariants?.en?.etAl || 'et al.')}" title="Английский вариант">
            </div>
          </label>
        </div>
      </div>

      <div class="card">
        <div class="section-title small">Числовая ссылка</div>
        <div class="form-grid three-col">
          <label class="field"><span>Открывающая скобка</span><input type="text" data-cf-field="openBracket" value="${esc(cf.openBracket)}"></label>
          <label class="field"><span>Закрывающая скобка</span><input type="text" data-cf-field="closeBracket" value="${esc(cf.closeBracket)}"></label>
          <label class="field"><span>Разделитель</span><input type="text" data-cf-field="separator" value="${esc(cf.separator)}"></label>
          <label class="field"><span>Разделитель уточнений</span><input type="text" data-cf-field="locatorSeparator" value="${esc(cf.locatorSeparator)}"></label>
          <label class="field"><span>Тире диапазона</span><input type="text" data-cf-field="rangeDelimiter" value="${esc(cf.rangeDelimiter)}"></label>
          <label class="field"><span>Порог диапазона</span><input type="number" min="2" max="20" data-cf-number="rangeThreshold" value="${esc(cf.rangeThreshold)}"></label>
          <label class="field"><span>Префикс группы</span><input type="text" data-cf-field="prefix" value="${esc(cf.prefix || '')}"></label>
          <label class="field"><span>Суффикс группы</span><input type="text" data-cf-field="suffix" value="${esc(cf.suffix || '')}"></label>
          <label class="field"><span>Разделитель номера и уточнения</span><input type="text" data-cf-field="locatorDelimiter" value="${esc(cf.locatorDelimiter)}"></label>
        </div>
        <div class="row gap-4 wrap">
          <label class="check-line"><input type="checkbox" data-cf-check="sortInsideGroup" ${cf.sortInsideGroup ? 'checked' : ''}> Сортировать внутри группы</label>
          <label class="check-line"><input type="checkbox" data-cf-check="superscript" ${cf.superscript ? 'checked' : ''}> Надстрочные ссылки</label>
        </div>
        <details><summary>Локализация сокращений уточнений</summary>
          <div class="form-grid three-col">
            ${['page', 'chapter', 'section', 'volume', 'paragraph', 'note', 'line', 'figure', 'table', 'part'].map((key) => `<label class="field"><span>${esc(key)}</span><input type="text" data-locator-label="${key}" value="${esc((cf.locatorLabels as Record<string, string>)[key] || '')}"></label>`).join('')}
          </div>
        </details>
      </div>

      <div class="card">
        <div class="section-title small">Формат абзацев списка</div>
        <div class="form-grid three-col">
          <label class="field"><span>Шрифт</span><input type="text" data-style-field="paragraph.fontFamily" value="${esc(para.fontFamily || '')}"></label>
          <label class="field"><span>Размер, пт</span><input type="number" step="0.5" data-style-number="paragraph.fontSizePt" value="${esc(para.fontSizePt ?? 14)}"></label>
          <label class="field"><span>Междустрочный интервал</span><input type="number" step="0.1" data-style-number="paragraph.lineSpacing" value="${esc(para.lineSpacing ?? 1.5)}"></label>
          <label class="field"><span>Интервал до, пт</span><input type="number" step="1" data-style-number="paragraph.spaceBeforePt" value="${esc(para.spaceBeforePt ?? 0)}"></label>
          <label class="field"><span>Интервал после, пт</span><input type="number" step="1" data-style-number="paragraph.spaceAfterPt" value="${esc(para.spaceAfterPt ?? 0)}"></label>
          <label class="field"><span>Отступ слева, пт</span><input type="number" step="1" data-style-number="paragraph.leftIndentPt" value="${esc(para.leftIndentPt ?? 0)}"></label>
          <label class="field"><span>Висячий отступ, пт</span><input type="number" step="1" data-style-number="paragraph.hangingIndentPt" value="${esc(para.hangingIndentPt ?? 0)}"></label>
          <label class="field"><span>Выравнивание</span>
            <select data-style-field="paragraph.alignment">
              ${(['left', 'justify', 'center', 'right'] as const).map((a) => `<option value="${a}" ${(para.alignment || 'justify') === a ? 'selected' : ''}>${({ left: 'По левому краю', justify: 'По ширине', center: 'По центру', right: 'По правому краю' } as Record<string, string>)[a]}</option>`).join('')}
            </select>
          </label>
          <label class="field"><span>Вид номера</span>
            <select data-style-field="paragraph.numbering">
              ${(['auto', 'dot', 'bracket', 'number', 'none'] as const).map((n) => `<option value="${n}" ${(para.numbering || 'auto') === n ? 'selected' : ''}>${({ auto: 'Как в стиле', dot: '1.', bracket: '[1]', number: '1', none: 'Без номера' } as Record<string, string>)[n]}</option>`).join('')}
            </select>
          </label>
        </div>
      </div>
    </div>`;
}

function idxOrZero(i: number): number {
  return Number.isFinite(i) && i >= 0 ? i : 0;
}

function renderFieldEditor(app: App, field: TemplateField, template: TypeTemplate, index: number): string {
  const available = Array.from(
    new Set([...getTypeDef((template.type === 'default' ? 'journalArticle' : template.type) as SourceType).fields, 'note', 'subtitle', 'year', 'title', 'authors', 'containerTitle', 'volume', 'issue', 'pages', 'doi']),
  );
  return `
    <div class="field-editor-form">
      <div class="muted small-text">Поле: <strong>${esc(field.field)}</strong> (#${index + 1})</div>
      <div class="form-grid two-col">
        <label class="field"><span>Метка перед значением</span><input type="text" data-field-prop="label" value="${esc(field.label || '')}"></label>
        <label class="field"><span>Префикс</span><input type="text" data-field-prop="prefix" value="${esc(field.prefix || '')}"></label>
        <label class="field"><span>Суффикс</span><input type="text" data-field-prop="suffix" value="${esc(field.suffix || '')}"></label>
        <label class="field"><span>Показывать только если поле непустое</span>
          <select data-field-prop="onlyIf">
            <option value="">— всегда —</option>
            ${['authors', 'title', 'containerTitle', 'bookTitle', 'year', 'volume', 'issue', 'pages', 'doi', 'url', 'edition'].map((f) => `<option value="${f}" ${field.onlyIf === f ? 'selected' : ''}>${f}</option>`).join('')}
          </select>
        </label>
        <label class="field"><span>Авторов не более</span><input type="number" data-field-number="maxAuthors" min="1" max="20" value="${esc(field.maxAuthors ?? '')}" placeholder="по профилю"></label>
        <div class="row gap-4 wrap">
          <label class="check-line"><input type="checkbox" data-field-check="italic" ${field.italic ? 'checked' : ''}> Курсив</label>
          <label class="check-line"><input type="checkbox" data-field-check="bold" ${field.bold ? 'checked' : ''}> Полужирный</label>
          <label class="check-line"><input type="checkbox" data-field-check="initials" ${field.initials ? 'checked' : ''}> Инициалы</label>
          <label class="check-line"><input type="checkbox" data-field-check="abbreviate" ${field.abbreviate ? 'checked' : ''}> Сокращения</label>
        </div>
      </div>
    </div>`;
}

export function createPreviewSource(type: SourceType): Source {
  const def = getTypeDef(type);
  const fields: Source['fields'] = {
    title: 'Пример заглавия для предпросмотра',
    authors: [
      { family: 'Иванов', given: 'Иван Иванович' },
      { family: 'Петров', given: 'Пётр Петрович' },
      { family: 'Сидоров', given: 'Сергей Сергеевич' },
      { family: 'Кузнецов', given: 'Алексей Алексеевич' },
    ],
    language: 'ru',
    year: '2024',
    publisher: 'Наука',
    publisherPlace: 'Москва',
    containerTitle: 'Вестник науки',
    volume: '12',
    issue: '3',
    pages: '45-67',
    doi: '10.1000/example.1',
    edn: 'EXAMPL01',
    url: 'https://example.org/source',
    accessed: '2026-12-26',
    edition: '2-е изд.',
    extent: '320 с.',
  };
  if (def.fields.includes('designation')) {
    fields.designation = def.id === 'isoStandard' ? 'ISO 9001:2015' : 'ГОСТ Р 7.0.100–2018';
  }
  if (type === 'softwareCertificate' || type === 'databaseCertificate') {
    fields.objectKind = type === 'softwareCertificate' ? 'Программа для ЭВМ' : 'База данных';
    fields.country = 'Российская Федерация';
    fields.certificateNumber = '2026611766';
    fields.filingDate = '2026-01-14';
    fields.publicationDate = '2026-01-22';
    fields.applicant = [{ literal: 'ООО «Ромашка»' }];
    fields.rightsholder = [{ literal: 'ООО «Ромашка»' }];
    delete fields.containerTitle;
    delete fields.volume;
    delete fields.issue;
    delete fields.pages;
  }
  if (type === 'patent' || type === 'utilityModel' || type === 'industrialDesign') {
    fields.country = 'Российская Федерация';
    fields.patentNumber = '2801234';
    fields.patentKind = type === 'utilityModel' ? 'полезная модель' : type === 'industrialDesign' ? 'промышленный образец' : 'изобретение';
    fields.filingDate = '2021-02-03';
    fields.publicationDate = '2023-03-10';
    fields.applicant = [{ literal: 'ООО «Ромашка»' }];
  }
  if (type === 'dissertation' || type === 'dissertationAbstract') {
    fields.degree = 'кандидат технических наук';
    fields.specialty = '05.13.01';
    fields.organization = 'МГУ';
    fields.city = 'Москва';
    fields.extent = '150 с.';
  }
  if (type === 'researchReport') {
    fields.organization = 'Институт прикладной математики';
    fields.supervisor = [{ family: 'Сидоров', given: 'Сергей Сергеевич' }];
    fields.regNumber = 'АААА-Б21-1';
    fields.stage = '1';
  }
  if (type === 'software' || type === 'repository' || type === 'dataset') {
    fields.developer = [{ literal: 'Открытый исходный код' }];
    fields.version = '1.0.0';
    fields.releaseDate = '2026-12-26';
    delete fields.containerTitle;
  }
  if (type === 'preprint') {
    fields.archive = 'arXiv';
    fields.arxiv = '1706.03762';
    fields.archiveId = '1706.03762';
  }
  return {
    id: `preview-${type}`,
    type,
    mode: 'structured',
    fields,
  };
}

export function createDefaultDraftTemplate(type: SourceType, profile: Profile): TypeTemplate {
  return defaultTemplateForType(type, profile);
}

export function ensurePreviewProfile(profile: Profile): Profile {
  return cloneProfile(profile);
}
