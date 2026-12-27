# ROADMAP

Публичный план развития **LostInTranslation API**. Порядок приоритетов отражает реальное состояние проекта.

## Фаза 1: Рабочее ядро и честные метрики (завершено)

- [x] AGPL-3.0 лицензия и чистка секретов
- [x] `.gitignore` для `.env` и `local_db.json`
- [x] Витрина-демо (анализ, сравнение и обогащение) с mock-фолбэком без API-ключа
- [x] CI (lint + tests + build) через GitHub Actions
- [x] Vitest-покрытие: `auth`, `db`, `rateLimit`, `analyze`, `enhance`, `chatProxy`, `server`, `tooling`
- [x] Структурированный логгер (`pino`) вместо `console.log`
- [x] OpenAPI 3.0 / Swagger UI (`/docs`)
- [x] Единый Gemini-клиент (`src/lib/geminiClient.ts`, дефолт `gemini-2.5-flash`) и прозрачный статус `X-LIT-Mode: live | mock`
- [x] Реальный токенайзер (`gpt-tokenizer`) с учётом `cache_hit` и `middleware_tokens_used`
- [x] Универсальный OpenAI-совместимый прокси (`UPSTREAM_BASE_URL` для OpenAI / OpenRouter / Ollama / Groq, проброс `tools` и SSE-стриминга, умный bypass коротких/кодовых/EN-сообщений)

## Фаза 2: Инструменты для разработчиков (завершено)

- [x] CLI для Cultural QA файлов локализации (`npm run qa:i18n -- ru.json en.json`) с поддержкой вложенных JSON, UTF-8 BOM и `--min-score` для CI
- [x] Stdio MCP-сервер (`npm run mcp`, `src/mcp.ts`) для подключения к Cursor, Claude Code и Antigravity (`lit_analyze_nuances`, `lit_compare_translation`, `lit_enhance_prompt`)

## Фаза 3: Открытый датасет и CI-интеграция (завершено)

- [x] Открытый расширяемый датасет культурных кейсов (`data/cultural-patterns.json`, 23 паттерна по 8 языкам: RU / JA / DE / ES / FR / EN / ZH / KO + JSON Schema + `GET /api/patterns`)
- [x] Готовые примеры локализаций (`examples/locales/ru.json` ↔ `en.json`) для быстрого запуска `npm run qa:i18n`
- [x] Готовый Composite GitHub Action (`.github/actions/i18n-qa/action.yml` + `examples/workflows/i18n-qa.yml`) с Markdown Summary в PR

## Фаза 4: Продуктовая зрелость и масштабирование (завершено)

- [x] Tree-preserving Batch i18n Cultural QA (`POST /api/i18n/batch`, CLI `--fix --out`, защита плейсхолдеров `{{var}}`/`%s`/`<tag>`, MCP `lit_audit_i18n_batch`)
- [x] Живой бейдж `LIVE AI / DEMO MODE (MOCK)` + активный роут в React UI и 0 предупреждений сборки (`vendor-three` + чистый CJS-бандл)
- [x] Опциональный распределённый Redis rate-limit (`REDIS_URL` / Upstash REST API) с безопасным фолбэком в memory mutex
- [x] Zero-dependency типизированный клиентский SDK (`src/sdk/index.ts`) для Node.js и браузера
- [x] Транзакционная идемпотентная миграция `local_db.json` → PostgreSQL (`npm run pg:migrate`)
