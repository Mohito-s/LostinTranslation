# 🌐 LostInTranslation API (LIT API) 🛰️

<p align="center">
  <img src="https://img.shields.io/badge/License-AGPL%20v3-red.svg" alt="AGPL-3.0 License" />
  <img src="https://img.shields.io/badge/Node.js-v20%2B-emerald.svg" alt="Node.js Version" />
  <img src="https://img.shields.io/badge/Framework-React%2019%20%2B%20Vite-blue.svg" alt="React & Vite" />
  <img src="https://img.shields.io/badge/Database-PostgreSQL%20%2F%20Supabase-darkblue.svg" alt="PostgreSQL / Supabase" />
  <img src="https://img.shields.io/badge/AI_Engine-Multi--Provider%20Router-violet.svg" alt="Multi-Provider Router" />
  <a href="https://github.com/Mohito-s/LostinTranslation/actions/workflows/ci.yml"><img src="https://github.com/Mohito-s/LostinTranslation/actions/workflows/ci.yml/badge.svg" alt="CI Status" /></a>
</p>

---

### [RU] Описание проекта

**LostInTranslation API** — это умный лингвистический middleware-слой для обогащения промтов ИИ глубоким культурным, эмоциональным, вежливым и грамматическим контекстом на разных языках (включая русский, японский, немецкий, испанский и др.). Он улавливает тонкие оттенки смысла, скрытые намерения и вежливость собеседников, предотвращая смысловые потери при обычном машинном переводе.

### [EN] Project Description

**LostInTranslation API** is an intelligent linguistic middleware layer designed to enrich AI prompts with deep cultural, emotional, polite, and grammatical context across multiple languages (including Russian, Japanese, German, Spanish, etc.). It captures subtle nuances, hidden intents, and speaker politeness, preventing semantic erosion caused by standard machine translation.

---

## Содержание / Table of Contents

- [Возможности / Features](#-возможности--features)
- [МультиСимбиоз ИИ / MultiSymbiosis](#-мультисимбиоз-ии--multisymbiosis)
- [Архитектура / System Architecture](#-архитектура--system-architecture)
- [API Endpoints](#-api-endpoints)
- [Конфигурация / Configuration](#-конфигурация--configuration)
- [Быстрый старт / Quick Start](#-быстрый-старт--quick-start)
- [Структура проекта / Project Structure](#-структура-проекта--project-structure)
- [База данных / Database](#-база-данных--database)
- [Аудит и дорожная карта / Audit & Roadmap](#-аудит-и-дорожная-карта--audit--roadmap)
- [Разработка и контрибьюция / Contributing](#-разработка-и-контрибьюция--contributing)
- [Лицензия / License (AGPL-3.0)](#-лицензия--license-agpl-30)

---

## ✨ Возможности / Features

- **Мульти-провайдерный роутер (`free` / `trial` / `paid`) без китайских моделей:** `src/lib/providerRouter.ts` автоматически маршрутизирует запросы перевода и Cultural QA между бесплатными (`Gemini`, `Groq`, `Mistral`, `OpenRouter`, `Hugging Face Inference Providers`, `Cloudflare Workers AI`, `Ollama`, `DeepL Free`, `Google Translate`), триальными (`Cerebras`, `Cohere`) и платными (`OpenAI`, `Anthropic`, `xAI`) провайдерами или кастомным `LIT_PROVIDERS_JSON` (стратегии `free_first`, `paid_first`, `priority`, `round_robin` + circuit breaker). Политика `src/lib/modelPolicy.ts` строго блокирует китайские модели и хосты (`DeepSeek`, `Qwen`, `GLM`, `Yi`, `Moonshot/Kimi`, `MiniMax`, `Doubao`, `ERNIE`, `Hunyuan`, `StepFun` и др.) во внутреннем контуре перевода. *(Закрытый `GitHub Models` не поддерживается.)*
- **Двойной режим анализа:** `POST /api/analyze` — находит «потери смысла» в тексте; `POST /api/enhance` — обогащает исходный промт контекстным блоком перед отправкой в целевую LLM.
- **Cultural QA & Compare:** `POST /api/compare` — оценивает пару «оригинал → перевод», рассчитывает процент сохраненного смысла (Severity Score) и формирует рекомендации.
- **Token Saver & OpenAI Proxy:** `POST /v1/chat/completions` и `GET /v1/models` — универсальный OpenAI-совместимый прокси (`UPSTREAM_BASE_URL` для OpenAI, OpenRouter, Ollama, Groq) с пробросом `tools` и SSE-стриминга, честным подсчётом токенов через `gpt-tokenizer` и умным bypass (короткие, англоязычные и кодовые сообщения идут напрямую без лишней задержки).
- **МультиСимбиоз с 6 ведущими ИИ:** готовые эндпоинты и схемы подключения для **Claude** (MCP stdio + Streamable HTTP `/api/integrations/claude/mcp` + `tools` с `strict: true`), **Google Gemini** (`functionDeclarations` + `functionCall`), **ChatGPT** (OpenAPI `3.1.0` `/openapi.json` с `operationId` + `/v1/models`), **Grok** (xAI tool constraints), **Яндекс Алисы** (`POST /api/integrations/alice`, бюджет `1600ms`, `<= 1024` симв.) и **DeepSeek** (внешний клиентский `pre/post` middleware с очисткой `<think>`, CJK-утечек и проверкой плейсхолдеров).
- **Прозрачный режим работы (`X-LIT-Mode` и заголовки роутера):** каждый AI-ответ возвращает поле `mode: "live" | "mock"` и заголовки `X-LIT-Mode`, `X-LIT-Provider`, `X-LIT-Model`, `X-LIT-Provider-Tier`.
- **Открытый датасет (`data/cultural-patterns.json`):** 23 кросс-культурных кейса по 8 языкам (RU, JA, DE, ES, FR, EN, ZH, KO) с JSON Schema и публичным API `GET /api/patterns?lang=ja` — используется как в `analyze.ts`, так и в mock-фолбэке `enhance.ts`.
- **GitHub Action для PR:** готовый Composite Action `.github/actions/i18n-qa` автоматически проверяет файлы локализаций в Pull Request и публикует таблицу потерь смысла в GitHub Job Summary.
- **CLI для проверки локализаций (`qa:i18n`):** `npm run qa:i18n -- examples/locales/ru.json examples/locales/en.json` проверяет пары i18n JSON-файлов на смысловые и культурные потери (подходит для CI через `--min-score` и `--markdown`).
- **MCP-сервер (`src/mcp.ts` + Streamable HTTP):** 5 инструментов (`lit_analyze_nuances`, `lit_compare_translation`, `lit_enhance_prompt`, `lit_optimize_prompt`, `lit_get_cultural_patterns`) для Cursor / Claude Desktop / Claude Code / Antigravity через `npm run mcp` или `/api/integrations/claude/mcp`.
- **Культурная глубина и многоязычность:** модальные частицы, вежливость, хеджирование, умаление (understatement), суффиксы и видовые формы глаголов (RU, JA, DE, ES, FR, EN, ZH, KO).
- **Разработческий шлюз и безопасность:** выдача API-ключей (`free` / `paid` с защитой `ALLOW_SELF_SERVE_PAID_KEYS`), rate-limiting с защитой от гонок (по IP, API-ключам и на auth-роутах), подписанные HMAC-SHA256 сессионные токены, CSP (`helmet`), валидация длины текста (`LIT_MAX_TEXT_CHARS`).
- **Встраиваемый виджет и PWA:** zero-dependency скрипт (`public/widget.js`) с экранированием HTML и Progressive Web App с безопасным кэшированием публичных GET-маршрутов.

---

## 🤝 МультиСимбиоз ИИ / MultiSymbiosis

Единый манифест всех интеграций доступен по адресу `GET /api/integrations/manifest`.

| Платформа | Эндпоинты / Транспорт | Ключевые особенности |
|---|---|---|
| **Claude (Anthropic)** | `POST`/`GET /api/integrations/claude/mcp`, `GET /api/integrations/claude/tools`, `POST /api/integrations/claude/tool-use`, `npm run mcp` | MCP Streamable HTTP & stdio (5 инструментов), Anthropic `tools` с `strict: true` |
| **Google Gemini** | `GET /api/integrations/gemini/tools`, `POST /api/integrations/gemini/function-call` | Плоский OpenAPI 3.0 subset (`<= 3` уровней, без `$schema`/`anyOf`) -> `functionResponse` |
| **ChatGPT (OpenAI)** | `GET /openapi.json`, `GET /api/integrations/openai/tools`, `GET /v1/models`, `POST /v1/chat/completions` | Валидный OpenAPI `3.1.0` с `operationId` для Custom GPT Actions и Drop-in SDK |
| **Grok (xAI)** | `GET /api/integrations/grok/tools` | Проверено под лимиты xAI (`<= 20` tools, имена `<= 64` симв., глубина `<= 5`) |
| **Яндекс Алиса** | `POST /api/integrations/alice` | Webhook Яндекс Диалогов v1.0, бюджет `1600ms`, обрезание `<= 1024` симв., `session_state` |
| **DeepSeek (внешний клиент)** | `POST /api/integrations/deepseek/middleware` | Внешний `pre/post` guard (сжатие без вызова DeepSeek; post-очистка `<think>`, CJK и плейсхолдеров) |

---

## 🏗 Архитектура / System Architecture

```text
┌────────────────────────────────────────────────────────┐
│                   CLIENT (SPA / PWA)                   │
│         React 19 + Tailwind CSS + Lucide Icons         │
└───────────────────────────┬────────────────────────────┘
                            │ HTTP / JSON / MCP
┌───────────────────────────▼────────────────────────────┐
│                   EXPRESS GATEWAY                      │
│  - Zod Config (config.ts) & Security (CSP / Auth)      │
│  - Race-Safe Rate Limiter (IP, API Keys, Auth)         │
│  - MultiSymbiosis (/api/integrations/*, /v1/models)    │
│  - OpenAPI 3.1.0 (/openapi.json) & Swagger UI (/docs)  │
└───────────────────────────┬────────────────────────────┘
                            ├────────────────────────────┐
┌───────────────────────────▼────────────┐  ┌────────────▼────────────┐
│             AI ENGINE                  │  │    PERSISTENCE LAYER    │
│  - Non-Chinese Multi-Provider Router   │  │  - Primary: Supabase/PG │
│    (Free -> Trial -> Paid -> Mock)     │  │  - Fallback: Local JSON │
│  - modelPolicy.ts (Zero Chinese LLMs)  │  │    (Fully Git-Ignored!) │
│  - Cultural QA, Token Saver & Proxy    │  │                         │
└────────────────────────────────────────┘  └─────────────────────────┘
```

---

## 🔌 API Endpoints

| Метод | URL | Авторизация | Описание |
|-------|-----|-------------|----------|
| `GET`  | `/api/health` | — | Healthcheck, аптайм, `llm_mode` (`live`/`mock`), сводка роутера и `upstream_configured` |
| `GET`  | `/api/patterns` | — | Открытый каталог культурных кейсов (`?lang=ru`, `?category=polite-refusal`) |
| `GET`  | `/openapi.json` / `/openapi.yaml` | — | Спецификация OpenAPI `3.1.0` (с `operationId` для ChatGPT Actions) и YAML |
| `POST` | `/api/analyze` | опционально (ключ или токен) | Анализ текста на культурные потери смысла |
| `POST` | `/api/compare` | опционально (ключ или токен) | Cultural QA: сравнение «исходник → перевод», severity + скоринг |
| `POST` | `/api/i18n/batch` | опционально (ключ или токен) | Tree-preserving batch i18n QA + проверка плейсхолдеров (`{{var}}`, `%s`, `<tag>`) + безопасный `auto_fix` |
| `POST` | `/api/enhance` | **обязателен API-ключ** (`x-api-key` / `Bearer`) | Обогащение промта культурным контекстом |
| `POST` | `/api/optimize-prompt` | опционально (ключ или токен) | Token Saver: перевод промта в high-density English (до 65% экономии токенов) |
| `POST` | `/v1/chat/completions` | опционально (ключ или токен) | Drop-in OpenAI-совместимый прокси с культурной оптимизацией и SSE |
| `GET`  | `/v1/models` | — | OpenAI-совместимый список моделей шлюза и активных провайдеров |
| `GET`/`POST` | `/api/integrations/*` | по эндпоинту | МультиСимбиоз (`manifest`, `claude/*`, `gemini/*`, `openai/tools`, `grok/tools`, `alice`, `deepseek/middleware`) |
| `GET`  | `/api/growth/benchmark` | — | Публичный бенчмарк и сравнение моделей LLM |
| `GET`  | `/api/growth/badge` | — | Динамический SVG-бейдж статуса для GitHub (с XML-экранированием) |
| `POST` | `/api/auth/register` | — | Регистрация разработчика (защищено `checkAuthRateLimit`) |
| `POST` | `/api/auth/login` | — | Вход, получение подписанного HMAC-SHA256 токена сессии |
| `GET`  | `/api/auth/me` | Bearer-токен | Профиль текущего пользователя |
| `GET`  | `/api/keys` | Bearer-токен | Список ключей разработчика (с `maskedKey`) |
| `POST` | `/api/keys` | Bearer-токен | Генерация ключа `{ name, tier }` (`paid` отключён в prod по умолчанию) |
| `POST` | `/api/keys/revoke` | Bearer-токен | Отзыв ключа `{ key }` |
| `GET`  | `/api/dashboard/stats` | Bearer-токен | Агрегированная статистика дашборда |

### Пример: `POST /api/enhance`

```bash
curl -X POST http://localhost:3000/api/enhance \
  -H "Content-Type: application/json" \
  -H "x-api-key: ltk_your_api_key" \
  -d '{
    "prompt": "Translate the following message and summarize the sender intention",
    "text": "行けたら行く"
  }'
```

---

## ⚙️ Конфигурация / Configuration

| Переменная | Обязательна | Описание |
|------------|-------------|----------|
| `SESSION_SECRET` | **да в проде** | Секрет подписи сессионных токенов. Без него прод не запустится |
| `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_TIER` | нет (без ключей работает `mock`) | Google AI Studio (`gemini-2.5-flash`, `free`/`paid`) |
| `GROQ_API_KEY`, `MISTRAL_API_KEY`, `OPENROUTER_API_KEY`, `HF_TOKEN`, `CLOUDFLARE_API_TOKEN`, `OLLAMA_BASE_URL` | нет | Бесплатные / локальные некитайские LLM для внутреннего роутера |
| `CEREBRAS_API_KEY`, `COHERE_API_KEY` | нет | Trial-провайдеры (`$5` / 30д, `1k req/mo`) |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `XAI_API_KEY`, `DEEPL_API_KEY`, `GOOGLE_TRANSLATE_API_KEY` | нет | Платные LLM и NMT baseline-провайдеры |
| `LIT_ROUTER_STRATEGY`, `LIT_PROVIDER_COOLDOWN_MS`, `LIT_PROVIDERS_JSON` | нет | Стратегия роутера (`free_first` по умолчанию), cooldown (мс) и кастомные некитайские провайдеры |
| `LIT_MAX_TEXT_CHARS`, `LIT_LLM_TIMEOUT_MS`, `LIT_ALICE_TIMEOUT_MS` | нет | Лимит длины текста (`10000`), таймаут LLM (`20000` мс) и бюджет Алисы (`1600` мс) |
| `ALLOW_DEMO_OAUTH`, `ALLOW_SELF_SERVE_PAID_KEYS`, `DB_ALLOW_LOCAL_FALLBACK` | нет | Prod-защита: все 3 флага по умолчанию `false` в `production` |
| `UPSTREAM_BASE_URL`, `UPSTREAM_API_KEY`, `LIT_MIN_OPTIMIZE_CHARS` | нет | Downstream OpenAI-прокси для `/v1/chat/completions` и порог сжатия (`80` симв.) |
| `DATABASE_URL`, `LOCAL_DB_MAX_LOGS`, `SEED_DEMO_KEYS` | нет | PostgreSQL/Supabase URL, лимит логов в `local_db.json` (`10000`) и сидирование демо-ключей |

> Полный список из 40+ переменных окружения с комментариями приведён в [`.env.example`](.env.example) и валидируется в [`src/lib/config.ts`](src/lib/config.ts).

---

## 🚀 Быстрый старт / Quick Start

### 1. Подготовка окружения (опционально)
Проект запускается **даже без API-ключей** в детерминированном `mock`-режиме (`X-LIT-Mode: mock`).  
Для работы с живыми моделями создайте `.env`:
```bash
cp .env.example .env
```
Укажите `GEMINI_API_KEY` (бесплатный тир Google AI Studio) и/или `UPSTREAM_BASE_URL` (например, локальная Ollama или OpenRouter).

### 2. Установка зависимостей
```bash
npm install
```

### 3. Запуск в режиме разработки
```bash
npm run dev
```
Сервер и фронтенд запустятся на [http://localhost:3000](http://localhost:3000).

### 4. Проверка качества (Zero-Regression Gate)
```bash
npm run check          # Запуск проверки типов (tsc) и всех тестов (vitest)
```

### 5. Сборка и запуск в production
```bash
npm run build
npm start
```

### 6. Docker Compose (API + PostgreSQL)
```bash
docker compose up          # запуск API + PostgreSQL
docker compose up -d       # то же самое, в фоне
docker compose down        # остановка
```
> Для использования PostgreSQL раскомментируйте `DATABASE_URL` в `docker-compose.yml`.

### 7. API-документация (Swagger UI)
После запуска сервера откройте:
```
http://localhost:3000/docs
```
Интерактивная документация на базе OpenAPI-спецификации (`src/openapi.yaml`).

### 8. PWA (Progressive Web App)
Приложение поддерживает установку как PWA:
- Автоматическая регистрация Service Worker
- Кэширование статики и API-запросов (NetworkFirst)
- Manifest с иконками для добавления на домашний экран

Откройте DevTools → Application → Manifest для проверки.

### 9. Встраиваемый виджет (Embeddable Widget)
Виджет культурного анализа можно встроить на любой внешний сайт или блог без сторонних зависимостей:
```html
<!-- Вставка в HTML страницу -->
<div id="lit-widget" data-theme="dark"></div>
<script src="/widget.js" defer></script>
```
Для интерактивного тестирования откройте: `http://localhost:3000/widget-demo.html`.

### 10. CLI для Cultural QA локализаций (`qa:i18n`) и GitHub Action
Попробуйте сразу на встроенных примерах (работает даже без API-ключей):
```bash
npm run qa:i18n -- examples/locales/ru.json examples/locales/en.json --lang en --min-score 70
```
Или подключите готовый GitHub Action в свой репозиторий (см. [examples/workflows/i18n-qa.yml](examples/workflows/i18n-qa.yml)):
```yaml
- uses: Mohito-s/LostinTranslation/.github/actions/i18n-qa@main
  with:
    source-file: locales/ru.json
    target-file: locales/en.json
    min-score: '70'
    gemini-api-key: ${{ secrets.GEMINI_API_KEY }} # опционально
```

### 11. Подключение как MCP-сервер (Cursor / Claude Desktop / Claude Code / Antigravity)
Запуск stdio MCP-сервера с 5 инструментами (`lit_analyze_nuances`, `lit_compare_translation`, `lit_enhance_prompt`, `lit_optimize_prompt`, `lit_get_cultural_patterns`):
```bash
npm run mcp
```
Для удалённого подключения по **Streamable HTTP** используйте `POST` / `GET /api/integrations/claude/mcp`.

---

## 📁 Структура проекта / Project Structure

```text
server.ts                  — Express-гейтвей (auth, keys, rate limit, OpenAPI, статика, SPA)
scripts/
└── qa-i18n.ts             — CLI-аудит пар JSON-локализаций (npm run qa:i18n)
src/
├── mcp.ts                 — MCP-сервер (5 инструментов, stdio и Streamable HTTP)
├── routes/
│   └── integrations.ts    — Маршруты МультиСимбиоза (/api/integrations/*)
├── lib/
│   ├── config.ts          — Единая Zod-конфигурация приложения (env + дефолты)
│   ├── modelPolicy.ts     — Запрет китайских моделей/хостов во внутреннем роутере
│   ├── providerRouter.ts  — Мульти-провайдерный роутер (Free/Trial/Paid + cooldown)
│   ├── symbiosis.ts       — Адаптеры Claude, Gemini, ChatGPT, Grok, Алисы и DeepSeek
│   ├── geminiClient.ts    — Конфигурация Gemini (live/mock)
│   ├── auth.ts            — PBKDF2-хэширование, HMAC-SHA256 токены (timingSafeEqual)
│   ├── db.ts              — Хранилище: локальный JSON (с ротацией) или PostgreSQL/Supabase
│   ├── analyze.ts         — /api/analyze, /api/compare: поиск культурных потерь
│   ├── enhance.ts         — /api/enhance, /api/optimize-prompt: обогащение + gpt-tokenizer
│   ├── chatProxy.ts       — /v1/chat/completions: универсальный OpenAI-прокси + bypass
│   ├── growth.ts          — Бенчмарки, автогенерация постов и SVG-бейджей (escapeXml)
│   └── rateLimit.ts       — Race-safe лимиты по IP, API-ключам и auth-эндпоинтам
├── components/            — React-компоненты (DemoWidget, ApiDocs, Integrations и др.)
├── openapi.yaml           — OpenAPI спецификация (дополняется в /openapi.json до 3.1.0)
├── App.tsx                — SPA-оболочка
├── main.tsx
└── index.css
docs/
└── AUDIT_REPORT_RU.md     — Подробный отчёт аудита, исследование 63 URL и план (P0–P2)
public/                    — Статические ассеты (widget.js, og-карточки, robots.txt)
docker-compose.yml         — Оркестрация контейнеров (API + PostgreSQL healthcheck)
Dockerfile                 — Мультистейдж сборка (non-root user, HEALTHCHECK)
```

---

## 💾 База данных / Database

- **Локальный режим (по умолчанию):** при отсутствии `DATABASE_URL` сервер создаёт `local_db.json` (`.gitignore`) с ограничением размера логов (`LOCAL_DB_MAX_LOGS=10000`). При первом запуске сидируются демо-ключи, **только если** `SEED_DEMO_KEYS=true`.
- **PostgreSQL / Supabase:** укажите `DATABASE_URL` — сервер сам создаст таблицы `users`, `api_keys`, `usage_logs` и индексы при первом запуске. В `production` молчаливый откат на локальный JSON при сбое БД отключён (`DB_ALLOW_LOCAL_FALLBACK=false`).
- **Примечание по `firestore.rules`:** файл [`firestore.rules`](firestore.rules) имеет статус **DEPRECATED** (исторический артефакт раннего прототипа и не используется сервером; не применяйте эти правила в продакшене).

---

## 📊 Аудит и дорожная карта / Audit & Roadmap

Подробный отчёт комплексного аудита проекта (актуальность целей, исследование болей пользователей по 63 проверяемым URL, оценка совпадения по шкале 1–10, аудит эндпоинтов и безопасности, архитектура роутера API без китайских моделей, спецификации МультиСимбиоза и план развития P0/P1/P2) доступен в [`docs/AUDIT_REPORT_RU.md`](docs/AUDIT_REPORT_RU.md).

---

## 🤝 Разработка и контрибьюция / Contributing

Проект открыт для сообщества! Подробные правила и инструкции по участию описаны в [CONTRIBUTING.md](CONTRIBUTING.md) и [ROADMAP.md](ROADMAP.md). Шаблоны для создания issues находятся в [.github/ISSUE_TEMPLATE/](.github/ISSUE_TEMPLATE/).

---

## ⚖️ Лицензия / License (AGPL-3.0)

Этот проект распространяется под свободной лицензией **GNU Affero General Public License v3.0 (AGPL-3.0)**.

- **SaaS Clause:** если вы запускаете этот проект как сетевой сервис/API, вы обязаны предоставить пользователям доступ к полному исходному коду (включая ваши изменения) под AGPL-3.0.
- **Раскрытие изменений:** любые модификации и производные работы также должны быть открыты под AGPL-3.0.

---

<p align="center" style="color: #64748b; font-size: 12px; margin-top: 50px;">
  Разработано с заботой о культурных смыслах © 2026 LostInTranslation API. Распространяется под лицензией AGPL-3.0.<br>
  Сделано с помощью Google Gemini • Built with Google Gemini
</p>
