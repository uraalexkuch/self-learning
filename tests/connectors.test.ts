import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startMock, json, sse, ndjson } from './helpers/mock-server.js';
import { OpenAiCompatibleConnector } from '../src/connectors/openai.js';
import { AnthropicConnector } from '../src/connectors/anthropic.js';
import { OllamaConnector } from '../src/connectors/ollama.js';
import { complete } from '../src/connectors/base.js';
import { MentorError } from '../src/util/errors.js';

const SECRET = 'sk-test-SECRET-123456';

test('OpenAI-сумісний: стрімінг, usage, [DONE], авторизація, think-фільтр', async () => {
  const m = await startMock(async (req, res) => {
    if (req.url === '/v1/chat/completions') {
      await sse(res, [
        { data: { choices: [{ delta: { role: 'assistant', content: '' } }] } },
        { data: { choices: [{ delta: { reasoning_content: 'приховане' } }] } },
        { data: { choices: [{ delta: { content: '<think>внутр' } }] } },
        { data: { choices: [{ delta: { content: 'рішнє</think>Привіт' } }] } },
        { data: { choices: [{ delta: { content: ', світ' }, finish_reason: 'stop' }] } },
        { data: { choices: [], usage: { prompt_tokens: 12, completion_tokens: 5 } } },
        { data: '[DONE]' },
      ], 7);
    } else json(res, { error: 'нема' }, 404);
  });
  try {
    const c = new OpenAiCompatibleConnector({ id: 'oa', type: 'openai', baseUrl: m.url + '/v1', model: 'gpt-x' }, SECRET);
    const r = await complete(c, { messages: [{ role: 'user', content: 'hi' }], temperature: 0.2, maxTokens: 50 });
    assert.equal(r.text, 'Привіт, світ');
    assert.deepEqual(r.usage, { inputTokens: 12, outputTokens: 5 });
    assert.equal(r.stopReason, 'stop');
    const req = m.requests[0]!;
    assert.equal(req.headers['authorization'], `Bearer ${SECRET}`);
    const body = JSON.parse(req.body);
    assert.equal(body.model, 'gpt-x'); assert.equal(body.stream, true);
    assert.deepEqual(body.stream_options, { include_usage: true });
    assert.equal(body.temperature, 0.2); assert.equal(body.max_tokens, 50);
    assert.equal(c.kind, 'local'); // 127.0.0.1
  } finally { await m.close(); }
});

test('OpenAI-сумісний: сервер без stream_options — автовідкат і повтор', async () => {
  let calls = 0;
  const m = await startMock(async (req, res) => {
    calls++;
    if (JSON.parse(req.body).stream_options) { json(res, { error: { message: 'Unknown field: stream_options' } }, 400); return; }
    await sse(res, [{ data: { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] } }, { data: '[DONE]' }]);
  });
  try {
    const c = new OpenAiCompatibleConnector({ id: 'oa', type: 'openai', baseUrl: m.url + '/v1', model: 'm' }, undefined);
    assert.equal((await complete(c, { messages: [{ role: 'user', content: 'x' }] })).text, 'ok');
    assert.equal(calls, 2);
    assert.equal(m.requests[0]!.headers['authorization'], undefined);
  } finally { await m.close(); }
});

test('OpenAI-сумісний: коди помилок, секрет не потрапляє в повідомлення', async () => {
  const m = await startMock((req, res) => {
    if (req.url.includes('401')) json(res, { error: { message: `Bad key ${SECRET}` } }, 401);
    else if (req.url.includes('429')) json(res, { error: { message: 'slow down' } }, 429);
    else json(res, { error: 'boom' }, 503);
  });
  try {
    const mk = (p: string) => new OpenAiCompatibleConnector({ id: 'oa', type: 'openai', baseUrl: m.url + '/' + p, model: 'm' }, SECRET);
    await assert.rejects(complete(mk('401'), { messages: [] }), (e: MentorError) => e.code === 'auth' && !e.message.includes(SECRET) && e.message.includes('***'));
    await assert.rejects(complete(mk('429'), { messages: [] }), (e: MentorError) => e.code === 'rate_limit' && e.transient);
    await assert.rejects(complete(mk('x'), { messages: [] }), (e: MentorError) => e.code === 'server' && e.transient);
  } finally { await m.close(); }
});

test('OpenAI-сумісний: виявлення моделей, вибір першої, ембедінги з порядком за index', async () => {
  const m = await startMock(async (req, res) => {
    if (req.url === '/v1/models') json(res, { data: [{ id: 'm-a' }, { id: 'm-b' }] });
    else if (req.url === '/v1/embeddings') json(res, { data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] });
    else await sse(res, [{ data: { choices: [{ delta: { content: 'x' } }] } }, { data: '[DONE]' }]);
  });
  try {
    const c = new OpenAiCompatibleConnector({ id: 'oa', type: 'openai', baseUrl: m.url + '/v1', embedModel: 'e1' }, undefined);
    assert.deepEqual((await c.listModels()).map((x) => x.id), ['m-a', 'm-b']);
    const h = await c.health(); assert.equal(h.ok, true); assert.equal(h.models, 2);
    await complete(c, { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(JSON.parse(m.requests.find((r) => r.url.endsWith('chat/completions'))!.body).model, 'm-a');
    assert.deepEqual(await c.embed(['a', 'b']), [[1, 0], [0, 1]]);
    assert.equal(JSON.parse(m.requests.find((r) => r.url.endsWith('embeddings'))!.body).model, 'e1');
  } finally { await m.close(); }
});

test('OpenAI-сумісний: недоступний сервер → network, health не кидає', async () => {
  const c = new OpenAiCompatibleConnector({ id: 'oa', type: 'openai', baseUrl: 'http://127.0.0.1:1/v1', model: 'm', timeoutMs: 2000 }, undefined);
  await assert.rejects(complete(c, { messages: [] }), (e: MentorError) => e.code === 'network');
  const h = await c.health(); assert.equal(h.ok, false);
});

test('Anthropic: заголовки, system окремо, злиття ролей, SSE-події, usage', async () => {
  const m = await startMock(async (req, res) => {
    if (req.url === '/v1/messages') {
      await sse(res, [
        { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 25, output_tokens: 1 } } } },
        { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
        { event: 'ping', data: { type: 'ping' } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Доб' } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'рий день' } } },
        { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
        { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 15 } } },
        { event: 'message_stop', data: { type: 'message_stop' } },
      ], 9);
    } else if (req.url.startsWith('/v1/models')) json(res, { data: [{ id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' }] });
  });
  try {
    const c = new AnthropicConnector({ id: 'an', type: 'anthropic', baseUrl: m.url, model: 'claude-sonnet-5-5' }, SECRET);
    const r = await complete(c, { messages: [
      { role: 'system', content: 'Ти наставник.' }, { role: 'system', content: 'Відповідай українською.' },
      { role: 'assistant', content: 'Привіт' }, { role: 'user', content: 'a' }, { role: 'user', content: 'b' },
    ] });
    assert.equal(r.text, 'Добрий день');
    assert.deepEqual(r.usage, { inputTokens: 25, outputTokens: 15 });
    assert.equal(r.stopReason, 'end_turn');
    const req = m.requests.find((x) => x.url === '/v1/messages')!;
    assert.equal(req.headers['x-api-key'], SECRET);
    assert.equal(req.headers['anthropic-version'], '2023-06-01');
    const body = JSON.parse(req.body);
    assert.equal(body.system, 'Ти наставник.\n\nВідповідай українською.');
    assert.equal(body.max_tokens, 2048);
    assert.equal(body.temperature, undefined);
    assert.deepEqual(body.messages.map((x: { role: string }) => x.role), ['user', 'assistant', 'user']);
    assert.equal(body.messages[2].content, 'a\n\nb');
    assert.deepEqual(await c.listModels(), [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }]);
  } finally { await m.close(); }
});

test('Anthropic: error-подія в потоці, відсутній ключ, обрив без message_stop, ембедінги недоступні', async () => {
  const m = await startMock(async (req, res) => {
    if (req.headers['x-test'] === 'trunc') await sse(res, [{ event: 'content_block_delta', data: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } } }]);
    else await sse(res, [{ event: 'error', data: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }]);
  });
  try {
    const c = new AnthropicConnector({ id: 'an', type: 'anthropic', baseUrl: m.url, model: 'm' }, SECRET);
    await assert.rejects(complete(c, { messages: [{ role: 'user', content: 'x' }] }), (e: MentorError) => e.code === 'server' && /Overloaded/.test(e.message));
    const t = new AnthropicConnector({ id: 'an', type: 'anthropic', baseUrl: m.url, model: 'm', headers: { 'x-test': 'trunc' } }, SECRET);
    await assert.rejects(complete(t, { messages: [{ role: 'user', content: 'x' }] }), (e: MentorError) => e.code === 'protocol');
    const nokey = new AnthropicConnector({ id: 'an', type: 'anthropic', baseUrl: m.url, model: 'm', apiKeyEnv: 'X' }, undefined);
    await assert.rejects(complete(nokey, { messages: [] }), (e: MentorError) => e.code === 'auth');
    await assert.rejects(c.embed(), (e: MentorError) => e.code === 'unavailable');
    assert.equal(c.kind, 'local'); // тестовий сервер на 127.0.0.1; реальна адреса api.anthropic.com → cloud
    assert.equal(new AnthropicConnector({ id: 'a', type: 'anthropic', model: 'm' }, 'k').kind, 'cloud');
  } finally { await m.close(); }
});

test('Ollama: NDJSON-потік, num_ctx, format=json, usage, tags, embed', async () => {
  const m = await startMock(async (req, res) => {
    if (req.url === '/api/chat') {
      await ndjson(res, [
        { message: { role: 'assistant', content: '<think>тсс</think>' }, done: false },
        { message: { role: 'assistant', content: 'Так' }, done: false },
        { message: { role: 'assistant', content: ', так' }, done: false },
        { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 30, eval_count: 7 },
      ], 11);
    } else if (req.url === '/api/tags') json(res, { models: [{ name: 'qwen3:8b' }, { name: 'llama3.2:3b' }] });
    else if (req.url === '/api/embed') json(res, { embeddings: [[0.1, 0.2], [0.3, 0.4]] });
    else if (req.url === '/api/chat-err') json(res, {}, 500);
  });
  try {
    const c = new OllamaConnector({ id: 'ol', type: 'ollama', baseUrl: m.url, embedModel: 'nomic-embed-text', numCtx: 4096 }, undefined);
    const r = await complete(c, { messages: [{ role: 'user', content: 'x' }], json: true, maxTokens: 64, temperature: 0 });
    assert.equal(r.text, 'Так, так'); assert.deepEqual(r.usage, { inputTokens: 30, outputTokens: 7 }); assert.equal(r.stopReason, 'stop');
    const body = JSON.parse(m.requests.find((x) => x.url === '/api/chat')!.body);
    assert.equal(body.model, 'qwen3:8b'); // перша з виявлених
    assert.equal(body.format, 'json'); assert.equal(body.options.num_ctx, 4096);
    assert.equal(body.options.num_predict, 64); assert.equal(body.options.temperature, 0);
    assert.deepEqual(await c.embed(['a', 'b']), [[0.1, 0.2], [0.3, 0.4]]);
    assert.equal(c.kind, 'local');
  } finally { await m.close(); }
});

test('Ollama: потік без done → protocol; рядок «error» → server', async () => {
  const m = await startMock(async (req, res) => {
    if (req.headers['x-mode'] === 'err') await ndjson(res, [{ error: 'model "x" not found' }]);
    else await ndjson(res, [{ message: { content: 'ab' }, done: false }]);
  });
  try {
    const trunc = new OllamaConnector({ id: 'o', type: 'ollama', baseUrl: m.url, model: 'x' }, undefined);
    await assert.rejects(complete(trunc, { messages: [] }), (e: MentorError) => e.code === 'protocol');
    const err = new OllamaConnector({ id: 'o', type: 'ollama', baseUrl: m.url, model: 'x', headers: { 'x-mode': 'err' } }, undefined);
    await assert.rejects(complete(err, { messages: [] }), (e: MentorError) => e.code === 'server' && /not found/.test(e.message));
  } finally { await m.close(); }
});

test('Скасування: signal.abort перериває потік із кодом aborted', async () => {
  const m = await startMock(async (_req, res) => {
    res.statusCode = 200; res.setHeader('content-type', 'text/event-stream');
    res.write('data: {"choices":[{"delta":{"content":"a"}}]}\n\n');
    // далі мовчимо
  });
  try {
    const ctl = new AbortController();
    const c = new OpenAiCompatibleConnector({ id: 'oa', type: 'openai', baseUrl: m.url + '/v1', model: 'm' }, undefined);
    const it = c.stream({ messages: [], signal: ctl.signal });
    const first = await it.next();
    assert.equal(first.value?.type, 'text');
    setTimeout(() => ctl.abort(), 20);
    await assert.rejects(it.next(), (e: unknown) => e instanceof MentorError ? e.code === 'aborted' : true);
  } finally { await m.close(); }
});

test('Тайм-аут простою потоку', async () => {
  const m = await startMock(async (_req, res) => {
    res.statusCode = 200; res.setHeader('content-type', 'text/event-stream');
    res.write('data: {"choices":[{"delta":{"content":"a"}}]}\n\n');
  });
  try {
    const c = new OpenAiCompatibleConnector({ id: 'oa', type: 'openai', baseUrl: m.url + '/v1', model: 'm', idleMs: 80 }, undefined);
    await assert.rejects(complete(c, { messages: [] }), (e: MentorError) => e.code === 'timeout');
  } finally { await m.close(); }
});
