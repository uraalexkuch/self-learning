import { spawn } from 'node:child_process';
import { MentorError } from '../util/errors.js';
import { joinUrl, request, requestJson } from '../util/http.js';
import { isRecord } from '../util/json.js';
import { parseNdjson, readText } from '../util/sse.js';
import { GEMMA4, recommend, type Recommendation } from './catalog.js';
import { probeHardware, runProgram, type Hardware, type Runner } from './hardware.js';

export interface OllamaState { installed: boolean; running: boolean; version?: string; models: string[] }
export interface PullJob { tag: string; state: 'running' | 'done' | 'error' | 'cancelled'; status: string; completed: number; total: number; error?: string }
export interface LocalState {
  checking: boolean;
  hardware: Hardware | null;
  recommendation: Recommendation | null;
  ollama: OllamaState | null;
  pull: PullJob | null;
  /** The local model the mentor uses now, if any. */
  active: string | null;
  error?: string;
}

export interface LocalDeps {
  ollamaUrl: () => string;
  /** Switches the mentor to this pulled model (connector, routing, learning). */
  use: (tag: string) => void;
  active: () => string | null;
  run?: Runner;
  env?: NodeJS.ProcessEnv;
  probe?: () => Promise<Hardware>;
}

/**
 * The local model on this computer: a background check of memory, graphics and disk, the Gemma 4
 * size that fits, Ollama's state, and the download. Nothing is installed without the user's click,
 * and Ollama itself is installed by the user (an installer is a program they should choose to run).
 */
export class LocalModel {
  private hw: Hardware | null = null;
  private ollama: OllamaState | null = null;
  private checking: Promise<void> | null = null;
  private job: (PullJob & { ctrl: AbortController }) | null = null;
  private lastError: string | undefined;

  constructor(private readonly deps: LocalDeps) {}

  /** Starts the check in the background (once at a time) and returns at once. */
  refresh(): void {
    if (this.checking) return;
    this.checking = (async () => {
      try {
        const probe = this.deps.probe ?? (() => probeHardware({ run: this.deps.run ?? runProgram, ...(this.deps.env ? { env: this.deps.env } : {}) }));
        await Promise.resolve(); // `checking` is set before the probe runs, even if it throws at once
        this.hw = await probe();
        this.ollama = await this.ollamaState();
        this.lastError = undefined;
      } catch (e) { this.lastError = (e as Error).message; }
      finally { this.checking = null; }
    })();
  }

  /** Resolves when a running check is over (CLI and tests). */
  async settled(): Promise<void> { await this.checking; }

  state(): LocalState {
    const { ctrl: _c, ...pull } = this.job ?? { ctrl: null };
    return {
      checking: !!this.checking,
      hardware: this.hw,
      recommendation: this.hw ? recommend(this.hw) : null,
      ollama: this.ollama,
      pull: this.job ? structuredClone(pull as PullJob) : null,
      active: this.deps.active(),
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  async ollamaState(): Promise<OllamaState> {
    const base = this.deps.ollamaUrl();
    try {
      const v = await requestJson<{ version?: string }>(joinUrl(base, 'api/version'), { timeoutMs: 3000 });
      const t = await requestJson<unknown>(joinUrl(base, 'api/tags'), { timeoutMs: 5000 });
      const models = isRecord(t) && Array.isArray(t['models']) ? t['models'].map((m) => (isRecord(m) ? String(m['name'] ?? m['model'] ?? '') : '')).filter(Boolean) : [];
      return { installed: true, running: true, ...(v.version ? { version: v.version } : {}), models };
    } catch {
      const out = await (this.deps.run ?? runProgram)('ollama', ['--version'], 5000);
      return { installed: !!out, running: false, models: [] };
    }
  }

  /** Starts an installed Ollama in the background (the tray app does the same). */
  async startOllama(): Promise<OllamaState> {
    const st = await this.ollamaState();
    if (st.running) { this.ollama = st; return st; }
    if (!st.installed) throw new MentorError('unavailable', 'Ollama не встановлено: завантажте її з ollama.com/download, потім натисніть «Перевірити ще раз»');
    const child = spawn('ollama', ['serve'], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => { /* reported by the next check */ });
    child.unref();
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const s = await this.ollamaState();
      if (s.running) { this.ollama = s; return s; }
    }
    throw new MentorError('unavailable', 'Ollama не запустилась за 10 с: запустіть її вручну');
  }

  /** Downloads a model through Ollama in the background; progress is in state().pull. */
  pull(tag: string): PullJob {
    if (!GEMMA4.some((m) => m.tag === tag)) throw new MentorError('bad_request', `Невідома модель «${tag}»`);
    if (this.job?.state === 'running') throw new MentorError('conflict', 'Модель уже завантажується');
    const spec = GEMMA4.find((m) => m.tag === tag)!;
    if (this.hw && this.hw.modelsDir.freeGB !== null && this.hw.modelsDir.freeGB < spec.sizeGB + 1) throw new MentorError('bad_request', `Замало місця на диску з моделями (${this.hw.modelsDir.path}): вільно ${this.hw.modelsDir.freeGB} ГБ, потрібно ${spec.sizeGB + 1} ГБ`);
    const ctrl = new AbortController();
    const job: PullJob & { ctrl: AbortController } = { tag, state: 'running', status: 'Починаю завантаження…', completed: 0, total: 0, ctrl };
    this.job = job;
    void (async () => {
      try {
        const res = await request(joinUrl(this.deps.ollamaUrl(), 'api/pull'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: tag, stream: true }), signal: ctrl.signal, timeoutMs: 30_000 });
        if (!res.body) throw new MentorError('protocol', 'Ollama не повернула потік');
        for await (const ev of parseNdjson(readText(res.body, { idleMs: 300_000, signal: ctrl.signal }))) {
          if (!isRecord(ev)) continue;
          if (typeof ev['error'] === 'string') throw new MentorError('server', `Ollama: ${ev['error']}`);
          if (typeof ev['status'] === 'string') job.status = ev['status'];
          if (typeof ev['total'] === 'number') job.total = ev['total'];
          if (typeof ev['completed'] === 'number') job.completed = ev['completed'];
          if (ev['status'] === 'success') break;
        }
        if (job.status !== 'success') throw new MentorError('protocol', 'Завантаження обірвалося');
        this.ollama = await this.ollamaState();
        this.deps.use(tag);
        job.state = 'done'; job.status = 'Готово: модель підключено';
      } catch (e) {
        job.state = ctrl.signal.aborted ? 'cancelled' : 'error';
        job.error = (e as Error).message;
      }
    })();
    return this.state().pull!;
  }

  /** Uses a model Ollama already has, without downloading. */
  async use(tag: string): Promise<void> {
    if (!GEMMA4.some((m) => m.tag === tag)) throw new MentorError('bad_request', `Невідома модель «${tag}»`);
    this.ollama = await this.ollamaState();
    if (!this.ollama.running) throw new MentorError('unavailable', 'Ollama не запущена');
    if (!this.ollama.models.some((m) => m === tag || m === tag + ':latest')) throw new MentorError('not_found', `Модель ${tag} ще не завантажена`);
    this.deps.use(tag);
  }

  cancelPull(): void { if (this.job?.state === 'running') this.job.ctrl.abort(); }
}
