# Session Handoff

## Objective
Підручник як джерело → курс автоматично (уроки, вправи, інтерактивні креслення й графіки); джерело завжди назване; курс алгебри лишається. Готовий продукт самодостатній (модель лише для створення); адміністрування приховане від учня.

## Completed
- `src/content/source.ts`: текст PDF (pdftotext -layout) чи .txt, зміст → розділи/уроки, зсув сторінок, текст уроку; фільтр 8-слівних збігів
- `src/learn/course-builder.ts`: модель пише урок JSON (кроки з альтернативним поясненням, питання, 3–4 вправи з check, картка, візуал); перевірка вправ (повнота коренів), візуалів, збігів (повтор, потім вирізання); каркас без моделі; `course.source` + `lesson.src`
- `src/learn/build-jobs.ts` + API `/api/sources`, `/api/courses/build` (+cancel), CLI `mentor course build`, UI «Створити курс із підручника»
- Візуал `geometry` (перетягувані точки, побудовані точки, виміри, кроки з рухом), шаблон, генерація
- `routing.learnWithModel` (типово false): наставник без моделі; `--admin`/`MENTOR_ADMIN=1`: «Підключення», «Візуали», створення курсів; учень бачить лише курси, admin-API → 404, статус без конекторів
- Джерело в курсі алгебри; демо без «Кругообігу води» (той лишився лише прикладом формату в docs і фікстурою тестів)

## Verification Evidence
- `bash ./init.sh` → exit 0: tests 121 / pass 121 / fail 0, build ok
- Справжні PDF через `course build --plan`: геометрія 23 пункти, алгебра 26 §
- Демо (підроблена модель): PDF геометрії → 23 уроки, 23 вправи, 3 креслення; креслення паралелограма перетягується, виміри оновлюються
- verifier: [rejected] → виправлено → [approved]

## Files Changed
src/content/{source.ts (новий), guide.ts, visual.ts, visual-examples.ts}, src/learn/{course-builder.ts, build-jobs.ts (нові), visual-gen.ts}, src/{app,cli,config}.ts, src/server/server.ts, src/util/errors.ts, ui/{app.js,app.css,visual.js}, scripts/{ui-demo.ts, write-algebra-8.ts}, courses/algebra-8.json, tests/{builder.test.ts (новий), server.test.ts, cli.test.ts}, docs, README.md, package.json

## Decisions
- Текст підручника в курс не копіюється: модель пише своїми словами, 8-слівні збіги відфільтровуються; файл лишається в <home>/sources, у курсі лише опис і sha256
- Модель потрібна для створення; навчання за готовим курсом без неї (вмикається явно `learnWithModel`)
- Курси (вибір, імпорт, видалення) належать учневі; підключення, візуали й створення курсів — лише розробнику

## Blockers
- На цьому комп’ютері немає конфігурації моделі й не запущений Ollama: справжній «Повний курс» не запускався, перевірено підробленою моделлю; каркас працює без моделі

## Next Session Startup
`cd D:\web_ptoject\self-learning`, `bash ./init.sh`, `npm run demo` (режим розробника; `-- --learner` — режим учня)

## Local model (feat-010)
- `src/local/{hardware,catalog,local-model}.ts`, `App.useLocalModel`, `/api/local*` (admin), `mentor local check|pull|use`, секція в «Підключенні»
- Перевірено: 128/128; `mentor local check` на цій машині; демо з підробленою Ollama (завантаження → підключення → відповідь); verifier [approved]
- Не перевірено: справжня Ollama й справжнє завантаження (Ollama тут не встановлена, на C: 3 ГБ вільно)

## Recommended Next Step
На машині власника: встановити Ollama, задати OLLAMA_MODELS=D:\\ollama\\models, `mentor local pull gemma4:e4b`, потім `mentor course build` геометрії повним режимом і перевірити якість уроків.
