# Lessons

## 2026-12-11 — POSIX-only assertions fail on Windows
- **ERROR:** 3 of 83 tests failed on Windows 11: `secrets.json` mode `438 !== 384` (cli.test.ts, config.test.ts) and `serve` exit code `null !== 0` after `kill('SIGINT')`.
- **WHY:** NTFS has no POSIX permission bits (Node reports 0o666); on Windows `ChildProcess.kill('SIGINT')` terminates the process without running signal handlers. The suite had only been run on POSIX.
- **FIX:** these assertions run only when `process.platform !== 'win32'`; production code already tolerates non-POSIX (`src/config.ts:205`). Run `bash ./init.sh` on Windows before claiming a green baseline.

## 2026-12-12: хибна еталонна відповідь у вправі курсу
- ERROR: у courses/algebra-8.json вправа «a/(a−3) − 3/(a+3) − 18/(a²−9)» мала відповідь (a−3)/(a+3), а правильно 1; помилку знайшов незалежний verifier, тести були зелені.
- WHY: тест перевіряв лише самоузгодженість (кожна відповідь приймається checkAnswer), а не те, що відповідь дорівнює умові.
- FIX: tests/math.test.ts звіряє відповіді вправ на спрощення з незалежно набраною умовою через equivalent(); для нових вправ на вирази додавати рядок у цю таблицю.
