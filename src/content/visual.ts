/**
 * Visuals: declarative interactive diagrams and 3D teardown models attached to lessons.
 * Everything here is plain data validated by `validateVisual`: the same check guards
 * course files, author edits from the UI and model-generated JSON.
 */
import type { Lesson } from './guide.js';
import { parseExpr, variables, type Node } from '../util/expr.js';

export type Pair = [string, string];
export type Vec3 = [number, number, number];

export interface DiagramNode { icon: string; label: string; x: number; y: number }
export interface DiagramStep {
  title: string;
  text?: string;
  /** Nodes that appear at this step (hidden before it). */
  add?: string[];
  /** Nodes removed from this step on. */
  del?: string[];
  /** Request flow along an edge (this step only). */
  flow?: Pair[];
  /** Response flow (this step only). */
  back?: Pair[];
  highlight?: string[];
  bad?: string[];
  ok?: string[];
  /** Slow or risky edges (this step only). */
  warn?: Pair[];
  /** Broken edges (this step only). */
  cut?: Pair[];
  /** Small label on a node; persists, empty string clears. */
  badge?: Record<string, string>;
  /** Note under a node; persists, empty string clears. */
  note?: Record<string, string>;
  /** Metric values keyed by `metrics` labels; persist. */
  metrics?: Record<string, string>;
  panel?: { title: string; lines: string[] };
}
export interface Diagram {
  kind: 'diagram';
  id: string;
  title: string;
  nodes: Record<string, DiagramNode>;
  edges: Pair[];
  /** Metric labels: key → caption. */
  metrics?: Record<string, string>;
  steps: DiagramStep[];
}

export type Shape = 'box' | 'cylinder' | 'sphere' | 'cone' | 'torus';
export interface Part {
  id: string;
  label: string;
  shape: Shape;
  /** Centre of the part. */
  pos: Vec3;
  /** Bounding box size (cylinder and cone axis is Y; torus lies in XZ, size[1] is tube thickness). */
  size: Vec3;
  /** Rotation in degrees around X, Y, Z. */
  rot?: Vec3;
  color: string;
  /** Offset at full explode; default is away from the model centre. */
  explode?: Vec3;
  info?: string;
}
export interface Camera { yaw: number; pitch: number; zoom: number }
export interface Spin { part: string; axis: 'x' | 'y' | 'z'; rpm: number }
export interface ModelStep {
  title: string;
  text?: string;
  /** Show only these parts (this step only). */
  show?: string[];
  /** Hide these parts (this step only). */
  hide?: string[];
  highlight?: string[];
  /** Semi-transparent parts (this step only). */
  ghost?: string[];
  /** 0 = assembled, 1 = fully exploded. Persists until changed. */
  explode?: number;
  spin?: Spin[];
  camera?: Camera;
}
export interface Model3d {
  kind: 'model3d';
  id: string;
  title: string;
  parts: Part[];
  camera?: Camera;
  steps: ModelStep[];
}

/** A function graph: y = expr(x, params), e.g. "k/x", "a*x^2 + c", "sqrt(x)". */
export interface PlotCurve { id: string; expr: string; label: string; color: string; /** Draw only on [from, to]. */ domain?: [number, number] }
/** A slider the learner moves; its one-letter id is a variable in the expressions. */
export interface PlotParam { id: string; label: string; min: number; max: number; step: number; value: number }
/** A marked point; coordinates are numbers or expressions of the parameters ("k/2"). */
export interface PlotPoint { id: string; x: number | string; y: number | string; label?: string }
export interface PlotStep {
  title: string;
  text?: string;
  /** Curves and points visible on this step (default: all). */
  show?: string[];
  highlight?: string[];
  /** Parameter values this step moves the sliders to (animated). */
  set?: Record<string, number>;
}
export interface Plot {
  kind: 'plot';
  id: string;
  title: string;
  /** Visible ranges [min, max]. */
  x: [number, number];
  y: [number, number];
  curves: PlotCurve[];
  params?: PlotParam[];
  points?: PlotPoint[];
  steps: PlotStep[];
}
/** Parsed expressions sent to the browser, so it evaluates trees and never parses or evals text. */
export interface PlotAst { curves: Record<string, Node>; points: Record<string, { x?: Node; y?: Node }> }

/**
 * An interactive geometric drawing: free points the learner drags, points built from them
 * (midpoint, fourth vertex of a parallelogram, foot of a perpendicular, intersection),
 * figures, and live measurements (lengths, angles, areas).
 */
export type GeoPoint =
  | { id: string; x: number; y: number; drag?: boolean; label?: string }
  | { id: string; mid: [string, string]; label?: string }
  | { id: string; sum: [string, string, string]; label?: string }
  | { id: string; on: [string, string]; t: number; label?: string }
  | { id: string; foot: [string, string, string]; label?: string }
  | { id: string; cross: [string, string, string, string]; label?: string };
export type GeoShapeType = 'segment' | 'line' | 'ray' | 'polygon' | 'circle' | 'circumcircle' | 'incircle' | 'angle';
export interface GeoShape { id: string; type: GeoShapeType; pts: string[]; color?: string; label?: string; dashed?: boolean; fill?: boolean }
export type GeoMeasureType = 'length' | 'angle' | 'area' | 'perimeter';
export interface GeoMeasure { id: string; type: GeoMeasureType; pts: string[]; label?: string }
export interface GeoStep { title: string; text?: string; show?: string[]; highlight?: string[]; move?: Record<string, [number, number]> }
export interface Geometry {
  kind: 'geometry';
  id: string;
  title: string;
  view: { x: [number, number]; y: [number, number] };
  points: GeoPoint[];
  shapes: GeoShape[];
  measures?: GeoMeasure[];
  steps: GeoStep[];
}
const GEO_SHAPES: Record<GeoShapeType, [number, number]> = { segment: [2, 2], line: [2, 2], ray: [2, 2], polygon: [3, 12], circle: [2, 2], circumcircle: [3, 3], incircle: [3, 3], angle: [3, 3] };
const GEO_MEASURES: Record<GeoMeasureType, [number, number]> = { length: [2, 2], angle: [3, 3], area: [3, 12], perimeter: [3, 12] };

export type Visual = Diagram | Model3d | Plot | Geometry;
export type VisualSource = 'lesson' | 'content' | 'user';

export const LIMITS = { nodes: 60, edges: 120, steps: 80, parts: 80, text: 2000, label: 200, coord: 100 } as const;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SHAPES: Shape[] = ['box', 'cylinder', 'sphere', 'cone', 'torus'];

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Validates and normalises a visual. Returns the clean value or a list of human-readable errors. */
export function validateVisual(input: unknown): { value?: Visual; errors: string[] } {
  const errors: string[] = [];
  const err = (m: string) => { if (errors.length < 50) errors.push(m); };
  if (!isObj(input)) return { errors: ['Візуал має бути JSON-об’єктом'] };

  const str = (v: unknown, path: string, max: number = LIMITS.label, required = true): string | undefined => {
    if (v === undefined && !required) return undefined;
    if (typeof v !== 'string' || (required && !v.trim())) { err(`${path}: непорожній рядок`); return undefined; }
    if (v.length > max) { err(`${path}: довше ${max} символів`); return v.slice(0, max); }
    return v;
  };
  const id = (v: unknown, path: string): string | undefined => {
    if (typeof v !== 'string' || !ID_RE.test(v)) { err(`${path}: ідентифікатор з латиниці, цифр, «_» або «-», до 40 символів`); return undefined; }
    return v;
  };
  const num = (v: unknown, path: string, min: number, max: number): number | undefined => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) { err(`${path}: число від ${min} до ${max}`); return undefined; }
    return v;
  };
  const vec = (v: unknown, path: string, min: number, max: number): Vec3 | undefined => {
    if (!Array.isArray(v) || v.length !== 3) { err(`${path}: масив із трьох чисел`); return undefined; }
    const out = v.map((x, i) => num(x, `${path}[${i}]`, min, max));
    return out.every((x) => x !== undefined) ? (out as Vec3) : undefined;
  };
  const list = (v: unknown, path: string, max: number): unknown[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) { err(`${path}: масив`); return []; }
    if (v.length > max) err(`${path}: не більше ${max} елементів`);
    return v.slice(0, max);
  };
  const idList = (v: unknown, path: string, known: Set<string>): string[] | undefined => {
    if (v === undefined) return undefined;
    const out: string[] = [];
    list(v, path, 200).forEach((x, i) => {
      const s = id(x, `${path}[${i}]`);
      if (s && !known.has(s)) err(`${path}[${i}]: невідомий елемент «${s}»`);
      else if (s) out.push(s);
    });
    return out;
  };
  const textMap = (v: unknown, path: string, known?: Set<string>): Record<string, string> | undefined => {
    if (v === undefined) return undefined;
    if (!isObj(v)) { err(`${path}: об’єкт`); return undefined; }
    const out: Record<string, string> = {};
    for (const [k, x] of Object.entries(v).slice(0, 100)) {
      if (!ID_RE.test(k)) { err(`${path}: некоректний ключ «${k.slice(0, 40)}»`); continue; }
      if (known && !known.has(k)) { err(`${path}.${k}: невідомий елемент`); continue; }
      if (typeof x !== 'string' || x.length > LIMITS.label) { err(`${path}.${k}: рядок до ${LIMITS.label} символів`); continue; }
      out[k] = x;
    }
    return out;
  };

  const kind = input['kind'];
  const vid = id(input['id'], 'id');
  const title = str(input['title'], 'title');

  if (kind === 'diagram') {
    const nodes: Record<string, DiagramNode> = {};
    const rawNodes = input['nodes'];
    if (!isObj(rawNodes) || !Object.keys(rawNodes).length) err('nodes: непорожній об’єкт «id → вузол»');
    else {
      const entries = Object.entries(rawNodes);
      if (entries.length > LIMITS.nodes) err(`nodes: не більше ${LIMITS.nodes}`);
      for (const [k, n] of entries.slice(0, LIMITS.nodes)) {
        const p = `nodes.${k.slice(0, 40)}`;
        if (!ID_RE.test(k)) { err(`${p}: некоректний ідентифікатор`); continue; }
        if (!isObj(n)) { err(`${p}: об’єкт {icon, label, x, y}`); continue; }
        const icon = id(n['icon'], `${p}.icon`); const label = str(n['label'], `${p}.label`);
        const x = num(n['x'], `${p}.x`, 0, 11); const y = num(n['y'], `${p}.y`, 0, 7);
        if (icon && label !== undefined && x !== undefined && y !== undefined) nodes[k] = { icon, label, x, y };
      }
    }
    const known = new Set(Object.keys(nodes));
    const pair = (v: unknown, path: string): Pair | undefined => {
      if (!Array.isArray(v) || v.length !== 2) { err(`${path}: пара ["з", "до"]`); return undefined; }
      const a = id(v[0], `${path}[0]`); const b = id(v[1], `${path}[1]`);
      if (!a || !b) return undefined;
      if (!known.has(a) || !known.has(b)) { err(`${path}: невідомий вузол у парі «${a}» → «${b}»`); return undefined; }
      return [a, b];
    };
    const pairs = (v: unknown, path: string, max: number): Pair[] | undefined => v === undefined ? undefined : list(v, path, max).map((x, i) => pair(x, `${path}[${i}]`)).filter((x): x is Pair => !!x);
    const edges = pairs(input['edges'], 'edges', LIMITS.edges) ?? [];
    const metrics = textMap(input['metrics'], 'metrics');
    const metricKeys = new Set(Object.keys(metrics ?? {}));
    const rawSteps = list(input['steps'], 'steps', LIMITS.steps);
    if (!rawSteps.length) err('steps: принаймні один крок');
    const steps: DiagramStep[] = [];
    rawSteps.forEach((s, i) => {
      const p = `steps[${i}]`;
      if (!isObj(s)) { err(`${p}: об’єкт`); return; }
      const st: DiagramStep = { title: str(s['title'], `${p}.title`) ?? '' };
      const text = str(s['text'], `${p}.text`, LIMITS.text, false); if (text) st.text = text;
      for (const k of ['add', 'del', 'highlight', 'bad', 'ok'] as const) { const v = idList(s[k], `${p}.${k}`, known); if (v?.length) st[k] = v; }
      for (const k of ['flow', 'back', 'warn', 'cut'] as const) { const v = pairs(s[k], `${p}.${k}`, 40); if (v?.length) st[k] = v; }
      for (const k of ['badge', 'note'] as const) { const v = textMap(s[k], `${p}.${k}`, known); if (v && Object.keys(v).length) st[k] = v; }
      const m = textMap(s['metrics'], `${p}.metrics`, metricKeys); if (m && Object.keys(m).length) st.metrics = m;
      if (s['panel'] !== undefined) {
        const pn = s['panel'];
        if (!isObj(pn)) err(`${p}.panel: об’єкт {title, lines}`);
        else {
          const pt = str(pn['title'], `${p}.panel.title`);
          const lines = list(pn['lines'], `${p}.panel.lines`, 12).map((x, j) => str(x, `${p}.panel.lines[${j}]`)).filter((x): x is string => x !== undefined);
          if (pt) st.panel = { title: pt, lines };
        }
      }
      steps.push(st);
    });
    if (errors.length || !vid || !title) return { errors: errors.length ? errors : ['id і title обов’язкові'] };
    return { value: { kind, id: vid, title, nodes, edges, ...(metrics && Object.keys(metrics).length ? { metrics } : {}), steps }, errors };
  }

  if (kind === 'model3d') {
    const parts: Part[] = [];
    const rawParts = list(input['parts'], 'parts', LIMITS.parts);
    if (!rawParts.length) err('parts: принаймні одна деталь');
    const seen = new Set<string>();
    const C = LIMITS.coord;
    rawParts.forEach((x, i) => {
      const p = `parts[${i}]`;
      if (!isObj(x)) { err(`${p}: об’єкт`); return; }
      const pid = id(x['id'], `${p}.id`);
      if (pid && seen.has(pid)) err(`${p}.id: повтор «${pid}»`);
      const label = str(x['label'], `${p}.label`);
      const shape = x['shape'];
      if (typeof shape !== 'string' || !SHAPES.includes(shape as Shape)) err(`${p}.shape: одне з ${SHAPES.join(', ')}`);
      const pos = vec(x['pos'], `${p}.pos`, -C, C);
      const size = vec(x['size'], `${p}.size`, 0.001, C);
      const rot = x['rot'] === undefined ? undefined : vec(x['rot'], `${p}.rot`, -360, 360);
      const color = x['color'];
      if (typeof color !== 'string' || !COLOR_RE.test(color)) err(`${p}.color: колір у форматі #rrggbb`);
      const explode = x['explode'] === undefined ? undefined : vec(x['explode'], `${p}.explode`, -C, C);
      const info = str(x['info'], `${p}.info`, LIMITS.text, false);
      if (pid && !seen.has(pid) && label !== undefined && pos && size && typeof color === 'string' && COLOR_RE.test(color) && SHAPES.includes(shape as Shape)) {
        seen.add(pid);
        parts.push({ id: pid, label, shape: shape as Shape, pos, size, ...(rot ? { rot } : {}), color: color.toLowerCase(), ...(explode ? { explode } : {}), ...(info ? { info } : {}) });
      }
    });
    const known = new Set(parts.map((p) => p.id));
    const cam = (v: unknown, path: string): Camera | undefined => {
      if (v === undefined) return undefined;
      if (!isObj(v)) { err(`${path}: об’єкт {yaw, pitch, zoom}`); return undefined; }
      const yaw = num(v['yaw'], `${path}.yaw`, -360, 360); const pitch = num(v['pitch'], `${path}.pitch`, -89, 89); const zoom = num(v['zoom'], `${path}.zoom`, 0.2, 5);
      return yaw !== undefined && pitch !== undefined && zoom !== undefined ? { yaw, pitch, zoom } : undefined;
    };
    const camera = cam(input['camera'], 'camera');
    const rawSteps = list(input['steps'], 'steps', LIMITS.steps);
    if (!rawSteps.length) err('steps: принаймні один крок');
    const steps: ModelStep[] = [];
    rawSteps.forEach((s, i) => {
      const p = `steps[${i}]`;
      if (!isObj(s)) { err(`${p}: об’єкт`); return; }
      const st: ModelStep = { title: str(s['title'], `${p}.title`) ?? '' };
      const text = str(s['text'], `${p}.text`, LIMITS.text, false); if (text) st.text = text;
      for (const k of ['show', 'hide', 'highlight', 'ghost'] as const) { const v = idList(s[k], `${p}.${k}`, known); if (v?.length) st[k] = v; }
      if (s['explode'] !== undefined) { const e = num(s['explode'], `${p}.explode`, 0, 1); if (e !== undefined) st.explode = e; }
      if (s['spin'] !== undefined) {
        const spins: Spin[] = [];
        list(s['spin'], `${p}.spin`, 20).forEach((x, j) => {
          const q = `${p}.spin[${j}]`;
          if (!isObj(x)) { err(`${q}: об’єкт {part, axis, rpm}`); return; }
          const part = id(x['part'], `${q}.part`);
          if (part && !known.has(part)) { err(`${q}.part: невідома деталь «${part}»`); return; }
          const axis = x['axis'];
          if (axis !== 'x' && axis !== 'y' && axis !== 'z') { err(`${q}.axis: x, y або z`); return; }
          const rpm = num(x['rpm'], `${q}.rpm`, -600, 600);
          if (part && rpm !== undefined) spins.push({ part, axis, rpm });
        });
        if (spins.length) st.spin = spins;
      }
      const c = cam(s['camera'], `${p}.camera`); if (c) st.camera = c;
      steps.push(st);
    });
    if (errors.length || !vid || !title) return { errors: errors.length ? errors : ['id і title обов’язкові'] };
    return { value: { kind, id: vid, title, parts, ...(camera ? { camera } : {}), steps }, errors };
  }

  if (kind === 'plot') {
    const range = (v: unknown, path: string): [number, number] | undefined => {
      if (!Array.isArray(v) || v.length !== 2) { err(`${path}: [min, max]`); return undefined; }
      const a = num(v[0], `${path}[0]`, -1e6, 1e6), b = num(v[1], `${path}[1]`, -1e6, 1e6);
      if (a === undefined || b === undefined) return undefined;
      if (a >= b) { err(`${path}: min має бути менше за max`); return undefined; }
      return [a, b];
    };
    const x = range(input['x'], 'x'); const y = range(input['y'], 'y');
    const ids = new Set<string>();
    const params: PlotParam[] = [];
    list(input['params'], 'params', 4).forEach((pr, i) => {
      const q = `params[${i}]`;
      if (!isObj(pr)) { err(`${q}: об’єкт {id, label, min, max, step, value}`); return; }
      const pid = typeof pr['id'] === 'string' && /^[a-wyz]$/.test(pr['id']) ? pr['id'] : (err(`${q}.id: одна латинська літера, крім x`), undefined);
      if (pid && params.some((o) => o.id === pid)) err(`${q}.id: повтор «${pid}»`);
      const label = str(pr['label'], `${q}.label`, LIMITS.label);
      const min = num(pr['min'], `${q}.min`, -1e6, 1e6), max = num(pr['max'], `${q}.max`, -1e6, 1e6);
      const st = num(pr['step'], `${q}.step`, 1e-6, 1e6), value = num(pr['value'], `${q}.value`, -1e6, 1e6);
      if (min !== undefined && max !== undefined && min >= max) err(`${q}: min має бути менше за max`);
      if (value !== undefined && min !== undefined && max !== undefined && (value < min || value > max)) err(`${q}.value: у межах [min, max]`);
      if (pid && label && min !== undefined && max !== undefined && st !== undefined && value !== undefined) params.push({ id: pid, label, min, max, step: st, value });
    });
    const pids = new Set(params.map((o) => o.id));
    const exprOk = (src: string, path: string, allowX: boolean): boolean => {
      try {
        const bad = [...variables(parseExpr(src))].filter((v) => !(allowX && v === 'x') && !pids.has(v));
        if (bad.length) { err(`${path}: невідомі змінні ${bad.join(', ')} (дозволено: ${[...(allowX ? ['x'] : []), ...pids].join(', ') || 'лише числа'})`); return false; }
        return true;
      } catch (e) { err(`${path}: ${(e as Error).message}`); return false; }
    };
    const curves: PlotCurve[] = [];
    const rawCurves = list(input['curves'], 'curves', 12);
    if (!rawCurves.length) err('curves: принаймні один графік');
    rawCurves.forEach((c, i) => {
      const q = `curves[${i}]`;
      if (!isObj(c)) { err(`${q}: об’єкт {id, expr, label, color}`); return; }
      const cid = id(c['id'], `${q}.id`);
      if (cid && ids.has(cid)) err(`${q}.id: повтор «${cid}»`);
      const expr = str(c['expr'], `${q}.expr`, 200);
      if (expr) exprOk(expr, `${q}.expr`, true);
      const label = str(c['label'], `${q}.label`);
      const color = typeof c['color'] === 'string' && COLOR_RE.test(c['color']) ? c['color'] : (err(`${q}.color: #rrggbb`), undefined);
      const domain = c['domain'] === undefined ? undefined : range(c['domain'], `${q}.domain`);
      if (cid && expr && label && color) { ids.add(cid); curves.push({ id: cid, expr, label, color, ...(domain ? { domain } : {}) }); }
    });
    const points: PlotPoint[] = [];
    list(input['points'], 'points', 40).forEach((pt, i) => {
      const q = `points[${i}]`;
      if (!isObj(pt)) { err(`${q}: об’єкт {id, x, y, label?}`); return; }
      const pid = id(pt['id'], `${q}.id`);
      if (pid && ids.has(pid)) err(`${q}.id: повтор «${pid}»`);
      const coord = (v: unknown, path: string): number | string | undefined => typeof v === 'string' ? (exprOk(v, path, false) ? v : undefined) : num(v, path, -1e6, 1e6);
      const px = coord(pt['x'], `${q}.x`), py = coord(pt['y'], `${q}.y`);
      const label = str(pt['label'], `${q}.label`, LIMITS.label, false);
      if (pid && px !== undefined && py !== undefined) { ids.add(pid); points.push({ id: pid, x: px, y: py, ...(label ? { label } : {}) }); }
    });
    const rawSteps = list(input['steps'], 'steps', LIMITS.steps);
    if (!rawSteps.length) err('steps: принаймні один крок');
    const steps: PlotStep[] = [];
    rawSteps.forEach((st, i) => {
      const q = `steps[${i}]`;
      if (!isObj(st)) { err(`${q}: об’єкт`); return; }
      const out: PlotStep = { title: str(st['title'], `${q}.title`) ?? '' };
      const text = str(st['text'], `${q}.text`, LIMITS.text, false); if (text) out.text = text;
      for (const k of ['show', 'highlight'] as const) { const v = idList(st[k], `${q}.${k}`, ids); if (v?.length) out[k] = v; }
      if (st['set'] !== undefined) {
        if (!isObj(st['set'])) err(`${q}.set: об’єкт {параметр: значення}`);
        else {
          const set: Record<string, number> = {};
          for (const [k, v] of Object.entries(st['set'])) {
            const pr = params.find((o) => o.id === k);
            if (!pr) { err(`${q}.set: невідомий параметр «${k}»`); continue; }
            const n = num(v, `${q}.set.${k}`, pr.min, pr.max); if (n !== undefined) set[k] = n;
          }
          if (Object.keys(set).length) out.set = set;
        }
      }
      steps.push(out);
    });
    if (errors.length || !vid || !title || !x || !y) return { errors: errors.length ? errors : ['id і title обов’язкові'] };
    return { value: { kind, id: vid, title, x, y, curves, ...(params.length ? { params } : {}), ...(points.length ? { points } : {}), steps }, errors };
  }

  if (kind === 'geometry') {
    const view = isObj(input['view']) ? input['view'] : (err('view: {x: [min, max], y: [min, max]}'), {} as Record<string, unknown>);
    const span = (v: unknown, path: string): [number, number] | undefined => {
      if (!Array.isArray(v) || v.length !== 2) { err(`${path}: [min, max]`); return undefined; }
      const a = num(v[0], `${path}[0]`, -1000, 1000), b = num(v[1], `${path}[1]`, -1000, 1000);
      if (a === undefined || b === undefined) return undefined;
      if (a >= b) { err(`${path}: min має бути менше за max`); return undefined; }
      return [a, b];
    };
    const vx = span(view['x'], 'view.x'), vy = span(view['y'], 'view.y');
    const pids = new Set<string>(); const all = new Set<string>();
    const refs = (v: unknown, n: number, path: string): string[] | undefined => {
      if (!Array.isArray(v) || v.length !== n || !v.every((x) => typeof x === 'string')) { err(`${path}: ${n} id точок`); return undefined; }
      const bad = (v as string[]).filter((x) => !pids.has(x));
      if (bad.length) { err(`${path}: невідомі або ще не визначені точки ${bad.join(', ')}`); return undefined; }
      return v as string[];
    };
    const points: GeoPoint[] = [];
    list(input['points'], 'points', 40).forEach((pt, i) => {
      const q = `points[${i}]`;
      if (!isObj(pt)) { err(`${q}: об’єкт`); return; }
      const pid = id(pt['id'], `${q}.id`);
      if (!pid) return;
      if (pids.has(pid)) { err(`${q}.id: повтор «${pid}»`); return; }
      const label = str(pt['label'], `${q}.label`, 40, false);
      const lab = label ? { label } : {};
      let out: GeoPoint | undefined;
      if (pt['x'] !== undefined || pt['y'] !== undefined) {
        const x = num(pt['x'], `${q}.x`, -1000, 1000), y = num(pt['y'], `${q}.y`, -1000, 1000);
        if (x !== undefined && y !== undefined) out = { id: pid, x, y, ...(pt['drag'] === true ? { drag: true } : {}), ...lab };
      } else if (pt['mid'] !== undefined) { const r = refs(pt['mid'], 2, `${q}.mid`); if (r) out = { id: pid, mid: r as [string, string], ...lab }; }
      else if (pt['sum'] !== undefined) { const r = refs(pt['sum'], 3, `${q}.sum`); if (r) out = { id: pid, sum: r as [string, string, string], ...lab }; }
      else if (pt['on'] !== undefined) {
        const r = refs(pt['on'], 2, `${q}.on`); const t = num(pt['t'], `${q}.t`, -10, 10);
        if (r && t !== undefined) out = { id: pid, on: r as [string, string], t, ...lab };
      }
      else if (pt['foot'] !== undefined) { const r = refs(pt['foot'], 3, `${q}.foot`); if (r) out = { id: pid, foot: r as [string, string, string], ...lab }; }
      else if (pt['cross'] !== undefined) { const r = refs(pt['cross'], 4, `${q}.cross`); if (r) out = { id: pid, cross: r as [string, string, string, string], ...lab }; }
      else err(`${q}: задайте x і y або одне з mid, sum, on (+t), foot, cross`);
      if (out) { points.push(out); pids.add(pid); all.add(pid); }
    });
    if (!points.length) err('points: принаймні одна точка');
    const shapes: GeoShape[] = [];
    list(input['shapes'], 'shapes', 60).forEach((sh, i) => {
      const q = `shapes[${i}]`;
      if (!isObj(sh)) { err(`${q}: об’єкт`); return; }
      const sid = id(sh['id'], `${q}.id`);
      if (sid && all.has(sid)) err(`${q}.id: повтор «${sid}»`);
      const type = sh['type'] as GeoShapeType;
      const range = GEO_SHAPES[type];
      if (!range) { err(`${q}.type: ${Object.keys(GEO_SHAPES).join(', ')}`); return; }
      const pts = Array.isArray(sh['pts']) && sh['pts'].length >= range[0] && sh['pts'].length <= range[1] ? refs(sh['pts'], sh['pts'].length, `${q}.pts`) : (err(`${q}.pts: ${range[0] === range[1] ? range[0] : `${range[0]}–${range[1]}`} точок`), undefined);
      const color = sh['color'] === undefined ? undefined : typeof sh['color'] === 'string' && COLOR_RE.test(sh['color']) ? sh['color'] : (err(`${q}.color: #rrggbb`), undefined);
      const label = str(sh['label'], `${q}.label`, 60, false);
      if (sid && pts) { all.add(sid); shapes.push({ id: sid, type, pts, ...(color ? { color } : {}), ...(label ? { label } : {}), ...(sh['dashed'] === true ? { dashed: true } : {}), ...(sh['fill'] === true ? { fill: true } : {}) }); }
    });
    const measures: GeoMeasure[] = [];
    list(input['measures'], 'measures', 12).forEach((m, i) => {
      const q = `measures[${i}]`;
      if (!isObj(m)) { err(`${q}: об’єкт`); return; }
      const mid = id(m['id'], `${q}.id`);
      if (mid && all.has(mid)) err(`${q}.id: повтор «${mid}»`);
      const type = m['type'] as GeoMeasureType; const range = GEO_MEASURES[type];
      if (!range) { err(`${q}.type: ${Object.keys(GEO_MEASURES).join(', ')}`); return; }
      const pts = Array.isArray(m['pts']) && m['pts'].length >= range[0] && m['pts'].length <= range[1] ? refs(m['pts'], m['pts'].length, `${q}.pts`) : (err(`${q}.pts: ${range[0] === range[1] ? range[0] : `${range[0]}–${range[1]}`} точок`), undefined);
      const label = str(m['label'], `${q}.label`, 60, false);
      if (mid && pts) { all.add(mid); measures.push({ id: mid, type, pts, ...(label ? { label } : {}) }); }
    });
    const rawSteps = list(input['steps'], 'steps', LIMITS.steps);
    if (!rawSteps.length) err('steps: принаймні один крок');
    const steps: GeoStep[] = [];
    rawSteps.forEach((st, i) => {
      const q = `steps[${i}]`;
      if (!isObj(st)) { err(`${q}: об’єкт`); return; }
      const out: GeoStep = { title: str(st['title'], `${q}.title`) ?? '' };
      const text = str(st['text'], `${q}.text`, LIMITS.text, false); if (text) out.text = text;
      for (const k of ['show', 'highlight'] as const) { const v = idList(st[k], `${q}.${k}`, all); if (v?.length) out[k] = v; }
      if (st['move'] !== undefined) {
        if (!isObj(st['move'])) err(`${q}.move: {точка: [x, y]}`);
        else {
          const move: Record<string, [number, number]> = {};
          for (const [k, v] of Object.entries(st['move'])) {
            const pt = points.find((o) => o.id === k);
            if (!pt || !('x' in pt)) { err(`${q}.move: «${k}» не вільна точка`); continue; }
            if (!Array.isArray(v) || v.length !== 2) { err(`${q}.move.${k}: [x, y]`); continue; }
            const x = num(v[0], `${q}.move.${k}[0]`, -1000, 1000), y = num(v[1], `${q}.move.${k}[1]`, -1000, 1000);
            if (x !== undefined && y !== undefined) move[k] = [x, y];
          }
          if (Object.keys(move).length) out.move = move;
        }
      }
      steps.push(out);
    });
    if (errors.length || !vid || !title || !vx || !vy) return { errors: errors.length ? errors : ['id і title обов’язкові'] };
    return { value: { kind, id: vid, title, view: { x: vx, y: vy }, points, shapes, ...(measures.length ? { measures } : {}), steps }, errors };
  }

  err('kind: «diagram», «model3d», «plot» або «geometry»');
  return { errors };
}

/** Expression trees of a plot: parsed once on the server, evaluated in the browser. */
export function plotAst(p: Plot): PlotAst {
  const ast: PlotAst = { curves: {}, points: {} };
  for (const c of p.curves) ast.curves[c.id] = parseExpr(c.expr);
  for (const q of p.points ?? []) {
    const o: { x?: Node; y?: Node } = {};
    if (typeof q.x === 'string') o.x = parseExpr(q.x);
    if (typeof q.y === 'string') o.y = parseExpr(q.y);
    if (o.x || o.y) ast.points[q.id] = o;
  }
  return ast;
}

/** What the API sends for a visual: plots carry their expression trees. */
export function forClient(v: Visual): Visual & { ast?: PlotAst } {
  return v.kind === 'plot' ? { ...v, ast: plotAst(v) } : v;
}

/* ───────── legacy lesson diagrams ───────── */

/** Raw diagram fields as exported from the original guide. */
export interface LegacyStep {
  t: string; lbl?: string; add?: string; del?: string; f?: string; r?: string; hl?: string; bad?: string; ok?: string; w?: string; x?: string;
  bd?: Record<string, string>; nt?: Record<string, string>; m?: Record<string, string>; pn?: string[];
}
export interface LegacyDiagram { N?: Record<string, [string, string, number, number]>; E?: string; mt?: Record<string, string>; S: LegacyStep[] }

const words = (s: string | undefined): string[] => (s ?? '').split(/\s+/).filter(Boolean);
const legacyPairs = (s: string | undefined): Pair[] => words(s).map((w) => w.split('>')).filter((p) => p.length === 2 && p[0] && p[1]) as Pair[];

/**
 * Converts the compact guide format (N/E/S with add/f/r/hl/…) into a Diagram.
 * Steps map 1:1 to lesson steps, so lesson beats and diagram steps stay in sync.
 */
export function diagramFromLesson(lesson: Lesson): Diagram | undefined {
  // Imported courses are untrusted: a malformed legacy diagram is dropped, never rendered.
  let raw: Diagram | undefined;
  try { raw = rawDiagramFromLesson(lesson); } catch { return undefined; }
  if (!raw) return undefined;
  const v = validateVisual(raw).value;
  return v && v.kind === 'diagram' ? v : undefined;
}

function rawDiagramFromLesson(lesson: Lesson): Diagram | undefined {
  const l = lesson as unknown as LegacyDiagram & { id: string; t: string };
  if (!l.N || !Object.keys(l.N).length) return undefined;
  const nodes: Record<string, DiagramNode> = {};
  for (const [k, n] of Object.entries(l.N)) nodes[k] = { icon: n[0], label: n[1], x: n[2], y: n[3] };
  const known = (ids: string[]) => ids.filter((x) => x in nodes);
  const knownPairs = (ps: Pair[]) => ps.filter(([a, b]) => a in nodes && b in nodes);
  const steps: DiagramStep[] = l.S.map((s) => {
    const st: DiagramStep = { title: s.t };
    const set = <K extends keyof DiagramStep>(k: K, v: DiagramStep[K] | undefined) => {
      if (v === undefined) return;
      if (Array.isArray(v) ? v.length : Object.keys(v as object).length) st[k] = v;
    };
    set('add', known(words(s.add)));
    set('del', known(words(s.del)));
    set('flow', knownPairs(legacyPairs(s.f)));
    set('back', knownPairs(legacyPairs(s.r)));
    set('highlight', known(words(s.hl)));
    set('bad', known(words(s.bad)));
    set('ok', known(words(s.ok)));
    set('warn', knownPairs(legacyPairs(s.w)));
    set('cut', knownPairs(legacyPairs(s.x)));
    if (s.bd) set('badge', Object.fromEntries(Object.entries(s.bd).filter(([k]) => k in nodes)));
    if (s.nt) set('note', Object.fromEntries(Object.entries(s.nt).filter(([k]) => k in nodes)));
    if (s.m) set('metrics', s.m);
    if (s.pn && s.pn.length) st.panel = { title: s.pn[0]!, lines: s.pn.slice(1) };
    return st;
  });
  return {
    kind: 'diagram', id: `lesson-${l.id}`.slice(0, 40), title: l.t, nodes,
    edges: knownPairs(legacyPairs(l.E)),
    ...(l.mt && Object.keys(l.mt).length ? { metrics: l.mt } : {}),
    steps,
  };
}
