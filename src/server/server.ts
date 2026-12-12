import { createServer as httpCreateServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { App } from '../app.js';
import type { Goal } from '../learn/planner.js';
import type { Input, StartGoal } from '../learn/tutor.js';
import { MentorError, errMessage } from '../util/errors.js';
import { forClient, validateVisual } from '../content/visual.js';
import { diagramTemplate, geometryTemplate, modelTemplate, plotTemplate } from '../content/visual-examples.js';
import { GEN_KINDS, generateVisual, type GenKind } from '../learn/visual-gen.js';

const here = dirname(fileURLToPath(import.meta.url));
export const uiDir = join(here, '..', '..', 'ui');

const JSON_LIMIT = 256 * 1024;
const AUDIO_LIMIT = 25 * 1024 * 1024;
const COURSE_LIMIT = 20 * 1024 * 1024;

/** Connections, routing, visuals editing, textbook sources and course builds: developer mode only. Courses themselves are the learner's. */
export function isAdminRoute(method: string, path: string): boolean {
  if (/^\/api\/(sources|routing|connectors|local)(\/|$)/.test(path)) return true;
  if (/^\/api\/courses\/build(\/|$)/.test(path)) return true;
  if (path === '/api/visuals/templates') return true;
  return method !== 'GET' && method !== 'HEAD' && path.startsWith('/api/visuals/');
}
const SOURCE_LIMIT = 150 * 1024 * 1024;
const SESSION_RE = /^[a-z0-9-]{6,64}$/;

export interface ServeOptions { host?: string; port?: number; /** додаткові дозволені значення заголовка Host (без порту) */ allowHosts?: string[] }

const STATIC: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/visual.js': { file: 'visual.js', type: 'text/javascript; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  '/favicon.svg': { file: 'favicon.svg', type: 'image/svg+xml' },
};

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const HTTP_STATUS: Record<string, number> = { bad_request: 400, auth: 502, not_found: 404, rate_limit: 429, unavailable: 503, config: 500, timeout: 504, network: 502, server: 502, protocol: 502, aborted: 499, conflict: 409 };

class HttpError extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }

export function createMentorServer(app: App, o: ServeOptions = {}): Server {
  const allowed = new Set(['localhost', '127.0.0.1', '[::1]', ...(o.allowHosts ?? [])]);
  const cache = new Map<string, Buffer>();
  const asset = (name: string): Buffer => {
    let b = cache.get(name);
    if (!b) { b = readFileSync(join(uiDir, name)); cache.set(name, b); }
    return b;
  };

  const server = httpCreateServer((req, res) => {
    handle(req, res).catch((e) => fail(res, e));
  });

  function port(): number { return (server.address() as AddressInfo | null)?.port ?? o.port ?? 0; }

  /** Захист від DNS rebinding: приймаємо лише очікуваний Host. */
  function hostOk(h: string | undefined): boolean {
    if (!h) return false;
    try {
      const u = new URL(`http://${h}`);
      return allowed.has(u.hostname) && (u.port || '80') === String(port());
    } catch { return false; }
  }

  function guard(req: IncomingMessage): void {
    if (!hostOk(req.headers.host)) throw new HttpError(403, 'forbidden', 'Недозволений заголовок Host');
    const site = req.headers['sec-fetch-site'];
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'forbidden', 'Міжсайтові запити заборонені');
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== `http://${req.headers.host}`) throw new HttpError(403, 'forbidden', 'Недозволений Origin');
    }
  }

  async function body(req: IncomingMessage, limit: number): Promise<Buffer> {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > limit) throw new HttpError(413, 'too_large', 'Тіло запиту завелике');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      const b = c as Buffer;
      size += b.length;
      if (size > limit) throw new HttpError(413, 'too_large', 'Тіло запиту завелике');
      chunks.push(b);
    }
    return Buffer.concat(chunks);
  }

  async function jsonBody(req: IncomingMessage, limit = JSON_LIMIT): Promise<Record<string, unknown>> {
    const ct = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (ct !== 'application/json') throw new HttpError(415, 'unsupported_media', 'Потрібен Content-Type: application/json');
    const raw = await body(req, limit);
    if (raw.length === 0) return {};
    let j: unknown;
    try { j = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'bad_request', 'Некоректний JSON'); }
    if (typeof j !== 'object' || j === null || Array.isArray(j)) throw new HttpError(400, 'bad_request', 'Очікується JSON-об’єкт');
    return j as Record<string, unknown>;
  }

  function baseHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin', ...extra };
  }

  function sendJson(res: ServerResponse, status: number, data: unknown): void {
    const b = Buffer.from(JSON.stringify(data));
    res.writeHead(status, baseHeaders({ 'content-type': 'application/json; charset=utf-8', 'content-length': String(b.length) }));
    res.end(b);
  }

  function fail(res: ServerResponse, e: unknown): void {
    let status = 500; let code = 'internal'; let message = 'Внутрішня помилка';
    if (e instanceof HttpError) { status = e.status; code = e.code; message = e.message; }
    else if (e instanceof MentorError) { status = HTTP_STATUS[e.code] ?? 500; code = e.code; message = e.message; }
    else message = errMessage(e);
    if (res.headersSent) {
      // потік уже відкрито: повідомляємо подією, якщо це SSE
      try { res.write(`event: error\ndata: ${JSON.stringify({ code, message })}\n\n`); } catch { /* клієнт пішов */ }
      res.end();
      return;
    }
    sendJson(res, status, { error: { code, message } });
  }

  interface Sse { send(event: string, data: unknown): void; end(): void; signal: AbortSignal }
  function openSse(req: IncomingMessage, res: ServerResponse): Sse {
    res.writeHead(200, baseHeaders({ 'content-type': 'text/event-stream; charset=utf-8', connection: 'keep-alive', 'x-accel-buffering': 'no' }));
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    return {
      signal: ac.signal,
      send: (event, data) => { if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); },
      end: () => { if (!res.writableEnded) res.end(); },
    };
  }

  const wantsStream = (u: URL): boolean => u.searchParams.get('stream') === '1';

  /* ───── розбір вводу ───── */

  function parseGoal(raw: unknown): StartGoal {
    if (typeof raw !== 'object' || raw === null) throw new HttpError(400, 'bad_request', 'goal: очікується об’єкт');
    const g = raw as Record<string, unknown>;
    switch (g['type']) {
      case 'lesson': if (typeof g['id'] === 'string') return { type: 'lesson', id: g['id'] }; break;
      case 'path': if (typeof g['id'] === 'string') return { type: 'path', id: g['id'] }; break;
      case 'problem': if (Number.isInteger(g['index'])) return { type: 'problem', index: g['index'] as number }; break;
      case 'free': if (typeof g['text'] === 'string' && g['text'].trim()) return { type: 'free', text: g['text'].trim().slice(0, 300) } satisfies Goal; break;
      case 'review': return { type: 'review' };
    }
    throw new HttpError(400, 'bad_request', 'goal: невідомий тип або бракує полів');
  }

  function parseInput(raw: unknown): Input {
    if (raw === undefined) return {};
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new HttpError(400, 'bad_request', 'input: очікується об’єкт');
    const r = raw as Record<string, unknown>;
    const out: Input = {};
    if (r['choice'] !== undefined) { if (!Number.isInteger(r['choice'])) throw new HttpError(400, 'bad_request', 'input.choice: ціле число'); out.choice = r['choice'] as number; }
    if (r['text'] !== undefined) { if (typeof r['text'] !== 'string') throw new HttpError(400, 'bad_request', 'input.text: рядок'); out.text = r['text'].slice(0, 4000); }
    if (r['ack'] !== undefined) { if (r['ack'] !== 'ok' && r['ack'] !== 'unclear' && r['ack'] !== 'skip') throw new HttpError(400, 'bad_request', 'input.ack: ok | unclear | skip'); out.ack = r['ack']; }
    if (r['hint'] !== undefined) out.hint = r['hint'] === true;
    if (r['dontKnow'] !== undefined) out.dontKnow = r['dontKnow'] === true;
    return out;
  }

  function sessionId(m: RegExpMatchArray): string {
    const id = m[1]!;
    if (!SESSION_RE.test(id)) throw new HttpError(404, 'not_found', 'Сесію не знайдено');
    return id;
  }

  /* ───── маршрути ───── */

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    guard(req);
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if ((method === 'GET' || method === 'HEAD') && STATIC[path]) {
      const s = STATIC[path]!;
      const b = asset(s.file);
      res.writeHead(200, baseHeaders({ 'content-type': s.type, 'content-length': String(b.length), ...(s.type.startsWith('text/html') ? { 'content-security-policy': CSP } : {}) }));
      res.end(method === 'HEAD' ? undefined : b);
      return;
    }
    if (!path.startsWith('/api/')) throw new HttpError(404, 'not_found', 'Не знайдено');
    // developer-only endpoints do not exist for a learner
    if (!app.admin && isAdminRoute(method, path)) throw new HttpError(404, 'not_found', 'Не знайдено');

    let m: RegExpMatchArray | null;
    if (method === 'GET') {
      if (path === '/api/status') return sendJson(res, 200, app.clientStatus());
      if (path === '/api/guide') return sendJson(res, 200, app.guideIndex());
      if (path === '/api/courses') return sendJson(res, 200, { courses: app.listCourses(), active: app.courseId });
      if (path === '/api/progress') return sendJson(res, 200, app.tutor.progress());
      if (path === '/api/sessions') return sendJson(res, 200, { sessions: app.store.listSessions().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30) });
      if (path === '/api/visuals/templates') return sendJson(res, 200, { diagram: diagramTemplate, model3d: modelTemplate, plot: plotTemplate, geometry: geometryTemplate });
      if ((m = path.match(/^\/api\/visuals\/([a-z0-9-]{1,60})$/))) return sendJson(res, 200, { lessonId: m[1], visuals: app.visuals.list(m[1]!).map((x) => ({ ...x, visual: forClient(x.visual) })) });
      if ((m = path.match(/^\/api\/session\/([^/]+)$/))) {
        const r = app.tutor.current(sessionId(m));
        if (!r) throw new HttpError(404, 'not_found', 'Сесію не знайдено');
        return sendJson(res, 200, r);
      }
      if (path === '/api/local') return sendJson(res, 200, app.local.state());
      if ((m = path.match(/^\/api\/sources\/([0-9a-f]{64})$/))) return sendJson(res, 200, await app.builds.info(m[1]!));
      if ((m = path.match(/^\/api\/courses\/build\/([0-9a-f-]{36})$/))) return sendJson(res, 200, app.builds.get(m[1]!));
      throw new HttpError(404, 'not_found', 'Не знайдено');
    }

    if (method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Метод не підтримується');

    if (path === '/api/local/refresh') { await body(req, 1024); app.local.refresh(); return sendJson(res, 200, app.local.state()); }
    if (path === '/api/local/start') { await body(req, 1024); await app.local.startOllama(); return sendJson(res, 200, app.local.state()); }
    if (path === '/api/local/pull' || path === '/api/local/use') {
      const j = await jsonBody(req);
      if (typeof j['tag'] !== 'string') throw new HttpError(400, 'bad_request', 'tag: назва моделі');
      if (path === '/api/local/pull') app.local.pull(j['tag']); else await app.local.use(j['tag']);
      return sendJson(res, 200, { ...app.local.state(), status: app.clientStatus() });
    }
    if (path === '/api/local/pull/cancel') { await body(req, 1024); app.local.cancelPull(); return sendJson(res, 200, app.local.state()); }
    if (path === '/api/sources') {
      // raw file upload: the textbook stays on this computer, in <home>/sources/
      const ct = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (!['application/pdf', 'text/plain', 'text/markdown', 'application/octet-stream'].includes(ct)) throw new HttpError(415, 'unsupported_media', 'Потрібен PDF або текстовий файл');
      let name = 'source';
      try { name = decodeURIComponent(String(req.headers['x-file-name'] ?? 'source')).replace(/[\\/]/g, '_').slice(0, 200); } catch { /* keep default */ }
      return sendJson(res, 200, await app.builds.addSource(await body(req, SOURCE_LIMIT), name));
    }
    if (path === '/api/courses/build') {
      const j = await jsonBody(req);
      const src = j['source'];
      if (typeof j['sourceId'] !== 'string') throw new HttpError(400, 'bad_request', 'sourceId: завантажте джерело');
      if (!src || typeof src !== 'object' || typeof (src as Record<string, unknown>)['title'] !== 'string') throw new HttpError(400, 'bad_request', 'source.title: назва джерела обов’язкова');
      const pick = (k: string, max: number): string | undefined => { const v = (src as Record<string, unknown>)[k]; return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined; };
      const source = { title: pick('title', 200) ?? '', ...Object.fromEntries((['authors', 'year', 'publisher', 'url'] as const).map((k) => [k, pick(k, k === 'url' ? 300 : 200)]).filter(([, v]) => v)) };
      if (source.url && !/^https?:\/\//.test(source.url)) throw new HttpError(400, 'bad_request', 'source.url: лише http(s)');
      const mode = j['mode'] === 'skeleton' ? 'skeleton' : 'full';
      const maxLessons = typeof j['maxLessons'] === 'number' && Number.isInteger(j['maxLessons']) ? Math.min(60, Math.max(1, j['maxLessons'])) : undefined;
      const title = typeof j['title'] === 'string' && j['title'].trim() ? j['title'].trim().slice(0, 120) : undefined;
      return sendJson(res, 200, app.builds.start({ sourceId: j['sourceId'], source, mode, ...(title ? { title } : {}), ...(maxLessons ? { maxLessons } : {}) }));
    }
    if ((m = path.match(/^\/api\/courses\/build\/([0-9a-f-]{36})\/cancel$/))) { await body(req, 1024); return sendJson(res, 200, app.builds.cancel(m[1]!)); }
    if (path === '/api/courses') {
      const r = app.importCourse(await jsonBody(req, COURSE_LIMIT));
      return sendJson(res, 200, { ...r, courses: app.listCourses(), active: app.courseId });
    }
    if ((m = path.match(/^\/api\/courses\/([a-z0-9-]{1,40})\/(select|remove)$/))) {
      await body(req, 1024);
      if (m[2] === 'select') app.selectCourse(m[1]!); else app.removeCourse(m[1]!);
      return sendJson(res, 200, { courses: app.listCourses(), active: app.courseId });
    }
    if (path === '/api/session') {
      if (!app.hasCourse) throw new HttpError(409, 'no_course', 'Курс не імпортовано: додайте курс, щоб почати навчання');
      const j = await jsonBody(req);
      const goal = parseGoal(j['goal']);
      return sendJson(res, 200, await app.tutor.start(goal, { skipProbe: j['skipProbe'] === true }));
    }
    if ((m = path.match(/^\/api\/session\/([^/]+)\/step$/))) {
      const id = sessionId(m);
      const j = await jsonBody(req);
      const input = parseInput(j['input']);
      if (wantsStream(url)) {
        const sse = openSse(req, res);
        try { sse.send('result', await app.tutor.advance(id, input, (t) => sse.send('delta', { text: t }))); }
        catch (e) { sse.send('error', e instanceof MentorError ? { code: e.code, message: e.message } : { code: 'internal', message: errMessage(e) }); }
        sse.end();
        return;
      }
      return sendJson(res, 200, await app.tutor.advance(id, input));
    }
    if (path === '/api/ask') {
      const j = await jsonBody(req);
      const q = typeof j['question'] === 'string' ? j['question'].trim().slice(0, 1000) : '';
      if (!q) throw new HttpError(400, 'bad_request', 'question: непорожній рядок');
      const lessonId = typeof j['lessonId'] === 'string' && app.guide.byId.has(j['lessonId']) ? j['lessonId'] : undefined;
      if (wantsStream(url)) {
        const sse = openSse(req, res);
        try { sse.send('result', await app.tutor.ask(q, { ...(lessonId ? { lessonId } : {}), onDelta: (t) => sse.send('delta', { text: t }), signal: sse.signal })); }
        catch (e) { sse.send('error', e instanceof MentorError ? { code: e.code, message: e.message } : { code: 'internal', message: errMessage(e) }); }
        sse.end();
        return;
      }
      return sendJson(res, 200, await app.tutor.ask(q, lessonId ? { lessonId } : {}));
    }
    if (path === '/api/visuals/validate') {
      const j = await jsonBody(req);
      const r = validateVisual(j['visual']);
      return sendJson(res, 200, { ok: !!r.value, errors: r.errors, ...(r.value ? { visual: forClient(r.value) } : {}) });
    }
    if (path === '/api/visuals/generate') {
      const j = await jsonBody(req);
      const kind = j['kind'];
      if (!(GEN_KINDS as unknown[]).includes(kind)) throw new HttpError(400, 'bad_request', `kind: ${GEN_KINDS.join(', ')}`);
      const prompt = typeof j['prompt'] === 'string' ? j['prompt'].trim() : '';
      if (!prompt) throw new HttpError(400, 'bad_request', 'prompt: опишіть, що показати');
      const lessonId = typeof j['lessonId'] === 'string' ? j['lessonId'] : undefined;
      const lesson = lessonId ? app.guide.byId.get(lessonId) : undefined;
      if (lessonId && !lesson) throw new HttpError(404, 'not_found', `Невідомий урок: ${lessonId}`);
      const r = await generateVisual(app.llm, { kind: kind as GenKind, prompt, ...(lesson ? { lesson } : {}) });
      return sendJson(res, 200, { ...r, visual: forClient(r.visual) });
    }
    if ((m = path.match(/^\/api\/visuals\/([a-z0-9-]{1,60})$/))) {
      const j = await jsonBody(req);
      app.visuals.saveUser(m[1]!, j['visuals']);
      return sendJson(res, 200, { lessonId: m[1], visuals: app.visuals.list(m[1]!).map((x) => ({ ...x, visual: forClient(x.visual) })) });
    }
    if (path === '/api/routing') {
      const j = await jsonBody(req);
      app.setRouting(j);
      return sendJson(res, 200, app.status());
    }
    if ((m = path.match(/^\/api\/connectors\/([a-z0-9_-]{1,40})\/test$/))) {
      await body(req, 1024);
      return sendJson(res, 200, await app.testConnector(m[1]!));
    }
    if (path === '/api/stt') {
      const wh = app.whisper;
      if (!wh) throw new HttpError(404, 'not_found', 'Розпізнавання мовлення не налаштовано (services.whisper)');
      if (app.whisperKind === 'cloud' && !app.router.getRouting().allowCloud) throw new HttpError(403, 'cloud_blocked', 'Whisper розташований у хмарі, а allowCloud=false: аудіо не надсилається');
      const ct = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (!ct.startsWith('audio/') && ct !== 'application/octet-stream' && ct !== 'video/webm') throw new HttpError(415, 'unsupported_media', 'Потрібен Content-Type: audio/*');
      const audio = await body(req, AUDIO_LIMIT);
      if (audio.length < 200) throw new HttpError(400, 'bad_request', 'Аудіо порожнє або надто коротке');
      const text = await wh.transcribe(audio, { mime: ct, filename: ct.includes('ogg') ? 'speech.ogg' : ct.includes('mp4') ? 'speech.mp4' : 'speech.webm', language: url.searchParams.get('lang')?.slice(0, 5) ?? 'uk' });
      return sendJson(res, 200, { text });
    }
    throw new HttpError(404, 'not_found', 'Не знайдено');
  }

  return server;
}

/** Запускає сервер; повертає реальну адресу (порт 0 → вільний порт). */
export function listen(server: Server, host: string, port: number): Promise<{ host: string; port: number }> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve({ host, port: (server.address() as AddressInfo).port }); });
  });
}
