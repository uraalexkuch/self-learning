import { execFile } from 'node:child_process';
import { existsSync, statfsSync } from 'node:fs';
import { cpus, homedir, totalmem, freemem, platform, arch } from 'node:os';
import { join, parse } from 'node:path';

/** Runs a program and returns its stdout, or null when it is missing or fails (injected in tests). */
export type Runner = (cmd: string, args: string[], timeoutMs?: number) => Promise<string | null>;

export const runProgram: Runner = (cmd, args, timeoutMs = 8000) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) => resolve(err ? null : String(stdout)));
});

export interface Gpu { name: string; vendor: 'nvidia' | 'amd' | 'intel' | 'apple' | 'other'; vramGB: number | null; dedicated: boolean }
/** freeGB is null when it could not be measured. */
export interface Disk { path: string; freeGB: number | null }
export interface Hardware {
  os: string; arch: string;
  cpu: { model: string; cores: number };
  ramGB: number; freeRamGB: number;
  gpus: Gpu[];
  /** Apple Silicon: the GPU uses system memory. */
  unifiedMemory: boolean;
  /** Where Ollama keeps models (OLLAMA_MODELS or ~/.ollama/models) and the free space there. */
  modelsDir: Disk;
  /** Other drives with free space, to suggest when the models drive is full (Windows). */
  otherDisks: Disk[];
  checkedAt: string;
}

const gb = (bytes: number): number => Math.round((bytes / 2 ** 30) * 10) / 10;
const vendorOf = (name: string): Gpu['vendor'] => (/nvidia|geforce|rtx|quadro|tesla/i.test(name) ? 'nvidia' : /amd|radeon/i.test(name) ? 'amd' : /intel/i.test(name) ? 'intel' : /apple/i.test(name) ? 'apple' : 'other');

export function freeSpace(path: string): number | null {
  // the folder may not exist yet: measure its nearest existing parent
  let p = path;
  while (!existsSync(p)) { const up = parse(p).dir; if (!up || up === p) return null; p = up; }
  try { const s = statfsSync(p); return gb(Number(s.bavail) * Number(s.bsize)); } catch { return null; }
}

export function ollamaModelsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env['OLLAMA_MODELS'] || join(homedir(), '.ollama', 'models');
}

/** NVIDIA via nvidia-smi; Windows adapters via CIM and the display-class registry key (read only); Linux AMD via sysfs. */
async function gpus(run: Runner, os: string): Promise<Gpu[]> {
  const out: Gpu[] = [];
  const smi = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  if (smi) for (const line of smi.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const [name, mem] = line.split(',').map((s) => s.trim());
    if (name) out.push({ name, vendor: 'nvidia', vramGB: mem && Number.isFinite(Number(mem)) ? Math.round(Number(mem) / 102.4) / 10 : null, dedicated: true });
  }
  if (os === 'win32') {
    const ps = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      "$r=@(Get-ItemProperty -Path 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ n=$_.DriverDesc; m=$_.'HardwareInformation.qwMemorySize' } }); $c=@(Get-CimInstance Win32_VideoController | ForEach-Object { [pscustomobject]@{ n=$_.Name; m=$_.AdapterRAM } }); ConvertTo-Json -Compress @{ r=$r; c=$c }"], 15000);
    if (ps) {
      try {
        const j = JSON.parse(ps) as { r?: { n?: string; m?: number | null }[] | { n?: string; m?: number | null }; c?: { n?: string; m?: number | null }[] | { n?: string; m?: number | null } };
        const arr = <T,>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
        const reg = arr(j.r); const cim = arr(j.c);
        for (const a of cim) {
          if (!a.n || out.some((g) => g.name === a.n)) continue;
          const vendor = vendorOf(a.n);
          // AdapterRAM is a 32-bit field (caps at 4 GB): prefer the registry's 64-bit size
          const big = reg.find((r) => r.n === a.n)?.m;
          const bytes = typeof big === 'number' && big > 0 ? big : typeof a.m === 'number' ? a.m : 0;
          const dedicated = vendor === 'nvidia' || vendor === 'amd';
          out.push({ name: a.n, vendor, vramGB: dedicated && bytes ? gb(bytes) : null, dedicated });
        }
      } catch { /* unknown output: no adapters */ }
    }
  }
  if (os === 'linux' && !out.length) {
    const lspci = await run('lspci', []);
    for (const line of (lspci ?? '').split('\n').filter((l) => /vga|3d controller/i.test(l))) {
      const name = line.replace(/^.*?:\s*/, '').replace(/^.*?:\s*/, '').trim();
      const vendor = vendorOf(name);
      let vram: number | null = null;
      if (vendor === 'amd') { const v = await run('sh', ['-c', 'cat /sys/class/drm/card*/device/mem_info_vram_total 2>/dev/null | head -1']); if (v && Number(v)) vram = gb(Number(v)); }
      out.push({ name, vendor, vramGB: vram, dedicated: vendor === 'nvidia' || vendor === 'amd' });
    }
  }
  return out;
}

export async function probeHardware(o: { run?: Runner; env?: NodeJS.ProcessEnv; os?: string; arch?: string; ramBytes?: number; freeRamBytes?: number; space?: (p: string) => number | null } = {}): Promise<Hardware> {
  const run = o.run ?? runProgram; const os = o.os ?? platform(); const ar = o.arch ?? arch(); const space = o.space ?? freeSpace;
  const c = cpus();
  const unified = os === 'darwin' && ar === 'arm64';
  const list = unified ? [{ name: 'Apple Silicon GPU', vendor: 'apple' as const, vramGB: null, dedicated: false }] : await gpus(run, os);
  const dir = ollamaModelsDir(o.env);
  const others: Disk[] = [];
  if (os === 'win32') {
    const own = parse(dir).root.toUpperCase();
    for (const letter of 'CDEFGHIJ') {
      const root = `${letter}:\\`;
      if (root === own) continue;
      const free = existsSync(root) ? space(root) : null;
      if (free !== null && free > 1) others.push({ path: root, freeGB: free });
    }
  }
  return {
    os, arch: ar,
    cpu: { model: c[0]?.model.trim() ?? 'unknown', cores: c.length },
    ramGB: gb(o.ramBytes ?? totalmem()), freeRamGB: gb(o.freeRamBytes ?? freemem()),
    gpus: list, unifiedMemory: unified,
    modelsDir: { path: dir, freeGB: space(dir) },
    otherDisks: others.sort((a, b) => (b.freeGB ?? 0) - (a.freeGB ?? 0)),
    checkedAt: new Date().toISOString(),
  };
}
