import { MentorError } from '../util/errors.js';
import { request, requestJson, joinUrl } from '../util/http.js';
import { parseNdjson, readText } from '../util/sse.js';
import { isRecord, num, str } from '../util/json.js';
import { BaseConnector } from './base.js';
import type { ChatEvent, ChatRequest, ConnectorConfig, ModelInfo } from './types.js';

/** Нативний клієнт Ollama (/api/chat, NDJSON). Дає виявлення моделей, num_ctx та ембедінги. */
export class OllamaConnector extends BaseConnector {
  constructor(cfg: ConnectorConfig, key: string | undefined) {
    super(cfg, cfg.baseUrl ?? 'http://localhost:11434', key);
  }

  get supportsEmbeddings(): boolean { return true; }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json', ...(this.cfg.headers ?? {}) };
    if (this.key) h['authorization'] = `Bearer ${this.key}`;
    return h;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const j = await requestJson<unknown>(joinUrl(this.baseUrl, 'api/tags'), {
      headers: this.headers(), signal, timeoutMs: 10_000, connector: this.id, secrets: this.secrets,
    });
    const models = isRecord(j) && Array.isArray(j['models']) ? j['models'] : [];
    const out: ModelInfo[] = [];
    for (const m of models) {
      if (isRecord(m)) {
        const id = typeof m['name'] === 'string' ? m['name'] : typeof m['model'] === 'string' ? m['model'] : '';
        if (id) out.push({ id });
      }
    }
    return out;
  }

  protected async *rawStream(req: ChatRequest, model: string): AsyncGenerator<ChatEvent> {
    const options: Record<string, unknown> = { num_ctx: this.cfg.numCtx ?? 8192 };
    if (req.temperature !== undefined) options['temperature'] = req.temperature;
    const max = req.maxTokens ?? this.cfg.maxTokens;
    if (max !== undefined) options['num_predict'] = max;
    const body: Record<string, unknown> = { model, messages: req.messages, stream: true, options };
    if (req.json) body['format'] = 'json';
    const res = await request(joinUrl(this.baseUrl, 'api/chat'), {
      method: 'POST', headers: this.headers(), body: JSON.stringify(body),
      signal: req.signal, timeoutMs: this.cfg.timeoutMs ?? 300_000, connector: this.id, secrets: this.secrets,
    });
    if (!res.body) throw new MentorError('protocol', 'Порожнє тіло відповіді', { connector: this.id });
    let finished = false;
    for await (const j of parseNdjson(readText(res.body, { idleMs: this.cfg.idleMs ?? 180_000, signal: req.signal, connector: this.id }))) {
      if (!isRecord(j)) continue;
      if (typeof j['error'] === 'string') throw new MentorError('server', j['error'], { connector: this.id });
      const msg = j['message'];
      if (isRecord(msg) && typeof msg['content'] === 'string' && msg['content']) yield { type: 'text', text: msg['content'] };
      if (j['done'] === true) {
        finished = true;
        yield { type: 'usage', usage: { inputTokens: num(j['prompt_eval_count']), outputTokens: num(j['eval_count']) } };
        const reason = str(j['done_reason']);
        yield reason ? { type: 'done', stopReason: reason } : { type: 'done' };
        break;
      }
    }
    if (!finished) throw new MentorError('protocol', 'Потік Ollama обірвався до завершення', { connector: this.id });
  }

  async embed(texts: string[], opts: { model?: string; signal?: AbortSignal | undefined } = {}): Promise<number[][]> {
    const model = opts.model ?? this.cfg.embedModel;
    if (!model) throw new MentorError('config', `Конектор «${this.id}»: не задано embedModel`, { connector: this.id });
    const j = await requestJson<unknown>(joinUrl(this.baseUrl, 'api/embed'), {
      method: 'POST', headers: this.headers(), body: JSON.stringify({ model, input: texts }),
      signal: opts.signal, timeoutMs: this.cfg.timeoutMs ?? 300_000, connector: this.id, secrets: this.secrets,
    });
    const arr = isRecord(j) && Array.isArray(j['embeddings']) ? j['embeddings'] : [];
    const out = arr.map((v) => (Array.isArray(v) ? (v as unknown[]).map((x) => num(x)) : []));
    if (out.length !== texts.length || out.some((v) => v.length === 0)) {
      throw new MentorError('protocol', 'Ollama повернула неповні вектори', { connector: this.id });
    }
    return out;
  }
}
