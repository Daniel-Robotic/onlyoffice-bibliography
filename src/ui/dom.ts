import type { TextRun } from '../styles/profile';

export function esc(value: unknown): string {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function attr(value: unknown): string {
  return esc(value);
}

export function formatDateRu(iso?: string): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

export function renderRunsHtml(runs: TextRun[]): string {
  return runs
    .map((r) => {
      let text = esc(r.text).replace(/\t/g, ' ');
      if (!text) return '';
      const styles: string[] = [];
      if (r.italic) styles.push('font-style:italic');
      if (r.bold) styles.push('font-weight:700');
      if (r.underline) styles.push('text-decoration:underline');
      if (r.strikeout) styles.push('text-decoration:line-through');
      if (r.smallCaps) styles.push('font-variant:small-caps');
      if (r.vertAlign === 'superscript') styles.push('vertical-align:super;font-size:75%');
      if (r.vertAlign === 'subscript') styles.push('vertical-align:sub;font-size:75%');
      if (r.fontFamily) styles.push(`font-family:${cssFont(r.fontFamily)}`);
      if (r.fontSizePt) styles.push(`font-size:${r.fontSizePt}pt`);
      return styles.length ? `<span style="${styles.join(';')}">${text}</span>` : text;
    })
    .join('');
}

function cssFont(family: string): string {
  return family.replace(/[^A-Za-zА-Яа-яЁё0-9 \-_]/g, '');
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
      a.remove();
    } catch {
      // ignore
    }
  }, 2000);
}

export function pickTextFile(accept: string): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.position = 'fixed';
    input.style.left = '-1000px';
    input.style.top = '-1000px';
    document.body.appendChild(input);
    let settled = false;
    const finish = (value: { name: string; text: string } | null) => {
      if (settled) return;
      settled = true;
      try {
        input.remove();
      } catch {
        // ignore
      }
      resolve(value);
    };
    input.onchange = () => {
      const file = input.files && input.files[0];
      if (!file) {
        finish(null);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => finish({ name: file.name, text: String(reader.result || '') });
      reader.onerror = () => finish(null);
      reader.readAsText(file);
    };
    input.oncancel = () => finish(null);
    input.click();
  });
}

export function debounce(fn: () => void, ms = 250): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn();
    }, ms);
  };
}

export function statusLabelRu(status: string): string {
  switch (status) {
    case 'ok':
      return 'подтверждено';
    case 'not_found':
      return 'не найдено';
    case 'forbidden':
      return 'доступ запрещён';
    case 'timeout':
      return 'тайм-аут';
    case 'network':
      return 'сеть недоступна';
    case 'blocked':
      return 'адрес заблокирован';
    case 'too_large':
      return 'ответ слишком большой';
    case 'invalid':
      return 'некорректные данные';
    default:
      return status || 'неизвестно';
  }
}
