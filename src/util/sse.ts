import { MentorError } from './errors.js';

export interface SseMessage { event: string; data: string; id?: string }

/** Читає тіло відповіді як текстові шматки з тайм-аутом простою між шматками. */
export async function* readText(
  body: ReadableStream<Uint8Array>,
  opts: { idleMs?: number; signal?: AbortSignal; connector?: string } = {},
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  const idleMs = opts.idleMs ?? 0;
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const readP = reader.read();
      let res: ReadableStreamReadResult<Uint8Array>;
      if (idleMs > 0) {
        const timeout = new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new MentorError('timeout', `Потік мовчить понад ${Math.round(idleMs / 1000)} с`, opts.connector ? { connector: opts.connector } : {})), idleMs);
        });
        try { res = await Promise.race([readP, timeout]); } finally { if (timer) clearTimeout(timer); }
      } else {
        res = await readP;
      }
      if (opts.signal?.aborted) throw new MentorError('aborted', 'Запит скасовано');
      if (res.done) break;
      const text = decoder.decode(res.value, { stream: true });
      if (text) yield text;
    }
    const tail = decoder.decode();
    if (tail) yield tail;
  } finally {
    try { await reader.cancel(); } catch { /* вже закрито */ }
  }
}

/** SSE-парсер за специфікацією WHATWG: підтримує \r\n, багаторядкові data, коментарі. */
export async function* parseSse(chunks: AsyncIterable<string> | Iterable<string>): AsyncGenerator<SseMessage> {
  let buf = '';
  let event = 'message';
  let data: string[] = [];
  let id: string | undefined;
  let hasData = false;

  const flush = (): SseMessage | undefined => {
    if (!hasData) { event = 'message'; data = []; id = undefined; return undefined; }
    const msg: SseMessage = { event, data: data.join('\n') };
    if (id !== undefined) msg.id = id;
    event = 'message'; data = []; id = undefined; hasData = false;
    return msg;
  };
  const handleLine = (line: string): SseMessage | undefined => {
    if (line === '') return flush();
    if (line.startsWith(':')) return undefined;
    const i = line.indexOf(':');
    const field = i === -1 ? line : line.slice(0, i);
    let value = i === -1 ? '' : line.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') { data.push(value); hasData = true; }
    else if (field === 'id') id = value;
    return undefined;
  };

  for await (const chunk of chunks) {
    buf += chunk;
    for (;;) {
      const m = /\r\n|\n|\r/.exec(buf);
      if (!m) break;
      // «\r» наприкінці буфера може бути початком «\r\n» — чекаємо наступний шматок
      if (m[0] === '\r' && m.index === buf.length - 1) break;
      const line = buf.slice(0, m.index);
      buf = buf.slice(m.index + m[0].length);
      const out = handleLine(line);
      if (out) yield out;
    }
  }
  if (buf.length) { const out = handleLine(buf.replace(/\r$/, '')); if (out) yield out; }
  const last = flush();
  if (last) yield last;
}

/** NDJSON: рядок = JSON-об'єкт. */
export async function* parseNdjson(chunks: AsyncIterable<string> | Iterable<string>): AsyncGenerator<unknown> {
  let buf = '';
  for await (const chunk of chunks) {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) yield safeParse(line);
    }
  }
  const tail = buf.trim();
  if (tail) yield safeParse(tail);
}

function safeParse(line: string): unknown {
  try { return JSON.parse(line); }
  catch { throw new MentorError('protocol', `Некоректний JSON у потоці: ${line.slice(0, 80)}`); }
}
