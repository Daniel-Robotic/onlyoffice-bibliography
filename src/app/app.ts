import { cloneState, createEmptySource, generateId } from '../document/defaults';
import type {
  BibliographyState,
  Citation,
  CitationItem,
  DocumentState,
  LocatorType,
  ParagraphFormat,
  Snapshot,
  Source,
  SourceType,
  WritePlan,
  WriteResult,
} from '../document/model';
import { applyPlan as applyPlanCore } from '../onlyoffice/write';
import { encode } from '../document/codec';
import { UnsupportedSchemaVersionError } from '../document/codec';
import {
  buildSnapshotFromRaw,
  readSnapshot,
} from '../onlyoffice/document';
import { installOnlyOfficeBridge, callEditorCommand, type PluginLike } from '../onlyoffice/pluginBridge';
import type { WriteBackend } from '../onlyoffice/bridge';
import {
  focusEditor,
  getCursorContext,
  getSelectedText,
  hasCursorPosition,
  moveCursorToGroup,
  moveCursorToList,
  registerContextMenu,
} from '../onlyoffice/commands';
import {
  FavoritesStore,
  type FavoriteRecord,
} from '../library/favorites';
import {
  LocalProfilesStore,
  exportPersonalBackup,
  importPersonalBackup,
} from '../library/personal';
import {
  applyParsedFields,
  analyzeTypeChange,
  cloneSource,
  formatAuthorsShort,
  getTypeDef,
  makeFreeSource,
  makeStructuredSource,
  normalizeArxivId,
  normalizeDoi,
  sourceMatchesQuery,
  sourceTitle,
  sourceYear,
  validateSource,
} from '../library/types';
import {
  candidatesToSources,
  candidateToSource,
  parseBatch,
  type Candidate,
} from '../import/parse';
import { enrich } from '../import/providers';
import {
  detectFormatFromFilename,
  exportSources,
  importSources,
  type ExchangeFormat,
} from '../import/files';
import { ImportSession, type DuplicateDecision, type EnrichmentProgress } from '../import/session';
import { formatGroup } from '../citations/groups';
import { resolveOrder } from '../citations/order';
import {
  planEditCitationGroup,
  planFromState,
  planInsertCitationFromState,
  planInsertCitationGroup,
  planStateMutation,
  planUpdate,
} from '../citations/update';
import { getDefaultBundledProfile, getBundledProfile, BUNDLED_PROFILES } from '../styles/profiles';
import {
  cloneProfile,
  type Profile,
  type TextRun,
} from '../styles/profile';
import { renderBibliography, runsToText } from '../styles/render';
import { exportProfileBundle, exportProfileCsl, importProfileBundle, parseCslStyle } from '../styles/csl';
import { defaultTemplateForType } from '../styles/render';
import { diagnoseReport, setWarningIgnored } from '../checks/local';
import { previewMigration, type MigrationPreview } from '../conversion/migrate';
import { planPlainCopy } from '../conversion/plain';
import {
  readSourceFormFromDom,
  renderDocumentSources,
  renderFavoritesList,
  renderLibraryFilters,
  renderSourceEditorModal,
  renderTopEntryBar,
  sourceToCandidate,
} from '../ui/library';
import {
  renderCitationEditor,
  renderCitationsSummary,
  renderListPanel,
  renderQuickSearch,
} from '../ui/cite';
import { renderImportModal } from '../ui/import';
import { renderStylesView, createPreviewSource } from '../ui/styles';
import { renderChecksView } from '../ui/checks';
import {
  downloadTextFile,
  esc,
  pickTextFile,
  debounce,
} from '../ui/dom';

export interface QuickStagedItem {
  kind: 'source' | 'favorite';
  id: string;
  title: string;
  locatorType: LocatorType;
  locator: string;
  prefix?: string;
  suffix?: string;
}

export interface SourceEditorState {
  mode: 'new' | 'edit';
  source: Source;
  candidateId?: string;
  favoriteId?: string;
  hiddenWarning?: string[];
}

export interface ImportDraftState {
  step: 'input' | 'review';
  text: string;
  session: ImportSession | null;
  progress?: EnrichmentProgress | null;
  enriching?: boolean;
  mode: 'library' | 'libraryAndCite' | 'free';
  saveAsIs: Record<string, boolean>;
  duplicateDecisions: Record<string, { decision: DuplicateDecision | ''; targetId?: string }>;
  unresolvedIds?: string[];
  message?: string;
  fileNote?: string;
}

export interface StyleChoiceState {
  profile: Profile;
  mode: 'strict' | 'extended';
  transferOverrides: boolean;
}

export interface ChecksState {
  report: ReturnType<typeof diagnoseReport> | null;
  onlineStage: 'idle' | 'confirm' | 'running' | 'done';
  onlineResults?: { label: string; status: string; message?: string }[];
  onlineProgress?: number;
  onlineDone?: number;
  onlineTotal?: number;
}

export interface MigrationDraftState {
  text: string;
  preview: MigrationPreview | null;
  confirmedCopy: boolean;
  message?: string;
}

export interface ConfirmState {
  message: string;
  confirmLabel?: string;
}

export interface AppState {
  view: 'library' | 'styles' | 'checks' | 'more';
  mainTab: 'document' | 'favorites';
  topInput: string;
  libraryQuery: string;
  filterType: string;
  filterUsage: 'all' | 'cited' | 'uncited';
  selectedSourceIds: string[];
  sourceEditor: SourceEditorState | null;
  quickSearch: { query: string; highlight: number; staged: QuickStagedItem[] } | null;
  citationEditor: { citationId: string; items: CitationItem[] } | null;
  listPanelOpen: boolean;
  importDraft: ImportDraftState | null;
  checks: ChecksState | null;
  styleEditing: boolean;
  styleDraft: Profile | null;
  styleChoice: StyleChoiceState | null;
  styleTemplateType: SourceType;
  styleFieldIndex: number;
  stylePreviewSourceId: string;
  styleMessage: string;
  migrationDraft: MigrationDraftState | null;
  plainOpen: boolean;
  plainConfirmed: boolean;
  plainMessage: string;
  confirmDialog: ConfirmState | null;
  toast: { message: string; tone: 'info' | 'error' | 'success' } | null;
  documentDirty: boolean;
  fatalMessage: string | null;
  busy: boolean;
  moreMessage: string;
  lastImportNote: string;
}

function initialState(): AppState {
  return {
    view: 'library',
    mainTab: 'document',
    topInput: '',
    libraryQuery: '',
    filterType: '',
    filterUsage: 'all',
    selectedSourceIds: [],
    sourceEditor: null,
    quickSearch: null,
    citationEditor: null,
    listPanelOpen: false,
    importDraft: null,
    checks: null,
    styleEditing: false,
    styleDraft: null,
    styleChoice: null,
    styleTemplateType: 'journalArticle',
    styleFieldIndex: 0,
    stylePreviewSourceId: '',
    styleMessage: '',
    migrationDraft: null,
    plainOpen: false,
    plainConfirmed: false,
    plainMessage: '',
    confirmDialog: null,
    toast: null,
    documentDirty: false,
    fatalMessage: null,
    busy: false,
    moreMessage: '',
    lastImportNote: '',
  };
}

export class App {
  readonly state: AppState = initialState();
  snapshot: Snapshot | null = null;
  order: ReturnType<typeof resolveOrder> | null = null;
  favorites: FavoritesStore;
  profiles: LocalProfilesStore;
  bridge: WriteBackend;
  private root: HTMLElement;
  private plugin: PluginLike;
  private pendingConfirm: (() => void | Promise<void>) | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private enrichAbort: AbortController | null = null;
  private onlineAbort: AbortController | null = null;
  private dirtyRefresh = false;
  private ignoreDirtyUntil = 0;
  private mentionCursor: Record<string, number> = {};
  private lastImportRollback: { beforeState: DocumentState; insertedCitationId?: string } | null = null;
  private scheduleRender = debounce(() => this.render(), 300);

  constructor(plugin: PluginLike) {
    this.plugin = plugin;
    this.root = document.getElementById('app') as HTMLElement;
    this.bridge = installOnlyOfficeBridge(plugin);
    this.favorites = new FavoritesStore(window.localStorage);
    this.profiles = new LocalProfilesStore(window.localStorage);
    this.state.stylePreviewSourceId = 'type:journalArticle';
  }

  async init(): Promise<void> {
    registerContextMenu(this);
    this.root.addEventListener('click', (e) => this.onClick(e));
    this.root.addEventListener('input', (e) => this.onInput(e));
    this.root.addEventListener('change', (e) => this.onChange(e));
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    // Не перерисовываем панель по focus: если перерисовка происходит между mousedown и click,
    // кнопка исчезает из DOM и клик теряется (ссылка «не вставляется»). Актуальное состояние
    // перечитывается в начале действий вставки/обновления, а при внешнем изменении ревизии
    // applyPlan вернёт REVISION_MISMATCH и обновит панель.
    await this.refresh();
    this.applyTheme();
  }

  private applyTheme(): void {
    try {
      const theme = (this.plugin as any).theme || ((this.plugin as any).info && (this.plugin as any).info.theme);
      const isDark = theme && (theme.type === 'dark' || theme.name === 'theme-dark' || theme.ha === 'dark');
      document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    } catch {
      document.documentElement.dataset.theme = 'light';
    }
  }

  showToast(message: string, tone: 'info' | 'error' | 'success' = 'info'): void {
    this.state.toast = { message, tone };
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.state.toast = null;
      this.render();
    }, 6000);
    this.render();
  }

  noteExternalDocumentChange(): void {
    if (this.state.busy || Date.now() < this.ignoreDirtyUntil) return;
    if (!this.state.documentDirty) {
      this.state.documentDirty = true;
      if (!this.dirtyRefresh) {
        this.dirtyRefresh = true;
        setTimeout(() => {
          this.dirtyRefresh = false;
          this.render();
        }, 150);
      }
    }
  }

  async refresh(): Promise<void> {
    if (this.state.busy) return;
    this.state.busy = true;
    try {
      const snap = await readSnapshot();
      this.setSnapshot(snap);
      this.state.fatalMessage = null;
      this.state.documentDirty = false;
      this.ignoreDirtyUntil = Date.now() + 800;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (e instanceof UnsupportedSchemaVersionError || /версия схемы|schema/i.test(msg)) {
        this.state.fatalMessage = `${msg} Запись в документ запрещена; данные не перезаписываются.`;
      } else {
        this.state.fatalMessage = `Не удалось прочитать состояние документа: ${msg}`;
      }
      this.snapshot = null;
      this.order = null;
    } finally {
      this.state.busy = false;
    }
    this.render();
  }

  private setSnapshot(snap: Snapshot | null): void {
    this.snapshot = snap;
    this.order = snap ? resolveOrder(snap) : null;
  }

  // ---------- Профили, превью ----------

  getEffectiveProfile(): Profile {
    const st = this.snapshot?.state.styleSnapshot;
    if (!st) return cloneProfile(getDefaultBundledProfile());
    const p = cloneProfile(st.profile);
    p.mode = st.mode;
    return p;
  }

  getAllProfiles(): Profile[] {
    const map = new Map<string, Profile>();
    for (const p of BUNDLED_PROFILES) map.set(p.id, cloneProfile(p));
    for (const p of this.profiles.list()) map.set(p.id, p);
    if (this.snapshot) {
      const active = this.snapshot.state.styleSnapshot.profile;
      if (active && !map.has(active.id)) map.set(active.id, cloneProfile(active));
      else if (active && this.snapshot.state.styleSnapshot.profile.id === active.id) {
        // активный профиль мог быть изменён пользователем под тем же id
        map.set(active.id, cloneProfile(active));
      }
    }
    if (this.state.styleEditing && this.state.styleDraft) {
      map.set(this.state.styleDraft.id, cloneProfile(this.state.styleDraft));
    }
    if (this.state.styleChoice) {
      map.set(this.state.styleChoice.profile.id, cloneProfile(this.state.styleChoice.profile));
    }
    return Array.from(map.values());
  }

  getStylePreviewSource(id?: string): Source | null {
    const key = id ?? this.state.stylePreviewSourceId;
    if (key.startsWith('type:')) {
      const t = key.slice(5) as SourceType;
      return createPreviewSource(t);
    }
    if (this.snapshot) {
      const found = this.snapshot.state.sources.find((s) => s.id === key);
      if (found) return cloneSource(found);
    }
    if (!key) return createPreviewSource('journalArticle');
    return createPreviewSource(this.state.styleTemplateType || 'journalArticle');
  }

  private normalizePreviewProfile(profile: Profile): Profile {
    const p = cloneProfile(profile);
    p.mode = p.mode || 'strict';
    return p;
  }

  buildPreviewOrder(profile: Profile, source: Source | null): ReturnType<typeof resolveOrder> | null {
    if (!source) return null;
    void profile;
    const sourcesById: Record<string, Source> = { [source.id]: source };
    return {
      order: [source.id],
      numbers: { [source.id]: 1 },
      sourcesById,
      citedIds: [source.id],
      firstMentionIds: [source.id],
      includedIds: [source.id],
    };
  }

  buildPreviewCitation(profile: Profile, source: Source | null): TextRun[] {
    const order = this.buildPreviewOrder(profile, source);
    if (!source || !order) return [];
    return formatGroup(
      { id: 'preview', items: [{ sourceId: source.id }] },
      order,
      this.normalizePreviewProfile(profile),
    );
  }

  buildPreviewBibliography(profile: Profile, order: ReturnType<typeof resolveOrder>): TextRun[][] {
    return renderBibliography(order, this.normalizePreviewProfile(profile));
  }

  // ---------- Запись ----------

  private async buildInsertPlan(snap: Snapshot, nextState: DocumentState, citationId: string): Promise<WritePlan> {
    const ordered = [...snap.orderedGroupIds];
    let inserted = false;
    try {
      const ctx = await getCursorContext();
      const cursorIdx = ctx.paragraphIndex;
      if (cursorIdx !== null) {
        let insertAt = ordered.length;
        if (ctx.insideInline && ctx.citationId) {
          // Вставка идёт перед существующей ссылкой в том же абзаце — ставим новую группу
          // на её место в порядке документа, чтобы номера соответствовали видимому порядку.
          const curPos = ordered.indexOf(ctx.citationId);
          if (curPos >= 0) insertAt = curPos;
        } else if (ctx.insideInline) {
          insertAt = ordered.length;
        }
        for (let i = 0; i < ordered.length && insertAt === ordered.length; i++) {
          const g = snap.groups.find((x) => x.citationId === ordered[i]);
          if (g && g.paragraphIndex !== undefined && g.paragraphIndex > cursorIdx) {
            insertAt = i;
            break;
          }
        }
        ordered.splice(insertAt, 0, citationId);
        inserted = true;
      }
    } catch {
      inserted = false;
    }
    if (!inserted) ordered.push(citationId);
    return planInsertCitationFromState(snap, nextState, citationId, { orderedGroupIds: ordered });
  }

  private async applyPlan(plan: WritePlan, opts: { focus?: boolean; after?: () => void } = {}): Promise<WriteResult | null> {
    if (this.state.fatalMessage) {
      this.showToast(this.state.fatalMessage, 'error');
      return null;
    }
    this.state.busy = true;
    this.render();
    let res: WriteResult;
    try {
      res = await applyPlanCore(plan, this.bridge);
    } catch (e) {
      res = {
        ok: false,
        code: 'WRITE_FAILED',
        wrote: false,
        message: e instanceof Error ? e.message : String(e),
      };
    }
    this.state.busy = false;
    if (res.ok) {
      this.state.fatalMessage = null;
      if (res.snapshot) this.setSnapshot(res.snapshot);
      this.state.documentDirty = false;
      this.ignoreDirtyUntil = Date.now() + 1200;
      opts.after?.();
      this.render();
      if (opts.focus) await focusEditor();
      return res;
    }
    if (res.code === 'REVISION_MISMATCH' || res.code === 'DOCUMENT_MISMATCH') {
      this.showToast(res.message || 'Состояние документа изменилось. Обновите панель и повторите действие.', 'error');
      await this.refresh();
      return res;
    }
    if (res.rolledBack || res.code === 'ROLLED_BACK') {
      this.showToast(res.message || 'Запись отменена редактором, изменения не применены.', 'error');
      await this.refresh();
      return res;
    }
    if (res.recoveryRequired || res.code === 'RECOVERY_REQUIRED' || res.code === 'VERIFY_FAILED') {
      this.state.fatalMessage =
        `${res.message || 'Сбой записи.'} Дальнейшие изменения заблокированы. Не сохраняйте документ поверх резервной копии; восстановите его из сохранённой копии DOCX.`;
      this.showToast('Сбой записи: дальнейшие изменения заблокированы до восстановления из копии.', 'error');
      await this.refresh();
      this.state.fatalMessage =
        `${res.message || 'Сбой записи.'} Дальнейшие изменения заблокированы. Восстановите документ из сохранённой резервной копии DOCX.`;
      this.render();
      return res;
    }
    this.showToast(res.message || 'Не удалось выполнить запись.', 'error');
    this.render();
    return res;
  }

  private requireSnapshot(): Snapshot | null {
    if (!this.snapshot) {
      this.showToast(this.state.fatalMessage || 'Нет данных документа. Откройте документ DOCX.', 'error');
      return null;
    }
    if (this.snapshot.readOnly) {
      this.showToast('Документ доступен только для чтения: обнаружены дублирующиеся данные плагина.', 'error');
      return null;
    }
    return this.snapshot;
  }

  private askConfirm(message: string, action: () => void | Promise<void>, confirmLabel = 'Подтвердить'): void {
    this.pendingConfirm = action;
    this.state.confirmDialog = { message, confirmLabel };
    this.render();
  }

  private async checkCursorOrWarn(): Promise<boolean> {
    const ok = await hasCursorPosition();
    if (!ok) {
      this.showToast('Место вставки потеряно. Установите курсор в нужное место документа и повторите вставку.', 'error');
      return false;
    }
    return true;
  }

  // ---------- Действия ----------

  private onClick(e: MouseEvent): void {
    const el = (e.target as Element | null)?.closest('[data-action]') as HTMLElement | null;
    if (!el) {
      const backdrop = (e.target as Element | null)?.classList.contains('modal-backdrop') ? (e.target as HTMLElement) : null;
      if (backdrop && this.state.confirmDialog) {
        this.state.confirmDialog = null;
        this.pendingConfirm = null;
        this.render();
      }
      return;
    }
    const tag = el.tagName;
    if (tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'INPUT') {
      return;
    }
    void this.handleAction(el.dataset.action || '', el, e).catch((err) => {
      this.showToast(err instanceof Error ? err.message : String(err), 'error');
    });
  }

  private onInput(e: Event): void {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target.matches('[data-bind]')) {
      const bind = target.dataset.bind;
      const value = (target as HTMLInputElement | HTMLTextAreaElement).value;
      if (bind === 'topInput') {
        this.state.topInput = value;
      } else if (bind === 'libraryQuery') {
        this.state.libraryQuery = value;
        this.render();
      } else if (bind === 'qsQuery') {
        if (this.state.quickSearch) {
          this.state.quickSearch.query = value;
          this.state.quickSearch.highlight = 0;
          this.render();
          const input = document.getElementById('qs-input') as HTMLInputElement | null;
          if (input) input.focus();
        }
      }
    }
    if (target.id === 'import-text' && this.state.importDraft) {
      this.state.importDraft.text = (target as HTMLTextAreaElement).value;
    }
    if (target.dataset.action === 'qs-locator' && this.state.quickSearch) {
      const idx = Number(target.dataset.index);
      const item = this.state.quickSearch.staged[idx];
      if (item) item.locator = (target as HTMLInputElement).value;
    }
    if (target.dataset.action && target.dataset.action.startsWith('ce-item-') && this.state.citationEditor) {
      const idx = Number(target.dataset.index);
      const item = this.state.citationEditor.items[idx];
      if (item) {
        const val = (target as HTMLInputElement).value;
        if (target.dataset.action === 'ce-item-locator') item.locator = val;
        else if (target.dataset.action === 'ce-item-prefix') item.prefix = val;
        else if (target.dataset.action === 'ce-item-suffix') item.suffix = val;
      }
    }
    if (target.id === 'migration-text' && this.state.migrationDraft) {
      this.state.migrationDraft.text = (target as HTMLTextAreaElement).value;
    }
    if (this.isStyleFieldElement(target)) {
      this.updateStyleDraftFromElement(target);
      this.scheduleRender();
    }
  }

  private onChange(e: Event): void {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target.matches('[data-bind]')) {
      const bind = target.dataset.bind;
      const value = (target as HTMLInputElement | HTMLSelectElement).value;
      if (bind === 'filterType') {
        this.state.filterType = value;
        this.render();
      } else if (bind === 'filterUsage') {
        this.state.filterUsage = value as typeof this.state.filterUsage;
        this.render();
      }
      return;
    }
    if (target.dataset.action) {
      const tag = target.tagName;
      const type = (target as HTMLInputElement).type;
      if (target.dataset.action === 'import-raw-input') {
        const id = target.dataset.id || '';
        const raw = (target as HTMLTextAreaElement).value;
        if (this.state.importDraft?.session && raw.trim()) {
          try {
            this.state.importDraft.session.reparseRaw(id, raw);
            this.state.importDraft.unresolvedIds = undefined;
            this.render();
          } catch (err) {
            this.state.importDraft.message = err instanceof Error ? err.message : String(err);
            this.render();
          }
        }
        return;
      }
      if (tag === 'SELECT' || tag === 'TEXTAREA' || type === 'checkbox' || type === 'radio') {
        void this.handleAction(target.dataset.action, target, e).catch((err) => {
          this.showToast(err instanceof Error ? err.message : String(err), 'error');
        });
        return;
      }
    }
    if (this.isStyleFieldElement(target)) {
      this.updateStyleDraftFromElement(target);
      this.render();
      return;
    }
    if (target.id === 'import-mode' && this.state.importDraft) {
      this.state.importDraft.mode = (target as HTMLSelectElement).value as ImportDraftState['mode'];
      this.render();
      return;
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      if (this.state.quickSearch) {
        e.preventDefault();
        this.state.quickSearch = null;
        this.render();
        return;
      }
      if (this.state.confirmDialog) {
        this.state.confirmDialog = null;
        this.pendingConfirm = null;
        this.render();
        return;
      }
      if (this.state.importDraft) {
        this.state.importDraft = null;
        this.render();
        return;
      }
      if (this.state.sourceEditor) {
        this.state.sourceEditor = null;
        this.render();
        return;
      }
      if (this.state.citationEditor) {
        this.state.citationEditor = null;
        this.render();
        return;
      }
      if (this.state.listPanelOpen) {
        this.state.listPanelOpen = false;
        this.render();
        return;
      }
      if (this.state.migrationDraft) {
        this.state.migrationDraft = null;
        this.render();
        return;
      }
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      void this.openQuickSearch();
      return;
    }
    if (!this.state.quickSearch) return;
    const qs = this.state.quickSearch;
    const results = this.getQuickResults();
    const active = document.activeElement as HTMLElement | null;
    const isLocator = active?.dataset?.action === 'qs-locator';
    if (e.key === 'ArrowDown' && !isLocator) {
      e.preventDefault();
      qs.highlight = results.length ? (qs.highlight + 1) % results.length : 0;
      this.render();
      const input = document.getElementById('qs-input') as HTMLInputElement | null;
      if (input) input.focus();
      return;
    }
    if (e.key === 'ArrowUp' && !isLocator) {
      e.preventDefault();
      qs.highlight = results.length ? (qs.highlight - 1 + results.length) % results.length : 0;
      this.render();
      const input = document.getElementById('qs-input') as HTMLInputElement | null;
      if (input) input.focus();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (isLocator) {
        void this.insertStagedCitation();
        return;
      }
      if (active?.id === 'qs-input') {
        if (qs.highlight >= 0 && results[qs.highlight]) {
          const r = results[qs.highlight];
          const already = qs.staged.some((s) => s.kind === r.kind && s.id === r.id);
          if (!already) {
            this.stageQuickResult(r.kind, r.id, r.title);
            const idx = qs.staged.length - 1;
            this.render();
            const loc = document.querySelector(`[data-action="qs-locator"][data-index="${idx}"]`) as HTMLInputElement | null;
            if (loc) loc.focus();
            return;
          }
        }
        if (qs.staged.length) {
          void this.insertStagedCitation();
        }
      }
    }
  }

  // ---------- Быстрый поиск ----------

  getQuickResults(): { kind: 'source' | 'favorite'; id: string; title: string; source: Source }[] {
    const qs = this.state.quickSearch;
    if (!qs) return [];
    const q = qs.query.trim();
    const out: { kind: 'source' | 'favorite'; id: string; title: string; source: Source }[] = [];
    for (const s of (this.snapshot?.state.sources || []).filter((x) => sourceMatchesQuery(x, q)).slice(0, 12)) {
      out.push({
        kind: 'source',
        id: s.id,
        title: s.mode === 'free' ? s.free?.text || s.originalText || 'Свободная запись' : sourceTitle(s),
        source: s,
      });
    }
    for (const f of this.favorites.list().filter((x) => sourceMatchesQuery(x.source, q)).slice(0, 8)) {
      out.push({
        kind: 'favorite',
        id: f.id,
        title: f.source.mode === 'free' ? f.source.free?.text || '' : sourceTitle(f.source),
        source: f.source,
      });
    }
    return out;
  }

  async openQuickSearch(): Promise<void> {
    await this.refresh();
    this.state.quickSearch = { query: '', highlight: 0, staged: [] };
    this.render();
    const input = document.getElementById('qs-input') as HTMLInputElement | null;
    if (input) {
      input.focus();
      input.select();
    }
  }

  private stageQuickResult(kind: 'source' | 'favorite', id: string, title: string): void {
    if (!this.state.quickSearch) return;
    if (this.state.quickSearch.staged.some((s) => s.kind === kind && s.id === id)) return;
    this.state.quickSearch.staged.push({
      kind,
      id,
      title,
      locatorType: 'page',
      locator: '',
    });
  }

  private async insertStagedCitation(): Promise<void> {
    const qs = this.state.quickSearch;
    if (!qs || !qs.staged.length) return;
    const snap = this.requireSnapshot();
    if (!snap) return;
    if (!(await this.checkCursorOrWarn())) return;
    const nextState = cloneState(snap.state);
    const items: CitationItem[] = [];
    for (const st of qs.staged) {
      if (st.kind === 'favorite') {
        const fav = this.favorites.list().find((f) => f.id === st.id);
        if (!fav) continue;
        const copy = FavoritesStore.copyToDocument(fav);
        if (nextState.sources.some((s) => s.id === copy.id)) copy.id = generateId('s');
        nextState.sources.push(copy);
        items.push({
          sourceId: copy.id,
          ...(st.locator ? { locator: st.locator, locatorType: st.locatorType } : {}),
        });
      } else {
        if (!nextState.sources.some((s) => s.id === st.id)) continue;
        items.push({
          sourceId: st.id,
          ...(st.locator ? { locator: st.locator, locatorType: st.locatorType } : {}),
        });
      }
    }
    if (!items.length) {
      this.showToast('Не выбрано ни одного источника.', 'error');
      return;
    }
    const citation: Citation = { id: generateId('g'), items };
    nextState.citations.push(citation);
    if (nextState.bibliography.manualOrder.length > 0) {
      for (const it of items) {
        if (!nextState.bibliography.manualOrder.includes(it.sourceId)) {
          nextState.bibliography.manualOrder.push(it.sourceId);
        }
      }
    }
    const plan = await this.buildInsertPlan(snap, nextState, citation.id);
    const res = await this.applyPlan(plan, { focus: true });
    if (res?.ok) {
      this.state.quickSearch = null;
      this.render();
    }
  }

  // ---------- Источники ----------

  openNewSourceEditor(): void {
    const src = createEmptySource('book', {}, generateId('s'));
    this.state.sourceEditor = { mode: 'new', source: src };
    this.render();
  }

  openSourceCard(id: string): void {
    const src = this.snapshot?.state.sources.find((s) => s.id === id);
    if (!src) {
      this.showToast('Карточка источника не найдена в библиотеке документа.', 'error');
      return;
    }
    this.state.sourceEditor = { mode: 'edit', source: cloneSource(src) };
    this.render();
  }

  private async recognizeTop(): Promise<void> {
    const text = this.state.topInput.trim();
    if (!text) {
      this.showToast('Введите DOI, URL или библиографическую запись.', 'info');
      return;
    }
    const candidates = parseBatch(text);
    if (!candidates.length) {
      this.showToast('Не удалось разобрать текст.', 'error');
      return;
    }
    const session = new ImportSession(text, candidates);
    this.state.importDraft = {
      step: 'review',
      text,
      session,
      mode: 'library',
      saveAsIs: {},
      duplicateDecisions: {},
      progress: null,
      enriching: false,
    };
    this.state.topInput = '';
    this.render();
    if (candidates.length === 1) await this.runImportEnrichment();
  }

  private async openImportInput(): Promise<void> {
    this.state.importDraft = {
      step: 'input',
      text: '',
      session: null,
      mode: 'library',
      saveAsIs: {},
      duplicateDecisions: {},
      progress: null,
      enriching: false,
    };
    this.render();
    const ta = document.getElementById('import-text') as HTMLTextAreaElement | null;
    if (ta) ta.focus();
  }

  private async parseImportInput(): Promise<void> {
    const draft = this.state.importDraft;
    if (!draft) return;
    const ta = document.getElementById('import-text') as HTMLTextAreaElement | null;
    const text = ta ? ta.value : draft.text;
    draft.text = text;
    const candidates = parseBatch(text);
    if (!candidates.length) {
      draft.message = 'Не найдено ни одной записи. Вставьте DOI, URL или библиографический текст.';
      this.render();
      return;
    }
    draft.session = new ImportSession(text, candidates);
    draft.step = 'review';
    draft.message = undefined;
    draft.unresolvedIds = undefined;
    draft.saveAsIs = {};
    draft.duplicateDecisions = {};
    this.render();
  }

  private async importFromFile(): Promise<void> {
    const picked = await pickTextFile('.bib,.bibtex,.ris,.json');
    if (!picked) return;
    const format = detectFormatFromFilename(picked.name);
    if (!format) {
      this.showToast('Поддерживаются файлы BibTeX (.bib), RIS (.ris) и CSL-JSON (.json).', 'error');
      return;
    }
    const imported = importSources(format, picked.text);
    if (!imported.sources.length) {
      this.showToast(imported.warnings[0] || 'В файле не найдено записей.', 'error');
      return;
    }
    const fullText = imported.sources.map((s) => s.originalText || sourceTitle(s)).join('\n\n');
    const candidates = imported.sources.map((s) => sourceToCandidate(s));
    let pos = 0;
    candidates.forEach((c, idx) => {
      const raw = imported.sources[idx].originalText || sourceTitle(imported.sources[idx]);
      c.raw = raw;
      c.originalText = raw;
      c.boundaries = { start: pos, end: pos + raw.length };
      pos += raw.length + 2;
    });
    const session = new ImportSession(fullText, candidates);
    this.state.importDraft = {
      step: 'review',
      text: fullText,
      session,
      mode: 'library',
      saveAsIs: {},
      duplicateDecisions: {},
      progress: null,
      enriching: false,
      fileNote: `Файл ${picked.name}: формат ${format}, записей ${candidates.length}. ${imported.warnings.join(' ')}`.trim(),
    };
    this.render();
  }

  private async runImportEnrichment(): Promise<void> {
    const draft = this.state.importDraft;
    if (!draft?.session || draft.enriching) return;
    draft.enriching = true;
    draft.progress = { total: draft.session.selectedIds().length, processed: 0, cancelled: false };
    draft.message = undefined;
    this.enrichAbort = new AbortController();
    this.render();
    try {
      const progress = await draft.session.enrichSelected(
        this.enrichAbort.signal,
        (p) => {
          if (this.state.importDraft) {
            this.state.importDraft.progress = p;
            this.state.importDraft.enriching = !p.cancelled && p.processed < p.total;
            this.render();
          }
        },
        { timeoutMs: 8000 },
      );
      draft.progress = progress;
      draft.enriching = !progress.cancelled && progress.processed < progress.total;
      this.enrichAbort = null;
      this.render();
    } catch (e) {
      draft.enriching = false;
      draft.message = e instanceof Error ? e.message : String(e);
      this.enrichAbort = null;
      this.render();
    }
  }

  private async saveImportSelection(): Promise<void> {
    const draft = this.state.importDraft;
    const snap = this.requireSnapshot();
    if (!draft?.session || !snap) return;
    if (draft.enriching) {
      draft.message = 'Дождитесь окончания получения метаданных или отмените запрос.';
      this.render();
      return;
    }
    const decisions: Record<string, DuplicateDecision> = {};
    const targets: Record<string, string> = {};
    for (const [cid, d] of Object.entries(draft.duplicateDecisions)) {
      if (d.decision) {
        decisions[cid] = d.decision;
        if (d.targetId) targets[cid] = d.targetId;
      }
    }
    // сохранение как есть: явные флаги переносим в сессию
    for (const c of draft.session.list()) {
      draft.session.setSavedAsFree(c.id, Boolean(draft.saveAsIs[c.id]) || draft.mode === 'free');
    }
    const result = draft.session.apply({
      state: snap.state,
      mode: draft.mode === 'free' ? 'library' : draft.mode,
      duplicateDecisions: decisions,
      mergeTargets: targets,
      allowUnresolvedDuplicates: false,
    });
    if (draft.mode === 'free') {
      // принудительно сохраняем как свободные: повторное применение с mode='free'
    }
    if (result.unresolvedDuplicateIds.length) {
      draft.unresolvedIds = result.unresolvedDuplicateIds;
      draft.message =
        'Есть неразрешённые дубликаты: выберите «объединить», «создать новую» или «пропустить» для каждой отмеченной записи.';
      this.render();
      return;
    }
    if (!result.addedSourceIds.length && !result.mergedSourceIds.length && !result.citationId) {
      draft.message = 'Нет выбранных записей для сохранения (все пропущены, отложены или уже обработаны).';
      this.render();
      return;
    }
    let nextState = draft.mode === 'free' ? this.forceFreeImportResult(snap.state, result, draft) : result.state;
    if (draft.mode === 'libraryAndCite' && result.citationId) {
      if (!(await this.checkCursorOrWarn())) return;
      const plan = await this.buildInsertPlan(snap, nextState, result.citationId);
      const applied = await this.applyPlan(plan, { focus: true });
      if (!applied?.ok) return;
      this.lastImportRollback = { beforeState: cloneState(snap.state), insertedCitationId: result.citationId };
    } else {
      const plan = planFromState(snap, nextState);
      const applied = await this.applyPlan(plan);
      if (!applied?.ok) return;
      this.lastImportRollback = { beforeState: cloneState(snap.state) };
    }
    this.state.importDraft = null;
    this.state.lastImportNote = `Импорт: добавлено ${result.addedSourceIds.length}, объединено ${result.mergedSourceIds.length}, пропущено ${result.skippedIds.length}, отложено ${result.deferredIds.length}.`;
    this.showToast('Импорт сохранён. При необходимости его можно отменить кнопкой «Отменить импорт».', 'success');
  }

  private forceFreeImportResult(state: DocumentState, result: ReturnType<ImportSession['apply']>, draft: ImportDraftState): DocumentState {
    // Пересобираем результат в свободные записи только для выбранных новых карточек.
    const next = cloneState(state);
    const session = draft.session!;
    const ids = new Set(result.addedSourceIds);
    for (const src of next.sources) {
      if (ids.has(src.id) && src.mode !== 'free') {
        const text = src.originalText || sourceTitle(src);
        const free = makeFreeSource({ text, originalText: src.originalText, id: src.id });
        free.fields.language = src.fields.language || 'ru';
        const idx = next.sources.findIndex((s) => s.id === src.id);
        if (idx >= 0) next.sources[idx] = free;
      }
    }
    void session;
    return next;
  }

  private async rollbackLastImport(): Promise<void> {
    const snap = this.requireSnapshot();
    const info = this.lastImportRollback;
    if (!snap || !info) return;
    const nextState = cloneState(info.beforeState);
    const plan = planFromState(snap, nextState);
    if (info.insertedCitationId) {
      const grp = snap.groups.find((g) => g.citationId === info.insertedCitationId);
      plan.groupWrites = plan.groupWrites.filter((g) => g.citationId !== info.insertedCitationId);
      plan.expectedGroupTexts = { ...(plan.expectedGroupTexts || {}) };
      delete plan.expectedGroupTexts[info.insertedCitationId];
      plan.groupsExpected = (plan.groupsExpected || []).filter((g) => g.citationId !== info.insertedCitationId);
      if (grp) {
        plan.groupWrites.push({
          kind: 'remove',
          citationId: info.insertedCitationId,
          internalId: grp.internalId,
          oldTag: grp.tag,
          occurrence: grp.occurrence,
        });
      }
    }
    const res = await this.applyPlan(plan);
    if (res?.ok) {
      this.lastImportRollback = null;
      this.state.lastImportNote = '';
      this.showToast('Импорт отменён, состояние библиотеки восстановлено.', 'success');
    }
  }

  // ---------- Ссылки и список ----------

  openCitationEditor(id: string): void {
    const cit = this.snapshot?.state.citations.find((c) => c.id === id);
    if (!cit) {
      this.showToast('Группа цитирования не найдена.', 'error');
      return;
    }
    this.state.citationEditor = { citationId: id, items: cit.items.map((i) => ({ ...i })) };
    this.render();
  }

  private async applyCitationEditorSave(): Promise<void> {
    const snap = this.requireSnapshot();
    const ed = this.state.citationEditor;
    if (!snap || !ed) return;
    if (!ed.items.length) {
      this.showToast('В ссылке нет элементов. Для удаления ссылки используйте кнопку «Удалить ссылку».', 'info');
      return;
    }
    const updated: Citation = { id: ed.citationId, items: ed.items.map((i) => ({ ...i })) };
    const plan = planEditCitationGroup(snap, ed.citationId, updated);
    const res = await this.applyPlan(plan);
    if (res?.ok) {
      this.state.citationEditor = null;
      this.render();
      this.showToast('Ссылка обновлена.', 'success');
    }
  }

  private async deleteCurrentCitation(): Promise<void> {
    const snap = this.requireSnapshot();
    const ed = this.state.citationEditor;
    if (!snap || !ed) return;
    const plan = planEditCitationGroup(snap, ed.citationId, null);
    const res = await this.applyPlan(plan);
    if (res?.ok) {
      this.state.citationEditor = null;
      this.render();
      this.showToast('Ссылка удалена из документа.', 'success');
    }
  }

  private async insertListAtCursor(): Promise<void> {
    const snap = this.requireSnapshot();
    if (!snap) return;
    const current = cloneState(snap.state);
    const bib = this.readListSettingsFromDom(current.bibliography);
    current.bibliography = bib;
    const plan = planFromState(snap, current, { createList: true });
    if (!(await this.checkCursorOrWarn())) return;
    const res = await this.applyPlan(plan, { focus: true });
    if (res?.ok) {
      this.state.listPanelOpen = false;
      this.render();
      this.showToast('Список литературы вставлен у курсора.', 'success');
    }
  }

  private async updateListWithSettings(opts: { move?: boolean } = {}): Promise<void> {
    const snap = this.requireSnapshot();
    if (!snap) return;
    const plan = planStateMutation(snap, (st) => {
      st.bibliography = this.readListSettingsFromDom(st.bibliography);
      if (st.bibliography.sortMode === 'manual') {
        const ord = resolveOrder({ ...snap, state: { ...st, revision: snap.revision } });
        st.bibliography.manualOrder = Array.from(new Set([...st.bibliography.manualOrder, ...ord.order]));
      }
    }, opts.move ? { moveList: true } : {});
    if (opts.move && !(await this.checkCursorOrWarn())) return;
    const res = await this.applyPlan(plan, { focus: opts.move === true });
    if (res?.ok) {
      this.state.listPanelOpen = false;
      this.render();
      this.showToast(opts.move ? 'Список перемещён к курсору.' : 'Список литературы обновлён.', 'success');
    }
  }

  private readListSettingsFromDom(current: BibliographyState): BibliographyState {
    const val = (id: string) => (document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null)?.value;
    const num = (id: string, fallback: number | undefined) => {
      const v = val(id);
      if (v === undefined || v === '') return fallback;
      const n = Number(v);
      return Number.isFinite(n) ? n : fallback;
    };
    const heading = val('list-heading');
    const include = val('list-include-mode');
    const sort = val('list-sort-mode');
    const grouping = val('list-language-grouping');
    const alignment = val('list-align');
    const numbering = val('list-numbering');
    const paragraph: ParagraphFormat = {
      ...current.paragraph,
      fontFamily: val('list-font') || current.paragraph.fontFamily,
      fontSizePt: num('list-font-size', current.paragraph.fontSizePt),
      lineSpacing: num('list-line-spacing', current.paragraph.lineSpacing),
      spaceBeforePt: num('list-space-before', current.paragraph.spaceBeforePt),
      spaceAfterPt: num('list-space-after', current.paragraph.spaceAfterPt),
      leftIndentPt: num('list-left-indent', current.paragraph.leftIndentPt),
      hangingIndentPt: num('list-hanging', current.paragraph.hangingIndentPt),
      alignment: (alignment || current.paragraph.alignment || 'justify') as ParagraphFormat['alignment'],
      numbering: (numbering || current.paragraph.numbering || 'auto') as ParagraphFormat['numbering'],
    };
    return {
      ...current,
      heading: heading !== undefined ? heading : current.heading,
      includeMode: (include || current.includeMode) as BibliographyState['includeMode'],
      sortMode: (sort || current.sortMode) as BibliographyState['sortMode'],
      languageGrouping: (grouping || current.languageGrouping) as BibliographyState['languageGrouping'],
      paragraph,
    };
  }

  async updateEverything(): Promise<void> {
    await this.refresh();
    const snap = this.requireSnapshot();
    if (!snap) return;
    const plan = planUpdate(snap);
    const res = await this.applyPlan(plan);
    if (res?.ok) {
      this.showToast('Ссылки и список литературы обновлены.', 'success');
    }
  }

  // ---------- Проверка ----------

  private async runLocalChecks(): Promise<void> {
    const snap = this.requireSnapshot();
    if (!snap) return;
    const report = diagnoseReport(snap);
    this.state.checks = {
      ...(this.state.checks || { onlineStage: 'idle' as const }),
      report,
      onlineStage: this.state.checks?.onlineStage || 'idle',
    };
    this.render();
  }

  getOnlineTargets(): { label: string; doi?: string; url?: string; addresses: string[] }[] {
    const sources = this.snapshot?.state.sources || [];
    const out: { label: string; doi?: string; url?: string; addresses: string[] }[] = [];
    const seen = new Set<string>();
    for (const s of sources) {
      const title = s.mode === 'free' ? s.free?.text?.slice(0, 60) || s.id : sourceTitle(s).slice(0, 80);
      const doi = normalizeDoi(String(s.fields.doi || ''));
      if (doi && !seen.has(`doi:${doi}`)) {
        seen.add(`doi:${doi}`);
        out.push({
          label: `${title} — DOI ${doi}`,
          doi,
          addresses: [
            `https://api.crossref.org/works/${encodeURIComponent(doi)}`,
            `https://api.datacite.org/dois/${encodeURIComponent(doi)}`,
          ],
        });
      }
      const url = String(s.fields.url || '').trim();
      if (url && /^https?:\/\//i.test(url) && !seen.has(`url:${url}`)) {
        seen.add(`url:${url}`);
        out.push({ label: `${title} — URL ${url}`, url, addresses: [url] });
      }
    }
    return out;
  }

  private async runOnlineChecks(): Promise<void> {
    const ch = this.state.checks;
    if (!ch) return;
    const targets = this.getOnlineTargets();
    if (!targets.length) {
      ch.onlineStage = 'confirm';
      this.render();
      return;
    }
    const controller = new AbortController();
    this.onlineAbort = controller;
    ch.onlineStage = 'running';
    ch.onlineResults = [];
    ch.onlineTotal = targets.length;
    ch.onlineDone = 0;
    ch.onlineProgress = 0;
    this.render();
    const results: { label: string; status: string; message?: string }[] = [];
    for (const target of targets) {
      if (controller.signal.aborted) break;
      let status = 'network';
      let message = '';
      try {
        const { checkOnline } = await import('../import/providers');
        const res = await checkOnline({ doi: target.doi, url: target.url }, controller.signal, { timeoutMs: 8000 });
        status = res.status;
        message = res.message || res.provider;
      } catch (e) {
        status = 'network';
        message = e instanceof Error ? e.message : String(e);
      }
      results.push({ label: target.label, status, message });
      ch.onlineResults = [...results];
      ch.onlineDone = results.length;
      ch.onlineProgress = Math.round((results.length / targets.length) * 100);
      this.render();
    }
    this.onlineAbort = null;
    ch.onlineStage = 'done';
    ch.onlineResults = results;
    this.render();
  }

  private async ignoreFinding(index: number): Promise<void> {
    const snap = this.requireSnapshot();
    const report = this.state.checks?.report;
    if (!snap || !report) return;
    const finding = report.findings[index];
    if (!finding || finding.severity !== 'warning') return;
    const updated = setWarningIgnored(snap.state, finding, true);
    const plan = planStateMutation(snap, (st) => {
      st.ignoredWarnings = updated.ignoredWarnings;
    });
    const res = await this.applyPlan(plan);
    if (res?.ok) {
      this.showToast('Предупреждение скрыто до изменения данных.', 'info');
      await this.runLocalChecks();
    }
  }

  // ---------- Миграция и публикационная копия ----------

  private async openMigration(): Promise<void> {
    await this.refresh();
    const snap = this.requireSnapshot();
    if (!snap) return;
    const selected = await getSelectedText();
    this.state.migrationDraft = { text: selected || '', preview: null, confirmedCopy: false };
    this.render();
  }

  private async parseMigration(): Promise<void> {
    const snap = this.requireSnapshot();
    const draft = this.state.migrationDraft;
    if (!snap || !draft) return;
    const ta = document.getElementById('migration-text') as HTMLTextAreaElement | null;
    if (ta) draft.text = ta.value;
    if (!draft.text.trim()) {
      draft.message = 'Выделите старый список в документе или вставьте его текст.';
      draft.preview = null;
      this.render();
      return;
    }
    const entries = parseBatch(draft.text);
    if (!entries.length) {
      draft.message = 'Не удалось выделить записи старого списка.';
      draft.preview = null;
      this.render();
      return;
    }
    draft.preview = previewMigration(snap, entries, { confirmedCopy: false });
    draft.message = undefined;
    this.render();
  }

  private async applyMigration(): Promise<void> {
    const snap = this.requireSnapshot();
    const draft = this.state.migrationDraft;
    if (!snap || !draft || !draft.preview?.plan) return;
    if (!draft.confirmedCopy) {
      draft.message = 'Подтвердите, что работаете в отдельной копии документа («Сохранить как»).';
      this.render();
      return;
    }
    const plan: WritePlan = {
      ...draft.preview.plan,
      guard: { ...draft.preview.plan.guard, confirmedCopy: true },
    };
    const res = await this.applyPlan(plan);
    if (res?.ok) {
      const message = 'Миграция выполнена: создан один управляемый список и обновлены ссылки.';
      this.state.migrationDraft = null;
      this.showToast(message, 'success');
    } else if (res) {
      draft.message = res.message || 'Миграция не выполнена; документ не изменён.';
      this.render();
    }
  }

  private async applyPlainCopy(): Promise<void> {
    const snap = this.requireSnapshot();
    if (!snap) return;
    if (!this.state.plainConfirmed) {
      this.state.plainMessage = 'Подтвердите, что вы сохранили отдельную копию через «Сохранить как» и работаете в ней.';
      this.render();
      return;
    }
    const plan = planPlainCopy(snap, { confirmedCopy: true });
    const res = await this.applyPlan(plan);
    if (res?.ok) {
      this.state.plainOpen = false;
      this.state.plainConfirmed = false;
      this.state.plainMessage = '';
      this.showToast('Публикационная копия подготовлена: служебные элементы заменены обычным текстом.', 'success');
    } else if (res) {
      this.state.plainMessage = res.message || 'Не удалось подготовить копию.';
      this.render();
    }
  }

  // ---------- Стили: обработка полей и действий ----------

  private isStyleFieldElement(el: HTMLElement): boolean {
    return Boolean(
      el.dataset.styleField ||
        el.dataset.styleNumber ||
        el.dataset.templateProp ||
        el.dataset.fieldProp ||
        el.dataset.fieldNumber ||
        el.dataset.fieldCheck ||
        el.dataset.overrideCheck ||
        el.dataset.overrideNumber ||
        el.dataset.specialTemplate ||
        el.dataset.langVariant ||
        el.dataset.cfField ||
        el.dataset.cfNumber ||
        el.dataset.cfCheck ||
        el.dataset.locatorLabel,
    );
  }

  private currentDraftTemplate(): { template: import('../styles/profile').TypeTemplate | undefined; draft: Profile } | null {
    const draft = this.state.styleDraft;
    if (!draft) return null;
    draft.overrides = draft.overrides || {};
    draft.overrides.typeTemplates = draft.overrides.typeTemplates || {};
    return { template: draft.overrides.typeTemplates[this.state.styleTemplateType], draft };
  }

  private updateStyleDraftFromElement(el: HTMLElement): void {
    const draft = this.state.styleDraft;
    if (!draft) return;
    draft.overrides = draft.overrides || {};
    draft.paragraph = draft.paragraph || {};
    draft.citationFormat = draft.citationFormat || (cloneProfile(getDefaultBundledProfile()).citationFormat);
    const input = el as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const value = input.value;
    const checked = (el as HTMLInputElement).checked;

    if (el.dataset.styleField) {
      const f = el.dataset.styleField;
      if (f === 'mode') {
        draft.mode = value === 'extended' ? 'extended' : 'strict';
        return;
      }
      if (f === 'templateType') {
        this.state.styleTemplateType = value as SourceType;
        this.state.styleFieldIndex = 0;
        return;
      }
      if (f === 'abbreviations') {
        draft.overrides.abbreviations = parseAbbreviationsText(value);
        return;
      }
      if (f.startsWith('paragraph.')) {
        const prop = f.slice('paragraph.'.length) as keyof ParagraphFormat;
        (draft.paragraph as unknown as Record<string, unknown>)[prop] = value;
        return;
      }
    }
    if (el.dataset.styleNumber) {
      const prop = el.dataset.styleNumber.replace('paragraph.', '') as keyof ParagraphFormat;
      const n = Number(value);
      if (Number.isFinite(n)) (draft.paragraph as unknown as Record<string, unknown>)[prop] = n;
      return;
    }
    if (el.dataset.templateProp) {
      const { template } = this.currentDraftTemplate() || {};
      if (template) {
        const prop = el.dataset.templateProp as 'separator' | 'prefix' | 'suffix';
        (template as unknown as Record<string, unknown>)[prop] = value;
      }
      return;
    }
    if (el.dataset.fieldProp || el.dataset.fieldNumber || el.dataset.fieldCheck) {
      const { template } = this.currentDraftTemplate() || {};
      const field = template?.fields?.[this.state.styleFieldIndex];
      if (!field) return;
      if (el.dataset.fieldProp) {
        const prop = el.dataset.fieldProp;
        const v = value.trim();
        if (prop === 'onlyIf') field.onlyIf = v || undefined;
        else if (prop === 'label') field.label = v || undefined;
        else if (prop === 'prefix') field.prefix = v || undefined;
        else if (prop === 'suffix') field.suffix = v || undefined;
      } else if (el.dataset.fieldNumber) {
        const n = Number(value);
        if (Number.isFinite(n) && n > 0) field.maxAuthors = n;
        else delete field.maxAuthors;
      } else if (el.dataset.fieldCheck) {
        const prop = el.dataset.fieldCheck as 'italic' | 'bold' | 'initials' | 'abbreviate';
        (field as unknown as Record<string, unknown>)[prop] = checked || undefined;
      }
      return;
    }
    if (el.dataset.overrideCheck) {
      const prop = el.dataset.overrideCheck;
      if (prop === 'includeDoi' || prop === 'includeEdn' || prop === 'initials') {
        (draft.overrides as unknown as Record<string, unknown>)[prop] = checked;
      }
      return;
    }
    if (el.dataset.overrideNumber) {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) draft.overrides.maxAuthors = Math.round(n);
      return;
    }
    if (el.dataset.specialTemplate) {
      draft.overrides.specialTemplates = draft.overrides.specialTemplates || {};
      draft.overrides.specialTemplates[el.dataset.specialTemplate as SourceType] = checked;
      return;
    }
    if (el.dataset.langVariant) {
      const lang = el.dataset.langVariant;
      draft.overrides.languageVariants = draft.overrides.languageVariants || {};
      draft.overrides.languageVariants[lang] = {
        ...(draft.overrides.languageVariants[lang] || {}),
        etAl: value.trim() || (lang === 'en' ? 'et al.' : 'и др.'),
      };
      return;
    }
    if (el.dataset.cfField) {
      const prop = el.dataset.cfField;
      (draft.citationFormat as unknown as Record<string, unknown>)[prop] = value;
      if (prop === 'separator' || prop === 'locatorSeparator' || prop === 'rangeDelimiter' || prop === 'openBracket' || prop === 'closeBracket') {
        draft.overrides.citationFormat = { ...(draft.overrides.citationFormat || {}), [prop]: value };
      }
      return;
    }
    if (el.dataset.cfNumber) {
      const n = Number(value);
      if (Number.isFinite(n)) {
        draft.citationFormat.rangeThreshold = Math.max(2, Math.round(n));
        draft.overrides.citationFormat = { ...(draft.overrides.citationFormat || {}), rangeThreshold: draft.citationFormat.rangeThreshold };
      }
      return;
    }
    if (el.dataset.cfCheck) {
      const prop = el.dataset.cfCheck as 'sortInsideGroup' | 'superscript';
      (draft.citationFormat as unknown as Record<string, unknown>)[prop] = checked;
      draft.overrides.citationFormat = { ...(draft.overrides.citationFormat || {}), [prop]: checked };
      return;
    }
    if (el.dataset.locatorLabel) {
      const key = el.dataset.locatorLabel as keyof typeof draft.citationFormat.locatorLabels;
      draft.citationFormat.locatorLabels = { ...draft.citationFormat.locatorLabels, [key]: value };
      draft.overrides.citationFormat = {
        ...(draft.overrides.citationFormat || {}),
        locatorLabels: { ...(draft.overrides.citationFormat?.locatorLabels || {}), [key]: value },
      };
    }
  }

  private async importStyleFile(source: 'styles' | 'builder'): Promise<void> {
    const picked = await pickTextFile('.csl,.xml,.json');
    if (!picked) return;
    const text = picked.text.trim();
    if (text.startsWith('<')) {
      const parsed = parseCslStyle(text, { fileName: picked.name });
      if (!parsed.ok) {
        this.state.styleMessage = `Стиль не загружен: ${parsed.error}. Действующий стиль и документ не изменены.`;
        this.render();
        return;
      }
      if (source === 'builder' && this.state.styleDraft) {
        const p = parsed.profile;
        p.mode = this.state.styleDraft.mode || 'strict';
        this.state.styleDraft = p;
        this.state.styleMessage = `Загружен числовой CSL-стиль «${p.name}» (${p.verification}, проверьте права).`;
      } else {
        this.state.styleChoice = { profile: parsed.profile, mode: 'strict', transferOverrides: false };
        this.state.styleMessage = `Загружен числовой CSL-стиль «${parsed.profile.name}». Предпросмотр готов; документ не изменён.`;
      }
      this.render();
      return;
    }
    if (text.startsWith('{')) {
      const imported = importProfileBundle(text);
      if (!imported.ok) {
        this.state.styleMessage = `Профиль не загружен: ${imported.error}. Документ не изменён.`;
        this.render();
        return;
      }
      const p = imported.profile;
      if (source === 'builder' && this.state.styleDraft) {
        this.state.styleDraft = p;
      } else {
        this.state.styleChoice = { profile: p, mode: p.mode || 'strict', transferOverrides: false };
      }
      this.state.styleMessage = `Профиль «${p.name}» загружен. Исходный CSL сохранён отдельно.`;
      this.render();
      return;
    }
    this.state.styleMessage = 'Неизвестный формат файла стиля (ожидается .csl XML или JSON профиля).';
    this.render();
  }

  private async applyStyleToDocument(profile: Profile, mode: 'strict' | 'extended'): Promise<void> {
    const snap = this.requireSnapshot();
    if (!snap) return;
    const nextProfile = cloneProfile(profile);
    nextProfile.mode = mode;
    nextProfile.builtin = false;
    nextProfile.cslXml = profile.cslXml || getBundledProfile(profile.id)?.cslXml;
    const plan = planStateMutation(snap, (st) => {
      st.styleSnapshot = {
        profileId: nextProfile.id,
        name: nextProfile.name,
        mode,
        baseProfileId: nextProfile.builtin ? nextProfile.id : st.styleSnapshot.baseProfileId || nextProfile.id,
        profile: nextProfile,
        sourceCsl: st.styleSnapshot.sourceCsl,
        derivedProfile: nextProfile.overrides,
        updatedAt: new Date().toISOString(),
      };
    });
    const res = await this.applyPlan(plan);
    if (res?.ok) {
      this.state.styleChoice = null;
      this.state.styleEditing = false;
      this.state.styleDraft = null;
      this.state.styleMessage = '';
      this.showToast(`Стиль «${nextProfile.name}» применён (${mode === 'strict' ? 'строгий' : 'расширенный'} режим).`, 'success');
    }
  }

  // ---------- Главный обработчик действий ----------

  private async handleAction(action: string, el: HTMLElement, _e: Event): Promise<void> {
    switch (action) {
      case 'switch-view':
        this.state.view = (el.dataset.view || 'library') as AppState['view'];
        if (this.state.documentDirty) await this.refresh();
        else this.render();
        return;
      case 'switch-main-tab':
        this.state.mainTab = el.dataset.tab === 'favorites' ? 'favorites' : 'document';
        this.render();
        return;
      case 'open-quick-search':
        await this.openQuickSearch();
        return;
      case 'open-list-panel':
        await this.refresh();
        this.state.listPanelOpen = true;
        this.render();
        return;
      case 'refresh-now':
        await this.refresh();
        return;
      case 'update-all':
        await this.updateEverything();
        return;
      case 'close-modal':
        this.state.sourceEditor = null;
        this.state.citationEditor = null;
        this.state.listPanelOpen = false;
        this.state.confirmDialog = null;
        this.pendingConfirm = null;
        this.render();
        return;
      case 'manual-new':
        this.openNewSourceEditor();
        return;
      case 'recognize-top':
        await this.recognizeTop();
        return;
      case 'import-file':
        await this.importFromFile();
        return;
      case 'clear-selection':
        this.state.selectedSourceIds = [];
        this.render();
        return;
      case 'toggle-select': {
        const id = el.dataset.id || '';
        const checked = (el as HTMLInputElement).checked;
        this.toggleSourceSelection(id, checked);
        this.render();
        return;
      }
      case 'cite-source': {
        const id = el.dataset.id || '';
        await this.refresh();
        const snap = this.requireSnapshot();
        if (!snap) return;
        if (!(await this.checkCursorOrWarn())) return;
        const citation: Citation = { id: generateId('g'), items: [{ sourceId: id }] };
        const nextState = cloneState(snap.state);
        nextState.citations.push(citation);
        const plan = await this.buildInsertPlan(snap, nextState, citation.id);
        const res = await this.applyPlan(plan, { focus: true });
        if (res?.ok) this.showToast('Ссылка вставлена, фокус возвращён в документ.', 'success');
        return;
      }
      case 'cite-selected': {
        await this.refresh();
        const snap = this.requireSnapshot();
        if (!snap) return;
        if (!this.state.selectedSourceIds.length) return;
        if (!(await this.checkCursorOrWarn())) return;
        const citation: Citation = {
          id: generateId('g'),
          items: this.state.selectedSourceIds.map((id) => ({ sourceId: id })),
        };
        const nextState = cloneState(snap.state);
        nextState.citations.push(citation);
        const plan = await this.buildInsertPlan(snap, nextState, citation.id);
        const res = await this.applyPlan(plan, { focus: true });
        if (res?.ok) {
          this.state.selectedSourceIds = [];
          this.render();
          this.showToast('Группа ссылок вставлена.', 'success');
        }
        return;
      }
      case 'toggle-favorite': {
        const id = el.dataset.id || '';
        const src = this.snapshot?.state.sources.find((s) => s.id === id);
        if (!src) return;
        const existing = this.favorites.getFavoriteFor(src);
        if (existing) {
          this.favorites.remove(existing.id);
          this.showToast('Убрано из избранного. Данные документа не изменены.', 'info');
        } else {
          this.favorites.add(src);
          this.showToast('Копия сохранена в избранное (независимо от документа).', 'success');
        }
        this.render();
        return;
      }
      case 'remove-favorite': {
        this.favorites.remove(el.dataset.favId || '');
        this.showToast('Убрано из избранного. Карточки документов не изменены.', 'info');
        this.render();
        return;
      }
      case 'edit-source': {
        const id = el.dataset.id || '';
        const src = this.snapshot?.state.sources.find((s) => s.id === id);
        if (src) {
          this.state.sourceEditor = { mode: 'edit', source: cloneSource(src) };
          this.render();
        }
        return;
      }
      case 'edit-favorite': {
        const fav = this.favorites.list().find((f) => f.id === el.dataset.favId);
        if (fav) {
          this.state.sourceEditor = { mode: 'edit', source: cloneSource(fav.source), favoriteId: fav.id };
          this.render();
        }
        return;
      }
      case 'cite-favorite': {
        const fav = this.favorites.list().find((f) => f.id === el.dataset.favId);
        await this.refresh();
        const snap = this.requireSnapshot();
        if (!fav || !snap) return;
        if (!(await this.checkCursorOrWarn())) return;
        const copy = FavoritesStore.copyToDocument(fav);
        const citation: Citation = { id: generateId('g'), items: [{ sourceId: copy.id }] };
        const nextState = cloneState(snap.state);
        nextState.sources.push(copy);
        nextState.citations.push(citation);
        const plan = await this.buildInsertPlan(snap, nextState, citation.id);
        const res = await this.applyPlan(plan, { focus: true });
        if (res?.ok) this.showToast('Копия из избранного вставлена в документ и процитирована.', 'success');
        return;
      }
      case 'toggle-mark': {
        const snap = this.requireSnapshot();
        const id = el.dataset.id || '';
        if (!snap) return;
        const plan = planStateMutation(snap, (st) => {
          const s = st.sources.find((x) => x.id === id);
          if (s) s.marked = !s.marked;
        });
        await this.applyPlan(plan);
        return;
      }
      case 'delete-source': {
        const snap = this.requireSnapshot();
        const id = el.dataset.id || '';
        if (!snap) return;
        const src = snap.state.sources.find((s) => s.id === id);
        if (!src) return;
        this.askConfirm(`Удалить карточку «${sourceTitle(src)}» из библиотеки документа? Это действие можно отменить только общей отменой редактора (Ctrl+Z).`, async () => {
          const cur = this.requireSnapshot();
          if (!cur) return;
          const plan = planStateMutation(cur, (st) => {
            st.sources = st.sources.filter((s) => s.id !== id);
            st.bibliography.manualOrder = st.bibliography.manualOrder.filter((x) => x !== id);
          });
          await this.applyPlan(plan);
        }, 'Удалить');
        return;
      }
      case 'source-type-change': {
        const ed = this.state.sourceEditor;
        if (!ed) return;
        const modal = document.querySelector('.modal-backdrop .modal') as HTMLElement | null;
        if (!modal) return;
        const current = readSourceFormFromDom(modal, ed.source);
        const newType = (el as HTMLSelectElement).value as SourceType;
        const { source: updated, hiddenFields } = analyzeTypeChange(current, newType);
        this.state.sourceEditor = { ...ed, source: updated, hiddenWarning: hiddenFields };
        this.render();
        return;
      }
      case 'save-source':
      case 'save-source-and-cite':
      case 'save-source-free':
      case 'save-candidate-edit':
      case 'save-favorite-edit': {
        await this.saveSourceFromModal(action);
        return;
      }
      case 'goto-mention': {
        const sourceId = el.dataset.sourceId || '';
        const dir = el.dataset.dir === 'prev' ? -1 : 1;
        await this.gotoMention(sourceId, dir);
        return;
      }
      case 'goto-list': {
        const sourceId = el.dataset.sourceId || '';
        await this.gotoListEntry(sourceId);
        return;
      }
      case 'qs-cancel':
        this.state.quickSearch = null;
        this.render();
        return;
      case 'qs-pick': {
        const qs = this.state.quickSearch;
        const idx = Number(el.dataset.index);
        const results = this.getQuickResults();
        if (!qs || !results[idx]) return;
        const r = results[idx];
        this.stageQuickResult(r.kind, r.id, r.title);
        this.render();
        const loc = document.querySelector(`[data-action="qs-locator"][data-index="${qs.staged.length - 1}"]`) as HTMLInputElement | null;
        if (loc) loc.focus();
        return;
      }
      case 'qs-pick-highlighted': {
        const qs = this.state.quickSearch;
        if (!qs) return;
        const results = this.getQuickResults();
        if (results[qs.highlight]) {
          const r = results[qs.highlight];
          this.stageQuickResult(r.kind, r.id, r.title);
        }
        this.render();
        return;
      }
      case 'qs-remove': {
        const qs = this.state.quickSearch;
        if (!qs) return;
        const idx = Number(el.dataset.index);
        qs.staged.splice(idx, 1);
        this.render();
        return;
      }
      case 'qs-insert':
        await this.insertStagedCitation();
        return;
      case 'edit-citation': {
        const id = el.dataset.id || '';
        this.openCitationEditor(id);
        return;
      }
      case 'goto-group': {
        const internalId = el.dataset.id || '';
        const citationId = el.dataset.citationId || '';
        const group = this.snapshot?.groups.find((g) => g.citationId === citationId || (internalId && g.internalId === internalId));
        if (group) {
          const ok = await moveCursorToGroup(this, group);
          if (ok) this.showToast('Курсор перемещён к ссылке в документе.', 'info');
        }
        return;
      }
      case 'ce-add-item': {
        const ed = this.state.citationEditor;
        const sel = document.getElementById('ce-add-source') as HTMLSelectElement | null;
        if (!ed || !sel || !sel.value) return;
        ed.items.push({ sourceId: sel.value, locatorType: 'page' });
        this.render();
        return;
      }
      case 'ce-remove-item': {
        const ed = this.state.citationEditor;
        if (!ed) return;
        const idx = Number(el.dataset.index);
        if (ed.items.length === 1) {
          this.askConfirm('Удаление последнего элемента удалит всю ссылку из документа. Удалить ссылку?', async () => {
            this.state.citationEditor = ed;
            await this.deleteCurrentCitation();
          }, 'Удалить ссылку');
          return;
        }
        ed.items.splice(idx, 1);
        this.render();
        return;
      }
      case 'ce-save':
        await this.applyCitationEditorSave();
        return;
      case 'ce-delete': {
        const ed = this.state.citationEditor;
        if (!ed) return;
        this.askConfirm('Удалить ссылку и её видимый текст из документа? Группа цитирования будет удалена.', async () => {
          await this.deleteCurrentCitation();
        }, 'Удалить ссылку');
        return;
      }
      case 'list-insert':
        await this.insertListAtCursor();
        return;
      case 'list-apply':
        await this.updateListWithSettings({});
        return;
      case 'list-move-to-cursor':
        await this.updateListWithSettings({ move: true });
        return;
      case 'list-delete': {
        const snap = this.requireSnapshot();
        if (!snap) return;
        this.askConfirm('Удалить список литературы из документа? Библиотека и карточки источников сохранятся, список можно вставить снова.', async () => {
          const cur = this.requireSnapshot();
          if (!cur) return;
          const plan = planStateMutation(cur, () => undefined, { deleteList: true });
          const res = await this.applyPlan(plan);
          if (res?.ok) {
            this.state.listPanelOpen = false;
            this.render();
            this.showToast('Список литературы удалён из документа. Библиотека сохранена.', 'success');
          }
        }, 'Удалить список');
        return;
      }
      case 'manual-up':
      case 'manual-down': {
        const snap = this.requireSnapshot();
        if (!snap) return;
        const id = el.dataset.id || '';
        const current = this.snapshot ? resolveOrder(this.snapshot).order : [];
        const idx = current.indexOf(id);
        if (idx < 0) return;
        const target = action === 'manual-up' ? idx - 1 : idx + 1;
        if (target < 0 || target >= current.length) return;
        const copy = current.slice();
        [copy[idx], copy[target]] = [copy[target], copy[idx]];
        const plan = planStateMutation(snap, (st) => {
          st.bibliography.sortMode = 'manual';
          st.bibliography.manualOrder = copy;
        });
        await this.applyPlan(plan);
        return;
      }
      case 'import-parse':
        await this.parseImportInput();
        return;
      case 'import-back-input':
        if (this.state.importDraft) {
          this.state.importDraft.step = 'input';
          this.state.importDraft.message = undefined;
          this.state.importDraft.enriching = false;
          this.enrichAbort?.abort();
          this.render();
        }
        return;
      case 'close-import':
        this.enrichAbort?.abort();
        this.enrichAbort = null;
        this.state.importDraft = null;
        this.render();
        return;
      case 'import-select-all':
        this.state.importDraft?.session?.selectAll(true);
        this.render();
        return;
      case 'import-select-none':
        this.state.importDraft?.session?.selectAll(false);
        this.render();
        return;
      case 'import-enrich':
        await this.runImportEnrichment();
        return;
      case 'import-enrich-cancel':
        this.enrichAbort?.abort();
        if (this.state.importDraft) {
          this.state.importDraft.message = 'Запрос метаданных отменён. Введённые данные сохранены.';
        }
        return;
      case 'import-toggle-select': {
        const draft = this.state.importDraft;
        const id = el.dataset.id || '';
        if (!draft?.session) return;
        const checked = (el as HTMLInputElement).checked;
        draft.session.select(id, checked);
        this.render();
        return;
      }
      case 'import-toggle-free': {
        const draft = this.state.importDraft;
        const id = el.dataset.id || '';
        if (!draft?.session) return;
        draft.saveAsIs[id] = !draft.saveAsIs[id];
        draft.session.setSavedAsFree(id, Boolean(draft.saveAsIs[id]));
        this.render();
        return;
      }
      case 'import-defer': {
        const draft = this.state.importDraft;
        const id = el.dataset.id || '';
        const entry = draft?.session?.getEntry?.(id);
        if (!draft?.session) return;
        draft.session.setDeferred(id, !entry?.deferred);
        this.render();
        return;
      }
      case 'import-merge-prev': {
        const draft = this.state.importDraft;
        const id = el.dataset.id || '';
        if (!draft?.session) return;
        const merged = draft.session.mergeWithPrevious(id);
        if (!merged) {
          draft.message = 'Нельзя объединить первую запись.';
        }
        this.render();
        return;
      }
      case 'import-split': {
        const draft = this.state.importDraft;
        const id = el.dataset.id || '';
        const cand = draft?.session?.list().find((c) => c.id === id);
        if (!draft?.session || !cand) return;
        const nl = cand.raw.indexOf('\n');
        const offset = nl > 0 ? nl : Math.floor(cand.raw.length / 2);
        if (cand.raw.length < 4) return;
        try {
          draft.session.splitAt(id, offset);
          this.render();
        } catch (err) {
          draft.message = err instanceof Error ? err.message : String(err);
          this.render();
        }
        return;
      }
      case 'import-edit-candidate': {
        const draft = this.state.importDraft;
        const id = el.dataset.id || '';
        const cand = draft?.session?.list().find((c) => c.id === id);
        if (!draft || !cand) return;
        const draftSource: Source = {
          id: cand.id,
          type: cand.type,
          mode: draft.saveAsIs[id] || cand.mode === 'free' ? 'free' : 'structured',
          fields: JSON.parse(JSON.stringify(cand.fields || {})),
          originalText: cand.originalText,
          originalNumber: cand.oldNumber,
          ...(cand.free ? { free: { ...cand.free } } : {}),
        } as Source;
        if (draftSource.mode === 'free' && !draftSource.free) {
          draftSource.free = { text: cand.free?.text || cand.originalText };
        }
        this.state.sourceEditor = { mode: 'edit', source: draftSource, candidateId: id };
        this.render();
        return;
      }
      case 'import-save':
        await this.saveImportSelection();
        return;
      case 'checks-run':
        await this.runLocalChecks();
        return;
      case 'checks-online-open': {
        this.state.checks = {
          ...(this.state.checks || { report: null, onlineStage: 'idle' as const }),
          onlineStage: 'confirm',
          onlineResults: [],
        };
        this.render();
        return;
      }
      case 'checks-online-run':
        await this.runOnlineChecks();
        return;
      case 'checks-online-cancel':
        this.onlineAbort?.abort();
        if (this.state.checks) {
          this.state.checks.onlineStage = this.state.checks.onlineResults?.length ? 'done' : 'idle';
        }
        this.render();
        return;
      case 'checks-online-close':
        if (this.state.checks) this.state.checks.onlineStage = 'idle';
        this.render();
        return;
      case 'finding-ignore':
        await this.ignoreFinding(Number(el.dataset.index));
        return;
      case 'finding-goto': {
        const report = this.state.checks?.report;
        const finding = report?.findings[Number(el.dataset.index)];
        if (!finding) return;
        if (finding.sourceId && this.snapshot?.state.sources.some((s) => s.id === finding.sourceId)) {
          this.openSourceCard(finding.sourceId);
          return;
        }
        if (finding.citationId) {
          const group = this.snapshot?.groups.find((g) => g.citationId === finding.citationId);
          if (group) {
            await moveCursorToGroup(this, group);
            this.showToast('Курсор перемещён к проблемной ссылке.', 'info');
            return;
          }
        }
        this.showToast('Проблема не привязана к существующей карточке или ссылке в документе.', 'info');
        return;
      }
      case 'style-select-profile': {
        const id = (el as HTMLSelectElement).value;
        const prof = this.getAllProfiles().find((p) => p.id === id);
        if (!prof) return;
        const prevMode = this.state.styleChoice?.mode || this.snapshot?.state.styleSnapshot.mode || 'strict';
        const chosen = cloneProfile(prof);
        chosen.mode = prevMode;
        this.state.styleChoice = {
          profile: chosen,
          mode: prevMode,
          transferOverrides: this.state.styleChoice?.transferOverrides ?? false,
        };
        this.state.styleMessage = '';
        this.render();
        return;
      }
      case 'style-select-mode': {
        const mode = (el as HTMLSelectElement).value === 'extended' ? 'extended' : 'strict';
        if (this.state.styleChoice) {
          this.state.styleChoice.mode = mode;
          this.state.styleChoice.profile.mode = mode;
        } else if (this.snapshot) {
          this.state.styleChoice = {
            profile: cloneProfile(this.getEffectiveProfile()),
            mode,
            transferOverrides: true,
          };
        }
        this.render();
        return;
      }
      case 'style-transfer-toggle': {
        if (this.state.styleChoice) {
          this.state.styleChoice.transferOverrides = (el as HTMLInputElement).checked;
        }
        return;
      }
      case 'style-cancel-choice':
        this.state.styleChoice = null;
        this.state.styleMessage = '';
        this.render();
        return;
      case 'style-apply-choice':
      case 'style-apply-mode': {
        const choice = this.state.styleChoice;
        if (!choice) {
          const cur = this.getEffectiveProfile();
          const mode = this.snapshot?.state.styleSnapshot.mode || 'strict';
          if (action === 'style-apply-mode') {
            await this.applyStyleToDocument(cur, mode);
          }
          return;
        }
        const candidate = cloneProfile(choice.profile);
        const current = this.snapshot?.state.styleSnapshot.profile;
        if (choice.transferOverrides && current) {
          candidate.overrides = {
            ...(current.overrides || {}),
            ...(candidate.id === current.id ? candidate.overrides || {} : {}),
          };
          candidate.citationFormat = {
            ...candidate.citationFormat,
            ...(current.citationFormat || {}),
            locatorLabels: { ...candidate.citationFormat.locatorLabels, ...(current.citationFormat?.locatorLabels || {}) },
          };
        }
        candidate.mode = choice.mode;
        await this.applyStyleToDocument(candidate, choice.mode);
        return;
      }
      case 'style-open-builder': {
        const base = this.state.styleChoice?.profile || this.getEffectiveProfile();
        const draft = cloneProfile(base);
        draft.mode = this.state.styleChoice?.mode || draft.mode || 'strict';
        this.state.styleDraft = draft;
        this.state.styleEditing = true;
        this.state.styleChoice = null;
        this.state.styleMessage = '';
        const types = Object.keys(draft.overrides?.typeTemplates || {});
        if (types.length) {
          this.state.styleTemplateType = types[0] as SourceType;
          this.state.styleFieldIndex = 0;
        }
        this.render();
        return;
      }
      case 'style-builder-close':
        this.state.styleEditing = false;
        this.state.styleDraft = null;
        this.state.styleMessage = '';
        this.render();
        return;
      case 'style-builder-copy': {
        const draft = this.state.styleDraft;
        if (!draft) return;
        const copy = cloneProfile(draft);
        copy.id = `personal-${Date.now().toString(36)}`;
        copy.name = `${draft.name} (копия)`;
        copy.builtin = false;
        this.state.styleDraft = copy;
        this.state.styleMessage = 'Создана личная копия стиля. Исходный профиль не изменён.';
        this.render();
        return;
      }
      case 'style-builder-save-personal': {
        const currentDraft = this.state.styleDraft;
        if (!currentDraft) return;
        let draft = currentDraft;
        if (draft.builtin || BUNDLED_PROFILES.some((p) => p.id === currentDraft.id)) {
          draft = cloneProfile(draft);
          draft.id = `personal-${Date.now().toString(36)}`;
          draft.name = `${draft.name} (личный)`;
          draft.builtin = false;
          this.state.styleDraft = draft;
        }
        this.profiles.save(draft);
        this.state.styleMessage = 'Личный профиль сохранён в локальном хранилище. Его можно экспортировать в резервную копию.';
        this.render();
        return;
      }
      case 'style-builder-apply': {
        const draft = this.state.styleDraft;
        if (!draft) return;
        await this.applyStyleToDocument(draft, draft.mode || 'strict');
        return;
      }
      case 'style-builder-export-json': {
        const draft = this.state.styleDraft;
        if (!draft) return;
        downloadTextFile(`${draft.id || 'profile'}.profile.json`, exportProfileBundle(draft), 'application/json;charset=utf-8');
        this.state.styleMessage = 'Профиль экспортирован в версионированный JSON; исходный CSL сохранён отдельным полем originalCsl.';
        this.render();
        return;
      }
      case 'style-builder-export-csl': {
        const draft = this.state.styleDraft;
        if (!draft?.cslXml) return;
        downloadTextFile(`${draft.id || 'style'}.csl`, exportProfileCsl(draft), 'application/xml;charset=utf-8');
        this.state.styleMessage = 'Исходный CSL экспортирован отдельным файлом без изменений.';
        this.render();
        return;
      }
      case 'style-builder-import':
      case 'style-import':
        await this.importStyleFile(action === 'style-builder-import' ? 'builder' : 'styles');
        return;
      case 'style-builder-reset': {
        const draft = this.state.styleDraft;
        if (!draft) return;
        const base = getBundledProfile(draft.id) || getDefaultBundledProfile();
        this.state.styleDraft = base;
        this.state.styleFieldIndex = 0;
        this.state.styleMessage = 'Профиль сброшен к базовому bundled-стилю.';
        this.render();
        return;
      }
      case 'style-restore-base': {
        const active = this.snapshot?.state.styleSnapshot;
        if (!active) return;
        const base = getBundledProfile(active.baseProfileId || active.profileId || active.profile.id) || getDefaultBundledProfile();
        const mode = active.mode || 'strict';
        await this.applyStyleToDocument(base, mode);
        return;
      }
      case 'style-preview-source':
        this.state.stylePreviewSourceId = (el as HTMLSelectElement).value;
        this.render();
        return;
      case 'style-template-create':
      case 'style-template-default': {
        const draft = this.state.styleDraft;
        if (!draft) return;
        draft.overrides = draft.overrides || {};
        draft.overrides.typeTemplates = draft.overrides.typeTemplates || {};
        draft.overrides.typeTemplates[this.state.styleTemplateType] = defaultTemplateForType(this.state.styleTemplateType, draft);
        this.state.styleFieldIndex = 0;
        this.render();
        return;
      }
      case 'style-template-remove': {
        const draft = this.state.styleDraft;
        if (!draft?.overrides?.typeTemplates) return;
        delete draft.overrides.typeTemplates[this.state.styleTemplateType];
        this.state.styleFieldIndex = 0;
        this.render();
        return;
      }
      case 'style-field-select':
        this.state.styleFieldIndex = Number(el.dataset.index);
        this.render();
        return;
      case 'style-field-up':
      case 'style-field-down':
      case 'style-field-remove': {
        const { template } = this.currentDraftTemplate() || {};
        if (!template) return;
        const idx = Number(el.dataset.index);
        if (action === 'style-field-remove') {
          template.fields.splice(idx, 1);
        } else {
          const target = action === 'style-field-up' ? idx - 1 : idx + 1;
          if (target < 0 || target >= template.fields.length) return;
          [template.fields[idx], template.fields[target]] = [template.fields[target], template.fields[idx]];
          this.state.styleFieldIndex = target;
        }
        this.render();
        return;
      }
      case 'style-field-add': {
        const { template } = this.currentDraftTemplate() || {};
        const sel = document.getElementById('style-add-field-select') as HTMLSelectElement | null;
        if (!template || !sel || !sel.value) return;
        template.fields.push({ field: sel.value });
        this.state.styleFieldIndex = template.fields.length - 1;
        this.render();
        return;
      }
      case 'backup-export': {
        const content = exportPersonalBackup(this.favorites, this.profiles);
        downloadTextFile('bibliography-personal-backup.json', content, 'application/json;charset=utf-8');
        this.showToast('Резервная копия избранного и личных стилей сохранена.', 'success');
        return;
      }
      case 'backup-import': {
        const picked = await pickTextFile('.json');
        if (!picked) return;
        try {
          const res = importPersonalBackup(picked.text, this.favorites, this.profiles);
          this.render();
          this.showToast(
            `Восстановлено: избранное ${res.favoritesImported}, профили ${res.profilesImported}.${res.warnings.length ? ` ${res.warnings.join(' ')}` : ''}`,
            res.warnings.length ? 'info' : 'success',
          );
        } catch (e) {
          this.showToast(e instanceof Error ? e.message : String(e), 'error');
        }
        return;
      }
      case 'export-format': {
        const format = (el.dataset.format || 'csl-json') as ExchangeFormat;
        const snap = this.requireSnapshot();
        if (!snap) return;
        const exp = exportSources(format, snap.state.sources);
        downloadTextFile(exp.filename, exp.content, exp.mime);
        const lost = exp.report.lostFields.length ? exp.report.lostFields.join(', ') : 'нет';
        this.state.moreMessage = `Экспорт ${format.toUpperCase()}: записей ${exp.report.records}. Утрачиваемые поля: ${lost}.`;
        this.showToast('Файл экспортирован. Отчёт о потерях показан в разделе «Ещё».', 'success');
        return;
      }
      case 'import-records-file':
        await this.importFromFile();
        return;
      case 'open-migration':
        await this.openMigration();
        return;
      case 'migration-parse':
        await this.parseMigration();
        return;
      case 'migration-use-selection': {
        const sel = await getSelectedText();
        if (this.state.migrationDraft) {
          this.state.migrationDraft.text = sel;
          const ta = document.getElementById('migration-text') as HTMLTextAreaElement | null;
          if (ta) ta.value = sel;
        }
        this.render();
        return;
      }
      case 'migration-cancel':
        this.state.migrationDraft = null;
        this.render();
        return;
      case 'migration-apply':
        await this.applyMigration();
        return;
      case 'open-plain':
        this.state.plainOpen = true;
        this.state.plainConfirmed = false;
        this.state.plainMessage = '';
        this.render();
        return;
      case 'plain-cancel':
        this.state.plainOpen = false;
        this.state.plainConfirmed = false;
        this.state.plainMessage = '';
        this.render();
        return;
      case 'plain-apply':
        await this.applyPlainCopy();
        return;
      case 'rollback-import':
        await this.rollbackLastImport();
        return;
      case 'source-mode-change': {
        const ed = this.state.sourceEditor;
        if (!ed) return;
        const modal = document.querySelector('.modal-backdrop .modal') as HTMLElement | null;
        if (!modal) return;
        const updated = readSourceFormFromDom(modal, ed.source);
        if (updated.mode === 'free' && !updated.free) {
          updated.free = { text: String(updated.fields.title || ed.source.originalText || '') };
        }
        this.state.sourceEditor = { ...ed, source: updated };
        this.render();
        return;
      }
      case 'ce-item-type': {
        const ed = this.state.citationEditor;
        if (!ed) return;
        const idx = Number(el.dataset.index);
        const item = ed.items[idx];
        if (item) item.locatorType = (el as HTMLSelectElement).value as LocatorType;
        this.render();
        return;
      }
      case 'import-dup-decision': {
        const draft = this.state.importDraft;
        const id = el.dataset.id || '';
        const value = (el as HTMLSelectElement).value;
        if (!draft?.session) return;
        if (!value) {
          delete draft.duplicateDecisions[id];
          draft.session.setDuplicateDecision(id, undefined);
        } else if (value === 'new' || value === 'skip') {
          draft.duplicateDecisions[id] = { decision: value };
          draft.session.setDuplicateDecision(id, value);
        } else if (value.startsWith('merge:')) {
          const targetId = value.slice(6);
          draft.duplicateDecisions[id] = { decision: 'merge', targetId };
          draft.session.setDuplicateDecision(id, 'merge', targetId);
        }
        this.render();
        return;
      }
      case 'qs-locator-type': {
        const qs = this.state.quickSearch;
        if (!qs) return;
        const idx = Number(el.dataset.index);
        const item = qs.staged[idx];
        if (item) item.locatorType = (el as HTMLSelectElement).value as LocatorType;
        return;
      }
      case 'migration-confirm-toggle': {
        if (this.state.migrationDraft) {
          this.state.migrationDraft.confirmedCopy = (el as HTMLInputElement).checked;
          this.render();
        }
        return;
      }
      case 'plain-confirm-toggle': {
        this.state.plainConfirmed = (el as HTMLInputElement).checked;
        this.render();
        return;
      }
      case 'confirm-ok': {
        const fn = this.pendingConfirm;
        this.pendingConfirm = null;
        this.state.confirmDialog = null;
        this.render();
        if (fn) await fn();
        return;
      }
      case 'confirm-cancel':
        this.pendingConfirm = null;
        this.state.confirmDialog = null;
        this.render();
        return;
      case 'dismiss-toast':
        this.state.toast = null;
        this.render();
        return;
      default:
        return;
    }
  }

  private toggleSourceSelection(id: string, selected: boolean): void {
    if (selected) {
      if (!this.state.selectedSourceIds.includes(id)) this.state.selectedSourceIds.push(id);
    } else {
      this.state.selectedSourceIds = this.state.selectedSourceIds.filter((x) => x !== id);
    }
  }

  private async saveSourceFromModal(action: string): Promise<void> {
    const ed = this.state.sourceEditor;
    if (!ed) return;
    const modal = document.querySelector('.modal-backdrop .modal') as HTMLElement | null;
    if (!modal) return;
    let source = readSourceFormFromDom(modal, ed.source);
    if (ed.candidateId) {
      const draft = this.state.importDraft;
      if (!draft?.session) return;
      draft.session.updateCandidate(ed.candidateId, (c) => {
        c.type = source.type;
        c.mode = source.mode;
        c.fields = JSON.parse(JSON.stringify(source.fields));
        if (source.free) c.free = { ...source.free };
        if (source.originalText) c.originalText = source.originalText;
        if (!c.oldNumber && typeof source.originalNumber === 'number') c.oldNumber = source.originalNumber;
        if (source.mode === 'free') {
          draft.saveAsIs[ed.candidateId!] = true;
          c.free = c.free || { text: source.free?.text || c.originalText || c.raw };
        }
      });
      this.state.sourceEditor = null;
      this.render();
      return;
    }
    if (action === 'save-source-free') {
      const text = (source.mode === 'free' ? source.free?.text : '') || source.fields.title || source.originalText || '';
      if (!text.trim()) {
        this.showToast('Введите текст свободной записи.', 'error');
        return;
      }
      const free = makeFreeSource({ text, originalText: es(ed.source.originalText) || text, originalNumber: ed.source.originalNumber, id: ed.source.id });
      free.fields.language = source.fields.language || 'ru';
      source = free;
    }
    const errs = validateSource(source).filter((i) => i.severity === 'error');
    if (errs.length) {
      this.state.sourceEditor = { ...ed, source };
      this.showToast(errs.map((e) => e.message).join(' '), 'error');
      this.render();
      return;
    }
    if (action === 'save-favorite-edit' && ed.favoriteId) {
      this.favorites.update(ed.favoriteId, source);
      this.state.sourceEditor = null;
      this.showToast('Избранное обновлено (независимая копия).', 'success');
      this.render();
      return;
    }
    const snap = this.requireSnapshot();
    if (!snap) return;
    const exists = snap.state.sources.some((s) => s.id === source.id);
    if (action === 'save-source-and-cite') {
      if (!(await this.checkCursorOrWarn())) return;
      const nextState = cloneState(snap.state);
      if (exists) nextState.sources = nextState.sources.map((s) => (s.id === source.id ? source : s));
      else nextState.sources.push(source);
      const citation: Citation = { id: generateId('g'), items: [{ sourceId: source.id }] };
      nextState.citations.push(citation);
      const plan = await this.buildInsertPlan(snap, nextState, citation.id);
      const res = await this.applyPlan(plan, { focus: true });
      if (res?.ok) {
        this.state.sourceEditor = null;
        this.render();
        this.showToast('Источник сохранён, ссылка вставлена.', 'success');
      }
      return;
    }
    const plan = planStateMutation(snap, (st) => {
      if (exists) st.sources = st.sources.map((s) => (s.id === source.id ? source : s));
      else st.sources.push(source);
      if (!exists && st.bibliography.manualOrder.length > 0) st.bibliography.manualOrder.push(source.id);
    });
    const res = await this.applyPlan(plan);
    if (res?.ok) {
      this.state.sourceEditor = null;
      this.render();
      this.showToast(exists ? 'Карточка обновлена.' : 'Источник добавлен в библиотеку документа.', 'success');
    }
  }

  private async gotoMention(sourceId: string, dir: number): Promise<void> {
    if (!this.snapshot) return;
    const groups = this.snapshot.groups.filter((g) => g.known && g.citationId && this.snapshot!.state.citations.find((c) => c.id === g.citationId)?.items.some((i) => i.sourceId === sourceId));
    if (!groups.length) {
      this.showToast('У этого источника нет упоминаний в документе.', 'info');
      return;
    }
    const cur = this.mentionCursor[sourceId] ?? 0;
    const next = (cur + dir + groups.length) % groups.length;
    this.mentionCursor[sourceId] = next;
    const ok = await moveCursorToGroup(this, groups[next]);
    if (ok) this.showToast(`Упоминание ${next + 1} из ${groups.length}.`, 'info');
  }

  private async gotoListEntry(sourceId: string): Promise<void> {
    const snap = this.snapshot;
    if (!snap) return;
    if (!snap.listControls.length) {
      this.showToast('Список литературы ещё не вставлен. Откройте карточку источника или вставьте список.', 'info');
      this.openSourceCard(sourceId);
      return;
    }
    const ok = await moveCursorToList(this);
    if (ok) this.showToast('Курсор перемещён к списку литературы.', 'info');
  }

  // ---------- Рендер ----------

  private renderMoreView(): string {
    const st = this.state;
    return `
      <div class="view-section">
        <div class="section-title">Список и обновление</div>
        <div class="row gap-4 wrap">
          <button class="btn primary" data-action="open-list-panel">Список литературы…</button>
          <button class="btn" data-action="update-all">Обновить всё</button>
          ${this.lastImportRollback ? `<button class="btn" data-action="rollback-import">Отменить импорт</button>` : ''}
        </div>
        ${st.lastImportNote ? `<div class="info-box">${esc(st.lastImportNote)}</div>` : ''}
        <div class="section-title">Обмен записями</div>
        <div class="row gap-4 wrap">
          <button class="btn" data-action="export-format" data-format="bibtex">Экспорт BibTeX</button>
          <button class="btn" data-action="export-format" data-format="ris">Экспорт RIS</button>
          <button class="btn" data-action="export-format" data-format="csl-json">Экспорт CSL-JSON</button>
          <button class="btn" data-action="import-records-file">Импорт BibTeX/RIS/CSL-JSON…</button>
        </div>
        ${st.moreMessage ? `<div class="info-box">${esc(st.moreMessage)}</div>` : ''}
        <div class="section-title">Личные данные</div>
        <div class="row gap-4 wrap">
          <button class="btn" data-action="backup-export">Резервная копия избранного и стилей</button>
          <button class="btn" data-action="backup-import">Восстановить резервную копию</button>
        </div>
        <div class="section-title">Преобразование старых работ</div>
        <div class="row gap-4 wrap">
          <button class="btn" data-action="open-migration">Перенести старый список…</button>
          <button class="btn" data-action="open-plain">Публикационная копия…</button>
        </div>
        <div class="muted small-text">Миграция и публикационная копия выполняются только в отдельной копии документа, сохранённой через «Сохранить как». Отмена до подтверждения ничего не меняет.</div>
        <div class="section-title">Справка и ограничения</div>
        <div class="muted small-text">
          Плагин работает автономно: библиотека хранится в DOCX, избранное и личные стили — локально в профиле плагина.
          Сеть используется только по явной команде (метаданные DOI/arXiv/URL и онлайн-проверка). Глобальная горячая клавиша
          из текста документа в ONLYOFFICE 10.0.5 недоступна: быстрый поиск открывается кнопкой панели или Ctrl+K при фокусе в панели.
        </div>
      </div>`;
  }

  private renderMigrationModal(): string {
    const d = this.state.migrationDraft;
    if (!d) return '';
    const p = d.preview;
    const errors = p?.issues.filter((i) => i.severity === 'error') || [];
    const infos = p?.issues.filter((i) => i.severity !== 'error') || [];
    return `
      <div class="modal-backdrop">
        <div class="modal extra-wide" role="dialog" aria-label="Миграция старого списка">
          <div class="modal-head">
            <strong>Перенос старого списка литературы</strong>
            <button class="icon-btn" data-action="migration-cancel" title="Закрыть">✕</button>
          </div>
          <div class="modal-body">
            <div class="warning-box">Работайте только с отдельной копией документа. Выделите старый список в документе (каждый абзац списка) или вставьте его текст ниже; номера вида [1] или «1.» сохраняются отдельно.</div>
            <div class="row gap-4 wrap">
              <button class="btn small" data-action="migration-use-selection">Взять выделенный текст</button>
              <button class="btn small primary" data-action="migration-parse">Разобрать и показать предпросмотр</button>
            </div>
            <textarea id="migration-text" rows="7" placeholder="Вставьте старый список целиком…">${esc(d.text)}</textarea>
            ${d.message ? `<div class="error-box">${esc(d.message)}</div>` : ''}
            ${p ? `
              <div class="counts-grid small-counts">
                <div class="count-card"><div class="count-num">${p.entries.length}</div><div class="muted">позиций</div></div>
                <div class="count-card"><div class="count-num">${p.entries.filter((e) => e.mode === 'structured').length}</div><div class="muted">структурировано</div></div>
                <div class="count-card"><div class="count-num">${p.entries.filter((e) => e.mode === 'free').length}</div><div class="muted">свободных</div></div>
                <div class="count-card"><div class="count-num">${p.citations.length}</div><div class="muted">ссылок вне списка</div></div>
                <div class="count-card"><div class="count-num">${p.oldListParagraphIndexes.length}</div><div class="muted">абзацев старого списка</div></div>
              </div>
              ${errors.length ? `<div class="error-box">${errors.map((e) => `<div>${esc(e.message)}</div>`).join('')}</div>` : `<div class="ok-box">Однозначное сопоставление: можно заменить старый список единым управляемым списком.</div>`}
              ${infos.length ? `<div class="info-box">${infos.map((i) => `<div>${esc(i.message)}</div>`).join('')}</div>` : ''}
              ${p.citations.length ? `<div class="migration-mappings"><div class="section-title small">Найденные ручные ссылки</div>
                ${p.citations.map((m) => `<div class="mapping-row"><strong>${esc(m.oldText)}</strong> → ${esc(m.items.length ? m.items.map((i) => p.oldNumberToSourceId[m.oldNumbers[0]] && i.sourceId).filter(Boolean).length + ' эл.' : '')} <span class="muted small-text">${esc(m.context)}</span></div>`).join('')}
              </div>` : ''}
              ${p.ok && p.plan ? `
                <label class="check-line"><input type="checkbox" id="migration-confirm-copy" data-action="migration-confirm-toggle" ${d.confirmedCopy ? 'checked' : ''}> Я сохранил(а) отдельную копию документа через «Сохранить как» и подтверждаю миграцию в этой копии.</label>
                <div class="muted small-text">После подтверждения старый список будет заменён одним управляемым списком; ссылки вне списка будут преобразованы в управляемые группы. Исходная копия остаётся нетронутой.</div>
              ` : `<div class="warning-box">Замена приостановлена до устранения неоднозначностей (пропуск/повтор номера, неясная граница или несопоставленная ручная ссылка). Отмена ничего не меняет.</div>`}
            ` : ''}
          </div>
          <div class="modal-foot">
            <button class="btn" data-action="migration-cancel">Отмена</button>
            <button class="btn primary" data-action="migration-apply" ${p?.ok && p.plan && d.confirmedCopy ? '' : 'disabled'}>Выполнить миграцию</button>
          </div>
        </div>
      </div>`;
  }

  private renderPlainModal(): string {
    if (!this.state.plainOpen) return '';
    return `
      <div class="modal-backdrop">
        <div class="modal" role="dialog" aria-label="Публикационная копия">
          <div class="modal-head">
            <strong>Публикационная копия</strong>
            <button class="icon-btn" data-action="plain-cancel" title="Закрыть">✕</button>
          </div>
          <div class="modal-body">
            <div class="warning-box">Операция удаляет управляемые ссылки и список в пользу обычного текста с сохранением видимого форматирования и удаляет служебные XML-данные плагина. Выполняйте её только в отдельной копии документа.</div>
            <label class="check-line"><input type="checkbox" id="plain-confirm" data-action="plain-confirm-toggle" ${this.state.plainConfirmed ? 'checked' : ''}> Я сохранил(а) копию через «Сохранить как» и подтверждаю работу в этой копии.</label>
            <div class="muted small-text">Исходный документ, если вы действительно работаете в копии, остаётся редактируемым. Чужие элементы управления содержимым не изменяются.</div>
            ${this.state.plainMessage ? `<div class="error-box">${esc(this.state.plainMessage)}</div>` : ''}
          </div>
          <div class="modal-foot">
            <button class="btn" data-action="plain-cancel">Отмена</button>
            <button class="btn danger" data-action="plain-apply" ${this.state.plainConfirmed ? '' : 'disabled'}>Подготовить копию</button>
          </div>
        </div>
      </div>`;
  }

  private renderConfirmModal(): string {
    const c = this.state.confirmDialog;
    if (!c) return '';
    return `
      <div class="modal-backdrop">
        <div class="modal" role="alertdialog" aria-label="Подтверждение">
          <div class="modal-head"><strong>Подтверждение действия</strong></div>
          <div class="modal-body"><div>${esc(c.message)}</div></div>
          <div class="modal-foot">
            <button class="btn" data-action="confirm-cancel">Отмена</button>
            <button class="btn danger" data-action="confirm-ok">${esc(c.confirmLabel || 'Подтвердить')}</button>
          </div>
        </div>
      </div>`;
  }

  render(): void {
    if (!this.root) return;
    const active = document.activeElement as HTMLElement | null;
    const activeId = active && active.id ? active.id : '';
    let selStart: number | null = null;
    let selEnd: number | null = null;
    try {
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') && (active as HTMLInputElement).type !== 'checkbox') {
        selStart = (active as HTMLInputElement).selectionStart;
        selEnd = (active as HTMLInputElement).selectionEnd;
      }
    } catch {
      // ignore
    }
    const st = this.state;
    const sourceCount = this.snapshot?.state.sources.length || 0;
    const groupCount = this.snapshot?.groups.length || 0;
    const body =
      st.view === 'library'
        ? `
          ${renderTopEntryBar(this)}
          ${renderLibraryFilters(this)}
          ${st.mainTab === 'document' ? renderDocumentSources(this) : renderFavoritesList(this)}
          ${st.mainTab === 'document' ? renderCitationsSummary(this) : ''}
        `
        : st.view === 'styles'
          ? renderStylesView(this)
          : st.view === 'checks'
            ? renderChecksView(this)
            : this.renderMoreView();
    const html = `
      <div class="app-shell">
        <header class="panel-header">
          <div class="brand-row">
            <div class="brand">
              <span class="brand-mark">Б</span>
              <div><div class="brand-title">Библиография</div><div class="muted tiny">${sourceCount} источн. · ${groupCount} групп</div></div>
            </div>
            <div class="header-actions">
              <button class="icon-btn" data-action="open-quick-search" title="Быстрый поиск (кнопка панели; Ctrl+K при фокусе в панели)">⌕</button>
              <button class="icon-btn" data-action="open-list-panel" title="Список литературы">☰</button>
            </div>
          </div>
          <nav class="nav-tabs">
            ${([
              ['library', 'Библиотека'],
              ['styles', 'Стили'],
              ['checks', 'Проверка'],
              ['more', 'Ещё'],
            ] as const)
              .map(([v, label]) => `<button class="nav-tab ${st.view === v ? 'active' : ''}" data-action="switch-view" data-view="${v}">${label}</button>`)
              .join('')}
          </nav>
        </header>
        <main class="panel-body">
          ${st.fatalMessage ? `<div class="fatal-banner"><strong>Внимание.</strong> ${esc(st.fatalMessage)}</div>` : ''}
          ${st.documentDirty && !st.fatalMessage ? `<div class="dirty-banner"><span>Документ изменён вне панели.</span> <button class="btn small" data-action="refresh-now">Обновить данные</button></div>` : ''}
          ${body}
        </main>
        ${st.sourceEditor ? renderSourceEditorModal(this) : ''}
        ${renderQuickSearch(this)}
        ${st.citationEditor ? renderCitationEditor(this) : ''}
        ${st.listPanelOpen ? renderListPanel(this) : ''}
        ${st.importDraft ? renderImportModal(this) : ''}
        ${this.renderMigrationModal()}
        ${this.renderPlainModal()}
        ${this.renderConfirmModal()}
        ${st.busy && !st.importDraft ? `<div class="busy-banner" role="status">Выполняется операция… Не закрывайте документ.</div>` : ''}
        ${st.toast ? `<div class="toast ${st.toast.tone}" data-action="dismiss-toast" role="status">${esc(st.toast.message)}</div>` : ''}
      </div>`;
    this.root.innerHTML = html;
    if (activeId) {
      const next = document.getElementById(activeId) as HTMLElement | null;
      if (next) {
        try {
          next.focus({ preventScroll: true });
          if (selStart !== null && selEnd !== null && (next.tagName === 'INPUT' || next.tagName === 'TEXTAREA') && (next as HTMLInputElement).type !== 'checkbox') {
            (next as HTMLInputElement).setSelectionRange(selStart, selEnd);
          }
        } catch {
          // ignore
        }
      }
    }
  }
}

function es(s: string | undefined): string {
  return s || '';
}

function parseAbbreviationsText(text: string): Record<string, string> {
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
