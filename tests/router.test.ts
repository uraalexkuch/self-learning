import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Router } from '../src/connectors/router.js';
import { MentorError } from '../src/util/errors.js';
import { FakeConnector } from './helpers/fake-connector.js';
import type { Connector } from '../src/connectors/types.js';

const mk = (cs: FakeConnector[]) => new Map<string, Connector>(cs.map((c) => [c.id, c]));
const routing = (o: Partial<{ strong: string[]; cheap: string[]; embed: string[]; allowCloud: boolean }> = {}) => ({ strong: ['loc', 'cld'], cheap: [], embed: [], allowCloud: true, ...o });
const req = { messages: [{ role: 'user' as const, content: 'x' }] };

test('Router: основний конектор відповідає — запасний не чіпаємо', async () => {
  const loc = new FakeConnector('loc', 'local', () => 'локально');
  const cld = new FakeConnector('cld', 'cloud', () => 'хмара');
  const r = new Router(mk([loc, cld]), routing());
  const out = await r.complete('strong', req);
  assert.equal(out.text, 'локально'); assert.equal(out.connector, 'loc'); assert.equal(cld.calls.length, 0);
});

test('Router: основний впав до першого токена → fallback на хмару, у «охолодження»', async () => {
  let t = 1000;
  const loc = new FakeConnector('loc', 'local', () => new MentorError('network', 'refused'));
  const cld = new FakeConnector('cld', 'cloud', () => 'хмара');
  const r = new Router(mk([loc, cld]), routing(), { now: () => t, cooldownMs: 30_000 });
  assert.equal((await r.complete('strong', req)).connector, 'cld');
  assert.equal(r.lastAttempts.length, 2); assert.equal(r.lastAttempts[0]!.ok, false);
  // у наступному запиті несправний вже не пробуємо першим
  assert.deepEqual(r.chain('strong').map((c) => c.id), ['cld', 'loc']);
  loc.setScript(() => 'знову локально');
  t += 31_000; // охолодження минуло
  assert.deepEqual(r.chain('strong').map((c) => c.id), ['loc', 'cld']);
  assert.equal((await r.complete('strong', req)).connector, 'loc');
  assert.equal(r.statsFor('loc').failures, 1);
});

test('Router: після частково отриманої відповіді НЕ перемикаємось, помилка піднімається', async () => {
  const loc = new FakeConnector('loc', 'local', () => ({ chunks: ['част', 'ина'], failAfter: new MentorError('timeout', 'зависло') }));
  const cld = new FakeConnector('cld', 'cloud', () => 'хмара');
  const r = new Router(mk([loc, cld]), routing());
  const seen: string[] = [];
  await assert.rejects((async () => { for await (const ev of r.stream('strong', req)) if (ev.type === 'text') seen.push(ev.text); })(), (e: MentorError) => e.code === 'timeout');
  assert.deepEqual(seen, ['част', 'ина']); assert.equal(cld.calls.length, 0);
});

test('Router: allowCloud=false прибирає хмарні конектори; якщо лишилась лише хмара — зрозуміла помилка', async () => {
  const loc = new FakeConnector('loc', 'local', () => new MentorError('network', 'refused'));
  const cld = new FakeConnector('cld', 'cloud', () => 'хмара');
  const r = new Router(mk([loc, cld]), routing({ allowCloud: false }));
  await assert.rejects(r.complete('strong', req), /Усі конектори недоступні/);
  assert.equal(cld.calls.length, 0);
  const onlyCloud = new Router(mk([cld]), routing({ strong: ['cld'], allowCloud: false }));
  assert.equal(onlyCloud.available('strong'), false);
  await assert.rejects(onlyCloud.complete('strong', req), /allowCloud=false/);
  onlyCloud.setAllowCloud(true);
  assert.equal(onlyCloud.available('strong'), true);
});

test('Router: cheap без власного списку використовує strong; свій список має пріоритет', async () => {
  const a = new FakeConnector('loc', 'local', () => 'A');
  const b = new FakeConnector('cld', 'cloud', () => 'B');
  const r = new Router(mk([a, b]), routing());
  assert.equal((await r.complete('cheap', req)).connector, 'loc');
  r.setRouting(routing({ cheap: ['cld'] }));
  assert.equal((await r.complete('cheap', req)).connector, 'cld');
});

test('Router: abort не вважається збоєм конектора', async () => {
  const loc = new FakeConnector('loc', 'local', () => new MentorError('aborted', 'скасовано'));
  const r = new Router(mk([loc]), routing({ strong: ['loc'] }));
  await assert.rejects(r.complete('strong', req), (e: MentorError) => e.code === 'aborted');
  assert.equal(r.statsFor('loc').failures, 0);
  assert.deepEqual(r.chain('strong').map((c) => c.id), ['loc']);
});

test('Router: ембедінги — лише конектори з підтримкою, з fallback', async () => {
  const a = new FakeConnector('loc', 'local', () => 'x', false);
  const b = new FakeConnector('cld', 'cloud', () => 'x', true);
  const r = new Router(mk([a, b]), routing({ embed: ['loc', 'cld'] }));
  const e = await r.embed(['привіт']);
  assert.equal(e.connector, 'cld'); assert.equal(e.vectors.length, 1);
  assert.equal(a.embedCalls, 0);
  r.setAllowCloud(false);
  await assert.rejects(r.embed(['x']), /Немає конектора для ембедінгів/);
});

test('Router: usage накопичується по конекторах', async () => {
  const loc = new FakeConnector('loc', 'local', () => 'abcde');
  const r = new Router(mk([loc]), routing({ strong: ['loc'] }));
  await r.complete('strong', req); await r.complete('strong', req);
  const s = r.statsFor('loc');
  assert.equal(s.requests, 2); assert.equal(s.inputTokens, 20); assert.equal(s.outputTokens, 10);
});
