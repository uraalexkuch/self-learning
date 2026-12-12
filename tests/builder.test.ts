import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copiedFragment, outline, parseToc, readSource, shingles, type SourceDoc } from '../src/content/source.js';
import { buildCourse, verifyExercise } from '../src/learn/course-builder.js';
import { CourseBuilds } from '../src/learn/build-jobs.js';
import { CourseLibrary } from '../src/content/courses.js';
import { validateVisual } from '../src/content/visual.js';
import { geometryTemplate } from '../src/content/visual-examples.js';
import type { Llm } from '../src/learn/llm.js';
import type { ChatMessage } from '../src/connectors/types.js';

/* A small textbook: title page, a table of contents, then numbered sections whose printed page numbers are off by one. */
const WORDS = 'сторона кут вершина діагональ площа периметр трикутник відрізок промінь пряма коло хорда центр радіус точка висота медіана бісектриса'.split(' ');
function prose(seed: number, n: number): string {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(WORDS[(seed * 7 + i * i * 3 + i) % WORDS.length]! + (i % 11 === 10 ? '.' : ''));
  return out.join(' ');
}
const SECTIONS = [
  { part: 'Розділ 1. Чотирикутники', items: ['Чотирикутник та його елементи', 'Паралелограм і його властивості'] },
  { part: 'Розділ 2. Подібність', items: ['Подібні трикутники', 'Ознаки подібності трикутників'] },
];
function bookPages(): string[] {
  const pages = ['Геометрія\nпідручник для 8 класу'];
  const toc = ['ЗМІСТ'];
  let n = 0; let printed = 2;
  const content: string[] = [];
  for (const s of SECTIONS) {
    toc.push(s.part);
    for (const t of s.items) {
      n++; toc.push(`${n}. ${t} ........ ${printed}`);
      content.push(`${n}. ${t}\n${prose(n, 160)}`);
      printed++;
    }
  }
  pages.push(toc.join('\n'));
  return [...pages, ...content];
}
/** Imports a bundle the way the app does (full validation, visuals included) and returns it as {guide}. */
function parseCourse(b: unknown): { guide: ReturnType<CourseLibrary['load']> } {
  const lib = new CourseLibrary(mkdtempSync(join(tmpdir(), 'mentor-lib-')));
  return { guide: lib.load(lib.import(b).id) };
}
const doc = (): SourceDoc => ({ file: 'geometry.txt', sha256: 'f'.repeat(64), pages: bookPages(), guess: { title: 'geometry' } });

test('Зміст підручника: розділи й пункти з номерами сторінок, текст кожного пункту', () => {
  const toc = parseToc(bookPages());
  assert.equal(toc.filter((e) => e.level === 'part').length, 2);
  assert.equal(toc.filter((e) => e.level === 'item').length, 4);
  const o = outline(doc());
  assert.equal(o.fromToc, true);
  assert.deepEqual(o.chapters.map((c) => c.t), ['Чотирикутники', 'Подібність']);
  const l = o.chapters[1]!.lessons[0]!;
  assert.equal(l.t, 'Подібні трикутники');
  assert.match(l.src, /розділ 2, п\. 3 «Подібні трикутники», с\. 4/);
  assert.ok(l.text.startsWith('3. Подібні трикутники') || l.text.startsWith('Подібні трикутники'), l.text.slice(0, 40));
  assert.ok(!l.text.includes('Ознаки подібності'), 'text stops at the next heading');
});

test('Без змісту: текст ділиться на частини', () => {
  const o = outline({ ...doc(), pages: [prose(1, 3000)] });
  assert.equal(o.fromToc, false);
  assert.ok(o.chapters[0]!.lessons.length >= 1);
});

test('Текстовий файл як джерело: сторінки за \\f, хеш, назва з файлу', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mentor-src-'));
  const f = join(dir, 'Мерзляк_Геометрія_8.txt');
  writeFileSync(f, bookPages().join('\f'));
  const d = await readSource(f);
  assert.equal(d.pages.length, 6);
  assert.match(d.sha256, /^[0-9a-f]{64}$/);
  assert.match(d.guess.title, /Мерзляк Геометрія 8|Мерзляк_Геометрія_8/);
});

test('Захист від копіювання: 8 слів поспіль із джерела знаходяться, власний текст — ні', () => {
  const src = shingles('Паралелограмом називають чотирикутник, у якого протилежні сторони попарно паралельні між собою.');
  assert.ok(copiedFragment('Нагадаємо: паралелограмом називають чотирикутник у якого протилежні сторони попарно паралельні', src));
  assert.equal(copiedFragment('Паралелограм — це чотирикутник, де кожна пара протилежних сторін лежить на паралельних прямих.', src), null);
});

test('Перевірка відповідей вправ: вираз, рівняння, значення', () => {
  const ex = (a: string[], check?: Record<string, string>) => ({ q: 'q', a, sol: 's', hints: [], lvl: 1, ...(check ? { check } : {}) });
  assert.equal(verifyExercise(ex(['2x+2'], { expr: '(x+1)*2' })), 'ok');
  assert.equal(verifyExercise(ex(['2x+1'], { expr: '(x+1)*2' })), 'wrong');
  assert.equal(verifyExercise(ex(['2; 3'], { equation: 'x^2-5x+6=0' })), 'ok');
  assert.equal(verifyExercise(ex(['2; 4'], { equation: 'x^2-5x+6=0' })), 'wrong');
  assert.equal(verifyExercise(ex(['50'], { value: '180-130' })), 'ok');
  assert.equal(verifyExercise(ex(['60'], { value: '180-130' })), 'wrong');
  assert.equal(verifyExercise(ex(['так'])), 'unknown');
  // an incomplete set of roots is wrong; so is «немає» when roots exist
  assert.equal(verifyExercise(ex(['2'], { equation: 'x^2-5x+6=0' })), 'wrong');
  assert.equal(verifyExercise(ex(['немає'], { equation: 'x^2-5x+6=0' })), 'wrong');
  assert.equal(verifyExercise(ex(['немає'], { equation: 'x^2+1=0' })), 'ok');
  assert.equal(verifyExercise(ex(['3'], { equation: '(x-3)^2=0' })), 'ok', 'a touching root');
  assert.equal(verifyExercise(ex(['-0.5; 4'], { equation: '2x^2-7x-4=0' })), 'ok');
  assert.equal(verifyExercise(ex(['2'], { equation: '1/(x-1)=1' })), 'ok', 'an asymptote is not a root');
});

/** A model that writes lessons; for one lesson it first copies a sentence from the source. */
function fakeLlm(o: { copyFor?: string; badFor?: string } = {}): Llm & { calls: ChatMessage[][] } {
  const calls: ChatMessage[][] = [];
  return {
    calls,
    available: () => true,
    run: async (_role, messages) => {
      calls.push(messages);
      const user = messages[1]!.content;
      const title = user.match(/Урок: (.+?)\.\n/)?.[1] ?? '?';
      const excerpt = user.match(/<source_excerpt>\n([\s\S]*?)\n<\/source_excerpt>/)?.[1] ?? '';
      const retry = messages.length > 2;
      const copy = o.copyFor === title && !retry ? excerpt.split(/\s+/).slice(5, 25).join(' ') : `Власне пояснення теми ${title}.`;
      const lesson = {
        lead: `Розберемо тему «${title}».`, learn: ['Головну ідею', 'Як застосувати'], min: 12,
        steps: [
          { k: 'p', t: 'Питання', b: 'Що буде, якщо змінити одну сторону фігури?' },
          { k: 'd', t: 'Пояснення', b: copy, i: 'Інший погляд на те саме.' },
          { k: 's', t: 'Підсумок', b: 'Коротко про головне.' },
        ],
        quiz: [{ q: 'Скільки вершин у чотирикутника?', o: ['3', '4', '5', '6'], a: 1, e: 'Чотири кути — чотири вершини.' }],
        exercises: [
          { q: 'Сума двох кутів паралелограма, прилеглих до сторони, дорівнює 180°. Один кут 130°. Знайдіть інший.', a: ['50'], sol: '180 − 130 = 50', hints: ['Сума 180°'], lvl: 1, check: { value: '180-130' } },
          { q: 'Знайдіть корені x² − 5x + 6 = 0.', a: [o.badFor === title ? '2; 4' : '2; 3'], sol: 'За Вієтою.', hints: [], lvl: 2, check: { equation: 'x^2-5x+6=0' } },
        ],
        card: { t: 'Правило', x: 'Сума кутів чотирикутника 360°', pts: ['Для будь-якого опуклого'] },
        visual: title.startsWith('Паралелограм') ? geometryTemplate : null,
      };
      return { text: JSON.stringify(lesson), connector: 'fake' };
    },
  };
}

test('Курс із підручника: уроки, вправи з перевіреними відповідями, креслення й джерело', async () => {
  const llm = fakeLlm({ copyFor: 'Подібні трикутники', badFor: 'Ознаки подібності трикутників' });
  const progress: number[] = [];
  const { bundle, report } = await buildCourse({ doc: doc(), mode: 'full', llm, source: { title: 'Геометрія 8', authors: 'А. Г. Мерзляк, М. С. Якір', year: '2025' }, onProgress: (p) => progress.push(p.done) });
  const c = parseCourse(bundle);
  assert.equal(c.guide.lessons.length, 4);
  assert.equal(report.written, 4);
  assert.equal(report.copyRetries, 1, 'the copied lesson was rewritten once');
  assert.equal(report.droppedExercises, 1, 'the wrong answer was dropped');
  assert.equal(report.unverifiedExercises, 0);
  assert.equal(c.guide.exercises.length, 7);
  assert.equal(report.visuals, 1);
  assert.equal(c.guide.course.source?.title, 'Геометрія 8');
  assert.equal(c.guide.course.source?.sha256, 'f'.repeat(64));
  assert.match(c.guide.course.source?.note ?? '', /своїми словами/);
  assert.ok(c.guide.lessons.every((l) => l.src && /п\. \d/.test(l.src)), 'every lesson cites its place in the source');
  assert.deepEqual(c.guide.paths.map((p) => p.id), ['chapter-1', 'chapter-2', 'full']);
  assert.ok(progress.includes(4));
  // the course never contains the copied source text
  const src = shingles(doc().pages.join('\n'));
  for (const l of c.guide.lessons) for (const s of l.S) assert.equal(copiedFragment(s.b, src), null);
  // the prompt names the source and forbids copying
  assert.match(llm.calls[0]![1]!.content, /Мерзляк/);
  assert.match(llm.calls[0]![1]!.content, /своїми словами/);
});

test('Каркас без моделі: уроки відсилають до сторінок, тексту джерела в курсі немає', async () => {
  const { bundle, report } = await buildCourse({ doc: doc(), mode: 'skeleton', source: { title: 'Геометрія 8' } });
  const c = parseCourse(bundle);
  assert.equal(report.skeleton, 4);
  assert.match(c.guide.lessons[0]!.S[0]!.b, /с\. 2/);
  const src = shingles(doc().pages.join('\n'));
  for (const l of c.guide.lessons) for (const s of l.S) assert.equal(copiedFragment(s.b, src), null);
});

test('Без назви джерела курс не створюється; повний курс без моделі — зрозуміла помилка', async () => {
  await assert.rejects(buildCourse({ doc: doc(), mode: 'skeleton', source: { title: ' ' } }), /джерело/i);
  await assert.rejects(buildCourse({ doc: doc(), mode: 'full', source: { title: 'Г' }, llm: { available: () => false, run: async () => ({ text: '', connector: '' }) } }), /Модель не підключена/);
});

test('Фонове створення: джерело зберігається, курс імпортується з вільним id, існуючий не перезаписується', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mentor-builds-'));
  const imported: Record<string, unknown>[] = [];
  const builds = new CourseBuilds(join(dir, 'sources'), { llm: fakeLlm(), importCourse: (b) => { imported.push(b as Record<string, unknown>); return { id: String((b as { id: string }).id) }; }, courseIds: () => ['heometriia-8'] });
  const info = await builds.addSource(Buffer.from(bookPages().join('\f')), 'geometry.txt');
  assert.equal(info.fromToc, true);
  assert.equal(info.chapters.length, 2);
  const job = builds.start({ sourceId: info.id, mode: 'skeleton', source: { title: 'Геометрія 8' } });
  assert.throws(() => builds.start({ sourceId: info.id, mode: 'skeleton', source: { title: 'Геометрія 8' } }), /уже створюється/);
  const done = await builds.wait(job.id);
  assert.equal(done.state, 'done', done.error);
  assert.equal(done.courseId, 'heometriia-8-2');
  assert.equal(imported.length, 1);
  await assert.rejects(builds.info('0'.repeat(64)), /не знайдено/);
  await assert.rejects(builds.info('../../etc'), /Некоректний id/);
  // a file name never reaches the disk path: the file is stored by its hash
  const evil = await builds.addSource(Buffer.from('x'.repeat(10) + bookPages().join('\f')), '..\\..\\evil.txt');
  assert.match(evil.id, /^[0-9a-f]{64}$/);
  assert.ok(existsSync(join(dir, 'sources', evil.id + '.txt')));
  await assert.rejects(builds.addSource(Buffer.from('x'), 'a.exe'), /PDF і текстові/);
});

test('Скасування створення курсу: стан cancelled, курс не імпортується', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mentor-cancel-'));
  let release: () => void = () => {};
  const slow: Llm = { available: () => true, run: (_r, _m, o) => new Promise((resolve, reject) => { release = () => resolve({ text: '{}', connector: 'x' }); o?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))); }) };
  let imported = 0;
  const builds = new CourseBuilds(join(dir, 'sources'), { llm: slow, importCourse: (b) => { imported++; return { id: String((b as { id: string }).id) }; }, courseIds: () => [] });
  const info = await builds.addSource(Buffer.from(bookPages().join('\f')), 'g.txt');
  const job = builds.start({ sourceId: info.id, mode: 'full', source: { title: 'Г' } });
  await new Promise((r) => setTimeout(r, 50));
  builds.cancel(job.id);
  release();
  const done = await builds.wait(job.id);
  assert.equal(done.state, 'cancelled');
  assert.equal(imported, 0);
});

test('Геометричне креслення: шаблон валідний, посилання лише на попередні точки', () => {
  assert.deepEqual(validateVisual(geometryTemplate).errors, []);
  const bad = validateVisual({ kind: 'geometry', title: 'x', view: { x: [0, 10], y: [0, 10] }, points: { A: { mid: ['A', 'B'] }, B: { x: 1, y: 1 } }, shapes: [{ type: 'segment', pts: ['A', 'B'] }], steps: [{ text: 'x' }] });
  assert.ok(bad.errors.length > 0);
});

test('Джерело курсу: назва обов’язкова, посилання лише http(s)', () => {
  const base = { format: 'mentor-course/1', id: 'x', course: { title: 'X', subject: 'X' }, guide: { chapters: [{ n: 1, t: 'Ч' }], lessons: [{ id: 'a', ch: 1, t: 'A', min: 5, lead: 'l', learn: ['x'], mt: {}, S: [{ k: 'd', t: 't', b: 'b' }] }], quiz: [], themes: [], cards: [], paths: [], problems: [] }, graph: { quizLesson: [], prereqs: { a: [] } } };
  assert.equal(parseCourse({ ...base, course: { title: 'X', subject: 'X', source: { title: 'Підручник', url: 'https://example.org' } } }).guide.course.source?.title, 'Підручник');
  assert.throws(() => parseCourse({ ...base, course: { title: 'X', subject: 'X', source: { url: 'https://example.org' } } }));
  assert.throws(() => parseCourse({ ...base, course: { title: 'X', subject: 'X', source: { title: 'П', url: 'javascript:alert(1)' } } }));
});
