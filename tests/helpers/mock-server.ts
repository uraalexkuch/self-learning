import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Recorded { method: string; url: string; headers: IncomingMessage['headers']; body: string }
export type Handler = (req: Recorded, res: ServerResponse) => void | Promise<void>;

export interface Mock { url: string; port: number; requests: Recorded[]; close(): Promise<void>; setHandler(h: Handler): void }

export async function startMock(handler: Handler): Promise<Mock> {
  const requests: Recorded[] = [];
  let current = handler;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const rec: Recorded = { method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      requests.push(rec);
      Promise.resolve(current(rec, res)).catch((e) => { res.statusCode = 500; res.end(String(e)); });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`, port, requests,
    setHandler: (h) => { current = h; },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

export function json(res: ServerResponse, body: unknown, status = 200): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

/** Віддає SSE по шматках, навмисно розрізаючи події посеред рядка. */
export function sse(res: ServerResponse, events: { event?: string; data: unknown }[], split = 0): Promise<void> {
  res.statusCode = 200;
  res.setHeader('content-type', 'text/event-stream');
  const raw = events.map((e) => (e.event ? `event: ${e.event}\n` : '') + `data: ${typeof e.data === 'string' ? e.data : JSON.stringify(e.data)}\n\n`).join('');
  return writeChunks(res, raw, split);
}

export function ndjson(res: ServerResponse, lines: unknown[], split = 0): Promise<void> {
  res.statusCode = 200;
  res.setHeader('content-type', 'application/x-ndjson');
  return writeChunks(res, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', split);
}

async function writeChunks(res: ServerResponse, raw: string, split: number): Promise<void> {
  if (!split) { res.end(raw); return; }
  const buf = Buffer.from(raw, 'utf8');
  for (let i = 0; i < buf.length; i += split) {
    res.write(buf.subarray(i, i + split));
    await new Promise((r) => setTimeout(r, 1));
  }
  res.end();
}
