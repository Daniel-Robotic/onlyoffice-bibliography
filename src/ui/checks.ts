import type { App } from '../app/app';
import { esc, statusLabelRu } from './dom';
import type { Finding } from '../document/model';

export function renderChecksView(app: App): string {
  const ch = app.state.checks;
  const report = ch?.report || null;
  const snapshot = app.snapshot;
  const targets = app.getOnlineTargets();
  return `
    <div class="view-section">
      <div class="row gap-4 wrap">
        <button class="btn primary" data-action="checks-run">Проверить библиографию</button>
        <button class="btn" data-action="checks-online-open" ${targets.length ? '' : 'disabled'} title="Проверка DOI и URL только по отдельной команде">Проверить DOI/URL онлайн…</button>
        <span class="muted small-text">Локальная проверка не использует сеть.</span>
      </div>
      ${snapshot?.readOnly ? `<div class="error-box">Документ доступен только для чтения: обнаружены дублирующиеся или повреждённые данные плагина.</div>` : ''}
      ${report ? `
        <div class="counts-grid">
          <div class="count-card"><div class="count-num">${report.counts.sources}</div><div class="muted">источников</div></div>
          <div class="count-card"><div class="count-num">${report.counts.groups}</div><div class="muted">групп ссылок</div></div>
          <div class="count-card"><div class="count-num">${report.counts.mentions}</div><div class="muted">упоминаний</div></div>
          <div class="count-card error"><div class="count-num">${report.counts.errors}</div><div class="muted">ошибок</div></div>
          <div class="count-card warning"><div class="count-num">${report.counts.warnings}</div><div class="muted">предупреждений</div></div>
          <div class="count-card info"><div class="count-num">${report.counts.info}</div><div class="muted">сведений</div></div>
        </div>
        ${report.counts.ignored ? `<div class="muted small-text">Скрыто предупреждений: ${report.counts.ignored}. Они вернутся при изменении соответствующих данных.</div>` : ''}
        ${(['error', 'warning', 'info'] as const).map((sev) => renderFindingGroup(app, report.findings, sev)).join('')}
      ` : `<div class="empty-state"><div class="muted">Нажмите «Проверить библиографию», чтобы построить отчёт: ошибки связей и нумерации, пропуски полей, возможные дубли, свободные и ручные записи, неиспользуемые источники.</div></div>`}
      ${ch ? renderOnlineBlock(app, ch) : ''}
    </div>`;
}

function renderFindingGroup(app: App, findings: Finding[], sev: 'error' | 'warning' | 'info'): string {
  const list = findings.filter((f) => f.severity === sev);
  if (!list.length) return '';
  const title = sev === 'error' ? 'Ошибки' : sev === 'warning' ? 'Предупреждения' : 'Сведения';
  return `<div class="findings-group ${sev}">
    <div class="section-title">${title} <span class="badge">${list.length}</span></div>
    ${list
      .map((f) => {
        const realIndex = app.state.checks?.report?.findings.indexOf(f) ?? -1;
        const canGoto = Boolean(f.sourceId || f.citationId || f.groupTag);
        return `<div class="finding-row ${sev}">
          <div class="finding-message">${esc(f.message)}</div>
          <div class="finding-actions">
            ${canGoto ? `<button class="btn small" data-action="finding-goto" data-index="${realIndex}">Перейти</button>` : ''}
            ${sev === 'warning' ? `<button class="btn small" data-action="finding-ignore" data-index="${realIndex}" title="Скрыть это предупреждение до изменения данных">Игнорировать</button>` : ''}
          </div>
        </div>`;
      })
      .join('')}
  </div>`;
}

function renderOnlineBlock(app: App, ch: NonNullable<App['state']['checks']>): string {
  if (ch.onlineStage === 'idle') return '';
  const targets = app.getOnlineTargets();
  if (ch.onlineStage === 'confirm') {
    return `<div class="online-box">
      <div class="section-title">Сетевая проверка DOI и URL</div>
      <div class="muted small-text">Будут выполнены только перечисленные ниже запросы. Текст рукописи и библиографические описания не отправляются. Источники не удаляются при сетевой ошибке.</div>
      <ul class="address-list">
        ${targets.map((t) => `<li><div>${esc(t.label)}</div><div class="muted small-text">${esc(t.addresses.join(' · '))}</div></li>`).join('')}
      </ul>
      <div class="row gap-4">
        <button class="btn primary" data-action="checks-online-run">Запросить перечисленные адреса</button>
        <button class="btn" data-action="checks-online-cancel">Отмена</button>
      </div>
    </div>`;
  }
  if (ch.onlineStage === 'running') {
    return `<div class="online-box"><div class="section-title">Сетевая проверка…</div><div class="progress-bar"><div class="progress-fill" style="width:${ch.onlineProgress || 0}%"></div></div><div class="row gap-4"><button class="btn small" data-action="checks-online-cancel">Остановить</button><span class="muted small-text">${ch.onlineDone || 0} / ${ch.onlineTotal || targets.length}</span></div></div>`;
  }
  const results = ch.onlineResults || [];
  return `<div class="online-box">
    <div class="section-title">Результаты сетевой проверки</div>
    ${results.length ? results
      .map((r) => `<div class="online-result"><span class="tag ${r.status === 'ok' ? 'ok' : r.status === 'not_found' ? 'warn' : ''}">${esc(statusLabelRu(r.status))}</span> <span>${esc(r.label)}</span>${r.message ? `<div class="muted small-text">${esc(r.message)}</div>` : ''}</div>`)
      .join('') : `<div class="muted">Проверка не дала результатов.</div>`}
    <div class="muted small-text">Сетевые ошибки и тайм-ауты не означают неверность записи; источники не удалены.</div>
    <button class="btn small" data-action="checks-online-close">Закрыть результаты</button>
  </div>`;
}
