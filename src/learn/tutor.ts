import { randomUUID } from 'node:crypto';
import type { Exercise, Guide, Lesson } from '../content/guide.js';
import { checkAnswer } from './answer.js';
import { closure, stripMd } from '../content/guide.js';
import type { Retriever } from '../services/retriever.js';
import { MentorError, errMessage } from '../util/errors.js';
import {
  KNOWN, PRIOR, applyEvidence, conceptOf, dueReviews, effectiveP, isKnown, isSettled, nextProbe, propagate, statusOf,
  type Graph, type LearnerState,
} from './learner.js';
import { makePlan, resolveGoal, type Goal, type Plan } from './planner.js';
import { grade } from './grading.js';
import { askJson, type Llm } from './llm.js';
import {
  askMessages, explainMessages, genQuestionMessages, problemMessages, validateGenQuestion, validateProblem, type Source,
} from './prompts.js';
import type { Store } from './store.js';

export type Phase = 'measure' | 'plan' | 'teach' | 'practice' | 'review' | 'done';
export type StartGoal = Goal | { type: 'review' };

export interface QuestionPublic { id: string; lessonId: string; lessonTitle: string; kind: 'mc' | 'recall' | 'exercise'; prompt: string; options?: string[]; source: 'guide' | 'model' | 'bullet' | 'exercise' }
interface QuestionPrivate extends QuestionPublic { answerIdx?: number; accepted?: string[]; explanation: string; reference: string; rubric: string[]; quizIdx?: number }

export interface Summary {
  lessons: { id: string; title: string; before: number; after: number; status: string }[];
  weak: { id: string; title: string }[];
  due: { id: string; title: string; dueAt: string }[];
  next: { id: string; title: string; reason: string }[];
  mode: 'model' | 'offline';
}

export type Turn =
  | { type: 'probe' | 'check' | 'review'; q: QuestionPublic; n: number; of: number; repair?: boolean }
  | { type: 'plan'; plan: Plan; known: { id: string; title: string }[] }
  | { type: 'predict'; lessonId: string; title: string; prompt: string; n: number; of: number }
  | { type: 'explain'; lessonId: string; title: string; beat: number; beats: number; markdown: string; n: number; of: number; canRetry: boolean; /** Lesson steps covered by this beat: [from, to). */ steps: [number, number] }
  | { type: 'practice'; index: number; of: number; prompt: string; hints: number; maxHints: number; lessons: { id: string; title: string }[]; /** An exercise with one exact answer. */ exact: boolean }
  | { type: 'summary'; summary: Summary }
  | { type: 'info'; text: string };

export interface Feedback { kind: 'correct' | 'partial' | 'wrong' | 'hint' | 'info'; score: number; text: string; explanation?: string; missing?: string[]; mode?: 'model' | 'offline' }
export interface Input { choice?: number; text?: string; ack?: 'ok' | 'unclear' | 'skip'; hint?: boolean; dontKnow?: boolean }

/** `accepted` set: an exercise with a known answer (exact check); otherwise an open task graded by rubric. */
interface PracticeItem { prompt: string; rubric: string[]; hints: string[]; lessons: string[]; reference: string; symptom: string; accepted?: string[]; solution?: string }

export interface SessionState {
  id: string; createdAt: string; title: string; goal: StartGoal; goalLessons: string[]; phase: Phase;
  plan?: Plan;
  probes: { done: number; budget: number };
  teach: { idx: number; beat: number; unclear: number; prediction?: string; repaired: boolean };
  practice: { items: PracticeItem[]; idx: number; hints: number; wanted: number; pick: number[] };
  review: { queue: string[]; idx: number };
  used: number[]; usedPrompts: string[];
  q?: QuestionPrivate;
  turn: Turn;
  startP: Record<string, number>;
  weak: string[];
  mode: 'model' | 'offline';
}

export interface TutorDeps {
  guide: Guide; retriever: Retriever; llm?: Llm; store: Store; now?: () => Date;
}
export interface StepResult { feedback?: Feedback; turn: Turn; notice?: string; sessionId: string; phase: Phase }

type Emit = (delta: string) => void;

export class Tutor {
  private readonly g: Guide;
  private readonly r: Retriever;
  private readonly llm: Llm | undefined;
  private readonly store: Store;
  private readonly now: () => Date;
  private readonly graph: Graph;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(d: TutorDeps) {
    this.g = d.guide; this.r = d.retriever; this.llm = d.llm; this.store = d.store; this.now = d.now ?? (() => new Date());
    this.graph = { prereqs: d.guide.prereqs, order: d.guide.order };
  }

  /** Усі змінні операції виконуються по черзі: один користувач, спільний стан учня. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private modelOn(): boolean { return !!this.llm && this.llm.available(); }
  private title(id: string): string { return this.g.byId.get(id)?.t ?? id; }

  /* ───────────── старт ───────────── */

  start(goal: StartGoal, o: { skipProbe?: boolean } = {}, emit?: Emit): Promise<StepResult> {
    return this.serial(async () => {
      const learner = this.store.loadLearner();
      const now = this.now();
      const notices: string[] = [];
      const id = randomUUID();
      const base: SessionState = {
        id, createdAt: now.toISOString(), title: '', goal, goalLessons: [], phase: 'measure',
        probes: { done: 0, budget: 0 }, teach: { idx: 0, beat: 0, unclear: 0, repaired: false },
        practice: { items: [], idx: 0, hints: 0, wanted: 2, pick: [] }, review: { queue: [], idx: 0 },
        used: [], usedPrompts: [], turn: { type: 'info', text: '' }, startP: {}, weak: [], mode: this.modelOn() ? 'model' : 'offline',
      };
      let s = base;

      if (goal.type === 'review') {
        const queue = dueReviews(learner, now).slice(0, 6);
        if (queue.length === 0) throw new MentorError('bad_request', 'Повторень на сьогодні немає: жоден урок ще не «дозрів». Оберіть мету, щоб вчитись далі.');
        s.title = 'Повторення'; s.phase = 'review'; s.review = { queue, idx: 0 };
        s.goalLessons = queue;
        for (const l of queue) s.startP[l] = effectiveP(conceptOf(learner, l), now);
        s = await this.nextReview(s, learner, notices);
      } else {
        const lessons = await resolveGoal(this.g, this.r, goal).catch((e) => { throw new MentorError('bad_request', errMessage(e)); });
        if (lessons.length === 0) throw new MentorError('bad_request', 'За цим запитом нічого не знайдено в курсі. Спробуйте інші слова або оберіть урок зі списку.');
        s.goalLessons = lessons;
        s.title = this.goalTitle(goal, lessons);
        const need = closure(this.g, lessons);
        for (const l of need) s.startP[l] = effectiveP(conceptOf(learner, l), now);
        const candidates = need.filter((l) => !isSettled(conceptOf(learner, l), now));
        s.probes.budget = o.skipProbe ? 0 : Math.min(5, candidates.length);
        if (s.probes.budget > 0) {
          s = await this.nextProbeTurn(s, learner, notices);
        } else s = this.toPlan(s, learner);
      }
      this.persist(s, learner);
      void emit;
      return this.result(s, undefined, notices);
    });
  }

  private goalTitle(goal: Goal, lessons: string[]): string {
    if (goal.type === 'lesson') return this.title(goal.id);
    if (goal.type === 'path') return this.g.paths.find((p) => p.id === goal.id)?.t ?? goal.id;
    if (goal.type === 'problem') return this.g.problems[goal.index]?.symptom ?? 'Проблема';
    return goal.text.slice(0, 60) || lessons.map((l) => this.title(l)).join(', ');
  }

  /* ───────────── крок ───────────── */

  advance(id: string, input: Input, emit?: Emit): Promise<StepResult> {
    return this.serial(async () => {
      const s = this.store.loadSession(id);
      if (!s) throw new MentorError('not_found', 'Сесію не знайдено');
      const learner = this.store.loadLearner();
      const notices: string[] = [];
      let feedback: Feedback | undefined;
      let next: SessionState = s;
      const t = s.turn;
      switch (t.type) {
        case 'probe': {
          const r = await this.answerQuestion(s, learner, input, 'probe', notices);
          feedback = r.feedback;
          s.probes.done++;
          const need = closure(this.g, s.goalLessons);
          const left = need.filter((l) => !isSettled(conceptOf(learner, l), this.now()));
          next = s.probes.done < s.probes.budget && left.length > 0 ? await this.nextProbeTurn(s, learner, notices) : this.toPlan(s, learner);
          break;
        }
        case 'plan': {
          if (input.ack === 'skip') { next = await this.toPractice(s, learner, notices); break; }
          next = await this.beginLesson(s, learner, 0, notices);
          break;
        }
        case 'predict': {
          if (input.text && input.ack !== 'skip') s.teach.prediction = input.text.slice(0, 800);
          next = await this.explainBeat(s, learner, 0, 0, notices, emit);
          break;
        }
        case 'explain': {
          if (input.ack === 'unclear') {
            if (s.teach.unclear >= 2) {
              feedback = { kind: 'info', score: 0, text: 'Це вже третє уточнення. Поставте конкретне питання у вкладці «Запитати» або перейдіть до перевірки: вона покаже, що саме неясно.' };
              next = s;
              break;
            }
            s.teach.unclear++;
            next = await this.explainBeat(s, learner, t.beat, s.teach.unclear, notices, emit, input.text);
          } else if (t.beat + 1 < t.beats) {
            s.teach.unclear = 0;
            next = await this.explainBeat(s, learner, t.beat + 1, 0, notices, emit);
          } else {
            next = await this.startCheck(s, learner, notices);
          }
          break;
        }
        case 'check': {
          const lessonId = s.q!.lessonId;
          const r = await this.answerQuestion(s, learner, input, 'check', notices);
          feedback = r.feedback;
          if (r.score >= 0.6 || s.teach.repaired) {
            if (r.score < 0.6 && !s.weak.includes(lessonId)) s.weak.push(lessonId);
            next = await this.afterLesson(s, learner, notices);
          } else {
            s.teach.repaired = true;
            feedback = { ...feedback, text: feedback.text + '\n\n' + this.repairHint(s, lessonId, r.chosen) };
            next = await this.startCheck(s, learner, notices, true);
          }
          break;
        }
        case 'review': {
          const r = await this.answerQuestion(s, learner, input, 'check', notices);
          feedback = r.feedback;
          s.review.idx++;
          next = await this.nextReview(s, learner, notices);
          break;
        }
        case 'practice': {
          const r = await this.practiceStep(s, learner, input, notices);
          feedback = r.feedback;
          next = r.advance ? await this.afterPractice(s, learner, notices) : s;
          break;
        }
        case 'summary':
        case 'info':
          next = s;
          break;
      }
      this.persist(next, learner);
      return this.result(next, feedback, notices);
    });
  }

  current(id: string): StepResult | undefined {
    const s = this.store.loadSession(id);
    return s ? this.result(s, undefined, []) : undefined;
  }

  private result(s: SessionState, feedback: Feedback | undefined, notices: string[]): StepResult {
    const out: StepResult = { turn: s.turn, sessionId: s.id, phase: s.phase };
    if (feedback) out.feedback = feedback;
    if (notices.length) out.notice = [...new Set(notices)].join(' ');
    return out;
  }

  private persist(s: SessionState, learner: LearnerState): void {
    this.store.saveSession(s);
    this.store.saveLearner(learner);
  }

  /* ───────────── діагностика ───────────── */

  private async nextProbeTurn(s: SessionState, learner: LearnerState, notices: string[]): Promise<SessionState> {
    const need = closure(this.g, s.goalLessons);
    const pick = nextProbe(need, learner, this.graph, this.now());
    if (!pick) return this.toPlan(s, learner);
    const q = await this.makeQuestion(s, learner, pick, notices);
    s.q = q; s.phase = 'measure';
    s.turn = { type: 'probe', q: pub(q), n: s.probes.done + 1, of: s.probes.budget };
    return s;
  }

  private toPlan(s: SessionState, learner: LearnerState): SessionState {
    const plan = makePlan(this.g, learner, s.goal as Goal, s.goalLessons, this.now());
    s.plan = plan; s.phase = 'plan'; delete s.q;
    s.turn = { type: 'plan', plan, known: plan.known.map((id) => ({ id, title: this.title(id) })) };
    return s;
  }

  /* ───────────── навчання ───────────── */

  private async beginLesson(s: SessionState, learner: LearnerState, idx: number, notices: string[]): Promise<SessionState> {
    const steps = s.plan?.steps ?? [];
    if (idx >= steps.length) return this.toPractice(s, learner, notices);
    s.phase = 'teach';
    s.teach = { idx, beat: 0, unclear: 0, repaired: false };
    const step = steps[idx]!;
    const lesson = this.g.byId.get(step.lessonId)!;
    const first = lesson.S[0];
    s.turn = {
      type: 'predict', lessonId: lesson.id, title: lesson.t, n: idx + 1, of: steps.length,
      prompt: `Перш ніж пояснювати: ${first ? first.t : lesson.t}.\n\nЯк би ви підійшли до цього? Назвіть 2–3 гіпотези або кроки. Можна коротко чи пропустити: потім порівняємо з поясненням.`,
    };
    void learner; void notices;
    return s;
  }

  private beatsOf(l: Lesson): Lesson['S'][] {
    const size = Math.max(1, Math.ceil(l.S.length / 3));
    const out: Lesson['S'][] = [];
    for (let i = 0; i < l.S.length; i += size) out.push(l.S.slice(i, i + size));
    return out;
  }

  private beatMaterial(steps: Lesson['S']): string {
    return steps.map((st) => `### ${st.t}\n${stripMd(st.b)}${st.i ? `\nДодатково: ${stripMd(st.i)}` : ''}`).join('\n\n');
  }

  private async explainBeat(s: SessionState, learner: LearnerState, beat: number, attempt: number, notices: string[], emit?: Emit, unclear?: string): Promise<SessionState> {
    const step = s.plan!.steps[s.teach.idx]!;
    const lesson = this.g.byId.get(step.lessonId)!;
    const beats = this.beatsOf(lesson);
    const material = this.beatMaterial(beats[beat] ?? []);
    s.teach.beat = beat;
    let markdown = '';
    if (this.modelOn()) {
      try {
        const extra = (await this.r.search(stripMd(beats[beat]?.[0]?.t ?? lesson.t), { k: 3, kinds: ['card'], lessonId: lesson.id }))
          .filter((h) => h.doc.lessonId === lesson.id).slice(0, 2).map((h) => `- ${h.doc.title}: ${h.doc.text.slice(0, 350)}`).join('\n');
        const res = await this.llm!.run('strong', explainMessages({
          subject: this.g.course.subject, lesson, beat, beats: beats.length, material, extra,
          ...(s.teach.prediction && beat === 0 ? { prediction: s.teach.prediction } : {}),
          ...(unclear ? { unclear } : {}), attempt,
        }), { ...(emit ? { onDelta: emit } : {}), maxTokens: 800 });
        markdown = res.text.trim();
        if (!markdown) throw new MentorError('protocol', 'модель повернула порожню відповідь');
      } catch (e) {
        if (e instanceof MentorError && e.code === 'aborted') throw e;
        notices.push(`Модель недоступна (${errMessage(e)}); показую матеріал уроку без переказу.`);
        s.mode = 'offline';
        markdown = '';
      }
    }
    if (!markdown) {
      markdown = attempt > 0 ? this.offlineAlt(lesson, beat) : material;
    }
    const from = beats.slice(0, beat).reduce((a, b) => a + b.length, 0);
    s.turn = { type: 'explain', lessonId: lesson.id, title: lesson.t, beat, beats: beats.length, markdown, n: s.teach.idx + 1, of: s.plan!.steps.length, canRetry: attempt < 2, steps: [from, from + (beats[beat]?.length ?? 0)] };
    void learner;
    return s;
  }

  /** Без моделі «інше пояснення» — додаткові деталі кроків та картки довідника цього уроку. */
  private offlineAlt(l: Lesson, beat: number): string {
    const steps = this.beatsOf(l)[beat] ?? [];
    const extras = steps.filter((x) => x.i).map((x) => `**${x.t}.** ${stripMd(x.i!)}`);
    const cards = this.g.cards.filter((c) => c.ls === l.id).slice(0, 2).map((c) => `**${c.t}.** ${stripMd(c.x)}${c.pts.length ? '\n' + c.pts.map((p) => `- ${p}`).join('\n') : ''}`);
    const all = [...extras, ...cards];
    return all.length ? all.join('\n\n') : this.beatMaterial(steps);
  }

  private async startCheck(s: SessionState, learner: LearnerState, notices: string[], repair = false): Promise<SessionState> {
    const lessonId = s.plan!.steps[s.teach.idx]!.lessonId;
    const q = await this.makeQuestion(s, learner, lessonId, notices);
    s.q = q;
    s.turn = { type: 'check', q: pub(q), n: s.teach.idx + 1, of: s.plan!.steps.length, ...(repair ? { repair: true } : {}) };
    return s;
  }

  private repairHint(s: SessionState, lessonId: string, chosen: string | undefined): string {
    const lesson = this.g.byId.get(lessonId)!;
    const query = `${s.q?.prompt ?? ''} ${chosen ?? ''}`;
    const hits = this.r.docs.filter((d) => d.lessonId === lessonId && d.kind === 'step');
    let best = hits[0];
    let bestScore = -1;
    const qt = new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3));
    for (const d of hits) {
      let sc = 0;
      for (const w of d.text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (qt.has(w)) sc++;
      if (sc > bestScore) { bestScore = sc; best = d; }
    }
    const frag = best ? `Перечитайте фрагмент «${best.title.replace(/^.*?: /, '')}» уроку «${lesson.t}»:\n${best.text.slice(0, 420)}${best.text.length > 420 ? '…' : ''}` : `Перечитайте урок «${lesson.t}».`;
    return `${frag}\n\nСпробуємо ще раз іншим питанням.`;
  }

  private async afterLesson(s: SessionState, learner: LearnerState, notices: string[]): Promise<SessionState> {
    return this.beginLesson(s, learner, s.teach.idx + 1, notices);
  }

  /* ───────────── практика ───────────── */

  private async toPractice(s: SessionState, learner: LearnerState, notices: string[]): Promise<SessionState> {
    s.phase = 'practice'; delete s.q;
    const taught = new Set([...(s.plan?.steps.map((x) => x.lessonId) ?? []), ...s.goalLessons]);
    // courses with exercises practise on them: exact answers, graded without a model
    const exercises = this.pickExercises(learner, [...taught].reverse(), s.usedPrompts, 3, true);
    if (exercises.length) {
      s.practice = { items: exercises.map((x) => this.exerciseItem(x)), idx: 0, hints: 0, wanted: exercises.length, pick: [] };
      s.turn = this.practiceTurn(s, s.practice.items[0]!);
      return s;
    }
    const scored = this.g.problems.map((p, i) => ({ i, n: p.lessons.filter((l) => taught.has(l)).length }));
    let pick = scored.filter((x) => x.n > 0).sort((a, b) => b.n - a.n || a.i - b.i).slice(0, 2).map((x) => x.i);
    if (pick.length === 0) pick = this.g.problems.length ? [0] : [];
    if (pick.length === 0) return this.toSummary(s, learner);
    s.practice = { items: [], idx: 0, hints: 0, wanted: pick.length, pick };
    const item = await this.ensurePracticeItem(s, notices);
    s.turn = this.practiceTurn(s, item);
    return s;
  }

  private async ensurePracticeItem(s: SessionState, notices: string[]): Promise<PracticeItem> {
    const have = s.practice.items[s.practice.idx];
    if (have) return have;
    const prob = this.g.problems[s.practice.pick[s.practice.idx] ?? 0] ?? this.g.problems[0]!;
    const lessons = prob.lessons.filter((l) => this.g.byId.has(l)).slice(0, 3);
    let item: PracticeItem | undefined;
    if (this.modelOn()) {
      try {
        const r = await askJson(this.llm!, 'strong', problemMessages(this.g.course.subject, prob.symptom, lessons.map((l) => this.g.byId.get(l)!)), validateProblem, { maxTokens: 900 });
        if (r) item = { prompt: r.value.prompt, rubric: r.value.rubric, hints: r.value.hints, lessons, symptom: prob.symptom, reference: this.referenceOf(lessons) };
      } catch (e) {
        if (e instanceof MentorError && e.code === 'aborted') throw e;
        notices.push(`Модель недоступна (${errMessage(e)}); задача складена з матеріалу курсу.`);
        s.mode = 'offline';
      }
    }
    if (!item) item = this.offlineProblem(prob.symptom, lessons);
    s.practice.items[s.practice.idx] = item;
    return item;
  }

  /** Unused exercises of the given lessons, unseen first, then by level. */
  private pickExercises(learner: LearnerState, lessonIds: string[], used: string[], n: number, hardFirst = false): Exercise[] {
    const set = new Set(lessonIds);
    const seen = new Set(learner.attempts.map((a) => a.qid));
    const pool = this.g.exercises.filter((x) => set.has(x.ls) && !used.includes(`ex:${x.id}`));
    const rank = (x: Exercise): number => (seen.has(`ex:${x.id}`) || seen.has(`practice:ex:${x.id}`) ? 100 : 0) + (hardFirst ? -x.lvl : x.lvl);
    return [...pool].sort((a, b) => rank(a) - rank(b) || lessonIds.indexOf(a.ls) - lessonIds.indexOf(b.ls)).slice(0, n);
  }

  private exerciseItem(x: Exercise): PracticeItem {
    return { prompt: x.q, rubric: [], hints: x.hints, lessons: [x.ls], reference: x.sol, symptom: `ex:${x.id}`, accepted: x.a, solution: x.sol };
  }

  private referenceOf(ids: string[]): string {
    return ids.map((id) => { const l = this.g.byId.get(id)!; return `${l.t}: ${stripMd(l.lead)} ${l.learn.join('; ')}`; }).join('\n');
  }

  private offlineProblem(symptom: string, lessons: string[]): PracticeItem {
    const ls = lessons.map((id) => this.g.byId.get(id)!);
    const rubric = ls.flatMap((l) => l.learn.slice(0, 2));
    return {
      symptom, lessons, rubric, reference: this.referenceOf(lessons),
      prompt: `Ситуація: «${symptom}».\n\nРозберіть її крок за кроком: що тут відбувається, які поняття й правила з уроків застосуєте і в якому порядку. Пишіть конкретно, з прикладом.`,
      hints: [`Подумайте про теми: ${ls.map((l) => l.t).join(', ')}.`, `Почніть з: ${ls[0]?.learn[0] ?? ls[0]?.t ?? ''}.`, `Каркас відповіді: ${rubric.slice(0, 3).join(' → ')}.`],
    };
  }

  private async practiceStep(s: SessionState, learner: LearnerState, input: Input, notices: string[]): Promise<{ feedback: Feedback; advance: boolean }> {
    const item = await this.ensurePracticeItem(s, notices);
    if (input.hint) {
      if (s.practice.hints >= item.hints.length) return { feedback: { kind: 'info', score: 0, text: 'Підказки закінчились. Напишіть свою найкращу відповідь: часткова теж зарахується.' }, advance: false };
      const h = item.hints[s.practice.hints]!;
      s.practice.hints++;
      s.turn = this.practiceTurn(s, item);
      return { feedback: { kind: 'hint', score: 0, text: `Підказка ${s.practice.hints}/${item.hints.length}: ${h}` }, advance: false };
    }
    const text = (input.text ?? '').trim();
    if (!text && !input.dontKnow) return { feedback: { kind: 'info', score: 0, text: 'Напишіть відповідь або попросіть підказку.' }, advance: false };
    if (item.accepted) return { feedback: this.gradeExerciseItem(s, learner, item, text), advance: true };
    const g = text ? await grade(this.modelOn() ? this.llm : undefined, { subject: this.g.course.subject, question: item.prompt, reference: item.reference, rubric: item.rubric, answer: text }) : undefined;
    if (g?.notice) { notices.push(g.notice); s.mode = 'offline'; }
    const raw = g ? g.result.score : 0;
    const score = Math.max(0, raw - 0.12 * s.practice.hints);
    const now = this.now();
    for (const id of item.lessons) applyEvidence(learner, id, score, { guess: 0.1, kind: 'practice', qid: `practice:${item.symptom}`, now });
    const verdict = score >= 0.75 ? 'correct' : score >= 0.35 ? 'partial' : 'wrong';
    const fb: Feedback = {
      kind: verdict, score, mode: g?.mode ?? 'offline',
      text: (g?.result.feedback || (text ? '' : 'Відповідь пропущено.')) + (s.practice.hints ? ` (підказок використано: ${s.practice.hints}, оцінку знижено)` : ''),
      explanation: `Що мала містити сильна відповідь:\n${item.rubric.map((r) => '• ' + stripMd(r)).join('\n')}`,
      ...(g?.result.missing.length ? { missing: g.result.missing } : {}),
    };
    if (g?.result.misconception) fb.text += `\n\nМожливе хибне уявлення: ${g.result.misconception}`;
    return { feedback: fb, advance: true };
  }

  private gradeExerciseItem(s: SessionState, learner: LearnerState, item: PracticeItem, text: string): Feedback {
    const c = text ? checkAnswer(text, item.accepted!) : undefined;
    const ok = !!c?.correct;
    const score = ok ? Math.max(0, 1 - 0.15 * s.practice.hints) : 0;
    applyEvidence(learner, item.lessons[0]!, score, { guess: 0.02, kind: 'practice', qid: `practice:${item.symptom}`, now: this.now() });
    const right = item.accepted![0]!;
    return {
      kind: ok ? (score >= 0.75 ? 'correct' : 'partial') : 'wrong', score,
      text: (ok ? 'Правильно.' : c?.reason === 'not-simplified' ? `Вираз рівносильний, але не спрощений. Очікувалось: ${right}.` : text ? `Не так. Правильна відповідь: ${right}.` : `Відповідь: ${right}.`) + (ok && s.practice.hints ? ` (підказок використано: ${s.practice.hints}, оцінку знижено)` : ''),
      explanation: `Розв’язання:\n${item.solution ?? ''}`,
    };
  }

  private practiceTurn(s: SessionState, item: PracticeItem): Turn {
    return { type: 'practice', index: s.practice.idx + 1, of: s.practice.wanted, prompt: item.prompt, hints: s.practice.hints, maxHints: item.hints.length, lessons: item.lessons.map((id) => ({ id, title: this.title(id) })), exact: !!item.accepted };
  }

  private async afterPractice(s: SessionState, learner: LearnerState, notices: string[]): Promise<SessionState> {
    s.practice.idx++; s.practice.hints = 0;
    if (s.practice.idx >= s.practice.wanted) return this.toSummary(s, learner);
    const item = await this.ensurePracticeItem(s, notices);
    s.turn = this.practiceTurn(s, item);
    return s;
  }

  /* ───────────── повторення ───────────── */

  private async nextReview(s: SessionState, learner: LearnerState, notices: string[]): Promise<SessionState> {
    if (s.review.idx >= s.review.queue.length) return this.toSummary(s, learner);
    const id = s.review.queue[s.review.idx]!;
    const q = await this.makeQuestion(s, learner, id, notices);
    s.q = q;
    s.turn = { type: 'review', q: pub(q), n: s.review.idx + 1, of: s.review.queue.length };
    return s;
  }

  /* ───────────── підсумок ───────────── */

  private toSummary(s: SessionState, learner: LearnerState): SessionState {
    const now = this.now();
    const ids = Object.keys(s.startP);
    const lessons = ids.map((id) => { const p = effectiveP(conceptOf(learner, id), now); return { id, title: this.title(id), before: round2(s.startP[id] ?? PRIOR), after: round2(p), status: statusOf(p) }; })
      .sort((a, b) => (this.g.order.get(a.id) ?? 0) - (this.g.order.get(b.id) ?? 0));
    const weak = [...new Set([...s.weak, ...lessons.filter((l) => l.after < 0.5 && (conceptOf(learner, l.id).n > 0)).map((l) => l.id)])].map((id) => ({ id, title: this.title(id) }));
    const due = Object.entries(learner.concepts).filter(([, c]) => c.n > 0 && c.dueAt).sort((a, b) => Date.parse(a[1].dueAt!) - Date.parse(b[1].dueAt!)).slice(0, 5).map(([id, c]) => ({ id, title: this.title(id), dueAt: c.dueAt! }));
    const next = this.g.lessons
      .filter((l) => !isKnown(conceptOf(learner, l.id), now) && (this.g.prereqs.get(l.id) ?? []).every((p) => isKnown(conceptOf(learner, p), now)))
      .slice(0, 3).map((l) => ({ id: l.id, title: l.t, reason: 'передумови вже відомі' }));
    s.phase = 'done'; delete s.q;
    s.turn = { type: 'summary', summary: { lessons, weak, due, next, mode: s.mode } };
    return s;
  }

  /* ───────────── питання й відповіді ───────────── */

  private async makeQuestion(s: SessionState, learner: LearnerState, lessonId: string, notices: string[]): Promise<QuestionPrivate> {
    const lesson = this.g.byId.get(lessonId)!;
    const seen = new Set(learner.attempts.map((a) => a.qid));
    const pool = this.g.quiz.filter((q) => q.lesson === lessonId && !s.used.includes(q.idx));
    const fresh = pool.filter((q) => !seen.has(`quiz:${q.idx}`));
    const pick = fresh[0] ?? pool[0];
    if (pick) {
      s.used.push(pick.idx);
      const perm = shuffle(pick.o.map((_, i) => i), seeded(`${s.id}:${pick.idx}`));
      return { id: `quiz:${pick.idx}`, lessonId, lessonTitle: lesson.t, kind: 'mc', prompt: stripMd(pick.q), options: perm.map((i) => pick.o[i]!), answerIdx: perm.indexOf(pick.a), explanation: stripMd(pick.e), reference: stripMd(pick.e), rubric: [], quizIdx: pick.idx, source: 'guide' };
    }
    const ex = this.pickExercises(learner, [lessonId], s.usedPrompts, 1)[0];
    if (ex) {
      s.usedPrompts.push(`ex:${ex.id}`);
      return { id: `ex:${ex.id}`, lessonId, lessonTitle: lesson.t, kind: 'exercise', prompt: ex.q, accepted: ex.a, explanation: ex.sol, reference: ex.sol, rubric: [], source: 'exercise' };
    }
    if (this.modelOn()) {
      try {
        const r = await askJson(this.llm!, 'cheap', genQuestionMessages(this.g.course.subject, lesson, s.usedPrompts.slice(-4)), validateGenQuestion, { temperature: 0.4, maxTokens: 600 });
        if (r) {
          s.usedPrompts.push(r.value.question);
          return { id: `gen:${lessonId}:${s.usedPrompts.length}`, lessonId, lessonTitle: lesson.t, kind: 'mc', prompt: r.value.question, options: r.value.options, answerIdx: r.value.answer, explanation: r.value.explanation, reference: r.value.explanation, rubric: [], source: 'model' };
        }
      } catch (e) {
        if (e instanceof MentorError && e.code === 'aborted') throw e;
        notices.push(`Модель недоступна для генерації питань (${errMessage(e)}); використано питання з матеріалу уроку.`);
        s.mode = 'offline';
      }
    }
    const bullets = lesson.learn.filter((b) => !s.usedPrompts.includes(b));
    const bullet = bullets[0] ?? lesson.learn[0] ?? lesson.t;
    s.usedPrompts.push(bullet);
    const ref = this.r.docs.filter((d) => d.lessonId === lessonId && (d.kind === 'step' || d.kind === 'card'));
    const refText = (await this.r.search(bullet, { k: 6, kinds: ['step', 'card'] })).filter((h) => h.doc.lessonId === lessonId).slice(0, 2).map((h) => h.doc.text).join('\n') || ref.slice(0, 2).map((d) => d.text).join('\n');
    return { id: `bullet:${lessonId}:${lesson.learn.indexOf(bullet)}`, lessonId, lessonTitle: lesson.t, kind: 'recall', prompt: `Поясніть своїми словами: «${stripMd(bullet)}». Наведіть один приклад.`, explanation: refText, reference: refText, rubric: [stripMd(bullet)], source: 'bullet' };
  }

  private async answerQuestion(s: SessionState, learner: LearnerState, input: Input, kind: 'probe' | 'check', notices: string[]): Promise<{ feedback: Feedback; score: number; chosen?: string }> {
    const q = s.q;
    if (!q) throw new MentorError('bad_request', 'Немає активного питання');
    const now = this.now();
    let score = 0; let guess = 0.1; let fb: Feedback; let chosen: string | undefined;
    if (q.kind === 'mc') {
      const n = q.options!.length;
      guess = 1 / n;
      if (input.dontKnow) { score = 0; guess = 0.05; chosen = undefined; }
      else {
        if (typeof input.choice !== 'number' || !Number.isInteger(input.choice) || input.choice < 0 || input.choice >= n) throw new MentorError('bad_request', 'Оберіть один із варіантів відповіді');
        chosen = q.options![input.choice];
        score = input.choice === q.answerIdx ? 1 : 0;
      }
      const right = q.options![q.answerIdx!]!;
      fb = score === 1
        ? { kind: 'correct', score, text: 'Правильно.', explanation: q.explanation }
        : { kind: 'wrong', score, text: input.dontKnow ? `Правильна відповідь: «${right}».` : `Не зовсім. Правильна відповідь: «${right}».`, explanation: q.explanation };
    } else if (q.kind === 'exercise') {
      const text = (input.text ?? '').trim();
      const right = q.accepted![0]!;
      guess = 0.02;
      if (input.dontKnow || !text) { score = 0; fb = { kind: 'wrong', score, text: `Відповідь: ${right}.`, explanation: q.explanation }; }
      else {
        const c = checkAnswer(text, q.accepted!);
        score = c.correct ? 1 : 0;
        fb = score === 1 ? { kind: 'correct', score, text: 'Правильно.', explanation: q.explanation } : { kind: c.reason === 'not-simplified' ? 'partial' : 'wrong', score: c.reason === 'not-simplified' ? 0.4 : 0, text: c.reason === 'not-simplified' ? `Вираз рівносильний, але не спрощений. Очікувалось: ${right}.` : `Не так. Правильна відповідь: ${right}.`, explanation: q.explanation };
        if (c.reason === 'not-simplified') score = 0.4;
      }
    } else {
      const text = (input.text ?? '').trim();
      if (input.dontKnow || !text) { score = 0; guess = 0.05; fb = { kind: 'wrong', score, text: 'Нічого страшного: розберемо далі.', explanation: q.reference }; }
      else {
        const g = await grade(this.modelOn() ? this.llm : undefined, { subject: this.g.course.subject, question: q.prompt, reference: q.reference, rubric: q.rubric, answer: text });
        if (g.notice) { notices.push(g.notice); s.mode = 'offline'; }
        score = g.result.score;
        fb = { kind: g.result.verdict, score, mode: g.mode, text: g.result.feedback || (score >= 0.75 ? 'Добре.' : 'Є що доповнити.'), explanation: q.reference, ...(g.result.missing.length ? { missing: g.result.missing } : {}) };
        if (g.mode === 'offline') fb.text += ' (наближена офлайн-оцінка за збігом понять)';
        if (g.result.misconception) fb.text += `\n\nМожливе хибне уявлення: ${g.result.misconception}`;
      }
    }
    applyEvidence(learner, q.lessonId, score, { guess, kind, qid: q.id, now });
    if (kind === 'probe') propagate(learner, this.graph, q.lessonId, score, now);
    return { feedback: fb, score, ...(chosen !== undefined ? { chosen } : {}) };
  }

  /* ───────────── допоміжні публічні ───────────── */

  async ask(question: string, o: { lessonId?: string; onDelta?: Emit; signal?: AbortSignal } = {}): Promise<{ answer: string; sources: Source[]; mode: 'model' | 'offline'; notice?: string }> {
    const hits = await this.r.search(question, { k: 5, ...(o.lessonId ? { lessonId: o.lessonId } : {}), ...(o.signal ? { signal: o.signal } : {}) });
    const sources: Source[] = hits.map((h, i) => ({ n: i + 1, title: h.doc.title, lessonId: h.doc.lessonId, kind: h.doc.kind, text: h.doc.text.slice(0, 900) }));
    if (sources.length === 0) return { answer: 'У курсі немає матеріалу на це питання. Спробуйте переформулювати його іншими словами.', sources, mode: this.modelOn() ? 'model' : 'offline' };
    if (this.modelOn()) {
      try {
        const res = await this.llm!.run('strong', askMessages(this.g.course.subject, question, sources, o.lessonId ? this.title(o.lessonId) : undefined), { ...(o.onDelta ? { onDelta: o.onDelta } : {}), maxTokens: 700, ...(o.signal ? { signal: o.signal } : {}) });
        if (res.text.trim()) return { answer: res.text.trim(), sources, mode: 'model' };
      } catch (e) {
        if (e instanceof MentorError && e.code === 'aborted') throw e;
        return { answer: this.excerptAnswer(sources), sources, mode: 'offline', notice: `Модель недоступна (${errMessage(e)}); показано знайдені уривки.` };
      }
    }
    return { answer: this.excerptAnswer(sources), sources, mode: 'offline' };
  }

  private excerptAnswer(sources: Source[]): string {
    return 'Найближче в курсі:\n\n' + sources.slice(0, 3).map((s) => `**[${s.n}] ${s.title}**\n${s.text.slice(0, 380)}${s.text.length > 380 ? '…' : ''}`).join('\n\n');
  }

  progress(): { lessons: { id: string; title: string; ch: number; p: number; status: string; n: number; dueAt?: string; inferred: boolean }[]; known: number; due: number } {
    const learner = this.store.loadLearner();
    const now = this.now();
    const lessons = this.g.lessons.map((l) => {
      const c = conceptOf(learner, l.id);
      const p = effectiveP(c, now);
      return { id: l.id, title: l.t, ch: l.ch, p: round2(p), status: statusOf(p), n: c.n, ...(c.dueAt ? { dueAt: c.dueAt } : {}), inferred: !!c.inferred && c.n === 0 };
    });
    return { lessons, known: lessons.filter((l) => l.p >= KNOWN).length, due: dueReviews(learner, now).length };
  }
}

const pub = (q: QuestionPrivate): QuestionPublic => {
  const out: QuestionPublic = { id: q.id, lessonId: q.lessonId, lessonTitle: q.lessonTitle, kind: q.kind, prompt: q.prompt, source: q.source };
  if (q.options) out.options = q.options;
  return out;
};
const round2 = (x: number): number => Math.round(x * 100) / 100;

function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => { h |= 0; h = (h + 0x6d2b79f5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function shuffle<T>(a: T[], rnd: () => number): T[] {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [x[i], x[j]] = [x[j]!, x[i]!]; }
  return x;
}
