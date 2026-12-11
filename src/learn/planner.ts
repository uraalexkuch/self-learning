import type { Guide } from '../content/guide.js';
import { closure } from '../content/guide.js';
import type { Retriever } from '../services/retriever.js';
import { conceptOf, effectiveP, isKnown, type LearnerState } from './learner.js';

export type Goal =
  | { type: 'lesson'; id: string }
  | { type: 'path'; id: string }
  | { type: 'problem'; index: number }
  | { type: 'free'; text: string };

export interface PlanStep { lessonId: string; title: string; minutes: number; reason: 'goal' | 'prereq'; p: number }
export interface Plan { goal: Goal; goalLessons: string[]; steps: PlanStep[]; known: string[]; totalMinutes: number }

/** Мета → набір цільових уроків. Вільний текст підбирається пошуком по посібнику. */
export async function resolveGoal(guide: Guide, retriever: Retriever, goal: Goal): Promise<string[]> {
  switch (goal.type) {
    case 'lesson':
      if (!guide.byId.has(goal.id)) throw new Error(`Невідомий урок: ${goal.id}`);
      return [goal.id];
    case 'path': {
      const p = guide.paths.find((x) => x.id === goal.id);
      if (!p) throw new Error(`Невідомий шлях: ${goal.id}`);
      return p.ids.filter((id) => guide.byId.has(id));
    }
    case 'problem': {
      const p = guide.problems[goal.index];
      if (!p) throw new Error(`Невідома проблема: ${goal.index}`);
      return p.lessons.filter((id) => guide.byId.has(id));
    }
    case 'free': {
      const hits = await retriever.search(goal.text, { k: 12 });
      const seen: string[] = [];
      for (const h of hits) if (h.doc.lessonId && !seen.includes(h.doc.lessonId)) seen.push(h.doc.lessonId);
      return seen.slice(0, 2);
    }
  }
}

/** Мінімальний план: усе, що потрібно для цілі, мінус уже відоме; у порядку передумов. */
export function makePlan(guide: Guide, state: LearnerState, goal: Goal, goalLessons: string[], now: Date): Plan {
  const need = closure(guide, goalLessons);
  const goalSet = new Set(goalLessons);
  const known: string[] = [];
  const steps: PlanStep[] = [];
  for (const id of topoOrder(guide, need)) {
    const l = guide.byId.get(id)!;
    const c = conceptOf(state, id);
    if (isKnown(c, now)) { known.push(id); continue; }
    steps.push({ lessonId: id, title: l.t, minutes: l.min, reason: goalSet.has(id) ? 'goal' : 'prereq', p: effectiveP(c, now) });
  }
  return { goal, goalLessons, steps, known, totalMinutes: steps.reduce((a, s) => a + s.minutes, 0) };
}

/** Топологічний порядок підмножини (передумови раніше); стабільний за порядком посібника. */
export function topoOrder(guide: Guide, ids: string[]): string[] {
  const set = new Set(ids);
  const out: string[] = [];
  const done = new Set<string>();
  const visit = (id: string) => {
    if (done.has(id)) return;
    done.add(id);
    const ps = (guide.prereqs.get(id) ?? []).filter((p) => set.has(p)).sort((a, b) => (guide.order.get(a) ?? 0) - (guide.order.get(b) ?? 0));
    ps.forEach(visit);
    out.push(id);
  };
  [...ids].sort((a, b) => (guide.order.get(a) ?? 0) - (guide.order.get(b) ?? 0)).forEach(visit);
  return out;
}
