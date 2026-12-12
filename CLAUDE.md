# CLAUDE.md

Наставник (mentor): локальний AI-наставник для самонавчання за будь-яким імпортованим курсом (без власного предмета; формат: `docs/course-format.md`). TypeScript (NodeNext ESM), Node ≥ 20, **без залежностей виконання** (лише dev: tsx, typescript, @types/node). Мова інтерфейсу, повідомлень і документації: українська.

## Startup Workflow (старт сесії)

Before writing code:

1. `pwd`; прочитати цей файл, `docs/ARCHITECTURE.md`, `README.md`
2. `./init.sh` (install → typecheck → test → build; на Windows: `bash ./init.sh`): базовий стан має бути зеленим. Застосунок живе в `apps/self-learning/` монорепо: команди запускати з цього каталогу, файли монорепо поза ним не чіпати
3. Уроки з помилок: `tasks/lessons.md`
4. `feature_list.json` → один незавершений пункт; `progress.md`, `session-handoff.md`

## Working Rules (правила)

- **One feature at a time**: один незавершений пункт із `feature_list.json`; **Stay in scope**: не чіпати файли поза цим пунктом.

- Не порушувати інваріанти з `docs/ARCHITECTURE.md` (ключі, allowCloud, фолбек до першого токена, приватні відповіді, огорожа введення).
- Нова поведінка конекторів/сервера — з тестом на підробленому сервері (`tests/helpers/mock-server.ts`, `fake-connector.ts`); справжніх мережевих викликів у тестах немає.
- Зміни UI: перевіряти в браузері (`npm run demo`), без зовнішніх ресурсів і inline-скриптів (CSP).
- Код із LearnHarness (AGPL-3.0) не копіювати: можна лише ідеї.
- Не вигадувати результати перевірок: «готово» лише після `npm run typecheck && npm test && npm run build` і запису доказу в `feature_list.json`.

## Verification Commands (команди)

```bash
npm run typecheck && npm test && npm run build   # повна перевірка (те саме в ./init.sh)
npm start            # веб-інтерфейс; npm run demo — з підробленою моделлю
npm run doctor       # перевірка конфігурації та конекторів
```

## Definition of Done

Пункт **done only when**: реалізовано поведінку; `npm run typecheck && npm test && npm run build` реально виконано й зелені; доказ записано у `feature_list.json`; репозиторій запускається через `./init.sh`.

## End of Session

Before ending: оновити `progress.md` і `feature_list.json` (статус + доказ), записати ризики й наступний крок у `session-handoff.md`.
