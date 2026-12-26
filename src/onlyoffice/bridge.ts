import type { DocumentState, Snapshot, WritePlan } from '../document/model';

export interface RawInlineControl {
  tag: string;
  internalId?: string;
  text?: string;
}

export interface RawParagraph {
  text?: string;
  inlineControls: RawInlineControl[];
  /** Тег блочного content control, внутри которого находится абзац (например, biblist). */
  parentControlTag?: string;
  inTable?: boolean;
}

export interface RawBlockControl {
  tag: string;
  internalId?: string;
  text?: string;
  paragraphCount?: number;
  order?: number;
}

export interface RawDocument {
  documentId?: string;
  /** Наша XML-часть состояния (сырой XML) или null, если её нет. */
  stateXml: string | null;
  /** Сколько частей с нашим namespace найдено (для диагностики дублей). */
  stateXmlCount?: number;
  paragraphs: RawParagraph[];
  blockControls: RawBlockControl[];
  foreignControls?: { kind: string; tag?: string; internalId?: string }[];
  /** Дополнительные сведения о среде (необязательно). */
  meta?: Record<string, unknown>;
}

export interface BridgeCapabilities {
  /** Редактор откатывает все изменения одного callCommand при ошибке. */
  atomicTransaction: boolean;
  undo: boolean;
}

export interface ApplyOutcome {
  ok: boolean;
  error?: string;
  failedStage?: 'text' | 'list' | 'xml' | 'verify' | 'commit';
  rolledBack?: boolean;
}

export interface OfficeBridge {
  capabilities: BridgeCapabilities;
  readRaw(): Promise<RawDocument>;
}

export interface WriteBackend extends OfficeBridge {
  readSnapshot(): Promise<Snapshot>;
  apply(plan: WritePlan): Promise<ApplyOutcome>;
  undo(): Promise<boolean>;
  /** Необязательная проверка после записи; по умолчанию используется readSnapshot. */
  verifyAfterWrite?(plan: WritePlan, snapshot: Snapshot): boolean;
}

let activeBridge: OfficeBridge | null = null;
let activeWriteBackend: WriteBackend | null = null;

export function setOfficeBridge(bridge: OfficeBridge | null): void {
  activeBridge = bridge;
}

export function getOfficeBridge(): OfficeBridge {
  if (!activeBridge) throw new Error('OfficeBridge не настроен.');
  return activeBridge;
}

export function setWriteBackend(backend: WriteBackend | null): void {
  activeWriteBackend = backend;
  if (backend) activeBridge = backend;
}

export function getWriteBackend(): WriteBackend {
  if (!activeWriteBackend) throw new Error('WriteBackend не настроен.');
  return activeWriteBackend;
}

export function hasWriteBackend(): boolean {
  return activeWriteBackend !== null;
}

export interface PluginCommandResult {
  value?: unknown;
  error?: string;
}

/** Минимальный интерфейс ONLYOFFICE Plugin API, используемый адаптером. */
export interface AscPluginLike {
  callCommand(
    fn: (...args: unknown[]) => unknown,
    isClose?: boolean,
    isCalc?: boolean,
    callback?: (result: unknown) => void,
  ): void;
  executeMethod(name: string, params?: unknown, callback?: (result: unknown) => void): void;
  info?: Record<string, unknown>;
}

export function makeDocumentSnapshotDraft(state: DocumentState): Snapshot {
  return {
    state,
    revision: state.revision,
    hasStateXml: false,
    groups: [],
    orderedGroupIds: [],
    listControls: [],
    foreignControls: [],
    issues: [],
  };
}
