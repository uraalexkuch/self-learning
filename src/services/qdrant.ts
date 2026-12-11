import { MentorError } from '../util/errors.js';
import { request, requestJson, joinUrl } from '../util/http.js';
import { isRecord, num } from '../util/json.js';

export interface QdrantPoint { id: number; vector: number[]; payload: Record<string, unknown> }
export interface QdrantHit { id: number; score: number; payload: Record<string, unknown> }

/** Мінімальний REST-клієнт Qdrant: колекція, upsert, пошук. */
export class QdrantClient {
  constructor(private readonly url: string, private readonly collection: string, private readonly apiKey?: string, private readonly timeoutMs = 30_000) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (this.apiKey) h['api-key'] = this.apiKey;
    return h;
  }
  private get secrets(): string[] { return this.apiKey ? [this.apiKey] : []; }
  private col(path = ''): string { return joinUrl(this.url, `collections/${encodeURIComponent(this.collection)}${path}`); }

  async health(signal?: AbortSignal): Promise<{ ok: boolean; detail: string }> {
    try {
      await request(joinUrl(this.url, 'collections'), { headers: this.headers(), signal, timeoutMs: 8000, connector: 'qdrant', secrets: this.secrets });
      return { ok: true, detail: 'Qdrant відповідає' };
    } catch (e) { return { ok: false, detail: e instanceof Error ? e.message : String(e) }; }
  }

  /** Створює колекцію, якщо її немає; якщо є з іншою розмірністю — помилка. */
  async ensureCollection(size: number): Promise<'created' | 'exists'> {
    try {
      const j = await requestJson<unknown>(this.col(), { headers: this.headers(), timeoutMs: this.timeoutMs, connector: 'qdrant', secrets: this.secrets });
      const cfg = isRecord(j) && isRecord(j['result']) && isRecord(j['result']['config']) && isRecord(j['result']['config']['params']) ? j['result']['config']['params']['vectors'] : undefined;
      const existing = isRecord(cfg) ? num(cfg['size']) : 0;
      if (existing && existing !== size) throw new MentorError('config', `Колекція «${this.collection}» має розмірність ${existing}, а модель ембедінгів дає ${size}. Видаліть колекцію або змініть назву.`);
      return 'exists';
    } catch (e) {
      if (!(e instanceof MentorError && e.code === 'not_found')) throw e;
    }
    await request(this.col(), { method: 'PUT', headers: this.headers(), body: JSON.stringify({ vectors: { size, distance: 'Cosine' } }), timeoutMs: this.timeoutMs, connector: 'qdrant', secrets: this.secrets });
    return 'created';
  }

  async upsert(points: QdrantPoint[], batch = 64): Promise<void> {
    for (let i = 0; i < points.length; i += batch) {
      await request(this.col('/points?wait=true'), { method: 'PUT', headers: this.headers(), body: JSON.stringify({ points: points.slice(i, i + batch) }), timeoutMs: this.timeoutMs, connector: 'qdrant', secrets: this.secrets });
    }
  }

  async search(vector: number[], limit: number, signal?: AbortSignal): Promise<QdrantHit[]> {
    const j = await requestJson<unknown>(this.col('/points/search'), { method: 'POST', headers: this.headers(), body: JSON.stringify({ vector, limit, with_payload: true }), signal, timeoutMs: this.timeoutMs, connector: 'qdrant', secrets: this.secrets });
    const res = isRecord(j) && Array.isArray(j['result']) ? j['result'] : [];
    return res.filter(isRecord).map((r) => ({ id: num(r['id']), score: num(r['score']), payload: isRecord(r['payload']) ? r['payload'] : {} }));
  }
}
