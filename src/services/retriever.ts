import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Guide } from '../content/guide.js';
import { stripMd } from '../content/guide.js';
import { Bm25Index } from './bm25.js';
import type { QdrantClient } from './qdrant.js';
import { errMessage } from '../util/errors.js';

export type DocKind = 'lesson' | 'step' | 'card' | 'quiz';
export interface RagDoc { id: string; kind: DocKind; lessonId: string | null; title: string; text: string }
export interface Hit { doc: RagDoc; score: number; via: ('bm25' | 'vector')[] }
export interface Embedder { embed(texts: string[], opts?: { signal?: AbortSignal }): Promise<{ vectors: number[][]; connector: string }> }

export function buildDocs(g: Guide): RagDoc[] {
  const docs: RagDoc[] = [];
  for (const l of g.lessons) {
    docs.push({ id: `L:${l.id}`, kind: 'lesson', lessonId: l.id, title: l.t, text: [stripMd(l.lead), ...l.learn].join('\n') });
    l.S.forEach((s, i) => docs.push({ id: `S:${l.id}:${i}`, kind: 'step', lessonId: l.id, title: `${l.t}: ${s.t}`, text: stripMd(s.b + (s.i ? '\n' + s.i : '')) }));
  }
  for (const c of g.cards) docs.push({ id: `C:${c.id}`, kind: 'card', lessonId: c.ls, title: c.t, text: stripMd([c.x, ...c.pts].join('\n')) });
  for (const q of g.quiz) docs.push({ id: `Q:${q.idx}`, kind: 'quiz', lessonId: q.lesson, title: 'Питання', text: stripMd(`${q.q}\n${q.e}`) });
  return docs;
}

export interface IndexManifest { hash: string; model: string; dim: number; count: number; collection: string; at: string }

export class Retriever {
  readonly docs: RagDoc[];
  private readonly byId = new Map<string, RagDoc>();
  private readonly bm25: Bm25Index;
  private vector: { qdrant: QdrantClient; embedder: Embedder } | undefined;
  /** Остання помилка векторного пошуку (BM25 тоді працює сам). */
  vectorError: string | undefined;

  constructor(guide: Guide) {
    this.docs = buildDocs(guide);
    for (const d of this.docs) this.byId.set(d.id, d);
    this.bm25 = new Bm25Index(this.docs.map((d) => ({ id: d.id, text: d.text, title: d.title })));
  }

  get(id: string): RagDoc | undefined { return this.byId.get(id); }
  enableVector(qdrant: QdrantClient, embedder: Embedder): void { this.vector = { qdrant, embedder }; }
  get vectorEnabled(): boolean { return this.vector !== undefined; }

  /** Гібридний пошук: BM25 (завжди) + вектори Qdrant (якщо доступні), злиття RRF. */
  async search(query: string, o: { k?: number; lessonId?: string; kinds?: DocKind[]; signal?: AbortSignal } = {}): Promise<Hit[]> {
    const k = o.k ?? 6;
    const pass = (id: string): boolean => {
      const d = this.byId.get(id);
      if (!d) return false;
      if (o.kinds && !o.kinds.includes(d.kind)) return false;
      return true;
    };
    const lexical = this.bm25.search(query, k * 3, pass);
    const ranks = new Map<string, { score: number; via: Set<'bm25' | 'vector'> }>();
    const add = (id: string, rank: number, via: 'bm25' | 'vector') => {
      const e = ranks.get(id) ?? { score: 0, via: new Set() };
      e.score += 1 / (60 + rank); e.via.add(via); ranks.set(id, e);
    };
    lexical.forEach((h, i) => add(h.id, i, 'bm25'));
    if (this.vector) {
      try {
        const { vectors } = await this.vector.embedder.embed([query], o.signal ? { signal: o.signal } : {});
        const hits = await this.vector.qdrant.search(vectors[0]!, k * 3, o.signal);
        let rank = 0;
        for (const h of hits) {
          const id = typeof h.payload['docId'] === 'string' ? h.payload['docId'] : '';
          if (!id || !pass(id)) continue;
          add(id, rank++, 'vector');
        }
        this.vectorError = undefined;
      } catch (e) { this.vectorError = errMessage(e); }
    }
    let out: Hit[] = [...ranks.entries()].map(([id, v]) => ({ doc: this.byId.get(id)!, score: v.score, via: [...v.via] }));
    // уроку, який вивчається, — невеликий бонус
    if (o.lessonId) out = out.map((h) => (h.doc.lessonId === o.lessonId ? { ...h, score: h.score * 1.25 } : h));
    out.sort((a, b) => b.score - a.score || (a.doc.id < b.doc.id ? -1 : 1));
    return out.slice(0, k);
  }

  contentHash(): string {
    const h = createHash('sha256');
    for (const d of this.docs) h.update(d.id).update('\0').update(d.title).update('\0').update(d.text).update('\n');
    return h.digest('hex').slice(0, 16);
  }

  /** Індексує посібник у Qdrant (ембедінги з роутера). Пропускає, якщо вміст і модель не змінились. */
  async buildVectorIndex(qdrant: QdrantClient, embedder: Embedder, o: { collection: string; manifestPath: string; model: string; force?: boolean; onProgress?: (done: number, total: number) => void }): Promise<{ indexed: number; skipped: boolean; dim: number }> {
    const hash = this.contentHash();
    if (!o.force && existsSync(o.manifestPath)) {
      try {
        const m = JSON.parse(readFileSync(o.manifestPath, 'utf8')) as IndexManifest;
        if (m.hash === hash && m.model === o.model && m.collection === o.collection) return { indexed: 0, skipped: true, dim: m.dim };
      } catch { /* перебудуємо */ }
    }
    const batch = 24;
    let dim = 0;
    let done = 0;
    for (let i = 0; i < this.docs.length; i += batch) {
      const part = this.docs.slice(i, i + batch);
      const { vectors } = await embedder.embed(part.map((d) => `${d.title}\n${d.text}`.slice(0, 2000)));
      if (!dim) { dim = vectors[0]!.length; await qdrant.ensureCollection(dim); }
      await qdrant.upsert(part.map((d, j) => ({ id: i + j, vector: vectors[j]!, payload: { docId: d.id, kind: d.kind, lessonId: d.lessonId } })));
      done += part.length;
      o.onProgress?.(done, this.docs.length);
    }
    mkdirSync(dirname(o.manifestPath), { recursive: true });
    const manifest: IndexManifest = { hash, model: o.model, dim, count: this.docs.length, collection: o.collection, at: new Date().toISOString() };
    writeFileSync(o.manifestPath, JSON.stringify(manifest, null, 2));
    return { indexed: done, skipped: false, dim };
  }
}
