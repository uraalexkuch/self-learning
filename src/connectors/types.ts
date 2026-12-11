export type ConnectorKind = 'cloud' | 'local';
export type ConnectorType = 'openai' | 'anthropic' | 'ollama';

export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }

export interface ChatRequest {
  messages: ChatMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** Просимо відповідь у вигляді JSON (для сумісних серверів — через response_format/format). */
  json?: boolean;
  signal?: AbortSignal | undefined;
}

export interface Usage { inputTokens: number; outputTokens: number }

export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'usage'; usage: Partial<Usage> }
  | { type: 'done'; stopReason?: string };

export interface ModelInfo { id: string; label?: string }

export interface HealthReport { ok: boolean; latencyMs: number; detail: string; models?: number }

export interface ConnectorConfig {
  id: string;
  type: ConnectorType;
  label?: string;
  baseUrl?: string;
  model?: string;
  embedModel?: string;
  /** Ім'я змінної середовища з ключем. Сам ключ у конфігурації не зберігається. */
  apiKeyEnv?: string;
  /** Примусово задати тип розташування; інакше визначається за адресою. */
  kind?: ConnectorKind;
  headers?: Record<string, string>;
  /** Тайм-аут до першої відповіді, мс (локальним моделям може знадобитись більше). */
  timeoutMs?: number;
  /** Максимальна пауза між шматками потоку, мс. */
  idleMs?: number;
  /** Розмір контексту для Ollama (num_ctx). */
  numCtx?: number;
  /** Надсилати stream_options.include_usage (OpenAI-сумісні). За замовчуванням так, з автовідкатом. */
  sendStreamOptions?: boolean;
  /** Надсилати response_format: json_object, коли потрібен JSON. */
  jsonMode?: boolean;
  maxTokens?: number;
}

export interface Connector {
  readonly id: string;
  readonly label: string;
  readonly type: ConnectorType;
  readonly kind: ConnectorKind;
  readonly baseUrl: string;
  readonly hasKey: boolean;
  readonly model: string | undefined;
  readonly supportsEmbeddings: boolean;
  health(signal?: AbortSignal): Promise<HealthReport>;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  stream(req: ChatRequest): AsyncGenerator<ChatEvent>;
  embed(texts: string[], opts?: { model?: string; signal?: AbortSignal | undefined }): Promise<number[][]>;
}

export interface CompleteResult { text: string; usage: Usage; stopReason?: string }
