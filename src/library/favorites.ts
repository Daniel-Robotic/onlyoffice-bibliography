import { generateId } from '../document/defaults';
import type { Source } from '../document/model';
import { cloneSource, sourceFingerprint } from './types';

export const FAVORITES_KEY = 'bibliography.favorites.v1';
export const FAVORITES_VERSION = 1;

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface FavoriteRecord {
  id: string;
  source: Source;
  savedAt: string;
  originSourceId?: string;
  originFingerprint?: string;
}

export interface FavoritesBackup {
  version: number;
  exportedAt: string;
  favorites: FavoriteRecord[];
}

export interface FavoritesStoreOptions {
  now?: () => string;
  onChange?: (favorites: FavoriteRecord[]) => void;
}

export class FavoritesStore {
  private storage: KeyValueStorage;
  private now: () => string;
  private onChange?: (favorites: FavoriteRecord[]) => void;
  private records: FavoriteRecord[] = [];
  private loaded = false;

  constructor(storage: KeyValueStorage, options: FavoritesStoreOptions = {}) {
    this.storage = storage;
    this.now = options.now || (() => new Date().toISOString());
    this.onChange = options.onChange;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    const raw = this.storage.getItem(FAVORITES_KEY);
    if (!raw) {
      this.records = [];
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) this.records = parsed;
      else if (parsed && Array.isArray(parsed.favorites)) this.records = parsed.favorites;
      else this.records = [];
    } catch {
      this.records = [];
    }
  }

  private persist(): void {
    const backup: FavoritesBackup = {
      version: FAVORITES_VERSION,
      exportedAt: this.now(),
      favorites: this.records,
    };
    this.storage.setItem(FAVORITES_KEY, JSON.stringify(backup));
    this.onChange?.(this.list());
  }

  list(): FavoriteRecord[] {
    this.ensureLoaded();
    return this.records.map((r) => JSON.parse(JSON.stringify(r)) as FavoriteRecord);
  }

  /** Сохраняет независимую копию карточки в избранное. */
  add(source: Source): FavoriteRecord {
    this.ensureLoaded();
    const record: FavoriteRecord = {
      id: generateId('fav-'),
      source: cloneSource(source, true),
      savedAt: this.now(),
      originSourceId: source.id,
      originFingerprint: sourceFingerprint(source),
    };
    record.source.provenance = {
      ...(record.source.provenance || {}),
      origin: record.source.provenance?.origin || 'favorite',
    };
    this.records.unshift(record);
    this.persist();
    return JSON.parse(JSON.stringify(record)) as FavoriteRecord;
  }

  update(id: string, source: Source): FavoriteRecord | null {
    this.ensureLoaded();
    const idx = this.records.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const old = this.records[idx];
    const updated: FavoriteRecord = {
      ...old,
      source: cloneSource(source, false),
      savedAt: this.now(),
    };
    updated.source.id = old.source.id;
    this.records[idx] = updated;
    this.persist();
    return JSON.parse(JSON.stringify(updated)) as FavoriteRecord;
  }

  /** Снимает звезду только с избранного; карточки документов не изменяются. */
  remove(id: string): boolean {
    this.ensureLoaded();
    const before = this.records.length;
    this.records = this.records.filter((r) => r.id !== id);
    if (this.records.length === before) return false;
    this.persist();
    return true;
  }

  removeByFavoriteIdOrSource(source: Source): boolean {
    this.ensureLoaded();
    const fp = sourceFingerprint(source);
    const match = this.records.find(
      (r) =>
        r.id === source.provenance?.favoriteId ||
        r.originSourceId === source.id ||
        r.originFingerprint === fp ||
        sourceFingerprint(r.source) === fp,
    );
    if (!match) return false;
    return this.remove(match.id);
  }

  isFavorite(source: Source): boolean {
    this.ensureLoaded();
    const fp = sourceFingerprint(source);
    return this.records.some(
      (r) =>
        r.id === source.provenance?.favoriteId ||
        r.originFingerprint === fp ||
        sourceFingerprint(r.source) === fp,
    );
  }

  getFavoriteFor(source: Source): FavoriteRecord | null {
    this.ensureLoaded();
    const fp = sourceFingerprint(source);
    const found = this.records.find(
      (r) =>
        r.id === source.provenance?.favoriteId ||
        r.originFingerprint === fp ||
        sourceFingerprint(r.source) === fp,
    );
    return found ? (JSON.parse(JSON.stringify(found)) as FavoriteRecord) : null;
  }

  /** Вставляет независимую копию из избранного в документ (новый ID источника). */
  static copyToDocument(record: FavoriteRecord): Source {
    const copy = cloneSource(record.source, true);
    copy.provenance = {
      ...(copy.provenance || {}),
      origin: 'favorite',
      favoriteId: record.id,
    };
    return copy;
  }

  exportBackup(): FavoritesBackup {
    this.ensureLoaded();
    return {
      version: FAVORITES_VERSION,
      exportedAt: this.now(),
      favorites: this.list(),
    };
  }

  importBackup(data: unknown, mode: 'replace' | 'merge' = 'merge'): { imported: number; skipped: number } {
    this.ensureLoaded();
    if (!data || typeof data !== 'object') throw new Error('Некорректный файл избранного.');
    const obj = data as Record<string, unknown>;
    if (obj.version !== FAVORITES_VERSION && obj.version !== undefined) {
      throw new Error(`Неподдерживаемая версия резервной копии: ${String(obj.version)}.`);
    }
    const list = Array.isArray(obj.favorites) ? obj.favorites : Array.isArray(data) ? data : null;
    if (!list) throw new Error('В файле нет списка избранного.');
    let imported = 0;
    let skipped = 0;
    const next: FavoriteRecord[] = mode === 'replace' ? [] : [...this.records];
    for (const item of list) {
      try {
        const rec = item as FavoriteRecord;
        if (!rec || typeof rec !== 'object' || !rec.source || typeof rec.source !== 'object') {
          skipped += 1;
          continue;
        }
        const source = rec.source;
        if (!source.id || !source.type || !source.fields) {
          skipped += 1;
          continue;
        }
        const record: FavoriteRecord = {
          id: rec.id || generateId('fav-'),
          source: cloneSource(source, false),
          savedAt: rec.savedAt || this.now(),
          originSourceId: rec.originSourceId,
          originFingerprint: rec.originFingerprint,
        };
        const dup = next.some((r) => r.id === record.id);
        if (dup) record.id = generateId('fav-');
        next.push(record);
        imported += 1;
      } catch {
        skipped += 1;
      }
    }
    this.records = next;
    this.persist();
    return { imported, skipped };
  }
}

/** Хранилище в памяти для тестов и восстановления. */
export class MemoryStorage implements KeyValueStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

export function createLocalFavoritesStore(options: FavoritesStoreOptions = {}): FavoritesStore {
  return new FavoritesStore(window.localStorage, options);
}
