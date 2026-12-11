import { MentorError, codeForStatus, redact, errMessage } from './errors.js';

export interface HttpOpts {
  method?: string;
  headers?: Record<string, string>;
  body?: string | FormData;
  signal?: AbortSignal | undefined;
  /** Тайм-аут до отримання заголовків відповіді. */
  timeoutMs?: number;
  connector?: string;
  secrets?: readonly string[];
}

export async function request(url: string, o: HttpOpts = {}): Promise<Response> {
  const timeoutMs = o.timeoutMs ?? 120_000;
  const secrets = o.secrets ?? [];
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  const onAbort = () => ctl.abort();
  if (o.signal) {
    if (o.signal.aborted) ctl.abort();
    else o.signal.addEventListener('abort', onAbort, { once: true });
  }
  const meta = o.connector ? { connector: o.connector } : {};
  let res: Response;
  try {
    const init: RequestInit = { method: o.method ?? 'GET', signal: ctl.signal };
    if (o.headers) init.headers = o.headers;
    if (o.body !== undefined) init.body = o.body;
    res = await fetch(url, init);
  } catch (e) {
    if (o.signal?.aborted) throw new MentorError('aborted', 'Запит скасовано', { ...meta, cause: e });
    if (timedOut) throw new MentorError('timeout', `Немає відповіді від ${hostOf(url)} за ${Math.round(timeoutMs / 1000)} с`, { ...meta, cause: e });
    const code = (e as { cause?: { code?: string } }).cause?.code;
    throw new MentorError('network', redact(`Не вдалося з’єднатися з ${hostOf(url)}${code ? ` (${code})` : ''}: ${errMessage(e)}`, secrets), { ...meta, cause: e });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new MentorError(codeForStatus(res.status), redact(`${hostOf(url)} → HTTP ${res.status}: ${extractErrorText(text)}`, secrets), { status: res.status, ...meta });
  }
  return res;
}

export async function requestJson<T = unknown>(url: string, o: HttpOpts = {}): Promise<T> {
  const res = await request(url, o);
  const text = await res.text();
  try { return JSON.parse(text) as T; }
  catch { throw new MentorError('protocol', `${hostOf(url)}: відповідь не є JSON (${text.slice(0, 60)})`, o.connector ? { connector: o.connector } : {}); }
}

export function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** Дістає людський текст помилки з типових форматів (OpenAI, Anthropic, Ollama, Qdrant). */
export function extractErrorText(body: string): string {
  const t = body.trim();
  if (!t) return '(порожня відповідь)';
  try {
    const j = JSON.parse(t) as Record<string, unknown>;
    const e = j['error'];
    if (typeof e === 'string') return e.slice(0, 400);
    if (e && typeof e === 'object') {
      const m = (e as Record<string, unknown>)['message'];
      if (typeof m === 'string') return m.slice(0, 400);
    }
    const st = j['status'];
    if (st && typeof st === 'object') {
      const m = (st as Record<string, unknown>)['error'];
      if (typeof m === 'string') return m.slice(0, 400);
    }
    if (typeof j['message'] === 'string') return (j['message'] as string).slice(0, 400);
  } catch { /* не JSON */ }
  return t.slice(0, 400);
}

export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
}
