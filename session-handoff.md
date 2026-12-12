# Session Handoff

## Objective
Універсальний наставник без прив’язки до предмета: візуали до уроків (feat-006) і курси лише через імпорт (feat-007).

## Completed
- feat-006: формат diagram/model3d, валідатор, SVG-плеєр схем синхронно з поясненням, WebGL-переглядач (обертання, розбирання, вибір деталі), сторінка «Візуали» (шаблони, живий перегляд, збереження, генерація моделлю)
- feat-007: курс системного дизайну прибрано з застосунку (перенесено в tests/fixtures/large-course як тестові дані); CourseLibrary (імпорт, вибір, видалення), API /api/courses, CLI `mentor course`, UI: порожній стан, сторінка «Курси»; прогрес, візуали автора й колекція Qdrant окремо для кожного курсу; приклад docs/course-example.json і формат docs/course-format.md

## Verification Evidence
- `bash ./init.sh` → exit 0: typecheck ok, tests 100 / pass 100 / fail 0, build ok
- `node dist/cli.js course import docs/course-example.json` → «Імпортовано курс «Кругообіг води» (water-cycle): 3 уроків»
- Браузер: `npm run demo -- --empty` — порожній стан, відхилення некоректного й пошкодженого файлу, імпорт, перемикання, видалення з підтвердженням, 375px без горизонтального переповнення

## Files Changed
src/content/{courses,guide,visual,visual-library}.ts, src/app.ts, src/cli.ts, src/server/server.ts, src/services/qdrant.ts, src/learn/{tutor,prompts}.ts, ui/{app.js,app.css}, scripts/{ui-demo,write-course-example}.ts, docs/{course-format.md,course-example.json,ARCHITECTURE.md}, tests/{courses,cli,server,app,learn,rag,visual}.test.ts, tests/helpers/fixture.ts, tests/fixtures/large-course/**; видалено scripts/export-guide.py

## Decisions
- Власник обрав «лише імпорт курсів»: генерації курсу моделлю немає
- Великий курс лишився тестовими даними, бо на ньому тримаються тести планувальника й пошуку; застосунок його не завантажує
- Прогрес і візуали автора зберігаються за id курсу (`data/<id>/`, `visuals/<id>/`); старий `data/learner.json` не мігрується (вбудованого курсу більше немає)

## Blockers
- Немає. feat-005 потребує ключів і сервісів власника

## Next Session Startup
`cd apps/self-learning`, `bash ./init.sh`, `npm run demo` (або `npm run demo -- --empty`)

## Recommended Next Step
Злиття гілки в main і прибирання дубліката з кореня main за підтвердженням власника.
