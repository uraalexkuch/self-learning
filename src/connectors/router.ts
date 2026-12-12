import { MentorError, errMessage } from '../util/errors.js';
import type { RoutingConfig } from '../config.js';
import { complete } from './base.js';
import type { ChatEvent, ChatRequest, CompleteResult, Connector, Usage } from './types.js';

export type Role = 'strong' | 'cheap';
export type RoutedEvent = ChatEvent & { connector?: string };

export interface Attempt { connector: string; ok: boolean; error?: string; code?: string }

export interface ConnectorStats { requests: number; failures: number; inputTokens: number; outputTokens: number; lastError?: string }

export interface RouterOptions { now?: () => number; cooldownMs?: number }

/**
 * Маршрутизатор: упорядковані ланцюжки конекторів за ролями, політика приватності
 * (allowCloud) і перехід на запасний конектор, якщо основний недоступний ДО першого токена.
 */
export class Router {
  private routing: RoutingConfig;
  private readonly now: () => number;
  private readonly cooldownMs: number;
  private readonly downUntil = new Map<string, number>();
  private readonly stats = new Map<string, ConnectorStats>();
  lastAttempts: Attempt[] = [];

  constructor(private readonly connectors: Map<string, Connector>, routing: RoutingConfig, opts: RouterOptions = {}) {
    this.routing = { ...routing };
    this.now = opts.now ?? Date.now;
    this.cooldownMs = opts.cooldownMs ?? 30_000;
  }

  getRouting(): RoutingConfig { return { ...this.routing, strong: [...this.routing.strong], cheap: [...this.routing.cheap], embed: [...this.routing.embed] }; }
  setRouting(r: RoutingConfig): void { this.routing = { ...r }; }
  setAllowCloud(v: boolean): void { this.routing = { ...this.routing, allowCloud: v }; }
  get(id: string): Connector | undefined { return this.connectors.get(id); }
  /** Adds or replaces a connector (the local model set up from the interface). */
  upsert(c: Connector): void { this.connectors.set(c.id, c); this.downUntil.delete(c.id); }
  all(): Connector[] { return [...this.connectors.values()]; }
  statsFor(id: string): ConnectorStats { return this.stats.get(id) ?? { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0 }; }

  private ids(role: Role | 'embed'): string[] {
    if (role === 'embed') return this.routing.embed;
    if (role === 'cheap' && this.routing.cheap.length) return this.routing.cheap;
    return this.routing.strong;
  }

  /** Ланцюжок для ролі: без заборонених хмарних, «охолоджені» (недавно впали) — в кінці. */
  chain(role: Role | 'embed'): Connector[] {
    const list: Connector[] = [];
    for (const id of this.ids(role)) {
      const c = this.connectors.get(id);
      if (!c) continue;
      if (c.kind === 'cloud' && !this.routing.allowCloud) continue;
      list.push(c);
    }
    const t = this.now();
    const healthy = list.filter((c) => (this.downUntil.get(c.id) ?? 0) <= t);
    const cooling = list.filter((c) => (this.downUntil.get(c.id) ?? 0) > t);
    return [...healthy, ...cooling];
  }

  /** Чи є взагалі куди надсилати запити (для режиму «без моделі»). */
  available(role: Role | 'embed'): boolean { return this.chain(role).length > 0; }

  private record(c: Connector, e: unknown): void {
    const s = this.stats.get(c.id) ?? { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0 };
    s.failures++;
    s.lastError = errMessage(e);
    this.stats.set(c.id, s);
    if (e instanceof MentorError && e.transient) {
      this.downUntil.set(c.id, this.now() + (e.code === 'rate_limit' ? this.cooldownMs * 2 : this.cooldownMs));
    }
  }

  private addUsage(c: Connector, u: Partial<Usage>): void {
    const s = this.stats.get(c.id) ?? { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0 };
    if (u.inputTokens) s.inputTokens += u.inputTokens;
    if (u.outputTokens) s.outputTokens += u.outputTokens;
    this.stats.set(c.id, s);
  }

  async *stream(role: Role, req: ChatRequest): AsyncGenerator<RoutedEvent> {
    const chain = this.chain(role);
    this.lastAttempts = [];
    if (chain.length === 0) {
      throw new MentorError('unavailable', this.routing.allowCloud
        ? 'Немає жодного налаштованого конектора для моделей'
        : 'Немає локальних конекторів, а надсилання в хмару вимкнено (allowCloud=false)');
    }
    let lastErr: unknown;
    for (const c of chain) {
      let produced = false;
      try {
        const s = this.stats.get(c.id) ?? { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0 };
        s.requests++; this.stats.set(c.id, s);
        for await (const ev of c.stream(req)) {
          if (ev.type === 'text') produced = true;
          if (ev.type === 'usage') this.addUsage(c, ev.usage);
          yield { ...ev, connector: c.id };
        }
        this.lastAttempts.push({ connector: c.id, ok: true });
        this.downUntil.delete(c.id);
        return;
      } catch (e) {
        lastErr = e;
        if (e instanceof MentorError && e.code === 'aborted') throw e;
        this.record(c, e);
        this.lastAttempts.push({ connector: c.id, ok: false, error: errMessage(e), ...(e instanceof MentorError ? { code: e.code } : {}) });
        // вже віддали частину відповіді — «зшивати» різні моделі не можна
        if (produced) throw e;
      }
    }
    const detail = this.lastAttempts.map((a) => `${a.connector}: ${a.error ?? 'помилка'}`).join('; ');
    throw new MentorError(lastErr instanceof MentorError ? lastErr.code : 'unavailable', `Усі конектори недоступні — ${detail}`);
  }

  async complete(role: Role, req: ChatRequest): Promise<CompleteResult & { connector: string }> {
    let connector = '';
    const wrapper = {
      stream: async function* (this: Router): AsyncGenerator<ChatEvent> {
        for await (const ev of this.stream(role, req)) {
          if (ev.connector) connector = ev.connector;
          const { connector: _c, ...rest } = ev;
          yield rest as ChatEvent;
        }
      }.bind(this),
    };
    const r = await complete(wrapper, req);
    return { ...r, connector };
  }

  async embed(texts: string[], opts: { signal?: AbortSignal } = {}): Promise<{ vectors: number[][]; connector: string }> {
    const chain = this.chain('embed').filter((c) => c.supportsEmbeddings);
    if (chain.length === 0) throw new MentorError('unavailable', 'Немає конектора для ембедінгів (routing.embed)');
    let last: unknown;
    for (const c of chain) {
      try {
        const vectors = await c.embed(texts, { signal: opts.signal });
        this.downUntil.delete(c.id);
        return { vectors, connector: c.id };
      } catch (e) {
        last = e;
        if (e instanceof MentorError && e.code === 'aborted') throw e;
        this.record(c, e);
      }
    }
    throw new MentorError('unavailable', `Ембедінги недоступні: ${errMessage(last)}`);
  }
}
