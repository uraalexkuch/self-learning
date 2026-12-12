import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../src/app.js';
import { validateConfig } from '../src/config.js';
import { CourseLibrary, slug } from '../src/content/courses.js';
import { createMentorServer, listen } from '../src/server/server.js';
import type { Connector } from '../src/connectors/types.js';
import { FIXTURE_DIR } from './helpers/fixture.js';

const EXAMPLE = join(import.meta.dirname, '..', 'docs', 'course-example.json');
const example = (): any => JSON.parse(readFileSync(EXAMPLE, 'utf8'));
const tmp = (): string => mkdtempSync(join(tmpdir(), 'mentor-courses-'));
const offlineApp = (home: string): App => new App({ config: validateConfig({ connectors: [{ id: 'ollama', type: 'ollama', baseUrl: 'http://127.0.0.1:9' }], routing: { strong: [], allowCloud: false } }), configFile: join(home, 'c.json'), home, connectors: new Map<string, Connector>(), env: {} });

test('Курси: без імпорту курсу немає; приклад із docs імпортується й стає активним', () => {
  const home = tmp();
  const app = offlineApp(home);
  assert.equal(app.hasCourse, false);
  assert.equal(app.status().course, null);
  assert.deepEqual(app.listCourses(), []);
  const r = app.importCourse(example());
  assert.deepEqual([r.id, r.lessons, r.replaced], ['water-cycle', 3, false]);
  assert.equal(app.courseId, 'water-cycle');
  assert.equal(app.status().course?.title, 'Кругообіг води');
  // shipped visuals of the bundle are served for the lesson
  assert.deepEqual(app.visuals.list('precipitation').map((v) => v.source), ['content']);
  // a fresh App over the same home restores the active course
  assert.equal(offlineApp(home).guide.lessons.length, 3);
});

test('Курси: кілька курсів, перемикання, окремий прогрес, видалення', async () => {
  const home = tmp();
  const app = offlineApp(home);
  app.importCourse(example());
  app.importCourse(CourseLibrary.readSource(FIXTURE_DIR));
  assert.equal(app.courseId, 'water-cycle', 'second import does not steal the active course');
  assert.deepEqual(app.listCourses().map((c) => [c.id, c.active]), [['velykyi-testovyi-kurs', false], ['water-cycle', true]]);
  await app.tutor.start({ type: 'lesson', id: 'evaporation' }, { skipProbe: true });
  assert.ok(existsSync(join(home, 'data', 'water-cycle', 'sessions')));
  app.selectCourse('velykyi-testovyi-kurs');
  assert.equal(app.guide.lessons.length, 40);
  assert.equal(app.store.listSessions().length, 0, 'progress is per course');
  app.removeCourse('velykyi-testovyi-kurs');
  assert.equal(app.courseId, 'water-cycle');
  assert.equal(app.store.listSessions().length, 1);
  app.removeCourse('water-cycle');
  assert.equal(app.hasCourse, false);
  assert.throws(() => app.selectCourse('water-cycle'), /не знайдено/);
});

test('Курси: пошкоджений файл відхиляється з поясненням і нічого не записує', () => {
  const home = tmp();
  const lib = new CourseLibrary(join(home, 'courses'));
  const bad = (mut: (b: any) => void): string => { const b = example(); mut(b); try { lib.import(b); return 'ok'; } catch (e) { return (e as Error).message; } };
  assert.match(bad((b) => { b.format = 'other/9'; }), /Невідомий формат/);
  assert.match(bad((b) => { b.course.subject = ''; }), /title і subject/);
  assert.match(bad((b) => { b.guide.lessons[0].id = 'Bad Id'; }), /lessons\[0\]\.id/);
  assert.match(bad((b) => { b.guide.lessons[1].S = []; }), /хоча б один крок/);
  assert.match(bad((b) => { b.graph.prereqs.evaporation = ['precipitation']; }), /цикл у prereqs/);
  assert.match(bad((b) => { b.guide.paths[0].ids.push('nope'); }), /шлях basics: невідомий урок «nope»/);
  assert.match(bad((b) => { b.visuals[0].visuals[0].nodes = {}; }), /Візуали курсу пошкоджено/);
  assert.match(bad((b) => { b.id = '../escape'; }), /id: латиниця/);
  assert.match(bad((b) => { b.guide.quiz[0].a = 1.5; }), /quiz\[0\]/);
  assert.equal(lib.ids().length, 0);
  assert.ok(!existsSync(join(home, 'courses')) || readdirSync(join(home, 'courses')).every((f) => !f.startsWith('.import-')));
  // the same id replaces the stored course
  lib.import(example());
  const b = example(); b.course.title = 'Кругообіг води, друге видання';
  assert.equal(lib.import(b).replaced, true);
  assert.equal(lib.list()[0]!.title, 'Кругообіг води, друге видання');
});

test('Курси: id з назви транслітерується', () => {
  assert.equal(slug('Основи фотографії'), 'osnovy-fotohrafii');
  assert.equal(slug('Intro to C++!'), 'intro-to-c');
  assert.equal(slug('???'), 'course');
});

test('Курси: API імпорту, вибору, видалення; без курсу навчання не стартує (409)', async () => {
  const home = tmp();
  const app = offlineApp(home);
  const server = createMentorServer(app);
  const { port } = await listen(server, '127.0.0.1', 0);
  const base = `http://127.0.0.1:${port}`;
  const post = (p: string, body: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.deepEqual(await (await fetch(base + '/api/courses')).json(), { courses: [], active: null });
    const none = await post('/api/session', { goal: { type: 'review' } });
    assert.equal(none.status, 409);
    const badImport = await post('/api/courses', { course: { title: 'x' } });
    assert.equal(badImport.status, 400);
    const ok = await post('/api/courses', example());
    assert.equal(ok.status, 200);
    const j = await ok.json() as any;
    assert.equal(j.active, 'water-cycle');
    assert.equal((await (await fetch(base + '/api/guide')).json() as any).lessons.length, 3);
    assert.equal((await post('/api/session', { goal: { type: 'path', id: 'basics' }, skipProbe: true })).status, 200);
    assert.equal((await post('/api/courses/nope/select', {})).status, 404);
    const rm = await (await post('/api/courses/water-cycle/remove', {})).json() as any;
    assert.deepEqual(rm, { courses: [], active: null });
    assert.equal((await (await fetch(base + '/api/status')).json() as any).course, null);
  } finally {
    server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r()));
  }
});
