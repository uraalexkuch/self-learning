import type { ConnectorConfig } from './types.js';

export interface Preset { id: string; title: string; hint: string; config: ConnectorConfig }

/** Готові шаблони підключень: від хмарних API до локальних серверів. */
export const PRESETS: Preset[] = [
  { id: 'anthropic', title: 'Anthropic (хмара)', hint: 'Ключ у ANTHROPIC_API_KEY', config: { id: 'anthropic', type: 'anthropic', model: 'claude-sonnet-5-5', apiKeyEnv: 'ANTHROPIC_API_KEY' } },
  { id: 'openai', title: 'OpenAI (хмара)', hint: 'Ключ у OPENAI_API_KEY; модель оберіть зі списку', config: { id: 'openai', type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY' } },
  { id: 'openrouter', title: 'OpenRouter (хмара, багато моделей)', hint: 'Ключ у OPENROUTER_API_KEY', config: { id: 'openrouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY' } },
  { id: 'gemini', title: 'Google Gemini (OpenAI-режим, хмара)', hint: 'Ключ у GEMINI_API_KEY', config: { id: 'gemini', type: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKeyEnv: 'GEMINI_API_KEY' } },
  { id: 'ollama', title: 'Ollama (локально)', hint: 'Запустіть «ollama serve» і завантажте модель', config: { id: 'ollama', type: 'ollama', baseUrl: 'http://localhost:11434', numCtx: 8192 } },
  { id: 'lmstudio', title: 'LM Studio (локально)', hint: 'Увімкніть локальний сервер у LM Studio', config: { id: 'lmstudio', type: 'openai', baseUrl: 'http://localhost:1234/v1' } },
  { id: 'llamacpp', title: 'llama.cpp server (локально)', hint: 'llama-server --port 8080', config: { id: 'llamacpp', type: 'openai', baseUrl: 'http://localhost:8080/v1' } },
  { id: 'vllm', title: 'vLLM (свій сервер)', hint: 'vllm serve <модель>; адреса вашого сервера', config: { id: 'vllm', type: 'openai', baseUrl: 'http://localhost:8000/v1' } },
];

export function presetById(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}
