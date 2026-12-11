import { tokenize } from '../services/bm25.js';
import type { Llm } from './llm.js';
import { askJson } from './llm.js';
import { gradeMessages, validateGrade, type GradeInput, type GradeResult } from './prompts.js';
import { stripMd } from '../content/guide.js';

/**
 * Груба оцінка без моделі: частка змістовних основ слів еталона, що з'явились у відповіді.
 * Це лише наближення, тому відповідь завжди позначається як «офлайн-оцінка».
 */
export function offlineGrade(g: GradeInput): GradeResult {
  const ref = new Set(tokenize(stripMd(g.reference + '\n' + g.rubric.join('\n'))));
  const ans = new Set(tokenize(g.answer));
  if (ans.size === 0 || ref.size === 0) return { score: 0, verdict: 'wrong', feedback: 'Відповідь порожня.', missing: g.rubric.slice(0, 3), misconception: '' };
  let hit = 0;
  for (const t of ans) if (ref.has(t)) hit++;
  const need = Math.max(4, Math.round(ref.size * 0.3));
  const raw = Math.min(1, hit / need);
  const score = Math.round(raw * 20) / 20;
  const missing = g.rubric.filter((r) => {
    const toks = tokenize(stripMd(r));
    if (!toks.length) return false;
    return toks.filter((t) => ans.has(t)).length / toks.length < 0.34;
  });
  const verdict = score >= 0.75 ? 'correct' : score >= 0.35 ? 'partial' : 'wrong';
  return { score, verdict, feedback: verdict === 'correct' ? 'Ключові поняття названо.' : verdict === 'partial' ? 'Частину ключових понять названо.' : 'Ключових понять майже немає.', missing: missing.slice(0, 4), misconception: '' };
}

export async function grade(llm: Llm | undefined, g: GradeInput): Promise<{ result: GradeResult; mode: 'model' | 'offline'; notice?: string }> {
  if (llm?.available()) {
    try {
      const r = await askJson(llm, 'strong', gradeMessages(g), validateGrade, { temperature: 0, maxTokens: 700 });
      if (r) return { result: r.value, mode: 'model' };
      return { result: offlineGrade(g), mode: 'offline', notice: 'Модель не повернула коректну оцінку; використано наближену офлайн-оцінку.' };
    } catch (e) {
      return { result: offlineGrade(g), mode: 'offline', notice: `Модель недоступна (${e instanceof Error ? e.message : String(e)}); використано наближену офлайн-оцінку.` };
    }
  }
  return { result: offlineGrade(g), mode: 'offline' };
}
