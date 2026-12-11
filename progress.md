# Журнал сесій

## Current State

**Last Updated:** 2026-12-11
**Current Objective:** етап 2 плану платформи — формат курсу (див. `../../docs/self-learning-platform-plan.md`); паралельно відкритий feat-005

### What's Done
- Конектори anthropic / openai-compatible / ollama, маршрутизатор з allowCloud і фолбеком до першого токена
- Пошук BM25 (укр. стемер) + Qdrant (RRF), індексація з манифестом
- Ядро навчання (BKT, SM-2, граф, планувальник, діагностика, практика, повторення), офлайн-режим
- Сервер (SSE, захисти), інтерфейс без залежностей, CLI (serve, chat, doctor, init, connectors, key, index)
- 83 тести; UI перевірено в браузері
- 2026-12-11: застосунок переїхав у `apps/self-learning` монорепо (feat-000); на Windows `init.sh` зелений

### What's Next
1. Етап 2: схема `course.json` + валідатор; конвертер наявного `content/guide.json`
2. feat-005: `mentor doctor` з реальними конекторами (потрібні ключі/сервіси власника)

## Blockers / Risks
- Протоколи реалізовані за документацією й перевірені лише на підроблених серверах
- `content/` зібрано з публічних ресурсів: перед публікацією перевірити умови використання
- На Windows права `0600` для `secrets.json` не застосовуються (NTFS ACL); graceful SIGINT у тесті `serve` перевіряється лише на POSIX
