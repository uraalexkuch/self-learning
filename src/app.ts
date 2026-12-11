import { join } from 'node:path';
import { configPath, loadConfig, mentorHome, readSecrets, resolveKey, saveConfig, validateConfig, type MentorConfig, type RoutingConfig } from './config.js';
import { buildConnectors } from './connectors/factory.js';
import { classifyBaseUrl } from './connectors/base.js';
import { Router } from './connectors/router.js';
import type { Connector, ConnectorKind } from './connectors/types.js';
import { defaultContentDir, loadGuide, stripMd, type Guide } from './content/guide.js';
import { VisualLibrary } from './content/visual-library.js';
import { RouterLlm, type Llm } from './learn/llm.js';
import { FileStore, type Store } from './learn/store.js';
import { Tutor } from './learn/tutor.js';
import { QdrantClient } from './services/qdrant.js';
import { Retriever, type Embedder } from './services/retriever.js';
import { WhisperClient } from './services/whisper.js';
import { MentorError, errMessage } from './util/errors.js';
import { hostOf } from './util/http.js';

export const VERSION = '0.1.0';

export interface AppOptions {
  env?: NodeJS.ProcessEnv;
  config?: MentorConfig;
  /** Куди зберігати зміни конфігурації (маршрутизація з інтерфейсу). */
  configFile?: string;
  home?: string;
  guide?: Guide;
  /** Course content directory (visuals are read from its `visuals/` subfolder). */
  contentDir?: string;
  /** Підміна моделі (тести). Інакше — Router поверх конекторів із конфігурації. */
  llm?: Llm;
  connectors?: Map<string, Connector>;
  store?: Store;
  now?: () => Date;
}

export interface ConnectorStatus {
  id: string; label: string; type: string; kind: ConnectorKind; model: string | undefined; host: string; hasKey: boolean;
  supportsEmbeddings: boolean; roles: { strong: boolean; cheap: boolean; embed: boolean };
  blocked: boolean; stats: { requests: number; failures: number; inputTokens: number; outputTokens: number; lastError?: string };
}

/** Складає всі частини: конектори, маршрутизатор, пошук, наставник, сховище. */
export class App {
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly configFile: string;
  readonly guide: Guide;
  readonly router: Router;
  readonly llm: Llm;
  readonly retriever: Retriever;
  readonly tutor: Tutor;
  readonly store: Store;
  readonly visuals: VisualLibrary;
  readonly qdrant: QdrantClient | undefined;
  readonly qdrantKind: ConnectorKind | undefined;
  readonly whisper: WhisperClient | undefined;
  readonly whisperKind: ConnectorKind | undefined;
  config: MentorConfig;

  constructor(o: AppOptions = {}) {
    this.env = o.env ?? process.env;
    this.home = o.home ?? mentorHome(this.env);
    this.configFile = o.configFile ?? configPath(this.env);
    this.config = o.config ?? loadConfig(this.env).config;
    this.guide = o.guide ?? loadGuide();
    const secrets = readSecrets(this.env);
    const connectors = o.connectors ?? buildConnectors(this.config, this.env, secrets);
    this.router = new Router(connectors, this.config.routing);
    this.llm = o.llm ?? new RouterLlm(this.router);
    this.retriever = new Retriever(this.guide);
    this.store = o.store ?? new FileStore(join(this.home, 'data'));
    this.visuals = new VisualLibrary(this.guide, o.contentDir ?? defaultContentDir, join(this.home, 'visuals'));

    const svc = this.config.services;
    if (svc.qdrant) {
      const key = resolveKey({ id: 'qdrant', apiKeyEnv: svc.qdrant.apiKeyEnv }, this.env, secrets);
      this.qdrant = new QdrantClient(svc.qdrant.url, svc.qdrant.collection ?? 'mentor-guide', key);
      this.qdrantKind = classifyBaseUrl(svc.qdrant.url);
      this.retriever.enableVector(this.qdrant, this.guardedEmbedder());
    }
    if (svc.whisper) {
      const key = resolveKey({ id: 'whisper', apiKeyEnv: svc.whisper.apiKeyEnv }, this.env, secrets);
      this.whisper = new WhisperClient({ baseUrl: svc.whisper.baseUrl, ...(svc.whisper.model ? { model: svc.whisper.model } : {}), ...(key ? { apiKey: key } : {}) });
      this.whisperKind = classifyBaseUrl(svc.whisper.baseUrl);
    }
    this.tutor = new Tutor({ guide: this.guide, retriever: this.retriever, llm: this.llm, store: this.store, ...(o.now ? { now: o.now } : {}) });
  }

  /** Ембедінги лише через роутер; векторний пошук у хмарному Qdrant — тільки якщо хмару дозволено. */
  private guardedEmbedder(): Embedder {
    return {
      embed: async (texts, opts) => {
        if (this.qdrantKind === 'cloud' && !this.router.getRouting().allowCloud) throw new MentorError('unavailable', 'Qdrant розташований у хмарі, а allowCloud=false');
        return this.router.embed(texts, opts);
      },
    };
  }

  /** Стійкий до помилок опис для інтерфейсу: ніяких ключів, лише хост адреси. */
  status() {
    const routing = this.router.getRouting();
    const connectors: ConnectorStatus[] = this.router.all().map((c) => ({
      id: c.id, label: c.label, type: c.type, kind: c.kind, model: c.model, host: hostOf(c.baseUrl), hasKey: c.hasKey, supportsEmbeddings: c.supportsEmbeddings,
      roles: { strong: routing.strong.includes(c.id), cheap: routing.cheap.includes(c.id), embed: routing.embed.includes(c.id) },
      blocked: c.kind === 'cloud' && !routing.allowCloud,
      stats: this.router.statsFor(c.id),
    }));
    return {
      version: VERSION,
      mode: this.llm.available() ? 'model' as const : 'offline' as const,
      allowCloud: routing.allowCloud,
      routing,
      connectors,
      services: {
        qdrant: this.qdrant ? { enabled: true, kind: this.qdrantKind, host: hostOf(this.config.services.qdrant!.url), blocked: this.qdrantKind === 'cloud' && !routing.allowCloud, vectorError: this.retriever.vectorError ?? null } : { enabled: false },
        whisper: this.whisper ? { enabled: true, kind: this.whisperKind, host: hostOf(this.config.services.whisper!.baseUrl), blocked: this.whisperKind === 'cloud' && !routing.allowCloud } : { enabled: false },
      },
      course: this.guide.course,
      guide: { lessons: this.guide.lessons.length, cards: this.guide.cards.length, quiz: this.guide.quiz.length },
    };
  }

  /** Перевірка конектора. Хмарні не чіпаємо, поки allowCloud=false: «приватний режим» означає нуль трафіку в хмару. */
  async testConnector(id: string, signal?: AbortSignal): Promise<{ ok: boolean; latencyMs: number; detail: string; models: string[] }> {
    const c = this.router.get(id);
    if (!c) throw new MentorError('not_found', `Невідомий конектор: ${id}`);
    if (c.kind === 'cloud' && !this.router.getRouting().allowCloud) {
      return { ok: false, latencyMs: 0, detail: 'Хмарний конектор: надсилання в хмару вимкнено (allowCloud=false). Увімкніть дозвіл у налаштуваннях.', models: [] };
    }
    const h = await c.health(signal);
    let models: string[] = [];
    if (h.ok) { try { models = (await c.listModels(signal)).slice(0, 40).map((m) => m.id); } catch { /* список моделей необов'язковий */ } }
    return { ok: h.ok, latencyMs: h.latencyMs, detail: h.detail, models };
  }

  /** Зміна маршрутизації з інтерфейсу: валідація, застосування, збереження у файл конфігурації. */
  setRouting(next: unknown): RoutingConfig {
    if (typeof next !== 'object' || next === null) throw new MentorError('bad_request', 'Очікується об’єкт маршрутизації');
    const r = next as Record<string, unknown>;
    const cur = this.router.getRouting();
    const list = (k: 'strong' | 'cheap' | 'embed'): string[] => {
      const v = r[k];
      if (v === undefined) return cur[k];
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new MentorError('bad_request', `routing.${k}: масив id конекторів`);
      const ids = [...new Set(v as string[])];
      for (const id of ids) if (!this.router.get(id)) throw new MentorError('bad_request', `routing.${k}: невідомий конектор «${id}»`);
      return ids;
    };
    const allow = r['allowCloud'];
    if (allow !== undefined && typeof allow !== 'boolean') throw new MentorError('bad_request', 'routing.allowCloud: true або false');
    const merged: RoutingConfig = { strong: list('strong'), cheap: list('cheap'), embed: list('embed'), allowCloud: allow === undefined ? cur.allowCloud : allow };
    // повторна валідація всією конфігурацією гарантує, що файл завжди завантажиться
    const cfg = validateConfig({ ...this.config, routing: merged });
    this.router.setRouting(cfg.routing);
    this.config = cfg;
    try { saveConfig(cfg, this.configFile); }
    catch (e) { throw new MentorError('config', `Зміни застосовано, але не збережено у ${this.configFile}: ${errMessage(e)}`); }
    return this.router.getRouting();
  }

  guideIndex() {
    const g = this.guide;
    return {
      chapters: g.chapters,
      lessons: g.lessons.map((l) => ({ id: l.id, ch: l.ch, t: l.t, min: l.min, lvl: l.lvl, lead: stripMd(l.lead) })),
      visuals: this.visuals.counts(),
      paths: g.paths.map((p) => ({ id: p.id, t: p.t, d: p.d, ids: p.ids })),
      problems: g.problems.map((p, i) => ({ index: i, symptom: p.symptom, lessons: p.lessons })),
    };
  }
}
