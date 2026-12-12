import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FIXTURE_DIR } from './helpers/fixture.js';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const FIXTURE_ID = 'velykyi-testovyi-kurs';

interface Run { code: number | null; out: string; err: string }
function run(args: string[], o: { home: string; stdin?: string; env?: Record<string, string> }): Promise<Run> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, MENTOR_HOME: o.home, MENTOR_CONFIG: join(o.home, 'config.json'), NO_COLOR: '1', ...(o.env ?? {}) };
    for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY']) if (!(o.env && k in o.env)) delete env[k];
    const ch = spawn(process.execPath, ['--import', 'tsx', CLI, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    ch.stdout.on('data', (d: Buffer) => { out += d.toString(); }); ch.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    ch.on('error', reject); ch.on('close', (code) => resolve({ code, out, err }));
    if (o.stdin !== undefined) ch.stdin.end(o.stdin); else ch.stdin.end();
  });
}
const home = (): string => mkdtempSync(join(tmpdir(), 'mentor-cli-'));

test('CLI: довідка, невідома команда', async () => {
  const h = home();
  const a = await run(['help'], { home: h });
  assert.equal(a.code, 0); assert.match(a.out, /serve/); assert.match(a.out, /doctor/);
  const b = await run(['bogus'], { home: h });
  assert.equal(b.code, 2); assert.match(b.err, /Невідома команда/);
});

test('init: шаблони, пріоритет локальних, allowCloud за наявності хмарних, відмова перезаписувати без --force', async () => {
  const h = home();
  const a = await run(['init', '--preset', 'anthropic,ollama'], { home: h });
  assert.equal(a.code, 0, a.err);
  const cfg = JSON.parse(readFileSync(join(h, 'config.json'), 'utf8'));
  assert.deepEqual(cfg.routing.strong, ['ollama', 'anthropic']);
  assert.equal(cfg.routing.allowCloud, true); assert.deepEqual(cfg.routing.embed, ['ollama']);
  assert.ok(!JSON.stringify(cfg).includes('sk-'));
  const again = await run(['init'], { home: h });
  assert.equal(again.code, 1); assert.match(again.err, /--force/);
  const local = await run(['init', '--preset', 'ollama,lmstudio', '--force', '--qdrant', 'http://localhost:6333', '--whisper', 'http://localhost:9000/v1'], { home: h });
  assert.equal(local.code, 0, local.err);
  const c2 = JSON.parse(readFileSync(join(h, 'config.json'), 'utf8'));
  assert.equal(c2.routing.allowCloud, false); assert.equal(c2.services.qdrant.url, 'http://localhost:6333'); assert.equal(c2.services.whisper.baseUrl, 'http://localhost:9000/v1');
  const bad = await run(['init', '--preset', 'nonsense', '--force'], { home: h });
  assert.equal(bad.code, 1); assert.match(bad.err, /Невідомий шаблон/);
});

test('key: ключ із stdin зберігається окремо з правами 0600, не показується; невідомий id відхиляється', async () => {
  const h = home();
  await run(['init', '--preset', 'anthropic'], { home: h });
  const set = await run(['key', 'set', 'anthropic'], { home: h, stdin: 'sk-test-SECRET-123\n' });
  assert.equal(set.code, 0, set.err);
  assert.ok(!set.out.includes('SECRET'));
  const p = join(h, 'secrets.json');
  // POSIX file modes do not exist on Windows (NTFS ACLs instead).
  if (process.platform !== 'win32') assert.equal(statSync(p).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(p, 'utf8')).anthropic, 'sk-test-SECRET-123');
  assert.ok(!readFileSync(join(h, 'config.json'), 'utf8').includes('SECRET'));
  const list = await run(['key', 'list'], { home: h });
  assert.match(list.out, /anthropic/); assert.ok(!list.out.includes('SECRET'));
  const con = await run(['connectors'], { home: h });
  assert.match(con.out, /ключ=є/); assert.ok(!con.out.includes('SECRET'));
  assert.equal((await run(['key', 'set', 'невідомий'], { home: h, stdin: 'x\n' })).code, 1);
  assert.equal((await run(['key', 'set', 'anthropic'], { home: h, stdin: '\n' })).code, 1);
  const rm = await run(['key', 'rm', 'anthropic'], { home: h });
  assert.equal(rm.code, 0);
  assert.ok(!readFileSync(p, 'utf8').includes('SECRET'));
});

test('doctor: працює без запущених сервісів; при allowCloud=false хмарні конектори не перевіряються', async () => {
  const h = home();
  writeFileSync(join(h, 'config.json'), JSON.stringify({
    connectors: [{ id: 'ollama', type: 'ollama', baseUrl: 'http://127.0.0.1:9' }, { id: 'oa', type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY' }],
    routing: { strong: ['ollama', 'oa'], allowCloud: false },
  }));
  const empty = await run(['doctor'], { home: h });
  assert.equal(empty.code, 0, empty.err + empty.out); assert.match(empty.out, /Курс не імпортовано/);
  assert.equal((await run(['course', 'import', FIXTURE_DIR], { home: h })).code, 0);
  const r = await run(['doctor'], { home: h });
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /нуль трафіку в хмару/);
  assert.match(r.out, /пропущено \(allowCloud=false\)/);
  assert.match(r.out, /Жоден конектор не відповідає/);
  assert.match(r.out, /40 уроків/);
  writeFileSync(join(h, 'config.json'), '{"connectors": []}');
  const bad = await run(['doctor'], { home: h });
  assert.equal(bad.code, 3);
  const noq = await run(['index'], { home: (() => { const x = home(); writeFileSync(join(x, 'config.json'), JSON.stringify({ connectors: [{ id: 'ollama', type: 'ollama' }] })); return x; })() });
  assert.equal(noq.code, 3); assert.match(noq.err, /Qdrant не налаштовано/);
});

test('serve: справжній запуск, відповідає на /api/status, коректно зупиняється за SIGINT; чужий Host відхиляється', async () => {
  const h = home();
  writeFileSync(join(h, 'config.json'), JSON.stringify({ connectors: [{ id: 'ollama', type: 'ollama', baseUrl: 'http://127.0.0.1:9' }], routing: { strong: ['ollama'], allowCloud: false } }));
  const env = { ...process.env, MENTOR_HOME: h, MENTOR_CONFIG: join(h, 'config.json'), NO_COLOR: '1' };
  const ch = spawn(process.execPath, ['--import', 'tsx', CLI, 'serve', '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const url = await new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('сервер не стартував: ' + out)), 15000);
    ch.stdout.on('data', (d: Buffer) => { out += d.toString(); const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(out); if (m) { clearTimeout(t); resolve(m[0]); } });
    ch.on('close', () => reject(new Error('процес завершився: ' + out)));
  });
  try {
    const st = await (await fetch(url + '/api/status')).json() as any;
    assert.equal(st.allowCloud, false); assert.equal(st.admin, false); assert.equal(st.connectors, undefined, 'learner mode: no connection details');
    assert.equal((await fetch(url + '/')).status, 200);
  } finally {
    const code = await new Promise<number | null>((r) => { ch.on('close', r); ch.kill('SIGINT'); });
    // On Windows kill('SIGINT') terminates the process without running handlers.
    if (process.platform !== 'win32') assert.equal(code, 0);
  }
});

test('chat: сценарій із каналу проходить цикл без моделі до підсумку; закінчення введення не втрачає сесію', async () => {
  const h = home();
  writeFileSync(join(h, 'config.json'), JSON.stringify({ connectors: [{ id: 'ollama', type: 'ollama', baseUrl: 'http://127.0.0.1:9' }], routing: { strong: [], allowCloud: false } }));
  const none = await run(['chat'], { home: h, stdin: '' });
  assert.equal(none.code, 3); assert.match(none.err, /Курс не імпортовано/);
  assert.equal((await run(['course', 'import', FIXTURE_DIR], { home: h })).code, 0);
  const r = await run(['chat', '--goal', 'lesson:caching', '--skip-probe'], { home: h, stdin: '1\n'.repeat(60) });
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /Підсумок/);
  assert.ok(existsSync(join(h, 'data', FIXTURE_ID, 'learner.json')));
  const cut = await run(['chat', '--goal', 'lesson:caching', '--skip-probe'], { home: h, stdin: '\n\n' });
  assert.equal(cut.code, 0); assert.match(cut.out, /Сесію збережено/);
});

test('course: імпорт із теки й файлу, список, вибір активного, видалення', async () => {
  const h = home();
  assert.match((await run(['course', 'list'], { home: h })).out, /Курсів немає/);
  const a = await run(['course', 'import', FIXTURE_DIR], { home: h });
  assert.equal(a.code, 0, a.err); assert.match(a.out, new RegExp(`Імпортовано курс «Великий тестовий курс» \\(${FIXTURE_ID}\\): 40 уроків`));
  const b = await run(['course', 'import', join(import.meta.dirname, '..', 'docs', 'course-example.json')], { home: h });
  assert.equal(b.code, 0, b.err); assert.match(b.out, /mentor course use water-cycle/);
  assert.match((await run(['course', 'list'], { home: h })).out, new RegExp(`● ${FIXTURE_ID}`));
  assert.equal((await run(['course', 'use', 'water-cycle'], { home: h })).code, 0);
  assert.match((await run(['course', 'list'], { home: h })).out, /● water-cycle/);
  const bad = await run(['course', 'use', 'nope'], { home: h });
  assert.equal(bad.code, 1); assert.match(bad.err, /Курс не знайдено/);
  assert.equal((await run(['course', 'rm', 'water-cycle'], { home: h })).code, 0);
  assert.match((await run(['course', 'list'], { home: h })).out, new RegExp(`● ${FIXTURE_ID}`));
});
