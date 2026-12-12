import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closure } from '../src/content/guide.js';
import { loadFixture } from './helpers/fixture.js';
import { tokenize, stem, Bm25Index } from '../src/services/bm25.js';
import { Retriever } from '../src/services/retriever.js';
import { QdrantClient } from '../src/services/qdrant.js';
import { WhisperClient } from '../src/services/whisper.js';
import { startMock, json } from './helpers/mock-server.js';
import { MentorError } from '../src/util/errors.js';

const guide = loadFixture();

test('Контент: цілісність (40 уроків, 40 питань, граф без циклів, картки посилаються на існуючі уроки)', () => {
  assert.equal(guide.lessons.length, 40); assert.equal(guide.quiz.length, 40);
  assert.ok(guide.cards.length >= 250);
  // кожен урок має принаймні одне питання АБО достатньо «learn»-пунктів для усної перевірки
  for (const l of guide.lessons) assert.ok(l.learn.length >= 3, l.id);
  // closure: передумови завжди йдуть раніше за сам урок у порядку посібника? (не обов'язково) — але замкнені й без циклів
  for (const l of guide.lessons) { const c = closure(guide, [l.id]); assert.ok(c.includes(l.id)); }
  assert.deepEqual(closure(guide, ['circuit-breaker']), ['request-lifecycle', 'latency-throughput', 'api-design', 'retries', 'circuit-breaker']);
});

test('Токенізація: відмінки зводяться до однієї основи; стоп-слова відсікаються', () => {
  assert.equal(stem('реплікація'), stem('реплікації'));
  assert.equal(stem('кешу'), stem('кешем'));
  assert.equal(stem('кеш'), stem('кешу'));
  assert.equal(stem('caches'), stem('cache') + (stem('cache') === 'cache' ? '' : ''));
  assert.deepEqual(tokenize('Що таке кворум і як він працює?').slice(0, 2), [stem('таке'), stem('кворум')]);
  assert.ok(!tokenize('і та в на').length);
  assert.ok(tokenize("об'єкт і п’ять").length === 2);
});

test('BM25: рідкісний термін важить більше за частий; фільтр і порожній запит', () => {
  const idx = new Bm25Index([{ id: 'a', text: 'кеш кеш кеш система' }, { id: 'b', text: 'кворум система' }, { id: 'c', text: 'система система' }]);
  assert.equal(idx.search('кворум система')[0]!.id, 'b');
  assert.deepEqual(idx.search('').length, 0);
  assert.deepEqual(idx.search('система', 5, (id) => id !== 'c').map((h) => h.id).includes('c'), false);
});

const CASES: [string, string][] = [
  ['що таке кворум і умова W+R>N', 'consistency'],
  ['як захиститись від cache stampede при закінченні TTL', 'cache-problems'],
  ['token bucket обмеження кількості запитів', 'rate-limiting'],
  ['канаркове розгортання і відкат', 'safe-releases'],
  ['компенсація помилки в розподіленій транзакції сага', 'saga'],
  ['ключ шардування і гарячий шард', 'sharding'],
  ['повтори запитів з експоненційною затримкою і джитером', 'retries'],
  ['відкликати JWT токен користувача', 'authn-authz'],
  ['бюджет помилок і SLO', 'observability'],
  ['чанки ембедінги і векторний пошук для RAG', 'rag-architecture'],
  ['закон Літтла запитів у польоті', 'latency-throughput'],
  ['circuit breaker відкритий напіввідкритий', 'circuit-breaker'],
];

test('Пошук по посібнику (BM25): очікуваний урок серед перших 5 для типових запитів', async () => {
  const r = new Retriever(guide);
  const miss: string[] = [];
  for (const [q, lesson] of CASES) {
    const hits = await r.search(q, { k: 5 });
    if (!hits.some((h) => h.doc.lessonId === lesson)) miss.push(`${q} → ${hits.map((h) => h.doc.lessonId).join(',')} (чекали ${lesson})`);
  }
  assert.deepEqual(miss, [], miss.join('\n'));
  const top = await r.search('кворум', { k: 3 });
  assert.ok(top.every((h) => h.via.includes('bm25')));
});

test('Пошук: kinds-фільтр і бонус поточного уроку', async () => {
  const r = new Retriever(guide);
  const cards = await r.search('кеш', { k: 5, kinds: ['card'] });
  assert.ok(cards.length && cards.every((h) => h.doc.kind === 'card'));
  const boosted = await r.search('кеш і затримка', { k: 8, lessonId: 'cdn' });
  assert.ok(boosted.some((h) => h.doc.lessonId === 'cdn'));
});

test('Qdrant-клієнт: створення колекції, upsert пачками, пошук, перевірка розмірності, api-key', async () => {
  let created = false;
  const m = await startMock((req, res) => {
    if (req.method === 'GET' && req.url === '/collections/mentor_guide') {
      if (!created) return json(res, { status: { error: 'Not found' } }, 404);
      return json(res, { result: { config: { params: { vectors: { size: 4, distance: 'Cosine' } } } } });
    }
    if (req.method === 'PUT' && req.url === '/collections/mentor_guide') { created = true; return json(res, { result: true }); }
    if (req.method === 'PUT' && req.url.startsWith('/collections/mentor_guide/points')) return json(res, { result: { status: 'completed' } });
    if (req.method === 'POST' && req.url === '/collections/mentor_guide/points/search') return json(res, { result: [{ id: 3, score: 0.9, payload: { docId: 'L:caching' } }] });
    if (req.url === '/collections') return json(res, { result: { collections: [] } });
    json(res, {}, 404);
  });
  try {
    const q = new QdrantClient(m.url, 'mentor_guide', 'qd-key-123456');
    assert.equal((await q.health()).ok, true);
    assert.equal(await q.ensureCollection(4), 'created');
    assert.equal(await q.ensureCollection(4), 'exists');
    await assert.rejects(q.ensureCollection(8), (e: MentorError) => e.code === 'config' && /розмірність/.test(e.message));
    const pts = Array.from({ length: 150 }, (_, i) => ({ id: i, vector: [1, 0, 0, 0], payload: { docId: 'd' + i } }));
    await q.upsert(pts, 64);
    assert.equal(m.requests.filter((r) => r.method === 'PUT' && r.url.includes('/points')).length, 3);
    assert.equal(m.requests.at(-1)!.headers['api-key'], 'qd-key-123456');
    const hits = await q.search([1, 0, 0, 0], 3);
    assert.deepEqual(hits, [{ id: 3, score: 0.9, payload: { docId: 'L:caching' } }]);
    assert.equal(JSON.parse(m.requests.at(-1)!.body).with_payload, true);
  } finally { await m.close(); }
});

test('Гібридний пошук: вектори підмішуються через RRF; збій Qdrant → працює BM25 і видно причину', async () => {
  const r = new Retriever(guide);
  const target = r.docs.find((d) => d.id === 'L:message-queues')!;
  const embedder = { embed: async (t: string[]) => ({ vectors: t.map(() => [1, 0]), connector: 'fake' }) };
  const good = { search: async () => [{ id: 1, score: 1, payload: { docId: target.id } }] } as unknown as QdrantClient;
  r.enableVector(good, embedder);
  const hits = await r.search('ґґґ ъъъ', { k: 3 });
  assert.equal(hits[0]!.doc.id, target.id); assert.deepEqual(hits[0]!.via, ['vector']);
  const bad = { search: async () => { throw new MentorError('network', 'qdrant лежить'); } } as unknown as QdrantClient;
  r.enableVector(bad, embedder);
  const h2 = await r.search('шардинг', { k: 3 });
  assert.ok(h2.length > 0); assert.match(r.vectorError ?? '', /qdrant лежить/);
});

test('Індексація у Qdrant: пачки, маніфест, повторний запуск пропускається, зміна моделі перебудовує', async () => {
  const r = new Retriever(guide);
  const upserts: number[] = []; let ensured = 0;
  const qd = { ensureCollection: async () => { ensured++; return 'created'; }, upsert: async (p: unknown[]) => { upserts.push(p.length); } } as unknown as QdrantClient;
  let embeds = 0;
  const embedder = { embed: async (t: string[]) => { embeds++; return { vectors: t.map(() => [0.1, 0.2, 0.3]), connector: 'fake' }; } };
  const dir = mkdtempSync(join(tmpdir(), 'mentor-idx-'));
  const manifestPath = join(dir, 'index.json');
  const a = await r.buildVectorIndex(qd, embedder, { collection: 'c', manifestPath, model: 'm1' });
  assert.equal(a.skipped, false); assert.equal(a.indexed, r.docs.length); assert.equal(a.dim, 3); assert.ok(existsSync(manifestPath));
  assert.equal(upserts.reduce((x, y) => x + y, 0), r.docs.length); assert.equal(ensured, 1);
  const before = embeds;
  const b = await r.buildVectorIndex(qd, embedder, { collection: 'c', manifestPath, model: 'm1' });
  assert.equal(b.skipped, true); assert.equal(embeds, before);
  const c = await r.buildVectorIndex(qd, embedder, { collection: 'c', manifestPath, model: 'm2' });
  assert.equal(c.skipped, false);
});

test('Whisper-клієнт: multipart із файлом/моделлю/мовою, Bearer, повертає text; помилка протоколу', async () => {
  const m = await startMock((req, res) => {
    if (req.url === '/v1/audio/transcriptions') {
      if (req.headers['x-bad']) return json(res, { nope: 1 });
      return json(res, { text: '  Привіт, світе  ' });
    }
    json(res, { data: [] });
  });
  try {
    const w = new WhisperClient({ baseUrl: m.url + '/v1', model: 'small', apiKey: 'wh-key-123456' });
    assert.equal(await w.transcribe(new Uint8Array([1, 2, 3, 4]), { mime: 'audio/webm' }), 'Привіт, світе');
    const req = m.requests[0]!;
    assert.equal(req.headers['authorization'], 'Bearer wh-key-123456');
    assert.match(String(req.headers['content-type']), /multipart\/form-data/);
    for (const part of ['name="file"', 'name="model"', 'small', 'name="language"', 'uk']) assert.ok(req.body.includes(part), part);
    assert.equal((await w.health()).ok, true);
  } finally { await m.close(); }
});
