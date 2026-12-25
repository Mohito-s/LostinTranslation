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

## Дальнейшие идеи

- [ ] Публичный npm-пакет / клиентский SDK для Node и Python
- [ ] Миграция `local_db.json` → PostgreSQL (`pg:migrate`)
- [ ] Отображение живого бейджа `LIVE / MOCK` и метрик `gpt-tokenizer` в React UI
