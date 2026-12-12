import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../src/app.js';
import { validateConfig } from '../src/config.js';
import { recommend } from '../src/local/catalog.js';
import { probeHardware, type Hardware, type Runner } from '../src/local/hardware.js';
import { MemoryStore } from '../src/learn/store.js';
import { json, startMock } from './helpers/mock-server.js';

const hw = (o: Partial<Hardware> = {}): Hardware => ({
  os: 'win32', arch: 'x64', cpu: { model: 'cpu', cores: 16 }, ramGB: 16, freeRamGB: 8, gpus: [], unifiedMemory: false,
  modelsDir: { path: 'C:\\m', freeGB: 100 }, otherDisks: [], checkedAt: '', ...o,
});

test('Вибір Gemma 4 під пристрій: відеокарта, лише процесор, Apple, мало пам’яті, мало місця', () => {
  // 24 GB card: the biggest model fits and runs fast
  assert.equal(recommend(hw({ ramGB: 64, gpus: [{ name: 'RTX 4090', vendor: 'nvidia', vramGB: 24, dedicated: true }] })).choice, 'gemma4:31b');
  // 8 GB card: E4B mostly on the card; 12B would be slow
  const r8 = recommend(hw({ gpus: [{ name: 'RTX 4060', vendor: 'nvidia', vramGB: 8, dedicated: true }] }));
  assert.equal(r8.choice, 'gemma4:e4b');
  assert.equal(r8.models.find((m) => m.tag === 'gemma4:e2b')!.fit, 'fast');
  assert.equal(r8.models.find((m) => m.tag === 'gemma4:12b')!.fit, 'slow');
  // integrated graphics, 16 GB, many cores: E4B on the processor (the machine this was written on)
  const cpu = recommend(hw({ gpus: [{ name: 'Intel UHD', vendor: 'intel', vramGB: null, dedicated: false }] }));
  assert.equal(cpu.choice, 'gemma4:e4b');
  assert.equal(cpu.models.find((m) => m.tag === 'gemma4:26b')!.fit, 'no');
  // few cores: nothing is quick, the lightest that runs
  assert.equal(recommend(hw({ cpu: { model: 'x', cores: 4 } })).choice, 'gemma4:e2b');
  // Apple Silicon: unified memory; 32 GB takes the 31B, 16 GB the 12B, 8 GB E2B
  assert.equal(recommend(hw({ os: 'darwin', arch: 'arm64', ramGB: 32, unifiedMemory: true })).choice, 'gemma4:31b');
  assert.equal(recommend(hw({ os: 'darwin', arch: 'arm64', ramGB: 16, unifiedMemory: true })).choice, 'gemma4:12b');
  assert.equal(recommend(hw({ os: 'darwin', arch: 'arm64', ramGB: 8, unifiedMemory: true })).choice, 'gemma4:e2b');
  // 4 GB: no local model
  const tiny = recommend(hw({ ramGB: 4 }));
  assert.equal(tiny.choice, null); assert.match(tiny.reason, /замало пам’яті/);
  // full drive: say so and suggest a roomier one
  const full = recommend(hw({ modelsDir: { path: 'C:\\m', freeGB: 3 }, otherDisks: [{ path: 'D:\\', freeGB: 300 }] }));
  assert.equal(full.disk.ok, false); assert.equal(full.disk.suggest, 'D:\\'); assert.match(full.reason, /OLLAMA_MODELS/);
});

test('Перевірка заліза: nvidia-smi, адаптери Windows (64-бітний розмір із реєстру), вільне місце', async () => {
  const run: Runner = async (cmd) => {
    if (cmd === 'nvidia-smi') return 'NVIDIA GeForce RTX 3060, 12288\n';
    if (cmd === 'powershell') return JSON.stringify({ r: [{ n: 'AMD Radeon RX 6800', m: 17163091968 }], c: [{ n: 'NVIDIA GeForce RTX 3060', m: 4293918720 }, { n: 'AMD Radeon RX 6800', m: 4293918720 }, { n: 'Intel(R) UHD Graphics', m: 2147479552 }] });
    return null;
  };
  const h = await probeHardware({ run, os: 'win32', arch: 'x64', ramBytes: 32 * 2 ** 30, freeRamBytes: 20 * 2 ** 30, env: { OLLAMA_MODELS: 'E:\\models' }, space: (p) => (p.startsWith('E:') ? 250 : p === 'D:\\' ? 40 : null) });
  assert.equal(h.ramGB, 32);
  assert.deepEqual(h.gpus.map((g) => [g.name, g.vramGB, g.dedicated]), [['NVIDIA GeForce RTX 3060', 12, true], ['AMD Radeon RX 6800', 16, true], ['Intel(R) UHD Graphics', null, false]]);
  assert.deepEqual(h.modelsDir, { path: 'E:\\models', freeGB: 250 });
  // programs that are missing give an empty list, not a crash
  const none = await probeHardware({ run: async () => null, os: 'linux', space: () => 10 });
  assert.deepEqual(none.gpus, []);
});

function setup(ollamaUrl: string) {
  const dir = mkdtempSync(join(tmpdir(), 'mentor-local-'));
  const cfgFile = join(dir, 'config.json');
  const config = validateConfig({ connectors: [{ id: 'ollama', type: 'ollama', baseUrl: ollamaUrl }], routing: { strong: ['ollama'], embed: [], allowCloud: false } });
  const app = new App({ config, configFile: cfgFile, home: dir, store: new MemoryStore(), env: {}, admin: true, localProbe: async () => hw(), run: async () => null });
  return { app, cfgFile };
}

test('Локальна модель: фонова перевірка, завантаження з прогресом, підключення наставнику й збереження', async () => {
  let pulled = false;
  const mock = await startMock(async (req, res) => {
    if (req.url === '/api/version') return json(res, { version: '0.20.0' });
    if (req.url === '/api/tags') return json(res, { models: pulled ? [{ name: 'gemma4:e4b' }] : [] });
    if (req.url === '/api/pull') {
      assert.deepEqual(JSON.parse(req.body), { model: 'gemma4:e4b', stream: true });
      res.setHeader('content-type', 'application/x-ndjson');
      res.write('{"status":"pulling manifest"}\n{"status":"pulling a1","total":100,"completed":40}\n');
      await new Promise((r) => setTimeout(r, 30));
      res.write('{"status":"pulling a1","total":100,"completed":100}\n');
      pulled = true;
      return res.end('{"status":"success"}\n');
    }
    json(res, {}, 404);
  });
  try {
    const { app, cfgFile } = setup(mock.url);
    assert.equal(app.status().mode, 'offline');
    app.local.refresh(); assert.equal(app.local.state().checking, true, 'the check runs in the background');
    await app.local.settled();
    const st = app.local.state();
    assert.equal(st.ollama?.running, true); assert.equal(st.recommendation?.choice, 'gemma4:e4b');
    await assert.rejects(app.local.use('gemma4:e4b'), /ще не завантажена/);
    assert.throws(() => app.local.pull('llama:70b'), /Невідома модель/);
    app.local.pull('gemma4:e4b');
    assert.throws(() => app.local.pull('gemma4:e4b'), /уже завантажується/);
    for (let i = 0; i < 100 && app.local.state().pull!.state === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
    const p = app.local.state().pull!;
    assert.equal(p.state, 'done', p.error); assert.equal(p.completed, 100);
    // the mentor now learns with the local model, first in the chain
    assert.equal(app.local.state().active, 'gemma4:e4b');
    const r = app.status().routing;
    assert.equal(r.strong[0], 'local'); assert.equal(r.cheap[0], 'local'); assert.equal(r.learnWithModel, true);
    assert.equal(app.status().mode, 'model');
    const saved = JSON.parse(readFileSync(cfgFile, 'utf8'));
    assert.deepEqual(saved.connectors.find((c: { id: string }) => c.id === 'local'), { id: 'local', type: 'ollama', baseUrl: mock.url, model: 'gemma4:e4b', label: 'Gemma 4 E4B (локально)', numCtx: 8192, timeoutMs: 300000 });
    // using it again does not duplicate the connector
    await app.local.use('gemma4:e4b');
    assert.equal(app.config.connectors.filter((c) => c.id === 'local').length, 1);
  } finally { await mock.close(); }
});

test('Локальна модель: Ollama не запущена й не встановлена — зрозумілий стан, без падіння', async () => {
  const { app } = setup('http://127.0.0.1:9');
  app.local.refresh(); await app.local.settled();
  const st = app.local.state();
  assert.deepEqual(st.ollama, { installed: false, running: false, models: [] });
  await assert.rejects(app.local.startOllama(), /не встановлено/);
});

test('Замало місця: завантаження не стартує', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mentor-local-'));
  const app = new App({ config: validateConfig({ connectors: [{ id: 'ollama', type: 'ollama', baseUrl: 'http://127.0.0.1:9' }], routing: { strong: ['ollama'], embed: [], allowCloud: false } }), configFile: join(dir, 'c.json'), home: dir, store: new MemoryStore(), env: {}, localProbe: async () => hw({ modelsDir: { path: 'C:\\m', freeGB: 3 } }), run: async () => null });
  app.local.refresh(); await app.local.settled();
  assert.throws(() => app.local.pull('gemma4:e4b'), /Замало місця/);
});

test('Завантаження моделі: помилка Ollama в потоці й скасування', async () => {
  let mode: 'error' | 'slow' = 'error';
  const mock = await startMock(async (req, res) => {
    if (req.url === '/api/version') return json(res, { version: '0.20.0' });
    if (req.url === '/api/tags') return json(res, { models: [] });
    if (req.url === '/api/pull') {
      res.setHeader('content-type', 'application/x-ndjson');
      if (mode === 'error') return res.end('{"status":"pulling manifest"}\n{"error":"pull model manifest: file does not exist"}\n');
      res.write('{"status":"pulling a1","total":100,"completed":1}\n');
      return new Promise<void>((r) => setTimeout(() => { res.end(); r(); }, 2000));
    }
    json(res, {}, 404);
  });
  try {
    const { app } = setup(mock.url);
    app.local.refresh(); await app.local.settled();
    app.local.pull('gemma4:e2b');
    for (let i = 0; i < 100 && app.local.state().pull!.state === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(app.local.state().pull!.state, 'error'); assert.match(app.local.state().pull!.error!, /file does not exist/);
    assert.equal(app.local.state().active, null, 'nothing is connected after a failed pull');
    mode = 'slow';
    app.local.pull('gemma4:e2b');
    for (let i = 0; i < 50 && app.local.state().pull!.completed === 0; i++) await new Promise((r) => setTimeout(r, 20));
    app.local.cancelPull();
    for (let i = 0; i < 100 && app.local.state().pull!.state === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(app.local.state().pull!.state, 'cancelled');
    assert.equal(app.local.state().active, null);
  } finally { await mock.close(); }
});

test('Невиміряне вільне місце не блокує завантаження', () => {
  const r = recommend(hw({ modelsDir: { path: 'C:\\m', freeGB: null } }));
  assert.equal(r.disk.ok, true); assert.ok(r.models.every((m) => m.diskOk));
});
