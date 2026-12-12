// Демо-сервер для перегляду інтерфейсу без ключів і моделей: підроблені конектори з готовими відповідями.
// Запуск: node --import tsx scripts/ui-demo.ts [порт] [--empty]  (--empty: без курсу, щоб перевірити імпорт)
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../src/app.js';
import { validateConfig } from '../src/config.js';
import { createMentorServer, listen } from '../src/server/server.js';
import { FakeConnector, type Script } from '../tests/helpers/fake-connector.js';
import type { Connector } from '../src/connectors/types.js';
import { diagramTemplate, modelTemplate } from '../src/content/visual-examples.js';

const script: Script = (req) => {
  const text = req.messages.map((m) => m.content).join('\n');
  if (/author_request/.test(text)) return JSON.stringify(/3D-макет для розбирання/.test(text) ? { ...modelTemplate, id: 'demo-generated-3d' } : { ...diagramTemplate, id: 'demo-generated' });
  if (/Оціни відповідь учня/.test(text)) return '{"score":0.8,"verdict":"correct","feedback":"Добре: головне названо.","missing":["приклад із життя"],"misconception":""}';
  if (/hints/.test(text) && /rubric/.test(text)) return '{"prompt":"Поясніть своїми словами явище з уроку на прикладі з повсякденного життя.","rubric":["назвати явище","пояснити причину","навести приклад"],"hints":["Почніть з того, що ви бачите","Чому це відбувається саме так?"]}';
  const chunks = ['**Демо-пояснення.** Тут модель пояснює *поточну частину* уроку.\n\n', '- спершу суть\n- потім приклад\n\n', 'Підключіть справжню модель у «Підключення», щоб отримати пояснення за матеріалом курсу.'];
  return { chunks };
};
const dir = mkdtempSync(join(tmpdir(), 'mentor-demo-'));
const config = validateConfig({
  connectors: [{ id: 'ollama', type: 'ollama', baseUrl: 'http://localhost:11434', label: 'Ollama (локально)', model: 'qwen3:8b' }, { id: 'anthropic', type: 'anthropic', model: 'claude-sonnet-5-5', label: 'Anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY' }],
  routing: { strong: ['ollama', 'anthropic'], embed: [], allowCloud: false }, services: { whisper: { baseUrl: 'http://localhost:9000/v1' } },
});
const connectors = new Map<string, Connector>([
  ['ollama', new FakeConnector('ollama', 'local', script, false, 'Ollama (локально)', 'http://localhost:11434')],
  ['anthropic', new FakeConnector('anthropic', 'cloud', script, false, 'Anthropic', 'https://api.anthropic.com')],
]);
const app = new App({ config, configFile: join(dir, 'config.json'), home: dir, connectors, env: {} });
if (!process.argv.includes('--empty')) app.importCourse(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'docs', 'course-example.json'), 'utf8')));
const server = createMentorServer(app);
const a = await listen(server, '127.0.0.1', Number(process.argv.slice(2).find((x) => /^\d+$/.test(x)) ?? 4318));
console.log(`demo: http://127.0.0.1:${a.port}`);
