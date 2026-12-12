import type { Diagram, Geometry, Model3d, Plot } from './visual.js';

/** Starter templates for the editor and few-shot examples for model generation. */
export const diagramTemplate: Diagram = {
  kind: 'diagram',
  id: 'water-cycle',
  title: 'Кругообіг води в природі',
  nodes: {
    sea: { icon: 'store', label: 'Океан', x: 0, y: 2 },
    sun: { icon: 'bolt', label: 'Сонце', x: 0, y: 0 },
    cloud: { icon: 'cloud', label: 'Хмари', x: 2, y: 0 },
    land: { icon: 'leaf', label: 'Суходіл\nі рослини', x: 4, y: 1 },
    river: { icon: 'flow', label: 'Річки', x: 2, y: 2 },
  },
  edges: [['sea', 'cloud'], ['cloud', 'land'], ['land', 'river'], ['river', 'sea']],
  metrics: { phase: 'Стан води', where: 'Де зараз' },
  steps: [
    { title: 'Сонце нагріває океан', add: ['sea', 'sun'], highlight: ['sun'], flow: [['sun', 'sea']], metrics: { phase: 'рідина', where: 'океан' }, text: 'Енергія Сонця нагріває поверхню води.' },
    { title: 'Випаровування', add: ['cloud'], flow: [['sea', 'cloud']], highlight: ['cloud'], metrics: { phase: 'пара' }, text: 'Вода випаровується і піднімається вгору.' },
    { title: 'Конденсація й опади', add: ['land'], flow: [['cloud', 'land']], badge: { cloud: 'дощ' }, metrics: { phase: 'краплі', where: 'суходіл' }, text: 'Пара охолоджується, утворює краплі й випадає опадами.' },
    { title: 'Стік назад в океан', add: ['river'], flow: [['land', 'river'], ['river', 'sea']], ok: ['sea'], badge: { cloud: '' }, metrics: { phase: 'рідина', where: 'океан' }, panel: { title: 'ЦИКЛ', lines: ['випаровування', 'конденсація', 'опади', 'стік'] } },
  ],
};

export const modelTemplate: Model3d = {
  kind: 'model3d',
  id: 'desk-fan',
  title: 'Вентилятор: як він рухає повітря',
  camera: { yaw: 35, pitch: 25, zoom: 1 },
  parts: [
    { id: 'frame', label: 'Рама', shape: 'box', pos: [0, 0, 0], size: [8, 8, 1.2], color: '#4b5563', explode: [0, 0, -3], info: 'Тримає двигун і задає напрямок потоку повітря.' },
    { id: 'motor', label: 'Двигун', shape: 'cylinder', pos: [0, 0, 0.2], size: [2.2, 2.2, 1.6], rot: [90, 0, 0], color: '#1f2937', explode: [0, 0, -1.5], info: 'Безщітковий двигун постійного струму.' },
    { id: 'hub', label: 'Маточина', shape: 'cylinder', pos: [0, 0, 1], size: [2.6, 2.6, 0.8], rot: [90, 0, 0], color: '#0f766e', explode: [0, 0, 2], info: 'На маточині закріплені лопаті.' },
    { id: 'blades', label: 'Лопаті', shape: 'torus', pos: [0, 0, 1], size: [6.6, 0.5, 6.6], rot: [90, 0, 0], color: '#14b8a6', explode: [0, 0, 3.5], info: 'Спрощено показані кільцем: при обертанні штовхають повітря вздовж осі.' },
  ],
  steps: [
    { title: 'Зібраний вентилятор', text: 'Повітря проходить крізь раму вздовж осі двигуна.' },
    { title: 'Двигун обертає маточину', highlight: ['motor', 'hub'], spin: [{ part: 'hub', axis: 'y', rpm: 60 }, { part: 'blades', axis: 'y', rpm: 60 }] },
    { title: 'Розбирання', explode: 1, text: 'Рама, двигун, маточина й лопаті окремо.' },
    { title: 'Що ламається найчастіше', explode: 0.4, highlight: ['motor'], ghost: ['frame'], text: 'Найчастіше зношується підшипник двигуна: тоді вентилятор шумить і обертається повільніше.' },
  ],
};

export const plotTemplate: Plot = {
  kind: 'plot', id: 'parabola', title: 'Парабола y = x² + c: рухайте c',
  x: [-5, 5], y: [-4, 10],
  params: [{ id: 'c', label: 'зсув c', min: -3, max: 5, step: 0.5, value: 0 }],
  curves: [
    { id: 'base', expr: 'x^2', label: 'y = x²', color: '#94a3b8' },
    { id: 'up', expr: 'x^2 + c', label: 'y = x² + c', color: '#0f766e' },
  ],
  points: [{ id: 'v', x: 0, y: 'c', label: 'вершина (0; {y})' }],
  steps: [
    { title: 'Графік y = x²', show: ['base'], text: 'Парабола симетрична відносно осі y, вершина в точці (0; 0).' },
    { title: 'Зсув угору на 3', show: ['base', 'up', 'v'], highlight: ['up'], set: { c: 3 }, text: 'Додавання числа піднімає графік: кожна точка зсувається на 3 вгору.' },
    { title: 'Спробуйте самі', show: ['base', 'up', 'v'], text: 'Рухайте повзунок c: від’ємне c опускає параболу.' },
  ],
};

export const geometryTemplate: Geometry = {
  kind: 'geometry', id: 'parallelogram-diagonals', title: 'Діагоналі паралелограма точкою перетину діляться навпіл',
  view: { x: [-1, 11], y: [-1, 7] },
  points: [
    { id: 'A', x: 1, y: 1, drag: true },
    { id: 'B', x: 3, y: 5, drag: true },
    { id: 'D', x: 8, y: 1, drag: true },
    { id: 'C', sum: ['B', 'A', 'D'] },
    { id: 'O', cross: ['A', 'C', 'B', 'D'] },
  ],
  shapes: [
    { id: 'abcd', type: 'polygon', pts: ['A', 'B', 'C', 'D'], fill: true },
    { id: 'ac', type: 'segment', pts: ['A', 'C'], color: '#b45309' },
    { id: 'bd', type: 'segment', pts: ['B', 'D'], color: '#7c3aed' },
  ],
  measures: [
    { id: 'ao', type: 'length', pts: ['A', 'O'] }, { id: 'oc', type: 'length', pts: ['O', 'C'] },
    { id: 'bo', type: 'length', pts: ['B', 'O'] }, { id: 'od', type: 'length', pts: ['O', 'D'] },
  ],
  steps: [
    { title: 'Паралелограм ABCD', show: ['A', 'B', 'C', 'D', 'abcd'], text: 'Протилежні сторони паралельні. Вершина C будується з A, B і D.' },
    { title: 'Діагоналі', show: ['A', 'B', 'C', 'D', 'O', 'abcd', 'ac', 'bd', 'ao', 'oc', 'bo', 'od'], highlight: ['ao', 'oc'], text: 'AO = OC і BO = OD: точка O — середина кожної діагоналі.' },
    { title: 'Інша форма — та сама властивість', move: { B: [5, 6], D: [9, 2] }, text: 'Форма змінилась, а рівності лишились. Перетягуйте вершини A, B, D самі.' },
  ],
};
