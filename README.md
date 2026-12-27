# LostInTranslation API

[![CI](https://github.com/Mohito-s/LostinTranslation/actions/workflows/ci.yml/badge.svg)](https://github.com/Mohito-s/LostinTranslation/actions/workflows/ci.yml)
![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL%20v3-slate.svg)
![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-slate.svg)

**Live Demo:** [lostintranslation.onrender.com](https://lostintranslation.onrender.com) · **Swagger UI:** [/docs](https://lostintranslation.onrender.com/docs) *(Render Free Tier — холодный старт ~20–30с после простоя)*

**[RU]** Инструмент Cultural QA для локализаций (`i18n`) и лингвистический API-шлюз. Проверяет переводы на потери культурного и прагматического смысла (вежливые отказы, модальные частицы, understatement), следит за сохранностью плейсхолдеров (`{{var}}`, `{count}`, `%s`, `<tag>`), маршрутизирует запросы между бесплатными/локальными/платными **некитайскими** провайдерами и предоставляет адаптеры для 6 ИИ-платформ.

**[EN]** Cultural QA toolkit for `i18n` localizations and a linguistic API gateway. Detects cultural/pragmatic meaning loss in translations, guards runtime placeholders, routes requests across free/local/paid **non-Chinese** providers, and exposes adapters for 6 AI ecosystems.

---

## Зачем проект и честные границы / Scope

Сильные frontier-модели уже неплохо справляются с базовыми идиомами в одиночном ручном чате. Практическая ценность **LostInTranslation** лежит в автоматизации и воспроизводимости:

- **Повторяемый i18n Cultural QA в CI:** `POST /api/i18n/batch`, CLI `npm run qa:i18n --fix --out` и Composite GitHub Action проверяют целые вложенные JSON-деревья локализаций, не ломают типы/структуру и блокируют сломанные плейсхолдеры.
- **Открытый датасет и офлайн-режим:** `data/cultural-patterns.json` (23 кейса по 8 языкам: RU, JA, DE, ES, FR, EN, ZH, KO) позволяет запускать сервер, тесты и базовый аудит вообще без API-ключей (`X-LIT-Mode: mock`).
- **Мульти-провайдерный роутер без китайских моделей:** `src/lib/providerRouter.ts` + `src/lib/modelPolicy.ts` автоматически переключаются между бесплатными, локальными (Ollama) и платными провайдерами с circuit breaker.
- **Честная токенизация:** подсчёт токенов в прокси идёт через настоящий `gpt-tokenizer` (`o200k_base` / `cl100k_base`) с отображением расхода middleware, `cache_hit` и smart bypass для коротких, латинских и кодовых сообщений.

### Engineering & AI-Assisted Workflow

Продуктовая постановка, архитектура, аудит и приёмка — [@Mohito-s](https://github.com/Mohito-s). Реализация, рефакторинг и расширение тестового покрытия выполнены в **AI-assisted workflow** с использованием **Google Gemini** и **Claude Code**.

Каждое изменение проходит автоматический quality gate в GitHub Actions:
- строгая проверка типов `tsc --noEmit`
- **237 тестов Vitest** (20 тестовых файлов, включая acceptance, security и adversarial-проверки)
- production-сборка клиента и сервера (`vite build` + `esbuild`) с **0 warnings**

---

## Основные возможности

- **Tree-Preserving Batch i18n QA:** `POST /api/i18n/batch` и CLI `npm run qa:i18n -- <src.json> <tgt.json> --fix --out fixed.json` — сохраняют вложенные объекты, массивы, числа/булевы значения и защищают плейсхолдеры (`{{name}}`, `{count}`, `%s`, `%d`, `<b>...</b>`).
- **Анализ и сравнение:** `POST /api/analyze`, `POST /api/compare`, `POST /api/enhance`, `POST /api/optimize-prompt`, публичный каталог `GET /api/patterns?lang=ja`.
- **Мульти-провайдерный роутер (`free` / `trial` / `paid`):** поддержка **Free** (`Gemini`, `Groq`, `Mistral`, `OpenRouter`, `Hugging Face`, `Cloudflare Workers AI`, `Ollama`, `DeepL Free`, `Google Translate`), **Trial** (`Cerebras`, `Cohere`), **Paid** (`OpenAI`, `Anthropic`, `xAI`) и кастомного `LIT_PROVIDERS_JSON` (`free_first`, `paid_first`, `priority`, `round_robin`). Во внутреннем контуре перевода жёстко блокируются китайские модели и хосты (`src/lib/modelPolicy.ts`).
- **Универсальный OpenAI-прокси:** `POST /v1/chat/completions` и `GET /v1/models` (`UPSTREAM_BASE_URL` для OpenAI, OpenRouter, Ollama, Groq), проброс `tools` / `response_format` / реального SSE-стриминга, `gpt-tokenizer` и smart bypass.
- **Прозрачный статус:** каждый AI-ответ возвращает поле `mode: "live" | "mock"` и заголовки `X-LIT-Mode`, `X-LIT-Provider`, `X-LIT-Model`, `X-LIT-Provider-Tier`.
- **Zero-dependency SDK:** типизированный клиент `src/sdk/index.ts` для Node.js 18+ и браузера.
- **Масштабирование и безопасность:** Zod-конфигурация (`src/lib/config.ts`), опциональный распределённый Redis rate-limit (`REDIS_URL` / Upstash REST API) с фолбэком в race-safe memory mutex, PostgreSQL/Supabase или `local_db.json`, идемпотентный `npm run pg:migrate`, защита от brute-force, CSP (`helmet`), экранирование HTML/SVG.

---

## МультиСимбиоз ИИ / MultiSymbiosis

Единый манифест интеграций: `GET /api/integrations/manifest`.

| Платформа | Эндпоинты / Транспорт | Детали |
| :--- | :--- | :--- |
| **Claude (Anthropic)** | `POST`/`GET /api/integrations/claude/mcp`, `GET /api/integrations/claude/tools`, `POST /api/integrations/claude/tool-use`, `npm run mcp` | MCP Streamable HTTP & stdio (6 инструментов, вкл. `lit_audit_i18n_batch`), `strict: true` |
| **Google Gemini** | `GET /api/integrations/gemini/tools`, `POST /api/integrations/gemini/function-call` | Плоский OpenAPI 3.0 subset -> `functionResponse` |
| **ChatGPT (OpenAI)** | `GET /openapi.json`, `GET /api/integrations/openai/tools`, `GET /v1/models`, `POST /v1/chat/completions` | Валидный OpenAPI `3.1.0` с `operationId` для Custom GPT Actions и Drop-in SDK |
| **Grok (xAI)** | `GET /api/integrations/grok/tools` | Соответствует лимитам xAI (`<= 20` tools, имена `<= 64` симв., глубина `<= 5`) |
| **Яндекс Алиса** | `POST /api/integrations/alice` | Webhook Яндекс Диалогов v1.0, бюджет `1600ms`, лимит `<= 1024` симв., `session_state` |
| **DeepSeek (внешний клиент)** | `POST /api/integrations/deepseek/middleware` | Внешний `pre/post` guard (очистка `<think>`, детект CJK-утечек и плейсхолдеров) |

---

## Быстрый старт / Quick Start

Проект запускается **без API-ключей** в детерминированном `mock`-режиме (`X-LIT-Mode: mock`).

```bash
npm install
npm run dev          # http://localhost:3000 (UI + API) и /docs (Swagger UI)
```

Для live-режима создайте `.env` из примера (`cp .env.example .env`) и укажите любой некитайский провайдер — например, бесплатный `GEMINI_API_KEY`, `GROQ_API_KEY` или локальный `OLLAMA_BASE_URL`.

### Проверки и сборка

```bash
npm run check        # tsc --noEmit && vitest run (237 тестов)
npm run build        # vite build + esbuild dist/server.cjs (0 warnings)
npm start            # запуск production-бандла
```

### CLI: Cultural QA и авто-фикс локализаций

```bash
# Аудит встроенного примера
npm run qa:i18n -- examples/locales/ru.json examples/locales/en.json --lang en --min-score 70

# Аудит + генерация исправленного вложенного JSON с защитой плейсхолдеров
npm run qa:i18n -- examples/locales/ru.json examples/locales/en.json --fix --out fixed-en.json
```

### GitHub Action для PR

Пример workflow — в [`examples/workflows/i18n-qa.yml`](examples/workflows/i18n-qa.yml):

```yaml
- uses: Mohito-s/LostinTranslation/.github/actions/i18n-qa@main
  with:
    source-file: locales/ru.json
    target-file: locales/en.json
    min-score: '70'
    gemini-api-key: ${{ secrets.GEMINI_API_KEY }} # опционально
```

### MCP-сервер (Cursor / Claude Code / Antigravity)

```bash
npm run mcp          # stdio MCP (6 инструментов)
# или Streamable HTTP: /api/integrations/claude/mcp
```

### Клиентский SDK (Node 18+ / Browser)

```ts
import { createLitClient } from './src/sdk';

const lit = createLitClient({ baseUrl: 'http://localhost:3000', apiKey: 'ltk_...' });
const report = await lit.auditI18nBatch({
  source: { dialog: { refusal: 'Да, но нет' } },
  target: { dialog: { refusal: 'Yes, but no' } },
  autoFix: true,
});
```

### Docker и Self-Hosting

```bash
docker compose up -d
```

Мультистейдж `Dockerfile` (non-root user, `HEALTHCHECK` на `/api/health`) готов к деплою на любой контейнерный хостинг (VPS, Render, Fly.io, Koyeb): достаточно задать `SESSION_SECRET` и, при необходимости live-режима, ключ любого провайдера из `.env.example`.

---

## API Endpoints

| Метод | URL | Авторизация | Описание |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | — | Healthcheck, `llm_mode` (`live`/`mock`), сводка роутера |
| `GET` | `/api/patterns` | — | Открытый датасет паттернов (`?lang=ru`, `?category=polite-refusal`) |
| `GET` | `/openapi.json` / `/docs` | — | OpenAPI `3.1.0` JSON и Swagger UI |
| `POST` | `/api/analyze` | опционально | Анализ текста на культурные потери смысла |
| `POST` | `/api/compare` | опционально | Сравнение «оригинал → перевод», severity и скоринг |
| `POST` | `/api/i18n/batch` | опционально | Tree-preserving batch i18n QA + проверка плейсхолдеров + `auto_fix` |
| `POST` | `/api/enhance` | API-ключ | Обогащение промпта культурным контекстом |
| `POST` | `/api/optimize-prompt` | опционально | Компрессия кириллических промптов + `gpt-tokenizer` метрики |
| `POST` | `/v1/chat/completions` | опционально | OpenAI-совместимый прокси (`UPSTREAM_BASE_URL`, `tools`, SSE, bypass) |
| `GET` | `/v1/models` | — | Список моделей шлюза и активных провайдеров |
| `GET`/`POST` | `/api/integrations/*` | по маршруту | МультиСимбиоз (Claude, Gemini, ChatGPT, Grok, Алиса, DeepSeek) |
| `POST`/`GET` | `/api/auth/*`, `/api/keys/*`, `/api/dashboard/stats` | JWT | Кабинет разработчика, выдача/отзыв ключей, статистика |

---

## Конфигурация и БД

Полный перечень переменных окружения задокументирован в [`.env.example`](.env.example) и валидируется через Zod в [`src/lib/config.ts`](src/lib/config.ts):

- **БД:** по умолчанию локальный `local_db.json` (в `.gitignore`, с ротацией `LOCAL_DB_MAX_LOGS=10000`). При указании `DATABASE_URL` используется PostgreSQL/Supabase (в `production` тихий откат в файл отключён). Перенос данных из локального файла в PostgreSQL:
  ```bash
  npm run pg:migrate -- --dry-run
  npm run pg:migrate
  ```
- **Распределённый rate-limit:** по умолчанию race-safe memory mutex; для нескольких инстансов укажите `REDIS_URL` или `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`.
- **Legacy:** файл [`firestore.rules`](firestore.rules) помечен `DEPRECATED` и сервером не используется.

---

## Структура проекта

```text
server.ts                     — Express-гейтвей (auth, keys, rate limit, OpenAPI, SPA)
data/
├── cultural-patterns.json    — Открытый датасет (23 кейса / 8 языков)
└── cultural-patterns.schema.json
examples/
├── locales/                  — Примеры ru.json / en.json для быстрого теста qa:i18n
└── workflows/i18n-qa.yml     — Шаблон подключения GitHub Action
scripts/
├── qa-i18n.ts                — CLI Cultural QA + --fix --out (npm run qa:i18n)
└── pg-migrate.ts             — Миграция local_db.json -> PostgreSQL (npm run pg:migrate)
src/
├── mcp.ts                    — MCP-сервер (6 инструментов, stdio & Streamable HTTP)
├── sdk/index.ts              — Zero-dependency клиентский SDK (Node 18+ / Browser)
├── routes/integrations.ts    — Маршруты МультиСимбиоза (/api/integrations/*)
├── lib/                      — Ядро: config, modelPolicy, providerRouter, analyze, enhance,
│                               i18nBatch, chatProxy, symbiosis, redisClient, rateLimit, db, auth
└── components/               — React 19 UI (DemoWidget, ApiDocs, Integrations, 3D Orb)
docs/AUDIT_REPORT_RU.md       — Полный отчёт аудита, 63+ URL-источников и дорожная карта
```

---

## Документация, контрибьюция и лицензия

- **Аудит и дорожная карта:** [`docs/AUDIT_REPORT_RU.md`](docs/AUDIT_REPORT_RU.md) и [`ROADMAP.md`](ROADMAP.md).
- **Контрибьюция:** [`CONTRIBUTING.md`](CONTRIBUTING.md) (добавить новую идиому в `data/cultural-patterns.json` можно за 2 минуты без правки TypeScript).
- **Лицензия:** [AGPL-3.0](LICENSE) — модификации и сетевой SaaS-запуск требуют раскрытия исходного кода под той же лицензией.
