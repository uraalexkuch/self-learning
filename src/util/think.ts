/** Прибирає блоки <think>…</think> (міркування локальних моделей) зі стримінгового тексту. */
export class ThinkFilter {
  private inThink = false;
  private hold = '';
  private static readonly OPEN = '<think>';
  private static readonly CLOSE = '</think>';

  push(chunk: string): string {
    let buf = this.hold + chunk;
    this.hold = '';
    let out = '';
    for (;;) {
      if (!this.inThink) {
        const i = buf.indexOf(ThinkFilter.OPEN);
        if (i !== -1) {
          out += buf.slice(0, i);
          buf = buf.slice(i + ThinkFilter.OPEN.length);
          this.inThink = true;
          continue;
        }
        const keep = partialSuffix(buf, ThinkFilter.OPEN);
        out += buf.slice(0, buf.length - keep);
        this.hold = buf.slice(buf.length - keep);
        return out;
      }
      const j = buf.indexOf(ThinkFilter.CLOSE);
      if (j !== -1) {
        buf = buf.slice(j + ThinkFilter.CLOSE.length).replace(/^\s+/, '');
        this.inThink = false;
        continue;
      }
      const keep = partialSuffix(buf, ThinkFilter.CLOSE);
      this.hold = buf.slice(buf.length - keep);
      return out;
    }
  }

  flush(): string {
    const rest = this.inThink ? '' : this.hold;
    this.hold = '';
    this.inThink = false;
    return rest;
  }
}

function partialSuffix(buf: string, tag: string): number {
  const max = Math.min(buf.length, tag.length - 1);
  for (let n = max; n > 0; n--) if (tag.startsWith(buf.slice(buf.length - n))) return n;
  return 0;
}

export function stripThink(text: string): string {
  const f = new ThinkFilter();
  return f.push(text) + f.flush();
}
