import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { MentorError } from '../util/errors.js';

export interface Step { k: string; t: string; b: string; i?: string; lbl?: string }
export interface Lesson {
  id: string; ch: number; t: string; min: number; lvl?: string; lead: string;
  learn: string[]; mt: Record<string, string>; S: Step[];
}
export interface QuizQ { idx: number; ch: number; q: string; o: string[]; a: number; e: string; lesson: string }
export interface Card { id: string; th: string; t: string; x: string; pts: string[]; ls: string | null }
export interface Theme { id: string; t: string; d: string }
export interface Chapter { n: number; t: string; d: string }
export interface Path { id: string; t: string; d: string; ids: string[] }
export interface Problem { symptom: string; lessons: string[] }

export interface Course { title: string; subject: string; description: string }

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
  prereqs: Map<string, string[]>;
}

const here = dirname(fileURLToPath(import.meta.url));
export const defaultContentDir = join(here, '..', '..', 'content');

export function loadGuide(dir: string = defaultContentDir): Guide {
  const g = JSON.parse(readFileSync(join(dir, 'guide.json'), 'utf8')) as {
    chapters: Chapter[]; lessons: Lesson[]; quiz: Omit<QuizQ, 'idx' | 'lesson'>[]; themes: Theme[]; cards: Card[];
    paths: Path[]; problems: [string, string[]][];
  };
  const graph = JSON.parse(readFileSync(join(dir, 'graph.json'), 'utf8')) as { quizLesson: string[]; prereqs: Record<string, string[]> };
  const course = readCourse(dir);
  const byId = new Map(g.lessons.map((l) => [l.id, l]));
  const order = new Map(g.lessons.map((l, i) => [l.id, i]));
  const errors: string[] = [];

  if (graph.quizLesson.length !== g.quiz.length) errors.push(`quizLesson (${graph.quizLesson.length}) ≠ quiz (${g.quiz.length})`);
  const quiz: QuizQ[] = g.quiz.map((q, i) => ({ ...q, idx: i, lesson: graph.quizLesson[i] ?? '' }));
  for (const q of quiz) {
    if (!byId.has(q.lesson)) errors.push(`quiz[${q.idx}] → невідомий урок «${q.lesson}»`);
    if (q.a < 0 || q.a >= q.o.length) errors.push(`quiz[${q.idx}] → індекс відповіді поза межами`);
  }
  const prereqs = new Map<string, string[]>();
  for (const l of g.lessons) {
    const p = graph.prereqs[l.id];
    if (!p) errors.push(`немає prereqs для «${l.id}»`);
    prereqs.set(l.id, p ?? []);
    for (const x of p ?? []) if (!byId.has(x)) errors.push(`prereq «${x}» уроку «${l.id}» не існує`);
  }
  for (const id of Object.keys(graph.prereqs)) if (!byId.has(id)) errors.push(`prereqs: зайвий урок «${id}»`);
  const cyc = findCycle(prereqs);
  if (cyc) errors.push('цикл у prereqs: ' + cyc.join(' → '));
  for (const c of g.cards) if (c.ls && !byId.has(c.ls)) errors.push(`картка ${c.id}: невідомий урок «${c.ls}»`);
  if (errors.length) throw new MentorError('config', 'Контент посібника пошкоджено:\n- ' + errors.join('\n- '));

  return {
    course, lessons: g.lessons, byId, order, chapters: g.chapters, themes: g.themes, cards: g.cards, quiz,
    paths: g.paths, problems: g.problems.map(([symptom, lessons]) => ({ symptom, lessons })), prereqs,
  };
}

/** Course metadata from `course.json`: the platform itself knows nothing about the subject. */
function readCourse(dir: string): Course {
  const p = join(dir, 'course.json');
  if (!existsSync(p)) return { title: 'Курс', subject: 'матеріал курсу', description: '' };
  let j: Record<string, unknown>;
  try { j = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>; } catch { throw new MentorError('config', 'course.json: некоректний JSON'); }
  const s = (k: string, max: number): string => (typeof j[k] === 'string' ? (j[k] as string).trim().slice(0, max) : '');
  const title = s('title', 120); const subject = s('subject', 120);
  if (!title || !subject) throw new MentorError('config', 'course.json: потрібні непорожні title і subject');
  return { title, subject, description: s('description', 500) };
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
