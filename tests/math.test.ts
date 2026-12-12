import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { equivalent, evalExpr, parseExpr, sample } from '../src/util/expr.js';
import { checkAnswer } from '../src/learn/answer.js';
import { parseGuide } from '../src/content/guide.js';
import { forClient, validateVisual, type Plot } from '../src/content/visual.js';
import { plotTemplate } from '../src/content/visual-examples.js';
import { Retriever } from '../src/services/retriever.js';
import { Tutor } from '../src/learn/tutor.js';
import { MemoryStore } from '../src/learn/store.js';

const ALGEBRA = join(import.meta.dirname, '..', 'courses', 'algebra-8.json');
const algebra = (): any => JSON.parse(readFileSync(ALGEBRA, 'utf8'));

test('Вирази: розбір, неявне множення, юнікод-степені, √ і модуль; помилки зрозумілі', () => {
  const ev = (s: string, vars: Record<string, number> = {}) => evalExpr(parseExpr(s), vars);
  assert.equal(ev('2x + 3', { x: 4 }), 11);
  assert.equal(ev('(a+b)(a−b)', { a: 5, b: 3 }), 16);
  assert.equal(ev('x² − 1', { x: 3 }), 8);
  assert.equal(ev('√16 + sqrt(9) + |−2|'), 9);
  assert.equal(ev('2,5·10⁻³'), 0.0025);
  assert.equal(ev('-x^2', { x: 3 }), -9);
  assert.ok(Number.isNaN(ev('1/x', { x: 0 })));
  assert.throws(() => parseExpr('2 +'), /обірвано/);
  assert.throws(() => parseExpr('x; process.exit()'));
  assert.throws(() => parseExpr('(x+1'), /очікувався символ «\)»/);
  assert.throws(() => parseExpr('x'.repeat(400)), /задовгий/);
  assert.ok(equivalent(parseExpr('(x-1)(x+1)'), parseExpr('x^2-1')));
  assert.ok(!equivalent(parseExpr('(x-1)^2'), parseExpr('x^2-1')));
  // asymptote at x = 0 splits y = 1/x into two segments
  assert.equal(sample(parseExpr('1/x'), -5, 5, -5, 5).length, 2);
});

test('Перевірка відповіді: корені в будь-якому порядку, кома, рівносильні й неспрощені вирази', () => {
  assert.equal(checkAnswer('x1 = 2, x2 = −3', ['-3; 2']).correct, true);
  assert.equal(checkAnswer('2 і -3', ['-3; 2']).correct, true);
  assert.equal(checkAnswer('2', ['-3; 2']).correct, false);
  assert.equal(checkAnswer('0,5', ['1/2']).correct, true);
  assert.equal(checkAnswer('2,5·10⁻³', ['0.0025']).correct, true);
  assert.equal(checkAnswer('немає коренів', ['немає']).correct, true);
  assert.equal(checkAnswer('Ні', ['ні']).correct, true);
  assert.equal(checkAnswer('(a+b)(a-b)', ['a²−b²']).correct, true);
  assert.equal(checkAnswer('x/(x+3)', ['(x-3)/(x+3)']).correct, false);
  assert.deepEqual(checkAnswer('(x^2-25)/(x-5)', ['x+5']), { correct: false, reason: 'not-simplified' });
  assert.deepEqual(checkAnswer('', ['1']), { correct: false, reason: 'empty' });
  assert.equal(checkAnswer('2x = 4', ['2; 4']).correct, false); // an equation is not the list of roots
  assert.equal(checkAnswer('x₁ = 4; x₂ = 2', ['2; 4']).correct, true);
});

test('Графік: параметри, вирази точок, кроки зі зміною параметрів; помилки зрозумілі', () => {
  const ok = validateVisual(plotTemplate);
  assert.ok(ok.value, ok.errors.join('; '));
  const sent = forClient(ok.value!) as Plot & { ast: { curves: Record<string, any>; points: Record<string, any> } };
  // the browser gets parsed trees: evaluating them gives the curve
  assert.equal(evalExpr(sent.ast.curves['up'], { x: 2, c: 3 }), 7);
  assert.equal(evalExpr(sent.ast.points['v'].y, { c: 3 }), 3);
  assert.equal(sample(sent.ast.curves['up'], -5, 5, -4, 10, 240, { c: 0 }).length, 1);
  const bad = (mut: (p: any) => void): string => { const p = structuredClone(plotTemplate) as any; mut(p); return validateVisual(p).errors.join('; '); };
  assert.match(bad((p) => { p.curves[0].expr = 'k/x'; }), /невідомі змінні k/);
  assert.match(bad((p) => { p.curves[0].expr = 'x^'; }), /обірвано/);
  assert.match(bad((p) => { p.points[0].y = 'x + 1'; }), /невідомі змінні x/);
  assert.match(bad((p) => { p.params[0].id = 'x'; }), /крім x/);
  assert.match(bad((p) => { p.params[0].value = 99; }), /у межах/);
  assert.match(bad((p) => { p.steps[1].set = { c: 50 }; }), /set\.c/);
  assert.match(bad((p) => { p.steps[1].set = { z: 1 }; }), /невідомий параметр «z»/);
  assert.match(bad((p) => { p.x = [3, 1]; }), /min має бути менше/);
  assert.match(bad((p) => { p.steps[0].show = ['nope']; }), /невідомий елемент/);
  assert.match(bad((p) => { p.curves[1].id = 'base'; }), /повтор/);
});

test('Курс «Алгебра, 8 клас»: валідний, кожна вправа приймає власну відповідь, графіки будуються', () => {
  const b = algebra();
  const g = parseGuide(b);
  assert.equal(g.lessons.length, 26);
  assert.equal(g.exercises.length, 78);
  for (const x of g.exercises) for (const a of x.a) assert.ok(checkAnswer(a, [x.a[0]!]).correct, `${x.id}: «${a}»`);
  for (const e of b.visuals) for (const v of e.visuals) assert.ok(validateVisual(v).value, v.id);
});

test('Курс «Алгебра, 8 клас»: відповіді вправ на спрощення збігаються з умовою (підстановкою)', () => {
  const g = parseGuide(algebra());
  // the task expression of each "simplify" exercise, typed independently of the course file
  const tasks: Record<string, string> = {
    'fraction-property-1': '12a^3b/(18ab^2)',
    'fraction-property-2': '(x^2-25)/(x-5)',
    'fraction-property-3': '(3m-3n)/(n-m)',
    'add-same-denominator-1': '2x/(x-3) + x/(x-3)',
    'add-same-denominator-2': 'a^2/(a-b) - b^2/(a-b)',
    'add-same-denominator-3': '(4y+1)/(2y) - (2y+1)/(2y)',
    'add-different-denominators-1': '1/x + 1/(2x)',
    'add-different-denominators-2': '1/(x-1) - 1/(x+1)',
    'add-different-denominators-3': 'a/(a-3) - 3/(a+3) - 18/(a^2-9)',
    'multiply-fractions-1': '(3a/b)*(b^2/(6a^2))',
    'multiply-fractions-2': '(x^2/(3y))^2',
    'multiply-fractions-3': '(x^2-4)/(5x) * (10x^2)/(x+2)',
    'divide-fractions-1': '(4x/y) / ((2x^2)/(y^2))',
    'divide-fractions-2': '((a^2-b^2)/(ab)) / ((a+b)/b)',
    'divide-fractions-3': '((m+2)/m) / (m+2)',
    'rational-transformations-1': '(1 - 1/x) / ((x-1)/x^2)',
    'rational-transformations-2': '(a/b - b/a) / ((a-b)/(ab))',
    'rational-transformations-3': '(x+2)/(x-2) - (x-2)/(x+2)',
    'exponent-properties-1': 'x^(-4)*x^6',
    'exponent-properties-3': '(a^(-2))^3*a^8',
    'quadratic-trinomial-1': 'x^2-8x+15',
    'quadratic-trinomial-2': '2x^2+x-3',
    'quadratic-trinomial-3': '(x^2-5x+6)/(x-2)',
  };
  for (const [id, task] of Object.entries(tasks)) {
    const x = g.exercises.find((e) => e.id === id);
    assert.ok(x, id);
    for (const a of x.a) assert.ok(equivalent(parseExpr(task), parseExpr(a)), `${id}: «${a}» не дорівнює умові ${task}`);
  }
});

test('Наставник: вправи в перевірці й практиці оцінюються точно без моделі', async () => {
  const g = parseGuide(algebra());
  const store = new MemoryStore();
  const tutor = new Tutor({ guide: g, retriever: new Retriever(g), store });
  let r = await tutor.start({ type: 'lesson', id: 'quadratic-incomplete' }, { skipProbe: true });
  assert.equal(r.turn.type, 'plan');
  r = await tutor.advance(r.sessionId, { ack: 'skip' }); // straight to practice
  assert.equal(r.turn.type, 'practice');
  const t = r.turn as Extract<typeof r.turn, { type: 'practice' }>;
  assert.equal(t.exact, true);
  const ex = g.exercises.find((x) => x.q === t.prompt)!;
  assert.ok(ex, 'practice item is an exercise of the course');
  const right = await tutor.advance(r.sessionId, { text: ex.a[0]! });
  assert.equal(right.feedback?.kind, 'correct');
  assert.match(right.feedback?.explanation ?? '', /Розв’язання/);
  const t2 = right.turn as Extract<typeof r.turn, { type: 'practice' }>;
  const wrong = await tutor.advance(r.sessionId, { text: '12345' });
  assert.equal(wrong.feedback?.kind, 'wrong');
  assert.match(wrong.feedback?.text ?? '', new RegExp(`Правильна відповідь: ${g.exercises.find((x) => x.q === t2.prompt)!.a[0]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
});
