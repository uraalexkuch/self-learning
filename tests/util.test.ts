import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSse, parseNdjson } from '../src/util/sse.js';
import { ThinkFilter, stripThink } from '../src/util/think.js';
import { extractJson } from '../src/util/json.js';
import { classifyBaseUrl } from '../src/connectors/base.js';
import { redact, codeForStatus } from '../src/util/errors.js';

async function collect<T>(g: AsyncGenerator<T>): Promise<T[]> { const out: T[] = []; for await (const x of g) out.push(x); return out; }

test('SSE: події, розрізані на довільні шматки, збираються однаково', async () => {
  const raw = 'event: a\ndata: {"x":1}\n\n: коментар\ndata: line1\ndata: line2\n\nevent: done\r\ndata: [DONE]\r\n\r\n';
  const whole = await collect(parseSse([raw]));
  for (const size of [1, 2, 3, 5, 7, 13]) {
    const parts: string[] = [];
    for (let i = 0; i < raw.length; i += size) parts.push(raw.slice(i, i + size));
    assert.deepEqual(await collect(parseSse(parts)), whole, `size=${size}`);
  }
  assert.equal(whole.length, 3);
  assert.deepEqual(whole[0], { event: 'a', data: '{"x":1}' });
  assert.equal(whole[1]?.data, 'line1\nline2');
  assert.equal(whole[2]?.event, 'done');
});

test('SSE: остання подія без порожнього рядка не губиться', async () => {
  const r = await collect(parseSse(['data: hello']));
  assert.deepEqual(r, [{ event: 'message', data: 'hello' }]);
});

test('NDJSON: рядки, розрізані посередині, і хвіст без \\n', async () => {
  const r = await collect(parseNdjson(['{"a":', '1}\n{"b":2}\n{"c"', ':3}']));
  assert.deepEqual(r, [{ a: 1 }, { b: 2 }, { c: 3 }]);
});

test('ThinkFilter: прибирає <think> навіть коли тег розрізано між шматками', () => {
  const f = new ThinkFilter();
  const chunks = ['Привіт <th', 'ink>міркую', ' довго</thi', 'nk>\n\nВідповідь', ' готова'];
  const out = chunks.map((c) => f.push(c)).join('') + f.flush();
  assert.equal(out, 'Привіт Відповідь готова');
});

test('ThinkFilter: звичайний «<» не втрачається, незакритий think відкидається', () => {
  assert.equal(stripThink('a < b і c <d>'), 'a < b і c <d>');
  assert.equal(stripThink('ok<think>обірвалось'), 'ok');
});

test('extractJson: код-блоки, проза навколо, коми в кінці, дужки в рядках', () => {
  assert.deepEqual(extractJson('Ось:\n```json\n{"a":1,"b":[1,2,],}\n```\nготово'), { a: 1, b: [1, 2] });
  assert.deepEqual(extractJson('текст {"s":"}{ усередині"} кінець'), { s: '}{ усередині' });
  assert.deepEqual(extractJson('[1,2,3]'), [1, 2, 3]);
  assert.equal(extractJson('нічого схожого'), undefined);
  assert.deepEqual(extractJson('{ невалідне } потім {"ok":true}'), { ok: true });
});

test('classifyBaseUrl: локальні й хмарні адреси', () => {
  for (const u of ['http://localhost:11434', 'http://127.0.0.1:8080/v1', 'http://192.168.1.5:1234/v1', 'http://10.0.0.7', 'http://172.20.1.1', 'http://[::1]:8000', 'http://gpu-box.local:8000/v1']) assert.equal(classifyBaseUrl(u), 'local', u);
  for (const u of ['https://api.openai.com/v1', 'https://openrouter.ai/api/v1', 'http://172.32.0.1', 'https://api.anthropic.com', 'not a url']) assert.equal(classifyBaseUrl(u), 'cloud', u);
});

test('redact і codeForStatus', () => {
  assert.equal(redact('ключ sk-secret-123456 у тексті', ['sk-secret-123456']), 'ключ *** у тексті');
  assert.equal(redact('abc', ['abc']), 'abc'); // надто короткі секрети не чіпаємо
  assert.equal(codeForStatus(401), 'auth'); assert.equal(codeForStatus(429), 'rate_limit');
  assert.equal(codeForStatus(503), 'server'); assert.equal(codeForStatus(422), 'bad_request');
});
