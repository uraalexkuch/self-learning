import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { MentorError } from '../util/errors.js';

/**
 * A textbook (or any long document) used as the source of a generated course.
 * Its text stays on the learner's computer: the course keeps only a reference to it.
 */
export interface SourceDoc {
  file: string;
  sha256: string;
  /** Page texts in reading order (PDF pages, or form-feed separated parts of a text file). */
  pages: string[];
  /** A best guess for the attribution, from the PDF metadata or the file name; the user confirms it. */
  guess: { title: string; authors?: string; year?: string };
}

export interface SourceLesson { t: string; n?: string; page?: number; text: string; src: string }
export interface SourceChapter { t: string; n?: string; lessons: SourceLesson[] }
export interface SourceOutline { chapters: SourceChapter[]; fromToc: boolean }

const PDF_TIMEOUT = 120_000;
const run = (cmd: string, args: string[]): Promise<string> => new Promise((res, rej) => {
  execFile(cmd, args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: PDF_TIMEOUT, windowsHide: true }, (err, out) => {
    if (err) rej(err); else res(out);
  });
});

/** Reads a PDF (through Poppler's pdftotext) or a UTF-8 text file. */
export async function readSource(path: string, displayName = basename(path)): Promise<SourceDoc> {
  const bytes = readFileSync(path);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const ext = extname(displayName).toLowerCase();
  let text: string;
  let meta: Record<string, string> = {};
  if (ext === '.pdf' || bytes.subarray(0, 5).toString('latin1') === '%PDF-') {
    // -layout keeps table-of-contents lines whole («назва ..... 134»)
    try { text = await run('pdftotext', ['-enc', 'UTF-8', '-layout', path, '-']); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new MentorError('unavailable', 'Для PDF потрібна утиліта pdftotext (пакет Poppler). Встановіть її або збережіть підручник як .txt і завантажте текст.');
      throw new MentorError('bad_request', `Не вдалося прочитати PDF: ${(e as Error).message.split('\n')[0]}`);
    }
    try { meta = parseInfo(await run('pdfinfo', ['-enc', 'UTF-8', path])); } catch { /* metadata is optional */ }
  } else if (ext === '.txt' || ext === '.md' || ext === '') {
    text = bytes.toString('utf8');
  } else throw new MentorError('bad_request', 'Підтримуються PDF і текстові файли (.txt, .md)');
  const pages = text.split('\f').map((p) => p.replace(/\r/g, ''));
  while (pages.length > 1 && !pages[pages.length - 1]!.trim()) pages.pop();
  if (!pages.some((p) => p.trim().length > 40)) throw new MentorError('bad_request', 'У файлі немає тексту: можливо, це скан без текстового шару. Потрібен PDF із текстом або .txt.');
  return { file: displayName, sha256, pages, guess: guessAttribution(displayName, meta) };
}

function parseInfo(out: string): Record<string, string> {
  const m: Record<string, string> = {};
  for (const line of out.split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) m[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return m;
}

/** «Геометрія_8_клас_Мерзляк_А.Г._Якір_М.С..pdf» → title «Геометрія 8 клас Мерзляк А.Г. Якір М.С.». */
export function guessAttribution(file: string, meta: Record<string, string> = {}): SourceDoc['guess'] {
  const fromName = basename(file, extname(file)).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').replace(/\.+$/, '.').trim();
  const title = meta['Title'] && meta['Title'].length > 3 && !/^untitled|microsoft|\.(docx?|indd)$/i.test(meta['Title']) ? meta['Title'] : fromName;
  const year = (meta['CreationDate'] ?? '').match(/(19|20)\d\d/)?.[0];
  return { title: title.slice(0, 200), ...(meta['Author'] ? { authors: meta['Author'].slice(0, 200) } : {}), ...(year ? { year } : {}) };
}

/* ───────── outline ───────── */

type Level = 'part' | 'para' | 'item';
interface TocEntry { level: Level; n: string; t: string; page: number; /** index of the page the entry was read from */ at?: number }

const SKIP = /перевірте себе|готуємося|головне в|відповіді|покажчик|зміст|передмова|вправи для повторення|дружимо з|проєктна робота|походження|список літератури|додатк/i;

/** Table-of-contents lines: «§ 3. Розв’язування прямокутних трикутників ..... 134», «15. Теорема Піфагора ..... 138». */
export function parseToc(pages: string[]): TocEntry[] {
  const best: TocEntry[][] = [];
  for (let i = 0; i < pages.length; i++) {
    const lines = pages[i]!.split('\n').map((l) => l.trim()).filter(Boolean);
    const entries: TocEntry[] = [];
    let carry = '';
    let pendingPart: TocEntry | undefined; // «Розділ 1. Раціональні вирази» often has no page number
    const PAGE = /^(.*?\S)\s*(?:\.{2,}|…+|\s{2,})\s*\.?\s*(\d{1,4})$/;
    for (const raw of lines) {
      const line = carry ? carry + ' ' + raw : raw;
      const m = line.match(PAGE);
      if (!m) {
        const part = classify(raw.replace(/\s+/g, ' '), 0);
        if (part?.level === 'part') { pendingPart = part; carry = ''; continue; }
        // a heading broken over two lines: keep only this line for the next one
        carry = !carry && /^(§|розділ|глава|частина|chapter|\d{1,3}[.)])/i.test(raw) && raw.length < 160 ? raw : '';
        continue;
      }
      carry = '';
      const e = classify(m[1]!.replace(/[.\s]+$/, '').replace(/\s+/g, ' '), Number(m[2]));
      if (!e) continue;
      if (pendingPart) { if (e.level !== 'part') entries.push({ ...pendingPart, page: e.page }); pendingPart = undefined; }
      entries.push(e);
    }
    if (entries.length >= 4) best.push(entries.map((e) => ({ ...e, at: i })));
  }
  // a table of contents can span several pages; keep every page that looks like one
  return best.flat();
}

function classify(head: string, page: number): TocEntry | null {
  if (SKIP.test(head)) return null;
  let m = head.match(/^(розділ|глава|частина|chapter|part)\s+([0-9IVXLC]+)\.?\s*(.*)$/i);
  if (m) return { level: 'part', n: m[2]!, t: m[3]!.trim() || `${m[1]} ${m[2]}`, page };
  m = head.match(/^§\s*(\d{1,3})\.?\s*(.+)$/);
  if (m) return { level: 'para', n: m[1]!, t: m[2]!.trim(), page };
  m = head.match(/^(\d{1,3})[.)]\s+(.+)$/);
  if (m) return { level: 'item', n: m[1]!, t: m[2]!.trim(), page };
  return null;
}

const norm = (s: string): string => s.toLowerCase().replace(/[’'ʼ`]/g, '').replace(/[^0-9a-zа-яіїєґ]+/g, ' ').trim();

/**
 * Splits the document into chapters and lessons. With a table of contents, the two deepest
 * numbered levels become chapters and lessons (Розділ → §, or § → пункт), and every lesson
 * gets the text from its heading to the next one. Without one, the text is cut into parts.
 */
export function outline(doc: SourceDoc, maxLessons = 60): SourceOutline {
  const toc = parseToc(doc.pages);
  const levels = (['part', 'para', 'item'] as Level[]).filter((l) => toc.some((e) => e.level === l));
  if (toc.length >= 3 && levels.length) {
    const lessonLevel = levels[levels.length - 1]!;
    const chapterLevel = levels.length > 1 ? levels[levels.length - 2]! : undefined;
    // the table of contents itself contains every heading: never take it for the lesson text
    const tocPages = new Set(toc.map((e) => e.at));
    const pageText = doc.pages.map((p, i) => (tocPages.has(i) ? '' : norm(p)));
    // printed page numbers differ from PDF page indexes by a constant offset: find it from the headings
    const offsets: number[] = [];
    const lessons = toc.filter((e) => e.level === lessonLevel);
    for (const e of lessons) {
      const key = norm(e.t).split(' ').slice(0, 4).join(' ');
      if (key.length < 6) continue;
      for (let d = -12; d <= 40; d++) { const idx = e.page + d - 1; if (pageText[idx]?.includes(key)) { offsets.push(d); break; } }
    }
    offsets.sort((a, b) => a - b);
    const offset = offsets.length ? offsets[Math.floor(offsets.length / 2)]! : 0;
    const startOf = (e: TocEntry): number => Math.min(doc.pages.length - 1, Math.max(0, e.page + offset - 1));
    const chapters: SourceChapter[] = [];
    let cur: SourceChapter | undefined;
    const ordered = toc.filter((e) => e.level === lessonLevel || e.level === chapterLevel);
    ordered.forEach((e, i) => {
      if (e.level === chapterLevel) { cur = { t: e.t, n: e.n, lessons: [] }; chapters.push(cur); return; }
      if (!cur) { cur = { t: 'Вступ', lessons: [] }; chapters.push(cur); }
      const next = ordered.slice(i + 1).find((x) => x.level === lessonLevel || x.level === chapterLevel);
      const from = startOf(e); const to = next ? Math.max(from, startOf(next)) : Math.min(doc.pages.length - 1, from + 8);
      const text = cutText(doc.pages.slice(from, to + 1).join('\n'), e.t, next?.t);
      const label = lessonLevel === 'item' ? `п. ${e.n}` : lessonLevel === 'para' ? `§ ${e.n}` : `розділ ${e.n}`;
      const chapterLabel = cur.n && chapterLevel ? (chapterLevel === 'para' ? `§ ${cur.n}, ` : `розділ ${cur.n}, `) : '';
      const pagesLabel = next && startOf(next) > from ? `с. ${e.page}–${e.page + (startOf(next) - from)}` : `с. ${e.page}`;
      cur.lessons.push({ t: e.t, n: e.n, page: e.page, text, src: `${chapterLabel}${label} «${e.t}», ${pagesLabel}` });
    });
    const out = chapters.filter((c) => c.lessons.length);
    if (out.length) return { chapters: trim(out, maxLessons), fromToc: true };
  }
  // no usable table of contents: equal parts of about 6000 characters
  const all = doc.pages.join('\n');
  const parts: SourceLesson[] = [];
  const size = Math.max(6000, Math.ceil(all.length / maxLessons));
  for (let i = 0, k = 1; i < all.length; i += size, k++) {
    const text = all.slice(i, i + size);
    if (text.trim().length < 200) continue;
    parts.push({ t: `Частина ${k}`, text, src: `частина ${k} джерела (${Math.round(i / 1000)}–${Math.round(Math.min(all.length, i + size) / 1000)} тис. символів)` });
  }
  return { chapters: [{ t: 'Матеріал джерела', lessons: parts.slice(0, maxLessons) }], fromToc: false };
}

function trim(chapters: SourceChapter[], max: number): SourceChapter[] {
  let left = max;
  return chapters.map((c) => { const lessons = c.lessons.slice(0, Math.max(0, left)); left -= lessons.length; return { ...c, lessons }; }).filter((c) => c.lessons.length);
}

/** Text from the lesson heading to the next heading (both found by their first words). */
function cutText(text: string, title: string, nextTitle?: string): string {
  const find = (t: string, from = 0): number => {
    const words = t.split(/\s+/).slice(0, 3).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!words.length) return -1;
    const re = new RegExp(words.join('[\\s\\S]{0,4}'), 'iu');
    const m = re.exec(text.slice(from));
    return m ? from + m.index : -1;
  };
  const a = find(title); const start = a >= 0 ? a : 0;
  const b = nextTitle ? find(nextTitle, start + title.length) : -1;
  return text.slice(start, b > start ? b : undefined).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/* ───────── copying guard ───────── */

const words = (s: string): string[] => norm(s).split(' ').filter(Boolean);

/** Word n-grams of the source, to catch text copied from it into a generated course. */
export function shingles(text: string, n = 8): Set<string> {
  const w = words(text); const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '));
  return out;
}

/** The first run of n words of `text` that also occurs in the source, or null. */
export function copiedFragment(text: string, source: Set<string>, n = 8): string | null {
  const w = words(text);
  for (let i = 0; i + n <= w.length; i++) { const k = w.slice(i, i + n).join(' '); if (source.has(k)) return k; }
  return null;
}
