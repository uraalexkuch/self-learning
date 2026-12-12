#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { App, VERSION } from './app.js';
import { classifyBaseUrl } from './connectors/base.js';
import { PRESETS, presetById } from './connectors/presets.js';
import { configPath, loadConfig, mentorHome, readSecrets, saveConfig, setSecret, validateConfig, type MentorConfig } from './config.js';
import { CourseLibrary } from './content/courses.js';
import { stripMd } from './content/guide.js';
import type { Input, StepResult, StartGoal } from './learn/tutor.js';
import { createMentorServer, listen } from './server/server.js';
import { MentorError, errMessage } from './util/errors.js';

const color = process.stdout.isTTY && !process.env['NO_COLOR'];
const c = (code: number, s: string): string => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s: string): string => c(1, s), dim = (s: string): string => c(2, s), red = (s: string): string => c(31, s), green = (s: string): string => c(32, s), yellow = (s: string): string => c(33, s);
const out = (s = ''): void => { process.stdout.write(s + '\n'); };
const err = (s: string): void => { process.stderr.write(s + '\n'); };

const HELP = `mentor ${VERSION}: AI-наставник для самонавчання за будь-яким курсом, який ви імпортуєте

Використання: mentor <команда> [параметри]

  serve [--port N] [--host H] [--admin]   веб-інтерфейс (http://127.0.0.1:4317); --admin — режим розробника: підключення, візуали, курси з підручників
  chat [--goal ...] [--skip-probe]  навчатися в терміналі (мета: path:<id> | lesson:<id> | problem:<n> | довільний запит)
  course list | course import <файл.json|тека> | course use <id> | course rm <id>   курси (формат: docs/course-format.md)
  local [check | pull <модель> | use <модель>]   локальна модель Gemma 4: перевірка комп’ютера, завантаження через Ollama, підключення
  course build <підручник.pdf|.txt> --source "назва" [--authors …] [--year …] [--publisher …] [--title …] [--skeleton] [--max N] [--plan]
                       створити курс із підручника: модель пише уроки, вправи й візуали; джерело завжди зазначається
  doctor                         перевірити конфігурацію, активний курс і доступність конекторів
  init [--preset a,b] [--force]  створити config.json із шаблонів (${PRESETS.map((p) => p.id).join(', ')})
  connectors                     показати налаштовані конектори
  key set <id> | key rm <id> | key list   ключі API (зберігаються окремо від конфігурації, файл 0600)
  index [--force]                проіндексувати активний курс у Qdrant (потрібні services.qdrant і конектор ембедінгів)

Каталог даних: ${mentorHome()} (змінна MENTOR_HOME), конфігурація: ${configPath()} (MENTOR_CONFIG).`;

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case 'serve': return await cmdServe(rest);
      case 'chat': return await cmdChat(rest);
      case 'doctor': return await cmdDoctor();
      case 'init': return cmdInit(rest);
      case 'connectors': return cmdConnectors();
      case 'key': return await cmdKey(rest);
      case 'index': return await cmdIndex(rest);
      case 'local': return await cmdLocal(rest);
      case 'course': return rest[0] === 'build' ? await cmdCourseBuild(rest.slice(1)) : cmdCourse(rest);
      case undefined: case 'help': case '--help': case '-h': out(HELP); return 0;
      case '--version': case '-v': out(VERSION); return 0;
      default: err(`Невідома команда «${cmd}».\n`); err(HELP); return 2;
    }
  } catch (e) {
    err(red('Помилка: ') + errMessage(e));
    return e instanceof MentorError && e.code === 'config' ? 3 : 1;
  }
}

/* ───────── serve ───────── */

const isLoopback = (h: string): boolean => h === '127.0.0.1' || h === 'localhost' || h === '::1';

async function cmdServe(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { port: { type: 'string' }, host: { type: 'string' }, admin: { type: 'boolean' } } });
  const app = new App(values.admin ? { admin: true } : {});
  app.local.refresh(); // background check of this computer for a local model
  const host = values.host ?? '127.0.0.1';
  const port = values.port !== undefined ? Number(values.port) : app.config.server.port;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new MentorError('bad_request', 'Некоректний порт');
  const server = createMentorServer(app, { host, port, allowHosts: isLoopback(host) ? [] : [host] });
  const addr = await listen(server, host, port);
  const st = app.status();
  out(bold(`Наставник працює: http://${addr.host.includes(':') ? `[${addr.host}]` : addr.host}:${addr.port}`));
  out(`Режим: ${st.mode === 'model' ? green('модель підключена') : yellow('без моделі (матеріал курсу й наближене оцінювання)')} · хмара ${st.allowCloud ? yellow('дозволена') : green('вимкнена (приватно)')}`);
  for (const k of st.connectors) out(`  • ${k.label} [${k.kind === 'cloud' ? 'хмара' : 'локально'}] ${k.host}${k.blocked ? dim(' — заблоковано політикою приватності') : ''}`);
  if (!loadConfig().fromFile) out(dim(`Конфігурації немає, працюють типові налаштування. Створіть її: mentor init (файл ${configPath()})`));
  if (!isLoopback(host)) err(yellow('УВАГА: сервер відкрито не лише для цього комп’ютера. Автентифікації немає: будь-хто в мережі зможе користуватись вашими конекторами й ключами.'));
  out(app.admin ? yellow('Режим розробника: підключення, візуали й створення курсів із підручників') : dim('Режим учня: лише курси. Режим розробника: mentor serve --admin'));
  out(dim('Зупинити: Ctrl+C'));
  await new Promise<void>((resolve) => {
    const stop = (): void => { server.close(() => resolve()); server.closeAllConnections(); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
  });
  return 0;
}

/* ───────── doctor ───────── */

async function cmdDoctor(): Promise<number> {
  let bad = 0;
  const ok = (s: string): void => out(green('✓ ') + s), warn = (s: string): void => out(yellow('! ') + s), fail = (s: string): void => { bad++; out(red('✗ ') + s); };
  const major = Number(process.versions.node.split('.')[0]);
  major >= 20 ? ok(`Node ${process.versions.node}`) : fail(`Node ${process.versions.node}: потрібна версія 20 або новіша`);
  let loaded: ReturnType<typeof loadConfig>;
  try { loaded = loadConfig(); } catch (e) { fail(errMessage(e)); return 3; }
  loaded.fromFile ? ok(`Конфігурація: ${loaded.path}`) : warn(`Файлу конфігурації немає (${loaded.path}); використано типові налаштування. Створіть: mentor init`);
  const app = new App({ config: loaded.config });
  if (app.hasCourse) { const g = app.guide; ok(`Курс «${g.course.title}»: ${g.lessons.length} уроків, ${g.cards.length} карток, ${g.quiz.length} питань; граф передумов без циклів`); }
  else warn('Курс не імпортовано: mentor course import <файл>');
  const routing = app.router.getRouting();
  routing.allowCloud && app.router.all().some((k) => k.kind === 'cloud') ? warn('allowCloud=true: дані навчання можуть надсилатися в хмарні API') : ok(routing.allowCloud ? 'Хмарних конекторів немає: дані не залишають комп’ютер' : 'allowCloud=false: нуль трафіку в хмару');
  const results = await Promise.all(app.router.all().map(async (k) => {
    if (k.kind === 'cloud' && !routing.allowCloud) return { k, skipped: true as const };
    return { k, h: await app.testConnector(k.id).catch((e: unknown) => ({ ok: false, latencyMs: 0, detail: errMessage(e), models: [] as string[] })) };
  }));
  let usable = 0;
  for (const r of results) {
    const tag = `${r.k.label} [${r.k.kind === 'cloud' ? 'хмара' : 'локально'}, ${r.k.type}]`;
    if ('skipped' in r) { out(dim(`– ${tag}: пропущено (allowCloud=false)`)); continue; }
    if (r.h.ok) { usable++; ok(`${tag}: ${r.h.detail}, ${r.h.latencyMs} мс${r.h.models.length ? `, моделей: ${r.h.models.length}` : ''}`); }
    else warn(`${tag}: ${r.h.detail}`);
    if (r.k.kind === 'cloud' && !r.k.hasKey) warn(`  немає ключа для «${r.k.id}»: змінна середовища (apiKeyEnv) або «mentor key set ${r.k.id}»`);
  }
  usable ? ok('Є принаймні один працездатний конектор: режим «модель»') : warn('Жоден конектор не відповідає: наставник працюватиме без моделі (матеріал курсу + наближена оцінка)');
  const sv = app.status().services;
  if (sv.qdrant.enabled && app.qdrant) {
    if (app.qdrantKind === 'cloud' && !routing.allowCloud) out(dim('– Qdrant: пропущено (хмара, allowCloud=false)'));
    else { const h = await app.qdrant.health(); h.ok ? ok('Qdrant: ' + h.detail) : warn('Qdrant: ' + h.detail + ' (працюватиме лексичний пошук)'); }
    if (!existsSync(join(app.home, 'index.json'))) warn('Індексу ще немає: виконайте «mentor index»');
  } else out(dim('– Qdrant не налаштовано (лексичний пошук BM25 працює без нього)'));
  if (sv.whisper.enabled && app.whisper) {
    if (app.whisperKind === 'cloud' && !routing.allowCloud) out(dim('– Whisper: пропущено (хмара, allowCloud=false)'));
    else { const h = await app.whisper.health(); h.ok ? ok('Whisper: ' + h.detail) : warn('Whisper: ' + h.detail); }
  } else out(dim('– Whisper не налаштовано (голосове введення вимкнене)'));
  return bad ? 1 : 0;
}

/* ───────── init / connectors / key ───────── */

function cmdInit(args: string[]): number {
  const { values } = parseArgs({ args, options: { preset: { type: 'string' }, force: { type: 'boolean' }, qdrant: { type: 'string' }, whisper: { type: 'string' } } });
  const path = configPath();
  if (existsSync(path) && !values.force) throw new MentorError('bad_request', `${path} уже існує. Додайте --force, щоб перезаписати.`);
  const names = (values.preset ?? 'ollama').split(',').map((x) => x.trim()).filter(Boolean);
  const chosen = names.map((n) => presetById(n) ?? (() => { throw new MentorError('bad_request', `Невідомий шаблон «${n}». Доступні: ${PRESETS.map((p) => p.id).join(', ')}`); })());
  const conns = chosen.map((p) => ({ ...p.config, label: p.title }));
  const kinds = new Map(conns.map((k) => [k.id, k.baseUrl ? classifyBaseUrl(k.baseUrl) : 'cloud' as const]));
  const local = conns.filter((k) => kinds.get(k.id) === 'local').map((k) => k.id);
  const cloud = conns.filter((k) => kinds.get(k.id) === 'cloud').map((k) => k.id);
  const embedHost = ['ollama', 'lmstudio'].find((id) => local.includes(id));
  const raw: Record<string, unknown> = {
    connectors: conns,
    routing: { strong: [...local, ...cloud], cheap: [], embed: embedHost ? [embedHost] : [], allowCloud: cloud.length > 0 },
    services: {
      ...(values.qdrant ? { qdrant: { url: values.qdrant, collection: 'mentor_guide' } } : {}),
      ...(values.whisper ? { whisper: { baseUrl: values.whisper, model: 'whisper-1' } } : {}),
    },
    server: { port: 4317 },
  };
  const cfg: MentorConfig = validateConfig(raw);
  saveConfig(cfg, path);
  out(green('Створено ') + path);
  for (const p of chosen) out(`  • ${p.title}: ${p.hint}`);
  out(cloud.length ? yellow('Обрано хмарні конектори: allowCloud=true (локальні мають пріоритет). Вимкнути можна в «Підключення» або в config.json.') : green('Лише локальні конектори: allowCloud=false, дані не залишають комп’ютер.'));
  out('Далі: mentor doctor, потім mentor serve');
  return 0;
}

function cmdConnectors(): number {
  const app = new App();
  const st = app.status();
  out(`Режим: ${st.mode === 'model' ? 'модель' : 'без моделі'}; allowCloud=${st.allowCloud}`);
  for (const k of st.connectors) {
    const r = [k.roles.strong && 'strong', k.roles.cheap && 'cheap', k.roles.embed && 'embed'].filter(Boolean).join(',') || '—';
    out(`${k.id.padEnd(12)} ${k.kind === 'cloud' ? 'хмара  ' : 'локально'} ${k.type.padEnd(9)} ${k.host.padEnd(28)} модель=${k.model ?? '—'} ключ=${k.hasKey ? 'є' : 'немає'} ролі=${r}`);
  }
  return 0;
}

async function readSecretLine(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) { const chunks: Buffer[] = []; for await (const ch of process.stdin) chunks.push(ch as Buffer); return Buffer.concat(chunks).toString('utf8').trim(); }
  process.stdout.write(prompt);
  return new Promise((resolve, reject) => {
    let buf = '';
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
    const done = (fn: () => void): void => { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', onData); process.stdout.write('\n'); fn(); };
    const onData = (d: string): void => {
      for (const ch of d) {
        if (ch === '\r' || ch === '\n') return done(() => resolve(buf.trim()));
        if (ch === '\u0003') return done(() => reject(new MentorError('aborted', 'Скасовано')));
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1); else buf += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

async function cmdKey(args: string[]): Promise<number> {
  const [sub, id] = args;
  const known = new Set<string>(['qdrant', 'whisper', ...loadConfig().config.connectors.map((k) => k.id)]);
  if (sub === 'list') {
    const s = readSecrets();
    const ids = Object.keys(s);
    out(ids.length ? 'Збережені ключі (значення не показуються): ' + ids.join(', ') : 'Збережених ключів немає');
    return 0;
  }
  if ((sub === 'set' || sub === 'rm') && id) {
    if (!known.has(id)) throw new MentorError('bad_request', `Невідомий id «${id}». Доступні: ${[...known].join(', ')}`);
    if (sub === 'rm') { setSecret(id, ''); out(`Ключ «${id}» видалено`); return 0; }
    const key = await readSecretLine(`Ключ для «${id}» (введення приховане): `);
    if (!key) throw new MentorError('bad_request', 'Порожній ключ');
    setSecret(id, key);
    out(green('Збережено. ') + 'Змінна середовища (apiKeyEnv), якщо задана, матиме пріоритет.');
    return 0;
  }
  err('Використання: mentor key set <id> | key rm <id> | key list');
  return 2;
}

/* ───────── index ───────── */

async function cmdIndex(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { force: { type: 'boolean' } } });
  const app = new App();
  if (!app.qdrant || !app.config.services.qdrant) throw new MentorError('config', 'Qdrant не налаштовано: додайте services.qdrant.url у config.json (mentor init --qdrant http://localhost:6333)');
  const routing = app.router.getRouting();
  if (app.qdrantKind === 'cloud' && !routing.allowCloud) throw new MentorError('config', 'Qdrant у хмарі, а allowCloud=false: індексування заблоковано політикою приватності');
  const emb = app.router.chain('embed').filter((k) => k.supportsEmbeddings)[0];
  if (!emb) throw new MentorError('config', 'Немає доступного конектора для ембедінгів: додайте його в routing.embed (і дозвольте хмару, якщо він хмарний)');
  const cfgEmb = app.config.connectors.find((k) => k.id === emb.id);
  const model = `${emb.id}:${cfgEmb?.embedModel ?? app.config.services.embeddings?.model ?? 'default'}`;
  if (!app.hasCourse) throw new MentorError('config', 'Курс не імпортовано: mentor course import <файл>');
  out(`Індексую ${app.retriever.docs.length} фрагментів через «${emb.label}» у Qdrant (${app.qdrant.collection})…`);
  const r = await app.retriever.buildVectorIndex(app.qdrant, app.router, {
    collection: app.qdrant.collection, manifestPath: join(app.home, 'index', `${app.courseId ?? '_'}.json`), model, ...(values.force ? { force: true } : {}),
    onProgress: (d, t) => { if (process.stdout.isTTY) process.stdout.write(`\r  ${d}/${t}`); },
  });
  if (process.stdout.isTTY) out();
  out(r.skipped ? green('Індекс актуальний: перебудова не потрібна (--force, щоб примусити)') : green(`Готово: ${r.indexed} фрагментів, розмірність ${r.dim}`));
  return 0;
}

/* ───────── course ───────── */

async function cmdLocal(args: string[]): Promise<number> {
  const [sub = 'check', tag] = args;
  const app = new App();
  app.local.refresh(); await app.local.settled();
  const st = app.local.state();
  const hw = st.hardware;
  if (!hw) { err(`Не вдалося перевірити комп’ютер: ${st.error ?? 'невідома помилка'}`); return 1; }
  if (sub === 'check') {
    out(bold('Комп’ютер'));
    out(`  Процесор: ${hw.cpu.model} (${hw.cpu.cores} потоків) · пам’ять ${hw.ramGB} ГБ (вільно ${hw.freeRamGB})`);
    for (const g of hw.gpus) out(`  Графіка: ${g.name}${g.vramGB ? ` · ${g.vramGB} ГБ` : g.dedicated ? '' : ' (спільна пам’ять)'}`);
    out(`  Моделі Ollama: ${hw.modelsDir.path} · вільно ${hw.modelsDir.freeGB === null ? 'не виміряно' : hw.modelsDir.freeGB + ' ГБ'}`);
    out(bold('Ollama'));
    out(st.ollama?.running ? green(`  працює${st.ollama.version ? ' ' + st.ollama.version : ''}; моделі: ${st.ollama.models.join(', ') || 'немає'}`) : st.ollama?.installed ? yellow('  встановлена, але не запущена') : yellow('  не встановлена: https://ollama.com/download (Windows: winget install Ollama.Ollama)'));
    out(bold('Gemma 4'));
    const mark = { fast: green('швидко'), ok: green('придатно'), slow: yellow('повільно'), no: dim('не вміщується') };
    for (const m of st.recommendation!.models) out(`  ${m.tag === st.recommendation!.choice ? green('→') : ' '} ${m.tag.padEnd(12)} ${String(m.sizeGB).padStart(4)} ГБ  ${mark[m.fit]}  ${dim(m.reason)}${m.diskOk ? '' : yellow(' · замало місця на диску')}`);
    out(st.recommendation!.reason);
    if (st.active) out(dim(`Підключено: ${st.active}`));
    else if (st.recommendation!.choice) out(dim(`Завантажити й підключити: mentor local pull ${st.recommendation!.choice}`));
    return 0;
  }
  if ((sub === 'pull' || sub === 'use') && tag) {
    if (sub === 'use') { await app.local.use(tag); out(green(`Підключено ${tag}: наставник відповідає й пояснює локальною моделлю`)); return 0; }
    if (!st.ollama?.running) { if (st.ollama?.installed) await app.local.startOllama(); else { err('Ollama не встановлена: https://ollama.com/download'); return 1; } }
    app.local.pull(tag);
    let last = '';
    for (;;) {
      const p = app.local.state().pull!;
      const line = p.total ? `${p.status} ${Math.floor((p.completed / p.total) * 100)}%` : p.status;
      if (line !== last) { out(dim(line)); last = line; }
      if (p.state !== 'running') { if (p.state === 'done') { out(green(`Готово: ${tag} підключено`)); return 0; } err(`Не вдалося: ${p.error}`); return 1; }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  err('Використання: mentor local [check | pull <модель> | use <модель>]');
  return 2;
}

async function cmdCourseBuild(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    source: { type: 'string' }, authors: { type: 'string' }, year: { type: 'string' }, publisher: { type: 'string' }, url: { type: 'string' },
    title: { type: 'string' }, skeleton: { type: 'boolean' }, max: { type: 'string' }, plan: { type: 'boolean' },
  } });
  const file = positionals[0];
  if (!file || !existsSync(file)) { err('Використання: mentor course build <підручник.pdf|.txt> --source "назва джерела" [--authors …] [--year …] [--skeleton] [--max N] [--plan]'); return 2; }
  const app = new App();
  const info = await app.builds.addSource(readFileSync(file), basename(file));
  out(`${bold(info.file)}: ${info.pages} стор., ${info.fromToc ? 'структура за змістом' : 'змісту не знайдено, поділ на частини'}`);
  for (const c of info.chapters) { out(`  ${bold(c.t)}`); for (const l of c.lessons) out(dim(`    ${l.src}  (${l.chars} симв.)`)); }
  out(dim(`Джерело (з метаданих чи назви файлу): ${info.guess.title}${info.guess.authors ? ', ' + info.guess.authors : ''}`));
  if (values.plan) return 0;
  const title = values.source?.trim();
  if (!title) { err('Вкажіть джерело: --source "назва підручника" (і бажано --authors, --year). Курс завжди зберігає посилання на джерело.'); return 2; }
  const mode = values.skeleton ? 'skeleton' : 'full';
  const job = app.builds.start({
    sourceId: info.id, mode,
    source: { title, ...(values.authors ? { authors: values.authors } : {}), ...(values.year ? { year: values.year } : {}), ...(values.publisher ? { publisher: values.publisher } : {}), ...(values.url ? { url: values.url } : {}) },
    ...(values.title ? { title: values.title } : {}), ...(values.max ? { maxLessons: Number(values.max) } : {}),
  });
  let last = '';
  for (;;) {
    const j = app.builds.get(job.id);
    const line = `${j.progress.done}/${j.progress.total || '…'} ${j.progress.current}`;
    if (line !== last) { out(dim(line)); last = line; }
    if (j.state !== 'running') {
      if (j.state !== 'done') { err(`Не вдалося: ${j.error}`); return 1; }
      const r = j.report!;
      out(green(`Курс створено: ${j.courseId}. Уроків ${r.lessons} (написано ${r.written}, каркас ${r.skeleton}), вправ ${r.exercises}, візуалів ${r.visuals}`));
      if (r.droppedExercises || r.copyRetries || r.unverifiedExercises) out(dim(`Відкинуто вправ із хибною відповіддю: ${r.droppedExercises}; без автоматичної перевірки: ${r.unverifiedExercises}; переписано через дослівні збіги: ${r.copyRetries}`));
      for (const w of r.warnings.slice(0, 20)) out(dim(`  · ${w}`));
      return 0;
    }
    await new Promise((res) => setTimeout(res, 500));
  }
}

function cmdCourse(args: string[]): number {
  const [sub, arg] = args;
  const lib = new CourseLibrary(join(mentorHome(), 'courses'));
  if (sub === 'list' || sub === undefined) {
    const list = lib.list();
    if (!list.length) { out('Курсів немає. Імпортуйте: mentor course import <файл.json|тека>'); return 0; }
    for (const k of list) out(`${k.active ? green('●') : ' '} ${bold(k.id)}  ${k.title} ${dim(`(${k.lessons} уроків)`)}`);
    return 0;
  }
  if (sub === 'import' && arg) {
    const r = lib.import(CourseLibrary.readSource(arg));
    out(green(`${r.replaced ? 'Оновлено' : 'Імпортовано'} курс «${r.course.title}» (${r.id}): ${r.lessons} уроків`) + (lib.activeId() === r.id ? '' : dim(`  · зробити активним: mentor course use ${r.id}`)));
    return 0;
  }
  if (sub === 'use' && arg) { lib.setActive(arg); out(green(`Активний курс: ${arg}`)); return 0; }
  if (sub === 'rm' && arg) { lib.remove(arg); out(green(`Курс ${arg} видалено`) + dim(' (прогрес і власні візуали лишаються в каталозі даних)')); return 0; }
  err('Використання: mentor course list | course import <файл.json|тека> | course use <id> | course rm <id>');
  return 2;
}

/* ───────── chat ───────── */

function parseGoalArg(v: string, app: App): StartGoal {
  const [k, ...r] = v.split(':'); const rest = r.join(':');
  if (k === 'path' && app.guide.paths.some((p) => p.id === rest)) return { type: 'path', id: rest };
  if (k === 'lesson' && app.guide.byId.has(rest)) return { type: 'lesson', id: rest };
  if (k === 'problem' && Number.isInteger(Number(rest))) return { type: 'problem', index: Number(rest) };
  if (k === 'review') return { type: 'review' };
  return { type: 'free', text: v };
}

async function cmdChat(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { goal: { type: 'string' }, 'skip-probe': { type: 'boolean' } } });
  const app = new App();
  if (!app.hasCourse) throw new MentorError('config', 'Курс не імпортовано: mentor course import <файл> (формат: docs/course-format.md)');
  const rl = createInterface({ input: process.stdin, terminal: !!process.stdin.isTTY });
  // рядки з каналу (pipe) надходять пачкою: читаємо через ітератор, щоб жоден не загубився
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (p: string): Promise<string> => {
    process.stdout.write(p);
    const r = await lines.next();
    if (r.done) throw new MentorError('aborted', 'Введення завершено');
    if (!process.stdin.isTTY) out(dim(String(r.value)));
    return String(r.value).trim();
  };
  try {
    out(bold(`Наставник · ${app.guide.course.title}`) + dim(app.status().mode === 'model' ? '  (модель підключена)' : '  (без моделі)'));
    let goal: StartGoal;
    if (values.goal) goal = parseGoalArg(values.goal, app);
    else {
      app.guide.paths.forEach((p, i) => out(`  ${i + 1}) ${p.t}: ${dim(p.d)}`));
      const due = app.tutor.progress().due;
      if (due) out(`  r) Повторення (${due})`);
      const a = await ask('Оберіть шлях (номер), r — повторення, або опишіть тему: ');
      const n = Number(a);
      goal = a === 'r' ? { type: 'review' } : Number.isInteger(n) && n >= 1 && n <= app.guide.paths.length ? { type: 'path', id: app.guide.paths[n - 1]!.id } : { type: 'free', text: a };
    }
    let cur: StepResult = await app.tutor.start(goal, { skipProbe: !!values['skip-probe'] });
    for (;;) {
      if (cur.notice) out(yellow('! ' + cur.notice));
      printFeedback(cur);
      const t = cur.turn;
      if (t.type === 'summary') { printSummary(t.summary); return 0; }
      const input = await readTurn(cur, ask);
      if (input === 'quit') { out(dim('Сесію збережено; продовжити можна у веб-інтерфейсі.')); return 0; }
      if (input === 'ask') { const q = await ask('Ваше питання: '); if (q) { const a = await app.tutor.ask(q, {}); out('\n' + stripMd(a.answer) + '\n'); } continue; }
      cur = await app.tutor.advance(cur.sessionId, input);
    }
  } catch (e) {
    if (e instanceof MentorError && e.code === 'aborted') { out(dim('\nСесію збережено; продовжити можна у веб-інтерфейсі.')); return 0; }
    throw e;
  } finally { rl.close(); }
}

function printFeedback(r: StepResult): void {
  const f = r.feedback; if (!f) return;
  const tag = { correct: green('Правильно'), partial: yellow('Частково'), wrong: red('Не зовсім'), hint: yellow('Підказка'), info: dim('Зверніть увагу') }[f.kind];
  out(`\n${tag}: ${stripMd(f.text)}`);
  if (f.explanation) out(dim(stripMd(f.explanation)));
  if (f.missing?.length) out(dim('Чого не вистачило: ' + f.missing.join('; ')));
  out();
}

function printSummary(s: { lessons: { title: string; before: number; after: number }[]; weak: { title: string }[]; next: { title: string }[] }): void {
  out('\n' + bold('Підсумок'));
  for (const l of s.lessons) out(`  ${l.title}: ${Math.round(l.before * 100)}% → ${bold(Math.round(l.after * 100) + '%')}`);
  if (s.weak.length) out('Варто повторити: ' + s.weak.map((w) => w.title).join(', '));
  if (s.next.length) out('Що далі: ' + s.next.map((n) => n.title).join(', '));
}

async function readTurn(cur: StepResult, ask: (p: string) => Promise<string>): Promise<Input | 'quit' | 'ask'> {
  const t = cur.turn;
  const common = ' (q — вийти, ? — питання до курсу)';
  const meta = async (a: string): Promise<'quit' | 'ask' | undefined> => (a === 'q' ? 'quit' : a === '?' ? 'ask' : undefined);
  switch (t.type) {
    case 'probe': case 'check': case 'review': {
      out(bold(`\n[${t.n}/${t.of}] ${t.q.lessonTitle}`)); out(t.q.prompt);
      if (t.q.kind === 'mc') {
        t.q.options!.forEach((o, i) => out(`  ${i + 1}) ${o}`));
        for (;;) {
          const a = await ask(`Номер відповіді, 0 — не знаю${common}: `);
          const m = await meta(a); if (m) return m;
          if (a === '0') return { dontKnow: true };
          const n = Number(a); if (Number.isInteger(n) && n >= 1 && n <= t.q.options!.length) return { choice: n - 1 };
          out(red('Введіть номер варіанта.'));
        }
      }
      const a = await ask(`Відповідь (порожньо — не знаю)${common}: `);
      const m = await meta(a); if (m) return m;
      return a ? { text: a } : { dontKnow: true };
    }
    case 'plan': {
      out(bold('\nПлан') + dim(`  ≈${t.plan.totalMinutes} хв`));
      t.plan.steps.forEach((s, i) => out(`  ${i + 1}. ${s.title} ${dim(`(${s.minutes} хв, ${s.reason === 'goal' ? 'ціль' : 'передумова'})`)}`));
      if (t.known.length) out(dim('Пропускаємо як відоме: ' + t.known.map((k) => k.title).join(', ')));
      const a = await ask(`Enter — почати, s — одразу до практики${common}: `);
      const m = await meta(a); if (m) return m;
      return a === 's' ? { ack: 'skip' } : { ack: 'ok' };
    }
    case 'predict': {
      out(bold(`\nУрок ${t.n}/${t.of}: ${t.title}`)); out(stripMd(t.prompt));
      const a = await ask(`Ваші гіпотези (порожньо — пропустити)${common}: `);
      const m = await meta(a); if (m) return m;
      return a ? { text: a } : { ack: 'skip' };
    }
    case 'explain': {
      out(bold(`\n${t.title} · частина ${t.beat + 1}/${t.beats}`)); out(stripMd(t.markdown));
      const a = await ask(`Enter — далі, u — незрозуміло${common}: `);
      const m = await meta(a); if (m) return m;
      return a === 'u' ? { ack: 'unclear' } : { ack: 'ok' };
    }
    case 'practice': {
      out(bold(`\nПрактика ${t.index}/${t.of}`)); out(stripMd(t.prompt));
      const a = await ask(`Відповідь (h — підказка ${t.hints}/${t.maxHints}, порожньо — не знаю)${common}: `);
      const m = await meta(a); if (m) return m;
      return a === 'h' ? { hint: true } : a ? { text: a } : { dontKnow: true };
    }
    default: return { ack: 'ok' };
  }
}

/* запуск лише коли файл виконується напряму */
const direct = ((): boolean => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })();
if (direct) main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
