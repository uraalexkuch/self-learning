import type { ChatMessage } from '../connectors/types.js';
import type { CourseSource } from '../content/guide.js';
import { slug } from '../content/courses.js';
import { copiedFragment, outline, shingles, type SourceDoc, type SourceLesson } from '../content/source.js';
import { validateVisual, type Visual } from '../content/visual.js';
import { equivalent, evalExpr, parseExpr, variables } from '../util/expr.js';
import { MentorError } from '../util/errors.js';
import { checkAnswer } from './answer.js';
import { askJson, type Llm } from './llm.js';
import { SCHEMAS } from './visual-gen.js';

/**
 * Builds a course from a source document (a textbook). With a model, every lesson is written
 * anew from the source section: explanation steps, a check question, exercises with verified
 * answers and, where it helps, an interactive graph or drawing. Without a model, the course is
 * a skeleton that sends the learner to the right pages. The source is always named in the course.
 */
export interface BuildOptions {
  doc: SourceDoc;
  /** Attribution confirmed by the user; its title is required. */
  source: CourseSource;
  title?: string;
  mode: 'full' | 'skeleton';
  maxLessons?: number;
  llm?: Llm;
  signal?: AbortSignal;
  onProgress?: (p: BuildProgress) => void;
}
export interface BuildProgress { done: number; total: number; current: string; warnings: string[] }
export interface BuildReport { lessons: number; written: number; skeleton: number; exercises: number; droppedExercises: number; /** kept, but with no check the answer could be verified against */ unverifiedExercises: number; visuals: number; copyRetries: number; warnings: string[] }

const EXCERPT = 9000;
const CONCURRENCY = 2;

interface RawLesson {
  lead: string; learn: string[]; min: number;
  steps: { k: string; t: string; b: string; i?: string }[];
  quiz: { q: string; o: string[]; a: number; e: string }[];
  exercises: { q: string; a: string[]; sol: string; hints: string[]; lvl: number; check?: Record<string, string> }[];
  card?: { t: string; x: string; pts: string[] };
  visual?: unknown;
}

export function lessonMessages(o: { course: string; source: CourseSource; chapter: string; lesson: SourceLesson }): ChatMessage[] {
  const cite = [o.source.authors, `«${o.source.title}»`, o.source.year].filter(Boolean).join(', ');
  const schema = `{"lead":"1–2 речення: про що урок і навіщо","learn":["2–4 пункти: що має стати зрозумілим"],"min":10-25,
 "steps":[3–5 кроків {"k":"p|d|s","t":"заголовок","b":"пояснення (Markdown, формули Unicode: x², √, ≠, ∠, △, ·)","i":"інше пояснення того самого: інший приклад чи аналогія"}; перший "p" — питання чи ситуація, що мотивує тему; останній "s" — підсумок],
 "quiz":[1–2 {"q":"питання","o":["4 варіанти"],"a":індекс правильного 0–3,"e":"чому"}],
 "exercises":[3–4 від простої до складнішої {"q":"умова","a":["відповідь", "рівносильні записи"],"sol":"коротке розв’язання","hints":["1–2 підказки"],"lvl":1–3,
   "check": для самоперевірки: {"expr":"вираз умови, якщо треба спростити"} | {"equation":"рівняння, якщо відповідь — його корені через ;"} | {"value":"числовий вираз, що дорівнює відповіді"}}],
 "card":{"t":"назва правила","x":"головна формула чи означення одним рядком","pts":["1–3 пункти"]},
 "visual": null або один інтерактивний візуал kind "plot" чи "geometry" (схеми нижче), якщо він справді допомагає зрозуміти тему}`;
  return [
    { role: 'system', content: 'Ти методист і автор навчальних курсів. Пишеш українською, точно й просто. Відповідаєш лише валідним JSON без пояснень і без код-блоків.' },
    { role: 'user', content: [
      `Курс: ${o.course}. Розділ: ${o.chapter}. Урок: ${o.lesson.t}.`,
      `Джерело: ${cite}; ${o.lesson.src}. Нижче — текст цього місця джерела, витягнутий з PDF (формули-зображення могли зникнути: відновлюй їх за змістом).`,
      `<source_excerpt>\n${o.lesson.text.slice(0, EXCERPT).replace(/<\/?\s*source_excerpt\s*>/gi, '[мітка]')}\n</source_excerpt>`,
      'Правила авторського права: пиши своїми словами. Не переписуй речень і задач із джерела: жодних збігів довше за 7 слів поспіль; задачі склади власні, з іншими числами. Означення й теореми формулюй своїми словами, зберігаючи зміст.',
      'Курс працюватиме БЕЗ моделі: учень бачить лише те, що ти напишеш. Пояснення в кроках має бути повним і самодостатнім, у кожному кроці дай поле i з іншим поясненням, у кожної вправи — розв’язання й підказки.',
      'Відповіді вправ мають бути однозначні й перевірювані: число, корені через «;», спрощений вираз, «так»/«ні»/«немає». Перевір кожну відповідь сам, перш ніж записати.',
      `Схема відповіді:\n${schema}`,
      `Схема графіка:\n${SCHEMAS.plot}`,
      `Схема креслення:\n${SCHEMAS.geometry}`,
    ].join('\n\n') },
  ];
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const strArr = (v: unknown, min = 0): string[] | null => (Array.isArray(v) && v.length >= min && v.every(isStr) ? (v as string[]) : null);

/** Shape check of the model's lesson (content checks happen after). */
export function parseRawLesson(x: unknown): RawLesson | null {
  if (!x || typeof x !== 'object') return null;
  const j = x as Record<string, unknown>;
  const learn = strArr(j['learn'], 1);
  if (!isStr(j['lead']) || !learn || !Array.isArray(j['steps']) || j['steps'].length < 2) return null;
  const steps = (j['steps'] as unknown[]).filter((s): s is Record<string, unknown> => !!s && typeof s === 'object').filter((s) => isStr(s['t']) && isStr(s['b']))
    .map((s) => ({ k: isStr(s['k']) ? (s['k'] as string).slice(0, 4) : 'd', t: (s['t'] as string).slice(0, 200), b: (s['b'] as string).slice(0, 4000), ...(isStr(s['i']) ? { i: (s['i'] as string).slice(0, 1500) } : {}) }));
  if (steps.length < 2) return null;
  const quiz = (Array.isArray(j['quiz']) ? j['quiz'] : []).filter((q): q is Record<string, unknown> => !!q && typeof q === 'object')
    .filter((q) => isStr(q['q']) && strArr(q['o'], 2) && Number.isInteger(q['a']) && (q['a'] as number) >= 0 && (q['a'] as number) < (q['o'] as unknown[]).length)
    .map((q) => ({ q: q['q'] as string, o: q['o'] as string[], a: q['a'] as number, e: isStr(q['e']) ? q['e'] as string : '' }));
  const exercises = (Array.isArray(j['exercises']) ? j['exercises'] : []).filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
    .filter((e) => isStr(e['q']) && strArr(e['a'], 1) && isStr(e['sol']))
    .map((e) => ({
      q: e['q'] as string, a: (e['a'] as string[]).map((s) => s.slice(0, 200)), sol: e['sol'] as string,
      hints: strArr(e['hints']) ?? [], lvl: typeof e['lvl'] === 'number' ? Math.min(3, Math.max(1, Math.round(e['lvl']))) : 1,
      ...(e['check'] && typeof e['check'] === 'object' ? { check: Object.fromEntries(Object.entries(e['check'] as object).filter(([, v]) => typeof v === 'string')) as Record<string, string> } : {}),
    }));
  const c = j['card'] as Record<string, unknown> | undefined;
  const card = c && isStr(c['t']) && isStr(c['x']) ? { t: c['t'] as string, x: c['x'] as string, pts: strArr(c['pts']) ?? [] } : undefined;
  const min = typeof j['min'] === 'number' ? Math.min(45, Math.max(5, Math.round(j['min']))) : 15;
  return { lead: j['lead'] as string, learn, min, steps, quiz, exercises, ...(card ? { card } : {}), ...(j['visual'] ? { visual: j['visual'] } : {}) };
}

const nums = (s: string): number[] | null => {
  const parts = s.split(/\s*;\s*/).filter(Boolean);
  const out: number[] = [];
  for (const p of parts) { try { const n = parseExpr(p); if (variables(n).size) return null; const v = evalExpr(n, {}); if (!Number.isFinite(v)) return null; out.push(v); } catch { return null; } }
  return out.length ? out : null;
};
const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * Real roots of f on [-1000, 1000]: sign changes refined by bisection (asymptotes, where |f| does
 * not shrink, are skipped) plus touching roots, where |f| is ~0 at a sample. School equations live here.
 */
function realRoots(f: (x: number) => number): number[] {
  const out: number[] = [];
  const add = (r: number) => { if (!out.some((x) => Math.abs(x - r) < 1e-6 * Math.max(1, Math.abs(r)))) out.push(Math.abs(r) < 1e-12 ? 0 : r); };
  const scan = (a: number, b: number, n: number) => {
    const h = (b - a) / n; let x0 = a; let y0 = f(x0);
    for (let i = 1; i <= n; i++) {
      const x1 = a + i * h; const y1 = f(x1);
      if (Number.isFinite(y0) && Math.abs(y0) < 1e-9) add(x0);
      if (Number.isFinite(y0) && Number.isFinite(y1) && y0 * y1 < 0) {
        let lo = x0; let hi = x1; let ylo = y0;
        for (let k = 0; k < 80; k++) { const m = (lo + hi) / 2; const ym = f(m); if (!Number.isFinite(ym)) break; if (ylo * ym <= 0) hi = m; else { lo = m; ylo = ym; } }
        const r = (lo + hi) / 2; const yr = f(r);
        if (Number.isFinite(yr) && Math.abs(yr) < 1e-6) add(r);
      }
      x0 = x1; y0 = y1;
    }
  };
  scan(-20, 20, 40_000); scan(-1000, 1000, 20_000);
  // a touching root that falls between grid nodes is not found: the check is then lenient, never too strict
  return out.sort((a, b) => a - b);
}

/** Verifies an exercise answer against its own check; 'unknown' when there is nothing to verify with. */
export function verifyExercise(x: RawLesson['exercises'][number]): 'ok' | 'wrong' | 'unknown' {
  // every accepted form must be accepted as the first one
  if (!x.a.every((a) => checkAnswer(a, [x.a[0]!]).correct)) return 'wrong';
  const c = x.check; const a0 = x.a[0]!;
  try {
    if (c?.['expr']) return equivalent(parseExpr(c['expr']), parseExpr(a0)) ? 'ok' : 'wrong';
    if (c?.['value']) { const v = evalExpr(parseExpr(c['value']), {}); const got = nums(a0); return got && got.length === 1 && close(v, got[0]!) ? 'ok' : 'wrong'; }
    if (c?.['equation']) {
      const [l, r] = c['equation'].split('=');
      if (!l || r === undefined) return 'unknown';
      const f = parseExpr(`(${l})-(${r})`); const vs = [...variables(f)];
      if (vs.length !== 1) return 'unknown';
      const v = vs[0]!; const at = (x0: number): number => evalExpr(f, { [v]: x0 });
      // every named root must satisfy the equation, and the set must be complete
      const found = realRoots(at);
      if (/^(немає|нема|коренів немає|none)/i.test(a0.trim())) return found.length ? 'wrong' : 'ok';
      const roots = nums(a0); if (!roots) return 'wrong';
      if (!roots.every((x0) => { const y = at(x0); return Number.isFinite(y) && Math.abs(y) < 1e-6; })) return 'wrong';
      return found.every((r0) => roots.some((x0) => Math.abs(x0 - r0) < 1e-4 * Math.max(1, Math.abs(r0)))) ? 'ok' : 'wrong';
    }
  } catch { return 'wrong'; }
  return 'unknown';
}

/** Texts of a lesson that are copied word for word from the source, with the copied words. */
function copied(l: RawLesson, src: Set<string>): string[] {
  const texts = [l.lead, ...l.learn, ...l.steps.flatMap((s) => [s.t, s.b, s.i ?? '']), ...l.quiz.flatMap((q) => [q.q, ...q.o, q.e]), ...l.exercises.flatMap((x) => [x.q, x.sol]), ...(l.card ? [l.card.x, ...l.card.pts] : [])];
  return texts.map((t) => copiedFragment(t, src)).filter((x): x is string => !!x);
}

function lessonId(i: number, t: string): string {
  const s = slug(t).slice(0, 48).replace(/-+$/, '');
  return `${String(i + 1).padStart(2, '0')}-${s || 'urok'}`;
}

function skeletonLesson(base: { id: string; ch: number; t: string; src: string }) {
  return {
    ...base, min: 15, lead: `Тема за джерелом: ${base.src}.`, learn: [base.t], mt: {},
    S: [
      { k: 'd', t: 'Що прочитати', b: `Відкрийте джерело: **${base.src}**. Прочитайте пункт уважно, розберіть приклади й рисунки.` },
      { k: 's', t: 'Перевірте себе', b: 'Закрийте підручник і поясніть своїми словами головне: означення, властивості, приклад. Потім розв’яжіть кілька задач до пункту.' },
    ],
  };
}

export async function buildCourse(o: BuildOptions): Promise<{ bundle: Record<string, unknown>; report: BuildReport }> {
  if (!o.source.title?.trim()) throw new MentorError('bad_request', 'Вкажіть джерело: назва підручника обов’язкова');
  const useModel = o.mode === 'full';
  if (useModel && !o.llm?.available()) throw new MentorError('unavailable', 'Модель не підключена: повний курс пише модель. Підключіть її в «Підключення» або створіть каркас курсу за змістом.');
  const ol = outline(o.doc, o.maxLessons ?? 40);
  const flat = ol.chapters.flatMap((c, ci) => c.lessons.map((l) => ({ ch: ci + 1, chapter: c.t, l })));
  if (!flat.length) throw new MentorError('bad_request', 'У джерелі не знайдено розділів для уроків');
  const title = (o.title?.trim() || o.source.title).slice(0, 120);
  const report: BuildReport = { lessons: flat.length, written: 0, skeleton: 0, exercises: 0, droppedExercises: 0, unverifiedExercises: 0, visuals: 0, copyRetries: 0, warnings: [] };
  const lessons: Record<string, unknown>[] = new Array(flat.length);
  const quiz: Record<string, unknown>[][] = flat.map(() => []);
  const exercises: Record<string, unknown>[][] = flat.map(() => []);
  const cards: Record<string, unknown>[] = [];
  const visuals: { lessonId: string; visuals: Visual[] }[] = [];
  let done = 0;
  const progress = (current: string) => o.onProgress?.({ done, total: flat.length, current, warnings: report.warnings.slice(-20) });

  const one = async (i: number): Promise<void> => {
    const { ch, chapter, l } = flat[i]!;
    const id = lessonId(i, l.t);
    const base = { id, ch, t: l.t.slice(0, 200), src: l.src.slice(0, 160) };
    if (!useModel || l.text.trim().length < 300) {
      if (useModel) report.warnings.push(`«${l.t}»: у джерелі замало тексту, лишився каркас`);
      lessons[i] = skeletonLesson(base); report.skeleton++; return;
    }
    progress(l.t);
    const src = shingles(l.text);
    let msgs = lessonMessages({ course: title, source: o.source, chapter, lesson: l });
    let raw: RawLesson | null = null;
    for (let attempt = 0; attempt < 2 && !raw; attempt++) {
      let r: { value: RawLesson } | null = null;
      try { r = await askJson(o.llm!, 'strong', msgs, parseRawLesson, { maxTokens: 6000, temperature: 0.4, ...(o.signal ? { signal: o.signal } : {}) }); }
      catch (e) { if (e instanceof MentorError && e.code === 'aborted') throw e; report.warnings.push(`«${l.t}»: ${(e as Error).message}`); break; }
      if (!r) break;
      const bad = copied(r.value, src);
      if (!bad.length) { raw = r.value; break; }
      report.copyRetries++;
      if (attempt === 0) msgs = [...msgs, { role: 'assistant', content: JSON.stringify(r.value).slice(0, 4000) }, { role: 'user', content: `Ці фрагменти збігаються з джерелом дослівно: ${bad.slice(0, 5).map((b) => `«${b}»`).join(', ')}. Перепиши весь урок своїми словами й поверни JSON за тією ж схемою.` }];
      else {
        // second time: keep only the parts that are not copied
        const v = r.value; const keep = (t: string) => !copiedFragment(t, src);
        const steps = v.steps.filter((s) => keep(s.t) && keep(s.b) && keep(s.i ?? ''));
        if (steps.length >= 2 && keep(v.lead)) raw = { ...v, steps, quiz: v.quiz.filter((q) => [q.q, q.e, ...q.o].every(keep)), exercises: v.exercises.filter((x) => keep(x.q) && keep(x.sol)), ...(v.card && [v.card.x, ...v.card.pts].every(keep) ? { card: v.card } : { card: undefined }) } as RawLesson;
        report.warnings.push(`«${l.t}»: дослівні збіги з джерелом прибрано${raw ? '' : ', лишився каркас'}`);
      }
    }
    if (!raw) { lessons[i] = skeletonLesson(base); report.skeleton++; return; }
    lessons[i] = { ...base, min: raw.min, lead: raw.lead, learn: raw.learn, mt: {}, S: raw.steps };
    report.written++;
    quiz[i] = raw.quiz.map((q) => ({ ch, ...q }));
    raw.exercises.forEach((x, k) => {
      const v = verifyExercise(x);
      if (v === 'wrong') { report.droppedExercises++; report.warnings.push(`«${l.t}»: вправу з хибною відповіддю відкинуто («${x.q.slice(0, 60)}»)`); return; }
      if (v === 'unknown') report.unverifiedExercises++;
      exercises[i]!.push({ id: `${id}-${k + 1}`, ls: id, q: x.q, a: x.a, sol: x.sol, hints: x.hints, lvl: x.lvl });
    });
    report.exercises += exercises[i]!.length;
    if (raw.card) cards.push({ id: `c-${id}`, th: 'key', t: raw.card.t.slice(0, 120), x: raw.card.x, pts: raw.card.pts, ls: id });
    if (raw.visual) {
      const vv = validateVisual(raw.visual);
      if (vv.value) { visuals.push({ lessonId: id, visuals: [vv.value] }); report.visuals++; }
      else report.warnings.push(`«${l.t}»: візуал не пройшов перевірку (${vv.errors.slice(0, 2).join('; ')})`);
    }
  };

  // a small pool: lessons are independent, the model is the bottleneck
  let next = 0;
  const worker = async () => {
    while (next < flat.length) {
      if (o.signal?.aborted) throw new MentorError('aborted', 'Створення курсу скасовано');
      const i = next++;
      await one(i);
      done++; progress(flat[i]!.l.t);
    }
  };
  await Promise.all(Array.from({ length: useModel ? CONCURRENCY : 1 }, worker));

  const ids = (lessons as { id: string }[]).map((l) => l.id);
  const chapters = ol.chapters.map((c, i) => ({ n: i + 1, t: c.t.slice(0, 200), d: c.n ? `За джерелом: ${c.n}` : '' }));
  const cite = [o.source.authors, `«${o.source.title}»`, o.source.year, o.source.publisher].filter(Boolean).join(', ');
  const source: CourseSource = {
    ...o.source,
    sha256: o.doc.sha256,
    note: o.source.note ?? (useModel
      ? 'Курс створено моделлю за цим джерелом: структуру тем узято з нього, пояснення й задачі переказано своїми словами, дослівні збіги відфільтровано.'
      : 'Каркас курсу за змістом джерела: уроки відсилають до відповідних сторінок.'),
  };
  const bundle = {
    format: 'mentor-course/1',
    // ids are cut at 40 characters: end on a whole word
    id: ((id) => (id.length >= 36 && id.includes('-') ? id.slice(0, id.lastIndexOf('-')) : id))(slug(title).slice(0, 36)) || 'course',
    course: { title, subject: title, description: `${useModel ? 'Курс за джерелом' : 'Каркас курсу за джерелом'}: ${cite}.`.slice(0, 500), source },
    guide: {
      chapters,
      lessons,
      quiz: quiz.flat(),
      themes: cards.length ? [{ id: 'key', t: 'Головне з уроків', d: 'Правила, формули й означення.' }] : [],
      cards,
      paths: [
        ...ol.chapters.map((c, i) => ({ id: `chapter-${i + 1}`, t: c.t.slice(0, 120), d: c.n && c.lessons[0] ? `За джерелом: ${c.lessons[0].src.split(',')[0]}` : 'За порядком джерела', ids: flat.map((f, k) => (f.ch === i + 1 ? ids[k]! : '')).filter(Boolean) })),
        { id: 'full', t: 'Увесь курс', d: 'Усі уроки за порядком джерела.', ids },
      ],
      problems: [],
      exercises: exercises.flat(),
    },
    graph: {
      quizLesson: quiz.flatMap((q, i) => q.map(() => ids[i]!)),
      // the source order is the learning order: each lesson builds on the previous one
      prereqs: Object.fromEntries(ids.map((id, i) => [id, i ? [ids[i - 1]!] : []])),
    },
    visuals,
  };
  return { bundle, report };
}
