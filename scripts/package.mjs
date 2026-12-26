#!/usr/bin/env node
/**
 * Собирает устанавливаемый пакет ONLYOFFICE .plugin из dist/plugin.
 * Требует предварительной сборки: npm run build.
 * Использует только встроенные модули Node.js (без zip-зависимостей).
 */
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(root, 'dist/plugin');
const releaseDir = resolve(root, 'release');

function fail(message) {
  console.error(`Ошибка сборки пакета: ${message}`);
  process.exit(1);
}

if (!existsSync(distDir)) fail('нет каталога dist/plugin. Сначала выполните: npm run build');

const required = [
  'config.json',
  'index.html',
  'assets/bibliography.js',
  'assets/index.css',
  'styles/manifest.json',
  'vendor/onlyoffice/plugins.js',
];
for (const f of required) {
  if (!existsSync(join(distDir, f))) fail(`в dist/plugin отсутствует обязательный файл ${f}`);
}

const config = JSON.parse(readFileSync(join(distDir, 'config.json'), 'utf8'));
if (!config.guid || !Array.isArray(config.variations) || !config.variations.length) {
  fail('config.json не содержит guid или variations');
}
if (!/^asc\.\{[0-9A-F-]{36}\}$/i.test(config.guid)) {
  fail(`некорректный guid в config.json: ${config.guid}`);
}

// Проверяем, что точка входа не тянет внешние скрипты/стили.
const indexHtml = readFileSync(join(distDir, 'index.html'), 'utf8');
for (const m of indexHtml.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/gi)) {
  const url = m[1];
  if (/^(?:https?:)?\/\//i.test(url)) fail(`index.html ссылается на внешний ресурс: ${url}`);
}

function collect(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...collect(full, base));
    else if (st.isFile()) out.push({ full, rel: relative(base, full).split(sep).join('/'), size: st.size });
  }
  return out;
}

const files = collect(distDir);
const seen = new Set(files.map((f) => f.rel));
for (const r of required) if (!seen.has(r)) fail(`обязательный файл не попал в список пакета: ${r}`);

// Минимальный ZIP-писатель (deflate, UTF-8 имена, без ZIP64 — пакет меньше 4 ГБ).
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f);
  const day = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0xf) << 5) | (date.getDate() & 0x1f);
  return { time, date: day };
}

const now = new Date();
const { time: dosTime, date: dosDate } = dosDateTime(now);
const localParts = [];
const centralParts = [];
let offset = 0;

for (const f of files) {
  const name = Buffer.from(f.rel, 'utf8');
  const raw = readFileSync(f.full);
  const crc = crc32(raw);
  const compressed = raw.length > 0 ? deflateRawSync(raw, { level: 9 }) : Buffer.alloc(0);
  const useDeflate = compressed.length < raw.length;
  const data = useDeflate ? compressed : raw;
  const method = useDeflate ? 8 : 0;

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6); // UTF-8 имена
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(dosTime, 10);
  local.writeUInt16LE(dosDate, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28);
  localParts.push(local, name, data);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(0x031e, 4); // версия создателя: UNIX, 3.0
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt16LE(dosTime, 12);
  central.writeUInt16LE(dosDate, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
  central.writeUInt32LE(offset, 42);
  centralParts.push(central, name);

  offset += local.length + name.length + data.length;
}

const centralSize = centralParts.reduce((n, b) => n + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4);
end.writeUInt16LE(0, 6);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralSize, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);

const archive = Buffer.concat([...localParts, ...centralParts, end]);
mkdirSync(releaseDir, { recursive: true });
const outName = `onlyoffice-bibliography-${config.version || '1.0.0'}.plugin`;
const outPath = resolve(releaseDir, outName);
writeFileSync(outPath, archive);

const sha = createHash('sha256').update(archive).digest('hex');
console.log(`Пакет: ${outPath}`);
console.log(`Файлов: ${files.length}; размер: ${archive.length} байт; SHA-256: ${sha}`);
console.log(`GUID: ${config.guid}; версия: ${config.version}`);
