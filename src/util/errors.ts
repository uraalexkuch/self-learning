export type ErrorCode =
  | 'network' | 'timeout' | 'auth' | 'rate_limit' | 'server'
  | 'bad_request' | 'not_found' | 'protocol' | 'aborted' | 'config' | 'unavailable' | 'conflict';

export class MentorError extends Error {
  readonly code: ErrorCode;
  readonly status?: number;
  readonly connector?: string;
  constructor(code: ErrorCode, message: string, opts: { status?: number; connector?: string; cause?: unknown } = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'MentorError';
    this.code = code;
    if (opts.status !== undefined) this.status = opts.status;
    if (opts.connector !== undefined) this.connector = opts.connector;
  }
  /** Тимчасова проблема: має сенс спробувати знову або перейти на запасний конектор. */
  get transient(): boolean {
    return this.code === 'network' || this.code === 'timeout' || this.code === 'rate_limit' || this.code === 'server' || this.code === 'unavailable';
  }
}

export function codeForStatus(status: number): ErrorCode {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not_found';
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'server';
  return 'bad_request';
}

/** Прибирає секрети з тексту помилок/логів. */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join('***');
  return out;
}

export function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
