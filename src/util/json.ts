/** Дістає перший збалансований JSON-об'єкт/масив з відповіді моделі (код-блоки, прозовий обрамлення, коми в кінці). */
export function extractJson(text: string): unknown | undefined {
  const cleaned = text.replace(/```(?:json|JSON)?/g, '');
  for (let i = 0; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (c !== '{' && c !== '[') continue;
    const end = matchEnd(cleaned, i);
    if (end === -1) continue;
    const slice = cleaned.slice(i, end + 1);
    const parsed = tryParse(slice);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function matchEnd(s: string, start: number): number {
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close) { depth--; if (depth === 0) return i; }
  }
  return -1;
}

function tryParse(s: string): unknown | undefined {
  try { return JSON.parse(s); } catch { /* пробуємо виправити */ }
  const fixed = s
    .replace(/[“”]/g, '"')
    .replace(/,\s*([}\]])/g, '$1');
  try { return JSON.parse(fixed); } catch { return undefined; }
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
export const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
export const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
