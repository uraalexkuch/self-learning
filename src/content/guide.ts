import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MentorError } from '../util/errors.js';

export interface Step { k: string; t: string; b: string; i?: string; lbl?: string }
export interface Lesson {
  id: string; ch: number; t: string; min: number; lvl?: string; lead: string;
  learn: string[]; mt: Record<string, string>; S: Step[];
  /** Where this lesson's topic is in the source, e.g. «§ 1, п. 3, с. 22–27». */
  src?: string;
}
export interface QuizQ { idx: number; ch: number; q: string; o: string[]; a: number; e: string; lesson: string }
export interface Card { id: string; th: string; t: string; x: string; pts: string[]; ls: string | null }
export interface Theme { id: string; t: string; d: string }
export interface Chapter { n: number; t: string; d: string }
export interface Path { id: string; t: string; d: string; ids: string[] }
export interface Problem { symptom: string; lessons: string[] }
/** An exercise with a known answer: graded exactly, without a model. `a` lists accepted answers. */
export interface Exercise { id: string; ls: string; q: string; a: string[]; sol: string; hints: string[]; lvl: number }

/** The work a course is based on. Shown wherever the course is, so authorship is never lost. */
export interface CourseSource {
  title: string;
  authors?: string;
  year?: string;
  publisher?: string;
  url?: string;
  /** How the source was used, e.g. «структура тем; тексти власні». */
  note?: string;
  /** SHA-256 of the source file the course was built from. */
  sha256?: string;
}
export interface Course { title: string; subject: string; description: string; source?: CourseSource }

export interface Guide {
  course: Course;
  lessons: Lesson[];
  byId: Map<string, Lesson>;
  order: Map<string, number>;
  chapters: Chapter[];
  themes: Theme[];
  cards: Card[];
  quiz: QuizQ[];
  paths: Path[];
  problems: Problem[];
  exercises: Exercise[];
  prereqs: Map<string, string[]>;
}

interface RawGuide {
  chapters: Chapter[]; lessons: Lesson[]; quiz: Omit<QuizQ, 'idx' | 'lesson'>[]; themes: Theme[]; cards: Card[];
  paths: Path[]; problems: [string, string[]][]; exercises?: Exercise[];
}
interface RawGraph { quizLesson: string[]; prereqs: Record<string, string[]> }

/** Reads a course folder: course.json, guide.json, graph.json. */
export function loadGuide(dir: string): Guide {
  const read = (f: string): unknown => {
    const p = join(dir, f);
    if (!existsSync(p)) throw new MentorError('config', `У курсі немає файлу ${f}`);
    try { return JSON.parse(readFileSync(p, 'utf8')); } catch { throw new MentorError('config', `${f}: некоректний JSON`); }
  };
  return parseGuide({ course: read('course.json'), guide: read('guide.json'), graph: read('graph.json') });
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === 'string';
const isStrArr = (x: unknown): x is string[] => Array.isArray(x) && x.every(isStr);

/** Shape checks before the cross-reference checks: an imported file must not crash the tutor later. */
function shapeErrors(g: Record<string, unknown>, graph: Record<string, unknown>): string[] {
  const e: string[] = [];
  for (const k of ['chapters', 'lessons', 'quiz', 'themes', 'cards', 'paths', 'problems']) if (!Array.isArray(g[k])) e.push(`guide.${k}: потрібен масив`);
  if (!isStrArr(graph['quizLesson'])) e.push('graph.quizLesson: потрібен масив рядків');
  if (!isObj(graph['prereqs'])) e.push('graph.prereqs: потрібен об’єкт');
  if (e.length) return e;
  const lessons = g['lessons'] as unknown[];
  if (lessons.length === 0) e.push('guide.lessons: курс без уроків');
  const ids = new Set<string>();
  lessons.forEach((l, i) => {
    const w = `lessons[${i}]`;
    if (!isObj(l)) { e.push(`${w}: потрібен об’єкт`); return; }
    if (!isStr(l['id']) || !/^[a-z0-9-]{1,60}$/.test(l['id'])) e.push(`${w}.id: латиниця в нижньому регістрі, цифри, дефіс (до 60)`);
    else if (ids.has(l['id'])) e.push(`${w}.id: повтор «${l['id']}»`); else ids.add(l['id']);
    if (typeof l['ch'] !== 'number') e.push(`${w}.ch: номер розділу`);
    if (!isStr(l['t']) || !l['t'].trim()) e.push(`${w}.t: назва уроку`);
    if (typeof l['min'] !== 'number') e.push(`${w}.min: тривалість у хвилинах`);
    if (!isStr(l['lead'])) e.push(`${w}.lead: короткий вступ`);
    if (!isStrArr(l['learn'])) e.push(`${w}.learn: масив рядків`);
    if (l['mt'] !== undefined && !isObj(l['mt'])) e.push(`${w}.mt: об’єкт`);
    if (l['src'] !== undefined && !(isStr(l['src']) && l['src'].length <= 160)) e.push(`${w}.src: рядок до 160 символів`);
    if (!Array.isArray(l['S']) || l['S'].length === 0) e.push(`${w}.S: хоча б один крок`);
    else (l['S'] as unknown[]).forEach((st, j) => {
      if (!isObj(st) || !isStr(st['k']) || !isStr(st['t']) || !isStr(st['b'])) e.push(`${w}.S[${j}]: потрібні рядки k, t, b`);
    });
  });
  (g['quiz'] as unknown[]).forEach((q, i) => {
    if (!isObj(q) || !isStr(q['q']) || !isStrArr(q['o']) || !Number.isInteger(q['a']) || !isStr(q['e']) || typeof q['ch'] !== 'number') e.push(`quiz[${i}]: потрібні ch, q, o[], a, e`);
  });
  (g['cards'] as unknown[]).forEach((c, i) => {
    if (!isObj(c) || !isStr(c['id']) || !isStr(c['t']) || !isStr(c['x']) || !isStrArr(c['pts']) || !(c['ls'] === null || isStr(c['ls']))) e.push(`cards[${i}]: потрібні id, t, x, pts[], ls`);
  });
  (g['paths'] as unknown[]).forEach((x, i) => { if (!isObj(x) || !isStr(x['id']) || !isStr(x['t']) || !isStr(x['d']) || !isStrArr(x['ids'])) e.push(`paths[${i}]: потрібні id, t, d, ids[]`); });
  (g['problems'] as unknown[]).forEach((x, i) => { if (!Array.isArray(x) || !isStr(x[0]) || !isStrArr(x[1])) e.push(`problems[${i}]: потрібна пара [симптом, [уроки]]`); });
  if (g['exercises'] !== undefined && !Array.isArray(g['exercises'])) e.push('guide.exercises: масив');
  ((Array.isArray(g['exercises']) ? g['exercises'] : []) as unknown[]).forEach((x, i) => {
    if (!isObj(x) || !isStr(x['id']) || !isStr(x['ls']) || !isStr(x['q']) || !isStrArr(x['a']) || !(x['a'] as string[]).length || !isStr(x['sol'])) e.push(`exercises[${i}]: потрібні id, ls, q, a[] (непорожній), sol`);
    else if (x['hints'] !== undefined && !isStrArr(x['hints'])) e.push(`exercises[${i}].hints: масив рядків`);
    else if (x['lvl'] !== undefined && typeof x['lvl'] !== 'number') e.push(`exercises[${i}].lvl: число`);
  });
  (g['chapters'] as unknown[]).forEach((x, i) => { if (!isObj(x) || typeof x['n'] !== 'number' || !isStr(x['t'])) e.push(`chapters[${i}]: потрібні n, t`); });
  return e;
}

/** Validates a course from parsed JSON (files or an imported bundle) and builds the in-memory guide. */
export function parseGuide(raw: { course: unknown; guide: unknown; graph: unknown }): Guide {
  const course = parseCourse(raw.course);
  if (!isObj(raw.guide) || !isObj(raw.graph)) throw new MentorError('config', 'Курс пошкоджено: guide і graph мають бути об’єктами');
  const shape = shapeErrors(raw.guide, raw.graph);
  if (shape.length) throw new MentorError('config', 'Курс пошкоджено:\n- ' + shape.slice(0, 30).join('\n- '));
  const g = raw.guide as unknown as RawGuide;
  const graph = raw.graph as unknown as RawGraph;
  const byId = new Map(g.lessons.map((l) => [l.id, { ...l, mt: l.mt ?? {} }]));
  const lessons = [...byId.values()];
  const order = new Map(lessons.map((l, i) => [l.id, i]));
  const errors: string[] = [];

  if (graph.quizLesson.length !== g.quiz.length) errors.push(`quizLesson (${graph.quizLesson.length}) ≠ quiz (${g.quiz.length})`);
  const quiz: QuizQ[] = g.quiz.map((q, i) => ({ ...q, idx: i, lesson: graph.quizLesson[i] ?? '' }));
  for (const q of quiz) {
    if (!byId.has(q.lesson)) errors.push(`quiz[${q.idx}] → невідомий урок «${q.lesson}»`);
    if (q.a < 0 || q.a >= q.o.length) errors.push(`quiz[${q.idx}] → індекс відповіді поза межами`);
  }
  const prereqs = new Map<string, string[]>();
  for (const l of lessons) {
    const p = graph.prereqs[l.id];
    if (!p) errors.push(`немає prereqs для «${l.id}»`);
    else if (!isStrArr(p)) errors.push(`prereqs «${l.id}»: масив id уроків`);
    const list = isStrArr(p) ? p : [];
    prereqs.set(l.id, list);
    for (const x of list) if (!byId.has(x)) errors.push(`prereq «${x}» уроку «${l.id}» не існує`);
  }
  for (const id of Object.keys(graph.prereqs)) if (!byId.has(id)) errors.push(`prereqs: зайвий урок «${id}»`);
  const cyc = findCycle(prereqs);
  if (cyc) errors.push('цикл у prereqs: ' + cyc.join(' → '));
  for (const c of g.cards) if (c.ls && !byId.has(c.ls)) errors.push(`картка ${c.id}: невідомий урок «${c.ls}»`);
  for (const p of g.paths) for (const id of p.ids) if (!byId.has(id)) errors.push(`шлях ${p.id}: невідомий урок «${id}»`);
  for (const [s, ls] of g.problems) for (const id of ls) if (!byId.has(id)) errors.push(`проблема «${s}»: невідомий урок «${id}»`);
  const exercises: Exercise[] = (g.exercises ?? []).map((x) => ({ id: x.id, ls: x.ls, q: x.q, a: x.a, sol: x.sol, hints: x.hints ?? [], lvl: x.lvl ?? 1 }));
  const exIds = new Set<string>();
  for (const x of exercises) {
    if (!byId.has(x.ls)) errors.push(`вправа ${x.id}: невідомий урок «${x.ls}»`);
    if (exIds.has(x.id)) errors.push(`вправа ${x.id}: повтор id`); exIds.add(x.id);
  }
  if (errors.length) throw new MentorError('config', 'Курс пошкоджено:\n- ' + errors.slice(0, 30).join('\n- '));

  return {
    course, lessons, byId, order, chapters: g.chapters, themes: g.themes, cards: g.cards, quiz,
    paths: g.paths, problems: g.problems.map(([symptom, ls]) => ({ symptom, lessons: ls })), exercises, prereqs,
  };
}

/** A guide with no lessons: the tutor runs, but there is nothing to learn until a course is imported. */
export function emptyGuide(): Guide {
  return {
    course: { title: 'Курс не додано', subject: 'матеріал курсу', description: '' },
    lessons: [], byId: new Map(), order: new Map(), chapters: [], themes: [], cards: [], quiz: [], paths: [], problems: [], exercises: [], prereqs: new Map(),
  };
}

/** Course metadata: the platform itself knows nothing about the subject. */
function parseCourse(j: unknown): Course {
  if (!isObj(j)) throw new MentorError('config', 'course.json: потрібен об’єкт');
  const s = (k: string, max: number): string => (isStr(j[k]) ? (j[k] as string).trim().slice(0, max) : '');
  const title = s('title', 120); const subject = s('subject', 120);
  if (!title || !subject) throw new MentorError('config', 'course.json: потрібні непорожні title і subject');
  let source: CourseSource | undefined;
  if (j['source'] !== undefined) {
    const src = j['source'];
    if (!isObj(src) || !isStr(src['title']) || !src['title'].trim()) throw new MentorError('config', 'course.source: потрібен об’єкт із непорожнім title');
    const f = (k: string, max: number): string | undefined => (isStr(src[k]) && (src[k] as string).trim() ? (src[k] as string).trim().slice(0, max) : undefined);
    source = { title: f('title', 200)! };
    for (const [k, max] of [['authors', 200], ['year', 20], ['publisher', 120], ['url', 300], ['note', 300], ['sha256', 64]] as const) { const v = f(k, max); if (v) source[k] = v; }
    if (source.url && !/^https?:\/\//.test(source.url)) throw new MentorError('config', 'course.source.url: лише http(s)');
  }
  return { title, subject, description: s('description', 500), ...(source ? { source } : {}) };
}

function findCycle(graph: Map<string, string[]>): string[] | null {
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (n: string): string[] | null => {
    if (state.get(n) === 2) return null;
    if (state.get(n) === 1) return [...stack.slice(stack.indexOf(n)), n];
    state.set(n, 1); stack.push(n);
    for (const p of graph.get(n) ?? []) { const c = visit(p); if (c) return c; }
    stack.pop(); state.set(n, 2);
    return null;
  };
  for (const n of graph.keys()) { const c = visit(n); if (c) return c; }
  return null;
}

/** Прибирає розмітку **жирного**, `коду` і посилань для індексації/порівняння. */
export function stripMd(s: string): string {
  return s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

/** Транзитивні передумови уроку (без нього самого), у порядку посібника. */
export function closure(guide: Guide, ids: string[]): string[] {
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const p of guide.prereqs.get(id) ?? []) walk(p);
  };
  ids.forEach(walk);
  return [...seen].sort((a, b) => (guide.order.get(a) ?? 0) - (guide.order.get(b) ?? 0));
}

/** Компактний текст уроку для підказки моделі: назва, суть, кроки. */
export function lessonDigest(l: Lesson, maxChars = 6000): string {
  const parts = [`# ${l.t}`, stripMd(l.lead), 'Що має стати зрозумілим:', ...l.learn.map((x) => `- ${x}`)];
  for (const s of l.S) parts.push(`## ${s.t}\n${stripMd(s.b)}${s.i ? `\nДодатково: ${stripMd(s.i)}` : ''}`);
  const text = parts.join('\n');
  return text.length > maxChars ? text.slice(0, maxChars) + '\n…(скорочено)' : text;
}
