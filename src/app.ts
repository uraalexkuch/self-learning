import { join } from 'node:path';
import { configPath, loadConfig, mentorHome, readSecrets, resolveKey, saveConfig, validateConfig, type MentorConfig, type RoutingConfig } from './config.js';
import { buildConnectors, createConnector } from './connectors/factory.js';
import { classifyBaseUrl } from './connectors/base.js';
import { Router } from './connectors/router.js';
import type { Connector, ConnectorConfig, ConnectorKind } from './connectors/types.js';
import { CourseLibrary, type CourseInfo } from './content/courses.js';
import { emptyGuide, stripMd, type Guide } from './content/guide.js';
import { VisualLibrary } from './content/visual-library.js';
import { RouterLlm, type Llm } from './learn/llm.js';
import { CourseBuilds } from './learn/build-jobs.js';
import { GEMMA4 } from './local/catalog.js';
import type { Hardware, Runner } from './local/hardware.js';
import { LocalModel } from './local/local-model.js';
import { FileStore, type Store } from './learn/store.js';
import { Tutor } from './learn/tutor.js';
import { QdrantClient } from './services/qdrant.js';
import { Retriever, type Embedder } from './services/retriever.js';
import { WhisperClient } from './services/whisper.js';
import { MentorError, errMessage } from './util/errors.js';
import { hostOf } from './util/http.js';

/** Connector id of the local model set up from the interface. */
export const LOCAL_ID = 'local';

export const VERSION = '0.1.0';

export interface AppOptions {
  env?: NodeJS.ProcessEnv;
  config?: MentorConfig;
  /** Куди зберігати зміни конфігурації (маршрутизація з інтерфейсу). */
  configFile?: string;
  home?: string;
  /** Fixed course (tests): bypasses the course library. */
  guide?: Guide;
  /** Content directory of the fixed course (visuals are read from its `visuals/` subfolder). */
  contentDir?: string;
  /** Підміна моделі (тести). Інакше — Router поверх конекторів із конфігурації. */
  llm?: Llm;
  connectors?: Map<string, Connector>;
  store?: Store;
  now?: () => Date;
  /**
   * Developer mode: connections, routing, the visuals editor and building courses from textbooks.
   * Off by default: a learner sees only courses. Also on with MENTOR_ADMIN=1.
   */
  admin?: boolean;
  /** Hardware probe and program runner for the local model (tests). */
  localProbe?: () => Promise<Hardware>;
  run?: Runner;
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
  readonly router: Router;
  /** The model for authoring (course builds, visuals). */
  readonly llm: Llm;
  /** What the tutor sees: the model only when learnWithModel is on, otherwise nothing (self-contained learning). */
  readonly learnLlm: Llm;
  readonly admin: boolean;
  readonly builds: CourseBuilds;
  readonly local: LocalModel;
  readonly courses: CourseLibrary;
  private cur!: { id: string | null; guide: Guide; retriever: Retriever; tutor: Tutor; store: Store; visuals: VisualLibrary; qdrant: QdrantClient | undefined };
  private readonly fixed: { guide: Guide; contentDir: string | undefined } | undefined;
  private readonly sharedStore: Store | undefined;
  private readonly now: (() => Date) | undefined;
  private qdrantBase: { url: string; collection: string; key: string | undefined } | undefined;
  readonly qdrantKind: ConnectorKind | undefined;
  readonly whisper: WhisperClient | undefined;
  readonly whisperKind: ConnectorKind | undefined;
  config: MentorConfig;

  constructor(o: AppOptions = {}) {
    this.env = o.env ?? process.env;
    this.admin = o.admin ?? /^(1|true|yes)$/i.test(this.env['MENTOR_ADMIN'] ?? '');
    this.home = o.home ?? mentorHome(this.env);
    this.configFile = o.configFile ?? configPath(this.env);
    this.config = o.config ?? loadConfig(this.env).config;
    const secrets = readSecrets(this.env);
    const connectors = o.connectors ?? buildConnectors(this.config, this.env, secrets);
    this.router = new Router(connectors, this.config.routing);
    this.llm = o.llm ?? new RouterLlm(this.router);
    const learning = () => this.router.getRouting().learnWithModel;
    this.learnLlm = {
      available: () => learning() && this.llm.available(),
      run: (role, messages, opts) => (learning() ? this.llm.run(role, messages, opts) : Promise.reject(new MentorError('unavailable', 'Навчання працює без моделі (routing.learnWithModel = false)'))),
    };
    this.builds = new CourseBuilds(join(this.home, 'sources'), { llm: this.llm, importCourse: (b) => this.importCourse(b), courseIds: () => this.courses.ids() });
    this.courses = new CourseLibrary(join(this.home, 'courses'));
    this.local = new LocalModel({
      ollamaUrl: () => this.config.connectors.find((c) => c.id === LOCAL_ID)?.baseUrl ?? this.config.connectors.find((c) => c.type === 'ollama')?.baseUrl ?? 'http://localhost:11434',
      use: (tag) => this.useLocalModel(tag),
      active: () => this.config.connectors.find((c) => c.id === LOCAL_ID)?.model ?? null,
      env: this.env,
      ...(o.localProbe ? { probe: o.localProbe } : {}),
      ...(o.run ? { run: o.run } : {}),
    });
    this.fixed = o.guide ? { guide: o.guide, contentDir: o.contentDir } : undefined;
    this.sharedStore = o.store;
    this.now = o.now;

    const svc = this.config.services;
    if (svc.qdrant) {
      const key = resolveKey({ id: 'qdrant', apiKeyEnv: svc.qdrant.apiKeyEnv }, this.env, secrets);
      this.qdrantBase = { url: svc.qdrant.url, collection: svc.qdrant.collection ?? 'mentor-guide', key };
      this.qdrantKind = classifyBaseUrl(svc.qdrant.url);
    }
    if (svc.whisper) {
      const key = resolveKey({ id: 'whisper', apiKeyEnv: svc.whisper.apiKeyEnv }, this.env, secrets);
      this.whisper = new WhisperClient({ baseUrl: svc.whisper.baseUrl, ...(svc.whisper.model ? { model: svc.whisper.model } : {}), ...(key ? { apiKey: key } : {}) });
      this.whisperKind = classifyBaseUrl(svc.whisper.baseUrl);
    }
    this.activate(this.fixed ? null : this.courses.activeId());
  }

  get guide(): Guide { return this.cur.guide; }
  get retriever(): Retriever { return this.cur.retriever; }
  get tutor(): Tutor { return this.cur.tutor; }
  get store(): Store { return this.cur.store; }
  get visuals(): VisualLibrary { return this.cur.visuals; }
  get qdrant(): QdrantClient | undefined { return this.cur.qdrant; }
  /** Id of the active course; null when nothing is imported (or a fixed course is used). */
  get courseId(): string | null { return this.cur.id; }
  get hasCourse(): boolean { return this.cur.guide.lessons.length > 0; }

  /** Builds everything that depends on the course: search index, tutor, progress store, visuals. */
  private activate(id: string | null): void {
    let guide: Guide; let contentDir: string | undefined;
    if (this.fixed) ({ guide, contentDir } = this.fixed);
    else if (id) { guide = this.courses.load(id); contentDir = this.courses.path(id); }
    else guide = emptyGuide();
    const key = id ?? '_';
    const retriever = new Retriever(guide);
    // one Qdrant collection per course: indexes of different courses never mix
    const qdrant = this.qdrantBase && new QdrantClient(this.qdrantBase.url, id ? `${this.qdrantBase.collection}-${id}` : this.qdrantBase.collection, this.qdrantBase.key);
    if (qdrant) retriever.enableVector(qdrant, this.guardedEmbedder());
    // progress and authored visuals are kept per course, so lesson ids never collide between courses
    const store = this.sharedStore ?? new FileStore(join(this.home, 'data', key));
    const visuals = new VisualLibrary(guide, contentDir, join(this.home, 'visuals', key));
    const tutor = new Tutor({ guide, retriever, llm: this.learnLlm, store, ...(this.now ? { now: this.now } : {}) });
    this.cur = { id, guide, retriever, tutor, store, visuals, qdrant };
  }

  listCourses(): CourseInfo[] { return this.fixed ? [] : this.courses.list(); }

  /** Imports a course bundle; the first imported course becomes active. */
  importCourse(bundle: unknown) {
    if (this.fixed) throw new MentorError('bad_request', 'Курс зафіксовано параметрами запуску');
    const r = this.courses.import(bundle);
    const active = this.courses.activeId();
    if (active === r.id || this.cur.id === null || this.cur.id === r.id) this.activate(active);
    return r;
  }

  selectCourse(id: string): void {
    if (this.fixed) throw new MentorError('bad_request', 'Курс зафіксовано параметрами запуску');
    this.courses.setActive(id);
    this.activate(id);
  }

  removeCourse(id: string): void {
    if (this.fixed) throw new MentorError('bad_request', 'Курс зафіксовано параметрами запуску');
    this.courses.remove(id);
    this.activate(this.courses.activeId());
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

  /**
   * Makes a pulled local model the mentor's model: its connector goes first for explanations and
   * service tasks, and learning uses it (answers and questions about the course). Saved to config.
   */
  useLocalModel(tag: string): RoutingConfig {
    const base = this.config.connectors.find((c) => c.id === LOCAL_ID)?.baseUrl ?? this.config.connectors.find((c) => c.type === 'ollama')?.baseUrl ?? 'http://localhost:11434';
    const spec = GEMMA4.find((m) => m.tag === tag);
    const cfg: ConnectorConfig = { id: LOCAL_ID, type: 'ollama', baseUrl: base, model: tag, label: `${spec?.label ?? tag} (локально)`, numCtx: 8192, timeoutMs: 300_000 };
    const r = this.router.getRouting();
    const first = (ids: string[]) => [LOCAL_ID, ...ids.filter((x) => x !== LOCAL_ID)];
    const next = validateConfig({ ...this.config, connectors: [...this.config.connectors.filter((c) => c.id !== LOCAL_ID), cfg], routing: { ...r, strong: first(r.strong), cheap: first(r.cheap.length ? r.cheap : r.strong), learnWithModel: true } });
    this.router.upsert(createConnector(cfg, this.env));
    this.router.setRouting(next.routing);
    this.config = next;
    try { saveConfig(next, this.configFile); }
    catch (e) { throw new MentorError('config', `Модель підключено, але не збережено у ${this.configFile}: ${errMessage(e)}`); }
    return this.router.getRouting();
  }

  /** Status for the browser: a learner gets no connection details, only what learning needs. */
  clientStatus() {
    const s = this.status();
    return this.admin ? s : { version: s.version, mode: s.mode, authoring: s.authoring, admin: false, allowCloud: s.allowCloud, course: s.course, guide: s.guide };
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
    const full = {
      version: VERSION,
      mode: this.learnLlm.available() ? 'model' as const : 'offline' as const,
      /** The model can build courses and visuals (independent of learning mode). */
      authoring: this.llm.available(),
      admin: this.admin,
      allowCloud: routing.allowCloud,
      routing,
      connectors,
      services: {
        qdrant: this.qdrant ? { enabled: true, kind: this.qdrantKind, host: hostOf(this.config.services.qdrant!.url), blocked: this.qdrantKind === 'cloud' && !routing.allowCloud, vectorError: this.retriever.vectorError ?? null } : { enabled: false },
        whisper: this.whisper ? { enabled: true, kind: this.whisperKind, host: hostOf(this.config.services.whisper!.baseUrl), blocked: this.whisperKind === 'cloud' && !routing.allowCloud } : { enabled: false },
      },
      course: this.hasCourse ? { id: this.courseId, ...this.guide.course } : null,
      guide: { lessons: this.guide.lessons.length, cards: this.guide.cards.length, quiz: this.guide.quiz.length },
    };
    return full;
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
    const learn = r['learnWithModel'];
    if (learn !== undefined && typeof learn !== 'boolean') throw new MentorError('bad_request', 'routing.learnWithModel: true або false');
    const allow = r['allowCloud'];
    if (allow !== undefined && typeof allow !== 'boolean') throw new MentorError('bad_request', 'routing.allowCloud: true або false');
    const merged: RoutingConfig = { strong: list('strong'), cheap: list('cheap'), embed: list('embed'), allowCloud: allow === undefined ? cur.allowCloud : allow, learnWithModel: learn === undefined ? cur.learnWithModel : learn };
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
      course: g.course,
      lessons: g.lessons.map((l) => ({ id: l.id, ch: l.ch, t: l.t, min: l.min, lvl: l.lvl, lead: stripMd(l.lead), ...(l.src ? { src: l.src } : {}) })),
      visuals: this.visuals.counts(),
      paths: g.paths.map((p) => ({ id: p.id, t: p.t, d: p.d, ids: p.ids })),
      problems: g.problems.map((p, i) => ({ index: i, symptom: p.symptom, lessons: p.lessons })),
    };
  }
}
