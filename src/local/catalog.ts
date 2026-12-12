import type { Hardware } from './hardware.js';

/**
 * Gemma 4 models for Ollama (tags and download sizes from ollama.com/library/gemma4, default
 * 4-bit builds; licence Apache 2.0). `activeB` is what is computed per token: it decides speed.
 */
export interface LocalModelSpec { tag: string; label: string; sizeGB: number; activeB: number; context: string; note: string }
export const GEMMA4: LocalModelSpec[] = [
  { tag: 'gemma4:e2b', label: 'Gemma 4 E2B', sizeGB: 4.6, activeB: 2.3, context: '128K', note: 'найлегша: слабкі ноутбуки, 8 ГБ пам’яті' },
  { tag: 'gemma4:e4b', label: 'Gemma 4 E4B', sizeGB: 6.6, activeB: 4.5, context: '128K', note: 'баланс якості й швидкості для звичайного комп’ютера' },
  { tag: 'gemma4:12b', label: 'Gemma 4 12B', sizeGB: 8.0, activeB: 12, context: '256K', note: 'краща якість, потрібна відеокарта від 10 ГБ' },
  { tag: 'gemma4:26b', label: 'Gemma 4 26B A4B', sizeGB: 18, activeB: 3.8, context: '256K', note: 'MoE: якість великої моделі, швидкість малої, але 32 ГБ пам’яті' },
  { tag: 'gemma4:31b', label: 'Gemma 4 31B', sizeGB: 20, activeB: 31, context: '256K', note: 'найкраща якість, відеокарта від 24 ГБ' },
];

/** Memory beyond the weights: the context window (8K) and the runtime. */
const OVERHEAD_GB = 1.4;
/** How much of system memory a model may take, leaving the rest to the system and the browser. */
const RAM_SHARE = 0.75;

export type Fit = 'fast' | 'ok' | 'slow' | 'no';
export interface Assessment { tag: string; label: string; sizeGB: number; note: string; fit: Fit; runsOn: 'gpu' | 'gpu+cpu' | 'cpu' | 'none'; reason: string; diskOk: boolean }
export interface Recommendation { choice: string | null; reason: string; models: Assessment[]; disk: { path: string; freeGB: number | null; neededGB: number; ok: boolean; suggest?: string } }

export function assess(m: LocalModelSpec, hw: Hardware): Assessment {
  const need = m.sizeGB + OVERHEAD_GB;
  const vram = Math.max(0, ...hw.gpus.filter((g) => g.dedicated && g.vramGB).map((g) => g.vramGB!));
  // Apple Silicon: the GPU may take about three quarters of the shared memory, and everything runs there
  const unifiedGB = hw.unifiedMemory ? hw.ramGB * 0.75 : 0;
  const ramOk = need <= hw.ramGB * RAM_SHARE;
  // an unmeasured disk is not a full one: let Ollama report it
  const diskOk = hw.modelsDir.freeGB === null || hw.modelsDir.freeGB >= m.sizeGB + 1;
  const base = { tag: m.tag, label: m.label, sizeGB: m.sizeGB, note: m.note, diskOk };
  if (vram && need <= vram) return { ...base, fit: 'fast', runsOn: 'gpu', reason: `уміщується у відеопам’ять (${vram} ГБ)` };
  if (unifiedGB) return need <= unifiedGB ? { ...base, fit: 'fast', runsOn: 'gpu', reason: `уміщується в спільну пам’ять Apple (${hw.ramGB} ГБ)` } : { ...base, fit: 'no', runsOn: 'none', reason: `потрібно близько ${Math.ceil(need / 0.75)} ГБ спільної пам’яті, є ${hw.ramGB} ГБ` };
  if (!ramOk) return { ...base, fit: 'no', runsOn: 'none', reason: `потрібно близько ${Math.ceil(need / RAM_SHARE)} ГБ оперативної пам’яті, є ${hw.ramGB} ГБ` };
  // Ollama splits a model between the graphics card and system memory: mostly on the card is still quick
  if (vram >= 4 && vram / need >= 0.9) return { ...base, fit: 'ok', runsOn: 'gpu+cpu', reason: `здебільшого у відеопам’яті (${vram} ГБ), решта в оперативній` };
  // on the processor speed follows the weights computed per token
  const fit: Fit = m.activeB <= 5 && hw.cpu.cores >= 8 ? 'ok' : 'slow';
  const where = vram >= 4 ? `частково у відеопам’яті (${vram} ГБ), більшість на процесорі` : `працюватиме на процесорі (${hw.cpu.cores} потоків, ${hw.ramGB} ГБ)`;
  return { ...base, fit, runsOn: vram >= 4 ? 'gpu+cpu' : 'cpu', reason: `${where}${fit === 'slow' ? ': відповіді будуть повільні' : ''}` };
}

const QUALITY = GEMMA4.map((m) => m.tag);

/** The best model that runs at a usable speed and fits on the disk; otherwise the lightest that runs at all. */
export function recommend(hw: Hardware): Recommendation {
  const models = GEMMA4.map((m) => assess(m, hw));
  const usable = models.filter((m) => m.fit === 'fast' || m.fit === 'ok');
  const runs = models.filter((m) => m.fit !== 'no');
  const pick = (usable.length ? usable : runs).sort((a, b) => QUALITY.indexOf(b.tag) - QUALITY.indexOf(a.tag))[usable.length ? 0 : runs.length - 1];
  const neededGB = pick ? pick.sizeGB + 1 : 0;
  const free = hw.modelsDir.freeGB;
  const disk = { path: hw.modelsDir.path, freeGB: free, neededGB, ok: free === null || free >= neededGB };
  const better = hw.otherDisks.find((d) => (d.freeGB ?? 0) >= neededGB + 5);
  const out: Recommendation = { choice: pick?.tag ?? null, models, disk: disk.ok || !better ? disk : { ...disk, suggest: better.path }, reason: '' };
  out.reason = !pick
    ? `Для локальної моделі замало пам’яті (${hw.ramGB} ГБ): навчання працює без моделі, а для створення курсів підключіть хмарну модель.`
    : `${pick.label}: ${pick.reason}.` + (disk.ok ? '' : ` На диску з моделями (${disk.path}) вільно ${disk.freeGB} ГБ, потрібно ${neededGB} ГБ` + (better ? `: перенесіть теку моделей на ${better.path} (змінна OLLAMA_MODELS).` : '.'));
  return out;
}
