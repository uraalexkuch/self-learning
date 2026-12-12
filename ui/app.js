'use strict';
/* Наставник: клієнт без залежностей. Увесь текст моделі виводиться через textContent (без innerHTML). */

const state = { status: null, guide: null, progress: null, sessions: [], session: null, feedback: null, notice: null, error: null, busy: false, live: null, tab: 'path', skipProbe: false, askOpen: false, ask: { busy: false, answer: null, sources: [], live: null, error: null, q: '' }, drafts: {}, page: null, visualCache: {}, courses: { list: [], active: null, busy: false, message: '', error: '', confirm: '' }, build: { source: null, form: {}, job: null, busy: false, error: '' }, vz: { lessonId: '', list: [], json: '', errors: [], busy: false, genPrompt: '', genKind: 'diagram', genError: '', message: '' } };

/* ───────── утиліти ───────── */

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else if (k === 'htmlFor') el.htmlFor = v;
    else if (k in el && !k.includes('-')) { try { el[k] = v; } catch { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) { if (kid == null || kid === false) continue; el.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
  return el;
}

async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error((j && j.error && j.error.message) || `Помилка ${r.status}`);
  return j;
}

async function stream(path, body, onDelta) {
  const r = await fetch(path + '?stream=1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) { const j = await r.json().catch(() => null); throw new Error((j && j.error && j.error.message) || `Помилка ${r.status}`); }
  const reader = r.body.getReader(); const dec = new TextDecoder();
  let buf = ''; let result = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = /^event: (.*)$/m.exec(block); const data = /^data: (.*)$/m.exec(block);
      if (!ev || !data) continue;
      const d = JSON.parse(data[1]);
      if (ev[1] === 'delta') onDelta(d.text);
      else if (ev[1] === 'result') result = d;
      else if (ev[1] === 'error') throw new Error(d.message);
    }
  }
  if (!result) throw new Error('З’єднання перервано. Оновіть сторінку: стан сесії збережено.');
  return result;
}

/* Безпечний мінімальний markdown: абзаци, списки, заголовки, **жирний**, `код`, блоки коду. Посилання не створюються. */
function inline(text) {
  const out = []; const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g; let last = 0; let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    out.push(t[0] === '`' ? h('code', null, t.slice(1, -1)) : t.startsWith('**') ? h('strong', null, t.slice(2, -2)) : h('em', null, t.slice(1, -1)));
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
function md(src) {
  const root = h('div', { class: 'md' });
  const lines = String(src || '').replace(/\r/g, '').split('\n');
  let i = 0;
  while (i < lines.length) {
    const ln = lines[i];
    if (/^```/.test(ln)) { const buf = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); i++; root.append(h('pre', null, h('code', null, buf.join('\n')))); continue; }
    const hm = /^(#{1,4})\s+(.*)$/.exec(ln);
    if (hm) { root.append(h(hm[1].length <= 2 ? 'h3' : 'h4', null, inline(hm[2]))); i++; continue; }
    if (/^\s*[-*•]\s+/.test(ln)) { const ul = h('ul'); while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) ul.append(h('li', null, inline(lines[i++].replace(/^\s*[-*•]\s+/, '')))); root.append(ul); continue; }
    if (/^\s*\d+[.)]\s+/.test(ln)) { const ol = h('ol'); while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) ol.append(h('li', null, inline(lines[i++].replace(/^\s*\d+[.)]\s+/, '')))); root.append(ol); continue; }
    if (!ln.trim()) { i++; continue; }
    const buf = [ln]; i++;
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\s*[-*•]\s|\s*\d+[.)]\s)/.test(lines[i])) buf.push(lines[i++]);
    root.append(h('p', null, inline(buf.join(' '))));
  }
  return root;
}

const pct = (x) => Math.round(x * 100) + '%';
const lessonTitle = (id) => { const l = state.guide && state.guide.lessons.find((x) => x.id === id); return l ? l.t : id; };

/* ───────── стан і завантаження ───────── */

async function refreshStatus() { try { state.status = await api('GET', '/api/status'); } catch (e) { state.error = e.message; } }
async function refreshProgress() { try { state.progress = await api('GET', '/api/progress'); } catch { /* не критично */ } }
async function refreshSessions() { try { state.sessions = (await api('GET', '/api/sessions')).sessions; } catch { /* не критично */ } }

/** (Re)loads everything that depends on the active course. */
async function loadCourseData() {
  const [status, guide, progress, courses] = await Promise.all([api('GET', '/api/status'), api('GET', '/api/guide'), api('GET', '/api/progress'), api('GET', '/api/courses')]);
  Object.assign(state, { status, guide, progress });
  state.courses.list = courses.courses; state.courses.active = courses.active;
  state.visualCache = {}; state.vz.lessonId = ''; state.vz.list = []; state.vz.json = '';
  document.title = status.course ? `Наставник · ${status.course.title}` : 'Наставник';
  await refreshSessions();
}

async function init() {
  try {
    await loadCourseData();
    const saved = sessionStorageGet('mentor.session');
    if (saved) { try { applyResult(await api('GET', '/api/session/' + saved), true); } catch { sessionStorageSet('mentor.session', ''); } }
  } catch (e) { state.error = e.message; }
  render();
}
function sessionStorageGet(k) { try { return sessionStorage.getItem(k) || ''; } catch { return ''; } }
function sessionStorageSet(k, v) { try { sessionStorage.setItem(k, v); } catch { /* приватний режим */ } }

function applyResult(res, keep) {
  state.session = res;
  if (!keep) { state.feedback = res.feedback || null; state.notice = res.notice || null; }
  state.error = null;
  sessionStorageSet('mentor.session', res.sessionId);
}

/* ───────── дії ───────── */

async function startGoal(goal, opts = {}) {
  if (state.busy) return;
  state.busy = true; state.error = null; render();
  try { applyResult(await api('POST', '/api/session', { goal, skipProbe: !!(opts.skipProbe ?? state.skipProbe) })); state.feedback = null; }
  catch (e) { state.error = e.message; }
  finally { state.busy = false; render(); focusMain(); await refreshProgress(); await refreshSessions(); }
}

async function resume(id) {
  try { applyResult(await api('GET', '/api/session/' + id), true); state.feedback = null; } catch (e) { state.error = e.message; }
  render(); focusMain();
}

async function step(input) {
  if (state.busy || !state.session) return;
  state.busy = true; state.live = null; state.error = null; render();
  const id = state.session.sessionId;
  try {
    applyResult(await stream(`/api/session/${id}/step`, { input }, (t) => { state.live = (state.live || '') + t; paintLive(); }));
  } catch (e) {
    state.error = e.message;
    try { applyResult(await api('GET', '/api/session/' + id), true); } catch { /* залишаємо як є */ }
  } finally { state.busy = false; state.live = null; render(); focusMain(); await refreshProgress(); }
}

function leave() { state.page = null; state.session = null; state.feedback = null; state.notice = null; sessionStorageSet('mentor.session', ''); refreshSessions().then(render); render(); }

function focusMain() { const m = document.getElementById('main'); if (m) { const f = m.querySelector('[data-autofocus]'); (f || m).focus({ preventScroll: false }); } }

/* ───────── загальні частини ───────── */

function renderTop() {
  const s = state.status;
  const top = document.getElementById('top'); top.replaceChildren(...[
    h('button', { class: 'brand', onclick: () => leave(), 'aria-label': 'На головну' }, h('img', { src: '/favicon.svg', alt: '' }), 'Наставник'),
    s && h('button', { class: 'course-btn', onclick: openCourses, 'aria-current': state.page === 'courses' ? 'page' : null, title: 'Курси: вибір, імпорт, видалення' }, s.course ? s.course.title : 'Курс не додано', h('span', { 'aria-hidden': 'true' }, ' ▾')),
    h('span', { class: 'spacer' }),
    s && s.admin && h('span', { class: 'pill ' + (s.mode === 'model' ? 'model' : 'offline'), title: s.mode === 'model' ? 'Під час навчання пояснює й оцінює модель' : 'Навчання повністю за матеріалом курсу, без моделі' + (s.authoring ? '; модель підключена для створення курсів і візуалів' : '') }, s.mode === 'model' ? '● навчання з моделлю' : '○ навчання без моделі'),
    s && s.admin && h('span', { class: 'pill ' + (s.allowCloud ? 'cloud' : 'local'), title: s.allowCloud ? 'Дані навчання можуть надсилатись у хмарні API' : 'Дані не залишають ваш комп’ютер' }, s.allowCloud ? 'хмара дозволена' : 'приватно'),
    s && s.admin && s.course ? h('button', { onclick: () => openVisuals(), 'aria-current': state.page === 'visuals' ? 'page' : null }, 'Візуали') : null,
    s && s.admin ? h('button', { onclick: openSettings }, 'Підключення') : null,
  ].filter(Boolean));
}

/** «Джерело: автори, «назва», рік · § 1, п. 2, с. 16–25»: authorship is always visible next to the material. */
function citation(src) { return src ? [src.authors, '«' + src.title + '»', src.year, src.publisher].filter(Boolean).join(', ') : ''; }
function sourceLine(lessonId) {
  const g = state.guide; if (!g || !g.course || !g.course.source) return null;
  const l = g.lessons.find((x) => x.id === lessonId);
  return h('p', { class: 'source-line small muted' }, 'Джерело: ', citation(g.course.source), l && l.src ? ' · ' + l.src : '');
}

function errorBox() { return state.error && h('div', { class: 'error', role: 'alert' }, state.error); }
function noticeBox() { return state.notice && h('div', { class: 'notice', role: 'status' }, state.notice); }

function feedbackBox() {
  const f = state.feedback; if (!f) return null;
  const label = { correct: 'Правильно', partial: 'Частково', wrong: 'Не зовсім', hint: 'Підказка', info: 'Зверніть увагу' }[f.kind] || '';
  return h('div', { class: 'fb ' + f.kind, role: 'status' },
    f.kind !== 'info' && f.kind !== 'hint' && h('div', { class: 't' }, label),
    md(f.text),
    f.explanation && h('details', { open: f.kind === 'wrong' || f.kind === 'partial' }, h('summary', null, 'Пояснення'), md(f.explanation)),
    f.missing && f.missing.length ? h('div', { class: 'small' }, h('b', null, 'Чого не вистачило: '), f.missing.join('; ')) : null,
  );
}

const PHASES = [['measure', 'Діагностика'], ['plan', 'План'], ['teach', 'Навчання'], ['practice', 'Практика'], ['done', 'Підсумок']];
function stepper(phase) {
  if (phase === 'review') return h('ol', { class: 'stepper', 'aria-label': 'Етапи' }, h('li', { class: 'on' }, 'Повторення'), h('li', null, 'Підсумок'));
  const idx = PHASES.findIndex((p) => p[0] === phase);
  return h('ol', { class: 'stepper', 'aria-label': 'Етапи' }, PHASES.map(([k, t], i) => h('li', { class: i === idx ? 'on' : i < idx ? 'past' : '', 'aria-current': i === idx ? 'step' : null }, t)));
}

function micButton(ta) {
  const w = state.status && state.status.services.whisper;
  if (!w || !w.enabled || w.blocked || !(navigator.mediaDevices && window.MediaRecorder)) return null;
  let rec = null; let chunks = [];
  const btn = h('button', { type: 'button', class: 'ghost', 'aria-pressed': 'false', title: 'Надиктувати відповідь (розпізнавання через ваш Whisper)' }, '🎤 Надиктувати');
  btn.addEventListener('click', async () => {
    if (rec && rec.state === 'recording') { rec.stop(); return; }
    try {
      const stream0 = await navigator.mediaDevices.getUserMedia({ audio: true });
      rec = new MediaRecorder(stream0); chunks = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = async () => {
        stream0.getTracks().forEach((t) => t.stop());
        btn.setAttribute('aria-pressed', 'false'); btn.textContent = '… розпізнаю'; btn.disabled = true;
        try {
          const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
          const r = await fetch('/api/stt?lang=uk', { method: 'POST', headers: { 'content-type': blob.type.split(';')[0] || 'audio/webm' }, body: blob });
          const j = await r.json();
          if (!r.ok) throw new Error(j.error && j.error.message);
          ta.value = (ta.value ? ta.value.trimEnd() + ' ' : '') + j.text; ta.dispatchEvent(new Event('input'));
        } catch (e) { state.error = 'Розпізнавання: ' + e.message; render(); }
        btn.disabled = false; btn.textContent = '🎤 Надиктувати';
      };
      rec.start(); btn.setAttribute('aria-pressed', 'true'); btn.textContent = '■ Зупинити запис';
    } catch (e) { state.error = 'Мікрофон недоступний: ' + e.message; render(); }
  });
  return btn;
}

/** One-line answer for exercises with an exact answer; Enter submits. */
function answerField(key, onSubmit) {
  const hint = 'Наприклад: 2; −3 або (x−1)/x';
  const inp = h('input', { type: 'text', class: 'answer', placeholder: hint, 'aria-label': 'Ваша відповідь', autocomplete: 'off', spellcheck: false, 'data-autofocus': true, oninput: () => { state.drafts[key] = inp.value; }, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); onSubmit(); } } });
  inp.value = state.drafts[key] || '';
  return inp;
}

function textInput(key, placeholder, rows) {
  const ta = h('textarea', { placeholder, rows: rows || 5, 'aria-label': placeholder, 'data-autofocus': true, oninput: () => { state.drafts[key] = ta.value; } });
  ta.value = state.drafts[key] || '';
  return ta;
}

/* ───────── головний екран ───────── */

function homeView() {
  if (state.status && !state.status.course) return emptyView();
  const g = state.guide; const p = state.progress;
  const known = p ? p.known : 0; const total = g && g.lessons.length ? g.lessons.length : 1;
  const unfinished = state.sessions.filter((s) => s.phase !== 'done').slice(0, 3);
  const root = h('div', null,
    h('h1', null, 'Чого хочете навчитись?'),
    h('p', { class: 'muted' }, 'Наставник спершу з’ясує, що ви вже знаєте, складе план лише з потрібних уроків, пояснить, перевірить і дасть практичні задачі.'),
    errorBox(), noticeBox(),
    h('div', { class: 'card' },
      h('div', { class: 'row' },
        h('div', null, h('b', null, `Засвоєно ${known} із ${total} уроків`), h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': known, 'aria-valuemin': 0, 'aria-valuemax': total, style: 'margin-top:.35rem;width:220px' }, h('i', { style: `width:${(known / total) * 100}%` }))),
        h('span', { class: 'spacer' }),
        p && p.due > 0 ? h('button', { class: 'primary', onclick: () => startGoal({ type: 'review' }), disabled: state.busy }, `Повторити (${p.due})`) : h('span', { class: 'muted small' }, 'Повторень на сьогодні немає'),
      ),
      unfinished.length ? h('div', { style: 'margin-top:.8rem' }, h('span', { class: 'small muted' }, 'Незавершені сесії: '), unfinished.map((s) => h('button', { class: 'link', onclick: () => resume(s.id) }, s.title || 'Сесія', ' · '))) : null,
    ),
    tabsView(),
    h('label', { class: 'check small muted' }, h('input', { type: 'checkbox', checked: state.skipProbe, onchange: (e) => { state.skipProbe = e.target.checked; } }), 'Пропустити діагностику (я сам оціню, що вже знаю)'),
    h('details', { class: 'ask', open: state.askOpen, ontoggle: (e) => { state.askOpen = e.target.open; } }, h('summary', null, 'Запитати про щось із курсу'), askView()),
  );
  return root;
}

function tabsView() {
  const g = state.guide; if (!g) return h('p', { class: 'muted' }, 'Завантаження…');
  const tabs = [['path', 'Шлях'], ['lesson', 'Урок'], ['problem', 'Проблема'], ['free', 'Свій запит']];
  const body = state.tab === 'path' ? h('div', { class: 'grid' }, g.paths.map((p) => h('button', { class: 'goal card', style: 'margin:0', disabled: state.busy, onclick: () => startGoal({ type: 'path', id: p.id }) }, h('b', null, p.t), h('span', { class: 'muted small' }, p.d), h('span', { class: 'small' }, `${p.ids.length} уроків · ≈${p.ids.reduce((a, id) => a + ((g.lessons.find((l) => l.id === id) || {}).min || 0), 0)} хв`))))
    : state.tab === 'lesson' ? lessonPicker()
    : state.tab === 'problem' ? h('div', { class: 'col' }, g.problems.map((p) => h('button', { class: 'goal card', style: 'margin:0', disabled: state.busy, onclick: () => startGoal({ type: 'problem', index: p.index }) }, h('b', null, p.symptom), h('span', { class: 'muted small' }, p.lessons.map(lessonTitle).join(' · ')))))
    : freeForm();
  return h('div', null, h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([k, t]) => h('button', { role: 'tab', 'aria-selected': String(state.tab === k), onclick: () => { state.tab = k; render(); } }, t))), h('div', { style: 'margin-top:14px', role: 'tabpanel' }, body));
}

function lessonPicker() {
  const g = state.guide; const st = new Map((state.progress ? state.progress.lessons : []).map((l) => [l.id, l]));
  return h('div', null, g.chapters.map((ch) => {
    const ls = g.lessons.filter((l) => l.ch === ch.n); if (!ls.length) return null;
    return h('div', null, h('h3', null, `${ch.n}. ${ch.t}`), h('div', { class: 'chips' }, ls.map((l) => {
      const s = st.get(l.id) || {};
      return h('button', { class: 'chip', disabled: state.busy, title: `${l.lead}\n≈${l.min} хв`, onclick: () => startGoal({ type: 'lesson', id: l.id }) },
        h('span', { class: 'dot ' + (s.status || '') + (s.inferred ? ' inferred' : ''), 'aria-hidden': 'true' }), l.t, h('span', { class: 'sr' }, ' — ' + ({ unknown: 'не вивчено', learning: 'вивчається', known: 'відомо', mastered: 'засвоєно' }[s.status || 'unknown'])));
    })));
  }), h('p', { class: 'small muted' }, 'Позначки: ○ невідомо · ◐ вивчається · ● відомо. Пунктирна позначка означає припущення за пов’язаними уроками, а не пряму перевірку.'));
}

function freeForm() {
  const input = h('input', { type: 'text', placeholder: 'Що саме хочете зрозуміти? Опишіть своїми словами', 'aria-label': 'Свій запит', maxLength: 300, 'data-autofocus': true });
  const go = () => { const t = input.value.trim(); if (t) startGoal({ type: 'free', text: t }); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return h('div', { class: 'row' }, h('div', { style: 'flex:1;min-width:240px' }, input), h('button', { class: 'primary', disabled: state.busy, onclick: go }, 'Почати'));
}

/* ───────── сесія ───────── */

function sessionView() {
  const s = state.session; const t = s.turn;
  const root = h('div', null, stepper(s.phase), errorBox(), noticeBox());
  if (state.busy && state.live != null) { root.append(h('div', { class: 'card' }, h('div', { class: 'meta' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), 'Наставник пояснює…'), h('div', { id: 'live', class: 'live' }, md(state.live)))); return root; }
  if (state.busy) { root.append(h('div', { class: 'card', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), ' Думаю… (локальним моделям може знадобитись хвилина)')); return root; }
  const fb = feedbackBox(); if (fb) root.append(fb);
  root.append(turnView(t));
  if (t.type !== 'summary') root.append(h('details', { class: 'ask', open: state.askOpen, ontoggle: (e) => { state.askOpen = e.target.open; } }, h('summary', null, 'Є питання по темі?'), askView(t.lessonId || (t.q && t.q.lessonId))));
  root.append(h('p', null, h('button', { class: 'link', onclick: leave }, '← Вийти до вибору теми (сесію збережено)')));
  return root;
}

function paintLive() { const el = document.getElementById('live'); if (!el) { render(); return; } el.replaceChildren(md(state.live)); }

function turnView(t) {
  switch (t.type) {
    case 'probe': case 'check': case 'review': return questionView(t);
    case 'plan': return planView(t);
    case 'predict': return predictView(t);
    case 'explain': return explainView(t);
    case 'practice': return practiceView(t);
    case 'summary': return summaryView(t.summary);
    default: return h('div', { class: 'card' }, md(t.text || ''));
  }
}

function questionView(t) {
  const q = t.q; const label = { probe: 'Діагностика', check: t.repair ? 'Перевірка ще раз' : 'Перевірка', review: 'Повторення' }[t.type];
  let chosen = -1; let submit; const key = 'q:' + q.id;
  const card = h('div', { class: 'card' }, h('div', { class: 'meta' }, h('b', null, label), `питання ${t.n} із ${t.of}`, h('span', null, '· ', q.lessonTitle)), h('div', { class: 'prompt', id: 'qp' }, q.kind === 'exercise' ? md(q.prompt) : q.prompt));
  if (q.kind === 'mc') {
    const list = h('ul', { class: 'options', role: 'radiogroup', 'aria-labelledby': 'qp' });
    const items = q.options.map((o, i) => { const b = h('button', { type: 'button', class: 'opt', role: 'radio', 'aria-checked': 'false', onclick: () => select(i) }, h('span', { class: 'k' }, i + 1), h('span', null, o)); list.append(h('li', null, b)); return b; });
    const select = (i) => { chosen = i; items.forEach((b, j) => b.setAttribute('aria-checked', String(j === i))); submit.disabled = false; };
    submit = h('button', { class: 'primary', disabled: true, onclick: () => step({ choice: chosen }) }, 'Відповісти');
    items[0] && items[0].setAttribute('data-autofocus', '');
    card.append(list, h('div', { class: 'row' }, submit, h('button', { class: 'ghost', onclick: () => step({ dontKnow: true }) }, 'Не знаю')));
    card.addEventListener('keydown', (e) => { const n = Number(e.key); if (n >= 1 && n <= q.options.length && e.target.tagName !== 'TEXTAREA') select(n - 1); if (e.key === 'Enter' && chosen >= 0 && !submit.disabled && e.target.tagName !== 'BUTTON') step({ choice: chosen }); });
  } else if (q.kind === 'exercise') {
    const send = () => { const v = inp.value.trim(); if (!v) { inp.focus(); return; } state.drafts[key] = ''; step({ text: v }); };
    const inp = answerField(key, send);
    submit = h('button', { class: 'primary', onclick: send }, 'Відповісти');
    card.append(inp, h('div', { class: 'row', style: 'margin-top:.6rem' }, submit, h('button', { class: 'ghost', onclick: () => step({ dontKnow: true }) }, 'Не знаю')), h('p', { class: 'muted small', style: 'margin:.4rem 0 0' }, 'Корені можна писати в будь-якому порядку через «;». Вираз зараховується, якщо він рівний відповіді й спрощений.'));
  } else {
    const ta = textInput(key, 'Ваша відповідь своїми словами…');
    submit = h('button', { class: 'primary', onclick: () => { const v = ta.value.trim(); if (!v) { ta.focus(); return; } state.drafts[key] = ''; step({ text: v }); } }, 'Відповісти');
    card.append(ta, h('div', { class: 'row', style: 'margin-top:.6rem' }, submit, micButton(ta), h('button', { class: 'ghost', onclick: () => step({ dontKnow: true }) }, 'Не знаю')));
  }
  return card;
}

function planView(t) {
  const p = t.plan;
  const card = h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Ваш план'), h('p', { class: 'muted' }, p.steps.length ? `${p.steps.length} ${p.steps.length === 1 ? 'урок' : 'уроків'} · приблизно ${p.totalMinutes} хв` : 'Усе потрібне вже відоме: можна одразу переходити до практики.'));
  if (t.known.length) card.append(h('p', { class: 'small' }, h('b', null, 'Пропускаємо як відоме: '), t.known.map((k) => k.title).join(', ')));
  if (p.steps.length) card.append(h('ol', { class: 'plan' }, p.steps.map((s) => h('li', null, h('span', null, h('b', null, s.title), ' ', h('span', { class: 'muted small' }, `· ${s.minutes} хв · ${s.reason === 'goal' ? 'ціль' : 'передумова'}`))))));
  card.append(h('div', { class: 'row' }, p.steps.length ? h('button', { class: 'primary', 'data-autofocus': true, onclick: () => step({ ack: 'ok' }) }, 'Почати навчання') : null, h('button', { class: p.steps.length ? 'ghost' : 'primary', onclick: () => step({ ack: 'skip' }) }, 'Одразу до практики')));
  return card;
}

function predictView(t) {
  const key = 'p:' + t.lessonId; const ta = textInput(key, 'Ваші гіпотези…', 4);
  return h('div', { class: 'card' }, h('div', { class: 'meta' }, h('b', null, 'Урок ' + t.n + ' із ' + t.of), '· ', t.title), h('div', { class: 'prompt' }, 'Спершу спробуйте самі'), md(t.prompt), ta,
    h('div', { class: 'row', style: 'margin-top:.6rem' }, h('button', { class: 'primary', onclick: () => { const v = ta.value.trim(); state.drafts[key] = ''; step(v ? { text: v } : { ack: 'skip' }); } }, 'Далі — пояснення'), micButton(ta), h('button', { class: 'ghost', onclick: () => step({ ack: 'skip' }) }, 'Пропустити')));
}

function explainView(t) {
  const key = 'u:' + t.lessonId + t.beat; const clar = h('input', { type: 'text', placeholder: 'Що саме незрозуміло? (необов’язково)', 'aria-label': 'Що саме незрозуміло', value: state.drafts[key] || '', oninput: (e) => { state.drafts[key] = e.target.value; } });
  const last = t.beat + 1 >= t.beats;
  return h('div', { class: 'card' }, h('div', { class: 'meta' }, h('b', null, `Урок ${t.n} із ${t.of}`), '· ', t.title, h('span', { class: 'pill' }, `частина ${t.beat + 1}/${t.beats}`)), md(t.markdown), lessonVisuals(t), sourceLine(t.lessonId),
    h('div', { class: 'row', style: 'margin-top:.8rem' }, h('button', { class: 'primary', 'data-autofocus': true, onclick: () => step({ ack: 'ok' }) }, last ? 'Зрозуміло — перевірити' : 'Зрозуміло — далі')),
    t.canRetry ? h('div', { class: 'row', style: 'margin-top:.6rem' }, h('div', { style: 'flex:1;min-width:220px' }, clar), h('button', { onclick: () => { const v = clar.value.trim(); state.drafts[key] = ''; step(v ? { ack: 'unclear', text: v } : { ack: 'unclear' }); } }, 'Поясніть інакше')) : null);
}

function practiceView(t) {
  const key = 'pr:' + t.index + t.prompt.length;
  if (t.exact) {
    const send = () => { const v = inp.value.trim(); if (!v) { inp.focus(); return; } state.drafts[key] = ''; step({ text: v }); };
    const inp = answerField(key, send);
    return h('div', { class: 'card' }, h('div', { class: 'meta' }, h('b', null, 'Практика'), `вправа ${t.index} із ${t.of}`), h('div', { class: 'chips', style: 'margin:.4rem 0' }, t.lessons.map((l) => h('span', { class: 'pill' }, l.title))), md(t.prompt), inp,
      h('div', { class: 'row', style: 'margin-top:.6rem' }, h('button', { class: 'primary', onclick: send }, 'Перевірити'),
        t.maxHints ? h('button', { disabled: t.hints >= t.maxHints, onclick: () => step({ hint: true }) }, `Підказка (${t.hints}/${t.maxHints})`) : null, h('button', { class: 'ghost', onclick: () => step({ dontKnow: true }) }, 'Не знаю')));
  }
  const ta = textInput(key, 'Ваша відповідь: міркування, кроки, приклад…', 8);
  return h('div', { class: 'card' }, h('div', { class: 'meta' }, h('b', null, 'Практика'), `задача ${t.index} із ${t.of}`), h('div', { class: 'chips', style: 'margin:.4rem 0' }, t.lessons.map((l) => h('span', { class: 'pill' }, l.title))), md(t.prompt), ta,
    h('div', { class: 'row', style: 'margin-top:.6rem' }, h('button', { class: 'primary', onclick: () => { const v = ta.value.trim(); if (!v) { ta.focus(); return; } state.drafts[key] = ''; step({ text: v }); } }, 'Надіслати відповідь'), micButton(ta),
      h('button', { disabled: t.hints >= t.maxHints, onclick: () => step({ hint: true }) }, `Підказка (${t.hints}/${t.maxHints})`), h('button', { class: 'ghost', onclick: () => step({ dontKnow: true }) }, 'Не знаю')));
}

function summaryView(sum) {
  const rows = sum.lessons.map((l) => h('tr', null, h('td', null, l.title), h('td', null, h('div', { class: 'bar', title: `було ${pct(l.before)}, стало ${pct(l.after)}` }, h('i', { class: 'before', style: `width:${l.before * 100}%` }), h('i', { style: `width:${l.after * 100}%;opacity:.85` }))), h('td', null, pct(l.before), ' → ', h('b', null, pct(l.after))), h('td', { class: 'muted small' }, { unknown: 'невідомо', learning: 'вивчається', known: 'відомо', mastered: 'засвоєно' }[l.status])));
  return h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Підсумок'), sum.mode === 'offline' ? h('p', { class: 'small muted' }, 'Сесія пройшла без моделі: оцінки відкритих відповідей наближені (за збігом понять).') : null,
    sum.lessons.length ? h('table', null, h('thead', null, h('tr', null, ['Урок', 'Прогрес', 'Було → стало', 'Статус'].map((x) => h('th', null, x)))), h('tbody', null, rows)) : null,
    sum.weak.length ? h('div', null, h('h3', null, 'Варто повторити'), h('div', { class: 'chips' }, sum.weak.map((w) => h('button', { class: 'chip', onclick: () => startGoal({ type: 'lesson', id: w.id }, { skipProbe: true }) }, w.title)))) : null,
    sum.next.length ? h('div', null, h('h3', null, 'Що далі'), h('div', { class: 'chips' }, sum.next.map((n) => h('button', { class: 'chip', onclick: () => startGoal({ type: 'lesson', id: n.id }) }, n.title, h('span', { class: 'muted small' }, ' · ' + n.reason))))) : null,
    sum.due.length ? h('p', { class: 'small muted' }, 'Найближчі повторення: ', sum.due.map((d) => `${d.title} (${new Date(d.dueAt).toLocaleDateString('uk-UA')})`).join(', ')) : null,
    h('div', { class: 'row', style: 'margin-top:1rem' }, h('button', { class: 'primary', 'data-autofocus': true, onclick: leave }, 'Обрати нову тему')));
}

/* ───────── запитання до курсу ───────── */

function askView(lessonId) {
  const a = state.ask;
  const input = h('input', { id: 'ask-q', type: 'text', value: a.q, placeholder: 'Запитайте своїми словами…', 'aria-label': 'Питання до курсу', maxLength: 1000, oninput: (e) => { a.q = e.target.value; } });
  const go = async () => {
    const q = input.value.trim(); if (!q || a.busy) return;
    a.busy = true; a.answer = null; a.sources = []; a.live = ''; a.error = null; render(true);
    try {
      const r = await stream('/api/ask', { question: q, ...(lessonId ? { lessonId } : {}) }, (t) => { a.live += t; paintAsk(); });
      a.answer = r.answer; a.sources = r.sources || []; a.mode = r.mode; if (r.notice) a.error = r.notice;
    } catch (e) { a.error = e.message; }
    a.busy = false; a.live = null; render(true);
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return h('div', { class: 'col', style: 'margin-top:.4rem' },
    h('div', { class: 'row' }, h('div', { style: 'flex:1;min-width:220px' }, input), h('button', { disabled: a.busy, onclick: go }, 'Запитати')),
    h('div', { id: 'ask-out', 'aria-live': 'polite' }, askOut()));
}
function askOut() {
  const a = state.ask;
  return h('div', null, a.busy && a.live === '' ? h('span', { class: 'spin' }) : null, a.live ? h('div', { class: 'live' }, md(a.live)) : null, a.answer ? md(a.answer) : null,
    a.error ? h('div', { class: 'notice' }, a.error) : null,
    a.sources && a.sources.length && !a.busy ? h('div', null, h('div', { class: 'small muted' }, 'Джерела з курсу:'), a.sources.map((s) => h('div', { class: 'src' }, `[${s.n}] ${s.title}`))) : null);
}
function paintAsk() { const el = document.getElementById('ask-out'); if (el) el.replaceChildren(askOut()); }

/* ───────── підключення ───────── */

async function openSettings() {
  await refreshStatus();
  const dlg = document.getElementById('settings');
  dlg.replaceChildren(h('p', { class: 'muted' }, 'Завантаження…'));
  if (!dlg.open) dlg.showModal();
  const ui = { tests: {}, msg: null, local: null, localErr: '' };
  renderSettings(dlg, ui);
  loadLocal(dlg, ui, true);
}

/* ───────── локальна модель ───────── */

async function loadLocal(dlg, ui, refresh) {
  try { ui.local = await api(refresh ? 'POST' : 'GET', refresh ? '/api/local/refresh' : '/api/local', refresh ? {} : undefined); ui.localErr = ''; } catch (e) { ui.localErr = e.message; }
  if (!dlg.open) return;
  renderSettings(dlg, ui);
  // the check and the download run in the background: follow them while the dialog is open
  if (ui.local && (ui.local.checking || (ui.local.pull && ui.local.pull.state === 'running'))) setTimeout(() => loadLocal(dlg, ui, false), 1000);
  else if (ui.local && ui.local.pull && ui.local.pull.state === 'done' && !ui.localDoneSeen) { ui.localDoneSeen = true; await refreshStatus(); renderTop(); renderSettings(dlg, ui); }
}

function localSection(dlg, ui) {
  const L = ui.local;
  const act = async (path, body, msg) => {
    ui.localErr = ''; ui.localBusy = true; renderSettings(dlg, ui);
    try { const r = await api('POST', path, body || {}); ui.local = r; if (r.status) { await refreshStatus(); renderTop(); } if (msg) ui.msg = { ok: true, text: msg }; } catch (e) { ui.localErr = e.message; }
    ui.localBusy = false; renderSettings(dlg, ui);
    if (ui.local && ((ui.local.pull && ui.local.pull.state === 'running') || ui.local.checking)) { ui.localDoneSeen = false; setTimeout(() => loadLocal(dlg, ui, false), 1000); }
  };
  const head = [h('h3', { style: 'margin:0' }, 'Локальна модель'), h('p', { class: 'small muted', style: 'margin:.3rem 0 .6rem' }, 'Gemma 4 працює на цьому комп’ютері через Ollama, без інтернету й ключів: відповідає на питання по курсу й пояснює. Розмір моделі підбирається під пам’ять, відеокарту й вільне місце.')];
  if (!L || L.checking) return h('div', { class: 'card' }, head, h('p', { class: 'small muted' }, ui.localErr || 'Перевіряю комп’ютер…'));
  const hw = L.hardware; const rec = L.recommendation; const o = L.ollama || {};
  if (!hw) return h('div', { class: 'card' }, head, h('div', { class: 'error' }, 'Не вдалося перевірити комп’ютер: ' + (L.error || ui.localErr)));
  const gpu = hw.gpus.map((g) => g.name + (g.vramGB ? ` (${g.vramGB} ГБ)` : g.dedicated ? '' : ', спільна пам’ять')).join('; ') || 'немає даних';
  const fitName = { fast: 'швидко', ok: 'придатно', slow: 'повільно', no: 'не вміщується' };
  const pulled = (tag) => (o.models || []).some((m) => m === tag || m === tag + ':latest');
  const p = L.pull;
  const rows = rec.models.map((m) => h('div', { class: 'local-row' + (m.tag === rec.choice ? ' chosen' : '') },
    h('div', null, h('b', null, m.label), m.tag === rec.choice ? h('span', { class: 'pill model' }, 'рекомендовано') : null, L.active === m.tag ? h('span', { class: 'pill model' }, 'підключено') : null, h('span', { class: 'muted small' }, ` ${m.sizeGB} ГБ · `), h('span', { class: 'fit fit-' + m.fit }, fitName[m.fit]),
      h('div', { class: 'small muted' }, m.note + ' · ' + m.reason + (m.diskOk ? '' : ' · замало місця на диску'))),
    m.fit === 'no' || L.active === m.tag ? null : pulled(m.tag)
      ? h('button', { disabled: ui.localBusy, onclick: () => act('/api/local/use', { tag: m.tag }, `Підключено ${m.label}.`) }, 'Підключити')
      : h('button', { class: m.tag === rec.choice ? 'primary' : '', disabled: ui.localBusy || !o.running || !m.diskOk || (p && p.state === 'running'), onclick: () => act('/api/local/pull', { tag: m.tag }) }, 'Завантажити')));
  const ollamaLine = o.running ? h('p', { class: 'small' }, `Ollama працює${o.version ? ' (' + o.version + ')' : ''}. Завантажені моделі: ${(o.models || []).join(', ') || 'немає'}.`)
    : o.installed ? h('div', { class: 'row' }, h('span', { class: 'small' }, 'Ollama встановлена, але не запущена.'), h('button', { disabled: ui.localBusy, onclick: () => act('/api/local/start') }, 'Запустити Ollama'))
    : h('p', { class: 'small' }, 'Ollama не встановлена. Встановіть її з ollama.com/download (Windows: «winget install Ollama.Ollama»), потім натисніть «Перевірити ще раз».');
  const pct = p && p.total ? Math.floor((p.completed / p.total) * 100) : 0;
  const progress = p && p.state === 'running' ? h('div', null, h('p', { class: 'small' }, `${p.tag}: ${p.status}${p.total ? ` · ${pct}%` : ''}`), h('progress', { max: 100, value: pct, 'aria-label': 'Завантаження моделі' }), h('button', { class: 'ghost', onclick: () => act('/api/local/pull/cancel') }, 'Скасувати'))
    : p && p.state === 'error' ? h('div', { class: 'error' }, `Не вдалося завантажити ${p.tag}: ${p.error}`) : p && p.state === 'done' ? h('div', { class: 'notice' }, `${p.tag} завантажено й підключено: наставник відповідає й пояснює локально.`) : null;
  return h('div', { class: 'card' }, head,
    h('p', { class: 'small' }, `Процесор: ${hw.cpu.model} (${hw.cpu.cores} потоків) · пам’ять ${hw.ramGB} ГБ · графіка: ${gpu}`),
    h('p', { class: 'small' }, `Диск із моделями: ${hw.modelsDir.path}, вільно ${hw.modelsDir.freeGB === null ? 'не вдалося виміряти' : hw.modelsDir.freeGB + ' ГБ'}` + (rec.disk.suggest ? `. Замало місця: перенесіть теку моделей на ${rec.disk.suggest} (змінна середовища OLLAMA_MODELS, потім перезапустіть Ollama).` : '')),
    h('p', null, h('b', null, rec.reason)),
    ollamaLine, progress, ui.localErr ? h('div', { class: 'error', role: 'alert' }, ui.localErr) : null,
    h('div', { class: 'local-list' }, rows),
    h('div', { class: 'row', style: 'margin-top:.6rem' }, h('button', { class: 'ghost', disabled: ui.localBusy, onclick: () => { ui.local = null; renderSettings(dlg, ui); loadLocal(dlg, ui, true); } }, 'Перевірити ще раз')));
}

function renderSettings(dlg, ui) {
  const s = state.status;
  const routing = JSON.parse(JSON.stringify(s.routing));
  const order = [...routing.strong, ...s.connectors.map((c) => c.id).filter((id) => !routing.strong.includes(id))];
  const byId = new Map(s.connectors.map((c) => [c.id, c]));
  let allow = routing.allowCloud;
  const strong = new Set(routing.strong), cheap = new Set(routing.cheap), embed = new Set(routing.embed);

  const allowBox = h('input', { type: 'checkbox', checked: allow, id: 'allow', onchange: (e) => { allow = e.target.checked; } });
  const learnBox = h('input', { type: 'checkbox', checked: !!routing.learnWithModel, id: 'learn-model', onchange: (e) => { state.status.routing.learnWithModel = e.target.checked; } });
  const rows = order.map((id, idx) => {
    const c = byId.get(id);
    const cb = (set, label) => h('label', null, h('input', { type: 'checkbox', checked: set.has(id), onchange: (e) => { e.target.checked ? set.add(id) : set.delete(id); } }), label);
    const res = ui.tests[id];
    return h('div', { class: 'conn', 'data-id': id },
      h('div', { class: 'row' }, h('b', null, c.label), h('span', { class: 'pill ' + (c.kind === 'cloud' ? 'cloud' : 'local') }, c.kind === 'cloud' ? 'хмара' : 'локально'), h('span', { class: 'pill' }, c.type), c.model ? h('span', { class: 'muted small' }, c.model) : h('span', { class: 'muted small' }, 'модель — за замовчуванням сервера'), h('span', { class: 'spacer' }),
        h('button', { 'aria-label': 'Вище', disabled: idx === 0, onclick: () => { move(order, idx, -1); commit(dlg, ui, order, strong, cheap, embed, () => allow); } }, '▲'), h('button', { 'aria-label': 'Нижче', disabled: idx === order.length - 1, onclick: () => { move(order, idx, 1); commit(dlg, ui, order, strong, cheap, embed, () => allow); } }, '▼')),
      h('div', { class: 'small muted' }, c.host, ' · ', c.hasKey ? 'ключ є' : (c.kind === 'cloud' ? 'ключа немає' : 'без ключа'), c.blocked ? ' · заблоковано політикою приватності' : '', c.stats.requests ? ` · запитів: ${c.stats.requests}, помилок: ${c.stats.failures}, токенів: ${c.stats.inputTokens}→${c.stats.outputTokens}` : ''),
      c.stats.lastError ? h('div', { class: 'small', style: 'color:var(--bad)' }, 'Остання помилка: ' + c.stats.lastError) : null,
      h('div', { class: 'row', style: 'margin-top:.4rem' }, cb(strong, 'пояснення й оцінка'), cb(cheap, 'службові завдання'), c.supportsEmbeddings ? cb(embed, 'ембедінги') : null,
        h('button', { onclick: async (e) => { e.target.disabled = true; e.target.textContent = 'Перевіряю…'; try { ui.tests[id] = await api('POST', `/api/connectors/${id}/test`); } catch (err) { ui.tests[id] = { ok: false, detail: err.message, models: [], latencyMs: 0 }; } commit(dlg, ui, order, strong, cheap, embed, () => allow); } }, 'Перевірити')),
      res ? h('div', { class: 'small', style: `margin-top:.4rem;color:var(--${res.ok ? 'ok' : 'bad'})` }, (res.ok ? '✓ ' : '✗ ') + res.detail + (res.ok ? ` (${res.latencyMs} мс)` : ''), res.models && res.models.length ? h('div', { class: 'muted' }, 'Моделі: ' + res.models.slice(0, 8).join(', ') + (res.models.length > 8 ? '…' : '')) : null) : null);
  });
  const svc = (name, v, hint) => h('div', { class: 'small' }, h('b', null, name + ': '), v.enabled ? `${v.host} · ${v.kind === 'cloud' ? 'хмара' : 'локально'}${v.blocked ? ' · заблоковано політикою приватності' : ''}${v.vectorError ? ' · помилка: ' + v.vectorError : ''}` : h('span', { class: 'muted' }, 'не налаштовано. ' + hint));

  dlg.replaceChildren(...[
    h('div', { class: 'row' }, h('h2', { id: 'settings-title', style: 'margin:0' }, 'Підключення моделей'), h('span', { class: 'spacer' }), h('button', { onclick: () => dlg.close() }, 'Закрити')),
    localSection(dlg, ui),
    h('div', { class: 'card' }, h('label', { class: 'row', htmlFor: 'learn-model' }, learnBox, h('b', null, 'Модель пояснює й оцінює під час навчання')),
      h('p', { class: 'small muted', style: 'margin:.4rem 0 0' }, 'Вимкнено (типово): модель лише створює курси й візуали, а навчання за готовим курсом повністю самодостатнє: пояснення, вправи й перевірка відповідей працюють без моделі.')),
    h('div', { class: 'card' }, h('label', { class: 'row', htmlFor: 'allow' }, allowBox, h('b', null, 'Дозволити надсилати дані навчання в хмарні API')),
      h('p', { class: 'small muted', style: 'margin:.4rem 0 0' }, 'Вимкнено: відповіді, питання й уривки курсу ніколи не залишають ваш комп’ютер; хмарні конектори не використовуються й навіть не перевіряються. Ввімкнено: запити йдуть до конекторів у порядку списку; локальні й хмарні можна комбінувати (наприклад, локальна модель основна, хмарна запасна).')),
    h('p', { class: 'small muted' }, 'Порядок у списку = пріоритет. Запасний конектор вмикається лише якщо попередній недоступний до початку відповіді; частину відповіді від однієї моделі з іншою не зшиваємо.'),
    rows,
    h('h3', null, 'Сервіси'), svc('Qdrant (векторний пошук)', s.services.qdrant, 'Додайте services.qdrant у config.json; без нього працює лексичний пошук.'), svc('Whisper (голос)', s.services.whisper, 'Додайте services.whisper у config.json.'),
    ui.msg ? h('div', { class: ui.msg.ok ? 'notice' : 'error', role: 'status', style: 'margin-top:12px' }, ui.msg.text) : null,
    h('div', { class: 'row', style: 'margin-top:14px' }, h('button', { class: 'primary', onclick: async () => { try { state.status = await api('POST', '/api/routing', { strong: order.filter((i) => strong.has(i)), cheap: order.filter((i) => cheap.has(i)), embed: order.filter((i) => embed.has(i)), allowCloud: allowBox.checked, learnWithModel: learnBox.checked }); ui.msg = { ok: true, text: 'Збережено.' }; renderTop(); } catch (e) { ui.msg = { ok: false, text: e.message }; } renderSettings(dlg, ui); } }, 'Зберегти'), h('span', { class: 'small muted' }, 'Ключі API задаються змінними середовища або командою «mentor key set <id>»: в інтерфейсі вони не вводяться й не показуються.')),
  ].flat().filter(Boolean));
}
function move(arr, i, d) { const j = i + d; if (j < 0 || j >= arr.length) return; [arr[i], arr[j]] = [arr[j], arr[i]]; }
/* Перерисовка з урахуванням незбережених змін: переносимо вибір у «status», не чіпаючи сервер */
function commit(dlg, ui, order, strong, cheap, embed, allow) {
  state.status = { ...state.status, routing: { ...state.status.routing, strong: order.filter((i) => strong.has(i)), cheap: order.filter((i) => cheap.has(i)), embed: order.filter((i) => embed.has(i)), allowCloud: allow() } };
  renderSettings(dlg, ui);
}

/* ───────── рендер ───────── */

/* ───────── візуали: у пояснені уроку ───────── */

async function loadVisuals(lessonId, force) {
  if (!force && state.visualCache[lessonId]) return state.visualCache[lessonId];
  const r = await api('GET', '/api/visuals/' + encodeURIComponent(lessonId));
  state.visualCache[lessonId] = r.visuals;
  return r.visuals;
}

function mountSafe(v, opts) {
  try { return window.Visuals.mount(v, opts); }
  catch (e) { return h('div', { class: 'error' }, 'Не вдалося показати візуал: ' + e.message); }
}

/** Lesson diagram synced with the current beat, plus other visuals on demand. */
function lessonVisuals(t) {
  const box = h('div', { class: 'lesson-visuals' });
  if (!window.Visuals) return box;
  loadVisuals(t.lessonId).then((list) => {
    const main = list.find((x) => x.source === 'lesson');
    const extra = list.filter((x) => x !== main);
    const kids = [];
    if (main && t.steps) kids.push(mountSafe(main.visual, { from: t.steps[0], to: t.steps[1], showText: false }));
    if (extra.length) kids.push(h('details', { class: 'more-visuals' }, h('summary', null, `Інтерактивні макети до уроку (${extra.length})`), extra.map((x) => mountSafe(x.visual, {}))));
    box.replaceChildren(...kids);
  }).catch(() => { /* візуали необов’язкові */ });
  return box;
}

/* ───────── сторінка «Візуали»: перегляд, редактор, генерація ───────── */

function openVisuals() {
  state.page = 'visuals';
  const g = state.guide;
  if (!state.vz.lessonId && g && g.lessons.length) state.vz.lessonId = g.lessons[0].id;
  render();
  refreshVisualList();
}

async function refreshVisualList() {
  const vz = state.vz; if (!vz.lessonId) return;
  try { vz.list = await loadVisuals(vz.lessonId, true); } catch (e) { vz.message = e.message; }
  if (state.page === 'visuals') render();
}

function kindName(k) { return { model3d: '3D-макет', plot: 'Графік', geometry: 'Креслення' }[k] || 'Схема'; }
function sourceName(s) { return { lesson: 'з уроку', content: 'вбудований', user: 'ваш' }[s] || s; }

function editJson(v) {
  const { ast, ...clean } = v; // plot expression trees come from the server, they are not part of the visual
  state.vz.json = JSON.stringify(clean, null, 2); state.vz.errors = []; state.vz.message = '';
  render();
  const ta = document.getElementById('vz-json'); if (ta) { ta.focus(); ta.scrollTop = 0; }
}

async function newFromTemplate(kind) {
  try {
    const t = await api('GET', '/api/visuals/templates');
    const v = structuredClone(t[kind]);
    v.id = v.id + '-' + Math.random().toString(36).slice(2, 6);
    editJson(v);
  } catch (e) { state.vz.message = e.message; render(); }
}

function userVisuals() { return state.vz.list.filter((x) => x.source === 'user').map((x) => { const { ast, ...v } = x.visual; return v; }); }

async function saveUserVisuals(list, message) {
  const vz = state.vz; vz.busy = true; render();
  try {
    const r = await api('POST', '/api/visuals/' + encodeURIComponent(vz.lessonId), { visuals: list });
    vz.list = r.visuals; state.visualCache[vz.lessonId] = r.visuals; vz.message = message; vz.errors = [];
    if (state.guide && state.guide.visuals) state.guide.visuals[vz.lessonId] = r.visuals.filter((x) => x.source !== 'lesson').length;
  } catch (e) { vz.message = ''; vz.errors = [e.message]; }
  vz.busy = false; render();
}

async function saveCurrent() {
  let v; try { v = JSON.parse(state.vz.json); } catch { state.vz.errors = ['Некоректний JSON: перевірте дужки й лапки.']; render(); return; }
  const list = userVisuals().filter((x) => x.id !== v.id); list.push(v);
  await saveUserVisuals(list, `Збережено «${v.title || v.id}» в уроці.`);
}

async function generate() {
  const vz = state.vz; if (!vz.genPrompt.trim()) { vz.genError = 'Опишіть, що показати.'; render(); return; }
  vz.busy = true; vz.genError = ''; render();
  try {
    const r = await api('POST', '/api/visuals/generate', { kind: vz.genKind, prompt: vz.genPrompt, lessonId: vz.lessonId });
    vz.busy = false; editJson(r.visual); vz.message = 'Згенеровано: перевірте й за потреби виправте перед збереженням.'; render();
    return;
  } catch (e) { vz.genError = e.message; }
  vz.busy = false; render();
}

let previewTimer = null;
function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(paintPreview, 350); }

async function paintPreview() {
  const out = document.getElementById('vz-preview'); const errs = document.getElementById('vz-errors');
  if (!out || !errs) return;
  const src = state.vz.json.trim();
  if (!src) { out.replaceChildren(h('p', { class: 'muted small' }, 'Оберіть візуал зі списку, шаблон або згенеруйте новий: тут з’явиться живий перегляд.')); errs.replaceChildren(); return; }
  let v; try { v = JSON.parse(src); } catch (e) { errs.replaceChildren(h('div', { class: 'error' }, 'Некоректний JSON: ' + e.message)); return; }
  try {
    const r = await api('POST', '/api/visuals/validate', { visual: v });
    if (!r.ok) { errs.replaceChildren(h('div', { class: 'error', role: 'alert' }, h('b', null, 'Перевірка не пройдена'), h('ul', null, r.errors.map((x) => h('li', null, x))))); return; }
    errs.replaceChildren(h('div', { class: 'notice', role: 'status' }, 'Перевірка пройдена.'));
    out.replaceChildren(mountSafe(r.visual, {}));
  } catch (e) { errs.replaceChildren(h('div', { class: 'error' }, e.message)); }
}

function visualsPage() {
  const g = state.guide; const vz = state.vz; const modelOn = state.status && state.status.authoring;
  if (!g) return h('p', { class: 'muted' }, 'Завантаження…');
  const counts = g.visuals || {};
  const select = h('select', { id: 'vz-lesson', 'aria-label': 'Урок', onchange: (e) => { vz.lessonId = e.target.value; vz.list = []; render(); refreshVisualList(); } },
    g.chapters.map((ch) => h('optgroup', { label: `${ch.n}. ${ch.t}` }, g.lessons.filter((l) => l.ch === ch.n).map((l) => h('option', { value: l.id, selected: l.id === vz.lessonId }, l.t + (counts[l.id] ? ` · макетів: ${counts[l.id]}` : ''))))));
  const rows = vz.list.map((x) => h('div', { class: 'vz-row' },
    h('div', { class: 'vz-row-main' }, h('b', null, x.visual.title), h('span', { class: 'pill' }, kindName(x.visual.kind)), h('span', { class: 'pill ' + (x.source === 'user' ? 'model' : '') }, sourceName(x.source)), h('span', { class: 'muted small' }, `кроків: ${x.visual.steps.length}`)),
    h('div', { class: 'row' },
      h('button', { onclick: () => editJson(x.source === 'user' ? x.visual : { ...x.visual, id: (x.visual.id + '-copy').slice(0, 40) }) }, x.source === 'user' ? 'Редагувати' : 'Редагувати копію'),
      x.source === 'user' ? h('button', { class: 'ghost', disabled: vz.busy, onclick: () => saveUserVisuals(userVisuals().filter((v) => v.id !== x.visual.id), `Видалено «${x.visual.title}».`) }, 'Видалити') : null)));
  const ta = h('textarea', { id: 'vz-json', class: 'mono', rows: 18, spellcheck: false, 'aria-label': 'JSON візуалу', value: vz.json, oninput: (e) => { vz.json = e.target.value; schedulePreview(); } });
  const page = h('div', null,
    h('h1', null, 'Візуали курсу'),
    h('p', { class: 'muted' }, 'Покрокові схеми й 3D-макети «як це працює» для будь-якого уроку. Створюйте із шаблону, генеруйте за описом або редагуйте JSON: перевірка й перегляд оновлюються під час набору.'),
    errorBox(),
    h('div', { class: 'card' }, h('label', { class: 'field' }, h('span', null, 'Урок'), select),
      vz.list.length ? h('div', { class: 'vz-list' }, rows) : h('p', { class: 'muted small' }, 'Для цього уроку ще немає візуалів. Створіть перший із шаблону або згенеруйте.')),
    h('div', { class: 'card' },
      h('h2', { style: 'margin-top:0' }, 'Створити'),
      h('div', { class: 'row' }, h('button', { onclick: () => newFromTemplate('diagram') }, 'Нова схема з шаблону'), h('button', { onclick: () => newFromTemplate('model3d') }, 'Новий 3D-макет з шаблону'), h('button', { onclick: () => newFromTemplate('plot') }, 'Новий графік з шаблону'), h('button', { onclick: () => newFromTemplate('geometry') }, 'Нове креслення з шаблону')),
      h('div', { class: 'vz-gen' },
        h('label', { class: 'field' }, h('span', null, 'Опис для генерації'), h('textarea', { rows: 3, placeholder: 'Наприклад: як працює серце, по камерах і клапанах', value: vz.genPrompt, oninput: (e) => { vz.genPrompt = e.target.value; } })),
        h('div', { class: 'row' },
          h('select', { 'aria-label': 'Тип візуалу', onchange: (e) => { vz.genKind = e.target.value; } }, h('option', { value: 'diagram', selected: vz.genKind === 'diagram' }, 'Схема'), h('option', { value: 'model3d', selected: vz.genKind === 'model3d' }, '3D-макет'), h('option', { value: 'plot', selected: vz.genKind === 'plot' }, 'Графік функції'), h('option', { value: 'geometry', selected: vz.genKind === 'geometry' }, 'Геометричне креслення')),
          h('button', { class: 'primary', disabled: vz.busy || !modelOn, onclick: generate }, vz.busy ? 'Генерую…' : 'Згенерувати'),
          !modelOn ? h('span', { class: 'muted small' }, 'Генерація потребує підключеної моделі («Підключення»). Шаблони працюють і без неї.') : null),
        vz.genError ? h('div', { class: 'error', role: 'alert' }, vz.genError) : null)),
    h('div', { class: 'card' },
      h('h2', { style: 'margin-top:0' }, 'Редактор'),
      vz.message ? h('div', { class: 'notice', role: 'status' }, vz.message) : null,
      vz.errors.length ? h('div', { class: 'error', role: 'alert' }, vz.errors.join('\n')) : null,
      h('div', { class: 'vz-editor' }, h('div', null, ta, h('div', { id: 'vz-errors' }), h('div', { class: 'row', style: 'margin-top:12px' }, h('button', { class: 'primary', disabled: vz.busy || !vz.json.trim(), onclick: saveCurrent }, 'Зберегти в урок'), h('button', { class: 'ghost', disabled: !vz.json, onclick: () => { vz.json = ''; vz.message = ''; render(); } }, 'Очистити'))),
        h('div', { id: 'vz-preview', class: 'vz-preview' }))),
    h('button', { class: 'link', onclick: leave }, '← Повернутися до навчання'));
  setTimeout(paintPreview, 0);
  return page;
}

/* ───────── курси ───────── */

function openCourses() { state.page = 'courses'; state.courses.message = ''; state.courses.error = ''; state.courses.confirm = ''; render(); }

function importPicker(label) {
  const input = h('input', { type: 'file', accept: '.json,application/json', class: 'visually-hidden', id: 'course-file', tabIndex: -1, 'aria-hidden': 'true', onchange: (e) => { const f = e.target.files && e.target.files[0]; if (f) importCourseFile(f); e.target.value = ''; } });
  return h('span', null, input, h('button', { class: 'primary', disabled: state.courses.busy, onclick: () => input.click() }, state.courses.busy ? 'Імпортую…' : label));
}

async function importCourseFile(file) {
  const c = state.courses;
  c.error = ''; c.message = '';
  if (file.size > 20 * 1024 * 1024) { c.error = 'Файл завеликий: до 20 МБ.'; render(); return; }
  let bundle;
  try { bundle = JSON.parse(await file.text()); } catch (e) { c.error = `«${file.name}» не є коректним JSON: ${e.message}`; render(); return; }
  c.busy = true; render();
  try {
    const r = await api('POST', '/api/courses', bundle);
    await loadCourseData();
    c.message = `${r.replaced ? 'Оновлено' : 'Імпортовано'} курс «${r.course.title}»: уроків ${r.lessons}.` + (r.id === state.courses.active ? '' : ' Щоб навчатися за ним, зробіть його активним.');
  } catch (e) { c.error = 'Курс не імпортовано. ' + e.message; }
  c.busy = false; render();
}

async function courseAction(id, action) {
  const c = state.courses;
  c.busy = true; c.error = ''; c.message = ''; render();
  try {
    await api('POST', `/api/courses/${encodeURIComponent(id)}/${action}`, {});
    state.session = null; sessionStorageSet('mentor.session', '');
    await loadCourseData();
    c.message = action === 'select' ? 'Активний курс змінено.' : 'Курс видалено. Ваш прогрес у ньому лишився в каталозі даних.';
  } catch (e) { c.error = e.message; }
  c.busy = false; c.confirm = ''; render();
}

/* ───────── курс із підручника ───────── */

async function uploadSource(file) {
  const b = state.build; b.error = ''; b.job = null;
  if (file.size > 150 * 1024 * 1024) { b.error = 'Файл завеликий: до 150 МБ.'; render(); return; }
  b.busy = true; render();
  try {
    const r = await fetch('/api/sources', { method: 'POST', headers: { 'content-type': /\.pdf$/i.test(file.name) ? 'application/pdf' : 'text/plain', 'x-file-name': encodeURIComponent(file.name) }, body: file });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error((j && j.error && j.error.message) || `Помилка ${r.status}`);
    b.source = j;
    b.form = { title: j.guess.title || '', authors: j.guess.authors || '', year: j.guess.year || '', publisher: '', courseTitle: '', mode: state.status && state.status.authoring ? 'full' : 'skeleton' };
  } catch (e) { b.error = 'Не вдалося прочитати файл. ' + e.message; }
  b.busy = false; render();
}

async function startBuild() {
  const b = state.build; const f = b.form;
  if (!f.title.trim()) { b.error = 'Вкажіть назву джерела: курс завжди зберігає посилання на нього.'; render(); document.getElementById('bf-title')?.focus(); return; }
  b.error = ''; b.busy = true; render();
  try {
    b.job = await api('POST', '/api/courses/build', { sourceId: b.source.id, mode: f.mode, ...(f.courseTitle.trim() ? { title: f.courseTitle.trim() } : {}), source: { title: f.title, authors: f.authors, year: f.year, publisher: f.publisher } });
    pollBuild();
  } catch (e) { b.error = e.message; }
  b.busy = false; render();
}

async function pollBuild() {
  const b = state.build;
  while (b.job && b.job.state === 'running') {
    await new Promise((r) => setTimeout(r, 1000));
    try { b.job = await api('GET', '/api/courses/build/' + b.job.id); } catch (e) { b.error = e.message; break; }
    if (state.page === 'courses') render(true);
  }
  if (b.job && b.job.state === 'done') { await loadCourseData(); if (state.page === 'courses') render(true); }
}

function field(id, label, key, opts = {}) {
  const b = state.build;
  return h('label', { class: 'field', for: id }, h('span', null, label, opts.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
    h('input', { id, type: 'text', value: b.form[key] || '', required: !!opts.required, maxLength: opts.max || 200, placeholder: opts.placeholder || '', oninput: (e) => { b.form[key] = e.target.value; } }));
}

function buildCard() {
  const b = state.build; const s = state.status || {};
  const head = [h('h2', { style: 'margin-top:0' }, 'Створити курс із підручника'),
    h('p', { class: 'muted small' }, 'Завантажте підручник (PDF із текстом або .txt). Наставник знайде зміст і поділить матеріал на уроки. Модель напише пояснення своїми словами, вправи з перевіреними відповідями й інтерактивні графіки та креслення. Далі навчання за курсом іде без моделі. Файл лишається на цьому комп’ютері, а курс завжди зберігає посилання на джерело.')];
  const err = b.error ? h('div', { class: 'error pre', role: 'alert' }, b.error) : null;
  const j = b.job;
  if (j) {
    const pct = j.progress.total ? Math.round((j.progress.done / j.progress.total) * 100) : 0;
    const body = j.state === 'running'
      ? [h('p', null, h('b', null, j.mode === 'full' ? 'Модель пише курс…' : 'Створюю каркас…'), ' ', j.progress.total ? `${j.progress.done} з ${j.progress.total} уроків` : ''),
        h('progress', { max: 100, value: pct, 'aria-label': 'Готовність курсу' }), h('p', { class: 'small muted' }, j.progress.current || ''),
        h('button', { class: 'ghost', onclick: async () => { try { b.job = await api('POST', '/api/courses/build/' + j.id + '/cancel', {}); } catch (e) { b.error = e.message; } render(); } }, 'Скасувати')]
      : j.state === 'done'
        ? [h('div', { class: 'notice', role: 'status' }, `Курс створено: уроків ${j.report.lessons} (написано ${j.report.written}, каркас ${j.report.skeleton}), вправ ${j.report.exercises}, візуалів ${j.report.visuals}.`),
          j.report.droppedExercises || j.report.unverifiedExercises ? h('p', { class: 'small muted' }, `Відкинуто вправ із хибною відповіддю: ${j.report.droppedExercises}. Вправ, відповідь яких не вдалося перевірити автоматично: ${j.report.unverifiedExercises} — перегляньте їх.`) : null,
          h('div', { class: 'row' }, state.courses.active === j.courseId ? null : h('button', { class: 'primary', onclick: () => courseAction(j.courseId, 'select') }, 'Зробити активним'), h('button', { class: 'ghost', onclick: () => { b.job = null; b.source = null; render(); } }, 'Інший підручник'))]
        : [h('div', { class: 'error', role: 'alert' }, (j.state === 'cancelled' ? 'Скасовано. ' : 'Не вдалося. ') + (j.error || '')), h('button', { onclick: () => { b.job = null; render(); } }, 'Назад')];
    const warn = j.progress.warnings && j.progress.warnings.length ? h('details', { class: 'small' }, h('summary', null, `Зауваження (${j.progress.warnings.length})`), h('ul', null, j.progress.warnings.map((w) => h('li', null, w)))) : null;
    return h('div', { class: 'card' }, head, err, body, warn);
  }
  if (!b.source) {
    const input = h('input', { type: 'file', accept: '.pdf,.txt,.md,application/pdf,text/plain', class: 'visually-hidden', tabIndex: -1, 'aria-hidden': 'true', onchange: (e) => { const f = e.target.files && e.target.files[0]; if (f) uploadSource(f); e.target.value = ''; } });
    return h('div', { class: 'card' }, head, err, input, h('button', { class: 'primary', disabled: b.busy, onclick: () => input.click() }, b.busy ? 'Читаю підручник…' : 'Завантажити підручник'));
  }
  const src = b.source; const n = src.chapters.reduce((k, c) => k + c.lessons.length, 0);
  const f = b.form;
  const mode = (v, label, hint, disabled) => h('label', { class: 'radio' + (disabled ? ' disabled' : '') }, h('input', { type: 'radio', name: 'bmode', value: v, checked: f.mode === v, disabled, onchange: () => { f.mode = v; render(true); } }), h('span', null, h('b', null, label), h('span', { class: 'muted small' }, ' ' + hint)));
  return h('div', { class: 'card' }, head, err,
    h('p', null, h('b', null, src.file), ` · ${src.pages} стор. · `, src.fromToc ? `за змістом: розділів ${src.chapters.length}, уроків ${n}` : `змісту не знайдено: ${n} частин`),
    h('details', { class: 'small' }, h('summary', null, 'Структура майбутнього курсу'), src.chapters.map((c) => h('div', null, h('b', null, c.t), h('ul', null, c.lessons.map((l) => h('li', null, l.src)))))),
    h('h3', null, 'Джерело'),
    h('p', { class: 'muted small' }, 'Перевірте й доповніть: ці дані показуються в курсі поруч із матеріалом.'),
    h('div', { class: 'form-grid' }, field('bf-title', 'Назва джерела', 'title', { required: true }), field('bf-authors', 'Автори', 'authors', { placeholder: 'Прізвище І. Б.' }), field('bf-year', 'Рік', 'year', { max: 20 }), field('bf-publisher', 'Видавництво', 'publisher'), field('bf-course', 'Назва курсу (необов’язково)', 'courseTitle', { max: 120 })),
    h('h3', null, 'Як створити'),
    h('div', { class: 'radios' },
      mode('full', 'Повний курс', s.authoring ? 'модель пише уроки, вправи й візуали' : '(потрібна модель: підключіть її в «Підключення»)', !s.authoring),
      mode('skeleton', 'Каркас за змістом', 'без моделі: уроки відсилають до сторінок підручника', false)),
    h('div', { class: 'row', style: 'margin-top:1rem' }, h('button', { class: 'primary', disabled: b.busy, onclick: startBuild }, 'Створити курс'), h('button', { class: 'ghost', onclick: () => { b.source = null; b.error = ''; render(); } }, 'Інший файл')));
}

function formatHint() {
  return h('p', { class: 'muted small' }, 'Курс імпортується одним JSON-файлом: опис курсу, уроки з кроками пояснення, питання, граф передумов і за бажанням візуали. Формат описано в docs/course-format.md, готовий приклад: docs/course-example.json.');
}

function emptyView() {
  return h('div', null,
    h('h1', null, 'Додайте курс, щоб почати'),
    h('p', { class: 'muted' }, 'Наставник працює з будь-яким предметом: імпортуйте курс, і він з’ясує, що ви вже знаєте, складе план, пояснить, перевірить і дасть практичні задачі.'),
    errorBox(),
    state.courses.error ? h('div', { class: 'error pre', role: 'alert' }, state.courses.error) : null,
    h('div', { class: 'card' }, importPicker('Імпортувати курс'), formatHint()));
}

function coursesPage() {
  const c = state.courses;
  const rows = c.list.map((k) => h('div', { class: 'vz-row' },
    h('div', null, h('div', { class: 'vz-row-main' }, h('b', null, k.title), k.active ? h('span', { class: 'pill model' }, 'активний') : null, h('span', { class: 'muted small' }, `уроків: ${k.lessons} · ${k.id}`)),
      k.description ? h('p', { class: 'muted small course-desc' }, k.description) : null,
      k.source ? h('p', { class: 'small source-line' }, 'Джерело: ', citation(k.source), k.source.note ? h('span', { class: 'muted' }, ' — ' + k.source.note) : null) : null),
    h('div', { class: 'row' },
      k.active ? null : h('button', { disabled: c.busy, onclick: () => courseAction(k.id, 'select') }, 'Зробити активним'),
      c.confirm === k.id
        ? [h('button', { class: 'danger', disabled: c.busy, onclick: () => courseAction(k.id, 'remove') }, 'Так, видалити курс'), h('button', { class: 'ghost', onclick: () => { c.confirm = ''; render(); } }, 'Скасувати')]
        : h('button', { class: 'ghost', disabled: c.busy, onclick: () => { c.confirm = k.id; render(); } }, 'Видалити'))));
  return h('div', null,
    h('h1', null, 'Курси'),
    h('p', { class: 'muted' }, 'Навчання йде за активним курсом. Прогрес і власні візуали зберігаються окремо для кожного курсу.'),
    c.message ? h('div', { class: 'notice', role: 'status' }, c.message) : null,
    c.error ? h('div', { class: 'error pre', role: 'alert' }, c.error) : null,
    h('div', { class: 'card' }, c.list.length ? h('div', { class: 'vz-list' }, rows) : h('p', { class: 'muted small' }, 'Курсів ще немає.')),
    state.status && state.status.admin ? buildCard() : null,
    h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Імпорт'), importPicker('Імпортувати курс із файлу'), formatHint()),
    h('button', { class: 'link', onclick: leave }, '← Повернутися до навчання'));
}

function render(keepFocus) {
  renderTop();
  const main = document.getElementById('main');
  const active = keepFocus ? document.activeElement : null;
  const view = state.page === 'courses' ? coursesPage() : state.page === 'visuals' ? visualsPage() : state.session ? sessionView() : homeView();
  main.replaceChildren(view);
  if (active && active.id && document.getElementById(active.id)) document.getElementById(active.id).focus();
}

init();
