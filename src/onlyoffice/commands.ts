import type { App } from '../app/app';
import type { DocumentGroupRef } from '../document/model';
import { BIB_NAMESPACE, CITATION_TAG_PREFIX, LIST_TAG } from '../document/model';
import { buildSnapshotFromRaw } from './document';
import { callEditorCommand } from './pluginBridge';

declare const Api: any;

function getAscPlugin(): any {
  const p = (globalThis as unknown as { Asc?: { plugin?: any } }).Asc?.plugin;
  if (!p) throw new Error('Plugin API недоступен');
  return p;
}

const CONTEXT_MENU_ITEMS = [
  { id: 'bib_insert_citation', text: 'Вставить ссылку…' },
  { id: 'bib_add_source', text: 'Добавить источник…' },
  { id: 'bib_edit_current_citation', text: 'Изменить текущую ссылку' },
  { id: 'bib_goto_current_source', text: 'Перейти к записи текущей ссылки' },
  { id: 'bib_update_all', text: 'Обновить всё' },
];

export function registerContextMenu(app: App): void {
  const plugin = getAscPlugin();
  try {
    if (typeof plugin.attachEditorEvent !== 'function') return;
    plugin.attachEditorEvent('onContextMenuShow', function (options: unknown) {
      if (!options) return;
      try {
        plugin.executeMethod('AddContextMenuItem', [
          {
            guid: plugin.guid,
            items: [
              {
                id: 'bib_menu_root',
                text: 'Библиография',
                items: CONTEXT_MENU_ITEMS.map((i) => ({ ...i })),
              },
            ],
          },
        ]);
      } catch {
        // Контекстное меню недоступно в текущем состоянии редактора.
      }
    });
    const bind = (id: string, fn: () => void) => {
      try {
        plugin.attachContextMenuClickEvent(id, () => {
          fn();
        });
      } catch {
        // ignore
      }
    };
    bind('bib_insert_citation', () => {
      void app.openQuickSearch();
    });
    bind('bib_add_source', () => {
      app.openNewSourceEditor();
    });
    bind('bib_edit_current_citation', () => {
      void openEditCurrentCitation(app);
    });
    bind('bib_goto_current_source', () => {
      void openCurrentCitationSource(app);
    });
    bind('bib_update_all', () => {
      void app.updateEverything();
    });
  } catch {
    // Контекстное меню не критично для работы панели.
  }
}

export function getCurrentContentControl(app: App): Promise<{ Tag?: string; InternalId?: string } | null> {
  return new Promise((resolve) => {
    try {
      const plugin = getAscPlugin();
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          resolve(null);
        }
      }, 1500);
      plugin.executeMethod('GetCurrentContentControlPr', [], (obj: any) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(obj || null);
      });
    } catch {
      resolve(null);
    }
  });
}

export async function currentCitationId(app: App): Promise<string | null> {
  const cc = await getCurrentContentControl(app);
  if (!cc || typeof cc.Tag !== 'string') return null;
  if (cc.Tag.startsWith(CITATION_TAG_PREFIX)) return cc.Tag.slice(CITATION_TAG_PREFIX.length) || null;
  return null;
}

async function openEditCurrentCitation(app: App): Promise<void> {
  await app.refresh();
  const id = await currentCitationId(app);
  if (!id) {
    app.showToast('Курсор не находится внутри управляемой ссылки. Установите курсор на ссылку и повторите.', 'info');
    return;
  }
  const exists = app.snapshot?.state.citations.some((c) => c.id === id);
  if (!exists) {
    app.showToast('Ссылка под курсором повреждена или скопирована из другого документа и требует разбора.', 'error');
    return;
  }
  app.openCitationEditor(id);
}

async function openCurrentCitationSource(app: App): Promise<void> {
  await app.refresh();
  const id = await currentCitationId(app);
  if (!id) {
    app.showToast('Курсор не находится внутри управляемой ссылки.', 'info');
    return;
  }
  const cit = app.snapshot?.state.citations.find((c) => c.id === id);
  if (!cit || !cit.items.length) {
    app.showToast('У ссылки нет источника.', 'error');
    return;
  }
  app.openSourceCard(cit.items[0].sourceId);
}

export async function moveCursorToGroup(app: App, group: Pick<DocumentGroupRef, 'internalId' | 'tag'>): Promise<boolean> {
  try {
    const plugin = getAscPlugin();
    if (group.internalId) {
      await new Promise<void>((resolve) => {
        try {
          plugin.executeMethod('MoveCursorToContentControl', [group.internalId, false], () => resolve());
          setTimeout(resolve, 600);
        } catch {
          resolve();
        }
      });
    } else {
      await app.refresh();
      const found = app.snapshot?.groups.find((g) => g.tag === group.tag);
      if (found?.internalId) {
        await new Promise<void>((resolve) => {
          try {
            plugin.executeMethod('MoveCursorToContentControl', [found.internalId, false], () => resolve());
            setTimeout(resolve, 600);
          } catch {
            resolve();
          }
        });
      } else return false;
    }
    try {
      plugin.executeMethod('FocusEditor', [], () => undefined);
    } catch {
      // ignore
    }
    return true;
  } catch {
    return false;
  }
}

export async function moveCursorToList(app: App): Promise<boolean> {
  const list = app.snapshot?.listControls[0];
  if (!list) return false;
  return moveCursorToGroup(app, { internalId: list.internalId, tag: list.tag || LIST_TAG });
}

export async function hasCursorPosition(): Promise<boolean> {
  try {
    const res = await callEditorCommand<any>(function () {
      var d = Api.GetDocument();
      var p = d.GetCurrentParagraph ? d.GetCurrentParagraph() : null;
      return { ok: Boolean(p) };
    }, {}, 3000);
    return Boolean(res && res.ok);
  } catch {
    return false;
  }
}

export async function focusEditor(): Promise<void> {
  try {
    const plugin = getAscPlugin();
    await new Promise<void>((resolve) => {
      try {
        plugin.executeMethod('FocusEditor', [], () => resolve());
        setTimeout(resolve, 400);
      } catch {
        resolve();
      }
    });
  } catch {
    // ignore
  }
}

export async function getSelectedText(): Promise<string> {
  return new Promise((resolve) => {
    try {
      const plugin = getAscPlugin();
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          resolve('');
        }
      }, 1500);
      plugin.executeMethod('GetSelectedText', [], (res: unknown) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(typeof res === 'string' ? res : '');
      });
    } catch {
      resolve('');
    }
  });
}

export async function getCursorParagraphIndex(): Promise<number | null> {
  try {
    const res = await callEditorCommand<any>(function () {
      var d = Api.GetDocument();
      var cp = d.GetCurrentParagraph ? d.GetCurrentParagraph() : null;
      if (!cp) return { index: -1 };
      var cid = cp.GetInternalId ? String(cp.GetInternalId()) : '';
      var ps = d.GetAllParagraphs() || [];
      for (var i = 0; i < ps.length; i++) {
        var pid = ps[i].GetInternalId ? String(ps[i].GetInternalId()) : '';
        if (cid && pid === cid) return { index: i };
      }
      var cpText = String(cp.GetText ? cp.GetText() : '');
      for (var j = 0; j < ps.length; j++) {
        if (String(ps[j].GetText ? ps[j].GetText() : '') === cpText) return { index: j };
      }
      return { index: -1 };
    }, {}, 3000);
    const idx = res && typeof res.index === 'number' ? res.index : -1;
    return idx >= 0 ? idx : null;
  } catch {
    return null;
  }
}

export interface CursorContext {
  paragraphIndex: number | null;
  insideInline: boolean;
  citationId?: string;
}

/** Возвращает абзац и признак нахождения курсора внутри inline-SDT (для порядка вставки). */
export async function getCursorContext(): Promise<CursorContext> {
  try {
    const res = await callEditorCommand<any>(function () {
      var d = Api.GetDocument();
      var cp = d.GetCurrentParagraph ? d.GetCurrentParagraph() : null;
      var cur = d.GetCurrentContentControl ? d.GetCurrentContentControl() : null;
      var inside = false;
      var tag = '';
      try {
        inside = Boolean(cur && cur.GetClassType && cur.GetClassType() === 'inlineLvlSdt');
        if (inside && cur.GetTag) tag = String(cur.GetTag());
      } catch (e) {}
      var ps = d.GetAllParagraphs() || [];
      var idx = -1;
      if (cp) {
        var cid = cp.GetInternalId ? String(cp.GetInternalId()) : '';
        for (var i = 0; i < ps.length; i++) {
          var pid = ps[i].GetInternalId ? String(ps[i].GetInternalId()) : '';
          if (cid && pid === cid) {
            idx = i;
            break;
          }
        }
        if (idx < 0) {
          var ct = String(cp.GetText ? cp.GetText() : '');
          for (var j = 0; j < ps.length; j++) {
            if (String(ps[j].GetText ? ps[j].GetText() : '') === ct) {
              idx = j;
              break;
            }
          }
        }
      }
      return { paragraphIndex: idx, insideInline: inside, tag: tag };
    }, {}, 3000);
    const idx = res && typeof res.paragraphIndex === 'number' && res.paragraphIndex >= 0 ? res.paragraphIndex : null;
    const tag = res && typeof res.tag === 'string' ? res.tag : '';
    const citationId = tag.startsWith(CITATION_TAG_PREFIX) ? tag.slice(CITATION_TAG_PREFIX.length) || undefined : undefined;
    return { paragraphIndex: idx, insideInline: Boolean(res && res.insideInline), citationId };
  } catch {
    return { paragraphIndex: null, insideInline: false };
  }
}

export async function readRawViaPlugin(): Promise<unknown> {
  return callEditorCommand(function (args: any) {
    return { ok: true, ns: args.ns, listTag: args.listTag };
  }, { ns: BIB_NAMESPACE, listTag: LIST_TAG }, 3000);
}

export { buildSnapshotFromRaw };
