/**
 * A small, safe arithmetic expression language (no eval): numbers, one-letter variables,
 * + - * / ^, unicode powers (x², x³), √ and sqrt(), abs(), parentheses and implicit
 * multiplication (2x, 3(a+b), (a+b)(a−b)). Used to plot functions and to check that a
 * learner's answer is equivalent to the expected one.
 */

export type Node =
  | { t: 'num'; v: number }
  | { t: 'var'; n: string }
  | { t: 'neg'; a: Node }
  | { t: 'bin'; op: '+' | '-' | '*' | '/' | '^'; a: Node; b: Node }
  | { t: 'fn'; f: 'sqrt' | 'abs'; a: Node };

const SUP: Record<string, string> = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-' };
const MAX_LEN = 300;

/** Unifies the ways people type maths: unicode minus, comma decimals, ×, ÷, superscripts. */
export function normalizeMath(src: string): string {
  let s = src.trim().toLowerCase()
    .replace(/[−–—]/g, '-').replace(/[×·∙⋅]/g, '*').replace(/[÷:]/g, '/')
    .replace(/(\d),(\d)/g, '$1.$2').replace(/\*\*/g, '^');
  s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+/g, (m) => '^(' + [...m].map((c) => SUP[c]).join('') + ')');
  return s;
}

type Tok = { k: 'num'; v: number } | { k: 'id'; v: string } | { k: 'op'; v: string };

function lex(src: string): Tok[] {
  const s = normalizeMath(src);
  if (s.length > MAX_LEN) throw new Error('вираз задовгий');
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === ' ') { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i; while (j < s.length && /[0-9.]/.test(s[j]!)) j++;
      const v = Number(s.slice(i, j));
      if (!Number.isFinite(v)) throw new Error(`некоректне число «${s.slice(i, j)}»`);
      out.push({ k: 'num', v }); i = j; continue;
    }
    if (s.startsWith('sqrt', i)) { out.push({ k: 'id', v: 'sqrt' }); i += 4; continue; }
    if (s.startsWith('abs', i)) { out.push({ k: 'id', v: 'abs' }); i += 3; continue; }
    if (c === '√') { out.push({ k: 'id', v: 'sqrt' }); i++; continue; }
    if (/[a-z]/.test(c)) { out.push({ k: 'id', v: c }); i++; continue; }
    if ('+-*/^()|'.includes(c)) { out.push({ k: 'op', v: c }); i++; continue; }
    throw new Error(`незрозумілий символ «${c}»`);
  }
  return out;
}

/** Parses an expression; throws an Error with a readable message on bad input. */
export function parseExpr(src: string): Node {
  const toks = lex(src);
  let p = 0;
  let absDepth = 0; // inside |…| a bar closes the modulus instead of starting a new factor
  const peek = (): Tok | undefined => toks[p];
  const isOp = (v: string): boolean => { const t = peek(); return !!t && t.k === 'op' && t.v === v; };
  const eat = (v: string): void => { if (!isOp(v)) throw new Error(`очікувався символ «${v}»`); p++; };
  // a token that can start a factor, used for implicit multiplication
  const startsFactor = (): boolean => { const t = peek(); return !!t && (t.k === 'num' || t.k === 'id' || (t.k === 'op' && (t.v === '(' || (t.v === '|' && absDepth === 0)))); };

  function expr(): Node {
    let a = term();
    while (isOp('+') || isOp('-')) { const op = (toks[p++] as { v: '+' | '-' }).v; a = { t: 'bin', op, a, b: term() }; }
    return a;
  }
  function term(): Node {
    let a = unary();
    for (;;) {
      if (isOp('*') || isOp('/')) { const op = (toks[p++] as { v: '*' | '/' }).v; a = { t: 'bin', op, a, b: unary() }; }
      else if (startsFactor()) a = { t: 'bin', op: '*', a, b: power() };
      else return a;
    }
  }
  function unary(): Node {
    if (isOp('-')) { p++; return { t: 'neg', a: unary() }; }
    if (isOp('+')) { p++; return unary(); }
    return power();
  }
  function power(): Node {
    const base = atom();
    if (isOp('^')) { p++; return { t: 'bin', op: '^', a: base, b: unary() }; }
    return base;
  }
  function atom(): Node {
    const t = peek();
    if (!t) throw new Error('вираз обірвано');
    if (t.k === 'num') { p++; return { t: 'num', v: t.v }; }
    if (t.k === 'id') {
      p++;
      if (t.v === 'sqrt' || t.v === 'abs') {
        if (isOp('(')) { p++; const a = expr(); eat(')'); return { t: 'fn', f: t.v, a }; }
        return { t: 'fn', f: t.v, a: power() };
      }
      return { t: 'var', n: t.v };
    }
    if (t.v === '(') { p++; const d = absDepth; absDepth = 0; const a = expr(); absDepth = d; eat(')'); return a; }
    if (t.v === '|') { p++; absDepth++; const a = expr(); absDepth--; eat('|'); return { t: 'fn', f: 'abs', a }; }
    throw new Error(`зайвий символ «${t.v}»`);
  }

  const node = expr();
  if (p < toks.length) throw new Error(`зайвий символ «${(toks[p] as { v: string | number }).v}»`);
  return node;
}

export function evalExpr(n: Node, vars: Record<string, number>): number {
  switch (n.t) {
    case 'num': return n.v;
    case 'var': { const v = vars[n.n]; return v === undefined ? NaN : v; }
    case 'neg': return -evalExpr(n.a, vars);
    case 'fn': { const a = evalExpr(n.a, vars); return n.f === 'sqrt' ? (a < 0 ? NaN : Math.sqrt(a)) : Math.abs(a); }
    case 'bin': {
      const a = evalExpr(n.a, vars), b = evalExpr(n.b, vars);
      switch (n.op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return b === 0 ? NaN : a / b;
        case '^': return Math.pow(a, b);
      }
    }
  }
}

export function variables(n: Node, acc = new Set<string>()): Set<string> {
  if (n.t === 'var') acc.add(n.n);
  else if (n.t === 'neg' || n.t === 'fn') variables(n.a, acc);
  else if (n.t === 'bin') { variables(n.a, acc); variables(n.b, acc); }
  return acc;
}

const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * Two expressions are treated as equivalent when they agree at many sample points of their
 * common domain. This is how a learner's "a+b" matches the expected "b+a".
 */
export function equivalent(a: Node, b: Node): boolean {
  const vs = [...new Set([...variables(a), ...variables(b)])];
  let rnd = 12345;
  const next = (): number => { rnd = (rnd * 1103515245 + 12345) % 2147483648; return rnd / 2147483648; };
  let compared = 0;
  for (let i = 0; i < 40 && compared < 12; i++) {
    const vars: Record<string, number> = {};
    for (const v of vs) vars[v] = Math.round((next() * 9 + 0.5) * 1000) / 1000 * (next() < 0.3 ? -1 : 1);
    const x = evalExpr(a, vars), y = evalExpr(b, vars);
    if (!Number.isFinite(x) && !Number.isFinite(y)) continue;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !close(x, y)) return false;
    compared++;
  }
  return compared >= 3 || (vs.length === 0 && compared >= 1);
}

/** Samples y = f(x) on [x0, x1]; undefined values and jumps (asymptotes) split the curve into segments. */
export function sample(n: Node, x0: number, x1: number, y0: number, y1: number, count = 240, vars: Record<string, number> = {}): [number, number][][] {
  const segs: [number, number][][] = [];
  const span = y1 - y0;
  const inView = (y: number): boolean => Number.isFinite(y) && y >= y0 - span * 3 && y <= y1 + span * 3;
  let cur: [number, number][] = [];
  let prev: number | undefined;
  for (let i = 0; i <= count; i++) {
    const x = x0 + ((x1 - x0) * i) / count;
    const y = evalExpr(n, { ...vars, x });
    const ok = inView(y);
    if (!ok || (prev !== undefined && Math.abs(y - prev) > span * 2)) {
      if (cur.length > 1) segs.push(cur);
      cur = [];
    }
    if (ok) cur.push([round(x), round(y)]);
    prev = ok ? y : undefined;
  }
  if (cur.length > 1) segs.push(cur);
  return segs;
}

const round = (v: number): number => Math.round(v * 1000) / 1000;
