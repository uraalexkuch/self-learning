import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest, type Server } from 'node:http';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../src/app.js';
import { validateConfig, loadConfig, type MentorConfig } from '../src/config.js';
import { createMentorServer, listen } from '../src/server/server.js';
import { MemoryStore } from '../src/learn/store.js';
import { MentorError } from '../src/util/errors.js';
import { FakeConnector, type Script } from './helpers/fake-connector.js';
import { startMock, json } from './helpers/mock-server.js';
import type { Connector } from '../src/connectors/types.js';
import { FIXTURE_DIR, loadFixture } from './helpers/fixture.js';

/** Сценарій підробленої моделі: розрізняє запити за текстом. Пояснення віддає двома шматками. */
const smart: Script = (req) => {
  const text = req.messages.map((m) => m.content).join('\n');
  if (/Оціни відповідь учня/.test(text)) return '{"score":0.9,"verdict":"correct","feedback":"Добре.","missing":[],"misconception":""}';
  if (/hints/.test(text) && /JSON/.test(text) && /rubric/.test(text)) return '{"prompt":"Сервіс повільний. Що зробите?","rubric":["виміряти","кеш"],"hints":["Почніть з вимірювання"]}';
  if (/"options"/.test(text) && /JSON/.test(text)) return '{"question":"Згенероване?","options":["a","b","c","d"],"answer":1,"explanation":"Бо так."}';
  return { chunks: ['Пояснення ', 'від моделі.'] };
};
const down: Script = () => new MentorError('network', 'ECONNREFUSED');

interface Ctx { app: App; base: string; port: number; server: Server; local: FakeConnector; cloud: FakeConnector; dir: string; cfgFile: string; close(): Promise<void> }

async function setup(o: { local?: Script; cloud?: Script; allowCloud?: boolean; whisperUrl?: string; learnWithModel?: boolean; library?: boolean; admin?: boolean } = {}): Promise<Ctx> {
  const dir = mkdtempSync(join(tmpdir(), 'mentor-srv-'));
  const cfgFile = join(dir, 'config.json');
  const config: MentorConfig = validateConfig({
    connectors: [{ id: 'ollama', type: 'ollama', baseUrl: 'http://localhost:11434' }, { id: 'cloudx', type: 'openai', baseUrl: 'https://api.example.com/v1', apiKeyEnv: 'X_KEY' }],
    routing: { strong: ['ollama', 'cloudx'], embed: [], allowCloud: o.allowCloud ?? true, learnWithModel: o.learnWithModel ?? true },
    services: o.whisperUrl ? { whisper: { baseUrl: o.whisperUrl } } : {},
  });
  const local = new FakeConnector('ollama', 'local', o.local ?? smart);
  const cloud = new FakeConnector('cloudx', 'cloud', o.cloud ?? smart, false, 'cloudx', 'https://api.example.com/v1');
  const connectors = new Map<string, Connector>([['ollama', local], ['cloudx', cloud]]);
  const app = new App({ config, configFile: cfgFile, home: dir, connectors, store: new MemoryStore(), env: {}, admin: o.admin ?? true, ...(o.library ? {} : { guide: loadFixture(), contentDir: FIXTURE_DIR }) });
  const server = createMentorServer(app);
  const addr = await listen(server, '127.0.0.1', 0);
  return { app, server, base: `http://127.0.0.1:${addr.port}`, port: addr.port, local, cloud, dir, cfgFile, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

const post = (c: Ctx, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(c.base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

async function readSse(res: Response): Promise<{ event: string; data: any }[]> {
  const text = await res.text();
  return text.split('\n\n').filter(Boolean).map((b) => ({ event: /^event: (.*)$/m.exec(b)![1]!, data: JSON.parse(/^data: (.*)$/m.exec(b)![1]!) }));
}

function rawGet(port: number, path: string, headers: Record<string, string>, method = 'GET'): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(ch).toString() })); });
    r.on('error', reject); r.end();
  });
}

test('Статика: сторінка з суворим CSP без inline-скриптів; невідомі шляхи та обхід каталогів → 404', async () => {
  const c = await setup();
  try {
    const r = await fetch(c.base + '/');
    assert.equal(r.status, 200);
    const csp = r.headers.get('content-security-policy')!;
    assert.match(csp, /default-src 'none'/); assert.match(csp, /script-src 'self'/); assert.ok(!/unsafe-inline|unsafe-eval/.test(csp));
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    const html = await r.text();
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), 'без inline-скриптів');
    assert.ok(!/(https?:)?\/\/(?!localhost|127\.)[a-z0-9.-]+\.[a-z]{2,}/i.test(html.replace(/xmlns="[^"]+"/g, '')), 'без зовнішніх ресурсів');
    assert.equal((await fetch(c.base + '/app.js')).headers.get('content-type'), 'text/javascript; charset=utf-8');
    for (const p of ['/nope', '/../package.json', '/%2e%2e/package.json', '/app.js/../../package.json', '/api/unknown']) assert.equal((await fetch(c.base + p)).status, 404, p);
  } finally { await c.close(); }
});

test('Захист: чужий Host (DNS rebinding), чужий Origin, cross-site, неправильний Content-Type, завеликий запит', async () => {
  const c = await setup();
  try {
    assert.equal((await rawGet(c.port, '/api/status', { host: `evil.example:${c.port}` })).status, 403);
    assert.equal((await rawGet(c.port, '/api/status', { host: '127.0.0.1:1' })).status, 403);
    assert.equal((await rawGet(c.port, '/api/status', { host: `localhost:${c.port}` })).status, 200);
    assert.equal((await rawGet(c.port, '/api/status', { host: `127.0.0.1:${c.port}`, 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await post(c, '/api/session', { goal: { type: 'lesson', id: 'caching' } }, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await post(c, '/api/session', { goal: { type: 'lesson', id: 'caching' } }, { origin: c.base })).status, 200);
    const plain = await fetch(c.base + '/api/session', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
    assert.equal(plain.status, 415);
    const big = await fetch(c.base + '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'x'.repeat(400_000) }) });
    assert.equal(big.status, 413);
    assert.equal((await fetch(c.base + '/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{зламано' })).status, 400);
    assert.equal((await fetch(c.base + '/api/status', { method: 'DELETE' })).status, 405);
  } finally { await c.close(); }
});

test('Валідація вводу: невідома мета, чужі типи полів, некоректні id сесій', async () => {
  const c = await setup();
  try {
    for (const goal of [undefined, {}, { type: 'lesson' }, { type: 'lesson', id: 5 }, { type: 'problem', index: 'a' }, { type: 'free', text: '   ' }, { type: 'drop table' }]) assert.equal((await post(c, '/api/session', { goal })).status, 400, JSON.stringify(goal));
    assert.equal((await post(c, '/api/session', { goal: { type: 'lesson', id: 'немає' } })).status, 400);
    const s = await (await post(c, '/api/session', { goal: { type: 'lesson', id: 'caching' } })).json() as any;
    for (const input of [{ choice: 'a' }, { text: 5 }, { ack: 'hack' }, [], 'x']) assert.equal((await post(c, `/api/session/${s.sessionId}/step`, { input })).status, 400, JSON.stringify(input));
    assert.equal((await post(c, `/api/session/${s.sessionId}/step`, { input: { choice: 99 } })).status, 400);
    for (const id of ['../../etc/passwd', 'x', 'нема', 'a'.repeat(100), 'nonexistent-session-1']) assert.equal((await fetch(c.base + '/api/session/' + encodeURIComponent(id))).status, 404, id);
    assert.equal((await post(c, '/api/ask', { question: '   ' })).status, 400);
  } finally { await c.close(); }
});

test('Повний цикл по HTTP зі стрімінгом пояснення; відповіді ніколи не потрапляють у відповіді сервера', async () => {
  const c = await setup();
  try {
    const bodies: string[] = [];
    const j = async (res: Response): Promise<any> => { const t = await res.text(); bodies.push(t); assert.equal(res.status, 200, t); return JSON.parse(t); };
    let cur = await j(await post(c, '/api/session', { goal: { type: 'lesson', id: 'caching' }, skipProbe: true }));
    assert.equal(cur.turn.type, 'plan');
    cur = await j(await post(c, `/api/session/${cur.sessionId}/step`, { input: { ack: 'ok' } }));
    assert.equal(cur.turn.type, 'predict');
    const res = await post(c, `/api/session/${cur.sessionId}/step?stream=1`, { input: { ack: 'skip' } });
    assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const ev = await readSse(res);
    const deltas = ev.filter((e) => e.event === 'delta').map((e) => e.data.text).join('');
    const result = ev.find((e) => e.event === 'result')!.data;
    assert.equal(result.turn.type, 'explain');
    assert.equal(deltas, 'Пояснення від моделі.'); assert.equal(result.turn.markdown, deltas);
    // усі пояснення-частини, далі перевірка
    let guard = 0;
    while (cur.turn.type !== 'summary' && guard++ < 40) {
      cur = result.sessionId && guard === 1 ? result : cur;
      const t = cur.turn;
      let input: any = { ack: 'ok' };
      if (t.type === 'check' || t.type === 'probe') input = t.q.kind === 'mc' ? { choice: 0 } : { text: 'кеш зберігає часті відповіді' };
      if (t.type === 'practice') input = { text: 'виміряти затримку, додати кеш' };
      if (t.type === 'predict') input = { ack: 'skip' };
      cur = await j(await post(c, `/api/session/${cur.sessionId}/step`, { input }));
    }
    assert.equal(cur.turn.type, 'summary');
    for (const b of bodies) assert.ok(!/answerIdx|"rubric"/.test(b), 'приватні поля не повинні виходити назовні');
    const prog = await (await fetch(c.base + '/api/progress')).json() as any;
    assert.equal(prog.lessons.length, 40);
    const list = await (await fetch(c.base + '/api/sessions')).json() as any;
    assert.equal(list.sessions[0].phase, 'done');
    const again = await (await fetch(c.base + '/api/session/' + cur.sessionId)).json() as any;
    assert.equal(again.turn.type, 'summary');
  } finally { await c.close(); }
});

test('Приватність: allowCloud=false → жодного виклику хмарного конектора (ні стрім, ні перевірка); зміни зберігаються у файл', async () => {
  const c = await setup({ local: down, cloud: smart, allowCloud: true });
  try {
    // локальний недоступний → відповідь дає хмарний запасний
    let s = await (await post(c, '/api/session', { goal: { type: 'lesson', id: 'caching' }, skipProbe: true })).json() as any;
    s = await (await post(c, `/api/session/${s.sessionId}/step`, { input: { ack: 'ok' } })).json();
    s = await (await post(c, `/api/session/${s.sessionId}/step`, { input: { ack: 'skip' } })).json();
    assert.equal(s.turn.type, 'explain'); assert.match(s.turn.markdown, /Пояснення від моделі/);
    const before = c.cloud.calls.length; assert.ok(before > 0);

    const st = await (await post(c, '/api/routing', { allowCloud: false })).json() as any;
    assert.equal(st.allowCloud, false);
    assert.equal(st.connectors.find((x: any) => x.id === 'cloudx').blocked, true);
    assert.equal(st.mode, 'model'); // локальний у ланцюжку лишився, хоч і недоступний
    assert.deepEqual(loadConfigFrom(c.cfgFile).routing.allowCloud, false);

    const t1 = await (await post(c, '/api/connectors/cloudx/test', {})).json() as any;
    assert.equal(t1.ok, false); assert.match(t1.detail, /allowCloud/);
    s = await (await post(c, `/api/session/${s.sessionId}/step`, { input: { ack: 'ok' } })).json();
    assert.equal(c.cloud.calls.length, before, 'жодних звернень до хмари після вимкнення');
    assert.match(s.notice ?? '', /недоступна|Усі конектори/);
    assert.ok(s.turn.markdown || s.turn.type === 'explain' || s.turn.type === 'check');

    assert.equal((await post(c, '/api/routing', { strong: ['нема'] })).status, 400);
    assert.equal((await post(c, '/api/routing', { allowCloud: 'так' })).status, 400);
    assert.equal((await post(c, '/api/routing', { strong: 'ollama' })).status, 400);
    const ok = await (await post(c, '/api/routing', { strong: ['cloudx', 'ollama'], allowCloud: true })).json() as any;
    assert.deepEqual(ok.routing.strong, ['cloudx', 'ollama']);
    assert.equal(loadConfigFrom(c.cfgFile).routing.strong[0], 'cloudx');
    const t2 = await (await post(c, '/api/connectors/cloudx/test', {})).json() as any;
    assert.equal(t2.ok, true);
    assert.equal((await post(c, '/api/connectors/нема/test', {})).status, 404);
  } finally { await c.close(); }
});
function loadConfigFrom(path: string): MentorConfig { return loadConfig({ MENTOR_CONFIG: path } as NodeJS.ProcessEnv).config; }

test('Статус не містить ключів і повних адрес; режим «без моделі», якщо ланцюжок порожній', async () => {
  const c = await setup({ allowCloud: false });
  try {
    await post(c, '/api/routing', { strong: ['cloudx'], cheap: [], embed: [] });
    const st = await (await fetch(c.base + '/api/status')).json() as any;
    assert.equal(st.mode, 'offline');
    const raw = JSON.stringify(st);
    assert.ok(!/X_KEY|sk-|api\.example\.com\/v1/.test(raw));
    assert.equal(st.connectors.find((x: any) => x.id === 'cloudx').host, 'api.example.com');
    const g = await (await fetch(c.base + '/api/guide')).json() as any;
    assert.equal(g.lessons.length, 40); assert.ok(g.paths.length >= 3); assert.equal(g.problems.length, 16);
    // у режимі без моделі сесія працює повністю
    const s = await (await post(c, '/api/session', { goal: { type: 'lesson', id: 'caching' }, skipProbe: true })).json() as any;
    assert.equal(s.turn.type, 'plan');
    assert.equal(c.cloud.calls.length, 0);
  } finally { await c.close(); }
});

test('Питання до посібника: потік SSE з джерелами; без моделі — уривки', async () => {
  const c = await setup();
  try {
    const ev = await readSse(await post(c, '/api/ask?stream=1', { question: 'що таке TTL у кеші' }));
    const result = ev.find((e) => e.event === 'result')!.data;
    assert.equal(result.mode, 'model'); assert.ok(result.sources.length > 0);
    assert.ok(ev.some((e) => e.event === 'delta'));
    await post(c, '/api/routing', { strong: [], cheap: [], embed: [] });
    const off = await (await post(c, '/api/ask', { question: 'що таке TTL у кеші' })).json() as any;
    assert.equal(off.mode, 'offline'); assert.match(off.answer, /Найближче в курсі/);
    const errEv = await readSse(await post(c, '/api/ask?stream=1', { question: 'ґґґ ъъъ' }));
    assert.equal(errEv.find((e) => e.event === 'result')!.data.sources.length, 0);
  } finally { await c.close(); }
});

test('Голос (Whisper): не налаштовано → 404; хмарний Whisper за allowCloud=false не отримує аудіо; локальний працює', async () => {
  const none = await setup();
  try { assert.equal((await fetch(none.base + '/api/stt', { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: Buffer.alloc(500) })).status, 404); } finally { await none.close(); }

  const cloudW = await setup({ whisperUrl: 'https://whisper.example.com/v1', allowCloud: false });
  try {
    const r = await fetch(cloudW.base + '/api/stt', { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: Buffer.alloc(500) });
    assert.equal(r.status, 403);
    const st = await (await fetch(cloudW.base + '/api/status')).json() as any;
    assert.equal(st.services.whisper.blocked, true);
  } finally { await cloudW.close(); }

  const mock = await startMock((req, res) => { json(res, { text: ' привіт, світе ' }); void req; });
  const local = await setup({ whisperUrl: mock.url + '/v1', allowCloud: false });
  try {
    const bad = await fetch(local.base + '/api/stt', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: Buffer.alloc(500) });
    assert.equal(bad.status, 415);
    const tiny = await fetch(local.base + '/api/stt', { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: Buffer.alloc(10) });
    assert.equal(tiny.status, 400);
    const r = await fetch(local.base + '/api/stt?lang=uk', { method: 'POST', headers: { 'content-type': 'audio/webm;codecs=opus' }, body: Buffer.alloc(600, 1) });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { text: 'привіт, світе' });
    assert.match(mock.requests[0]!.url, /audio\/transcriptions/);
  } finally { await local.close(); await mock.close(); }
});

test('Файл конфігурації після змін маршрутизації без секретів і з правами для звичайного запису', async () => {
  const c = await setup();
  try {
    await post(c, '/api/routing', { allowCloud: false });
    const raw = readFileSync(c.cfgFile, 'utf8');
    assert.ok(!/apiKey"|sk-/.test(raw));
    assert.ok(statSync(c.cfgFile).isFile());
  } finally { await c.close(); }
});

test('Візуали: API списку, шаблонів, перевірки, збереження й генерації; статика visual.js; курс у статусі', async () => {
  const gen: Script = (req) => {
    const text = req.messages.map((m) => m.content).join('\n');
    if (/author_request/.test(text)) return JSON.stringify({ kind: 'diagram', id: 'heart', title: 'Як працює серце', nodes: { a: { icon: 'heart', label: 'Передсердя', x: 0, y: 0 }, v: { icon: 'heart', label: 'Шлуночок', x: 2, y: 0 } }, edges: [['a', 'v']], steps: [{ title: 'Кров надходить', flow: [['a', 'v']] }] });
    return smart(req, 0);
  };
  const c = await setup({ local: gen });
  try {
    const js = await fetch(c.base + '/visual.js');
    assert.equal(js.status, 200); assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.match(await (await fetch(c.base + '/')).text(), /<script src="\/visual\.js" defer><\/script>/);
    const st = await (await fetch(c.base + '/api/status')).json() as any;
    assert.equal(st.course.title, 'Великий тестовий курс');
    const gi = await (await fetch(c.base + '/api/guide')).json() as any;
    assert.equal(gi.visuals['redundancy'], 1);

    const list = await (await fetch(c.base + '/api/visuals/redundancy')).json() as any;
    assert.deepEqual(list.visuals.map((x: any) => x.source), ['lesson', 'content']);
    assert.equal((await fetch(c.base + '/api/visuals/no-such-lesson')).status, 404);
    const tpl = await (await fetch(c.base + '/api/visuals/templates')).json() as any;
    assert.equal(tpl.diagram.kind, 'diagram'); assert.equal(tpl.model3d.kind, 'model3d');

    const okv = await (await post(c, '/api/visuals/validate', { visual: tpl.model3d })).json() as any;
    assert.equal(okv.ok, true);
    const badv = await (await post(c, '/api/visuals/validate', { visual: { kind: 'diagram' } })).json() as any;
    assert.equal(badv.ok, false); assert.ok(badv.errors.length > 0);

    const saved = await post(c, '/api/visuals/caching', { visuals: [tpl.diagram] });
    assert.equal(saved.status, 200);
    assert.deepEqual(((await saved.json()) as any).visuals.map((x: any) => x.source), ['lesson', 'user']);
    assert.ok(readFileSync(join(c.dir, 'visuals', '_', 'caching.json'), 'utf8').includes('water-cycle'));
    // plots: the API adds parsed expression trees, the stored file keeps only the author's JSON
    assert.equal(tpl.plot.kind, 'plot');
    const pv = await (await post(c, '/api/visuals/validate', { visual: tpl.plot })).json() as any;
    assert.equal(pv.ok, true); assert.equal(pv.visual.ast.curves.up.t, 'bin');
    const savedPlot = await post(c, '/api/visuals/caching', { visuals: [tpl.diagram, tpl.plot] });
    assert.equal(savedPlot.status, 200);
    const listed = ((await savedPlot.json()) as any).visuals.find((x: any) => x.visual.kind === 'plot');
    assert.ok(listed.visual.ast.points.v.y);
    assert.ok(!readFileSync(join(c.dir, 'visuals', '_', 'caching.json'), 'utf8').includes('"ast"'));
    const rejected = await post(c, '/api/visuals/caching', { visuals: [{ kind: 'model3d', id: 'x' }] });
    assert.equal(rejected.status, 400);

    const g = await post(c, '/api/visuals/generate', { kind: 'diagram', prompt: 'як працює серце', lessonId: 'caching' });
    assert.equal(g.status, 200);
    const gj = await g.json() as any;
    assert.equal(gj.visual.id, 'heart'); assert.equal(gj.connector, 'ollama');
    assert.equal((await post(c, '/api/visuals/generate', { kind: 'video', prompt: 'x' })).status, 400);
    assert.equal((await post(c, '/api/visuals/generate', { kind: 'diagram', prompt: '' })).status, 400);
  } finally { await c.close(); }
});

test('Візуали: генерація без доступної моделі — 503, а не падіння', async () => {
  const c = await setup({ local: down, cloud: down, allowCloud: false });
  try {
    const r = await post(c, '/api/visuals/generate', { kind: 'model3d', prompt: 'двигун' });
    assert.ok(r.status >= 500 && r.status < 600, String(r.status));
    assert.ok(((await r.json()) as any).error.message);
  } finally { await c.close(); }
});

test('Самодостатнє навчання: за замовчуванням модель лише для створення, наставник її не викликає', async () => {
  const c = await setup({ learnWithModel: false });
  try {
    const st = await (await fetch(c.base + '/api/status')).json() as any;
    assert.equal(st.mode, 'offline'); assert.equal(st.authoring, true); assert.equal(st.routing.learnWithModel, false);
    const before = c.local.calls.length + c.cloud.calls.length;
    const s = await (await post(c, '/api/session', { goal: { type: 'lesson', id: 'caching' }, skipProbe: true })).json() as any;
    assert.equal(s.turn.type, 'plan');
    assert.equal(c.local.calls.length + c.cloud.calls.length, before, 'learning must not call the model');
    // turning it on is an explicit choice, saved with the routing
    const r = await (await post(c, '/api/routing', { learnWithModel: true })).json() as any;
    assert.equal(r.routing.learnWithModel, true);
    assert.equal(((await (await fetch(c.base + '/api/status')).json()) as any).mode, 'model');
    assert.equal((await post(c, '/api/routing', { learnWithModel: 'так' })).status, 400);
  } finally { await c.close(); }
});

test('Курс із підручника через API: завантаження, структура, створення каркаса, джерело в списку курсів', async () => {
  const c = await setup({ library: true });
  try {
    const body = (n: number) => Array.from({ length: 120 }, (_, i) => ['кут', 'сторона', 'вершина', 'площа', 'коло'][(i * n) % 5]).join(' ');
    const text = ['Геометрія', 'ЗМІСТ\nРозділ 1. Фігури\n1. Кути ...... 2\n2. Сторони ...... 3\nРозділ 2. Площі\n3. Площа ...... 4\n4. Коло ...... 5', '1. Кути\n' + body(1), '2. Сторони\n' + body(2), '3. Площа\n' + body(3), '4. Коло\n' + body(4)].join('\f');
    const up = await fetch(c.base + '/api/sources', { method: 'POST', headers: { 'content-type': 'text/plain', 'x-file-name': encodeURIComponent('Геометрія.txt') }, body: text });
    assert.equal(up.status, 200);
    const info = await up.json() as any;
    assert.equal(info.fromToc, true); assert.equal(info.chapters.length, 2);
    assert.equal((await fetch(c.base + '/api/sources/' + info.id)).status, 200);
    assert.equal((await fetch(c.base + '/api/sources', { method: 'POST', headers: { 'content-type': 'image/png' }, body: 'x' })).status, 415);
    const big = await new Promise<number>((resolve, reject) => {
      const rq = httpRequest(c.base + '/api/sources', { method: 'POST', headers: { 'content-type': 'application/pdf', 'content-length': String(151 * 1024 * 1024) } }, (r) => { r.resume(); resolve(r.statusCode ?? 0); });
      rq.on('error', reject); rq.write('x');
    });
    assert.equal(big, 413, 'over 150 MB');
    assert.equal((await post(c, '/api/courses/build', { sourceId: info.id, source: {} })).status, 400, 'the source title is required');
    const job = await (await post(c, '/api/courses/build', { sourceId: info.id, mode: 'skeleton', source: { title: 'Геометрія 8', authors: 'Автор А.' } })).json() as any;
    let j = job;
    for (let k = 0; k < 100 && j.state === 'running'; k++) { await new Promise((r) => setTimeout(r, 20)); j = await (await fetch(c.base + '/api/courses/build/' + job.id)).json(); }
    assert.equal(j.state, 'done', j.error);
    const list = await (await fetch(c.base + '/api/courses')).json() as any;
    const k = list.courses.find((x: any) => x.id === j.courseId);
    assert.equal(k.source.title, 'Геометрія 8'); assert.equal(k.source.authors, 'Автор А.'); assert.equal(k.lessons, 4);
  } finally { await c.close(); }
});

test('Режим учня: розділи розробника приховані (404), навчання й вибір курсу працюють', async () => {
  const c = await setup({ admin: false });
  try {
    const st = await (await fetch(c.base + '/api/status')).json() as any;
    assert.equal(st.admin, false);
    assert.equal(st.connectors, undefined, 'no connection details for a learner'); assert.equal(st.routing, undefined); assert.equal(st.services, undefined);
    for (const [method, path] of [['POST', '/api/routing'], ['POST', '/api/connectors/ollama/test'], ['GET', '/api/visuals/templates'], ['POST', '/api/visuals/validate'], ['POST', '/api/visuals/generate'], ['POST', '/api/sources'],['POST', '/api/courses/build'], ['GET', '/api/sources/' + 'a'.repeat(64)], ['GET', '/api/courses/build/' + '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12)], ['PUT', '/api/visuals/caching'], ['DELETE', '/api/visuals/caching'], ['GET', '/api/local'], ['POST', '/api/local/pull'], ['POST', '/api/local/start']] as const) {
      const r = await fetch(c.base + path, { method, headers: { 'content-type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) });
      assert.equal(r.status, 404, method + ' ' + path);
    }
    assert.equal((await fetch(c.base + '/api/guide')).status, 200);
    assert.equal((await fetch(c.base + '/api/courses')).status, 200);
    assert.equal((await fetch(c.base + '/api/visuals/caching')).status, 200, 'learners still see lesson visuals');
    const s = await (await post(c, '/api/session', { goal: { type: 'lesson', id: 'caching' }, skipProbe: true })).json() as any;
    assert.ok(s.turn);
  } finally { await c.close(); }
});
