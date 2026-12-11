import { MentorError } from '../util/errors.js';
import { ThinkFilter } from '../util/think.js';
import type {
  ChatEvent, ChatRequest, CompleteResult, Connector, ConnectorConfig, ConnectorKind,
  ConnectorType, HealthReport, ModelInfo,
} from './types.js';

/** Визначає, чи адреса локальна (loopback/приватна мережа/.local) чи хмарна. */
export function classifyBaseUrl(baseUrl: string): ConnectorKind {
  let host: string;
  try { host = new URL(baseUrl).hostname.toLowerCase(); } catch { return 'cloud'; }
  host = host.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.internal')) return 'local';
  if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return 'local';
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (m) {
    const a = Number(m[1]); const b = Number(m[2]);
    if (a === 127 || a === 10) return 'local';
    if (a === 192 && b === 168) return 'local';
    if (a === 172 && b >= 16 && b <= 31) return 'local';
    if (a === 169 && b === 254) return 'local';
  }
  return 'cloud';
}

export abstract class BaseConnector implements Connector {
  readonly id: string;
  readonly label: string;
  readonly type: ConnectorType;
  readonly kind: ConnectorKind;
  readonly baseUrl: string;
  readonly model: string | undefined;
  protected readonly cfg: ConnectorConfig;
  protected readonly key: string | undefined;
  private discovered: string | undefined;

  constructor(cfg: ConnectorConfig, baseUrl: string, key: string | undefined) {
    this.cfg = cfg;
    this.id = cfg.id;
    this.label = cfg.label ?? cfg.id;
    this.type = cfg.type;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.kind = cfg.kind ?? classifyBaseUrl(this.baseUrl);
    this.model = cfg.model;
    this.key = key && key.length ? key : undefined;
  }

  get hasKey(): boolean { return this.key !== undefined; }
  abstract get supportsEmbeddings(): boolean;
  protected get secrets(): string[] { return this.key ? [this.key] : []; }

  abstract listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  protected abstract rawStream(req: ChatRequest, model: string): AsyncGenerator<ChatEvent>;
  abstract embed(texts: string[], opts?: { model?: string; signal?: AbortSignal | undefined }): Promise<number[][]>;

  async health(signal?: AbortSignal): Promise<HealthReport> {
    const t0 = Date.now();
    try {
      const models = await this.listModels(signal);
      return { ok: true, latencyMs: Date.now() - t0, detail: models.length ? `доступно моделей: ${models.length}` : 'з’єднання є, моделей не повідомлено', models: models.length };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, latencyMs: Date.now() - t0, detail: msg };
    }
  }

  /** Модель із запиту → з конфігурації → перша з виявлених. */
  protected async resolveModel(req: { model?: string; signal?: AbortSignal | undefined }): Promise<string> {
    if (req.model) return req.model;
    if (this.model) return this.model;
    if (this.discovered) return this.discovered;
    const list = await this.listModels(req.signal);
    const first = list[0]?.id;
    if (!first) throw new MentorError('config', `Конектор «${this.id}»: модель не вказано, а сервер не повернув жодної`, { connector: this.id });
    this.discovered = first;
    return first;
  }

  async *stream(req: ChatRequest): AsyncGenerator<ChatEvent> {
    const model = await this.resolveModel(req);
    const filter = new ThinkFilter();
    for await (const ev of this.rawStream(req, model)) {
      if (ev.type === 'text') {
        const t = filter.push(ev.text);
        if (t) yield { type: 'text', text: t };
      } else {
        if (ev.type === 'done') {
          const tail = filter.flush();
          if (tail) yield { type: 'text', text: tail };
        }
        yield ev;
      }
    }
  }
}

export async function complete(conn: Pick<Connector, 'stream'>, req: ChatRequest): Promise<CompleteResult> {
  let text = '';
  const usage = { inputTokens: 0, outputTokens: 0 };
  let stopReason: string | undefined;
  for await (const ev of conn.stream(req)) {
    if (ev.type === 'text') text += ev.text;
    else if (ev.type === 'usage') {
      if (ev.usage.inputTokens !== undefined) usage.inputTokens = ev.usage.inputTokens;
      if (ev.usage.outputTokens !== undefined) usage.outputTokens = ev.usage.outputTokens;
    } else if (ev.type === 'done' && ev.stopReason) stopReason = ev.stopReason;
  }
  return stopReason !== undefined ? { text, usage, stopReason } : { text, usage };
}
