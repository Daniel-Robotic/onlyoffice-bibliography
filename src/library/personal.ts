import { FavoritesStore, type FavoritesBackup, type KeyValueStorage } from './favorites';
import { cloneProfile, type Profile } from '../styles/profile';

export const PROFILES_KEY = 'bibliography.profiles.v1';
export const PERSONAL_BACKUP_FORMAT = 'onlyoffice-bibliography-backup';
export const PERSONAL_BACKUP_VERSION = 1;

export interface PersonalBackup {
  format: typeof PERSONAL_BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  favorites: FavoritesBackup;
  profiles: Profile[];
}

export class LocalProfilesStore {
  private storage: KeyValueStorage;
  private profiles: Profile[] = [];
  private loaded = false;

  constructor(storage: KeyValueStorage) {
    this.storage = storage;
  }

  private ensure(): void {
    if (this.loaded) return;
    this.loaded = true;
    const raw = this.storage.getItem(PROFILES_KEY);
    if (!raw) {
      this.profiles = [];
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.profiles) ? parsed.profiles : [];
      this.profiles = list.filter((p: unknown) => this.isValidProfile(p)).map((p: Profile) => cloneProfile(p));
    } catch {
      this.profiles = [];
    }
  }

  private isValidProfile(p: unknown): p is Profile {
    if (!p || typeof p !== 'object') return false;
    const o = p as Record<string, unknown>;
    return (
      typeof o.id === 'string' &&
      typeof o.name === 'string' &&
      typeof o.citationFormat === 'object' &&
      typeof o.paragraph === 'object'
    );
  }

  private persist(): void {
    this.storage.setItem(
      PROFILES_KEY,
      JSON.stringify({ version: 1, profiles: this.profiles }),
    );
  }

  list(): Profile[] {
    this.ensure();
    return this.profiles.map((p) => cloneProfile(p));
  }

  get(id: string): Profile | null {
    this.ensure();
    const p = this.profiles.find((x) => x.id === id);
    return p ? cloneProfile(p) : null;
  }

  save(profile: Profile): Profile {
    this.ensure();
    const copy = cloneProfile(profile);
    copy.builtin = false;
    this.profiles = this.profiles.filter((p) => p.id !== copy.id);
    this.profiles.unshift(copy);
    this.persist();
    return cloneProfile(copy);
  }

  remove(id: string): boolean {
    this.ensure();
    const before = this.profiles.length;
    this.profiles = this.profiles.filter((p) => p.id !== id);
    if (this.profiles.length === before) return false;
    this.persist();
    return true;
  }

  importProfiles(list: unknown[]): { imported: number; skipped: number } {
    this.ensure();
    let imported = 0;
    let skipped = 0;
    for (const item of list) {
      if (!this.isValidProfile(item)) {
        skipped += 1;
        continue;
      }
      const copy = cloneProfile(item);
      copy.builtin = false;
      if (this.profiles.some((p) => p.id === copy.id)) {
        copy.id = `${copy.id}-copy-${Date.now().toString(36)}`;
      }
      this.profiles.push(copy);
      imported += 1;
    }
    this.persist();
    return { imported, skipped };
  }

  replaceAll(list: Profile[]): void {
    this.ensure();
    this.profiles = list.filter((p) => this.isValidProfile(p)).map((p) => cloneProfile(p));
    this.persist();
  }
}

export function exportPersonalBackup(
  favorites: FavoritesStore,
  profiles: LocalProfilesStore,
  now = new Date().toISOString(),
): string {
  const backup: PersonalBackup = {
    format: PERSONAL_BACKUP_FORMAT,
    version: PERSONAL_BACKUP_VERSION,
    exportedAt: now,
    favorites: favorites.exportBackup(),
    profiles: profiles.list(),
  };
  return JSON.stringify(backup, null, 2);
}

export function importPersonalBackup(
  json: string,
  favorites: FavoritesStore,
  profiles: LocalProfilesStore,
): { favoritesImported: number; profilesImported: number; warnings: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('Файл резервной копии не является корректным JSON.');
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('Повреждённая резервная копия личных данных.');
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== PERSONAL_BACKUP_FORMAT) {
    throw new Error('Неизвестный формат резервной копии личных данных.');
  }
  if (obj.version !== PERSONAL_BACKUP_VERSION) {
    throw new Error(`Неподдерживаемая версия резервной копии: ${String(obj.version)}.`);
  }
  const warnings: string[] = [];
  let favoritesImported = 0;
  try {
    if (obj.favorites && typeof obj.favorites === 'object') {
      const res = favorites.importBackup(obj.favorites, 'merge');
      favoritesImported = res.imported;
      if (res.skipped) warnings.push(`Пропущено записей избранного: ${res.skipped}.`);
    }
  } catch (e) {
    warnings.push(e instanceof Error ? e.message : String(e));
  }
  let profilesImported = 0;
  if (Array.isArray(obj.profiles)) {
    const res = profiles.importProfiles(obj.profiles);
    profilesImported = res.imported;
    if (res.skipped) warnings.push(`Пропущено повреждённых профилей: ${res.skipped}.`);
  } else if (obj.profiles !== undefined) {
    warnings.push('Список профилей повреждён и пропущен.');
  }
  return { favoritesImported, profilesImported, warnings };
}
