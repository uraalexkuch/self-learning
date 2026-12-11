import { MentorError } from '../../src/util/errors.js';
import type { ChatEvent, ChatRequest, Connector, ConnectorKind, HealthReport, ModelInfo } from '../../src/connectors/types.js';

export type Script = (req: ChatRequest, call: number) => string | MentorError | { chunks: string[]; failAfter?: MentorError };

/** Підроблений конектор для тестів маршрутизатора й наставника. */
export class FakeConnector implements Connector {
  readonly type = 'openai' as const;
  readonly hasKey = false;
  readonly model = 'fake-model';
  calls: ChatRequest[] = [];
  embedCalls = 0;
  constructor(
    readonly id: string,
    readonly kind: ConnectorKind,
    private script: Script,
    readonly supportsEmbeddings = false,
    readonly label = id,
    readonly baseUrl = 'fake://',
  ) {}
  setScript(s: Script): void { this.script = s; }
  async health(): Promise<HealthReport> { return { ok: true, latencyMs: 1, detail: 'fake' }; }
  async listModels(): Promise<ModelInfo[]> { return [{ id: 'fake-model' }]; }
  async *stream(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.calls.push(req);
    const r = this.script(req, this.calls.length);
    if (r instanceof MentorError) throw r;
    const chunks = typeof r === 'string' ? [r] : r.chunks;
    for (const c of chunks) yield { type: 'text', text: c };
    if (typeof r !== 'string' && r.failAfter) throw r.failAfter;
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: chunks.join('').length } };
    yield { type: 'done', stopReason: 'stop' };
  }
  async embed(texts: string[]): Promise<number[][]> {
    this.embedCalls++;
    if (!this.supportsEmbeddings) throw new MentorError('unavailable', 'no embed');
    return texts.map((t) => { const v = new Array(8).fill(0) as number[]; for (let i = 0; i < t.length; i++) v[t.charCodeAt(i) % 8]! += 1; return v; });
  }
}
