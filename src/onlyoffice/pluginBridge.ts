import { encode } from '../document/codec';
import {
  BIB_NAMESPACE,
  LIST_TAG,
  STATE_ROOT_TAG,
  type Snapshot,
  type WritePlan,
} from '../document/model';
import {
  setOfficeBridge,
  setWriteBackend,
  type ApplyOutcome,
  type RawDocument,
  type WriteBackend,
} from './bridge';
import { buildSnapshotFromRaw } from './document';

declare const Api: any;
declare const Asc: any;

export interface PluginLike {
  info?: Record<string, unknown>;
  callCommand?: (fn: (...args: any[]) => any, isClose?: boolean, isCalc?: boolean, cb?: (r: any) => void) => void;
  executeMethod?: (name: string, params?: unknown, cb?: (r: any) => void) => void;
}

function getPlugin(plugin?: PluginLike): PluginLike {
  const p =
    plugin ||
    ((globalThis as unknown as { Asc?: { plugin?: PluginLike } }).Asc?.plugin as PluginLike | undefined);
  if (!p) throw new Error('Plugin API ONLYOFFICE недоступен.');
  return p;
}

export function callEditorCommand<T = unknown>(
  fn: (...args: any[]) => any,
  args: Record<string, unknown> = {},
  timeoutMs = 20000,
  plugin?: PluginLike,
): Promise<T> {
  const p = getPlugin(plugin);
  return new Promise<T>((resolve, reject) => {
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      reject(new Error('Превышено время ожидания команды редактора ONLYOFFICE.'));
    }, timeoutMs);
    const done = (res: unknown) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (res && typeof res === 'object' && 'onlyoffice_id_error_message' in (res as Record<string, unknown>)) {
        reject(new Error(String((res as Record<string, unknown>).onlyoffice_id_error_message)));
        return;
      }
      resolve(res as T);
    };
    try {
      const asc = (globalThis as unknown as { Asc?: { scope?: Record<string, unknown> } }).Asc;
      if (asc) asc.scope = asc.scope || {};
      if (asc) (asc.scope as Record<string, unknown>).args = args;
      if (typeof p.callCommand !== 'function') throw new Error('Метод callCommand недоступен.');
      p.callCommand(fn, false, true, done);
    } catch (e) {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        reject(e);
      }
    }
  });
}

function callMethod<T = unknown>(
  name: string,
  params: unknown = null,
  timeoutMs = 5000,
  plugin?: PluginLike,
): Promise<T> {
  const p = getPlugin(plugin);
  return new Promise<T>((resolve, reject) => {
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      reject(new Error(`Превышено время ожидания метода ${name}.`));
    }, timeoutMs);
    try {
      if (typeof p.executeMethod !== 'function') throw new Error('Метод executeMethod недоступен.');
      p.executeMethod(name, params, (res: unknown) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve(res as T);
      });
    } catch (e) {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        reject(e);
      }
    }
  });
}

// Функция выполняется внутри контекста ONLYOFFICE (сериализуется через toString).
function readRawCommand(): RawDocument {
  var args: any = (typeof Asc !== 'undefined' && Asc.scope && Asc.scope.args) ? Asc.scope.args : {};
  var d = Api.GetDocument();
  var ns = args.ns;
  var outParas: any[] = [];
  var paras: any[] = [];
  try {
    paras = d.GetAllParagraphs() || [];
  } catch (e) {
    paras = [];
  }

  function elementText(el: any): string {
    if (!el) return '';
    var cls = '';
    try {
      cls = el.GetClassType ? el.GetClassType() : '';
    } catch (e) {}
    if (cls === 'inlineLvlSdt' || cls === 'blockLvlSdt') {
      var s = '';
      try {
        var n = el.GetElementsCount ? el.GetElementsCount() : 0;
        for (var i = 0; i < n; i++) s += elementText(el.GetElement(i));
      } catch (e) {}
      return s;
    }
    try {
      if (typeof el.GetText === 'function') return String(el.GetText() || '');
    } catch (e) {}
    return '';
  }

  for (var i = 0; i < paras.length; i++) {
    var p = paras[i];
    var controls: any[] = [];
    try {
      var ccs = p.GetAllContentControls() || [];
      // Берём только inline content controls этого абзаца и сохраняем порядок элементов.
      var count = p.GetElementsCount ? p.GetElementsCount() : 0;
      var occ: Record<string, number> = {};
      for (var e = 0; e < count; e++) {
        var el = p.GetElement(e);
        var cls = '';
        try {
          cls = el && el.GetClassType ? el.GetClassType() : '';
        } catch (err) {
          cls = '';
        }
        if (cls !== 'inlineLvlSdt') continue;
        var tag = '';
        try {
          tag = String(el.GetTag() || '');
        } catch (err) {}
        var internalId = '';
        try {
          internalId = el.GetInternalId ? String(el.GetInternalId()) : '';
        } catch (err) {}
        controls.push({ tag: tag, internalId: internalId, text: elementText(el) });
      }
      if (!controls.length && ccs && ccs.length) {
        for (var c = 0; c < ccs.length; c++) {
          var cc = ccs[c];
          var tag2 = '';
          try {
            tag2 = String(cc.GetTag() || '');
          } catch (err) {}
          var internal2 = '';
          try {
            internal2 = cc.GetInternalId ? String(cc.GetInternalId()) : '';
          } catch (err) {}
          controls.push({ tag: tag2, internalId: internal2, text: elementText(cc) });
        }
      }
    } catch (e) {}
    var ptext = '';
    try {
      ptext = String(p.GetText() || '');
    } catch (e) {}
    var parentTag = '';
    try {
      var pc = p.GetParentContentControl ? p.GetParentContentControl() : null;
      if (pc) parentTag = String(pc.GetTag() || '');
    } catch (e) {}
    var inTable = false;
    try {
      inTable = Boolean(p.GetParentTable && p.GetParentTable());
    } catch (e) {}
    outParas.push({
      text: ptext,
      inlineControls: controls,
      parentControlTag: parentTag,
      inTable: inTable,
    });
  }

  var blocks: any[] = [];
  try {
    var all = d.GetAllContentControls() || [];
    for (var b = 0; b < all.length; b++) {
      var bc = all[b];
      var bcls = '';
      try {
        bcls = bc.GetClassType ? bc.GetClassType() : '';
      } catch (e) {}
      if (bcls !== 'blockLvlSdt') continue;
      var btag = '';
      try {
        btag = String(bc.GetTag() || '');
      } catch (e) {}
      var binternal = '';
      try {
        binternal = bc.GetInternalId ? String(bc.GetInternalId()) : '';
      } catch (e) {}
      var bcount = 0;
      var btext = '';
      var bparas: any[] = [];
      try {
        bparas = bc.GetAllParagraphs() || [];
        bcount = bparas.length;
        for (var q = 0; q < bparas.length; q++) {
          btext += (q ? '\n' : '') + String(bparas[q].GetText() || '');
        }
      } catch (e) {}
      blocks.push({ tag: btag, internalId: binternal, text: btext, paragraphCount: bcount });
    }
  } catch (e) {}

  var stateXml: string | null = null;
  var stateXmlCount = 0;
  try {
    var mgr = d.GetCustomXmlParts();
    var parts = mgr.GetByNamespace(ns) || [];
    stateXmlCount = parts.length;
    if (parts.length > 0) {
      try {
        stateXml = String(parts[0].GetXml() || '');
      } catch (e) {}
    }
  } catch (e) {}

  return {
    documentId: args.docIdHint || '',
    stateXml: stateXml,
    stateXmlCount: stateXmlCount,
    paragraphs: outParas,
    blockControls: blocks,
  } as any;
}

// Функция выполняется внутри контекста ONLYOFFICE.
function applyPlanCommand(): any {
  var args: any = (typeof Asc !== 'undefined' && Asc.scope && Asc.scope.args) ? Asc.scope.args : {};
  var d = Api.GetDocument();
  var ns = args.ns;
  var plan = args.plan;
  var tagPrefix = 'bibg:';
  var listTag = args.listTag || 'biblist';
  var plainCopy = plan.plainCopy || null;
  var stateXml: string | null = args.stateXml || null;

  function collapse(s: any): string {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }
  function elementText(el: any): string {
    if (!el) return '';
    var cls = '';
    try {
      cls = el.GetClassType ? el.GetClassType() : '';
    } catch (e) {}
    if (cls === 'inlineLvlSdt' || cls === 'blockLvlSdt') {
      var s = '';
      try {
        var n = el.GetElementsCount ? el.GetElementsCount() : 0;
        for (var i = 0; i < n; i++) s += elementText(el.GetElement(i));
      } catch (e) {}
      return s;
    }
    try {
      if (typeof el.GetText === 'function') return String(el.GetText() || '');
    } catch (e) {}
    return '';
  }
  function getTag(el: any): string {
    try {
      return String(el.GetTag() || '');
    } catch (e) {
      return '';
    }
  }
  function getInternal(el: any): string {
    try {
      return el.GetInternalId ? String(el.GetInternalId()) : '';
    } catch (e) {
      return '';
    }
  }
  function classType(el: any): string {
    try {
      return el && el.GetClassType ? String(el.GetClassType()) : '';
    } catch (e) {
      return '';
    }
  }
  function isInline(el: any): boolean {
    return classType(el) === 'inlineLvlSdt';
  }
  function isBlock(el: any): boolean {
    return classType(el) === 'blockLvlSdt';
  }

  function getStateInfo(): { version: number | null; revision: number | null; count: number; parts: any[] } {
    try {
      var mgr = d.GetCustomXmlParts();
      var parts = mgr.GetByNamespace(ns) || [];
      if (!parts.length) return { version: null, revision: null, count: 0, parts: [] };
      var xml = String(parts[0].GetXml() || '');
      var vm = /\bschemaVersion="(\d+)"/.exec(xml);
      var rm = /\brevision="(\d+)"/.exec(xml);
      return {
        version: vm ? Number(vm[1]) : null,
        revision: rm ? Number(rm[1]) : null,
        count: parts.length,
        parts: parts,
      };
    } catch (e) {
      return { version: null, revision: null, count: 0, parts: [] };
    }
  }

  // 1. Проверка версии и ревизии XML состояния до первого изменения.
  var stateInfo = getStateInfo();
  if (!(plainCopy && plainCopy.removeStateXml)) {
    if (stateInfo.version !== null && stateInfo.version !== 1) {
      throw new Error('Неподдерживаемая версия схемы состояния: ' + stateInfo.version + '. Запись запрещена.');
    }
    if (stateInfo.count > 1) {
      throw new Error('В документе несколько XML-частей состояния. Запись заблокирована.');
    }
    if (stateInfo.count === 1 && stateInfo.revision !== null && stateInfo.revision !== plan.expectedRevision) {
      throw new Error(
        'Ревизия документа изменилась: ожидалась ' + plan.expectedRevision + ', текущая ' + stateInfo.revision + '.',
      );
    }
  }

  function buildRun(r: any): any {
    var run = Api.CreateRun();
    if (!r) return run;
    if (r.bold) {
      try {
        run.SetBold(true);
      } catch (e) {}
    }
    if (r.italic) {
      try {
        run.SetItalic(true);
      } catch (e) {}
    }
    if (r.underline) {
      try {
        run.SetUnderline(true);
      } catch (e) {}
    }
    if (r.strikeout) {
      try {
        run.SetStrikeout(true);
      } catch (e) {}
    }
    if (r.smallCaps) {
      try {
        run.SetSmallCaps(true);
      } catch (e) {}
    }
    if (r.vertAlign) {
      try {
        run.SetVertAlign(r.vertAlign);
      } catch (e) {}
    }
    if (r.fontFamily) {
      try {
        run.SetFontFamily(r.fontFamily);
      } catch (e) {}
    }
    if (r.fontSizePt) {
      try {
        run.SetFontSize(Math.round(Number(r.fontSizePt) * 2));
      } catch (e) {}
    }
    run.AddText(String(r.text === undefined || r.text === null ? '' : r.text));
    return run;
  }

  function fillInline(sdt: any, runs: any[]): void {
    try {
      sdt.RemoveAllElements();
    } catch (e) {}
    if (!runs || !runs.length) {
      var empty = Api.CreateRun();
      empty.AddText('');
      sdt.Push(empty);
      return;
    }
    for (var i = 0; i < runs.length; i++) sdt.Push(buildRun(runs[i]));
  }

  function buildParagraph(runs: any[], fmt: any): any {
    var p = Api.CreateParagraph();
    fmt = fmt || {};
    if (fmt.alignment) {
      var jc = fmt.alignment === 'justify' ? 'both' : fmt.alignment;
      try {
        p.SetJc(jc);
      } catch (e) {}
    }
    if (fmt.lineSpacing) {
      try {
        p.SetSpacingLine(Math.round(Number(fmt.lineSpacing) * 240), 'auto');
      } catch (e) {}
    }
    if (fmt.spaceBeforePt) {
      try {
        p.SetSpacingBefore(Math.round(Number(fmt.spaceBeforePt) * 20));
      } catch (e) {}
    }
    if (fmt.spaceAfterPt) {
      try {
        p.SetSpacingAfter(Math.round(Number(fmt.spaceAfterPt) * 20));
      } catch (e) {}
    }
    if (fmt.leftIndentPt) {
      try {
        p.SetIndLeft(Math.round(Number(fmt.leftIndentPt) * 20));
      } catch (e) {}
    }
    if (fmt.hangingIndentPt) {
      try {
        p.SetIndFirstLine(Math.round(Number(fmt.hangingIndentPt) * 20));
      } catch (e) {}
    }
    if (fmt.firstLineIndentPt) {
      try {
        p.SetIndFirstLine(Math.round(Number(fmt.firstLineIndentPt) * 20));
      } catch (e) {}
    }
    if (!runs || !runs.length) {
      var er = Api.CreateRun();
      er.AddText('');
      p.Push(er);
      return p;
    }
    for (var i = 0; i < runs.length; i++) {
      var rdef: any = {};
      for (var key in runs[i] || {}) rdef[key] = runs[i][key];
      if (!rdef.fontFamily && fmt.fontFamily) rdef.fontFamily = fmt.fontFamily;
      if (!rdef.fontSizePt && fmt.fontSizePt) rdef.fontSizePt = fmt.fontSizePt;
      if (!rdef.bold && fmt.bold) rdef.bold = true;
      if (!rdef.italic && fmt.italic) rdef.italic = true;
      p.Push(buildRun(rdef));
    }
    return p;
  }

  function createListBlock(lw: any): any {
    var sdt = Api.CreateBlockLvlSdt();
    try {
      sdt.SetTag(lw.tag || listTag);
    } catch (e) {}
    try {
      sdt.SetAlias('Список литературы');
    } catch (e) {}
    try {
      sdt.SetAppearance('hidden');
    } catch (e) {}
    try {
      sdt.RemoveAllElements();
    } catch (e) {}
    var paras = lw.paragraphs && lw.paragraphs.length ? lw.paragraphs : [[]];
    for (var i = 0; i < paras.length; i++) {
      sdt.Push(buildParagraph(paras[i] || [], lw.paragraphFormat || {}));
    }
    return sdt;
  }

  function fillListBlock(sdt: any, lw: any): void {
    try {
      sdt.RemoveAllElements();
    } catch (e) {}
    var paras = lw.paragraphs && lw.paragraphs.length ? lw.paragraphs : [[]];
    for (var i = 0; i < paras.length; i++) {
      sdt.Push(buildParagraph(paras[i] || [], lw.paragraphFormat || {}));
    }
    if (lw.paragraphFormat && lw.paragraphFormat.fontFamily) {
      try {
        sdt.SetAlias(lw.heading || 'Список литературы');
      } catch (e) {}
    }
  }

  function findInline(sel: any): any {
    var paras = d.GetAllParagraphs() || [];
    var candidates: any[] = [];
    for (var i = 0; i < paras.length; i++) {
      var p = paras[i];
      var count = 0;
      try {
        count = p.GetElementsCount ? p.GetElementsCount() : 0;
      } catch (e) {
        count = 0;
      }
      var occ: Record<string, number> = {};
      for (var e = 0; e < count; e++) {
        var el = p.GetElement(e);
        if (!isInline(el)) continue;
        var tag = getTag(el);
        var occurrence = occ[tag] || 0;
        occ[tag] = occurrence + 1;
        var cand = {
          p: p,
          el: el,
          elIndex: e,
          tag: tag,
          internalId: getInternal(el),
          occurrence: occurrence,
        };
        if (sel.internalId && cand.internalId === sel.internalId) return cand;
        candidates.push(cand);
      }
    }
    if (sel.oldTag) {
      for (var k = 0; k < candidates.length; k++) {
        var c = candidates[k];
        if (c.tag !== sel.oldTag) continue;
        if (sel.occurrence === undefined || c.occurrence === sel.occurrence) return c;
      }
    }
    return null;
  }

  function findBlock(sel: any): any {
    var all = d.GetAllContentControls() || [];
    for (var i = 0; i < all.length; i++) {
      var c = all[i];
      if (!isBlock(c)) continue;
      if (sel.internalId && getInternal(c) === sel.internalId) return c;
    }
    for (var j = 0; j < all.length; j++) {
      var c2 = all[j];
      if (!isBlock(c2)) continue;
      if (!sel.internalId && sel.tag && getTag(c2) === sel.tag) return c2;
    }
    return null;
  }

  function findTextRange(p: any, oldText: string, matchIndex: number): any {
    var count = 0;
    try {
      count = p.GetElementsCount ? p.GetElementsCount() : 0;
    } catch (e) {
      count = 0;
    }
    var parts: any[] = [];
    var full = '';
    for (var i = 0; i < count; i++) {
      var el = p.GetElement(i);
      var t = elementText(el);
      parts.push({ el: el, text: t, start: full.length });
      full += t;
    }
    var searchFrom = 0;
    var idx = -1;
    for (var n = 0; n <= matchIndex; n++) {
      idx = full.indexOf(oldText, searchFrom);
      if (idx < 0) return null;
      searchFrom = idx + oldText.length;
    }
    for (var e = 0; e < parts.length; e++) {
      var info = parts[e];
      if (idx >= info.start && idx < info.start + info.text.length) {
        var off = idx - info.start;
        if (off + oldText.length <= info.text.length) {
          return { elIndex: e, offset: off, el: info.el };
        }
        return null; // совпадение разорвано между фрагментами
      }
    }
    return null;
  }

  function replaceRangeWithElement(p: any, elIndex: number, offset: number, length: number, element: any): void {
    var el = p.GetElement(elIndex);
    if (classType(el) !== 'run') {
      throw new Error('Ручная ссылка находится внутри нетекстового элемента; замените её вручную.');
    }
    var text = elementText(el);
    var beforeText = text.slice(0, offset);
    var afterText = text.slice(offset + length);
    var beforeRun: any = null;
    var afterRun: any = null;
    if (beforeText) {
      beforeRun = el.Copy();
      beforeRun.SetText(beforeText);
    }
    if (afterText) {
      afterRun = el.Copy();
      afterRun.SetText(afterText);
    }
    p.RemoveElement(elIndex);
    var pos = elIndex;
    if (beforeRun) {
      p.AddElement(beforeRun, pos);
      pos++;
    }
    p.AddElement(element, pos);
    pos++;
    if (afterRun) p.AddElement(afterRun, pos);
  }

  function removeTextRange(p: any, elIndex: number, offset: number, length: number): void {
    var el = p.GetElement(elIndex);
    if (classType(el) !== 'run') throw new Error('Невозможно удалить служебный маркер.');
    var text = elementText(el);
    var beforeText = text.slice(0, offset);
    var afterText = text.slice(offset + length);
    if (!beforeText && !afterText) {
      p.RemoveElement(elIndex);
      return;
    }
    if (beforeText && afterText) {
      var afterRun = el.Copy();
      afterRun.SetText(afterText);
      el.SetText(beforeText);
      p.AddElement(afterRun, elIndex + 1);
      return;
    }
    el.SetText(beforeText || afterText);
  }

  function makeMarker(): string {
    return '\u2063BIB' + String(Date.now()) + String(Math.floor(Math.random() * 1000000));
  }

  function locateMarker(marker: string): any {
    var paras = d.GetAllParagraphs() || [];
    for (var i = 0; i < paras.length; i++) {
      var p = paras[i];
      var txt = '';
      try {
        txt = String(p.GetText() || '');
      } catch (e) {}
      if (txt.indexOf(marker) < 0) continue;
      var count = 0;
      try {
        count = p.GetElementsCount ? p.GetElementsCount() : 0;
      } catch (e) {}
      for (var j = 0; j < count; j++) {
        var el = p.GetElement(j);
        var et = elementText(el);
        var off = et.indexOf(marker);
        if (off >= 0) return { p: p, elIndex: j, offset: off, el: el };
      }
    }
    return null;
  }

  function removeMarkerInside(el: any, marker: string): boolean {
    var cls = classType(el);
    if (cls === 'run') {
      var t = elementText(el);
      var at = t.indexOf(marker);
      if (at < 0) return false;
      try {
        el.SetText(t.slice(0, at) + t.slice(at + marker.length));
        return true;
      } catch (e) {
        return false;
      }
    }
    if (cls === 'inlineLvlSdt' || cls === 'blockLvlSdt') {
      var n = 0;
      try {
        n = el.GetElementsCount ? el.GetElementsCount() : 0;
      } catch (e) {
        n = 0;
      }
      for (var i = 0; i < n; i++) {
        if (removeMarkerInside(el.GetElement(i), marker)) return true;
      }
    }
    return false;
  }

  function insertInlineAtCursor(sdt: any): void {
    // Если курсор находится внутри существующего inline-SDT (например, в начале абзаца
    // со ссылкой), EnterText помещает маркер внутрь этого элемента, и заменить его на
    // соседний SDT нельзя. Вставляем новый элемент как соседний перед текущим.
    var cur = null;
    try {
      cur = d.GetCurrentContentControl ? d.GetCurrentContentControl() : null;
    } catch (e) {
      cur = null;
    }
    if (isInline(cur)) {
      var curId = getInternal(cur);
      var curTag = getTag(cur);
      var paras = (function () {
        try {
          return d.GetAllParagraphs() || [];
        } catch (e) {
          return [];
        }
      })();
      for (var pi = 0; pi < paras.length; pi++) {
        var pp = paras[pi];
        var pcount = 0;
        try {
          pcount = pp.GetElementsCount ? pp.GetElementsCount() : 0;
        } catch (e) {
          pcount = 0;
        }
        for (var ej = 0; ej < pcount; ej++) {
          var cand = pp.GetElement(ej);
          if (!isInline(cand)) continue;
          var same = cand === cur;
          if (!same && curId && getInternal(cand) === curId) same = true;
          if (!same && !curId && curTag && getTag(cand) === curTag) same = true;
          if (same) {
            pp.AddElement(sdt, ej);
            return;
          }
        }
      }
    }
    var marker = makeMarker();
    d.EnterText(marker);
    var loc = locateMarker(marker);
    if (!loc) throw new Error('Не удалось определить позицию курсора для вставки ссылки.');
    if (isInline(loc.el)) {
      // Маркер оказался внутри вложенного inline-SDT (например, курсор в существующей
      // ссылке): убираем маркер из его текста и вставляем новый SDT перед ним.
      if (!removeMarkerInside(loc.el, marker)) {
        throw new Error('Не удалось очистить позицию вставки внутри существующей ссылки.');
      }
      loc.p.AddElement(sdt, loc.elIndex);
      return;
    }
    replaceRangeWithElement(loc.p, loc.elIndex, loc.offset, marker.length, sdt);
  }

  function findTopLevelIndexWithMarker(marker: string): number {
    var count = 0;
    try {
      count = d.GetElementsCount ? d.GetElementsCount() : 0;
    } catch (e) {
      count = 0;
    }
    for (var i = 0; i < count; i++) {
      var el = d.GetElement(i);
      var t = '';
      try {
        t = String(el.GetText ? el.GetText() : elementText(el));
      } catch (e) {
        t = elementText(el);
      }
      if (t.indexOf(marker) >= 0) return i;
    }
    return -1;
  }

  function insertListAtCursor(sdt: any): void {
    var marker = makeMarker();
    d.EnterText(marker);
    var loc = locateMarker(marker);
    var topIdx = findTopLevelIndexWithMarker(marker);
    if (loc) {
      removeTextRange(loc.p, loc.elIndex, loc.offset, marker.length);
    }
    var insertPos = topIdx >= 0 ? topIdx + 1 : d.GetElementsCount ? d.GetElementsCount() : 0;
    try {
      d.AddElement(insertPos, sdt);
    } catch (e) {
      d.Push(sdt);
    }
  }

  // 2. Применение операций с группами цитирования.
  var groupWrites = plan.groupWrites || [];
  for (var gi = 0; gi < groupWrites.length; gi++) {
    var gw = groupWrites[gi];
    if (gw.kind === 'update') {
      var upd = findInline({ internalId: gw.internalId, oldTag: gw.oldTag, occurrence: gw.occurrence });
      if (!upd) throw new Error('Группа цитирования не найдена: ' + String(gw.oldTag || gw.citationId));
      if (gw.newTag) {
        try {
          upd.el.SetTag(gw.newTag);
        } catch (e) {}
      }
      fillInline(upd.el, gw.runs || []);
    } else if (gw.kind === 'remove') {
      var rem = findInline({ internalId: gw.internalId, oldTag: gw.oldTag, occurrence: gw.occurrence });
      if (!rem) throw new Error('Удаляемая группа цитирования не найдена: ' + String(gw.oldTag || gw.citationId));
      rem.el.Delete();
    } else if (gw.kind === 'insert') {
      var sdt = Api.CreateInlineLvlSdt();
      try {
        sdt.SetTag(gw.newTag || tagPrefix + gw.citationId);
      } catch (e) {}
      try {
        sdt.SetAlias('Ссылка');
      } catch (e) {}
      try {
        sdt.SetAppearance('hidden');
      } catch (e) {}
      fillInline(sdt, gw.runs || []);
      if (gw.replaceText) {
        var paras = d.GetAllParagraphs() || [];
        var rp = paras[gw.replaceText.paragraphIndex];
        if (!rp) throw new Error('Абзац для замены ручной ссылки не найден.');
        var range = findTextRange(rp, gw.replaceText.oldText, gw.replaceText.matchIndex || 0);
        if (!range) {
          throw new Error(
            'Не найден текст ручной ссылки для замены: ' + String(gw.replaceText.oldText) + '. Замените её вручную.',
          );
        }
        replaceRangeWithElement(rp, range.elIndex, range.offset, gw.replaceText.oldText.length, sdt);
      } else {
        insertInlineAtCursor(sdt);
      }
    }
  }

  // 3. Единый список литературы.
  var lw = plan.listWrite;
  if (lw) {
    if (lw.action === 'update') {
      var lb = findBlock({ tag: lw.tag || listTag, internalId: lw.internalId });
      if (!lb) throw new Error('Список литературы не найден для обновления.');
      fillListBlock(lb, lw);
    } else if (lw.action === 'delete') {
      var delBlock = findBlock({ tag: lw.tag || listTag, internalId: lw.internalId });
      if (delBlock) delBlock.Delete();
    } else if (lw.action === 'create') {
      var newBlock = createListBlock(lw);
      insertListAtCursor(newBlock);
    } else if (lw.action === 'move') {
      var oldBlock = findBlock({ tag: lw.tag || listTag, internalId: lw.internalId });
      var movedBlock = createListBlock(lw);
      insertListAtCursor(movedBlock);
      if (oldBlock) {
        try {
          oldBlock.Delete();
        } catch (e) {}
      }
    } else if (lw.action === 'replace') {
      var texts: string[] = lw.replaceParagraphTexts || [];
      var targetIndexes: number[] = [];
      var topCount = 0;
      try {
        topCount = d.GetElementsCount ? d.GetElementsCount() : 0;
      } catch (e) {
        topCount = 0;
      }
      var searchFrom = 0;
      for (var ti = 0; ti < texts.length; ti++) {
        var targetText = collapse(texts[ti]);
        var found = -1;
        for (var ei = searchFrom; ei < topCount; ei++) {
          var el = d.GetElement(ei);
          if (classType(el) !== 'paragraph') continue;
          var ptxt = '';
          try {
            ptxt = String(el.GetText() || '');
          } catch (e) {}
          if (collapse(ptxt) === targetText) {
            found = ei;
            break;
          }
        }
        if (found < 0) {
          throw new Error('Абзац старого списка не найден: ' + targetText.slice(0, 60));
        }
        targetIndexes.push(found);
        searchFrom = found + 1;
      }
      if (!targetIndexes.length) {
        var fallbackBlock = createListBlock(lw);
        insertListAtCursor(fallbackBlock);
      } else {
        for (var di = targetIndexes.length - 1; di >= 0; di--) {
          var delEl = d.GetElement(targetIndexes[di]);
          try {
            if (typeof delEl.Delete === 'function') delEl.Delete();
            else d.RemoveElement(targetIndexes[di]);
          } catch (e) {
            d.RemoveElement(targetIndexes[di]);
          }
        }
        var insertAt = Math.min.apply(null, targetIndexes);
        var replacedBlock = createListBlock(lw);
        try {
          d.AddElement(insertAt, replacedBlock);
        } catch (e) {
          d.Push(replacedBlock);
        }
      }
    }
  }

  // 4. Публикационная копия: развернуть служебные элементы и удалить XML состояния.
  if (plainCopy) {
    var tagsMap: Record<string, boolean> = {};
    var unwrapTags = plainCopy.unwrapGroupTags || [];
    for (var ui = 0; ui < unwrapTags.length; ui++) tagsMap[unwrapTags[ui]] = true;
    if (unwrapTags.length) {
      var allParas = d.GetAllParagraphs() || [];
      for (var pi = 0; pi < allParas.length; pi++) {
        var para = allParas[pi];
        var ej = 0;
        while (ej < (para.GetElementsCount ? para.GetElementsCount() : 0)) {
          var elem = para.GetElement(ej);
          if (isInline(elem) && tagsMap[getTag(elem)]) {
            var childCopies: any[] = [];
            var childCount = elem.GetElementsCount ? elem.GetElementsCount() : 0;
            for (var ci = 0; ci < childCount; ci++) {
              var child = elem.GetElement(ci);
              childCopies.push(child.Copy());
            }
            para.RemoveElement(ej);
            for (var ck = 0; ck < childCopies.length; ck++) {
              para.AddElement(childCopies[ck], ej + ck);
            }
            ej += childCopies.length;
          } else {
            ej++;
          }
        }
      }
    }
    if (plainCopy.unwrapListTag) {
      var tc = 0;
      try {
        tc = d.GetElementsCount ? d.GetElementsCount() : 0;
      } catch (e) {
        tc = 0;
      }
      for (var li = tc - 1; li >= 0; li--) {
        var lel = d.GetElement(li);
        if (!isBlock(lel)) continue;
        if (getTag(lel) !== plainCopy.unwrapListTag) continue;
        var lparas = [];
        try {
          lparas = lel.GetAllParagraphs() || [];
        } catch (e) {}
        var lcopies: any[] = [];
        for (var lp = 0; lp < lparas.length; lp++) lcopies.push(lparas[lp].Copy());
        for (var lk = 0; lk < lcopies.length; lk++) {
          try {
            d.AddElement(li + lk, lcopies[lk]);
          } catch (e) {
            d.Push(lcopies[lk]);
          }
        }
        var blockPos = li + lcopies.length;
        try {
          var blk = d.GetElement(blockPos);
          if (typeof blk.Delete === 'function') blk.Delete();
          else d.RemoveElement(blockPos);
        } catch (e) {
          try {
            d.RemoveElement(blockPos);
          } catch (err) {}
        }
      }
    }
  }

  // 5. Обновление или удаление XML состояния (последним этапом, в той же транзакции).
  var mgr = d.GetCustomXmlParts();
  if (plainCopy && plainCopy.removeStateXml) {
    var oldParts = mgr.GetByNamespace(ns) || [];
    for (var oi = 0; oi < oldParts.length; oi++) {
      try {
        oldParts[oi].Delete();
      } catch (e) {}
    }
  } else if (stateXml) {
    var curParts = mgr.GetByNamespace(ns) || [];
    if (curParts.length === 0) {
      mgr.Add(stateXml);
    } else if (curParts.length === 1) {
      var updated = curParts[0].UpdateElement('/bib:state', stateXml);
      if (updated === false) throw new Error('Редактор отклонил обновление XML состояния.');
    } else {
      throw new Error('В документе несколько XML-частей состояния.');
    }
    var afterInfo = getStateInfo();
    if (afterInfo.revision !== null && afterInfo.revision !== plan.state.revision) {
      throw new Error('Ревизия состояния после записи не совпала с ожидаемой.');
    }
  }

  return { ok: true, revision: stateXml ? plan.state.revision : null };
}

export function createOnlyOfficeBridge(plugin?: PluginLike): WriteBackend {
  const getP = () => getPlugin(plugin);
  const bridge: WriteBackend = {
    capabilities: { atomicTransaction: true, undo: true },
    async readRaw(): Promise<RawDocument> {
      const p = getP();
      const hint = p.info && typeof p.info.documentId === 'string' ? p.info.documentId : '';
      return await callEditorCommand<RawDocument>(
        readRawCommand,
        { ns: BIB_NAMESPACE, docIdHint: hint },
        20000,
        p,
      );
    },
    async readSnapshot(): Promise<Snapshot> {
      const raw = await this.readRaw();
      return buildSnapshotFromRaw(raw);
    },
    async apply(plan: WritePlan): Promise<ApplyOutcome> {
      const p = getP();
      const args: Record<string, unknown> = {
        ns: BIB_NAMESPACE,
        listTag: LIST_TAG,
        rootTag: STATE_ROOT_TAG,
        plan: JSON.parse(JSON.stringify(plan)),
      };
      if (!(plan.plainCopy && plan.plainCopy.removeStateXml)) {
        args.stateXml = encode(plan.state);
      }
      try {
        const res = await callEditorCommand<any>(applyPlanCommand, args, 30000, p);
        if (!res || res.ok !== true) {
          return { ok: false, error: 'Редактор не подтвердил запись изменений.', failedStage: 'commit', rolledBack: true };
        }
        return { ok: true };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { ok: false, error: msg, failedStage: 'commit', rolledBack: true };
      }
    },
    async undo(): Promise<boolean> {
      try {
        await callMethod('Undo', null, 5000, getP());
        return true;
      } catch {
        return false;
      }
    },
  };
  return bridge;
}

export function installOnlyOfficeBridge(plugin?: PluginLike): WriteBackend {
  const bridge = createOnlyOfficeBridge(plugin);
  setOfficeBridge(bridge);
  setWriteBackend(bridge);
  return bridge;
}

export async function getCurrentContentControlTag(plugin?: PluginLike): Promise<string> {
  try {
    const res = await callMethod<any>('GetCurrentContentControlPr', null, 3000, plugin);
    return res && typeof res.Tag === 'string' ? res.Tag : '';
  } catch {
    return '';
  }
}

export async function focusEditor(plugin?: PluginLike): Promise<void> {
  try {
    await callMethod('FocusEditor', null, 2000, plugin);
  } catch {
    // Фокус мог уже быть в редакторе.
  }
}

export async function getSelectedText(plugin?: PluginLike): Promise<string> {
  try {
    const res = await callMethod<unknown>('GetSelectedText', null, 3000, plugin);
    return typeof res === 'string' ? res : '';
  } catch {
    return '';
  }
}

export async function restoreEditorCursor(plugin?: PluginLike): Promise<void> {
  try {
    await focusEditor(plugin);
  } catch {
    // ignore
  }
}
