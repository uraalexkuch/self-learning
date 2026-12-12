// Демо-сервер для перегляду інтерфейсу без ключів і моделей: підроблені конектори з готовими відповідями.
// Запуск: node --import tsx scripts/ui-demo.ts [порт] [--empty]  (--empty: без курсу, щоб перевірити імпорт)
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Hardware } from '../src/local/hardware.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../src/app.js';
import { validateConfig } from '../src/config.js';
import { createMentorServer, listen } from '../src/server/server.js';
import { FakeConnector, type Script } from '../tests/helpers/fake-connector.js';
import type { Connector } from '../src/connectors/types.js';
import { diagramTemplate, geometryTemplate, modelTemplate } from '../src/content/visual-examples.js';

const script: Script = (req) => {
  const text = req.messages.map((m) => m.content).join('\n');
  // course builder: a lesson written "from the textbook" (demo text, never the source's own)
  if (/<source_excerpt>/.test(text)) {
    const title = text.match(/Урок: (.+?)\.\n/)?.[1] ?? 'Тема';
    return JSON.stringify({
      lead: `Демо-урок «${title}»: так виглядатиме урок, який пише модель.`, learn: ['Головну ідею теми', 'Як її застосувати'], min: 12,
      steps: [
        { k: 'p', t: 'Почнімо з питання', b: 'Що зміниться у фігурі, якщо потягнути одну її вершину?' },
        { k: 'd', t: 'Пояснення', b: 'Тут модель пояснює тему **своїми словами**, з прикладами.', i: 'Інше пояснення того самого, для тих, кому перше не допомогло.' },
        { k: 's', t: 'Підсумок', b: 'Коротко: головне правило й де воно стане в пригоді.' },
      ],
      quiz: [{ q: 'Скільки вершин має чотирикутник?', o: ['3', '4', '5', '6'], a: 1, e: 'Чотири сторони, чотири вершини.' }],
      exercises: [{ q: 'Один із кутів паралелограма дорівнює 70°. Знайдіть сусідній кут.', a: ['110'], sol: '180° − 70° = 110°', hints: ['Сусідні кути паралелограма в сумі дають 180°'], lvl: 1, check: { value: '180-70' } }],
      card: { t: 'Сусідні кути', x: '∠A + ∠B = 180°', pts: ['Для будь-якого паралелограма'] },
      visual: /паралелограм/i.test(title) ? geometryTemplate : null,
    });
  }
  if (/author_request/.test(text)) return JSON.stringify(/3D-макет для розбирання/.test(text) ? { ...modelTemplate, id: 'demo-generated-3d' } : { ...diagramTemplate, id: 'demo-generated' });
  if (/Оціни відповідь учня/.test(text)) return '{"score":0.8,"verdict":"correct","feedback":"Добре: головне названо.","missing":["приклад із життя"],"misconception":""}';
  if (/hints/.test(text) && /rubric/.test(text)) return '{"prompt":"Поясніть своїми словами явище з уроку на прикладі з повсякденного життя.","rubric":["назвати явище","пояснити причину","навести приклад"],"hints":["Почніть з того, що ви бачите","Чому це відбувається саме так?"]}';
  const chunks = ['**Демо-пояснення.** Тут модель пояснює *поточну частину* уроку.\n\n', '- спершу суть\n- потім приклад\n\n', 'Підключіть справжню модель у «Підключення», щоб отримати пояснення за матеріалом курсу.'];
  return { chunks };
};
const dir = mkdtempSync(join(tmpdir(), 'mentor-demo-'));

// a stand-in Ollama for the local model: version, models, a pull with progress, chat answers
const pulled = new Set<string>();
const ollama = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', async () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> : {};
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/version') return res.end(JSON.stringify({ version: '0.20.0-demo' }));
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [...pulled].map((name) => ({ name })) }));
    if (req.url === '/api/pull') {
      res.setHeader('content-type', 'application/x-ndjson');
      const total = 6_600_000_000;
      res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n');
      for (let k = 1; k <= 20; k++) { await new Promise((r) => setTimeout(r, 250)); res.write(JSON.stringify({ status: 'pulling model', total, completed: Math.round((total * k) / 20) }) + '\n'); }
      pulled.add(String(body['model']));
      return res.end(JSON.stringify({ status: 'success' }) + '\n');
    }
    if (req.url === '/api/chat') {
      res.setHeader('content-type', 'application/x-ndjson');
      for (const t of ['**Локальна Gemma 4 (демо).** ', 'Тут відповідає модель на вашому комп’ютері, ', 'без інтернету.']) res.write(JSON.stringify({ message: { role: 'assistant', content: t }, done: false }) + '\n');
      return res.end(JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 10, eval_count: 20 }) + '\n');
    }
    res.statusCode = 404; res.end('{}');
  });
});
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r));
const ollamaUrl = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
// demo hardware: a typical laptop with an 8 GB graphics card
const demoHardware = async (): Promise<Hardware> => ({ os: 'win32', arch: 'x64', cpu: { model: 'Demo CPU', cores: 16 }, ramGB: 16, freeRamGB: 9, gpus: [{ name: 'NVIDIA GeForce RTX 4060 Laptop (демо)', vendor: 'nvidia', vramGB: 8, dedicated: true }], unifiedMemory: false, modelsDir: { path: 'C:\\Users\\demo\\.ollama\\models', freeGB: 120 }, otherDisks: [], checkedAt: new Date().toISOString() });
const config = validateConfig({
  connectors: [{ id: 'ollama', type: 'ollama', baseUrl: ollamaUrl, label: 'Ollama (локально)', model: 'qwen3:8b' }, { id: 'anthropic', type: 'anthropic', model: 'claude-sonnet-5-5', label: 'Anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY' }],
  routing: { strong: ['ollama', 'anthropic'], embed: [], allowCloud: false }, services: { whisper: { baseUrl: 'http://localhost:9000/v1' } },
});
const connectors = new Map<string, Connector>([
  ['ollama', new FakeConnector('ollama', 'local', script, false, 'Ollama (локально)', 'http://localhost:11434')],
  ['anthropic', new FakeConnector('anthropic', 'cloud', script, false, 'Anthropic', 'https://api.anthropic.com')],
]);
const app = new App({ config, configFile: join(dir, 'config.json'), home: dir, connectors, env: {}, localProbe: demoHardware, admin: !process.argv.includes('--learner') });
if (!process.argv.includes('--empty')) {
  app.importCourse(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'courses', 'algebra-8.json'), 'utf8')));
}
const server = createMentorServer(app);
const a = await listen(server, '127.0.0.1', Number(process.argv.slice(2).find((x) => /^\d+$/.test(x)) ?? 4318));
console.log(`demo: http://127.0.0.1:${a.port}`);
