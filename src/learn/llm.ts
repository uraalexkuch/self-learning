import type { ChatMessage } from '../connectors/types.js';
import type { Role, Router } from '../connectors/router.js';
import { MentorError } from '../util/errors.js';
import { extractJson } from '../util/json.js';

export interface LlmOptions { onDelta?: (t: string) => void; json?: boolean; maxTokens?: number; temperature?: number; signal?: AbortSignal }
export interface LlmResult { text: string; connector: string }

/** Мінімальний інтерфейс моделі для ядра навчання (у тестах підміняється). */
export interface Llm {
  available(): boolean;
  run(role: Role, messages: ChatMessage[], o?: LlmOptions): Promise<LlmResult>;
}

export class RouterLlm implements Llm {
  constructor(private readonly router: Router) {}
  available(): boolean { return this.router.available('strong'); }
  async run(role: Role, messages: ChatMessage[], o: LlmOptions = {}): Promise<LlmResult> {
    let text = '';
    let connector = '';
    const req = { messages, ...(o.json ? { json: true } : {}), ...(o.maxTokens !== undefined ? { maxTokens: o.maxTokens } : {}), ...(o.temperature !== undefined ? { temperature: o.temperature } : {}), signal: o.signal };
    for await (const ev of this.router.stream(role, req)) {
      if (ev.connector) connector = ev.connector;
      if (ev.type === 'text') { text += ev.text; o.onDelta?.(ev.text); }
    }
    return { text, connector };
  }
}

/**
 * Запит із JSON-відповіддю: витягуємо JSON, валідуємо; при невдачі — один повтор з нагадуванням.
 * Повертає null, якщо модель не впоралась (виклик має перейти на офлайн-запасний варіант).
 */
export async function askJson<T>(llm: Llm, role: Role, messages: ChatMessage[], validate: (x: unknown) => T | null, o: Omit<LlmOptions, 'onDelta' | 'json'> = {}): Promise<{ value: T; connector: string } | null> {
  let msgs = messages;
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: LlmResult;
    try { res = await llm.run(role, msgs, { ...o, json: true }); }
    catch (e) {
      if (e instanceof MentorError && e.code === 'aborted') throw e;
      throw e;
    }
    const v = validate(extractJson(res.text));
    if (v !== null) return { value: v, connector: res.connector };
    msgs = [...messages, { role: 'assistant', content: res.text.slice(0, 1500) }, { role: 'user', content: 'Це не відповідає схемі. Поверни ЛИШЕ валідний JSON за схемою з інструкції, без пояснень і без код-блоків.' }];
  }
  return null;
}
