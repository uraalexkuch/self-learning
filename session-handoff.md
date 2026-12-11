# Передача сесії (Session Handoff)

**Last Updated:** 2026-12-11

## Objective
Етап 0 плану універсальної платформи самонавчання: перенести «Наставника» в `apps/self-learning/` монорепо, не ламаючи монорепо ДЦЗ.

## Completed
- Файли застосунку скопійовано з незакоміченої робочої копії main у `apps/self-learning/` (джерело в main не змінювалося)
- Корінь монорепо лишився оригінальним: `package.json`/`README.md` монорепо + скрипти `install:learn`, `start:learn`, `verify:learn`
- Додано кореневий `.gitattributes` (`*.sh text eol=lf`), видалено сміттєвий файл `$null`
- Тести: перевірки прав `0600` і коду виходу після SIGINT виконуються лише не на Windows

## Verification Evidence
- `bash ./init.sh` у `apps/self-learning` → exit 0: typecheck ok, `# tests 83 / # pass 83 / # fail 0`, build ok
- `npm run verify:learn` з кореня → exit 0
- `git check-ignore mentorship-api/.env` → ігнорується

## Files Changed
- `apps/self-learning/**` (новий), `apps/self-learning/tests/cli.test.ts`, `apps/self-learning/tests/config.test.ts`
- `package.json`, `README.md`, `.gitattributes`, `$null` (видалено), `docs/self-learning-platform-plan.md`

## Decisions
- Платформа живе в `apps/self-learning/` (рішення власника 2026-12-11), без інтеграції з API менторства на цьому етапі
- Код із LearnHarness (AGPL-3.0) не копіювати; провайдер Claude Code CLI свідомо не включено
- Приватність за замовчуванням: хмара вмикається лише за наявності ключів у середовищі

## Blockers
- Робоча копія main (`D:\web_ptoject\mentor`) досі містить незакомічені файли «Наставника» в корені й переписані `package.json`/`README.md`/`.gitignore`; там `mentorship-api/.env` не ігнорується. Прибрати лише після злиття цієї гілки й за згодою власника
- Живі провайдери (feat-005) не перевірені: немає ключів, Ollama, Qdrant, Whisper

## Next Session Startup
1. `cd apps/self-learning`; прочитати `CLAUDE.md`, `docs/ARCHITECTURE.md`
2. `bash ./init.sh` (на Windows саме через bash) — має бути зеленим
3. `feature_list.json` → наступний пункт

## Recommended Next Step
Етап 2: формат курсу `courses/<id>/course.json` + валідатор і конвертер поточного посібника (деталі в `../../docs/self-learning-platform-plan.md`, розділ 5).
