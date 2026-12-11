/**
 * Модель учня. Для кожного уроку — ймовірність, що учень його засвоїв (спрощена BKT),
 * забування з часом і розклад повторень (варіант SM-2). Граф передумов дозволяє виводити
 * знання без прямих питань: правильна відповідь на складніший урок свідчить про знання базових.
 */
export const PRIOR = 0.3;
export const KNOWN = 0.6;
export const MASTERED = 0.85;
const SLIP = 0.08;
const LEARN = 0.1;
const DAY = 86_400_000;

export interface ConceptState {
  p: number;
  /** кількість прямих свідчень (відповідей) */
  n: number;
  /** значення виведене з графа, а не з відповідей на цей урок */
  inferred?: boolean;
  lastAt?: string;
  dueAt?: string;
  interval: number;
  ease: number;
  reps: number;
}
export type AttemptKind = 'probe' | 'check' | 'practice';
export interface AttemptRec { at: string; lessonId: string; kind: AttemptKind; qid: string; score: number }
export interface LearnerState { version: 1; concepts: Record<string, ConceptState>; attempts: AttemptRec[] }

export const emptyState = (): LearnerState => ({ version: 1, concepts: {}, attempts: [] });
export const freshConcept = (): ConceptState => ({ p: PRIOR, n: 0, interval: 0, ease: 2.5, reps: 0 });
export const conceptOf = (s: LearnerState, id: string): ConceptState => s.concepts[id] ?? freshConcept();

/** Забування: з часом оцінка тяжіє до апріорної; стабільність росте з інтервалом повторення. */
export function effectiveP(c: ConceptState, now: Date): number {
  if (!c.lastAt) return c.p;
  const days = Math.max(0, (now.getTime() - Date.parse(c.lastAt)) / DAY);
  const stability = Math.max(1, c.interval) * 3;
  return PRIOR + (c.p - PRIOR) * Math.exp(-days / stability);
}

/** Байєсівське оновлення з «м'яким» свідченням (score ∈ [0,1]) і переходом навчання. */
export function bkt(p: number, score: number, guess: number): number {
  const s = clamp01(score);
  const pc = p * (1 - SLIP) + (1 - p) * guess;
  const pw = p * SLIP + (1 - p) * (1 - guess);
  const postC = (p * (1 - SLIP)) / pc;
  const postW = (p * SLIP) / pw;
  const post = s * postC + (1 - s) * postW;
  return clamp01(post + (1 - post) * LEARN);
}

export const statusOf = (p: number): 'unknown' | 'learning' | 'known' | 'mastered' =>
  p >= MASTERED ? 'mastered' : p >= KNOWN ? 'known' : p >= 0.35 ? 'learning' : 'unknown';

export function isKnown(c: ConceptState, now: Date): boolean {
  return effectiveP(c, now) >= (c.inferred && c.n === 0 ? 0.5 : KNOWN);
}

/** Значення вже «визначене»: ні підтверджувати, ні спростовувати додатковими питаннями не треба. */
export function isSettled(c: ConceptState, now: Date): boolean {
  const p = effectiveP(c, now);
  if (c.n > 0) return p >= MASTERED || p <= 0.1;
  return !!c.inferred && (p >= 0.5 || p <= 0.1);
}

export interface Graph { prereqs: Map<string, string[]>; order: Map<string, number> }

export function dependentsMap(prereqs: Map<string, string[]>): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const [id, ps] of prereqs) for (const p of ps) m.set(p, [...(m.get(p) ?? []), id]);
  return m;
}

/** BFS: id → відстань до вузлів, що досягаються по ребрах (prereqs або dependents). */
export function reach(start: string, edges: Map<string, string[]>): Map<string, number> {
  const dist = new Map<string, number>();
  let frontier = [start];
  for (let d = 1; frontier.length; d++) {
    const next: string[] = [];
    for (const n of frontier) for (const m of edges.get(n) ?? []) if (!dist.has(m) && m !== start) { dist.set(m, d); next.push(m); }
    frontier = next;
  }
  return dist;
}

export function applyEvidence(s: LearnerState, lessonId: string, score: number, o: { guess: number; kind: AttemptKind; qid: string; now: Date }): ConceptState {
  const prev = conceptOf(s, lessonId);
  const prior = prev.n > 0 || prev.lastAt ? effectiveP(prev, o.now) : prev.inferred ? prev.p : PRIOR;
  const p = bkt(prior, score, o.guess);
  // розклад SM-2
  const q = Math.round(clamp01(score) * 5);
  let { interval, ease, reps } = prev;
  if (q < 3) { reps = 0; interval = 1; }
  else {
    reps += 1;
    interval = reps === 1 ? 1 : reps === 2 ? 3 : Math.max(1, Math.round(interval * ease));
    ease = Math.max(1.3, ease + 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  }
  const next: ConceptState = { p, n: prev.n + 1, lastAt: o.now.toISOString(), dueAt: new Date(o.now.getTime() + interval * DAY).toISOString(), interval, ease, reps };
  s.concepts[lessonId] = next;
  s.attempts.push({ at: o.now.toISOString(), lessonId, kind: o.kind, qid: o.qid, score: clamp01(score) });
  if (s.attempts.length > 600) s.attempts.splice(0, s.attempts.length - 600);
  return next;
}

/** Виведення знань по графу — лише для уроків без прямих свідчень (n = 0). */
export function propagate(s: LearnerState, g: Graph, lessonId: string, score: number, now: Date): string[] {
  const pL = effectiveP(conceptOf(s, lessonId), now);
  const changed: string[] = [];
  if (score >= 0.7) {
    for (const [id, d] of reach(lessonId, g.prereqs)) {
      const c = conceptOf(s, id);
      if (c.n > 0) continue;
      const target = Math.min(0.8, pL * Math.pow(0.96, d));
      if (target > c.p) { s.concepts[id] = { ...c, p: target, inferred: true }; changed.push(id); }
    }
  } else if (score <= 0.3) {
    for (const [id, d] of reach(lessonId, dependentsMap(g.prereqs))) {
      const c = conceptOf(s, id);
      if (c.n > 0) continue;
      const target = Math.max(0.05, pL * Math.pow(0.6, d));
      if (target < c.p) { s.concepts[id] = { ...c, p: target, inferred: true }; changed.push(id); }
    }
  }
  return changed;
}

export function dueReviews(s: LearnerState, now: Date): string[] {
  return Object.entries(s.concepts)
    .filter(([, c]) => c.n > 0 && c.dueAt !== undefined && Date.parse(c.dueAt) <= now.getTime())
    .sort((a, b) => Date.parse(a[1].dueAt!) - Date.parse(b[1].dueAt!))
    .map(([id]) => id);
}

/** Яке питання найінформативніше: невизначені уроки, що мають багато зв'язків у межах кандидатів. */
export function nextProbe(candidates: string[], s: LearnerState, g: Graph, now: Date): string | undefined {
  const set = new Set(candidates);
  const dep = dependentsMap(g.prereqs);
  let best: { id: string; score: number } | undefined;
  for (const id of candidates) {
    const c = conceptOf(s, id);
    if (isSettled(c, now)) continue;
    const p = effectiveP(c, now);
    const links = (g.prereqs.get(id) ?? []).filter((x) => set.has(x)).length + (dep.get(id) ?? []).filter((x) => set.has(x)).length;
    const score = p * (1 - p) + 0.03 * links;
    if (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) <= 1e-9 && (g.order.get(id) ?? 0) < (g.order.get(best.id) ?? 0))) best = { id, score };
  }
  return best?.id;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
