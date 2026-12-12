import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Guide } from './guide.js';
import { diagramFromLesson, validateVisual, type Visual, type VisualSource } from './visual.js';
import { MentorError } from '../util/errors.js';

export interface VisualEntry { source: VisualSource; visual: Visual }

const MAX_USER_VISUALS = 20;

/**
 * Three layers per lesson: the diagram derived from the lesson itself, visuals shipped
 * with the course (`<course>/visuals/<lessonId>.json`) and the author's own visuals
 * (`<home>/visuals/<courseId>/<lessonId>.json`). A user visual with the same id replaces a shipped one.
 */
export class VisualLibrary {
  private readonly content = new Map<string, Visual[]>();

  constructor(private readonly guide: Guide, contentDir: string | undefined, private readonly userDir: string) {
    if (!contentDir) return;
    const dir = join(contentDir, 'visuals');
    if (!existsSync(dir)) return;
    const errors: string[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
      let j: { lessonId?: unknown; visuals?: unknown };
      try { j = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (e) { errors.push(`${f}: некоректний JSON`); continue; }
      const lessonId = typeof j.lessonId === 'string' ? j.lessonId : '';
      if (!guide.byId.has(lessonId)) { errors.push(`${f}: невідомий урок «${lessonId}»`); continue; }
      if (!Array.isArray(j.visuals)) { errors.push(`${f}: visuals має бути масивом`); continue; }
      const list: Visual[] = [];
      j.visuals.forEach((v, i) => {
        const r = validateVisual(v);
        if (r.value) list.push(r.value); else errors.push(`${f} visuals[${i}]: ${r.errors.slice(0, 3).join('; ')}`);
      });
      this.content.set(lessonId, [...(this.content.get(lessonId) ?? []), ...list]);
    }
    if (errors.length) throw new MentorError('config', 'Візуали курсу пошкоджено:\n- ' + errors.join('\n- '));
  }

  private lesson(lessonId: string) {
    const l = this.guide.byId.get(lessonId);
    if (!l) throw new MentorError('not_found', `Невідомий урок: ${lessonId}`);
    return l;
  }

  private userFile(lessonId: string): string { return join(this.userDir, `${lessonId}.json`); }

  userVisuals(lessonId: string): Visual[] {
    this.lesson(lessonId);
    const p = this.userFile(lessonId);
    if (!existsSync(p)) return [];
    try {
      const j = JSON.parse(readFileSync(p, 'utf8')) as { visuals?: unknown[] };
      return (j.visuals ?? []).map((v) => validateVisual(v).value).filter((v): v is Visual => !!v);
    } catch { return []; }
  }

  list(lessonId: string): VisualEntry[] {
    const l = this.lesson(lessonId);
    const user = this.userVisuals(lessonId);
    const userIds = new Set(user.map((v) => v.id));
    const out: VisualEntry[] = [];
    const d = diagramFromLesson(l);
    if (d && !userIds.has(d.id)) out.push({ source: 'lesson', visual: d });
    for (const v of this.content.get(lessonId) ?? []) if (!userIds.has(v.id)) out.push({ source: 'content', visual: v });
    for (const v of user) out.push({ source: 'user', visual: v });
    return out;
  }

  /** Lessons that have shipped or authored visuals beyond the lesson diagram. */
  counts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, vs] of this.content) out[id] = vs.length;
    if (existsSync(this.userDir)) {
      for (const f of readdirSync(this.userDir).filter((x) => x.endsWith('.json'))) {
        const id = f.slice(0, -5);
        if (this.guide.byId.has(id)) out[id] = (out[id] ?? 0) + this.userVisuals(id).length;
      }
    }
    return out;
  }

  /** Replaces the author's visuals for a lesson. Every visual must pass validation. */
  saveUser(lessonId: string, visuals: unknown): Visual[] {
    this.lesson(lessonId);
    if (!Array.isArray(visuals)) throw new MentorError('bad_request', 'visuals: масив візуалів');
    if (visuals.length > MAX_USER_VISUALS) throw new MentorError('bad_request', `Не більше ${MAX_USER_VISUALS} власних візуалів на урок`);
    const clean: Visual[] = [];
    const ids = new Set<string>();
    visuals.forEach((v, i) => {
      const r = validateVisual(v);
      if (!r.value) throw new MentorError('bad_request', `visuals[${i}]: ${r.errors.slice(0, 5).join('; ')}`);
      if (ids.has(r.value.id)) throw new MentorError('bad_request', `visuals[${i}]: повтор id «${r.value.id}»`);
      ids.add(r.value.id);
      clean.push(r.value);
    });
    mkdirSync(this.userDir, { recursive: true });
    const p = this.userFile(lessonId);
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ lessonId, visuals: clean }, null, 1), 'utf8');
    renameSync(tmp, p);
    return clean;
  }
}
