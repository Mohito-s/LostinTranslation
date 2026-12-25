# CONTRIBUTING

Спасибо за интерес к LostInTranslation API! Ниже — как помочь проекту.

## Как внести вклад

1. **Fork** репозитория и создайте ветку от `main`:
   ```bash
   git checkout -b feature/my-change
   ```
2. Убедитесь, что проект проходит проверки перед коммитом:
   ```bash
   npm install
   npm run lint    # tsc --noEmit
   npm test        # vitest
   ```
3. Напишите понятный коммит (по возможности по-английски, точечно и маленький).
4. Откройте **Pull Request** по шаблону `.github/PULL_REQUEST_TEMPLATE.md`.
5. CI проверит lint, тесты и сборку автоматически.

## Какой вклад полезен

- Фиксы багов и опечаток
- Тесты (Vitest) для `src/lib/*`
- Новые кейсы «культурных потерь» прямо в открытом датасете `data/cultural-patterns.json` (без правки TypeScript-кода!)
- Доступность и полировка UI (`src/App.tsx`, `src/components/*`)
- Документация (README, ROADMAP, гайды)
- Доп-кейсы: новый язык, региональный вариант, диалект

## Правила

- Не коммитьте секреты: `.env`, `local_db.json`, логи — в `.gitignore`.
- Для реальных вызовов Gemini ключ берётся только из `process.env.GEMINI_API_KEY`.
- В проде обязателен `SESSION_SECRET` (без него сервер не стартует).
- Следуйте AGPL-3.0: любые изменения также открываются под этой лицензией.

## Анализ текста и тестовые ключи

- Без `GEMINI_API_KEY` сервер работает на mock-ответах — это удобно для локальной разработки и тестов.
- Демо-ключи сидируются только при `SEED_DEMO_KEYS=true`. В проде держите `false` (по умолчанию).

## Как добавить свой культурный кейс за 2 минуты

1. Откройте `data/cultural-patterns.json` (схема валидации — в `data/cultural-patterns.schema.json`).
2. Добавьте новый объект с уникальным `id` (`<lang>-<slug>`), массивом триггеров `keys`, дословным переводом, объяснением, `alternative`, `severity` и примерами `lossy_targets` / `preserved_targets`.
3. Прогоните `npm run check` — тесты автоматически проверят схему и работу кейса в `analyzeText` / `compareTranslation` / `GET /api/patterns`.

## Стиль

- TypeScript strict-ish — проект проходит `tsc --noEmit` без `strict: true`; не ломайте это.
- Форматтер не подключён — старайтесь сохранять чистые отступы в 2 пробела и стиль соседнего кода.