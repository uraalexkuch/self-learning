import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadGuide, parseGuide, type Course, type Guide } from './guide.js';
import { validateVisual } from './visual.js';
import { MentorError } from '../util/errors.js';

export const COURSE_FORMAT = 'mentor-course/1';
export const COURSE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_COURSES = 50;

export interface CourseInfo extends Course { id: string; lessons: number; active: boolean }

/**
 * Imported courses live in `<home>/courses/<id>/` (course.json, guide.json, graph.json,
 * visuals/<lessonId>.json). The platform ships no course of its own: everything the
 * learner studies comes through `import`.
 */
export class CourseLibrary {
  constructor(readonly dir: string) {}

  private courseDir(id: string): string {
    if (!COURSE_ID_RE.test(id)) throw new MentorError('bad_request', `Некоректний id курсу: ${id}`);
    return join(this.dir, id);
  }

  ids(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && COURSE_ID_RE.test(d.name) && existsSync(join(this.dir, d.name, 'guide.json')))
      .map((d) => d.name).sort();
  }

  activeId(): string | null {
    const p = join(this.dir, 'active.json');
    let id: unknown = null;
    if (existsSync(p)) { try { id = (JSON.parse(readFileSync(p, 'utf8')) as { id?: unknown }).id; } catch { /* broken marker: fall back below */ } }
    const ids = this.ids();
    if (typeof id === 'string' && ids.includes(id)) return id;
    return ids[0] ?? null;
  }

  setActive(id: string): void {
    if (!this.ids().includes(id)) throw new MentorError('not_found', `Курс не знайдено: ${id}`);
    writeAtomic(join(this.dir, 'active.json'), { id });
  }

  list(): CourseInfo[] {
    const active = this.activeId();
    const out: CourseInfo[] = [];
    for (const id of this.ids()) {
      try {
        const g = loadGuide(this.courseDir(id));
        out.push({ id, ...g.course, lessons: g.lessons.length, active: id === active });
      } catch { /* a damaged folder is skipped here; load() reports the reason */ }
    }
    return out;
  }

  /** Content directory of a course (its `visuals/` subfolder holds shipped visuals). */
  path(id: string): string { return this.courseDir(id); }

  load(id: string): Guide { return loadGuide(this.courseDir(id)); }

  /**
   * Validates a course bundle and stores it. The same id replaces the stored course
   * (that is how a course is updated). Returns the stored course id.
   */
  import(bundle: unknown): { id: string; course: Course; lessons: number; replaced: boolean } {
    if (typeof bundle !== 'object' || bundle === null || Array.isArray(bundle)) throw new MentorError('bad_request', 'Файл курсу: очікується JSON-об’єкт');
    const b = bundle as Record<string, unknown>;
    if (b['format'] !== undefined && b['format'] !== COURSE_FORMAT) throw new MentorError('bad_request', `Невідомий формат «${String(b['format'])}», очікується ${COURSE_FORMAT}`);
    let guide: Guide;
    try { guide = parseGuide({ course: b['course'], guide: b['guide'], graph: b['graph'] }); } catch (e) { throw new MentorError('bad_request', (e as Error).message); }
    const visuals = parseBundleVisuals(b['visuals'], guide);
    const id = typeof b['id'] === 'string' && b['id'] ? b['id'] : slug(guide.course.title);
    if (!COURSE_ID_RE.test(id)) throw new MentorError('bad_request', 'id: латиниця в нижньому регістрі, цифри, дефіс (до 40 символів)');
    const replaced = this.ids().includes(id);
    if (!replaced && this.ids().length >= MAX_COURSES) throw new MentorError('bad_request', `Не більше ${MAX_COURSES} курсів`);

    // Write into a fresh folder, then swap: a failed import never leaves a half-written course.
    mkdirSync(this.dir, { recursive: true });
    const tmp = join(this.dir, `.import-${id}-${process.pid}-${Date.now()}`);
    mkdirSync(join(tmp, 'visuals'), { recursive: true });
    try {
      writeFileSync(join(tmp, 'course.json'), JSON.stringify(b['course'], null, 1), 'utf8');
      writeFileSync(join(tmp, 'guide.json'), JSON.stringify(b['guide']), 'utf8');
      writeFileSync(join(tmp, 'graph.json'), JSON.stringify(b['graph'], null, 1), 'utf8');
      for (const [lessonId, list] of visuals) writeFileSync(join(tmp, 'visuals', `${lessonId}.json`), JSON.stringify({ lessonId, visuals: list }, null, 1), 'utf8');
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
    // Swap via a backup: if the final rename fails, the previous version is restored.
    const dest = this.courseDir(id);
    const backup = `${tmp}.old`;
    if (existsSync(dest)) renameSync(dest, backup);
    try {
      renameSync(tmp, dest);
    } catch (e) {
      if (existsSync(backup)) renameSync(backup, dest);
      rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
    rmSync(backup, { recursive: true, force: true });
    if (!existsSync(join(this.dir, 'active.json')) || !replaced && this.ids().length === 1) this.setActive(id);
    return { id, course: guide.course, lessons: guide.lessons.length, replaced };
  }

  /** Reads a bundle from a `.json` file or from a course folder (course.json, guide.json, graph.json, visuals/). */
  static readSource(path: string): unknown {
    const p = resolve(path);
    if (!existsSync(p)) throw new MentorError('not_found', `Не знайдено: ${path}`);
    const json = (f: string): unknown => {
      try { return JSON.parse(readFileSync(f, 'utf8')); } catch { throw new MentorError('bad_request', `${f}: некоректний JSON`); }
    };
    if (p.endsWith('.json')) return json(p);
    const vdir = join(p, 'visuals');
    const visuals = existsSync(vdir) ? readdirSync(vdir).filter((f) => f.endsWith('.json')).sort().map((f) => json(join(vdir, f))) : [];
    return { format: COURSE_FORMAT, course: json(join(p, 'course.json')), guide: json(join(p, 'guide.json')), graph: json(join(p, 'graph.json')), visuals };
  }

  /** Removes a course with its shipped visuals. Learner progress and authored visuals stay in their own folders. */
  remove(id: string): void {
    const dest = this.courseDir(id);
    if (!this.ids().includes(id)) throw new MentorError('not_found', `Курс не знайдено: ${id}`);
    rmSync(dest, { recursive: true, force: true });
    const next = this.ids()[0];
    if (next) this.setActive(next); else rmSync(join(this.dir, 'active.json'), { force: true });
  }
}

function parseBundleVisuals(raw: unknown, guide: Guide): Map<string, unknown[]> {
  const out = new Map<string, unknown[]>();
  if (raw === undefined) return out;
  if (!Array.isArray(raw)) throw new MentorError('bad_request', 'visuals: масив записів { lessonId, visuals }');
  const errors: string[] = [];
  raw.forEach((e, i) => {
    const r = (typeof e === 'object' && e !== null ? e : {}) as { lessonId?: unknown; visuals?: unknown };
    const lessonId = typeof r.lessonId === 'string' ? r.lessonId : '';
    if (!guide.byId.has(lessonId)) { errors.push(`visuals[${i}]: невідомий урок «${lessonId}»`); return; }
    if (!Array.isArray(r.visuals)) { errors.push(`visuals[${i}].visuals: масив`); return; }
    const list = out.get(lessonId) ?? [];
    r.visuals.forEach((v, j) => {
      const res = validateVisual(v);
      if (res.value) list.push(res.value); else errors.push(`visuals[${i}].visuals[${j}]: ${res.errors.slice(0, 3).join('; ')}`);
    });
    out.set(lessonId, list);
  });
  if (errors.length) throw new MentorError('bad_request', 'Візуали курсу пошкоджено:\n- ' + errors.slice(0, 20).join('\n- '));
  return out;
}

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p',
  р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ь: '', ю: 'iu', я: 'ia', ы: 'y', э: 'e', ё: 'e', ъ: '',
};

/** Course id from its title: transliterated, lower case, hyphens. */
export function slug(title: string): string {
  const s = [...title.toLowerCase()].map((c) => TRANSLIT[c] ?? c).join('')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return s || 'course';
}

function writeAtomic(path: string, data: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), 'utf8');
  renameSync(tmp, path);
}
