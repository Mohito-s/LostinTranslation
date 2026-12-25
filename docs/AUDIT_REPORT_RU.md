# Комплексный технический и продуктовый аудит LostInTranslation API

**Дата аудита:** 25 декабря 2026 г.  
**Репозиторий:** `Mohito-s/LostinTranslation` (`c:\Users\Furianec\Desktop\My github\LostinTranslation`)  
**Версия пакета:** `1.0.0` (лицензия `AGPL-3.0`)  
**Статус верификации после доработок:**
- `npm run check` (`tsc --noEmit && vitest run`): **PASS** — **17 тестовых файлов, 213 тестов** (до аудита: 12 файлов, 98 тестов).
- `npm run qa:i18n -- examples/locales/ru.json examples/locales/en.json --lang en --min-score 70`: **PASS** — 8/8 ключей проверено, средний балл `84/100`.

---

## Оглавление

1. [R1. Актуальность целей и ценностей проекта](#r1-актуальность-целей-и-ценностей-проекта)
2. [R2. Исследование болей пользователей (63 проверяемых URL) и оценка совпадения (1–10)](#r2-исследование-болей-пользователей-63-проверяемых-url-и-оценка-совпадения-110)
3. [R3. Полный аудит кода, захардкоженности, масштабируемости и эндпоинтов](#r3-полный-аудит-кода-захардкоженности-масштабируемости-и-эндпоинтов)
4. [R4. Роутер платных, trial и бесплатных API (исключение китайских моделей)](#r4-роутер-платных-trial-и-бесплатных-api-исключение-китайских-моделей)
5. [R5. МультиСимбиоз эндпоинтов с ведущими ИИ](#r5-мультисимбиоз-эндпоинтов-с-ведущими-ии)
6. [R6. Дополнительные найденные недостатки (безопасность, продукт, эксплуатация) и дорожная карта (P0/P1/P2)](#r6-дополнительные-найденные-недостатки-безопасность-продукт-эксплуатация-и-дорожная-карта-p0p1p2)

---

## R1. Актуальность целей и ценностей проекта

### 1.1. Миссия и позиционирование

Согласно `README.md` и `ROADMAP.md`, **LostInTranslation API (LIT)** решает три связанные инженерные задачи:
1. **Cultural QA (`/api/analyze`, `/api/compare`, `qa:i18n`):** выявление прагматических и культурных «потерь смысла» (модальные частицы, вежливые отказы, литоты/understatement, хеджирование, видовые нюансы), которые дословный машинный перевод (DeepL / Google Translate) и неподготовленные LLM сглаживают или искажают.
2. **Обогащение и сжатие промптов (`/api/enhance`, `/api/optimize-prompt`, `/v1/chat/completions`):** инъекция блока `[Cultural context]` перед вызовом целевой LLM и сжатие кириллических/высококонтекстных промптов в плотный английский для снижения «налога на токенизацию» (`~2.5x–3x` на кириллице в токенайзерах `cl100k_base` / `o200k_base`).
3. **Инструменты для разработчиков:** открытый датасет `data/cultural-patterns.json` (23 паттерна по 8 языкам: `ru`, `ja`, `de`, `es`, `fr`, `en`, `zh`, `ko`), CLI `scripts/qa-i18n.ts`, Composite GitHub Action `.github/actions/i18n-qa`, MCP-сервер `src/mcp.ts`, встраиваемый виджет `public/widget.js` и PWA-песочница.

### 1.2. Разрыв «документация vs реализация» (до аудита vs после доработки M1–M3)

| Аспект | Состояние до аудита | Состояние после доработок (M1–M3) |
|---|---|---|
| **LLM-движок** | Позиционировался как LLM-независимый middleware для GPT-4/Claude/Gemini (`README.md`, `App.tsx`), но `analyze.ts` и `enhance.ts` были жёстко привязаны к `@google/genai` (`gemini-2.5-flash` в `src/lib/geminiClient.ts:5`). | Реализован единый мульти-провайдерный роутер `src/lib/providerRouter.ts` (14 встроенных провайдеров + `LIT_PROVIDERS_JSON`) с приоритетом `free -> trial -> paid -> mock` и жёсткой блокировкой китайских моделей (`src/lib/modelPolicy.ts`). |
| **Mock-фолбэк `/api/enhance`** | `enhance.ts` использовал захардкоженную цепочку `if/else` по 8 строкам вместо открытого датасета `data/cultural-patterns.json`, хотя `README.md` и `ROADMAP.md` опирались на него. | `getMockEnhancement()` в `src/lib/enhance.ts:244-295` полностью переведён на `CULTURAL_PATTERNS` из `src/lib/patterns.ts` (23 кейса). |
| **Авторизация и токены** | `README.md:95-100` называл токен `JWT`, хотя `src/lib/auth.ts:82-88` генерирует компактный HMAC-SHA256 токен `base64("${userId}:${email}:${expiresAt}.${hmacHex}")`. OAuth-симуляция `/api/auth/oauth` была открыта в `production` (без `customEmail` логинила любого в `developer@github.com`). | В `server.ts:279-283` и `src/lib/config.ts:203` `/api/auth/oauth` в `production` закрыт по умолчанию (`ALLOW_DEMO_OAUTH !== 'true'`). Добавлен `checkAuthRateLimit` на `/api/auth/register` и `/api/auth/login`. Терминология токена в `README.md` синхронизирована. |
| **API-ключи и «платный тариф»** | `App.tsx:175` утверждал, что ключ не будет показан повторно, но `db.ts` и `server.ts` возвращали plaintext `k.key`. Форма по умолчанию ставила `tier = 'paid'` (`$5/мес`), а `POST /api/keys` бесплатно выдавал `paid`-ключи любому пользователю. | В `src/lib/db.ts:74-85` добавлено маскированное поле `maskedKey` (при сохранении `k.key` для обратной совместимости UI-копирования), в `App.tsx:436` дефолт сменён на `'free'`, а в `server.ts:834-839` self-serve создание `paid`-ключей в `production` блокируется с `403` (`ALLOW_SELF_SERVE_PAID_KEYS=false`). |
| **Версионирование** | `package.json`, `openapi.yaml`, `mcp.ts` указывали `1.0.0`, а шапка UI `App.tsx` выводила `v2.0 PROD`. | Синхронизировано на `v1.0.0` (`src/App.tsx:750`). |
| **Legacy Firestore** | `firestore.rules` не использовался сервером (PostgreSQL / `local_db.json`), содержал устаревший список эндпоинтов (`analyze \| enhance`) и открытый `allow list: if true`. | Файл сохранён для исторических ссылок, но явно помечен заголовком `DEPRECATED` (`firestore.rules:1-3`) и отражён в `README.md`. |
| **Совместимость с ведущими ИИ** | Был только базовый OpenAI proxy `/v1/chat/completions` и stdio MCP с 3 инструментами. | Добавлен слой **МультиСимбиоз** (`src/lib/symbiosis.ts`, `src/routes/integrations.ts`): 5 MCP-инструментов (stdio + Streamable HTTP), адаптеры Claude, Gemini, ChatGPT (OpenAPI `3.1.0` + `/v1/models`), Grok, Яндекс Алисы и DeepSeek client middleware. |

### 1.3. Вердикт по актуальности целей и ценностей

**Цели и ценности LostInTranslation API в 2026 году полностью актуальны и даже обострились по сравнению с моментом старта проекта:**
- Базовые NMT-движки (DeepL, Google Translate) по-прежнему теряют скрытые отказы и модальность (`Avg Score` на наших культурных кейсах `30–50/100` в `src/lib/growth.ts:45-87`), а их API стоят `$20–$25` за 1M символов.
- Массовый переход команд на локализацию через LLM породил новую волну производственных сбоев: сломанные JSON/ICU-плейсхолдеры, «AI slop», неконтролируемые расходы на кириллические токены (`2x–5x`, а на отдельных языках до `17x`), а также утечки иероглифов и `<think>`-тегов при использовании дешёвых китайских весов.
- В то же время до аудита проект решал лишь часть собственной миссии (только Gemini, без роутера, без защиты от китайских моделей, без современных протоколов MCP HTTP / OpenAPI 3.1 / Gemini Function Declarations). После доработок M1–M3 код приведён в соответствие с заявленной концепцией «универсального лингвистического шлюза».

---

## R2. Исследование болей пользователей (63 проверяемых URL) и оценка совпадения (1–10)

### 2.1. Методика и 6 главных кластеров пользовательских болей

В ходе исследования изучены обсуждения разработчиков, локализаторов, инди-основателей и команд эксплуатации на Reddit, GitHub Issues, Hacker News, Stack Exchange, Dev.to, Habr, VC.ru, Medium, Substack, форумах OpenAI, Google AI, Crowdin и LibreTranslate. Каждый URL проверен через поиск и разрешён до канонического адреса.

Выделены **6 системных кластеров болей**:
1. **Разрушение структуры i18n JSON, ICU MessageFormat и плейсхолдеров:** LLM переводят имена ключей JSON, искажают `{{count}}` / `%@` / `%1$d`, ломают вложенные скобки `{count, plural, ...}` и вставляют неэкранированные кавычки/Markdown-ограждения, вызывая `JSONDecodeError` и падение CI/CD.
2. **Дефицит контекста и буквальный «AI slop»:** короткие UI-строки (`"Save"`, `"Home"`, `"Fire"`, `"COD"`) без метаданных экрана переводятся неверно, расширяются на 20–40% (ломая вёрстку кнопок на немецком и русском) и вызывают негатив пользователей в играх и SaaS.
3. **«Налог на токенизацию» и деградация рассуждений на неанглийских промптах:** кириллица, арабский, индийские и азиатские языки тратят в **2x–5x** (а в отдельных скриптах до **17x**) больше токенов; при этом промптинг не на английском ухудшает точность RAG/инструментов, а повторение глоссариев и CoT-токенов раздувает счёт (output-токены стоят в 3–5 раз дороже input).
4. **Дрейф тональности/регистра и несоблюдение глоссариев:** без фиксации регистра (*Вы/ты*, *Sie/du*) и глоссария «не переводить» LLM меняют стиль между батчами и искажают названия брендов/терминов.
5. **Стоимость классических TMS и NMT API:** инди-разработчики и SMB отвергают подписки TMS по `$50–$200/мес` и тарифы DeepL/Google (`$20–$25` за 1M символов) ради LLM-пайплайнов (на 80–97% дешевле), но вынуждены писать собственные хрупкие обёртки для валидации и ретраев при `429`.
6. **Артефакты китайских LLM (CJK-утечки, поломка морфологии, `<think>`-теги):** разработчики на Qwen и DeepSeek массово сталкиваются со случайными китайскими иероглифами (`毛`, `风能`) в русском/европейском тексте и JSON (подтверждённый баг вероятностей `lm_head`), потерей падежей/родов в русском, спонтанным переключением языка посреди ответа и утечкой блоков `<think>...</think>`.

### 2.2. Полный каталог проверяемых источников (63 URL)

#### A. Сообщества Reddit (20 URL)

| № | Площадка | Точный проверяемый URL | Выявленная боль пользователя | Релевантность для LostInTranslation API |
|---|---|---|---|---|
| 1 | Reddit (`r/reactnative`) | https://www.reddit.com/r/reactnative/comments/1u6hqqq/i_got_tired_of_maintaining_json_translation_files/ | Поддержка вложенных JSON-файлов локализации, схлопывание объектов, перевод ключей и поломка `{{var}}` / `%@` со стороны LLM. | **i18n QA и шлюз:** потребность в tree-preserving извлечении строк и проверке плейсхолдеров. |
| 2 | Reddit (`r/LocalLLaMA`) | https://www.reddit.com/r/LocalLLaMA/comments/1lklzav/tips_that_might_help_you_using_your_llm_to_do/ | Сырые LLM ошибаются на идиомах, дают дословный перевод и теряют стабильность тона без few-shot примеров и доменных глоссариев. | **Cultural Nuance & `/api/enhance`:** инъекция культурных правил и ограничений регистра. |
| 3 | Reddit (`r/iOSProgramming`) | https://www.reddit.com/r/iOSProgramming/comments/1x6iz92/how_i_localize_string_catalogs_with_an_llm/ | Локализация `.xcstrings` падает из-за искажения `%@` / `%1$d`, нехватки контекста у коротких лейблов и ошибок в славянских плюралях (`one/few/many/other`). | **i18n QA Engine:** проверка плейсхолдеров и прагматический разбор коротких фраз. |
| 4 | Reddit (`r/nextjs`) | https://www.reddit.com/r/nextjs/comments/17vglvi/how_do_i_add_internationalization_for_20/ | Масштабирование Next.js на 20+ языков ломается из-за рассинхронизации ключей и разрывов предложений в языках с порядком слов SOV vs SVO. | **Обогащение промптов и роутер:** учёт порядка слов и дешёвая маршрутизация по провайдерам. |
| 5 | Reddit (`r/reactjs`) | https://www.reddit.com/r/reactjs/comments/1km8zz2/automate_your_i18n_json_translations_with_this/ | Разработчикам приходится писать хрупкие CI/CD-скрипты для синхронизации `en.json` без повторного перевода неизменённых ключей и брендов. | **CI/CD (`qa:i18n`, GitHub Action) + кэш:** контроль качества в PR и кэширование. |
| 6 | Reddit (`r/gamedev`) | https://www.reddit.com/r/gamedev/comments/1bwc0zr/what_is_your_opinion_on_using_things_like_deepl/ | DeepL проваливает игровой сленг, идиомы и лор, а человеческие агентства по `$0.10–$0.20`/слово недоступны инди-студиям. | **Анализ нюансов (`/api/analyze`):** отлов идиом и сленга до публикации. |
| 7 | Reddit (`r/ClaudeAI`) | https://www.reddit.com/r/ClaudeAI/comments/1gvpvuz/which_model_is_best_for_language_translations_or/ | Сравнение Claude, ChatGPT и DeepL: DeepL деревянный, ChatGPT переукрашает и уходит от смысла, Claude лучше в художественном стиле при верном промпте. | **Роутер API (R4):** выбор оптимального некитайского провайдера (Claude/Gemini/OpenAI). |
| 8 | Reddit (`r/russian`) | https://www.reddit.com/r/russian/comments/1wpmbz8/is_there_any_good_english_to_russian_and_russian/ | Перевод EN↔RU часто даёт неестественные кальки и теряет стилистический регистр и идиомы. | **Cultural QA для русского:** сохранение естественного синтаксиса, *Вы/ты* и модальных частиц. |
| 9 | Reddit (`r/ChatGPT`) | https://www.reddit.com/r/ChatGPT/comments/1h3bkjb/how_accurate_is_chatgpt_for_translating/ | Без спец-промпта ChatGPT пишет грамматически верно, но так, как носители не говорят, и неверно трактует региональный сленг. | **Обогащение промптов:** добавление целевых культурных директив перед генерацией. |
| 10 | Reddit (`r/ClaudeAI`) | https://www.reddit.com/r/ClaudeAI/comments/1g0k3t6/language_to_be_use_in_prompts_does_it_change_the/ | Заметный разрыв качества при промптинге на родном языке против английского из-за англоцентричного претрейна и RLHF. | **`/api/optimize-prompt` и `/v1/chat/completions`:** сжатие в плотный английский с сохранением смысла. |
| 11 | Reddit (`r/SideProject`) | https://www.reddit.com/r/SideProject/comments/1oxqlyq/built_a_tool_to_fix_the_why_did_my_placeholders/ | Регулярные падения UI в проде из-за того, что LLM переводят или портят имена плейсхолдеров в JSON. | **Валидация плейсхолдеров:** проверка паритета `{{var}}`, `{var}`, `%s`. |
| 12 | Reddit (`r/SaaS`) | https://www.reddit.com/r/SaaS/comments/1s4euyy/stop_paying_50mo_for_i18n_saas_just_to_translate/ | Фаундеры не хотят платить `$50–$200/мес` за TMS ради десятка строк, но самописные скрипты не умеют проверять контекст. | **Лёгкий API-шлюз + GitHub Action:** замена тяжёлого TMS без потери QA. |
| 13 | Reddit (`r/LocalLLaMA`) | https://www.reddit.com/r/LocalLLaMA/comments/1jfh1d7/llms_are_800x_cheaper_for_translation_than_deepl/ | DeepL (`$25/1M` симв.) и Google (`$20/1M` симв.) дороги на объёмах по сравнению с лёгкими LLM (Gemini Flash и др.). | **Роутер `free_first` (R4):** маршрутизация на бесплатные/дешёвые некитайские модели. |
| 14 | Reddit (`r/machinetranslation`) | https://www.reddit.com/r/machinetranslation/comments/1mw2gl5/heads_up_on_deepl_api_our_review_of_translation/ | DeepL API ошибается в узком жаргоне (бухгалтерия и др.), жёстких глоссариях и неевропейских языках. | **Гибрид NMT + LLM:** использование DeepL лишь как опционального baseline в роутере. |
| 15 | Reddit (`r/LanguageTechnology`) | https://www.reddit.com/r/LanguageTechnology/comments/1jtd5wr/what_is_the_best_llm_for_translation/ | Далёкие языковые пары (EN↔VI, TH, AR) проваливаются в single-shot без двухэтапного пайплайна «перевод → критика». | **Двухэтапный Cultural QA (`/api/compare`):** аудит перевода после генерации. |
| 16 | Reddit (`r/webdev`) | https://www.reddit.com/r/webdev/comments/1lvwuaj/whats_the_best_ai_tool_to_translate_a_website/ | Непрерывная локализация страдает от сдвига i18n-ключей, конфликтов веток и отсутствия UI-контекста. | **Stateless API + `qa:i18n`:** проверка в пайплайне без привязки к тяжёлому TMS. |
| 17 | Reddit (`r/gamedev`) | https://www.reddit.com/r/gamedev/comments/1wvn921/game_companies_need_to_stop_using_ai_to_translate/ | Жёсткий хейт игроков за непроверенный «AI slop» без юмора, подтекста и живого диалогового регистра. | **Флагирование потерь смысла:** подсветка проблемных реплик до релиза. |
| 18 | Reddit (`r/Qwen_AI`) | https://www.reddit.com/r/Qwen_AI/comments/1ydgqw3/qwen38_27b_qwen4_35b_glitches_in_nonenglish/ | Модели Qwen вставляют случайные китайские иероглифы, мешают английские слова в русский и ломают падежи/времена. | **Политика исключения китайских моделей (R4):** прямое эмпирическое основание для `modelPolicy.ts`. |
| 19 | Reddit (`r/DeepSeek`) | https://www.reddit.com/r/DeepSeek/comments/1yp4mah/is_anyone_elses_deepseek_v41_flash_1214_starting/ | Варианты DeepSeek спонтанно переключаются на другой язык посреди ответа и допускают утечку чужих скриптов даже при строгом system prompt. | **R4 + R5:** исключён из внутреннего роутера, но поддержан внешний scrubber `/api/integrations/deepseek/middleware`. |
| 20 | Reddit (`r/TranslationStudies`) | https://www.reddit.com/r/TranslationStudies/comments/1uvavnv/why_is_the_state_of_commercial_llm_translator/ | Скрытые галлюцинации и тонкие ошибки контекста делают пост-редактирование ИИ-черновиков тяжелее перевода с нуля. | **Скоринг 0–100 и Severity:** раннее выявление критичных смысловых сдвигов. |

#### B. GitHub Issues и Open-Source локализация (11 URL)

| № | Площадка | Точный проверяемый URL | Выявленная боль пользователя | Релевантность для LostInTranslation API |
|---|---|---|---|---|
| 21 | GitHub (`WeblateOrg/weblate`) | https://github.com/WeblateOrg/weblate/issues/23330 | Валидация LLM ложно бракует переводы (`Mismatching assistant reply`), когда грамматика целевого языка меняет порядок тегов/плейсхолдеров. | **Проверка паритета плейсхолдеров (по наличию, а не позиции):** реализовано в `symbiosis.ts`. |
| 22 | GitHub (`WeblateOrg/weblate`) | https://github.com/WeblateOrg/weblate/issues/23266 | Импорт TBX-глоссариев с терминами только на исходном языке вызывает баги блокировки в целевых локалях. | **Потребность в простом JSON-глоссарии:** целевой пункт дорожной карты P1. |
| 23 | GitHub (`lingui/js-lingui`) | https://github.com/lingui/js-lingui/issues/2756 | LLM портят вложенные скобки ICU MessageFormat и плюрали (`{count, plural, ...}`). | **ICU/плейсхолдер QA:** необходимость строгой валидации синтаксиса в batch i18n (P0). |
| 24 | GitHub (`lokalise/i18n-ally`) | https://github.com/lokalise/i18n-ally/issues/1376 | BYOK-интеграции OpenAI/DeepL в IDE регулярно падают из-за `429` rate limit и несовпадения endpoint/ключей. | **Мульти-провайдерный роутер (R4):** автоматический failover + cooldown при `429`/`5xx`. |
| 25 | GitHub (`crowdin/github-action`) | https://github.com/crowdin/github-action/issues/83 | Гонки в CI/CD и конфликты веток, когда вебхуки внешнего TMS пушат PR параллельно с коммитами разработчиков. | **Stateless проверка в PR (`.github/actions/i18n-qa`):** проверяет файлы в текущем PR без встречных коммитов. |
| 26 | GitHub (`QwenLM/Qwen4`) | https://github.com/QwenLM/Qwen4/issues/15 | Подтверждённые всплески вероятностей `lm_head` выбрасывают CJK-токены (`毛`, `风能`) в некитайский JSON и tool-calls; промптингом не лечится. | **Запрет китайских моделей (R4):** доказательство архитектурной природы дефекта в китайских весах. |
| 27 | GitHub (`langchain-ai/langchain`) | https://github.com/langchain-ai/langchain/issues/15872 | Неэкранированные кавычки, переносы строк и управляющие символы внутри переведённых строк вызывают `JSONDecodeError`. | **`safeJsonParse()` в `providerRouter.ts:82-123`:** очистка markdown-ограждений и ремонт JSON. |
| 28 | GitHub (`langchain-ai/langchainjs`) | https://github.com/langchain-ai/langchainjs/issues/7752 | `with_structured_output` падает (`Field required`) из-за дрейфа схемы на мультиязычном тексте. | **Схемы и фолбэк в роутере:** валидация объекта + резервный переход на следующий провайдер. |
| 29 | GitHub (`Shipi18n/shipi18n`) | https://github.com/Shipi18n/shipi18n | В прод уходят сломанные интерфейсы из-за пропавших плейсхолдеров, схлопнутых плюралей и потерянных ключей. | **CLI `qa:i18n` + `--min-score`:** блокировка регрессий качества до слияния PR. |
| 30 | GitHub (`tiagogcastro/ai-i18n-translate`) | https://github.com/tiagogcastro/ai-i18n-translate | Сырой вывод LLM страдает от несбалансированных скобок и сломанных переменных интерполяции; каждая команда пишет свои костыли. | **Единый middleware-шлюз:** стандартизированные контракты и ретраи. |
| 31 | GitHub (`leolabs/json-autotranslate`) | https://github.com/leolabs/json-autotranslate | Движки MT/LLM портят ICU `{name}`, i18next `{{name}}` и `sprintf` `%s`, если их предварительно не замаскировать. | **План P0:** добавить pre/post-маскирование переменных в batch i18n endpoint. |

#### C. Обсуждения на Hacker News (6 URL)

| № | Площадка | Точный проверяемый URL | Выявленная боль пользователя | Релевантность для LostInTranslation API |
|---|---|---|---|---|
| 32 | Hacker News | https://news.ycombinator.com/item?id=44383815 | NMT даёт жёсткий/дословный текст, а LLM рискуют галлюцинациями или канцеляритом неверного регистра вежливости. | **Cultural QA:** баланс между буквальностью NMT и естественностью LLM. |
| 33 | Hacker News | https://news.ycombinator.com/item?id=47134280 | LLM ошибаются на коротких UI-строках без контекста экрана, шутках и разговорных идиомах без метаданных. | **Обогащение промптов:** передача контекстного блока перед генерацией. |
| 34 | Hacker News | https://news.ycombinator.com/item?id=46206849 | NMT выдаёт «грамматический салат» на неоднозначных фразах, а LLM могут додумывать смысл; нужна проверка. | **Адаптивный пайплайн:** перевод + верификация через `/api/compare`. |
| 35 | Hacker News | https://news.ycombinator.com/item?id=45833898 | Reasoning-модели помогают осмыслить перевод, но без точных инструкций всё равно требуют ручных итераций по тону и роду. | **`/api/enhance`:** формализация тона и прагматики в первом же запросе. |
| 36 | Hacker News | https://news.ycombinator.com/item?id=35329635 | На далёких парах (EN↔JA/славянские) виден огромный провал NMT по сравнению с контекстными LLM. | **Фокус LIT:** именно эти языковые пары (RU, JA, DE, ES, FR) покрыты в `cultural-patterns.json`. |
| 37 | Hacker News | https://news.ycombinator.com/item?id=46752593 | Инди-разработчики считают i18n узким горлышком; маркетинг и юридические тексты проваливаются без культурной адаптации. | **Доступный шлюз:** `free_first` роутер снижает порог входа для небольших команд. |

#### D. Stack Exchange и Dev.to (6 URL)

| № | Площадка | Точный проверяемый URL | Выявленная боль пользователя | Релевантность для LostInTranslation API |
|---|---|---|---|---|
| 38 | Stack Exchange (GenAI) | https://genai.stackexchange.com/questions/202/how-to-generate-structured-data-like-json-with-llm-models | LLM часто нарушают строгий JSON или оборачивают его в Markdown, когда одновременно решают сложную текстовую задачу. | **Роутер JSON-режима:** нативный `responseSchema` (Gemini) + `json_object` + `safeJsonParse` fallback. |
| 39 | Dev.to | https://dev.to/lovestaco/how-i-repaired-hallucinated-jsons-from-llms-while-building-liveapi-8d3 | Обрезанные ответы, висячие запятые и галлюцинации синтаксиса JSON роняют автоматизацию без слоя восстановления. | **Авто-ремонт JSON и failover:** очистка trailing commas в `safeJsonParse` и переключение провайдера. |
| 40 | Dev.to | https://dev.to/babelize/how-to-translate-json-files-for-i18n-without-breaking-them-3md6 | Наивный перевод JSON ломает вложенность, переставляет/переводит ключи и портит плюральные формы CLDR. | **`flattenTranslations` в `qa-i18n.ts`:** обход дерева ключей; нужно расширить до генерации переведённого JSON (P0). |
| 41 | Dev.to | https://dev.to/aypineau/automate-your-json-translations-for-i18next-next-intl-vue-i18n-138i | У `i18next`, `next-intl` и `vue-i18n` разные форматы интерполяции и плюрализации, которые путают LLM. | **План P0:** пресеты валидации под популярные i18n-фреймворки. |
| 42 | Dev.to | https://dev.to/10coding/i-dumped-semantic-i18n-keys-now-the-source-text-itself-is-the-key-and-llms-do-the-rest-i04 | Разработчики отказываются от именования ключей, но им по-прежнему нужны строгий JSON и кэш без «воды» от модели. | **Кэш в `enhance.ts` + чистый REST/MCP:** быстрые ответы без лишней болтовни модели. |
| 43 | Dev.to | https://dev.to/cloudx/automate-multilingual-translations-in-frontends-with-openai-17j7 | Фронтенд-команды снова и снова пишут кастомные обёртки вокруг OpenAI для чанкинга JSON и защиты переменных. | **Drop-in `/v1/chat/completions`:** замена самописных обёрток стандартным OpenAI SDK. |

#### E. Habr и VC.ru — русскоязычное инженерное и продуктовое сообщество (6 URL)

| № | Площадка | Точный проверяемый URL | Выявленная боль пользователя | Релевантность для LostInTranslation API |
|---|---|---|---|---|
| 44 | Habr | https://habr.com/ru/articles/1032610/ | **Налог на токенизацию кириллицы:** русские слова тратят в 2–4 раза больше токенов, чем английские, увеличивая цену и замедляя инференс. | **Ядро LIT (`/api/optimize-prompt`, `gpt-tokenizer`):** перевод в плотный английский с измеримой экономией токенов. |
| 45 | Habr (Yadro) | https://habr.com/ru/companies/yadro/articles/1101700/ | Корпоративные и privacy-чувствительные команды переходят на self-hosted Weblate + Ollama из-за локализации данных и стоимости API. | **Поддержка локальной `ollama` в роутере (R4):** работа без отправки данных в облако (на некитайских весах). |
| 46 | Habr | https://habr.com/ru/articles/951416/ | Машинный перевод системных промптов ухудшает следование инструкциям; англоязычный инструктаж работает заметно точнее. | **Архитектура Token Saver:** инструкции на точном английском + директива языка ответа. |
| 47 | VC.ru | https://vc.ru/provod/2962635-neyroseti-dlya-perevoda-kak-vybrat-llm-i-podklyuchit-api | Команды затрудняются с выбором между ChatGPT, Claude и DeepSeek из-за ошибок в родах/падежах русского языка и дрейфа терминов. | **Мульти-роутер + DeepSeek Guard (R4/R5):** выбор лучших некитайских моделей и аудит внешних ответов. |
| 48 | VC.ru | https://vc.ru/ai/2300853-perevod-igr-s-pomoshchyu-ai-i-n8n-dlya-indi-razrabotki | Перевод изолированных строк путает омонимы (`"Fire"` = огонь / стрелять; `"Rose"` = цветок / имя), приходится городить 2-этапные пайплайны в n8n. | **Встроенный 2-этапный шлюз:** автоматическое обогащение контекстом в одном API. |
| 49 | VC.ru | https://vc.ru/life/2757817-kak-ya-ne-uspel-zapustit-produkt-iz-za-ai-agentov-i-lokalizacii | Ручной copy-paste на 10–20 языков, сломанные теги XML/JSON, пропавшие `\n` и длинные переводы кнопок, ломающие мобильную вёрстку. | **План P0/P1:** проверка переносов `\n`/тегов и бюджета длины UI-строк. |

#### F. Medium, Substack и инженерные блоги (6 URL)

| № | Площадка | Точный проверяемый URL | Выявленная боль пользователя | Релевантность для LostInTranslation API |
|---|---|---|---|---|
| 50 | Medium | https://medium.com/@programmerraja/how-your-llm-costs-5x-more-if-you-dont-speak-english-e65912a870e0 | Пользователи неанглийских языков переплачивают до **5x** за токены при идентичных по смыслу запросах. | **`optimizePrompt` + `free_first` роутер:** двойное снижение стоимости (сжатие + бесплатные квоты). |
| 51 | Medium | https://kubie.medium.com/stop-prompting-in-your-native-language-if-its-not-english-here-s-why-it-s-costing-you-9a927a2e408d | Промптинг на родном языке создаёт «эхо-камеру» в RAG/поиске (пропуск англоязычной документации) и раздувает токены. | **МультиСимбиоз Pre-Prompt:** сжатие и перевод пользовательского запроса в точный английский для агентов. |
| 52 | Substack | https://juliadiez.substack.com/p/building-globally-a-practical-i18n | Конкатенация строк (`"Welcome " + name`) ломает падежи, род и порядок слов; ошибки форматов дат и валют. | **Линтер анти-паттернов i18n:** выявление смысловых и грамматических разрывов при локализации. |
| 53 | Locize Blog | https://www.locize.com/blog/diy-localization-trap-ai-json | Самописные AI-скрипты для JSON плодят Git-конфликты, не имеют памяти переводов (TM) и теряют тон от релиза к релизу. | **Кэширование и единый профиль тона:** стабилизация повторяющихся запросов. |
| 54 | SimpleLocalize | https://simplelocalize.io/blog/posts/ai-machine-translation-cost-comparison/ | Output-токены в 3–5 раз дороже input, повтор больших глоссариев раздувает запросы, а reasoning-модели сжигают скрытые CoT-токены. | **Экономия токенов:** отказ от избыточных CoT и компактный `[Cultural context]` блок. |
| 55 | Technical Blog | https://www.leoniemonigatti.com/blog/openai-cost-for-non-english.html | Количественный разбор дисбаланса `cl100k_base` / `o200k_base` по стоимости и задержке для нелатинских алфавитов. | **Честная телеметрия `gpt-tokenizer`:** точный расчёт экономии для Claude и GPT (`countTokens`). |

#### G. Форумы вендоров ИИ и блоги индустрии TMS (8 URL)

| № | Площадка | Точный проверяемый URL | Выявленная боль пользователя | Релевантность для LostInTranslation API |
|---|---|---|---|---|
| 56 | OpenAI Community | https://community.openai.com/t/improving-translation-prompt/1125335 | Разработчики не могут добиться естественного тона и терминологии без ручного составления гигантских system prompts. | **`/api/enhance`:** динамическая генерация кратких культурных директив. |
| 57 | OpenAI Community | https://community.openai.com/t/what-do-you-think-about-my-translation-prompt/1136728 | Промпт-инжиниринг методом проб и ошибок, чтобы GPT не трогал ключи JSON и переменные `{{name}}` / `%s`. | **Стандартизированные промпты LIT:** снятие ручной рутины подбора инструкций. |
| 58 | Google AI Forum | https://discuss.ai.google.dev/t/request-for-multi-language-reasoning-support-in-gemini-collaboration-efficiency-and-cost-optimization-perspective/96209 | Внутренние рассуждения Gemini часто сваливаются в английский вопреки запросу, ухудшая мультиязычную работу и стоимость. | **Отделение внутреннего шага:** рассуждения/сжатие внутри, чистый целевой язык на выходе. |
| 59 | Google AI Forum | https://discuss.ai.google.dev/t/bug-in-autoappended-instruction-in-system-prompt-when-using-structured-output/139638 | Автодобавляемые инструкции Structured Output («не генерируй управляющие токены») конфликтуют с переносами строк и форматированием текста. | **Гибкий `safeJsonParse` + разделение задач:** перевод/очистка не ломаются о строгий режим. |
| 60 | Crowdin Community | https://community.crowdin.com/t/ai-hallucinated-translations-polluting-translated-content/16555 | Галлюцинированные переводы, болтовня («Конечно, вот перевод:») и обрывки промптов (`},{`) загрязняют продовые локали. | **Санитайзер и Cultural QA:** отлов мусора и мета-комментариев до выката. |
| 61 | LibreTranslate Forum | https://community.libretranslate.com/t/translate-documents-locally-llms-vs-libretranslate-measured/2418 | LibreTranslate портит Markdown/HTML и слаб на редких парах, а неконтролируемые LLM дают задержки и дрейф. | **Гибридный шлюз:** управляемая задержка (`LIT_LLM_TIMEOUT_MS`) и контроль качества. |
| 62 | Crowdin Blog | https://crowdin.com/blog/crowdin-agentic-ai-how-to-master-context-tone-and-text-lengths | Деконтекстуализированные ключи (`"Home"`, `"COD"` — рыба или наложенный платёж), дрейф бренда и лимиты длины кнопок требуют агентного QA. | **Архитектура Agentic QA:** анализ + сравнение + рекомендация альтернативы в одном API. |
| 63 | Lokalise Blog | https://lokalise.com/blog/how-to-give-ai-translation-tools-more-context/ | Без передачи метаданных интерфейса (тип элемента, лимит символов, скриншот/описание) любая модель ошибается в омонимах. | **План P1:** добавить опциональные поля `ui_context` и `max_chars` в `/api/analyze`, `/api/compare`, `/api/enhance`. |

*(Дополнительно в исследовании `market_and_api_research.md` подтверждены ещё 7 корреспондирующих источников: `https://aiweekly.co/alerts/study-ai-prompts-cost-up-to-17x-more-in-non-english-languages`, `https://builder.aws.com/content/3BfRX8ILgQnT0aO1vmYWvgVCHKT/the-irony-of-language-models-that-dont-speak-your-language`, `https://multilingual.ai/knowledge/the-real-cost-of-ai-localization`, `https://lingo.dev/en/benchmarks/llm-translation-cost-edition-1`, `https://www.reddit.com/r/cursor/comments/1kz3tgs/prompting_your_own_language_results_better_than/`, `https://community.openai.com/t/translation-prompting-website-text-snippets/1059060`, `https://github.com/immersive-translate/prompts`.)*

### 2.3. Оценка совпадения проекта с болями пользователей (шкала 1–10)

| Критерий совпадения с болями рынка | До аудита | После доработок (M1–M3) | Обоснование оценки |
|---|---|---|---|
| **1. Культурная прагматика и отлов «AI slop»** | **7.5 / 10** | **8.0 / 10** | Сильное ядро (`/api/analyze`, `/api/compare`, 23 паттерна в `cultural-patterns.json`, `qa:i18n`, GitHub Action). После доработки `enhance.ts` тоже использует датасет в mock-режиме. |
| **2. Экономия токенов на кириллице и нелатинских языках** | **7.0 / 10** | **8.0 / 10** | `/api/optimize-prompt` + `/v1/chat/completions` + реальный `gpt-tokenizer` + умный bypass (`below_min_length`, `code_or_json`, `already_latin`). Убрана жёсткая привязка языка ответа к `'Russian'`, исправлен провайдер-зависимый ключ кэша. |
| **3. Отказоустойчивый мульти-провайдерный доступ и защита от китайских LLM** | **2.5 / 10** | **8.5 / 10** | До аудита — только 1 провайдер (Gemini) и 1 `UPSTREAM_BASE_URL`. Сейчас — 14 провайдеров + `LIT_PROVIDERS_JSON`, `free_first`/`paid_first`/`round_robin`, cooldown на `429`/`5xx`, жёсткий запрет китайских моделей (`modelPolicy.ts`) и post-аудит DeepSeek (`<think>` + CJK). |
| **4. Защита структуры i18n JSON, плейсхолдеров и ICU** | **4.0 / 10** | **5.5 / 10** | Есть проверка паритета плейсхолдеров в `/api/integrations/deepseek/middleware` (`mode: "post"`) и чтение вложенных JSON в `qa:i18n`, **но** до сих пор нет готового HTTP endpoint для batch-перевода JSON-файлов с авто-маскированием `{{var}}` / ICU-AST и сохранением дерева ключей. |
| **5. Глоссарии, регистр и UI-контекст (`max_chars`, `component`)** | **4.5 / 10** | **5.0 / 10** | Есть культурные рекомендации, но нет формального параметра `glossary` («do-not-translate» / термины) и бюджетного ограничения длины UI-кнопки в `/api/analyze` и `/api/compare`. |
| **6. Экосистема, протоколы ИИ (МультиСимбиоз) и безопасность продакшена** | **4.5 / 10** | **8.5 / 10** | До аудита: 3 stdio MCP-инструмента и дыры в OAuth/XSS/rate-limit. Сейчас: Claude MCP (stdio + Streamable HTTP, 5 инструментов), Gemini, ChatGPT OpenAPI 3.1.0, Grok, Алиса, DeepSeek Guard, устранены XSS, баги Postgres и гонки rate-limit. |
| **ИТОГОВАЯ ОЦЕНКА (средневзвешенная)** | **5.5 / 10** | **7.5 / 10** | — |

**Вывод по оценке:**  
- **До аудита — 5.5 / 10:** продукт точно попадал в боли кластеров №2 (прагматика) и №3 (токенизация кириллицы), но проигрывал из-за монополии Gemini, отсутствия защиты от китайских моделей, уязвимостей безопасности и неполного покрытия i18n-пайплайнов.  
- **После доработок M1–M3 — 7.5 / 10:** проект вырос в зрелый, безопасный, мульти-провайдерный шлюз с лучшим в классе симбиозом с 6 ИИ-платформами и защитой от CJK/`<think>` артефактов. Главные причины, почему оценка ещё не `9–10/10`: отсутствие **tree-preserving batch i18n JSON-переводчика с маскированием плейсхолдеров/ICU**, отсутствие **динамического глоссария и UI-метаданных** (`max_chars`, `component`), а также использование **in-memory/single-node** rate-limit и кэша вместо Redis для мульти-инстанс кластера.

---

## R3. Полный аудит кода, захардкоженности, масштабируемости и эндпоинтов

### 3.1. Полный реестр всех эндпоинтов (HTTP + MCP)

#### A. Основные маршруты шлюза (`server.ts` и `src/openapi.yaml`)

| № | Метод и путь | Расположение | Авторизация и Rate Limit | Что исправлено в рамках аудита (M1–M3) |
|---|---|---|---|---|
| 1 | `GET /api/health` | `server.ts:151-162` | Нет | Добавлено поле `router` (`getRouterHealthSummary()`) со стратегией, числом активных/заблокированных провайдеров и состоянием cooldown. |
| 2 | `GET /api/patterns` | `server.ts:165-174` | Нет | Без изменений контракта; поддерживается фильтрация `?lang=` и `?category=`. |
| 3 | `POST /api/auth/register` | `server.ts:181-225` | `checkAuthRateLimit` | Добавлена защита `checkAuthRateLimit(ip)` от спама и CPU-DoS через PBKDF2; добавлено в `src/openapi.yaml`. |
| 4 | `POST /api/auth/login` | `server.ts:228-274` | `checkAuthRateLimit` | Добавлена защита `checkAuthRateLimit(ip)` от brute-force; добавлено в `src/openapi.yaml`. |
| 5 | `POST /api/auth/oauth` | `server.ts:277-317` | Dev/Test only | **Критично исправлено:** в `production` при `ALLOW_DEMO_OAUTH !== 'true'` возвращает `403` (ранее позволял любому войти под `developer@github.com`). |
| 6 | `GET /api/auth/me` | `server.ts:320-322` | `requireAuth` | Добавлено в `src/openapi.yaml` (`operationId: getAuthMe`). |
| 7 | `POST /api/analyze` | `server.ts:339-408` | `optionalAuth` + опц. API key + `checkRateLimit` | Добавлена проверка `maxTextChars` (`400`), переведено на `providerRouter.ts`, добавлены заголовки `X-LIT-Provider`, `X-LIT-Model`, `X-LIT-Provider-Tier`. |
| 8 | `POST /api/compare` | `server.ts:411-483` | `optionalAuth` + опц. API key + `checkRateLimit` | Добавлена проверка `maxTextChars`, таймаут `LIT_LLM_TIMEOUT_MS`, переведено на `providerRouter.ts` + заголовки провайдера. |
| 9 | `POST /api/enhance` | `server.ts:486-564` | `optionalAuth` + **обязат.** API key + `checkRateLimit` | Добавлена проверка `maxTextChars`, mock переведён на `CULTURAL_PATTERNS`, исправлено сохранение `ipAddress` в Postgres. |
| 10 | `POST /api/optimize-prompt` | `server.ts:567-636` | `optionalAuth` + опц. API key + `checkRateLimit` | **Исправлен обход лимита:** `addUsageLog` теперь вызывается и для анонимных IP-клиентов (`apiKey: 'free', ipAddress: ip`). Ключ кэша учитывает активный роут и язык ответа. |
| 11 | `POST /v1/chat/completions` | `server.ts:639-813` | `optionalAuth` + опц. API key + `checkRateLimit` | **Исправлено 4 бага:** (1) запись анонимного `ipAddress` в `usage_logs`; (2) корректный корневой `servers: [{ url: '/' }]` в `openapi.yaml` вместо `/api`; (3) убрана утечка `error.message` в ответе `500`; (4) отмена SSE reader при `req.on('close')` и проверка `res.writableEnded`. |
| 12 | `GET /v1/models` | `server.ts:330-332` | Нет | **Новый маршрут (R5):** список моделей шлюза и активных некитайских провайдеров роутера для OpenAI SDK / Cursor / LibreChat. |
| 13 | `GET /api/keys` | `server.ts:816-823` | `requireAuth` | Добавлено аддитивное поле `maskedKey` (`db.ts:74-85`) без поломки `k.key`. |
| 14 | `POST /api/keys` | `server.ts:826-846` | `requireAuth` | **Исправлена финансовая дыра:** при `tier === 'paid'` и `allowSelfServePaidKeys === false` (дефолт в `production`) возвращает `403`. |
| 15 | `POST /api/keys/revoke` | `server.ts:849-865` | `requireAuth` | Добавлено в `src/openapi.yaml`. |
| 16 | `GET /api/dashboard/stats` | `server.ts:868-889` | `requireAuth` | **Исправлено:** использует `getUserStatsSummary(userId)` без ограничения `LIMIT 50` и учитывает все эндпоинты (`optimize-prompt`, `chat-completions`, `alice`, `deepseek`, `integrations`). |
| 17 | `GET /api/growth/benchmark`, `/draft`, `/badge` | `server.ts:896-930` | Нет | `draft` берёт `config.publicUrl` вместо захардкоженного домена; **исправлен SVG XSS** в `generateSvgBadge` через `escapeXml()`. |
| 18 | `GET /openapi.json`, `GET /openapi.yaml`, `GET /docs` | `server.ts:122-145` | Нет | Добавлены динамический `/openapi.json` (**OpenAPI 3.1.0** с `operationId`) и `/openapi.yaml`. |
| 19 | JSON 404 & SPA fallback | `server.ts:936-969` | Нет | Несуществующие `/api/*` и `/v1/*` теперь всегда возвращают JSON `404` до перехвата `app.get('*', index.html)`. |

#### B. Маршруты МультиСимбиоза (`src/routes/integrations.ts`) и MCP (`src/mcp.ts`)

| № | Маршрут / инструмент | Расположение | Назначение и лимиты |
|---|---|---|---|
| 1 | `GET /api/integrations/manifest` | `src/routes/integrations.ts:51-59` | Единый JSON-манифест подключения для всех 6 платформ (`claude`, `gemini`, `chatgpt`, `grok`, `alice`, `deepseek`). |
| 2 | `GET /api/integrations/claude/tools` | `src/routes/integrations.ts:64-70` | Схема 5 инструментов Anthropic с `strict: true` и `input_schema`. |
| 3 | `POST /api/integrations/claude/tool-use` | `src/routes/integrations.ts:72-118` | Исполнитель блоков `tool_use` -> `tool_result` (API key/IP + `checkRateLimit` + `addUsageLog`). |
| 4 | `POST` / `GET` / `DELETE /api/integrations/claude/mcp` | `src/routes/integrations.ts:120-183` | Удалённый **Streamable HTTP MCP** сервер на `StreamableHTTPServerTransport` (JSON-RPC + опциональный SSE-стрим). |
| 5 | `GET /api/integrations/gemini/tools` | `src/routes/integrations.ts:188-190` | `functionDeclarations` в плоском подмножестве OpenAPI 3.0 (глубина `<= 3`, без `$schema` и верхнеуровневых `anyOf`). |
| 6 | `POST /api/integrations/gemini/function-call` | `src/routes/integrations.ts:192-238` | Исполнитель `functionCall` -> `functionResponse` (`checkRateLimit` + `addUsageLog`). |
| 7 | `GET /api/integrations/openai/tools` | `src/routes/integrations.ts:243-248` | Массив `tools` для OpenAI Chat Completions / Assistants. |
| 8 | `GET /api/integrations/grok/tools` | `src/routes/integrations.ts:253-258` | Инструменты xAI Grok с проверкой лимитов (`<= 20` tools, `<= 64` символов, вложенность `<= 5`) + `system_directive`. |
| 9 | `POST /api/integrations/alice` | `src/routes/integrations.ts:263-297` | Webhook навыка Яндекс Алисы v1.0 (`aliceTimeoutMs = 1600ms`, `<= 1024` симв., `tts`, `buttons`, `session_state`, `session` echo). |
| 10 | `POST /api/integrations/deepseek/middleware` | `src/routes/integrations.ts:302-354` | Внешний клиентский middleware (`mode: "pre"` через некитайский роутер; `mode: "post"` — scrubber `<think>`, CJK `[\u4E00-\u9FFF]` и паритета плейсхолдеров). |
| 11 | MCP stdio (`npm run mcp`) | `src/mcp.ts:12-123` | 5 инструментов: `lit_analyze_nuances`, `lit_compare_translation`, `lit_enhance_prompt`, `lit_optimize_prompt`, `lit_get_cultural_patterns`. |

### 3.2. Устранение захардкоженности

Все runtime-параметры вынесены в Zod-валидируемый модуль **`src/lib/config.ts`** (`getAppConfig()`) и задокументированы в **`.env.example`**:

| Категория | Что было захардкожено | Как устранено |
|---|---|---|
| Порты и URL | `PORT = 3000`, `http://localhost:3000` в `server.ts`, `ApiDocs.tsx`, `CodeExample.tsx`, `SupportModal.tsx`, `Integrations.tsx`, `scripts/test-gateway.js` | `config.port` (`PORT`), `config.publicUrl` (`APP_URL`), динамический `window.location.origin` в React-компонентах, `process.env.LIT_API_URL` в `scripts/test-gateway.js:3`. |
| Лимиты и квоты | `10 / 50 / 1000` в `rateLimit.ts`, отсутствие лимитов на `/api/auth/*`, отсутствие max-length текста | `RATE_LIMIT_FREE_IP`, `RATE_LIMIT_FREE_KEY`, `RATE_LIMIT_PAID_KEY`, `RATE_LIMIT_AUTH_WINDOW_MS`, `RATE_LIMIT_AUTH_MAX`, `LIT_MAX_TEXT_CHARS` (`10000`). |
| Криптография и auth | `ITERATIONS = 10000`, TTL `30d`, открытые OAuth/paid-keys в prod | `PBKDF2_ITERATIONS` (с обратной совместимостью с `LEGACY_ITERATIONS = 10000` при проверке паролей), `SESSION_TTL_MS`, `ALLOW_DEMO_OAUTH`, `ALLOW_SELF_SERVE_PAID_KEYS`. |
| Таймауты, кэш и язык | Нет таймаутов LLM; кэш `500 / 1h` в `enhance.ts`; жёсткий `'Russian'` и `'gpt-4o'` в `chatProxy.ts` | `LIT_LLM_TIMEOUT_MS` (`20000`), `LIT_ALICE_TIMEOUT_MS` (`1600`), `LIT_PROMPT_CACHE_MAX`, `LIT_PROMPT_CACHE_TTL_MS`, `LIT_DEFAULT_TARGET_LANG`, `LIT_PROXY_REPLY_LANG`, `LIT_DEFAULT_PROXY_MODEL`, `LIT_MIN_OPTIMIZE_CHARS`. |
| База данных | Пул `20 / 30s / 10s`, неконтролируемый рост `local_db.json`, молчаливый fallback в prod | `DB_POOL_MAX`, `DB_IDLE_TIMEOUT_MS`, `DB_CONN_TIMEOUT_MS`, `LOCAL_DB_MAX_LOGS` (`10000`), `DB_ALLOW_LOCAL_FALLBACK` (`false` в prod). |
| Доменные URL в маркетинге | `https://lostintranslation.dev` в `growth.ts` | Берётся из `getAppConfig().publicUrl` (`APP_URL`). *(Канонические SEO-теги в `index.html`, `public/robots.txt`, `public/sitemap.xml`, `public/og-*` намеренно сохранены как публичный SEO-канон.)* |

### 3.3. Анализ масштабируемости и надёжности

**Исправленные критические узкие места (M1–M3):**
1. **Неработающий IP rate-limit в PostgreSQL (`src/lib/db.ts:692-704`):** `addUsageLog` раньше не писал `ip_address` в `INSERT INTO usage_logs`, хотя `getRecentLogsStats` фильтровал по `ip_address = $1`. Исправлено: колонка `ip_address` (и `tokens_saved`) добавляется миграцией при bootstrap и передаётся в `INSERT`, созданы индексы `idx_usage_logs_ip_address`, `idx_usage_logs_api_key`, `idx_usage_logs_timestamp`.
2. **Искажение статистики и `LIMIT 50` (`src/lib/db.ts:756,796-893`):** в `getUserLogs` выборка была ограничена `LIMIT 50`, из-за чего `/api/dashboard/stats` занижал `totalRequests` и не учитывал `optimize-prompt` / `chat-completions`. Вынесено в SQL-агрегацию `getUserStatsSummary(userId)` (`COUNT(*)`, `FILTER (WHERE success)`, `SUM(...)`, `GROUP BY endpoint`).
3. **TOCTOU race condition в `rateLimit.ts:23-130`:** параллельные запросы с одного ключа/IP могли одновременно пройти проверку до записи лога. Добавлен per-bucket async mutex (`withBucketLock`) и локальный трекер `recentGrants`, согласованный с БД.
4. **Неограниченный рост `local_db.json` и split-brain в prod (`src/lib/db.ts:94-126,733-736`):** в локальном режиме введена ротация логов (`LOCAL_DB_MAX_LOGS`, по умолчанию `10000`), а в `production` при сбое PostgreSQL молчаливый откат на локальный JSON запрещён (`DB_ALLOW_LOCAL_FALLBACK=false`).
5. **Утечка соединений при обрыве SSE и зависания LLM (`server.ts:750-771`, `providerRouter.ts:576-592`):** добавлены `reader.cancel()` на `req.on('close')` и `AbortSignal.timeout(llmTimeoutMs)` на все внешние LLM/NMT вызовы.
6. **Опасное PWA-кэширование (`vite.config.ts:28-40`):** Workbox раньше кэшировал все `/api/*` (включая `/api/keys`, `/api/auth/me`, `/api/dashboard/stats`). Сужено строго до публичных GET-маршрутов: `/api/patterns`, `/api/health`, `/api/growth/*`.

**Ограничения при дальнейшем горизонтальном росте (рекомендации к следующему этапу):**
- `bucketLocks`, `recentGrants`, `authBuckets` (`rateLimit.ts`), `cooldownMap` (`providerRouter.ts`) и `promptOptimizationCache` (`enhance.ts`) хранятся в памяти Node.js-процесса. При запуске нескольких реплик (Kubernetes / Cloud Run с `min_instances > 1`) нужен общий **Redis** (sliding-window rate limit + кэш оптимизации + shared circuit-breaker).
- Для массового перевода i18n-файлов (сотни ключей) синхронный HTTP-запрос упрётся в таймауты балансировщика — потребуется асинхронная очередь задач (`BullMQ` / `pg-boss`).

---

## R4. Роутер платных, trial и бесплатных API (исключение китайских моделей)

### 4.1. Поддерживаемые провайдеры и способы подключения

В модуле `src/lib/providerRouter.ts` реализован единый маршрутизатор для структурированных LLM-вызовов (`analyze`, `compare`, `enhance`, `optimize`, `chat`) и NMT-baseline переводов (`translateWithNmt`).

| ID провайдера | Категория (`tier`) | Протокол / Base URL | Переменные `.env` | Модели по умолчанию (non-Chinese) | Особенности / лимиты (данные 2026 г.) |
|---|---|---|---|---|---|
| `gemini` | `free` (AI Studio) / `paid` | `@google/genai` | `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_TIER` | `gemini-2.5-flash` | Free: ~5–15 RPM, ~500 RPD; в free-тире Google может использовать промпты для обучения. |
| `groq` | `free` / `paid` | OpenAI-compat (`https://api.groq.com/openai/v1`) | `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_TIER` | `llama-3.3-70b-versatile` | Free без карты: ~10 RPM, ~100 RPD, ~8k TPM. **Обязательна фильтрация:** Groq хостит и Qwen — пропускаются только Llama/Mistral/Gemma. |
| `mistral` | `free` (Experiment) / `paid` | OpenAI-compat (`https://api.mistral.ai/v1`) | `MISTRAL_API_KEY`, `MISTRAL_MODEL`, `MISTRAL_TIER` | `mistral-small-latest` | Free Experiment: жёсткий лимит `1 RPS`; сильное качество на европейских языках. |
| `openrouter` | `free` (`:free`) / `paid` | OpenAI-compat (`https://openrouter.ai/api/v1`) | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `OPENROUTER_TIER` | `meta-llama/llama-3.3-70b-instruct:free` | `:free` модели: 20 RPM, 50 RPD (до 1000 RPD при >=`$10` баланса). Китайские маршруты блокируются политикой. |
| `huggingface` | `free` / `paid` | OpenAI-compat (`https://router.huggingface.co/v1`) | `HF_TOKEN`, `HF_MODEL`, `HF_TIER` | `meta-llama/Llama-3.3-70B-Instruct` | Единый роутер провайдеров; строгий фильтр против китайских моделей/хостов. |
| `cloudflare` | `free` / `paid` | OpenAI-compat (`api.cloudflare.com/.../ai/v1`) | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_MODEL` | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | Free: `10 000 Neurons/день` с суточным сбросом по UTC. |
| `ollama` | `free` (Self-hosted) | OpenAI-compat (`http://localhost:11434/v1`) | `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_API_KEY` | `llama3.2` | Полная приватность данных; в контуре перевода допускаются только некитайские веса (Llama, Mistral, Gemma). |
| `cerebras` | `trial` / `paid` | OpenAI-compat (`https://api.cerebras.ai/v1`) | `CEREBRAS_API_KEY`, `CEREBRAS_MODEL`, `CEREBRAS_TIER` | `llama-3.3-70b` | Постоянного free-тира нет: `$5` триал на 30 дней по карте, поэтому по умолчанию имеет `tier: 'trial'` (ниже `free` в `free_first`). |
| `cohere` | `trial` / `paid` | OpenAI-compat (`https://api.cohere.ai/compatibility/v1`) | `COHERE_API_KEY`, `COHERE_MODEL`, `COHERE_TIER` | `command-r-08-2024` | Trial-ключ: `1 000 req/mo`, 20 RPM; сильная мультиязычная линейка Command/Aya. |
| `openai` | `paid` | OpenAI-compat (`https://api.openai.com/v1`) | `OPENAI_API_KEY` / `OPENAI_TRANSLATION_API_KEY`, `OPENAI_MODEL` | `gpt-4o-mini` | Высокое соблюдение JSON Schema и глоссариев (`o200k_base`). |
| `anthropic` | `paid` | Anthropic Messages (`/v1/messages`) | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | `claude-3-5-haiku-latest` | Эталонное качество литературного/русского/европейского стиля. |
| `xai` | `paid` | OpenAI-compat (`https://api.x.ai/v1`) | `XAI_API_KEY`, `XAI_MODEL` | `grok-3-mini` | Резервный платный некитайский провайдер. |
| `deepl` | `free` / `paid` (NMT) | DeepL REST (`/v2/translate`) | `DEEPL_API_KEY`, `DEEPL_API_URL`, `DEEPL_TIER` | `deepl-nmt` | Free: `500 000 симв./мес`; используется для быстрого NMT-черновика (`translateWithNmt`). |
| `google_translate` | `free` / `paid` (NMT) | Google Cloud Translation v2 | `GOOGLE_TRANSLATE_API_KEY`, `GOOGLE_TRANSLATE_TIER` | `google-nmt` | Первые `500 000 симв./мес` бесплатно; длинный хвост языков. |
| `LIT_PROVIDERS_JSON` | `free` / `trial` / `paid` | Декларативный JSON-массив | `LIT_PROVIDERS_JSON` | Любая non-Chinese модель | Позволяет подключать кастомные OpenAI-совместимые шлюзы (vLLM, Azure AI Foundry и др.) без правки кода. |

> **Почему исключён `GitHub Models`:** сервис GitHub Models был окончательно закрыт **30 июля 2026 года** (`https://blog.github.com/changelog/2026-07-30-github-models-is-now-retired/`). Попытка добавить `id: "github_models"` в `LIT_PROVIDERS_JSON` явно отбрасывается с предупреждением в `src/lib/providerRouter.ts:393-396`.

### 4.2. Стратегии маршрутизации, Circuit Breaker и деградация

- **`LIT_ROUTER_STRATEGY` (`src/lib/providerRouter.ts:451-502`):**
  - `free_first` *(по умолчанию)*: `free` (по возрастанию `priority`) $\rightarrow$ `trial` $\rightarrow$ `paid` $\rightarrow$ детерминированный `mock`. Это гарантирует, что 30-дневный триал Cerebras и платные ключи не расходуются, пока доступны постоянные бесплатные квоты.
  - `paid_first`: сначала `paid`, при сбое/лимитах — `trial` и `free`.
  - `priority`: строго по числовому `priority`.
  - `round_robin`: циклическая ротация среди активных провайдеров.
- **Отказоустойчивость:** при ошибке `429`, `5xx`, невалидном JSON или таймауте (`LIT_LLM_TIMEOUT_MS = 20000ms`) провайдер отправляется в cooldown (`LIT_PROVIDER_COOLDOWN_MS = 60000ms`), а запрос мгновенно уходит следующему кандидату. Для провайдеров без поддержки `response_format: { type: 'json_object' }` (часть моделей HF/Ollama) при `400` автоматически выполняется повтор без `response_format` (`providerRouter.ts:681-688`).
- **Наблюдаемость:** каждый HTTP-ответ возвращает заголовки `X-LIT-Mode: live | mock`, `X-LIT-Provider`, `X-LIT-Model`, `X-LIT-Provider-Tier`.

### 4.3. Архитектура двойной защиты от китайских моделей (`src/lib/modelPolicy.ts`)

Во внутреннем контуре перевода, анализа, сравнения и сжатия промптов действует жёсткий инвариант (`config.router.blockChineseModels = true`).

1. **Список блокировки (`CHINESE_MODEL_BLOCK_PATTERNS` и `CHINESE_HOST_BLOCK_PATTERNS` в `src/lib/modelPolicy.ts:1-32`):**
   - **Семейства моделей/провайдеров:** `deepseek`, `qwen*`, `qwq`, `tongyi`, `01-ai` / `lingyiwanwu` / `yi-*`, `chatglm*` / `glm-*` / `zhipu` / `thudm` / `cogview` / `codegeex`, `baichuan*`, `moonshot` / `kimi`, `minimax` / `abab*`, `doubao` / `skylark` / `bytedance` / `volcengine`, `ernie` / `wenxin` / `baidu` / `qianfan`, `hunyuan` / `tencent`, `internlm*` / `sensenova` / `sensetime`, `sparkdesk` / `iflytek`, `stepfun` / `step-*`, `mimo` / `xiaomi`.
   - **Домены API:** `api.deepseek.com`, `dashscope(-intl).aliyuncs.com`, `open.bigmodel.cn`, `api.moonshot.cn/ai`, `api.minimax(i).*`, `api.baichuan-ai.com`, `*.volces.com`, `*.baidubce.com`, `*.tencentcloudapi.com`, `api.stepfun.com`, `api.lingyiwanwu.com`, `api.xiaomimimo.com`, `spark-api*.xf-yun.com`.
2. **Два рубежа контроля:**
   - **Gate #1 (`inspectProviderRegistry` в `providerRouter.ts:426-442`):** на этапе загрузки env и `LIT_PROVIDERS_JSON` любые китайские модели (в т.ч. через агрегаторы вроде `openrouter` с `deepseek/deepseek-chat:free` или `groq` с `qwen-qwq-32b`) отфильтровываются с `logger.warn` и попадают в счётчик `blocked_count` в `/api/health`.
   - **Gate #2 (`dispatchTranslationLlmDetailed` в `providerRouter.ts:765-770,806-823`):** перед каждой попыткой вызова выполняется `assertAllowedTranslationTarget(...)`, выбрасывающий `ProviderPolicyError` (`code: 'CHINESE_MODEL_BLOCKED'`), который **не подавляется** mock-фолбэком в `analyze.ts` и `enhance.ts` (`if (error instanceof ProviderPolicyError) throw error`).
3. **Чёткая граница с downstream `UPSTREAM_BASE_URL` (`src/lib/chatProxy.ts:252-320`):**
   - Внутренний шаг сжатия промпта (`optimizePrompt`) и внутренний fallback без `UPSTREAM_BASE_URL` проходят строго через `providerRouter` и подчиняются `modelPolicy.ts`.
   - Прямое проксирование клиентского `reqBody.model` в пользовательский `UPSTREAM_BASE_URL` **не блокируется** (сохраняет локальный тест `qwen2.5:7b` в `chatProxy.test.ts` и совместимость с внешними клиентами по R5).

---

## R5. МультиСимбиоз эндпоинтов с ведущими ИИ

Слой МультиСимбиоза (`src/lib/symbiosis.ts` + `src/routes/integrations.ts` + `src/mcp.ts`) обеспечивает единый каталог из **5 канонических инструментов** (`lit_analyze_nuances`, `lit_compare_translation`, `lit_enhance_prompt`, `lit_optimize_prompt`, `lit_get_cultural_patterns`) в форматах всех 6 платформ. Точкой входа служит единый манифест **`GET /api/integrations/manifest`**.

### 5.1. Сводная матрица подключений

| Платформа | Эндпоинты / транспорт | Ключевые требования протокола и как они выполнены |
|---|---|---|
| **Anthropic Claude** | • `npm run mcp` (stdio)<br>• `POST`/`GET`/`DELETE /api/integrations/claude/mcp` (Streamable HTTP)<br>• `GET /api/integrations/claude/tools`<br>• `POST /api/integrations/claude/tool-use` | • `src/mcp.ts` обновлён с 3 до **5 инструментов** (`JSON Schema 2020-12` через Zod).<br>• Полноценный `StreamableHTTPServerTransport` из `@modelcontextprotocol/sdk/server/streamableHttp.js` для удалённых клиентов (Claude Desktop, Claude Code) с нормализацией `Accept` для JSON-RPC POST-клиентов.<br>• В `claude/tools` у каждого инструмента проставлены `strict: true`, `input_schema` и `additionalProperties: false`; `tool-use` возвращает стандартный `tool_result`. |
| **Google Gemini** | • `GET /api/integrations/gemini/tools`<br>• `POST /api/integrations/gemini/function-call` | • Возвращает `{ functionDeclarations: [...] }` в плоском подмножестве **OpenAPI 3.0 Schema** (глубина `<= 2`, без `$schema`, `additionalProperties` и верхнеуровневых `anyOf`/`oneOf`), что исключает ошибку Gemini `400 Invalid Argument`.<br>• Обработчик `function-call` принимает `{ name, args }` или `{ functionCall }` и возвращает `{ functionResponse: { name, response } }`. |
| **ChatGPT / OpenAI** | • `GET /openapi.json` (OpenAPI `3.1.0`)<br>• `GET /api/integrations/openai/tools`<br>• `GET /v1/models`<br>• `POST /v1/chat/completions` | • `/openapi.json` динамически выставляет `openapi: "3.1.0"`, корректный корневой `servers` URL и гарантирует наличие **`operationId` на каждом методе** (обязательное требование Custom GPT Actions).<br>• `/v1/models` отдаёт OpenAI-совместимый список моделей шлюза и активных провайдеров роутера. |
| **Grok (xAI)** | • `GET /api/integrations/grok/tools`<br>• `https://api.x.ai/v1` + `system_directive` | • Автоматическая проверка жёстких ограничений xAI при генерации ответа: **максимум 20 инструментов**, длина имени **`<= 64` символов** (`^[a-zA-Z0-9_-]+$`), глубина вложенности параметров **`<= 5` уровней**. |
| **Яндекс Алиса** | • `POST /api/integrations/alice` | • Полная совместимость с протоколом **Яндекс Диалогов v1.0**:<br>1. Жёсткий внутренний бюджет **`aliceTimeoutMs = 1600ms`** (через `raceWithAliceBudget` с мгновенным фолбэком на `CULTURAL_PATTERNS`, чтобы гарантированно уложиться в 3-секундный таймаут Яндекса).<br>2. Обязательное усечение `response.text` до **`<= 1024` символов** и `tts` до `<= 900` символов.<br>3. Поддержка `session.new`, `ButtonPressed` (`payload`), команд «помощь», «сравни "X" и "Y"», «разбери ...», «хватит», сохранение `session_state` и эхо `session`. |
| **DeepSeek (внешний клиент)** | • `POST /api/integrations/deepseek/middleware` | • Строгая граница R4/R5: LIT **никогда** не вызывает DeepSeek внутри себя, но обслуживает внешние приложения на базе DeepSeek в двух режимах:<br>• `mode: "pre"` — сжимает и обогащает промпт через некитайский роутер до отправки в DeepSeek;<br>• `mode: "post"` — запускает детерминированный scrubber: вырезает блоки `<think>...</think>` (в т.ч. незакрытые), ловит утечку иероглифов `[\u4E00-\u9FFF]` при `target_language` отличном от `zh`/`ja`, проверяет паритет плейсхолдеров (`{{var}}`, `{var}`, `%s`) и оценивает смысл через `compareTranslation` (0–100 + `artifacts_detected`). |

### 5.2. Примеры подключения

- **Claude Desktop / Claude Code (`.mcp.json`):**
  ```json
  {
    "mcpServers": {
      "lost-in-translation": {
        "type": "http",
        "url": "https://your-domain.example/api/integrations/claude/mcp"
      }
    }
  }
  ```
- **ChatGPT Custom GPT Actions:** импорт по URL `https://your-domain.example/openapi.json`.
- **DeepSeek Post-Audit (`POST /api/integrations/deepseek/middleware`):**
  ```json
  {
    "mode": "post",
    "source_text": "Привет, {{name}}! Да, но нет.",
    "output_text": "<think>internal</think>Hello, {{name}}! 是的。",
    "target_language": "en"
  }
  ```
  Ответ вернёт очищенный `cleaned_text: "Hello, {{name}}! 是的。"`, `think_blocks_removed: 1`, `cjk_leakage: { detected: true, count: 1, samples: ["是的"] }`, `artifacts_detected: true` и сниженный `score`.

---

## R6. Дополнительные найденные недостатки (безопасность, продукт, эксплуатация) и дорожная карта (P0/P1/P2)

### 6.1. Сводка дополнительно найденных и устранённых дефектов (M1–M3)

1. **Критическая дыра авторизации `POST /api/auth/oauth` (`server.ts:279-283`):** в продакшене позволяла выпустить токен общего аккаунта `developer@github.com` без секрета. **Исправлено:** закрыто в `production` (`403`), если явно не задано `ALLOW_DEMO_OAUTH=true`.
2. **Финансовая уязвимость `POST /api/keys` (`server.ts:833-839`):** любой пользователь мог бесплатно выпускать `tier: "paid"` (1000 req/day). **Исправлено:** в `production` запрещено (`403`) при `ALLOW_SELF_SERVE_PAID_KEYS=false`; в `App.tsx:436` дефолт переключён с `'paid'` на `'free'`.
3. **Brute-force и PBKDF2 CPU-DoS на `/api/auth/register` и `/api/auth/login`:** отсутствовал rate-limiter. **Исправлено:** добавлен `checkAuthRateLimit` (`server.ts:184-194,231-241`).
4. **DOM XSS в `public/widget.js:12-20,234-254`:** поля `literal_translation`, `fragment`, `short`, `explanation`, `alternative`, `err.message` вставлялись в `innerHTML` без экранирования. **Исправлено:** добавлена и применена функция `escapeHtml()`.
5. **SVG/XML XSS в `GET /api/growth/badge` (`src/lib/growth.ts:271-303`):** параметры `req.query.status` и `req.query.score` подставлялись напрямую в SVG. **Исправлено:** добавлена `escapeXml()`.
6. **Утечка внутренних ошибок в `POST /v1/chat/completions` (`server.ts:803-811`):** ответ `500` раскрывал `error.message`. **Исправлено:** возвращается безопасное обобщённое сообщение, детали пишутся в `pino`-логгер.
7. **Отключённый CSP и ошибка `TRUST_PROXY` (`server.ts:72-100`, `src/routes/integrations.ts:21-26`):** `helmet` был без CSP, а `getClientIp` проверял только `'true'|'1'`. **Исправлено:** настроен CSP под React/Swagger UI, поддержка числового `TRUST_PROXY` и единый `resolveClientIp`.
8. **Кэширование приватных API в Service Worker (`vite.config.ts:28-40`):** Workbox кэшировал `/api/keys` и `/api/auth/me`. **Исправлено:** ограничено только публичными GET-путями.
9. **Баг экспорта Markdown в `DemoWidget.tsx:454-484`:** `handleExportAnalyze` читал несуществующее поле `analyzeResult.losses` вместо `analyzeResult.items` (`fragment`, `short`, `explanation`, `alternative`). **Исправлено.**
10. **Нерабочие примеры в `Integrations.tsx` (`src/components/Integrations.tsx:254-292`):** DeepL-сниппет слал `{ source, target }` вместо `{ source_text, target_text }`, а GitHub Action ссылался на несуществующий тег `@v1`. **Исправлено** на `.github/actions/i18n-qa` и актуальный контракт `/api/compare` + добавлены 6 карточек МультиСимбиоза.
11. **HTML `200` вместо JSON `404` для API (`server.ts:936-948`):** в `production` catch-all `app.get('*')` отдавал `index.html` на неизвестные `/api/*` и `/v1/*`. **Исправлено.**
12. **Операционные дефекты Docker (`Dockerfile:20-29`, `docker-compose.yml:26-46`):** в runtime-образ не копировалась папка `data/` (падал импорт `cultural-patterns.json`), контейнер работал от `root`, не было `HEALTHCHECK` и `pg_isready` ожидания БД. **Исправлено.**

### 6.2. Дорожная карта дальнейшего развития (P0 / P1 / P2)

| Приоритет | Задача | Ожидаемый эффект (связь с R2–R5) |
|---|---|---|
| **P0 (Ближайший спринт)** | **Tree-preserving Batch i18n JSON API (`POST /api/i18n/translate-json`) + Pre/Post маскирование плейсхолдеров и ICU-AST валидация** | Закрывает главные боли №1, 3, 11, 21, 23, 29–31, 40–41: перевод целых JSON-файлов с сохранением структуры ключей, защитой `{{var}}`/`{count, plural, ...}`/`%s`/`\n` и авто-проверкой. |
| **P0 (Инфраструктура)** | **Хеширование API-ключей в БД (SHA-256) с однократным показом при выпуске** | Устраняет хранение `api_keys.key` в plaintext (`db.ts`), приводя сервер в полное соответствие с обещанием UI «он не будет показан повторно» (`App.tsx:175`). |
| **P1 (Масштабирование)** | **Redis-бэкенд для `rateLimit.ts`, `enhance.ts` кэша и `cooldownMap` в `providerRouter.ts`** | Позволяет горизонтально масштабировать `server.ts` за балансировщиком без потери точности квот и кэша между инстансами. |
| **P1 (Качество перевода)** | **Динамический глоссарий (`glossary`) и UI-метаданные (`component`, `max_chars`) в `/api/analyze`, `/api/compare`, `/api/enhance`** | Закрывает боли №14, 22, 49, 62, 63: гарантирует неизменность брендов/терминов, фиксирует регистр (*Вы/ты*) и предупреждает о переполнении кнопок. |
| **P1 (БД и эксплуатация)** | **Версионированные SQL-миграции и CLI `npm run pg:migrate` (`local_db.json` $\rightarrow$ PostgreSQL)** | Реализует пункт `ROADMAP.md:32` и упрощает переезд с локального JSON-прототипа на продовый PostgreSQL. |
| **P2 (Экосистема)** | **Публичные SDK (`npm` / `PyPI`), стандартный JWT (`alg: HS256`) + опциональный real OAuth (GitHub/Google/Yandex) и отображение живого статуса `router` в UI** | Снижает порог интеграции для JS/Python-команд, убирает путаницу вокруг кастомного формата токена и раскрывает метрики роутера в интерфейсе. |
