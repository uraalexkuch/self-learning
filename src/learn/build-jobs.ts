import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { CourseSource } from '../content/guide.js';
import { outline, readSource, type SourceDoc } from '../content/source.js';
import { MentorError } from '../util/errors.js';
import { buildCourse, type BuildProgress, type BuildReport } from './course-builder.js';
import type { Llm } from './llm.js';

export interface SourceInfo {
  id: string;
  file: string;
  pages: number;
  fromToc: boolean;
  guess: SourceDoc['guess'];
  chapters: { t: string; lessons: { t: string; src: string; chars: number }[] }[];
}

export interface BuildJob {
  id: string;
  state: 'running' | 'done' | 'error' | 'cancelled';
  mode: 'full' | 'skeleton';
  sourceId: string;
  progress: BuildProgress;
  report?: BuildReport;
  courseId?: string;
  error?: string;
  startedAt: string;
}

export interface BuildStart { sourceId: string; source: CourseSource; title?: string; mode: 'full' | 'skeleton'; maxLessons?: number }

const SHA_RE = /^[0-9a-f]{64}$/;
const EXT = new Set(['.pdf', '.txt', '.md']);

/**
 * Uploaded sources and course builds. Source files stay in `<home>/sources/` on this computer;
 * a built course keeps only the attribution and the file hash.
 */
export class CourseBuilds {
  private readonly jobs = new Map<string, BuildJob & { ctrl: AbortController }>();

  constructor(private readonly dir: string, private readonly deps: { llm: Llm; importCourse: (bundle: unknown) => { id: string }; courseIds: () => string[] }) {}

  /** Saves an uploaded file and reads its structure, so the user can check it before building. */
  async addSource(bytes: Buffer, fileName: string): Promise<SourceInfo> {
    const ext = extname(fileName).toLowerCase() || (bytes.subarray(0, 5).toString('latin1') === '%PDF-' ? '.pdf' : '.txt');
    if (!EXT.has(ext)) throw new MentorError('bad_request', 'Підтримуються PDF і текстові файли (.txt, .md)');
    if (!bytes.length) throw new MentorError('bad_request', 'Порожній файл');
    const sha = createHash('sha256').update(bytes).digest('hex');
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, sha + ext);
    if (!existsSync(file)) writeFileSync(file, bytes);
    writeFileSync(join(this.dir, sha + '.json'), JSON.stringify({ file: fileName.slice(0, 200), ext }), 'utf8');
    return this.info(sha);
  }

  private async doc(sha: string): Promise<SourceDoc> {
    if (!SHA_RE.test(sha)) throw new MentorError('bad_request', 'Некоректний id джерела');
    const metaPath = join(this.dir, sha + '.json');
    if (!existsSync(metaPath)) throw new MentorError('not_found', 'Джерело не знайдено: завантажте файл ще раз');
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { file: string; ext: string };
    return readSource(join(this.dir, sha + (EXT.has(meta.ext) ? meta.ext : '.txt')), meta.file);
  }

  async info(sha: string): Promise<SourceInfo> {
    const d = await this.doc(sha);
    const o = outline(d);
    return {
      id: sha, file: d.file, pages: d.pages.length, fromToc: o.fromToc, guess: d.guess,
      chapters: o.chapters.map((c) => ({ t: c.t, lessons: c.lessons.map((l) => ({ t: l.t, src: l.src, chars: l.text.length })) })),
    };
  }

  start(s: BuildStart): BuildJob {
    if ([...this.jobs.values()].some((j) => j.state === 'running')) throw new MentorError('conflict', 'Курс уже створюється: дочекайтеся завершення або скасуйте');
    if (!s.source?.title?.trim()) throw new MentorError('bad_request', 'Вкажіть джерело: назва підручника обов’язкова');
    const ctrl = new AbortController();
    const job: BuildJob & { ctrl: AbortController } = {
      id: randomUUID(), state: 'running', mode: s.mode, sourceId: s.sourceId, startedAt: new Date().toISOString(), ctrl,
      progress: { done: 0, total: 0, current: 'Читаю джерело…', warnings: [] },
    };
    this.jobs.set(job.id, job);
    void this.run(job, s);
    return this.public(job);
  }

  private async run(job: BuildJob & { ctrl: AbortController }, s: BuildStart): Promise<void> {
    try {
      const doc = await this.doc(s.sourceId);
      const { bundle, report } = await buildCourse({
        doc, source: s.source, mode: s.mode, llm: this.deps.llm, signal: job.ctrl.signal,
        ...(s.title ? { title: s.title } : {}), ...(s.maxLessons ? { maxLessons: s.maxLessons } : {}),
        onProgress: (p) => { job.progress = p; },
      });
      // never overwrite an existing course (the bundled algebra course, say): pick a free id
      const taken = new Set(this.deps.courseIds());
      let id = String(bundle['id']); const base = id.slice(0, 36);
      for (let k = 2; taken.has(id); k++) id = `${base}-${k}`;
      bundle['id'] = id;
      job.courseId = this.deps.importCourse(bundle).id;
      job.report = report;
      job.progress = { ...job.progress, done: job.progress.total || report.lessons, total: job.progress.total || report.lessons, current: 'Готово' };
      job.state = 'done';
    } catch (e) {
      job.state = job.ctrl.signal.aborted ? 'cancelled' : 'error';
      job.error = (e as Error).message;
    }
  }

  get(id: string): BuildJob {
    const j = this.jobs.get(id);
    if (!j) throw new MentorError('not_found', 'Немає такого створення курсу');
    return this.public(j);
  }

  cancel(id: string): BuildJob {
    const j = this.jobs.get(id);
    if (!j) throw new MentorError('not_found', 'Немає такого створення курсу');
    if (j.state === 'running') j.ctrl.abort();
    return this.public(j);
  }

  /** Resolves when the job leaves the running state (CLI and tests). */
  async wait(id: string, pollMs = 50): Promise<BuildJob> {
    for (;;) { const j = this.get(id); if (j.state !== 'running') return j; await new Promise((r) => setTimeout(r, pollMs)); }
  }

  private public(j: BuildJob & { ctrl?: AbortController }): BuildJob {
    const { ctrl: _c, ...rest } = j;
    return structuredClone(rest);
  }
}
