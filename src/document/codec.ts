import {
  BIB_NAMESPACE,
  SCHEMA_VERSION,
  STATE_PAYLOAD_TAG,
  STATE_ROOT_TAG,
  type DocumentState,
} from './model';

export class CodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodecError';
  }
}

export class UnsupportedSchemaVersionError extends CodecError {
  readonly version: number | string;
  constructor(version: number | string) {
    super(`Неподдерживаемая версия схемы состояния: ${String(version)}. Запись запрещена.`);
    this.name = 'UnsupportedSchemaVersionError';
    this.version = version;
  }
}

export function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function unescapeXmlText(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_m, ent: string) => {
    switch (ent) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        if (ent.startsWith('#x') || ent.startsWith('#X')) {
          const code = Number.parseInt(ent.slice(2), 16);
          return Number.isFinite(code) ? String.fromCodePoint(code) : '';
        }
        if (ent.startsWith('#')) {
          const code = Number.parseInt(ent.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : '';
        }
        return _m;
    }
  });
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrText))) {
    attrs[m[1]] = unescapeXmlText(m[2] !== undefined ? m[2] : m[3] || '');
  }
  return attrs;
}

function validateStateShape(value: unknown): DocumentState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CodecError('Повреждённое состояние: ожидался JSON-объект.');
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.schemaVersion !== 'number') {
    throw new CodecError('Повреждённое состояние: отсутствует schemaVersion.');
  }
  if (obj.schemaVersion !== SCHEMA_VERSION) {
    throw new UnsupportedSchemaVersionError(obj.schemaVersion);
  }
  if (typeof obj.documentId !== 'string' || !obj.documentId) {
    throw new CodecError('Повреждённое состояние: отсутствует documentId.');
  }
  if (typeof obj.revision !== 'number' || !Number.isFinite(obj.revision) || obj.revision < 0) {
    throw new CodecError('Повреждённое состояние: некорректная ревизия.');
  }
  if (!Array.isArray(obj.sources)) throw new CodecError('Повреждённое состояние: sources не массив.');
  if (!Array.isArray(obj.citations)) throw new CodecError('Повреждённое состояние: citations не массив.');
  if (!obj.bibliography || typeof obj.bibliography !== 'object') {
    throw new CodecError('Повреждённое состояние: bibliography отсутствует.');
  }
  if (!obj.styleSnapshot || typeof obj.styleSnapshot !== 'object') {
    throw new CodecError('Повреждённое состояние: styleSnapshot отсутствует.');
  }
  const style = obj.styleSnapshot as Record<string, unknown>;
  if (!style.profile || typeof style.profile !== 'object') {
    throw new CodecError('Повреждённое состояние: styleSnapshot.profile отсутствует.');
  }
  if (style.mode !== 'strict' && style.mode !== 'extended') {
    throw new CodecError('Повреждённое состояние: недопустимый режим стиля.');
  }
  if (!obj.settings || typeof obj.settings !== 'object') {
    throw new CodecError('Повреждённое состояние: settings отсутствует.');
  }
  if (!Array.isArray(obj.ignoredWarnings)) {
    throw new CodecError('Повреждённое состояние: ignoredWarnings не массив.');
  }
  return obj as unknown as DocumentState;
}

/** Кодирует состояние в XML-часть с собственным пространством имён. */
export function encode(state: DocumentState): string {
  const json = JSON.stringify(state);
  if (typeof json !== 'string') throw new CodecError('Не удалось сериализовать состояние.');
  const xml =
    `<${STATE_ROOT_TAG} xmlns:bib="${BIB_NAMESPACE}" schemaVersion="${state.schemaVersion}" revision="${state.revision}">` +
    `<${STATE_PAYLOAD_TAG} encoding="json">${escapeXmlText(json)}</${STATE_PAYLOAD_TAG}>` +
    `</${STATE_ROOT_TAG}>`;
  return xml;
}

/** Декодирует XML-часть состояния. Не использует внешние сущности и DTD. */
export function decode(xml: string): DocumentState {
  if (typeof xml !== 'string' || !xml.trim()) {
    throw new CodecError('Пустой XML состояния.');
  }
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new CodecError('XML состояния содержит запрещённые DTD/сущности.');
  }
  let text = xml.trim();
  // Убираем XML-декларацию и комментарии только в начале/конце.
  text = text.replace(/^\uFEFF/, '').trim();
  text = text.replace(/^<\?xml[^?]*\?>\s*/i, '').trim();
  text = text.replace(/^<!--[\s\S]*?-->\s*/, '').trim();

  const openMatch = /^<([A-Za-z_][\w:.-]*)(\s[^>]*)?>/.exec(text);
  if (!openMatch) throw new CodecError('Не найден корневой элемент XML состояния.');
  const rootName = openMatch[1];
  if (rootName !== STATE_ROOT_TAG) {
    throw new CodecError(`Неожиданный корневой элемент: ${rootName}.`);
  }
  const attrs = parseAttributes(openMatch[2] || '');
  const ns = attrs['xmlns:bib'] || attrs['xmlns'] || '';
  if (ns !== BIB_NAMESPACE) {
    throw new CodecError(`Неожиданное пространство имён состояния: ${ns || '(нет)'}.`);
  }
  const versionRaw = attrs.schemaVersion;
  if (versionRaw === undefined) {
    throw new CodecError('В XML состояния отсутствует schemaVersion.');
  }
  const version = Number(versionRaw);
  if (!Number.isFinite(version)) {
    throw new CodecError(`Некорректная версия схемы: ${versionRaw}.`);
  }
  if (version !== SCHEMA_VERSION) {
    throw new UnsupportedSchemaVersionError(versionRaw);
  }

  const closeIdx = text.lastIndexOf(`</${STATE_ROOT_TAG}>`);
  if (closeIdx < 0) throw new CodecError('Не найден закрывающий тег состояния.');
  const tail = text.slice(closeIdx + `</${STATE_ROOT_TAG}>`.length).trim();
  if (tail) throw new CodecError('Лишние данные после корневого элемента состояния.');
  const inner = text.slice(openMatch[0].length, closeIdx);

  const payloadMatch =
    /<bib:payload(?:\s[^>]*)?>([\s\S]*?)<\/bib:payload>/.exec(inner);
  if (!payloadMatch) throw new CodecError('Не найден payload состояния.');
  const before = inner.slice(0, payloadMatch.index).trim();
  const after = inner.slice(payloadMatch.index + payloadMatch[0].length).trim();
  if (before || after) throw new CodecError('Неожиданные элементы внутри состояния.');

  const payloadText = unescapeXmlText(payloadMatch[1]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadText);
  } catch {
    throw new CodecError('Повреждённый JSON внутри XML состояния.');
  }
  return validateStateShape(parsed);
}

/** Возвращает версию схемы из XML без полного декодирования (для диагностики). */
export function readSchemaVersion(xml: string): number | null {
  if (typeof xml !== 'string') return null;
  const m = /<(?:bib:)?state\b[^>]*\bschemaVersion\s*=\s*["']?(\d+)/i.exec(xml);
  return m ? Number(m[1]) : null;
}
