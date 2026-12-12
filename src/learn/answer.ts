import { equivalent, evalExpr, normalizeMath, parseExpr, variables, type Node } from '../util/expr.js';

/**
 * Exact-answer checking for exercises with a known answer: numbers, lists of roots
 * (order does not matter), algebraic expressions (checked for equivalence) and short words.
 * Works without a model, so maths courses are graded reliably offline.
 */
export interface AnswerCheck { correct: boolean; reason: 'exact' | 'numbers' | 'expression' | 'not-simplified' | 'mismatch' | 'empty' }

const WORDS: Record<string, string> = { 'немає': 'none', 'немає коренів': 'none', 'коренів немає': 'none', 'розв’язків немає': 'none', "розв'язків немає": 'none', 'ні': 'no', 'так': 'yes', 'будь-яке число': 'any', 'будь яке число': 'any' };

/** Drops assignment prefixes such as "x =", "x1 =", "x₁ =" and set braces. */
/** Drops braces and answer labels like «x₁ =» (a letter not glued to a number, so «2x = 4» stays an equation). */
function strip(s: string): string {
  return normalizeMath(s).replace(/[{}]/g, ' ').replace(/(?<![\p{L}\p{N})\]])[a-zа-яіїєґ][₀-₉0-9_]*\s*=/giu, ' ').replace(/\s+/g, ' ').trim();
}

const NUM = /^[+-]?(\d+(\.\d+)?|\.\d+)(\/[+-]?\d+(\.\d+)?)?$/;
function num(s: string): number | undefined {
  const t = s.replace(/\s+/g, '');
  if (!NUM.test(t)) {
    // a constant expression such as 2.5*10^(-3) or √16
    const e = tryParse(t);
    if (!e || variables(e).size) return undefined;
    const v = evalExpr(e, {});
    return Number.isFinite(v) ? v : undefined;
  }
  const [a, b] = t.split('/');
  const v = b === undefined ? Number(a) : Number(a) / Number(b);
  return Number.isFinite(v) ? v : undefined;
}

/** "2; -3", "x1 = 2, x2 = -3", "2 і -3" → [2, -3]; undefined if any part is not a plain number. */
function numberList(s: string): number[] | undefined {
  const parts = strip(s).split(/\s*[;,]\s*|\s+(?:або|і|та|and|or)\s+|\s+/).filter(Boolean);
  if (!parts.length) return undefined;
  const out: number[] = [];
  for (const p of parts) { const v = num(p); if (v === undefined) return undefined; out.push(v); }
  return out;
}

const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));

function sameMultiset(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort((p, q) => p - q), y = [...b].sort((p, q) => p - q);
  return x.every((v, i) => close(v, y[i]!));
}

function tryParse(s: string): Node | undefined { try { return parseExpr(s); } catch { return undefined; } }

function word(s: string): string { const t = s.trim().toLowerCase().replace(/[.!]+$/, '').replace(/\s+/g, ' '); return WORDS[t] ?? t; }

/** Rough size of an expression: symbols other than spaces. Used to tell "simplified" from "equivalent". */
const size = (s: string): number => strip(s).replace(/\s/g, '').length;

export function checkAnswer(given: string, accepted: string[]): AnswerCheck {
  if (!given.trim()) return { correct: false, reason: 'empty' };
  const g = given.trim();
  let equivalentButLong = false;
  for (const a of accepted) {
    if (word(g) === word(a) || strip(g).replace(/\s/g, '') === strip(a).replace(/\s/g, '')) return { correct: true, reason: 'exact' };
    const an = numberList(a), gn = numberList(g);
    if (an && gn) { if (sameMultiset(an, gn)) return { correct: true, reason: 'numbers' }; continue; }
    if (an) continue; // a number was expected, the answer is not a list of numbers
    const ae = tryParse(strip(a)), ge = tryParse(strip(g));
    if (ae && ge && equivalent(ae, ge)) {
      // the unsimplified task expression is equivalent too: require a form close to the expected size
      if (size(g) <= Math.max(...accepted.map(size)) * 1.5 + 2) return { correct: true, reason: 'expression' };
      equivalentButLong = true;
    }
  }
  return { correct: false, reason: equivalentButLong ? 'not-simplified' : 'mismatch' };
}
