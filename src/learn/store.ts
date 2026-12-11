import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyState, type LearnerState } from './learner.js';
import type { SessionState } from './tutor.js';

export interface Store {
  loadLearner(): LearnerState;
  saveLearner(s: LearnerState): void;
  loadSession(id: string): SessionState | undefined;
  saveSession(s: SessionState): void;
  listSessions(): { id: string; createdAt: string; phase: string; title: string }[];
}

export class MemoryStore implements Store {
  private learner: LearnerState = emptyState();
  private sessions = new Map<string, SessionState>();
  loadLearner(): LearnerState { return structuredClone(this.learner); }
  saveLearner(s: LearnerState): void { this.learner = structuredClone(s); }
  loadSession(id: string): SessionState | undefined { const s = this.sessions.get(id); return s ? structuredClone(s) : undefined; }
  saveSession(s: SessionState): void { this.sessions.set(s.id, structuredClone(s)); }
  listSessions() { return [...this.sessions.values()].map((s) => ({ id: s.id, createdAt: s.createdAt, phase: s.phase, title: s.title })); }
}

/** Файлове сховище: JSON-файли в каталозі; запис атомарний (тимчасовий файл + rename). */
export class FileStore implements Store {
  constructor(private readonly dir: string) {
    mkdirSync(join(dir, 'sessions'), { recursive: true });
  }
  private write(path: string, data: unknown): void {
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 1), 'utf8');
    renameSync(tmp, path);
  }
  loadLearner(): LearnerState {
    const p = join(this.dir, 'learner.json');
    if (!existsSync(p)) return emptyState();
    try {
      const j = JSON.parse(readFileSync(p, 'utf8')) as LearnerState;
      return j.version === 1 ? j : emptyState();
    } catch { return emptyState(); }
  }
  saveLearner(s: LearnerState): void { this.write(join(this.dir, 'learner.json'), s); }
  loadSession(id: string): SessionState | undefined {
    if (!/^[a-z0-9-]{6,64}$/.test(id)) return undefined;
    const p = join(this.dir, 'sessions', `${id}.json`);
    if (!existsSync(p)) return undefined;
    try { return JSON.parse(readFileSync(p, 'utf8')) as SessionState; } catch { return undefined; }
  }
  saveSession(s: SessionState): void {
    if (!/^[a-z0-9-]{6,64}$/.test(s.id)) throw new Error('некоректний id сесії');
    this.write(join(this.dir, 'sessions', `${s.id}.json`), s);
  }
  listSessions() {
    const d = join(this.dir, 'sessions');
    if (!existsSync(d)) return [];
    return readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => this.loadSession(f.slice(0, -5))).filter((s): s is SessionState => !!s)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 30).map((s) => ({ id: s.id, createdAt: s.createdAt, phase: s.phase, title: s.title }));
  }
}
