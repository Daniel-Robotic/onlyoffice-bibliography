import { DEFAULT_CITATION_FORMAT, DEFAULT_LOCATOR_LABELS_RU, DEFAULT_PARAGRAPH_FORMAT } from '../styles/profile';
import { getDefaultBundledProfile } from '../styles/profiles';
import {
  SCHEMA_VERSION,
  type DocumentState,
  type Source,
  type SourceType,
} from './model';

export function generateId(prefix: string): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}${hex}`;
}

export function createEmptySource(
  type: SourceType,
  fields: Source['fields'] = {},
  id = generateId('s'),
): Source {
  return {
    id,
    type,
    mode: 'structured',
    fields: { ...fields },
  };
}

export function createDefaultState(documentId = generateId('doc-')): DocumentState {
  const profile = getDefaultBundledProfile();
  profile.mode = 'strict';
  profile.citationFormat = {
    ...DEFAULT_CITATION_FORMAT,
    ...profile.citationFormat,
    locatorLabels: { ...DEFAULT_LOCATOR_LABELS_RU, ...profile.citationFormat.locatorLabels },
  };
  profile.paragraph = { ...DEFAULT_PARAGRAPH_FORMAT, ...profile.paragraph };
  return {
    schemaVersion: SCHEMA_VERSION,
    documentId,
    revision: 0,
    sources: [],
    citations: [],
    bibliography: {
      heading: 'Список литературы',
      includeMode: 'cited',
      sortMode: 'firstMention',
      languageGrouping: 'none',
      manualOrder: [],
      paragraph: { ...profile.paragraph },
    },
    styleSnapshot: {
      profileId: profile.id,
      name: profile.name,
      mode: 'strict',
      baseProfileId: profile.id,
      profile,
    },
    settings: {
      uiLanguage: 'ru',
      confirmRemoveLast: true,
      quickSearchHotkey: 'Ctrl+K',
      autoUpdateOnEvents: false,
    },
    ignoredWarnings: [],
  };
}

export function cloneState(state: DocumentState): DocumentState {
  return JSON.parse(JSON.stringify(state)) as DocumentState;
}
