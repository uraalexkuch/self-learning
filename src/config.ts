import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { MentorError } from './util/errors.js';
import { isRecord } from './util/json.js';
import type { ConnectorConfig, ConnectorType } from './connectors/types.js';

export interface RoutingConfig {
  /** Пояснення, перевірка відповідей: упорядкований список id конекторів (перший — основний, далі запасні). */
  strong: string[];
  /** Дрібні службові завдання (генерація питань, JSON). Якщо порожньо — береться strong. */
  cheap: string[];
  /** Ембедінги для векторного пошуку. */
  embed: string[];
  /** Чи дозволено надсилати дані навчання до хмарних конекторів. */
  allowCloud: boolean;
  /**
   * Чи пояснює й оцінює модель під час навчання. За замовчуванням ні: модель створює курси й візуали,
   * а навчання за готовим курсом повністю самодостатнє.
   */
  learnWithModel: boolean;
}

export interface ServicesConfig {
  qdrant?: { url: string; collection?: string; apiKeyEnv?: string };
  embeddings?: { model?: string };
  whisper?: { baseUrl: string; model?: string; apiKeyEnv?: string };
}

export interface MentorConfig {
  connectors: ConnectorConfig[];
  routing: RoutingConfig;
  services: ServicesConfig;
  server: { port: number };
}

const TYPES: ConnectorType[] = ['openai', 'anthropic', 'ollama'];
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export function mentorHome(env: NodeJS.ProcessEnv = process.env): string {
  return env['MENTOR_HOME'] ?? join(homedir(), '.mentor');
}

export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  return env['MENTOR_CONFIG'] ?? join(mentorHome(env), 'config.json');
}

export function validateConfig(raw: unknown): MentorConfig {
  const errors: string[] = [];
  if (!isRecord(raw)) throw new MentorError('config', 'Конфігурація має бути JSON-об’єктом');
  const connectors: ConnectorConfig[] = [];
  const rawConns = raw['connectors'];
  if (!Array.isArray(rawConns) || rawConns.length === 0) errors.push('connectors: потрібен принаймні один конектор');
  else {
    const seen = new Set<string>();
    rawConns.forEach((c, i) => {
      const at = `connectors[${i}]`;
      if (!isRecord(c)) { errors.push(`${at}: має бути об’єктом`); return; }
      const id = c['id'];
      if (typeof id !== 'string' || !ID_RE.test(id)) { errors.push(`${at}.id: латиницею, цифри та - _ (до 40 символів)`); return; }
      if (seen.has(id)) errors.push(`${at}.id: дубль «${id}»`);
      seen.add(id);
      const type = c['type'];
      if (typeof type !== 'string' || !TYPES.includes(type as ConnectorType)) errors.push(`${at}.type: одне з ${TYPES.join(', ')}`);
      const out: ConnectorConfig = { id, type: type as ConnectorType };
      const baseUrl = c['baseUrl'];
      if (baseUrl !== undefined) {
        if (typeof baseUrl !== 'string' || !isHttpUrl(baseUrl)) errors.push(`${at}.baseUrl: потрібна повна http(s)-адреса`);
        else out.baseUrl = baseUrl;
      } else if (type === 'openai') errors.push(`${at}.baseUrl: обов’язковий для типу openai (з /v1)`);
      for (const k of ['label', 'model', 'embedModel', 'apiKeyEnv'] as const) {
        const v = c[k];
        if (v === undefined) continue;
        if (typeof v !== 'string' || !v) errors.push(`${at}.${k}: має бути непорожнім рядком`);
        else out[k] = v;
      }
      if (c['kind'] !== undefined) {
        if (c['kind'] !== 'cloud' && c['kind'] !== 'local') errors.push(`${at}.kind: cloud або local`);
        else out.kind = c['kind'];
      }
      for (const k of ['timeoutMs', 'idleMs', 'numCtx', 'maxTokens'] as const) {
        const v = c[k];
        if (v === undefined) continue;
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) errors.push(`${at}.${k}: додатне число`);
        else out[k] = Math.floor(v);
      }
      for (const k of ['sendStreamOptions', 'jsonMode'] as const) {
        const v = c[k];
        if (v === undefined) continue;
        if (typeof v !== 'boolean') errors.push(`${at}.${k}: true/false`);
        else out[k] = v;
      }
      if (c['headers'] !== undefined) {
        const h = c['headers'];
        if (!isRecord(h) || Object.values(h).some((x) => typeof x !== 'string')) errors.push(`${at}.headers: об’єкт «рядок → рядок»`);
        else out.headers = h as Record<string, string>;
      }
      if (c['apiKey'] !== undefined) errors.push(`${at}.apiKey: ключі в конфігурації не зберігаються; використайте apiKeyEnv або «mentor key set ${id}»`);
      connectors.push(out);
    });
  }
  const ids = new Set(connectors.map((c) => c.id));

  const r = isRecord(raw['routing']) ? raw['routing'] : {};
  const list = (name: 'strong' | 'cheap' | 'embed'): string[] => {
    const v = r[name];
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) { errors.push(`routing.${name}: масив id конекторів`); return []; }
    for (const x of v as string[]) if (!ids.has(x)) errors.push(`routing.${name}: невідомий конектор «${x}»`);
    return v as string[];
  };
  const routing: RoutingConfig = { strong: list('strong'), cheap: list('cheap'), embed: list('embed'), allowCloud: true, learnWithModel: false };
  if (r['learnWithModel'] !== undefined) {
    if (typeof r['learnWithModel'] !== 'boolean') errors.push('routing.learnWithModel: true/false');
    else routing.learnWithModel = r['learnWithModel'];
  }
  if (r['allowCloud'] !== undefined) {
    if (typeof r['allowCloud'] !== 'boolean') errors.push('routing.allowCloud: true/false');
    else routing.allowCloud = r['allowCloud'];
  }
  // якщо routing.strong не задано взагалі — усі конектори за порядком; явний порожній список означає «без моделі»
  if (r['strong'] === undefined && connectors.length) routing.strong = connectors.map((c) => c.id);

  const services: ServicesConfig = {};
  const s = isRecord(raw['services']) ? raw['services'] : {};
  if (isRecord(s['qdrant'])) {
    const q = s['qdrant'];
    if (typeof q['url'] !== 'string' || !isHttpUrl(q['url'])) errors.push('services.qdrant.url: потрібна http(s)-адреса');
    else {
      services.qdrant = { url: q['url'].replace(/\/+$/, ''), collection: typeof q['collection'] === 'string' ? q['collection'] : 'mentor_guide' };
      if (typeof q['apiKeyEnv'] === 'string') services.qdrant.apiKeyEnv = q['apiKeyEnv'];
    }
  }
  if (isRecord(s['embeddings'])) {
    const e = s['embeddings'];
    services.embeddings = typeof e['model'] === 'string' ? { model: e['model'] } : {};
  }
  if (isRecord(s['whisper'])) {
    const w = s['whisper'];
    if (typeof w['baseUrl'] !== 'string' || !isHttpUrl(w['baseUrl'])) errors.push('services.whisper.baseUrl: потрібна http(s)-адреса (з /v1)');
    else {
      services.whisper = { baseUrl: w['baseUrl'].replace(/\/+$/, '') };
      if (typeof w['model'] === 'string') services.whisper.model = w['model'];
      if (typeof w['apiKeyEnv'] === 'string') services.whisper.apiKeyEnv = w['apiKeyEnv'];
    }
  }

  let port = 4317;
  if (isRecord(raw['server']) && raw['server']['port'] !== undefined) {
    const p = raw['server']['port'];
    if (typeof p !== 'number' || !Number.isInteger(p) || p < 0 || p > 65535) errors.push('server.port: ціле 0–65535');
    else port = p;
  }
  if (errors.length) throw new MentorError('config', 'Помилки конфігурації:\n- ' + errors.join('\n- '));
  return { connectors, routing, services, server: { port } };
}

function isHttpUrl(s: string): boolean {
  try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; }
}

/** Конфігурація «з коробки»: локальна Ollama + хмарні конектори, для яких у середовищі є ключі. */
export function defaultConfig(env: NodeJS.ProcessEnv = process.env): MentorConfig {
  const raw: Record<string, unknown>[] = [{ id: 'ollama', type: 'ollama', baseUrl: 'http://localhost:11434', label: 'Ollama (локально)' }];
  const cloud: [string, string, Record<string, unknown>][] = [
    ['ANTHROPIC_API_KEY', 'anthropic', { id: 'anthropic', type: 'anthropic', model: 'claude-sonnet-5-5', apiKeyEnv: 'ANTHROPIC_API_KEY', label: 'Anthropic' }],
    ['OPENAI_API_KEY', 'openai', { id: 'openai', type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY', label: 'OpenAI' }],
    ['OPENROUTER_API_KEY', 'openrouter', { id: 'openrouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY', label: 'OpenRouter' }],
    ['GEMINI_API_KEY', 'gemini', { id: 'gemini', type: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKeyEnv: 'GEMINI_API_KEY', label: 'Gemini' }],
  ];
  for (const [envName, , c] of cloud) if (env[envName]) raw.push(c);
  // приватність за замовчуванням: хмару дозволено лише тоді, коли користувач сам виставив ключі хмарних постачальників
  return validateConfig({ connectors: raw, routing: { strong: raw.map((c) => c['id']), embed: ['ollama'], allowCloud: raw.length > 1 } });
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): { config: MentorConfig; path: string; fromFile: boolean } {
  const path = configPath(env);
  if (!existsSync(path)) return { config: defaultConfig(env), path, fromFile: false };
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); }
  catch (e) { throw new MentorError('config', `Не вдалося прочитати ${path}: ${e instanceof Error ? e.message : String(e)}`); }
  return { config: validateConfig(raw), path, fromFile: true };
}

export function saveConfig(config: MentorConfig, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

/* ───── секрети: ключі API окремо від конфігурації, файл 0600 ───── */

export function secretsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(mentorHome(env), 'secrets.json');
}

export function readSecrets(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const p = secretsPath(env);
  if (!existsSync(p)) return {};
  try {
    const j: unknown = JSON.parse(readFileSync(p, 'utf8'));
    if (!isRecord(j)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(j)) if (typeof v === 'string') out[k] = v;
    return out;
  } catch { return {}; }
}

export function setSecret(id: string, key: string, env: NodeJS.ProcessEnv = process.env): void {
  const p = secretsPath(env);
  mkdirSync(dirname(p), { recursive: true });
  const all = readSecrets(env);
  if (key) all[id] = key; else delete all[id];
  writeFileSync(p, JSON.stringify(all, null, 2), { encoding: 'utf8', mode: 0o600 });
  try { chmodSync(p, 0o600); } catch { /* не POSIX-файлова система */ }
}

/** Ключ: змінна середовища (apiKeyEnv) має пріоритет над збереженим файлом. */
export function resolveKey(cfg: { id: string; apiKeyEnv?: string | undefined }, env: NodeJS.ProcessEnv, secrets: Record<string, string>): string | undefined {
  if (cfg.apiKeyEnv && env[cfg.apiKeyEnv]) return env[cfg.apiKeyEnv];
  return secrets[cfg.id];
}
