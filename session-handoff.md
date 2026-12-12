# Session Handoff

## Objective
На прикладі підручника алгебри 8 класу (Істер, 2024) зробити курс для імпорту й виправити наставника там, де він не годився для математики.

## Completed
- Вправи `exercises` у форматі курсу: точна перевірка без моделі (`src/learn/answer.ts`), безпечний парсер виразів (`src/util/expr.ts`); вправи йдуть у діагностику, перевірку уроку і практику; підказки, розв’язання
- Практика й підказки без прив’язки до «механізмів»; поле «Свій запит» без прикладу з системного дизайну
- Візуал `plot`: криві, точки, повзунки параметрів, кроки з анімованою зміною параметрів, промальовування нових кривих, читання координат мишею, пальцем і клавіатурою; шаблон у редакторі; генерація моделлю
- Курс `courses/algebra-8.json`: 3 розділи, 26 уроків, 26 питань, 78 вправ, 8 інтерактивних графіків, картки формул, маршрути; генератор `scripts/write-algebra-8.ts`

## Verification Evidence
- `bash ./init.sh` → exit 0: typecheck ok, tests 106 / pass 106 / fail 0, build ok
- `npx tsx scripts/write-algebra-8.ts` → файл ідентичний `courses/algebra-8.json`
- Браузер (`npm run demo -- --empty` + імпорт): вправи в діагностиці й практиці (375px), графіки y = k/x і Вієта: повзунки, анімація кроків, координати; консоль поточної сторінки без помилок

## Files Changed
src/util/expr.ts (новий), src/learn/answer.ts (новий), src/content/{guide,visual,visual-examples}.ts, src/learn/{tutor,prompts,visual-gen}.ts, src/server/server.ts, ui/{app.js,app.css,visual.js}, courses/algebra-8.json, scripts/write-algebra-8.ts, docs/{course-format.md,ARCHITECTURE.md}, README.md, tests/{math,server}.test.ts

## Decisions
- Тексти курсу власні: з підручника взято лише порядок тем (авторське право); формули в PDF — зображення, текст не копіювався
- Рівносильний, але помітно довший за еталон вираз не зараховується («не спрощено», 0,4 бала): інакше умова «спростіть» зараховувалась би сама собою
- Вирази графіків сервер розбирає в дерево, браузер лише обчислює дерево (без eval, CSP не послаблено)

## Blockers
- Немає. feat-005 потребує ключів і сервісів власника

## Next Session Startup
`cd apps/self-learning`, `bash ./init.sh`, `npm run demo -- --empty`, потім `npx tsx src/cli.ts course import courses/algebra-8.json` або імпорт через «Курси»

## Recommended Next Step
Одиниці вимірювання й наближені відповіді (допуск) у перевірці вправ — для фізики й хімії.
