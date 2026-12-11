import { request, joinUrl } from '../util/http.js';
import { MentorError } from '../util/errors.js';
import { isRecord } from '../util/json.js';

export interface WhisperOptions { baseUrl: string; model?: string; apiKey?: string; timeoutMs?: number }

/** Розпізнавання мовлення через OpenAI-сумісний /audio/transcriptions (faster-whisper-server, whisper.cpp, OpenAI тощо). */
export class WhisperClient {
  constructor(private readonly o: WhisperOptions) {}

  async transcribe(audio: Uint8Array, opts: { filename?: string; mime?: string; language?: string; signal?: AbortSignal } = {}): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([audio as BlobPart], { type: opts.mime ?? 'audio/webm' }), opts.filename ?? 'speech.webm');
    form.append('model', this.o.model ?? 'whisper-1');
    form.append('language', opts.language ?? 'uk');
    form.append('response_format', 'json');
    const headers: Record<string, string> = {};
    if (this.o.apiKey) headers['authorization'] = `Bearer ${this.o.apiKey}`;
    const res = await request(joinUrl(this.o.baseUrl, 'audio/transcriptions'), {
      method: 'POST', headers, body: form, signal: opts.signal, timeoutMs: this.o.timeoutMs ?? 120_000, connector: 'whisper', secrets: this.o.apiKey ? [this.o.apiKey] : [],
    });
    const j: unknown = await res.json().catch(() => undefined);
    if (!isRecord(j) || typeof j['text'] !== 'string') throw new MentorError('protocol', 'Whisper не повернув поле text', { connector: 'whisper' });
    return j['text'].trim();
  }

  async health(signal?: AbortSignal): Promise<{ ok: boolean; detail: string }> {
    try {
      await request(joinUrl(this.o.baseUrl, 'models'), { headers: this.o.apiKey ? { authorization: `Bearer ${this.o.apiKey}` } : {}, signal, timeoutMs: 8000, connector: 'whisper', secrets: this.o.apiKey ? [this.o.apiKey] : [] });
      return { ok: true, detail: 'Whisper-сервер відповідає' };
    } catch (e) { return { ok: false, detail: e instanceof Error ? e.message : String(e) }; }
  }
}
