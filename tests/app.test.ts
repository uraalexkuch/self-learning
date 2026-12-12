import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../src/app.js';
import { validateConfig } from '../src/config.js';
import { MemoryStore } from '../src/learn/store.js';
import { FakeConnector } from './helpers/fake-connector.js';
import { startMock, json } from './helpers/mock-server.js';
import type { Connector } from '../src/connectors/types.js';
import { FIXTURE_DIR, loadFixture } from './helpers/fixture.js';

function mk(o: { qdrantUrl: string; allowCloud: boolean; embedKind?: 'local' | 'cloud' }) {
  const dir = mkdtempSync(join(tmpdir(), 'mentor-app-'));
  const config = validateConfig({
    connectors: [{ id: 'emb', type: 'ollama', baseUrl: 'http://localhost:11434' }],
    routing: { strong: [], embed: ['emb'], allowCloud: o.allowCloud },
    services: { qdrant: { url: o.qdrantUrl, collection: 'c' } },
  });
  const emb = new FakeConnector('emb', o.embedKind ?? 'local', () => 'x', true);
  const app = new App({ config, configFile: join(dir, 'c.json'), home: dir, connectors: new Map<string, Connector>([['emb', emb]]), store: new MemoryStore(), env: {}, guide: loadFixture(), contentDir: FIXTURE_DIR });
  return { app, emb };
}

test('Векторний пошук: локальний Qdrant + локальні ембедінги → гібридний результат (via містить vector)', async () => {
  const q = await startMock((req, res) => {
    if (req.url.endsWith('/points/search')) return json(res, { result: [{ id: 1, score: 0.9, payload: { docId: 'lesson:caching', kind: 'lesson', lessonId: 'caching' } }] });
    json(res, {}, 404);
  });
  try {
    const { app, emb } = mk({ qdrantUrl: q.url, allowCloud: false });
    const doc = app.retriever.docs.find((d) => d.kind === 'lesson')!;
    q.setHandler((req, res) => json(res, { result: [{ id: 1, score: 0.9, payload: { docId: doc.id, kind: doc.kind, lessonId: doc.lessonId } }] }));
    const hits = await app.retriever.search('кеш', { k: 5 });
    assert.ok(emb.embedCalls >= 1);
    assert.ok(hits.some((h) => h.doc.id === doc.id && h.via.includes('vector')));
    assert.equal(app.retriever.vectorError, undefined);
    assert.equal(app.status().services.qdrant.enabled, true);
  } finally { await q.close(); }
});

test('Приватність векторного пошуку: Qdrant у хмарі при allowCloud=false → запит не виходить, працює BM25', async () => {
  const { app, emb } = mk({ qdrantUrl: 'https://xyz.cloud.qdrant.io:6333', allowCloud: false });
  const hits = await app.retriever.search('кеш і TTL', { k: 5 });
  assert.ok(hits.length > 0);
  assert.ok(hits.every((h) => !h.via.includes('vector')));
  assert.equal(emb.embedCalls, 0, 'навіть ембедінг запиту не виконується');
  assert.match(app.retriever.vectorError ?? '', /allowCloud/);
  const st = app.status().services.qdrant;
  assert.equal(st.enabled && st.blocked, true);
});

test('Збій Qdrant не ламає пошук: помилка запам’ятовується, результат лексичний', async () => {
  const q = await startMock((_req, res) => json(res, { status: { error: 'boom' } }, 500));
  try {
    const { app } = mk({ qdrantUrl: q.url, allowCloud: false });
    const hits = await app.retriever.search('шардування', { k: 3 });
    assert.ok(hits.length > 0); assert.ok(app.retriever.vectorError);
  } finally { await q.close(); }
});

test('setRouting: порожній strong означає «без моделі» і переживає перезавантаження конфігурації', async () => {
  const { app } = mk({ qdrantUrl: 'http://localhost:6333', allowCloud: false });
  app.setRouting({ strong: [], embed: [] });
  assert.equal(app.status().mode, 'offline');
  const { loadConfig } = await import('../src/config.js');
  const again = loadConfig({ MENTOR_CONFIG: app.configFile } as NodeJS.ProcessEnv).config;
  assert.deepEqual(again.routing.strong, []);
});
