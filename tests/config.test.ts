import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateConfig, defaultConfig, setSecret, readSecrets, resolveKey, loadConfig } from '../src/config.js';
import { createConnector, buildConnectors } from '../src/connectors/factory.js';
import { PRESETS } from '../src/connectors/presets.js';
import { MentorError } from '../src/util/errors.js';

test('validateConfig: коректна конфігурація проходить, маршрут за замовчуванням = усі конектори', () => {
  const c = validateConfig({ connectors: [{ id: 'ollama', type: 'ollama' }, { id: 'oa', type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY' }] });
  assert.deepEqual(c.routing.strong, ['ollama', 'oa']); assert.equal(c.routing.allowCloud, true); assert.equal(c.server.port, 4317);
});

test('validateConfig: збирає ВСІ помилки одразу, без ключів у конфігурації', () => {
  try {
    validateConfig({ connectors: [{ id: 'A b', type: 'x' }, { id: 'oa', type: 'openai' }, { id: 'oa', type: 'anthropic', apiKey: 'sk-1' }], routing: { strong: ['нема'] }, server: { port: 99999 }, services: { qdrant: { url: 'ftp://x' } } });
    assert.fail('мала бути помилка');
  } catch (e) {
    assert.ok(e instanceof MentorError && e.code === 'config');
    for (const part of ['connectors[0].id', 'baseUrl', 'дубль «oa»', 'apiKey', 'невідомий конектор «нема»', 'server.port', 'qdrant.url']) assert.ok(e.message.includes(part), part + '\n' + e.message);
  }
});

test('validateConfig: нижні межі й типи', () => {
  try { validateConfig({ connectors: [{ id: 'o', type: 'ollama', numCtx: -1, timeoutMs: 'x', jsonMode: 'так', kind: 'space' }] }); assert.fail('мала бути помилка'); }
  catch (e) { for (const k of ['numCtx', 'timeoutMs', 'jsonMode', 'kind']) assert.ok((e as Error).message.includes(k), k); }
  assert.throws(() => validateConfig({ connectors: [] }), /принаймні один/);
  assert.throws(() => validateConfig(null), /JSON-об’єктом/);
});

test('defaultConfig: Ollama завжди, хмарні — лише за наявності ключів у середовищі', () => {
  assert.deepEqual(defaultConfig({}).connectors.map((c) => c.id), ['ollama']);
  const c = defaultConfig({ ANTHROPIC_API_KEY: 'k', GEMINI_API_KEY: 'g' });
  assert.deepEqual(c.connectors.map((x) => x.id), ['ollama', 'anthropic', 'gemini']);
  assert.deepEqual(c.routing.strong, ['ollama', 'anthropic', 'gemini']); assert.deepEqual(c.routing.embed, ['ollama']);
});

test('Ключі: env має пріоритет над файлом секретів; файл — 0600; конфіг ключів не містить', () => {
  const home = mkdtempSync(join(tmpdir(), 'mentor-'));
  const env = { MENTOR_HOME: home, MY_KEY: 'from-env-123456' } as NodeJS.ProcessEnv;
  setSecret('oa', 'from-file-123456', env);
  // POSIX file modes do not exist on Windows (NTFS ACLs instead).
  if (process.platform !== 'win32') assert.equal(statSync(join(home, 'secrets.json')).mode & 0o077, 0, 'файл секретів недоступний іншим');
  const secrets = readSecrets(env);
  assert.equal(resolveKey({ id: 'oa', apiKeyEnv: 'MY_KEY' }, env, secrets), 'from-env-123456');
  assert.equal(resolveKey({ id: 'oa', apiKeyEnv: 'NOPE' }, env, secrets), 'from-file-123456');
  assert.equal(resolveKey({ id: 'zz' }, env, secrets), undefined);
  setSecret('oa', '', env); assert.equal(readSecrets(env)['oa'], undefined);
});

test('loadConfig: немає файлу → default; є файл → читається; битий JSON → зрозуміла помилка', () => {
  const home = mkdtempSync(join(tmpdir(), 'mentor-'));
  const env = { MENTOR_HOME: home } as NodeJS.ProcessEnv;
  assert.equal(loadConfig(env).fromFile, false);
  
  writeFileSync(join(home, 'config.json'), JSON.stringify({ connectors: [{ id: 'x', type: 'ollama' }] }));
  const l = loadConfig(env); assert.equal(l.fromFile, true); assert.equal(l.config.connectors[0]!.id, 'x');
  writeFileSync(join(home, 'config.json'), '{ битий');
  assert.throws(() => loadConfig(env), /Не вдалося прочитати/);
});

test('Фабрика: типи й kind; ключ береться з env/секретів, hasKey правдивий', () => {
  const env = { OAI: 'abcdef123' } as NodeJS.ProcessEnv;
  const a = createConnector({ id: 'a', type: 'anthropic', apiKeyEnv: 'OAI' }, env, {});
  const o = createConnector({ id: 'o', type: 'ollama' }, env, {});
  const l = createConnector({ id: 'l', type: 'openai', baseUrl: 'http://localhost:1234/v1' }, env, {});
  const forced = createConnector({ id: 'f', type: 'openai', baseUrl: 'http://localhost:1234/v1', kind: 'cloud' }, env, {});
  assert.deepEqual([a.kind, o.kind, l.kind, forced.kind], ['cloud', 'local', 'local', 'cloud']);
  assert.deepEqual([a.hasKey, o.hasKey, l.hasKey], [true, false, false]);
  assert.equal(a.supportsEmbeddings, false);
});

test('Пресети: усі проходять валідацію і створюються; є і хмарні, і локальні', () => {
  const cfg = validateConfig({ connectors: PRESETS.map((p) => p.config) });
  const map = buildConnectors(cfg, {}, {});
  assert.equal(map.size, PRESETS.length);
  const kinds = new Set([...map.values()].map((c) => c.kind));
  assert.deepEqual([...kinds].sort(), ['cloud', 'local']);
  assert.equal(map.get('ollama')!.kind, 'local'); assert.equal(map.get('openrouter')!.kind, 'cloud');
});
