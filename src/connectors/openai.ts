import { MentorError } from '../util/errors.js';
import { request, requestJson, joinUrl } from '../util/http.js';
import { parseSse, readText } from '../util/sse.js';
import { isRecord, num, str } from '../util/json.js';
import { BaseConnector } from './base.js';
import type { ChatEvent, ChatRequest, ConnectorConfig, ModelInfo } from './types.js';

/**
 * Універсальний клієнт OpenAI-сумісного API: OpenAI, OpenRouter, Gemini (OpenAI-режим),
 * а також локальні сервери — LM Studio, llama.cpp, vLLM, Ollama (/v1).
 * baseUrl задається повністю (з /v1), суфікс не дописується.
 */
export class OpenAiCompatibleConnector extends BaseConnector {
  constructor(cfg: ConnectorConfig, key: string | undefined) {
    if (!cfg.baseUrl) throw new MentorError('config', `Конектор «${cfg.id}»: потрібен baseUrl (наприклад, https://api.openai.com/v1)`);
    super(cfg, cfg.baseUrl, key);
  }

  get supportsEmbeddings(): boolean { return true; }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json', ...(this.cfg.headers ?? {}) };
    if (this.key) h['authorization'] = `Bearer ${this.key}`;
    return h;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const j = await requestJson<unknown>(joinUrl(this.baseUrl, 'models'), {
      headers: this.headers(), signal, timeoutMs: Math.min(this.cfg.timeoutMs ?? 20_000, 20_000), connector: this.id, secrets: this.secrets,
    });
    const data = isRecord(j) && Array.isArray(j['data']) ? j['data'] : Array.isArray(j) ? j : [];
    const out: ModelInfo[] = [];
    for (const m of data) {
      if (isRecord(m) && typeof m['id'] === 'string') out.push({ id: m['id'] });
    }
    return out;
  }

  protected async *rawStream(req: ChatRequest, model: string): AsyncGenerator<ChatEvent> {
    const sendUsage = this.cfg.sendStreamOptions !== false;
    let res: Response;
    try {
      res = await this.post(req, model, sendUsage);
    } catch (e) {
      // деякі сервери не знають stream_options — повторюємо без нього
      if (sendUsage && e instanceof MentorError && e.code === 'bad_request' && /stream_options|include_usage/i.test(e.message)) {
        res = await this.post(req, model, false);
      } else throw e;
    }
    if (!res.body) throw new MentorError('protocol', 'Порожнє тіло відповіді', { connector: this.id });
    const idleMs = this.cfg.idleMs ?? 90_000;
    let stop: string | undefined;
    for await (const msg of parseSse(readText(res.body, { idleMs, signal: req.signal, connector: this.id }))) {
      const data = msg.data.trim();
      if (!data) continue;
      if (data === '[DONE]') break;
      let j: unknown;
      try { j = JSON.parse(data); } catch { throw new MentorError('protocol', `Некоректний фрагмент потоку: ${data.slice(0, 80)}`, { connector: this.id }); }
      if (!isRecord(j)) continue;
      if (isRecord(j['error'])) throw new MentorError('server', str(j['error']['message'], 'помилка в потоці'), { connector: this.id });
      const usage = j['usage'];
      if (isRecord(usage)) {
        yield { type: 'usage', usage: { inputTokens: num(usage['prompt_tokens']), outputTokens: num(usage['completion_tokens']) } };
      }
      const choices = j['choices'];
      if (!Array.isArray(choices)) continue;
      for (const ch of choices) {
        if (!isRecord(ch)) continue;
        const delta = ch['delta'];
        if (isRecord(delta)) {
          // reasoning_content / reasoning — міркування, їх не показуємо
          const t = delta['content'];
          if (typeof t === 'string' && t) yield { type: 'text', text: t };
        }
        if (typeof ch['finish_reason'] === 'string') stop = ch['finish_reason'];
      }
    }
    yield stop !== undefined ? { type: 'done', stopReason: stop } : { type: 'done' };
  }

  private post(req: ChatRequest, model: string, sendUsage: boolean): Promise<Response> {
    const body: Record<string, unknown> = {
      model,
      messages: req.messages,
      stream: true,
    };
    if (sendUsage) body['stream_options'] = { include_usage: true };
    if (req.temperature !== undefined) body['temperature'] = req.temperature;
    const max = req.maxTokens ?? this.cfg.maxTokens;
    if (max !== undefined) body['max_tokens'] = max;
    if (req.json && this.cfg.jsonMode) body['response_format'] = { type: 'json_object' };
    return request(joinUrl(this.baseUrl, 'chat/completions'), {
      method: 'POST', headers: { ...this.headers(), accept: 'text/event-stream' }, body: JSON.stringify(body),
      signal: req.signal, timeoutMs: this.cfg.timeoutMs ?? 120_000, connector: this.id, secrets: this.secrets,
    });
  }

  async embed(texts: string[], opts: { model?: string; signal?: AbortSignal | undefined } = {}): Promise<number[][]> {
    const model = opts.model ?? this.cfg.embedModel;
    if (!model) throw new MentorError('config', `Конектор «${this.id}»: не задано embedModel`, { connector: this.id });
    const j = await requestJson<unknown>(joinUrl(this.baseUrl, 'embeddings'), {
      method: 'POST', headers: this.headers(), body: JSON.stringify({ model, input: texts }),
      signal: opts.signal, timeoutMs: this.cfg.timeoutMs ?? 120_000, connector: this.id, secrets: this.secrets,
    });
    const data = isRecord(j) && Array.isArray(j['data']) ? j['data'] : [];
    const rows = data.filter(isRecord).slice().sort((a, b) => num(a['index']) - num(b['index']));
    const out = rows.map((r) => (Array.isArray(r['embedding']) ? (r['embedding'] as unknown[]).map((x) => num(x)) : []));
    if (out.length !== texts.length || out.some((v) => v.length === 0)) {
      throw new MentorError('protocol', 'Сервер повернув неповні вектори', { connector: this.id });
    }
    return out;
  }
}
