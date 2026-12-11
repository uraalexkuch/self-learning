const STOP = new Set(['і', 'й', 'та', 'в', 'у', 'на', 'з', 'із', 'до', 'від', 'по', 'за', 'про', 'що', 'як', 'це', 'для', 'не', 'але', 'чи', 'або', 'є', 'бути', 'який', 'яка', 'яке', 'які', 'його', 'її', 'їх', 'цей', 'ця', 'ці', 'той', 'при', 'між', 'так', 'ні', 'ще', 'вже', 'також', 'лише', 'тільки', 'вони', 'ми', 'ви', 'я', 'ти', 'він', 'вона', 'воно', 'коли', 'де', 'чому', 'яких', 'яким', 'можна', 'треба', 'тому', 'а', 'же', 'би', 'б', 'the', 'a', 'of', 'to', 'and', 'in', 'is']);
const SUFFIXES = ['ування', 'юванн', 'ання', 'ення', 'ість', 'ості', 'ами', 'ями', 'ові', 'еві', 'ого', 'ому', 'ими', 'ій', 'ів', 'їв', 'ях', 'ах', 'ом', 'ем', 'єм', 'ою', 'єю', 'ої', 'их', 'ім', 'ам', 'ям', 'ею', 'ти', 'ть', 'ся', 'сь', 'а', 'я', 'у', 'ю', 'е', 'є', 'и', 'і', 'ї', 'о', 'ь']
  .sort((a, b) => b.length - a.length);
const CYR = /^[Ѐ-ӿ']+$/;

export function stem(token: string): string {
  if (CYR.test(token)) {
    let t = token;
    for (let pass = 0; pass < 2; pass++) {
      const s = SUFFIXES.find((x) => t.length - x.length >= 3 && t.endsWith(x));
      if (!s) break;
      t = t.slice(0, t.length - s.length);
    }
    return t.length > 7 ? t.slice(0, 7) : t;
  }
  let t = token;
  if (t.length > 4 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
  return t.length > 8 ? t.slice(0, 8) : t;
}

export function tokenize(text: string): string[] {
  const norm = text.toLowerCase().replace(/[ʼ’`]/g, "'");
  const raw = norm.match(/[\p{L}\p{N}']+/gu) ?? [];
  const out: string[] = [];
  for (const r of raw) {
    const tok = r.replace(/^'+|'+$/g, '');
    if (!tok || STOP.has(tok)) continue;
    if (tok.length < 2 && !/\d/.test(tok)) continue;
    out.push(stem(tok));
  }
  return out;
}

export interface Bm25Doc { id: string; text: string; /** додаткове слово-вага (заголовок) */ title?: string }
export interface Bm25Hit { id: string; score: number }

export class Bm25Index {
  private readonly tf: Map<string, number>[] = [];
  private readonly len: number[] = [];
  private readonly df = new Map<string, number>();
  private readonly ids: string[] = [];
  private avg = 0;

  constructor(docs: Bm25Doc[], private readonly k1 = 1.4, private readonly b = 0.72) {
    let total = 0;
    for (const d of docs) {
      const toks = [...tokenize(d.text), ...(d.title ? [...tokenize(d.title), ...tokenize(d.title)] : [])];
      const m = new Map<string, number>();
      for (const t of toks) m.set(t, (m.get(t) ?? 0) + 1);
      for (const t of m.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      this.tf.push(m); this.len.push(toks.length); this.ids.push(d.id); total += toks.length;
    }
    this.avg = docs.length ? total / docs.length : 0;
  }

  get size(): number { return this.ids.length; }

  search(query: string, k = 8, filter?: (id: string) => boolean): Bm25Hit[] {
    const q = [...new Set(tokenize(query))];
    if (!q.length || !this.ids.length) return [];
    const n = this.ids.length;
    const hits: Bm25Hit[] = [];
    for (let i = 0; i < n; i++) {
      const id = this.ids[i]!;
      if (filter && !filter(id)) continue;
      const m = this.tf[i]!;
      let score = 0;
      for (const t of q) {
        const f = m.get(t);
        if (!f) continue;
        const df = this.df.get(t) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score += idf * ((f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * this.len[i]!) / (this.avg || 1))));
      }
      if (score > 0) hits.push({ id, score });
    }
    hits.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
    return hits.slice(0, k);
  }
}
