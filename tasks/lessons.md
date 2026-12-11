# Lessons

## 2026-12-11 — POSIX-only assertions fail on Windows
- **ERROR:** 3 of 83 tests failed on Windows 11: `secrets.json` mode `438 !== 384` (cli.test.ts, config.test.ts) and `serve` exit code `null !== 0` after `kill('SIGINT')`.
- **WHY:** NTFS has no POSIX permission bits (Node reports 0o666); on Windows `ChildProcess.kill('SIGINT')` terminates the process without running signal handlers. The suite had only been run on POSIX.
- **FIX:** these assertions run only when `process.platform !== 'win32'`; production code already tolerates non-POSIX (`src/config.ts:205`). Run `bash ./init.sh` on Windows before claiming a green baseline.
