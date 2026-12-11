import { MentorError } from '../util/errors.js';
import { request, requestJson, joinUrl } from '../util/http.js';
import { parseSse, readText } from '../util/sse.js';
import { isRecord, num, str } from '../util/json.js';
import { BaseConnector } from './base.js';
import type { ChatEvent, ChatMessage, ChatRequest, ConnectorConfig, ModelInfo } from './types.js';

export const ANTHROPIC_VERSION = '2023-06-01';

/** Клієнт Anthropic Messages API (хмара) зі стримінгом SSE. */
export class AnthropicConnector extends BaseConnector {
  constructor(cfg: ConnectorConfig, key: string | undefined) {
    super(cfg, cfg.baseUrl ?? 'https://api.anthropic.com', key);
  }

  get supportsEmbeddings(): boolean { return false; }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json', 'anthropic-version': ANTHROPIC_VERSION, ...(this.cfg.headers ?? {}) };
    if (this.key) h['x-api-key'] = this.key;
    return h;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    if (!this.key) throw new MentorError('auth', `Конектор «${this.id}»: не задано ключ (${this.cfg.apiKeyEnv ?? 'ANTHROPIC_API_KEY'})`, { connector: this.id });
    const j = await requestJson<unknown>(joinUrl(this.baseUrl, 'v1/models?limit=100'), {
      headers: this.headers(), signal, timeoutMs: 20_000, connector: this.id, secrets: this.secrets,
    });
    const data = isRecord(j) && Array.isArray(j['data']) ? j['data'] : [];
    const out: ModelInfo[] = [];
    for (const m of data) {
      if (isRecord(m) && typeof m['id'] === 'string') {
        const label = typeof m['display_name'] === 'string' ? m['display_name'] : undefined;
        out.push(label ? { id: m['id'], label } : { id: m['id'] });
      }
    }
    return out;
  }

  /** Anthropic: system — окреме поле; ролі мають чергуватись і починатись з user. */
  static toWire(messages: ChatMessage[]): { system: string | undefined; messages: { role: 'user' | 'assistant'; content: string }[] } {
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n') || undefined;
    const turns: { role: 'user' | 'assistant'; content: string }[] = [];
    for (const m of messages) {
      if (m.role === 'system') continue;
      const last = turns[turns.length - 1];
      if (last && last.role === m.role) last.content += '\n\n' + m.content;
      else turns.push({ role: m.role, content: m.content });
    }
    if (turns.length === 0 || turns[0]!.role !== 'user') turns.unshift({ role: 'user', content: '(початок розмови)' });
    return { system, messages: turns };
  }

  protected async *rawStream(req: ChatRequest, model: string): AsyncGenerator<ChatEvent> {
    if (!this.key) throw new MentorError('auth', `Конектор «${this.id}»: не задано ключ (${this.cfg.apiKeyEnv ?? 'ANTHROPIC_API_KEY'})`, { connector: this.id });
    const wire = AnthropicConnector.toWire(req.messages);
    const body: Record<string, unknown> = {
      model,
      max_tokens: req.maxTokens ?? this.cfg.maxTokens ?? 2048,
      messages: wire.messages,
      stream: true,
    };
    if (wire.system) body['system'] = wire.system;
    if (req.temperature !== undefined) body['temperature'] = req.temperature;
    const res = await request(joinUrl(this.baseUrl, 'v1/messages'), {
      method: 'POST', headers: { ...this.headers(), accept: 'text/event-stream' }, body: JSON.stringify(body),
      signal: req.signal, timeoutMs: this.cfg.timeoutMs ?? 120_000, connector: this.id, secrets: this.secrets,
    });
    if (!res.body) throw new MentorError('protocol', 'Порожнє тіло відповіді', { connector: this.id });
    let stop: string | undefined;
    let sawStop = false;
    for await (const msg of parseSse(readText(res.body, { idleMs: this.cfg.idleMs ?? 90_000, signal: req.signal, connector: this.id }))) {
      let j: unknown;
      try { j = JSON.parse(msg.data); } catch { continue; }
      if (!isRecord(j)) continue;
      const type = str(j['type'], msg.event);
      if (type === 'message_start') {
        const m = j['message'];
        const u = isRecord(m) ? m['usage'] : undefined;
        if (isRecord(u)) yield { type: 'usage', usage: { inputTokens: num(u['input_tokens']), outputTokens: num(u['output_tokens']) } };
      } else if (type === 'content_block_delta') {
        const d = j['delta'];
        if (isRecord(d) && d['type'] === 'text_delta' && typeof d['text'] === 'string' && d['text']) yield { type: 'text', text: d['text'] };
      } else if (type === 'message_delta') {
        const d = j['delta'];
        if (isRecord(d) && typeof d['stop_reason'] === 'string') stop = d['stop_reason'];
        const u = j['usage'];
        if (isRecord(u)) yield { type: 'usage', usage: { outputTokens: num(u['output_tokens']) } };
      } else if (type === 'message_stop') {
        sawStop = true;
        break;
      } else if (type === 'error') {
        const e = j['error'];
        const t = isRecord(e) ? str(e['type']) : '';
        const m = isRecord(e) ? str(e['message'], 'помилка в потоці') : 'помилка в потоці';
        throw new MentorError(t === 'overloaded_error' || t === 'api_error' ? 'server' : t === 'rate_limit_error' ? 'rate_limit' : t === 'authentication_error' ? 'auth' : 'bad_request', m, { connector: this.id });
      }
      // ping та невідомі події пропускаємо
    }
    if (!sawStop && stop === undefined) throw new MentorError('protocol', 'Потік завершився без message_stop', { connector: this.id });
    yield stop !== undefined ? { type: 'done', stopReason: stop } : { type: 'done' };
  }

  async embed(): Promise<number[][]> {
    throw new MentorError('unavailable', `Конектор «${this.id}» (Anthropic) не надає ембедінгів; призначте для embed інший конектор`, { connector: this.id });
  }
}
