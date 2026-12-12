'use strict';
/*
 * Visuals: step-by-step SVG diagrams and WebGL 3D teardown models, no dependencies.
 * All text goes through textContent / createTextNode. The pure part (state folding,
 * geometry, matrices) has no DOM access and is unit-tested in Node.
 */
(function (root) {
  const SVGNS = 'http://www.w3.org/2000/svg';

  /* ───────── pure logic ───────── */

  /** Folds diagram steps 0..i into what is on screen at step i. */
  function diagramState(d, i) {
    const steps = d.steps;
    const k = Math.max(0, Math.min(i, steps.length - 1));
    const addedAt = new Map();
    steps.forEach((s, j) => (s.add || []).forEach((n) => { if (!addedAt.has(n)) addedAt.set(n, j); }));
    const visible = new Set(Object.keys(d.nodes).filter((n) => !addedAt.has(n)));
    const badge = {}; const note = {}; const metrics = {};
    const merge = (dst, src) => { for (const [key, v] of Object.entries(src || {})) { if (v === '') delete dst[key]; else dst[key] = v; } };
    for (let j = 0; j <= k; j++) {
      const s = steps[j];
      (s.add || []).forEach((n) => visible.add(n));
      (s.del || []).forEach((n) => visible.delete(n));
      merge(badge, s.badge); merge(note, s.note); merge(metrics, s.metrics);
    }
    const cur = steps[k] || { title: '' };
    const both = (p) => visible.has(p[0]) && visible.has(p[1]);
    return {
      index: k, step: cur, visible, badge, note, metrics,
      entered: new Set((cur.add || []).filter((n) => addedAt.get(n) === k)),
      edges: d.edges.filter(both),
      flow: (cur.flow || []).filter(both), back: (cur.back || []).filter(both),
      warn: (cur.warn || []).filter(both), cut: (cur.cut || []).filter(both),
      highlight: new Set(cur.highlight || []), bad: new Set(cur.bad || []), ok: new Set(cur.ok || []),
      panel: cur.panel || null,
    };
  }

  /** Folds model steps: explode and camera persist until changed, the rest is per step. */
  function modelState(m, i) {
    const k = Math.max(0, Math.min(i, m.steps.length - 1));
    let explode = 0; let camera = m.camera || { yaw: 30, pitch: 25, zoom: 1 };
    for (let j = 0; j <= k; j++) {
      const s = m.steps[j];
      if (typeof s.explode === 'number') explode = s.explode;
      if (s.camera) camera = s.camera;
    }
    const s = m.steps[k] || { title: '' };
    const ids = m.parts.map((p) => p.id);
    const hidden = new Set(s.show && s.show.length ? ids.filter((x) => !s.show.includes(x)) : []);
    (s.hide || []).forEach((x) => hidden.add(x));
    return { index: k, step: s, explode, camera, hidden, highlight: new Set(s.highlight || []), ghost: new Set(s.ghost || []), spin: s.spin || [] };
  }

  /** Bounding sphere of all parts (rotation-safe). */
  function sceneBounds(parts) {
    const lo = [Infinity, Infinity, Infinity]; const hi = [-Infinity, -Infinity, -Infinity];
    const rad = (p) => Math.hypot(p.size[0], p.size[1], p.size[2]) / 2;
    for (const p of parts) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p.pos[a] - rad(p)); hi[a] = Math.max(hi[a], p.pos[a] + rad(p)); }
    const center = [0, 1, 2].map((a) => (lo[a] + hi[a]) / 2);
    let radius = 0.5;
    for (const p of parts) radius = Math.max(radius, Math.hypot(p.pos[0] - center[0], p.pos[1] - center[1], p.pos[2] - center[2]) + rad(p));
    return { center, radius };
  }

  /** Explode offset: authored, or away from the model centre. */
  function explodeVector(p, b) {
    if (p.explode) return p.explode;
    const d = [p.pos[0] - b.center[0], p.pos[1] - b.center[1], p.pos[2] - b.center[2]];
    const len = Math.hypot(d[0], d[1], d[2]);
    const s = b.radius * 0.6;
    return len < 1e-6 ? [0, s, 0] : d.map((x) => (x / len) * s);
  }

  /* column-major 4x4 matrices */
  const M = {
    ident: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    mul(a, b) {
      const o = new Array(16);
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
        let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
      return o;
    },
    translate: (v) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, v[0], v[1], v[2], 1],
    scale: (v) => [v[0], 0, 0, 0, 0, v[1], 0, 0, 0, 0, v[2], 0, 0, 0, 0, 1],
    rotX(a) { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; },
    rotY(a) { const c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; },
    rotZ(a) { const c = Math.cos(a), s = Math.sin(a); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; },
    perspective(fovy, aspect, near, far) {
      const f = 1 / Math.tan(fovy / 2); const nf = 1 / (near - far);
      return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
    },
    lookAt(eye, at, up) {
      const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
      const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const z = norm(sub(eye, at)); const x = norm(cross(up, z)); const y = cross(z, x);
      return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
    },
    /** Inverse-transpose of the upper 3x3 (for normals), column-major 3x3. */
    normal3(m) {
      const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10];
      const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
      const det = a * A + b * B + c * C || 1e-9;
      const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((x) => x / det);
      return [inv[0], inv[3], inv[6], inv[1], inv[4], inv[7], inv[2], inv[5], inv[8]];
    },
    apply(m, v) { return [0, 1, 2, 3].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * (v[3] === undefined ? 1 : v[3])); },
  };
  const rad = (deg) => (deg * Math.PI) / 180;

  /** World matrix of a part: T(pos + explode) · R(rot) · spin(local axis) · S(size). */
  function partMatrix(p, b, explodeT, spinAngle, spinAxis) {
    const ev = explodeVector(p, b);
    const pos = [0, 1, 2].map((a) => p.pos[a] + ev[a] * explodeT);
    const r = p.rot || [0, 0, 0];
    let m = M.translate(pos);
    m = M.mul(m, M.rotZ(rad(r[2]))); m = M.mul(m, M.rotY(rad(r[1]))); m = M.mul(m, M.rotX(rad(r[0])));
    if (spinAngle) m = M.mul(m, spinAxis === 'x' ? M.rotX(spinAngle) : spinAxis === 'z' ? M.rotZ(spinAngle) : M.rotY(spinAngle));
    const sc = p.shape === 'torus' ? [p.size[0], p.size[0], p.size[2]] : p.size;
    return M.mul(m, M.scale(sc));
  }

  /** Unit geometry inside [-0.5, 0.5]³: positions, normals, indices. Torus needs thickness ratio k. */
  function geometry(shape, k) {
    const P = []; const N = []; const I = [];
    const v = (p, n) => { P.push(p[0], p[1], p[2]); N.push(n[0], n[1], n[2]); return P.length / 3 - 1; };
    if (shape === 'box') {
      const faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [0, 0, -1], [1, 0, 0]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]]];
      for (const [n, u, w] of faces) {
        const base = P.length / 3;
        for (const [su, sw] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) v([0, 1, 2].map((a) => n[a] * 0.5 + u[a] * su * 0.5 + w[a] * sw * 0.5), n);
        I.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    } else if (shape === 'cylinder' || shape === 'cone') {
      const seg = 40; const cone = shape === 'cone';
      for (let s = 0; s <= seg; s++) {
        const a = (s / seg) * Math.PI * 2; const c = Math.cos(a), si = Math.sin(a);
        const n = cone ? (() => { const l = Math.hypot(1, 0.5); return [c / l, 0.5 / l, si / l]; })() : [c, 0, si];
        v([c * 0.5, -0.5, si * 0.5], n); v(cone ? [0, 0.5, 0] : [c * 0.5, 0.5, si * 0.5], n);
      }
      for (let s = 0; s < seg; s++) { const a = s * 2; I.push(a, a + 1, a + 3, a, a + 3, a + 2); }
      const caps = cone ? [-1] : [-1, 1];
      for (const sy of caps) {
        const c0 = v([0, sy * 0.5, 0], [0, sy, 0]);
        const ring = [];
        for (let s = 0; s <= seg; s++) { const a = (s / seg) * Math.PI * 2; ring.push(v([Math.cos(a) * 0.5, sy * 0.5, Math.sin(a) * 0.5], [0, sy, 0])); }
        for (let s = 0; s < seg; s++) I.push(c0, ring[s], ring[s + 1]);
      }
    } else if (shape === 'sphere') {
      const lat = 18, lon = 32;
      for (let y = 0; y <= lat; y++) for (let x = 0; x <= lon; x++) {
        const t = (y / lat) * Math.PI, p = (x / lon) * Math.PI * 2;
        const n = [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)];
        v(n.map((q) => q * 0.5), n);
      }
      for (let y = 0; y < lat; y++) for (let x = 0; x < lon; x++) { const a = y * (lon + 1) + x, b = a + lon + 1; I.push(a, b, a + 1, b, b + 1, a + 1); }
    } else {
      const r = Math.max(0.02, Math.min(0.49, (k || 0.2) / 2)); const R = 0.5 - r; const seg = 48, tube = 16;
      for (let i = 0; i <= seg; i++) for (let j = 0; j <= tube; j++) {
        const u = (i / seg) * Math.PI * 2, w = (j / tube) * Math.PI * 2;
        const n = [Math.cos(w) * Math.cos(u), Math.sin(w), Math.cos(w) * Math.sin(u)];
        v([(R + r * Math.cos(w)) * Math.cos(u), r * Math.sin(w), (R + r * Math.cos(w)) * Math.sin(u)], n);
      }
      for (let i = 0; i < seg; i++) for (let j = 0; j < tube; j++) { const a = i * (tube + 1) + j, b = a + tube + 1; I.push(a, b, a + 1, b, b + 1, a + 1); }
    }
    return { positions: P, normals: N, indices: I };
  }

  /* ───────── DOM helpers ───────── */

  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) { if (kid == null || kid === false) continue; e.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
    return e;
  }
  function svg(tag, attrs, ...kids) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) e.setAttribute(k, String(v));
    for (const kid of kids.flat(Infinity)) { if (kid == null || kid === false) continue; e.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
    return e;
  }
  const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let uid = 0;

  /** Step controls shared by both viewers. */
  function player(o) {
    const n = o.steps.length;
    let range = [Math.max(0, o.from || 0), Math.min(n, o.to || n)];
    if (range[1] <= range[0]) range = [0, n];
    let i = Math.min(Math.max(o.start == null ? range[0] : o.start, range[0]), range[1] - 1);
    let timer = null;
    const caption = el('div', { class: 'vz-cap', 'aria-live': 'polite' });
    const prev = el('button', { type: 'button', onclick: () => go(i - 1) }, '← Назад');
    const next = el('button', { type: 'button', class: 'primary', onclick: () => go(i + 1) }, 'Далі →');
    const play = el('button', { type: 'button', onclick: () => toggle() }, 'Відтворити');
    const all = el('button', { type: 'button', class: 'link', onclick: () => { range = [0, n]; all.hidden = true; update(); } }, 'Усі кроки схеми');
    all.hidden = range[0] === 0 && range[1] === n;
    const counter = el('span', { class: 'vz-count' });
    const bar = el('div', { class: 'vz-controls' }, prev, next, play, counter, all);
    function stop() { if (timer) { clearInterval(timer); timer = null; play.textContent = 'Відтворити'; } }
    function toggle() {
      if (timer) { stop(); return; }
      if (i >= range[1] - 1) go(range[0]);
      play.textContent = 'Пауза';
      timer = setInterval(() => { if (!bar.isConnected || i >= range[1] - 1) { stop(); return; } go(i + 1); }, o.interval || 2600);
    }
    function go(k) { const j = Math.min(Math.max(k, range[0]), range[1] - 1); if (j === i && caption.firstChild) return; i = j; update(); o.onChange(i); }
    function update() {
      prev.disabled = i <= range[0]; next.disabled = i >= range[1] - 1;
      counter.textContent = `Крок ${i + 1} з ${n}`;
      const s = o.steps[i] || {};
      caption.replaceChildren(...[el('b', null, s.title || ''), o.showText !== false && s.text ? el('p', null, s.text) : null].filter(Boolean));
    }
    update();
    return { bar, caption, go, stop, get index() { return i; }, key(e) { if (e.key === 'ArrowRight') { go(i + 1); e.preventDefault(); } else if (e.key === 'ArrowLeft') { go(i - 1); e.preventDefault(); } } };
  }

  /* ───────── SVG diagram ───────── */

  const COL = 140, ROW = 100, NW = 120, NH = 56, PAD = 24;
  const ALIAS = { server: 'gear', svc: 'gear', worker: 'gear', cpu: 'gear', gw: 'flow', lb: 'flow', net: 'globe', region: 'globe', cdn: 'globe', dns: 'book', cache: 'bolt', topic: 'queue', log: 'doc', bell: 'flag', shield: 'lock', key: 'lock', box: 'node', ai: 'star', search: 'question', user: 'person', users: 'people', client: 'device', browser: 'device', phone: 'device', db: 'store', disk: 'store', vec: 'store' };
  const GLYPH = {
    person: 'M8 2a3 3 0 1 1 0 6a3 3 0 1 1 0-6zM2 15c0-3.3 2.7-5 6-5s6 1.7 6 5',
    people: 'M5.5 3a2.5 2.5 0 1 1 0 5a2.5 2.5 0 1 1 0-5zM11 4a2 2 0 1 1 0 4a2 2 0 1 1 0-4zM1 14c0-2.8 2-4.5 4.5-4.5S10 11.2 10 14M10 10c2.6-.4 5 1 5 4',
    device: 'M4 1h8v14H4zM7 12h2',
    doc: 'M3 1h7l3 3v11H3zM10 1v3h3M5 8h6M5 11h6',
    book: 'M2 3h5c1 0 1 1 1 1v10s0-1-1-1H2zM14 3H9c-1 0-1 1-1 1v10s0-1 1-1h5z',
    store: 'M2 4c0-1.7 12-1.7 12 0v8c0 1.7-12 1.7-12 0zM2 4c0 1.7 12 1.7 12 0',
    cloud: 'M4 13h8a3 3 0 0 0 0-6a4 4 0 0 0-7.6-1A3.5 3.5 0 0 0 4 13z',
    gear: 'M8 5a3 3 0 1 1 0 6a3 3 0 1 1 0-6zM8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.5 1.5M11.5 11.5L13 13M13 3l-1.5 1.5M4.5 11.5L3 13',
    bolt: 'M9 1L3 9h4l-1 6 6-8H8z',
    lock: 'M4 7h8v8H4zM5.5 7V5a2.5 2.5 0 0 1 5 0v2',
    chart: 'M2 14h12M4 12V8M8 12V4M12 12V6',
    flag: 'M3 15V2M3 2h9l-2 3 2 3H3',
    leaf: 'M3 13C3 6 8 3 14 2c-1 6-4 11-11 11zM3 13l6-6',
    heart: 'M8 14S2 10 2 5.5A3 3 0 0 1 8 4a3 3 0 0 1 6 1.5C14 10 8 14 8 14z',
    globe: 'M8 1a7 7 0 1 1 0 14A7 7 0 1 1 8 1zM1 8h14M8 1c2.5 2.5 2.5 11.5 0 14M8 1c-2.5 2.5-2.5 11.5 0 14',
    flow: 'M1 5h11M9 2l3 3-3 3M15 11H4M7 8l-3 3 3 3',
    queue: 'M2 4h12v8H2zM5 4v8M8 4v8M11 4v8',
    question: 'M5 5a3 3 0 1 1 4 2.8c-.7.3-1 .8-1 1.5V10M8 13v.5',
    star: 'M8 1l2 4.5 5 .5-3.8 3.3 1.1 4.9L8 11.8 3.7 14.2l1.1-4.9L1 6l5-.5z',
    node: 'M8 4a4 4 0 1 1 0 8a4 4 0 1 1 0-8z',
  };
  const glyphOf = (icon) => GLYPH[icon] ? icon : GLYPH[ALIAS[icon]] ? ALIAS[icon] : 'node';

  function mountDiagram(d, o = {}) {
    const id = ++uid;
    const xs = Object.values(d.nodes).map((n) => n.x); const ys = Object.values(d.nodes).map((n) => n.y);
    const W = (Math.max(...xs) + 1) * COL + PAD * 2; const H = (Math.max(...ys) + 1) * ROW + PAD * 2;
    const center = (n) => [PAD + n.x * COL + COL / 2, PAD + n.y * ROW + ROW / 2];
    const figure = el('figure', { class: 'vz vz-diagram', tabindex: '0', 'aria-roledescription': 'покрокова схема' });
    const title = el('figcaption', { class: 'vz-title' }, d.title);
    const stage = el('div', { class: 'vz-svgwrap' });
    const metricsRow = el('div', { class: 'vz-metrics' });
    const panel = el('div', { class: 'vz-panel' });
    const desc = el('p', { class: 'sr' });
    let prevVisible = null;
    const p = player({ steps: d.steps, from: o.from, to: o.to, start: o.start, showText: o.showText, onChange: draw });
    figure.addEventListener('keydown', (e) => { if (e.target === figure) p.key(e); });
    figure.append(title, stage, metricsRow, panel, p.caption, p.bar, desc);
    draw(p.index);
    return figure;

    function clip(a, b) {
      const [x1, y1] = center(a), [x2, y2] = center(b);
      const dx = x2 - x1, dy = y2 - y1;
      const t = (hx, hy) => Math.min(dx ? hx / Math.abs(dx) : Infinity, dy ? hy / Math.abs(dy) : Infinity);
      const ta = t(NW / 2 + 6, NH / 2 + 6), tb = t(NW / 2 + 10, NH / 2 + 10);
      return [x1 + dx * ta, y1 + dy * ta, x2 - dx * tb, y2 - dy * tb];
    }
    function line(pair, cls, offset, marker) {
      const a = d.nodes[pair[0]], b = d.nodes[pair[1]];
      let [x1, y1, x2, y2] = clip(a, b);
      if (offset) { const L = Math.hypot(x2 - x1, y2 - y1) || 1; const nx = -(y2 - y1) / L * offset, ny = (x2 - x1) / L * offset; x1 += nx; x2 += nx; y1 += ny; y2 += ny; }
      return { x1, y1, x2, y2, el: svg('line', { class: cls, x1, y1, x2, y2, 'marker-end': marker ? `url(#vz${id}-${marker})` : null }) };
    }
    function draw(i) {
      const st = diagramState(d, i);
      const reduce = reducedMotion();
      const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'vz-svg', role: 'img', 'aria-label': `${d.title}. Крок ${i + 1}: ${st.step.title}` });
      g.style.minWidth = `${Math.round(W * 0.72)}px`; // CSSOM, not a style attribute: CSP has no 'unsafe-inline'
      g.append(svg('defs', null, ['flow', 'back', 'warn'].map((k) => svg('marker', { id: `vz${id}-${k}`, viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse', class: `vz-mk-${k}` }, svg('path', { d: 'M0 0L10 5L0 10z' })))));
      const key = (p) => p.join('>');
      const active = new Set([...st.flow, ...st.back, ...st.warn, ...st.cut].map(key));
      for (const e of st.edges) if (!active.has(key(e)) && !active.has(key([e[1], e[0]]))) g.append(line(e, 'vz-edge').el);
      const has = (list, p) => list.some((q) => key(q) === key([p[1], p[0]]));
      for (const e of st.warn) g.append(line(e, 'vz-warn', 0, 'warn').el);
      for (const e of st.cut) { const l = line(e, 'vz-cut'); g.append(l.el, svg('text', { class: 'vz-cutmark', x: (l.x1 + l.x2) / 2, y: (l.y1 + l.y2) / 2 + 6, 'text-anchor': 'middle' }, '✕')); }
      const moving = (pairs, cls, marker, other) => {
        for (const e of pairs) {
          const l = line(e, cls, has(other, e) ? (cls === 'vz-flow' ? -7 : 7) : 0, marker);
          g.append(l.el);
          if (!reduce) {
            const dot = svg('circle', { r: 5, class: `vz-dot ${cls}-dot` });
            dot.append(svg('animateMotion', { dur: '1.4s', repeatCount: 'indefinite', path: `M${l.x1} ${l.y1}L${l.x2} ${l.y2}` }));
            g.append(dot);
          }
        }
      };
      moving(st.flow, 'vz-flow', 'flow', st.back);
      moving(st.back, 'vz-back', 'back', st.flow);
      for (const [nid, n] of Object.entries(d.nodes)) {
        if (!st.visible.has(nid)) continue;
        const [cx, cy] = center(n);
        const cls = ['vz-node', st.highlight.has(nid) && 'hl', st.bad.has(nid) && 'bad', st.ok.has(nid) && 'ok', (st.entered.has(nid) || (prevVisible && !prevVisible.has(nid))) && 'enter'].filter(Boolean).join(' ');
        const node = svg('g', { class: cls, transform: `translate(${cx - NW / 2} ${cy - NH / 2})` });
        node.append(svg('rect', { class: 'vz-box', width: NW, height: NH, rx: glyphOf(n.icon) === 'person' || glyphOf(n.icon) === 'people' ? NH / 2 : 12 }));
        node.append(svg('path', { class: 'vz-glyph', d: GLYPH[glyphOf(n.icon)], transform: 'translate(12 10)' }));
        const lines = n.label.split('\n').slice(0, 3);
        const t = svg('text', { class: 'vz-label', x: NW / 2 + 8, y: NH / 2 - (lines.length - 1) * 8.5 + 5, 'text-anchor': 'middle' });
        lines.forEach((ln, j) => t.append(svg('tspan', { x: NW / 2 + 8, dy: j ? 17 : 0 }, ln.length > 14 ? ln.slice(0, 13) + '…' : ln)));
        node.append(t);
        if (st.badge[nid]) {
          const txt = st.badge[nid]; const bw = Math.min(NW, txt.length * 7 + 16);
          node.append(svg('g', { class: 'vz-badge', transform: `translate(${NW - bw + 8} -12)` }, svg('rect', { width: bw, height: 22, rx: 11 }), svg('text', { x: bw / 2, y: 15, 'text-anchor': 'middle' }, txt)));
        }
        if (st.note[nid]) node.append(svg('text', { class: 'vz-note', x: NW / 2, y: NH + 18, 'text-anchor': 'middle' }, st.note[nid]));
        g.append(node);
      }
      stage.replaceChildren(g);
      prevVisible = st.visible;
      const labels = d.metrics || {};
      const ms = Object.entries(st.metrics).filter(([k]) => labels[k] !== undefined);
      metricsRow.replaceChildren(...ms.map(([k, v]) => el('span', { class: 'vz-metric' }, el('span', null, labels[k]), el('b', null, v))));
      metricsRow.hidden = !ms.length;
      panel.hidden = !st.panel;
      if (st.panel) panel.replaceChildren(el('b', null, st.panel.title), el('ul', null, st.panel.lines.map((x) => el('li', null, x))));
      const name = (nid) => d.nodes[nid].label.replace(/\n/g, ' ');
      desc.textContent = `На схемі: ${[...st.visible].map(name).join(', ')}.` + (st.flow.length ? ` Рух: ${st.flow.map((f) => `${name(f[0])} → ${name(f[1])}`).join('; ')}.` : '') + (st.back.length ? ` Відповідь: ${st.back.map((f) => `${name(f[0])} → ${name(f[1])}`).join('; ')}.` : '');
      if (o.onStep) o.onStep(i);
    }
  }

  /* ───────── WebGL 3D model ───────── */

  const VS = `attribute vec3 aPos; attribute vec3 aNor; uniform mat4 uMVP; uniform mat4 uModel; uniform mat3 uNormal; varying vec3 vN; varying vec3 vW;
void main(){ vN = normalize(uNormal * aNor); vW = (uModel * vec4(aPos, 1.0)).xyz; gl_Position = uMVP * vec4(aPos, 1.0); }`;
  const FS = `precision mediump float; uniform vec3 uColor; uniform float uAlpha; uniform float uGlow; uniform vec3 uEye; varying vec3 vN; varying vec3 vW;
void main(){ vec3 n = normalize(vN); vec3 l = normalize(vec3(0.45, 0.85, 0.35)); vec3 v = normalize(uEye - vW);
 float diff = max(dot(n, l), 0.0); float back = max(dot(n, -l), 0.0) * 0.25; float spec = pow(max(dot(reflect(-l, n), v), 0.0), 24.0) * 0.25;
 float rim = pow(1.0 - max(dot(n, v), 0.0), 2.0);
 vec3 c = uColor * (0.32 + 0.68 * diff + back) + spec + vec3(0.18, 0.83, 0.75) * rim * uGlow + uColor * 0.25 * uGlow;
 gl_FragColor = vec4(c, uAlpha); }`;
  const PICK_FS = `precision mediump float; uniform vec3 uColor; void main(){ gl_FragColor = vec4(uColor, 1.0); }`;

  function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; }
  const ease = (u) => 1 - Math.pow(1 - Math.min(1, Math.max(0, u)), 4);

  function mountModel(m, o = {}) {
    const figure = el('figure', { class: 'vz vz-3d', tabindex: '0', 'aria-roledescription': '3D-макет' });
    const title = el('figcaption', { class: 'vz-title' }, m.title);
    const canvas = el('canvas', { class: 'vz-canvas', role: 'img', 'aria-label': `${m.title}: 3D-макет. Перетягніть, щоб обертати; колесо або кнопки — масштаб.` });
    const tag = el('div', { class: 'vz-tag' }); tag.hidden = true;
    const stage = el('div', { class: 'vz-stage' }, canvas, tag);
    const info = el('div', { class: 'vz-info', 'aria-live': 'polite' });
    const list = el('div', { class: 'vz-parts', role: 'group', 'aria-label': 'Деталі' });
    const slider = el('input', { type: 'range', min: '0', max: '100', value: '0', 'aria-label': 'Розбирання' });
    const zoomIn = el('button', { type: 'button', 'aria-label': 'Наблизити', onclick: () => { cur.zoom = Math.min(5, cur.zoom * 1.2); camTween = null; kick(); } }, '+');
    const zoomOut = el('button', { type: 'button', 'aria-label': 'Віддалити', onclick: () => { cur.zoom = Math.max(0.2, cur.zoom / 1.2); camTween = null; kick(); } }, '−');
    const reset = el('button', { type: 'button', onclick: () => tweenCamera(modelState(m, p.index).camera) }, 'Скинути вигляд');
    const tools = el('div', { class: 'vz-tools' }, el('label', { class: 'vz-slider' }, el('span', null, 'Розбирання'), slider), zoomOut, zoomIn, reset);
    const p = player({ steps: m.steps, from: o.from, to: o.to, start: o.start, showText: false, onChange: (i) => applyStep(i) });
    figure.addEventListener('keydown', (e) => {
      if (e.target !== figure && e.target !== canvas) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') p.key(e);
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { cur.pitch = Math.max(-85, Math.min(85, cur.pitch + (e.key === 'ArrowUp' ? 5 : -5))); camTween = null; kick(); e.preventDefault(); }
    });
    canvas.setAttribute('tabindex', '0');
    figure.append(title, el('div', { class: 'vz-3dgrid' }, stage, list), tools, p.caption, info, p.bar);

    const bounds = sceneBounds(m.parts);
    // camera distance covers the fully exploded model too
    const viewRadius = m.parts.reduce((r, x) => { const ev = explodeVector(x, bounds); return Math.max(r, Math.hypot(...[0, 1, 2].map((a) => x.pos[a] + ev[a] - bounds.center[a])) + Math.hypot(...x.size) / 2); }, bounds.radius);
    const cur = { yaw: 30, pitch: 25, zoom: 1, explode: 0 };
    let camTween = null, expTween = null, stepStart = 0, state = modelState(m, p.index), selected = null, raf = 0;
    const partButtons = new Map();
    for (const part of m.parts) {
      const b = el('button', { type: 'button', class: 'vz-part', 'aria-pressed': 'false', onclick: () => select(selected === part.id ? null : part.id) }, el('i', { class: 'vz-swatch', 'aria-hidden': 'true' }), part.label);
      b.querySelector('i').style.background = part.color;
      partButtons.set(part.id, b); list.append(b);
    }

    const gl = (() => { try { return canvas.getContext('webgl', { antialias: true, alpha: true }); } catch { return null; } })();
    let prog = null, pickProg = null, fbo = null, fboSize = [0, 0];
    const buffers = new Map();
    if (!gl) {
      stage.replaceChildren(el('div', { class: 'vz-nogl' }, '3D-перегляд недоступний у цьому браузері (немає WebGL). Кроки й деталі доступні нижче.'));
    } else {
      prog = program(FS); pickProg = program(PICK_FS);
      gl.enable(gl.DEPTH_TEST);
      canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); stage.replaceChildren(el('div', { class: 'vz-nogl' }, '3D-контекст втрачено. Оновіть сторінку.')); });
      let drag = null;
      canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, yaw: cur.yaw, pitch: cur.pitch, moved: 0 }; canvas.setPointerCapture(e.pointerId); });
      canvas.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
        cur.yaw = drag.yaw - dx * 0.45; cur.pitch = Math.max(-85, Math.min(85, drag.pitch + dy * 0.45)); camTween = null; kick();
      });
      canvas.addEventListener('pointerup', (e) => { if (drag && drag.moved < 4) pickAt(e); drag = null; });
      canvas.addEventListener('wheel', (e) => { e.preventDefault(); cur.zoom = Math.max(0.2, Math.min(5, cur.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1))); camTween = null; kick(); }, { passive: false });
      if (typeof ResizeObserver === 'function') new ResizeObserver(() => kick()).observe(canvas);
    }
    slider.addEventListener('input', () => { cur.explode = Number(slider.value) / 100; expTween = null; kick(); });

    const st0 = modelState(m, p.index);
    Object.assign(cur, { yaw: st0.camera.yaw, pitch: st0.camera.pitch, zoom: st0.camera.zoom, explode: st0.explode });
    applyStep(p.index, true);
    return figure;

    function program(fs) {
      const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader'); return s; };
      const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(pr);
      const u = (n) => gl.getUniformLocation(pr, n);
      return { pr, aPos: gl.getAttribLocation(pr, 'aPos'), aNor: gl.getAttribLocation(pr, 'aNor'), uMVP: u('uMVP'), uModel: u('uModel'), uNormal: u('uNormal'), uColor: u('uColor'), uAlpha: u('uAlpha'), uGlow: u('uGlow'), uEye: u('uEye') };
    }
    function mesh(part) {
      const k = part.shape === 'torus' ? Math.round((part.size[1] / part.size[0]) * 100) / 100 : 0;
      const key = part.shape + k;
      if (!buffers.has(key)) {
        const g = geometry(part.shape, k);
        const mk = (data, target, Type) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, new Type(data), gl.STATIC_DRAW); return b; };
        buffers.set(key, { pos: mk(g.positions, gl.ARRAY_BUFFER, Float32Array), nor: mk(g.normals, gl.ARRAY_BUFFER, Float32Array), idx: mk(g.indices, gl.ELEMENT_ARRAY_BUFFER, Uint16Array), count: g.indices.length });
      }
      return buffers.get(key);
    }
    function applyStep(i, first) {
      state = modelState(m, i); stepStart = performance.now();
      if (!first) { tweenCamera(state.camera); expTween = { from: cur.explode, to: state.explode, t0: performance.now() }; }
      slider.value = String(Math.round(state.explode * 100));
      for (const [pid, b] of partButtons) { b.disabled = state.hidden.has(pid); b.classList.toggle('hl', state.highlight.has(pid)); }
      if (selected && state.hidden.has(selected)) selected = null;
      showInfo(); kick();
    }
    function tweenCamera(c) { camTween = { from: { yaw: cur.yaw, pitch: cur.pitch, zoom: cur.zoom }, to: c, t0: performance.now() }; kick(); }
    function select(pid) {
      selected = pid;
      for (const [id, b] of partButtons) b.setAttribute('aria-pressed', String(id === pid));
      showInfo(); kick();
    }
    function showInfo() {
      const part = selected && m.parts.find((x) => x.id === selected);
      const s = state.step;
      info.replaceChildren(...[part ? el('div', { class: 'vz-partinfo' }, el('b', null, part.label), part.info ? el('p', null, part.info) : null) : null, s.text ? el('p', null, s.text) : null].filter(Boolean));
    }
    function camera() {
      const d = (bounds.radius + (viewRadius - bounds.radius) * cur.explode) * 2.4 / cur.zoom; const y = rad(cur.yaw), pt = rad(cur.pitch);
      return [bounds.center[0] + d * Math.cos(pt) * Math.sin(y), bounds.center[1] + d * Math.sin(pt), bounds.center[2] + d * Math.cos(pt) * Math.cos(y)];
    }
    function matrices() {
      const dpr = Math.min(2, root.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      const eye = camera();
      const vp = M.mul(M.perspective(rad(40), w / h, bounds.radius * 0.05, bounds.radius * 30), M.lookAt(eye, bounds.center, [0, 1, 0]));
      return { w, h, eye, vp };
    }
    function spinOf(part, now) {
      const s = state.spin.find((x) => x.part === part.id);
      if (!s || reducedMotion()) return [0, 'y'];
      return [((now - stepStart) / 60000) * s.rpm * Math.PI * 2, s.axis];
    }
    function drawPart(pr, part, vp, now, color, alpha, glow, eye) {
      const [ang, axis] = spinOf(part, now);
      const model = partMatrix(part, bounds, cur.explode, ang, axis);
      const b = mesh(part);
      gl.uniformMatrix4fv(pr.uMVP, false, M.mul(vp, model));
      if (pr.uModel) gl.uniformMatrix4fv(pr.uModel, false, model);
      if (pr.uNormal) gl.uniformMatrix3fv(pr.uNormal, false, M.normal3(model));
      gl.uniform3fv(pr.uColor, color);
      if (pr.uAlpha) gl.uniform1f(pr.uAlpha, alpha);
      if (pr.uGlow) gl.uniform1f(pr.uGlow, glow);
      if (pr.uEye) gl.uniform3fv(pr.uEye, eye);
      gl.bindBuffer(gl.ARRAY_BUFFER, b.pos); gl.enableVertexAttribArray(pr.aPos); gl.vertexAttribPointer(pr.aPos, 3, gl.FLOAT, false, 0, 0);
      if (pr.aNor >= 0) { gl.bindBuffer(gl.ARRAY_BUFFER, b.nor); gl.enableVertexAttribArray(pr.aNor); gl.vertexAttribPointer(pr.aNor, 3, gl.FLOAT, false, 0, 0); }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b.idx);
      gl.drawElements(gl.TRIANGLES, b.count, gl.UNSIGNED_SHORT, 0);
    }
    function tick(now) {
      let busy = false;
      if (camTween) {
        const u = reducedMotion() ? 1 : (now - camTween.t0) / 600; const k = ease(u);
        for (const key of ['yaw', 'pitch', 'zoom']) cur[key] = camTween.from[key] + (camTween.to[key] - camTween.from[key]) * k;
        if (u >= 1) camTween = null; else busy = true;
      }
      if (expTween) {
        const u = reducedMotion() ? 1 : (now - expTween.t0) / 700;
        cur.explode = expTween.from + (expTween.to - expTween.from) * ease(u);
        if (u >= 1) expTween = null; else busy = true;
      }
      return busy;
    }
    function draw(now) {
      if (!gl) return;
      const { w, h, eye, vp } = matrices();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(prog.pr);
      const pulse = reducedMotion() ? 0.8 : 0.55 + 0.45 * Math.sin(now / 260);
      const visible = m.parts.filter((x) => !state.hidden.has(x.id));
      const glowOf = (x) => (x.id === selected ? 1 : state.highlight.has(x.id) ? pulse : 0);
      gl.disable(gl.BLEND); gl.depthMask(true);
      for (const x of visible) if (!state.ghost.has(x.id)) drawPart(prog, x, vp, now, hexRgb(x.color), 1, glowOf(x), eye);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      for (const x of visible) if (state.ghost.has(x.id)) drawPart(prog, x, vp, now, hexRgb(x.color), 0.22, glowOf(x), eye);
      gl.depthMask(true); gl.disable(gl.BLEND);
      placeTag(vp, w, h);
    }
    function placeTag(vp, w, h) {
      const part = selected && m.parts.find((x) => x.id === selected);
      if (!part) { tag.hidden = true; return; }
      const ev = explodeVector(part, bounds);
      const c = M.apply(vp, [0, 1, 2].map((a) => part.pos[a] + ev[a] * cur.explode));
      if (c[3] <= 0) { tag.hidden = true; return; }
      const dpr = w / Math.max(1, canvas.clientWidth);
      tag.hidden = false; tag.textContent = part.label;
      tag.style.transform = `translate(${((c[0] / c[3]) * 0.5 + 0.5) * (w / dpr)}px, ${(1 - ((c[1] / c[3]) * 0.5 + 0.5)) * (h / dpr)}px)`;
    }
    function pickAt(e) {
      if (!gl) return;
      const { w, h, eye, vp } = matrices();
      if (!fbo || fboSize[0] !== w || fboSize[1] !== h) {
        fbo = gl.createFramebuffer(); const tex = gl.createTexture(); const depth = gl.createRenderbuffer();
        gl.bindTexture(gl.TEXTURE_2D, tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.bindRenderbuffer(gl.RENDERBUFFER, depth); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
        fboSize = [w, h];
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(pickProg.pr); gl.disable(gl.BLEND);
      const now = performance.now();
      m.parts.forEach((x, idx) => { if (!state.hidden.has(x.id)) drawPart(pickProg, x, vp, now, [(idx + 1) / 255, 0, 0], 1, 0, eye); });
      const r = canvas.getBoundingClientRect(); const px = new Uint8Array(4);
      gl.readPixels(Math.round((e.clientX - r.left) * (w / r.width)), Math.round(h - (e.clientY - r.top) * (h / r.height)), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const part = px[0] ? m.parts[px[0] - 1] : null;
      select(part ? part.id : null);
    }
    function kick() { if (gl && !raf) raf = requestAnimationFrame(frame); }
    function frame(now) {
      raf = 0;
      if (!canvas.isConnected) return;
      const busy = tick(now);
      draw(now);
      const live = !reducedMotion() && (state.spin.length || state.highlight.size);
      if (busy || live) kick();
    }
  }

  /* ───────── function plots ───────── */

  /** What a plot shows at step i: visible curve/point ids and highlighted ones. */
  function plotState(p, i) {
    const st = p.steps[i] || {};
    const all = [...p.curves.map((c) => c.id), ...(p.points || []).map((q) => q.id)];
    return { visible: new Set(st.show && st.show.length ? st.show : all), highlight: new Set(st.highlight || []) };
  }

  /** Evaluates an expression tree from the server (numbers, variables, + − * / ^, sqrt, abs). No eval. */
  function evalNode(n, vars) {
    switch (n.t) {
      case 'num': return n.v;
      case 'var': return n.n in vars ? vars[n.n] : NaN;
      case 'neg': return -evalNode(n.a, vars);
      case 'fn': { const a = evalNode(n.a, vars); return n.f === 'sqrt' ? (a < 0 ? NaN : Math.sqrt(a)) : Math.abs(a); }
      case 'bin': {
        const a = evalNode(n.a, vars), b = evalNode(n.b, vars);
        switch (n.op) { case '+': return a + b; case '-': return a - b; case '*': return a * b; case '/': return b === 0 ? NaN : a / b; case '^': return Math.pow(a, b); }
      }
    }
    return NaN;
  }

  /** Polyline segments of y = f(x) on [x0, x1]; breaks at gaps and jumps (asymptotes). */
  function sampleCurve(n, vars, x0, x1, y0, y1, count = 240) {
    const segs = []; const span = y1 - y0;
    let cur = []; let prev;
    for (let i = 0; i <= count; i++) {
      const x = x0 + ((x1 - x0) * i) / count;
      const y = evalNode(n, Object.assign({}, vars, { x }));
      const ok = Number.isFinite(y) && y >= y0 - span * 3 && y <= y1 + span * 3;
      if (!ok || (prev !== undefined && Math.abs(y - prev) > span * 2)) { if (cur.length > 1) segs.push(cur); cur = []; }
      if (ok) cur.push([x, y]);
      prev = ok ? y : undefined;
    }
    if (cur.length > 1) segs.push(cur);
    return segs;
  }

  /** Round tick values (1, 2 or 5 × 10ⁿ) covering [min, max]. */
  function niceTicks(min, max, target = 8) {
    const raw = (max - min) / target;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 5, 10].map((k) => k * mag).find((v) => v >= raw) || mag * 10;
    const out = [];
    for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(Math.round(v / step) * step);
    return out;
  }

  const fmt = (v) => String(Math.round(v * 100) / 100).replace('.', ',').replace('-', '−');

  function mountPlot(p, o = {}) {
    const W = 560, H = 380, L = 36, R = 16, T = 16, B = 28;
    const sx = (x) => L + ((x - p.x[0]) / (p.x[1] - p.x[0])) * (W - L - R);
    const sy = (y) => H - B - ((y - p.y[0]) / (p.y[1] - p.y[0])) * (H - T - B);
    const ix = (px) => p.x[0] + ((px - L) / (W - L - R)) * (p.x[1] - p.x[0]);
    const ast = p.ast || { curves: {}, points: {} };
    const params = p.params || [];
    const vals = Object.fromEntries(params.map((q) => [q.id, q.value]));
    let st = plotState(p, 0); let shown = new Set(); let anim = null; let hoverX = null;

    const figure = el('figure', { class: 'vz vz-plot', tabindex: '0', 'aria-roledescription': 'інтерактивний графік' });
    const svgEl = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'vz-svg vz-plotsvg', role: 'img' });
    const stage = el('div', { class: 'vz-svgwrap' }, svgEl);
    const legend = el('ul', { class: 'vz-legend' });
    const readout = el('div', { class: 'vz-readout', 'aria-live': 'polite' });
    const sliders = params.map((q) => {
      const out = el('output', { class: 'vz-pval' });
      const input = el('input', { type: 'range', min: q.min, max: q.max, step: q.step, 'aria-label': q.label, oninput: () => { stopAnim(); vals[q.id] = Number(input.value); redraw(false); } });
      return { q, input, out, row: el('label', { class: 'vz-param' }, el('span', null, q.label), input, out) };
    });
    const controls = sliders.length ? el('div', { class: 'vz-params' }, sliders.map((s) => s.row)) : null;
    const pl = player({ steps: p.steps, from: o.from, to: o.to, start: o.start, showText: o.showText, onChange: go });
    figure.addEventListener('keydown', (e) => { if (e.target === figure) pl.key(e); });
    figure.append(el('figcaption', { class: 'vz-title' }, p.title), stage, readout, controls, legend, pl.caption, pl.bar);

    // static layer: grid, ticks, axes
    const grid = svg('g', { class: 'vz-grid' }); const ticks = svg('g');
    const ax = Math.min(H - B, Math.max(T, sy(0))), ay = Math.min(W - R, Math.max(L, sx(0)));
    for (const x of niceTicks(p.x[0], p.x[1])) {
      grid.append(svg('line', { x1: sx(x), x2: sx(x), y1: T, y2: H - B }));
      if (x !== 0 && x > p.x[0] && x < p.x[1]) ticks.append(svg('text', { class: 'vz-tick', x: sx(x), y: ax + 16, 'text-anchor': 'middle' }, fmt(x)));
    }
    for (const y of niceTicks(p.y[0], p.y[1], 6)) {
      grid.append(svg('line', { x1: L, x2: W - R, y1: sy(y), y2: sy(y) }));
      if (y !== 0 && y > p.y[0] && y < p.y[1]) ticks.append(svg('text', { class: 'vz-tick', x: ay - 6, y: sy(y) + 4, 'text-anchor': 'end' }, fmt(y)));
    }
    const clipId = 'vzclip' + (++uid);
    const dyn = svg('g'); const cursor = svg('g', { class: 'vz-cursor' });
    svgEl.append(grid, ticks,
      svg('line', { class: 'vz-axis', x1: L, x2: W - R, y1: ax, y2: ax }), svg('line', { class: 'vz-axis', x1: ay, x2: ay, y1: H - B, y2: T }),
      svg('text', { class: 'vz-axlabel', x: W - R - 4, y: ax - 6, 'text-anchor': 'end' }, 'x'), svg('text', { class: 'vz-axlabel', x: ay + 8, y: T + 12 }, 'y'),
      svg('clipPath', { id: clipId }, svg('rect', { x: L, y: T, width: W - L - R, height: H - T - B })), dyn, cursor);

    // pointer: read coordinates on the nearest visible curve (mouse, pen or finger)
    const toSvgX = (e) => { const r = svgEl.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * W; };
    svgEl.addEventListener('pointermove', (e) => { hoverX = ix(toSvgX(e)); drawCursor(); });
    svgEl.addEventListener('pointerdown', (e) => { hoverX = ix(toSvgX(e)); drawCursor(); });
    svgEl.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { hoverX = null; drawCursor(); } });

    go(pl.index);
    return figure;

    function stopAnim() { if (anim) { cancelAnimationFrame(anim); anim = null; } }

    function go(i) {
      st = plotState(p, i);
      const target = (p.steps[i] || {}).set || {};
      const from = Object.assign({}, vals);
      const keys = Object.keys(target).filter((k) => target[k] !== vals[k]);
      stopAnim();
      redraw(true);
      if (!keys.length) return;
      if (reducedMotion()) { for (const k of keys) vals[k] = target[k]; redraw(false); return; }
      const t0 = performance.now(), dur = 900;
      const tick = (now) => {
        if (!figure.isConnected) { anim = null; return; }
        const t = Math.min(1, (now - t0) / dur);
        for (const k of keys) vals[k] = from[k] + (target[k] - from[k]) * ease(t);
        redraw(false);
        anim = t < 1 ? requestAnimationFrame(tick) : null;
      };
      anim = requestAnimationFrame(tick);
    }

    function curveSegs(c) {
      const n = ast.curves[c.id]; if (!n) return [];
      const [a, b] = c.domain ? [Math.max(c.domain[0], p.x[0]), Math.min(c.domain[1], p.x[1])] : p.x;
      return a < b ? sampleCurve(n, vals, a, b, p.y[0], p.y[1]) : [];
    }
    function pointXY(q) {
      const e = ast.points[q.id] || {};
      return [e.x ? evalNode(e.x, vals) : q.x, e.y ? evalNode(e.y, vals) : q.y];
    }

    /** enter: the step changed, so curves that just appeared draw themselves in. */
    function redraw(enter) {
      const focus = st.highlight.size > 0;
      const g = svg('g', { 'clip-path': `url(#${clipId})` });
      const now = new Set();
      for (const c of p.curves) {
        if (!st.visible.has(c.id)) continue;
        now.add(c.id);
        const hl = st.highlight.has(c.id);
        const fresh = enter && !shown.has(c.id) && !reducedMotion();
        for (const seg of curveSegs(c)) {
          g.append(svg('polyline', { class: 'vz-curve' + (hl ? ' hl' : '') + (focus && !hl ? ' dim' : '') + (fresh ? ' enter' : ''), stroke: c.color, pathLength: fresh ? 1 : null, points: seg.map(([x, y]) => `${sx(x).toFixed(1)},${sy(y).toFixed(1)}`).join(' ') }));
        }
      }
      const pts = svg('g'); const boxes = [];
      for (const q of p.points || []) {
        if (!st.visible.has(q.id)) continue;
        now.add(q.id);
        const [x, y] = pointXY(q);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const hl = st.highlight.has(q.id);
        const label = q.label && /\{/.test(q.label) ? q.label.replace(/\{x\}/g, fmt(x)).replace(/\{y\}/g, fmt(y)) : q.label;
        pts.append(svg('circle', { class: 'vz-pt' + (hl ? ' hl' : ''), cx: sx(x), cy: sy(y), r: hl ? 6 : 4.5 }));
        if (label) {
          // first of four spots around the point whose box does not overlap labels already placed
          const w = label.length * 7.5, hgt = 16, cx = sx(x), cy = sy(y);
          const spots = [[cx + 8, cy - 8, 'start'], [cx + 8, cy + 20, 'start'], [cx - 8, cy - 8, 'end'], [cx - 8, cy + 20, 'end']];
          const box = ([tx, ty, an]) => { const x0 = an === 'end' ? tx - w : tx; return [x0, ty - hgt + 3, x0 + w, ty + 3]; };
          const hit = (a) => boxes.some((b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]);
          const spot = spots.find((sp) => !hit(box(sp))) || spots[0];
          boxes.push(box(spot));
          pts.append(svg('text', { class: 'vz-ptlabel', x: spot[0], y: spot[1], 'text-anchor': spot[2] }, label));
        }
      }
      shown = now;
      dyn.replaceChildren(g, pts);
      for (const s of sliders) { s.input.value = String(vals[s.q.id]); s.out.textContent = fmt(vals[s.q.id]); }
      svgEl.setAttribute('aria-label', `${p.title}. ${(p.steps[pl ? pl.index : 0] || {}).title || ''}${params.length ? '. ' + params.map((q) => `${q.id} = ${fmt(vals[q.id])}`).join(', ') : ''}`);
      legend.replaceChildren(...p.curves.filter((c) => st.visible.has(c.id)).map((c) => {
        const sw = el('i'); sw.style.background = c.color;
        return el('li', { class: st.highlight.has(c.id) ? 'hl' : null }, sw, c.label);
      }));
      drawCursor();
    }

    function drawCursor() {
      cursor.replaceChildren();
      if (hoverX == null || hoverX < p.x[0] || hoverX > p.x[1]) { readout.textContent = params.length ? 'Рухайте повзунки або ведіть по графіку, щоб бачити координати.' : 'Ведіть по графіку, щоб бачити координати.'; return; }
      let best = null;
      for (const c of p.curves) {
        if (!st.visible.has(c.id) || !ast.curves[c.id]) continue;
        if (c.domain && (hoverX < c.domain[0] || hoverX > c.domain[1])) continue;
        const y = evalNode(ast.curves[c.id], Object.assign({}, vals, { x: hoverX }));
        if (!Number.isFinite(y) || y < p.y[0] || y > p.y[1]) continue;
        if (!best || st.highlight.has(c.id)) best = { c, y };
      }
      cursor.append(svg('line', { x1: sx(hoverX), x2: sx(hoverX), y1: T, y2: H - B }));
      if (!best) { readout.textContent = `x = ${fmt(hoverX)}: графіка тут немає`; return; }
      cursor.append(svg('circle', { cx: sx(hoverX), cy: sy(best.y), r: 5, stroke: best.c.color }));
      readout.textContent = `${best.c.label}: x = ${fmt(hoverX)}, y = ${fmt(best.y)}`;
    }
  }

  /* ───────── geometry drawings ───────── */

  const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const areaOf = (ps) => Math.abs(ps.reduce((s, p, i) => { const q = ps[(i + 1) % ps.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
  const angleAt = (a, b, c) => { const u = sub(a, b), v = sub(c, b); const d = Math.hypot(...u) * Math.hypot(...v); return d ? Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / d))) * 180 / Math.PI : NaN; };

  /** Coordinates of every point for the given free-point positions (derived points follow). */
  function geoPoints(g, free) {
    const P = {};
    for (const p of g.points) {
      let v = [NaN, NaN];
      if ('x' in p) v = free[p.id] || [p.x, p.y];
      else if (p.mid) { const [a, b] = p.mid.map((k) => P[k]); v = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
      else if (p.sum) { const [a, b, c] = p.sum.map((k) => P[k]); v = [a[0] - b[0] + c[0], a[1] - b[1] + c[1]]; }
      else if (p.on) { const [a, b] = p.on.map((k) => P[k]); v = [a[0] + (b[0] - a[0]) * p.t, a[1] + (b[1] - a[1]) * p.t]; }
      else if (p.foot) {
        const [q, a, b] = p.foot.map((k) => P[k]); const d = sub(b, a); const l = d[0] * d[0] + d[1] * d[1];
        const t = l ? ((q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]) / l : 0; v = [a[0] + d[0] * t, a[1] + d[1] * t];
      } else if (p.cross) {
        const [a, b, c, d] = p.cross.map((k) => P[k]); const r = sub(b, a), s = sub(d, c); const den = r[0] * s[1] - r[1] * s[0];
        if (Math.abs(den) > 1e-12) { const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den; v = [a[0] + r[0] * t, a[1] + r[1] * t]; }
      }
      P[p.id] = v;
    }
    return P;
  }

  /** Circle through three points (circumcircle) and the inscribed circle of a triangle. */
  function circumcircle(a, b, c) {
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    if (Math.abs(d) < 1e-12) return null;
    const s = (p) => p[0] * p[0] + p[1] * p[1];
    const x = (s(a) * (b[1] - c[1]) + s(b) * (c[1] - a[1]) + s(c) * (a[1] - b[1])) / d;
    const y = (s(a) * (c[0] - b[0]) + s(b) * (a[0] - c[0]) + s(c) * (b[0] - a[0])) / d;
    return { c: [x, y], r: dist([x, y], a) };
  }
  function incircle(a, b, c) {
    const la = dist(b, c), lb = dist(a, c), lc = dist(a, b); const p = la + lb + lc;
    if (p < 1e-12) return null;
    return { c: [(la * a[0] + lb * b[0] + lc * c[0]) / p, (la * a[1] + lb * b[1] + lc * c[1]) / p], r: 2 * areaOf([a, b, c]) / p };
  }

  function geoMeasure(m, P) {
    const ps = m.pts.map((k) => P[k]);
    const name = m.label || (m.type === 'angle' ? `∠${m.pts.join('')}` : m.type === 'area' ? `S(${m.pts.join('')})` : m.type === 'perimeter' ? `P(${m.pts.join('')})` : m.pts.join(''));
    const v = m.type === 'length' ? dist(ps[0], ps[1]) : m.type === 'angle' ? angleAt(ps[0], ps[1], ps[2]) : m.type === 'area' ? areaOf(ps) : ps.reduce((s, p, i) => s + dist(p, ps[(i + 1) % ps.length]), 0);
    return { name, value: v, text: Number.isFinite(v) ? (m.type === 'angle' ? `${fmt(Math.round(v * 10) / 10)}°` : fmt(v)) : '—' };
  }

  function mountGeometry(g, o = {}) {
    const W = 560; const H = Math.round(W * (g.view.y[1] - g.view.y[0]) / (g.view.x[1] - g.view.x[0]));
    const k = W / (g.view.x[1] - g.view.x[0]);
    const sx = (x) => (x - g.view.x[0]) * k, sy = (y) => H - (y - g.view.y[0]) * k;
    const fx = (px) => g.view.x[0] + px / k, fy = (py) => g.view.y[0] + (H - py) / k;
    const free = {}; for (const p of g.points) if ('x' in p) free[p.id] = [p.x, p.y];
    const clampV = (v) => [Math.min(g.view.x[1], Math.max(g.view.x[0], v[0])), Math.min(g.view.y[1], Math.max(g.view.y[0], v[1]))];
    let st = { visible: new Set(), highlight: new Set() }; let anim = null; let shown = new Set();
    const all = [...g.points.map((p) => p.id), ...g.shapes.map((s) => s.id), ...(g.measures || []).map((m) => m.id)];

    const figure = el('figure', { class: 'vz vz-geo', tabindex: '0', 'aria-roledescription': 'інтерактивне креслення' });
    const svgEl = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'vz-svg vz-geosvg', role: 'group', 'aria-label': g.title });
    const panel = el('ul', { class: 'vz-measures', 'aria-live': 'polite' });
    const hint = el('p', { class: 'vz-readout' }, g.points.some((p) => p.drag) ? 'Перетягуйте виділені точки (або фокус на точці й стрілки): виміри перераховуються.' : '');
    const pl = player({ steps: g.steps, from: o.from, to: o.to, start: o.start, showText: o.showText, onChange: go });
    figure.addEventListener('keydown', (e) => { if (e.target === figure) pl.key(e); });
    figure.append(el('figcaption', { class: 'vz-title' }, g.title), el('div', { class: 'vz-svgwrap' }, svgEl), hint, panel, pl.caption, pl.bar);

    const grid = svg('g', { class: 'vz-grid' });
    const step = niceTicks(g.view.x[0], g.view.x[1], 10); const d = step.length > 1 ? step[1] - step[0] : 1;
    for (let x = Math.ceil(g.view.x[0] / d) * d; x <= g.view.x[1]; x += d) grid.append(svg('line', { x1: sx(x), x2: sx(x), y1: 0, y2: H }));
    for (let y = Math.ceil(g.view.y[0] / d) * d; y <= g.view.y[1]; y += d) grid.append(svg('line', { x1: 0, x2: W, y1: sy(y), y2: sy(y) }));
    const layer = svg('g'); const handles = svg('g');
    svgEl.append(grid, layer, handles);

    // drag handles for free points (mouse, touch, keyboard)
    let dragging = null;
    const toWorld = (e) => { const r = svgEl.getBoundingClientRect(); return [fx(((e.clientX - r.left) / r.width) * W), fy(((e.clientY - r.top) / r.height) * H)]; };
    svgEl.addEventListener('pointermove', (e) => { if (!dragging) return; free[dragging] = clampV(toWorld(e)); draw(false); });
    const endDrag = () => { dragging = null; };
    svgEl.addEventListener('pointerup', endDrag); svgEl.addEventListener('pointercancel', endDrag);

    go(pl.index);
    return figure;

    function go(i) {
      const s = g.steps[i] || {};
      st = { visible: new Set(s.show && s.show.length ? s.show : all), highlight: new Set(s.highlight || []) };
      if (anim) { cancelAnimationFrame(anim); anim = null; }
      draw(true);
      const move = s.move || {}; const keys = Object.keys(move);
      if (!keys.length) return;
      if (reducedMotion()) { for (const id of keys) free[id] = move[id]; draw(false); return; }
      const from = {}; for (const id of keys) from[id] = free[id].slice();
      const t0 = performance.now();
      const tick = (now) => {
        if (!figure.isConnected) { anim = null; return; }
        const t = Math.min(1, (now - t0) / 800); const e = ease(t);
        for (const id of keys) free[id] = [from[id][0] + (move[id][0] - from[id][0]) * e, from[id][1] + (move[id][1] - from[id][1]) * e];
        draw(false);
        anim = t < 1 ? requestAnimationFrame(tick) : null;
      };
      anim = requestAnimationFrame(tick);
    }

    function lineThrough(a, b, ray) {
      const dx = b[0] - a[0], dy = b[1] - a[1]; const L = Math.hypot(dx, dy) || 1; const far = (g.view.x[1] - g.view.x[0] + g.view.y[1] - g.view.y[0]) * 2;
      const u = [dx / L, dy / L];
      return [ray ? a : [a[0] - u[0] * far, a[1] - u[1] * far], [a[0] + u[0] * far, a[1] + u[1] * far]];
    }

    function draw(enter) {
      const P = geoPoints(g, free);
      const ok = (p) => p && Number.isFinite(p[0]) && Number.isFinite(p[1]);
      const focus = st.highlight.size > 0;
      const out = svg('g'); const now = new Set();
      for (const s of g.shapes) {
        if (!st.visible.has(s.id)) continue;
        const ps = s.pts.map((k) => P[k]); if (!ps.every(ok)) continue;
        const hl = st.highlight.has(s.id);
        const cls = 'vz-gshape' + (hl ? ' hl' : '') + (focus && !hl ? ' dim' : '') + (s.dashed ? ' dashed' : '') + (enter && !shown.has(s.id) && !reducedMotion() ? ' enter' : '');
        const col = s.color || '#0f766e';
        let el2 = null; let lab = null;
        if (s.type === 'segment' || s.type === 'line' || s.type === 'ray') {
          const [a, b] = s.type === 'segment' ? ps : lineThrough(ps[0], ps[1], s.type === 'ray');
          el2 = svg('line', { class: cls, x1: sx(a[0]), y1: sy(a[1]), x2: sx(b[0]), y2: sy(b[1]), stroke: col, pathLength: 1 });
          lab = [(ps[0][0] + ps[1][0]) / 2, (ps[0][1] + ps[1][1]) / 2];
        } else if (s.type === 'polygon') {
          el2 = svg('polygon', { class: cls + (s.fill ? ' fill' : ''), points: ps.map((p) => `${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(' '), stroke: col, fill: s.fill ? col : 'none', pathLength: 1 });
        } else if (s.type === 'angle') {
          const [a, b, c] = ps; const r = 26;
          const a1 = Math.atan2(a[1] - b[1], a[0] - b[0]), a2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
          let da = a2 - a1; while (da <= -Math.PI) da += 2 * Math.PI; while (da > Math.PI) da -= 2 * Math.PI;
          const p1 = [sx(b[0]) + r * Math.cos(a1), sy(b[1]) - r * Math.sin(a1)], p2 = [sx(b[0]) + r * Math.cos(a2), sy(b[1]) - r * Math.sin(a2)];
          el2 = svg('path', { class: cls.replace(' enter', ''), d: `M${p1[0].toFixed(1)},${p1[1].toFixed(1)} A${r},${r} 0 0 ${da > 0 ? 0 : 1} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`, stroke: col, fill: 'none' });
          const mid = a1 + da / 2; lab = null;
          out.append(el2); el2 = null;
          out.append(svg('text', { class: 'vz-glabel', x: sx(b[0]) + (r + 14) * Math.cos(mid), y: sy(b[1]) - (r + 14) * Math.sin(mid) + 4, 'text-anchor': 'middle' }, s.label || `${fmt(Math.round(angleAt(a, b, c)))}°`));
        } else {
          const circ = s.type === 'circle' ? { c: ps[0], r: dist(ps[0], ps[1]) } : s.type === 'circumcircle' ? circumcircle(...ps) : incircle(...ps);
          if (circ) el2 = svg('circle', { class: cls, cx: sx(circ.c[0]), cy: sy(circ.c[1]), r: circ.r * k, stroke: col, fill: 'none', pathLength: 1 });
        }
        if (el2) out.append(el2);
        if (s.label && lab && s.type !== 'angle') out.append(svg('text', { class: 'vz-glabel', x: sx(lab[0]) + 6, y: sy(lab[1]) - 6 }, s.label));
        now.add(s.id);
      }
      for (const p of g.points) {
        if (!st.visible.has(p.id) || !ok(P[p.id])) continue;
        const hl = st.highlight.has(p.id); const v = P[p.id];
        out.append(svg('circle', { class: 'vz-gpt' + (hl ? ' hl' : '') + (p.drag ? ' drag' : ''), cx: sx(v[0]), cy: sy(v[1]), r: p.drag ? 6 : 4.5 }));
        out.append(svg('text', { class: 'vz-ptlabel', x: sx(v[0]) + 8, y: sy(v[1]) - 8 }, p.label || p.id));
        now.add(p.id);
      }
      shown = now;
      layer.replaceChildren(out);
      // handles are kept between redraws so focus and pointer capture survive dragging
      for (const p of g.points) {
        if (!p.drag) continue;
        let h = handles.querySelector(`[data-pt="${p.id}"]`);
        const vis = st.visible.has(p.id) && ok(P[p.id]);
        if (!h) {
          h = svg('circle', { class: 'vz-handle', r: 16, tabindex: '0', role: 'slider', 'data-pt': p.id });
          h.addEventListener('pointerdown', (e) => { dragging = p.id; svgEl.setPointerCapture(e.pointerId); e.preventDefault(); });
          h.addEventListener('keydown', (e) => {
            const s = e.shiftKey ? 1 : (g.view.x[1] - g.view.x[0]) / 80;
            const dmap = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, s], ArrowDown: [0, -s] }[e.key];
            if (!dmap) return; e.preventDefault(); e.stopPropagation();
            free[p.id] = clampV([free[p.id][0] + dmap[0], free[p.id][1] + dmap[1]]); draw(false);
          });
          handles.append(h);
        }
        h.style.display = vis ? '' : 'none';
        if (vis) { h.setAttribute('cx', sx(P[p.id][0])); h.setAttribute('cy', sy(P[p.id][1])); h.setAttribute('aria-label', `Точка ${p.label || p.id}: (${fmt(P[p.id][0])}; ${fmt(P[p.id][1])}). Стрілки рухають точку`); h.setAttribute('aria-valuetext', `(${fmt(P[p.id][0])}; ${fmt(P[p.id][1])})`); }
      }
      panel.replaceChildren(...(g.measures || []).filter((m) => st.visible.has(m.id)).map((m) => {
        const r = geoMeasure(m, P);
        return el('li', { class: st.highlight.has(m.id) ? 'hl' : null }, el('span', null, r.name), el('b', null, r.text));
      }));
    }
  }

  function mount(v, o) { return v.kind === 'model3d' ? mountModel(v, o) : v.kind === 'plot' ? mountPlot(v, o) : v.kind === 'geometry' ? mountGeometry(v, o) : mountDiagram(v, o); }

  root.Visuals = { geoPoints, geoMeasure, circumcircle, incircle, mountGeometry, plotState, niceTicks, evalNode, sampleCurve, mountPlot, diagramState, modelState, sceneBounds, explodeVector, partMatrix, geometry, M, mount, mountDiagram, mountModel };
})(typeof window !== 'undefined' ? window : globalThis);
