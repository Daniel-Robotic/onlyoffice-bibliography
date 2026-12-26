import { describe, expect, it } from 'vitest';
import { encode } from '../src/document/codec';
import { createDefaultState } from '../src/document/defaults';
import {
  CITATION_TAG_PREFIX,
  SCHEMA_VERSION,
  type DocumentState,
  type Snapshot,
  type Source,
  type WritePlan,
} from '../src/document/model';
import { buildSnapshotFromRaw } from '../src/onlyoffice/document';
import type { ApplyOutcome, RawDocument, WriteBackend } from '../src/onlyoffice/bridge';
import { applyPlan } from '../src/onlyoffice/write';

function baseState(): DocumentState {
  const state = createDefaultState('doc-recovery');
  const sources: Source[] = [
    { id: 's1', type: 'book', mode: 'structured', fields: { title: 'Книга 1', language: 'ru' } },
    { id: 's2', type: 'journalArticle', mode: 'structured', fields: { title: 'Статья 2', language: 'ru' } },
  ];
  state.sources = sources;
  state.citations = [{ id: 'g1', items: [{ sourceId: 's1' }, { sourceId: 's2' }] }];
  return state;
}

function initialRaw(state: DocumentState): RawDocument {
  return {
    documentId: state.documentId,
    stateXml: encode(state),
    stateXmlCount: 1,
    paragraphs: [
      {
        text: 'Текст [1]',
        inlineControls: [
          { tag: `${CITATION_TAG_PREFIX}g1`, internalId: '1_1', text: '[1]' },
          { tag: 'foreign:tag', internalId: '1_2', text: 'чужой' },
        ],
      },
    ],
    blockControls: [],
  };
}

function makePlan(state: DocumentState, mutate: (s: DocumentState) => void, patch: Partial<WritePlan> = {}): WritePlan {
  const next = JSON.parse(JSON.stringify(state)) as DocumentState;
  next.revision = state.revision + 1;
  mutate(next);
  const runs = [{ text: '[1, 2]' }];
  return {
    expectedRevision: state.revision,
    documentId: state.documentId,
    state: next,
    kind: 'normal',
    groupWrites: [
      {
        kind: 'update',
        citationId: 'g1',
        internalId: '1_1',
        oldTag: `${CITATION_TAG_PREFIX}g1`,
        newTag: `${CITATION_TAG_PREFIX}g1`,
        runs,
      },
    ],
    expectedGroupTexts: { g1: '[1, 2]' },
    ...patch,
  };
}

class MockBackend implements WriteBackend {
  raw: RawDocument;
  capabilities: { atomicTransaction: boolean; undo: boolean };
  applyCalls = 0;
  readCalls = 0;
  undoAvailable: boolean;
  private history: RawDocument[] = [];
  failAt?: 'text' | 'list' | 'xml';
  corruptAfterApply = false;

  constructor(
    raw: RawDocument,
    opts: {
      atomicTransaction?: boolean;
      undo?: boolean;
      failAt?: 'text' | 'list' | 'xml';
      corruptAfterApply?: boolean;
    } = {},
  ) {
    this.raw = JSON.parse(JSON.stringify(raw));
    this.capabilities = {
      atomicTransaction: opts.atomicTransaction ?? true,
      undo: opts.undo ?? true,
    };
    this.undoAvailable = this.capabilities.undo;
    this.failAt = opts.failAt;
    this.corruptAfterApply = opts.corruptAfterApply ?? false;
  }

  async readRaw(): Promise<RawDocument> {
    return JSON.parse(JSON.stringify(this.raw));
  }

  async readSnapshot(): Promise<Snapshot> {
    this.readCalls += 1;
    return buildSnapshotFromRaw(JSON.parse(JSON.stringify(this.raw)));
  }

  async undo(): Promise<boolean> {
    if (!this.capabilities.undo || !this.undoAvailable || this.history.length === 0) return false;
    const prev = this.history.pop();
    if (!prev) return false;
    this.raw = prev;
    this.undoAvailable = false;
    return true;
  }

  async apply(plan: WritePlan): Promise<ApplyOutcome> {
    this.applyCalls += 1;
    const before = JSON.parse(JSON.stringify(this.raw)) as RawDocument;
    this.history.push(before);
    this.undoAvailable = this.capabilities.undo;
    const raw = this.raw;

    const failIf = (stage: 'text' | 'list' | 'xml'): ApplyOutcome | null => {
      if (this.failAt !== stage) return null;
      if (this.capabilities.atomicTransaction) {
        this.raw = before;
        return { ok: false, failedStage: stage, rolledBack: true, error: `сбой после этапа ${stage}` };
      }
      return { ok: false, failedStage: stage, rolledBack: false, error: `сбой после этапа ${stage}` };
    };

    // Этап text
    for (const gw of plan.groupWrites) {
      const para = raw.paragraphs[0];
      const idx = para.inlineControls.findIndex(
        (c) => c.internalId === gw.internalId || c.tag === gw.oldTag,
      );
      if (gw.kind === 'remove') {
        if (idx >= 0) para.inlineControls.splice(idx, 1);
      } else if (gw.kind === 'update') {
        if (idx >= 0) {
          const c = para.inlineControls[idx];
          c.tag = gw.newTag || c.tag;
          c.text = (gw.runs || []).map((r) => r.text).join('');
        }
      } else if (gw.kind === 'insert') {
        para.inlineControls.push({
          tag: gw.newTag || gw.oldTag || '',
          internalId: `new_${para.inlineControls.length + 1}`,
          text: (gw.runs || []).map((r) => r.text).join(''),
        });
      }
    }
    const f1 = failIf('text');
    if (f1) return f1;

    // Этап list
    if (plan.listWrite) {
      const lw = plan.listWrite;
      if (lw.action === 'create' || lw.action === 'move') {
        raw.blockControls = raw.blockControls.filter((b) => b.tag !== lw.tag);
        raw.blockControls.push({ tag: lw.tag, internalId: lw.internalId || 'blk_1', paragraphCount: lw.paragraphs.length });
      } else if (lw.action === 'update') {
        const b = raw.blockControls.find((x) => x.tag === lw.tag || x.internalId === lw.internalId);
        if (b) b.paragraphCount = lw.paragraphs.length;
        else raw.blockControls.push({ tag: lw.tag, internalId: 'blk_1', paragraphCount: lw.paragraphs.length });
      }
    }
    const f2 = failIf('list');
    if (f2) return f2;

    // Этап xml
    if (this.corruptAfterApply) {
      // Намеренно оставляем старую версию состояния: проверка после записи должна провалиться.
    } else if (plan.plainCopy?.removeStateXml) {
      raw.stateXml = null;
      raw.stateXmlCount = 0;
    } else {
      raw.stateXml = encode(plan.state);
      raw.stateXmlCount = 1;
    }
    const f3 = failIf('xml');
    if (f3) return f3;

    return { ok: true };
  }
}

describe('applyPlan: защита, ревизии и восстановление', () => {
  it('несовпадение ревизии: ноль записей и понятная ошибка', async () => {
    const state = baseState();
    state.revision = 5;
    const backend = new MockBackend(initialRaw(state));
    const plan = makePlan(state, () => {});
    plan.expectedRevision = 4;
    plan.state.revision = 5;
    const res = await applyPlan(plan, backend);
    expect(res.ok).toBe(false);
    expect(res.code).toBe('REVISION_MISMATCH');
    expect(res.wrote).toBe(false);
    expect(backend.applyCalls).toBe(0);
    expect(backend.raw).toEqual(initialRaw(state));
  });

  it('отказ от резервной копии при неатомарном backend: ноль записей до подтверждения', async () => {
    const state = baseState();
    const backend = new MockBackend(initialRaw(state), { atomicTransaction: false, undo: false });
    const plan = makePlan(state, (s) => {
      s.sources[0].fields.title = 'Изменено';
    }, { guard: { requiresBackupConfirmation: true, confirmedBackup: false } });
    const res = await applyPlan(plan, backend);
    expect(res.ok).toBe(false);
    expect(res.code).toBe('BACKUP_REQUIRED');
    expect(res.wrote).toBe(false);
    expect(backend.applyCalls).toBe(0);
    expect(backend.raw).toEqual(initialRaw(state));
  });

  it('неатомарный backend без подтверждения копии вообще не начинает запись', async () => {
    const state = baseState();
    const backend = new MockBackend(initialRaw(state), { atomicTransaction: false, undo: false });
    const plan = makePlan(state, () => {});
    const res = await applyPlan(plan, backend);
    expect(res.code).toBe('BACKUP_REQUIRED');
    expect(backend.applyCalls).toBe(0);
  });

  it('миграция и публикационная копия требуют подтверждённой копии', async () => {
    const state = baseState();
    for (const kind of ['migration', 'plainCopy'] as const) {
      const backend = new MockBackend(initialRaw(state));
      const plan = makePlan(state, () => {}, { kind });
      const res = await applyPlan(plan, backend);
      expect(res.code).toBe('COPY_CONFIRMATION_REQUIRED');
      expect(res.wrote).toBe(false);
      expect(backend.applyCalls).toBe(0);
    }
  });

  it('сбой после каждого этапа в атомарном backend: откат и отсутствие ложного успеха', async () => {
    for (const stage of ['text', 'list', 'xml'] as const) {
      const state = baseState();
      const backend = new MockBackend(initialRaw(state), { failAt: stage, undo: true });
      const plan = makePlan(state, (s) => {
        s.sources[0].fields.title = 'Новое название';
      });
      const res = await applyPlan(plan, backend);
      expect(res.ok).toBe(false);
      expect(res.wrote).toBe(false);
      expect(res.rolledBack).toBe(true);
      expect(res.code).toBe('ROLLED_BACK');
      expect(res.failedStage).toBe(stage);
      expect(res.message).toContain(stage);
      // состояние документа не изменилось
      expect(backend.raw).toEqual(initialRaw(state));
      const snap = await backend.readSnapshot();
      expect(snap.state).toEqual(state);
    }
  });

  it('сбой в неатомарном backend с подтверждённой копией: не выдаёт успех и требует восстановления', async () => {
    for (const stage of ['text', 'list', 'xml'] as const) {
      const state = baseState();
      const backend = new MockBackend(initialRaw(state), {
        atomicTransaction: false,
        undo: false,
        failAt: stage,
      });
      const plan = makePlan(state, (s) => {
        s.sources[0].fields.title = 'Новое название';
      }, { guard: { confirmedBackup: true } });
      const res = await applyPlan(plan, backend);
      expect(res.ok).toBe(false);
      expect(res.recoveryRequired).toBe(true);
      expect(res.rolledBack).toBe(false);
      expect(res.code).toBe('RECOVERY_REQUIRED');
      expect(res.failedStage).toBe(stage);
      // резервная копия (исходный raw) не изменяется backend'ом
      expect(initialRaw(state).stateXml).toContain('Книга 1');
    }
  });

  it('успешная запись: ревизия увеличивается, состояние и текст перечитаны', async () => {
    const state = baseState();
    const backend = new MockBackend(initialRaw(state));
    const plan = makePlan(state, (s) => {
      s.sources[0].fields.title = 'Книга 1 (обновлено)';
      s.revision = state.revision + 1;
    });
    plan.state.revision = state.revision + 1;
    const res = await applyPlan(plan, backend);
    expect(res.ok).toBe(true);
    expect(res.wrote).toBe(true);
    expect(res.code).toBe('OK');
    expect(res.revision).toBe(state.revision + 1);
    expect(res.snapshot?.state).toEqual(plan.state);
    expect(res.snapshot?.groups[0].text).toBe('[1, 2]');
  });

  it('провал проверки после записи: попытка Undo, иначе VERIFY_FAILED без успеха', async () => {
    const state = baseState();
    const backendUndo = new MockBackend(initialRaw(state), { corruptAfterApply: true, undo: true });
    const plan = makePlan(state, (s) => {
      s.sources[0].fields.title = 'Должно откатиться';
    });
    const res = await applyPlan(plan, backendUndo);
    expect(res.ok).toBe(false);
    expect(res.wrote).toBe(false);
    expect(res.rolledBack).toBe(true);
    expect(res.code).toBe('ROLLED_BACK');
    expect(res.failedStage).toBe('verify');
    const snap = await backendUndo.readSnapshot();
    expect(snap.state).toEqual(state);

    const backendNoUndo = new MockBackend(initialRaw(state), { corruptAfterApply: true, undo: false });
    const res2 = await applyPlan(plan, backendNoUndo);
    expect(res2.ok).toBe(false);
    expect(res2.code).toBe('VERIFY_FAILED');
    expect(res2.recoveryRequired).toBe(true);
    expect(res2.wrote).toBe(true);
  });

  it('неизвестная версия схемы и неверный план отклоняются до записи', async () => {
    const state = baseState();
    const backend = new MockBackend(initialRaw(state));
    const plan = makePlan(state, () => {});
    plan.state.schemaVersion = SCHEMA_VERSION + 1;
    const res = await applyPlan(plan, backend);
    expect(res.ok).toBe(false);
    expect(res.code).toBe('SCHEMA_VERSION_UNSUPPORTED');
    expect(backend.applyCalls).toBe(0);

    const plan2 = makePlan(state, () => {});
    plan2.state.documentId = 'other-doc';
    const res2 = await applyPlan(plan2, backend);
    expect(res2.code).toBe('INVALID_PLAN');
    expect(backend.applyCalls).toBe(0);
  });

  it('снимок только для чтения (дубли XML) блокирует запись', async () => {
    const state = baseState();
    const raw = initialRaw(state);
    raw.stateXmlCount = 2;
    const backend = new MockBackend(raw);
    const plan = makePlan(state, () => {});
    const res = await applyPlan(plan, backend);
    expect(res.ok).toBe(false);
    expect(res.code).toBe('READ_ONLY');
    expect(backend.applyCalls).toBe(0);
  });
});
