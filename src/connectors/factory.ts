import { MentorError } from '../util/errors.js';
import { readSecrets, resolveKey, type MentorConfig } from '../config.js';
import { AnthropicConnector } from './anthropic.js';
import { OllamaConnector } from './ollama.js';
import { OpenAiCompatibleConnector } from './openai.js';
import type { Connector, ConnectorConfig } from './types.js';

export function createConnector(cfg: ConnectorConfig, env: NodeJS.ProcessEnv = process.env, secrets: Record<string, string> = {}): Connector {
  const key = resolveKey(cfg, env, secrets);
  switch (cfg.type) {
    case 'anthropic': return new AnthropicConnector(cfg, key);
    case 'ollama': return new OllamaConnector(cfg, key);
    case 'openai': return new OpenAiCompatibleConnector(cfg, key);
    default: throw new MentorError('config', `Невідомий тип конектора: ${String((cfg as { type: unknown }).type)}`);
  }
}

export function buildConnectors(config: MentorConfig, env: NodeJS.ProcessEnv = process.env, secrets: Record<string, string> = readSecrets(env)): Map<string, Connector> {
  const map = new Map<string, Connector>();
  for (const c of config.connectors) map.set(c.id, createConnector(c, env, secrets));
  return map;
}
