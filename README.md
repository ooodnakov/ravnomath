# RavnoMath

[![M8ven Score](https://m8ven.ai/badge/mcp/ooodnakov-ravnomath-dn3mth?v=4e118d1384cc459031453d3fbaae99c2)](https://m8ven.ai/mcp/ooodnakov-ravnomath-dn3mth?s=readme)

**[ravnomath.ru](https://ravnomath.ru)** · [Попробовать без регистрации](https://ravnomath.ru/try) · [Документация](https://ooodnakov.github.io/ravnomath/)

Self-hosted платформа для занятий и домашних работ по математике: уроки в Markdown + KaTeX с SVG-графиками и чертежами, автопроверка алгебраических выражений, загрузка фото тетради по QR или через Telegram, проверка работ преподавателем с аннотациями на снимках, интервальное повторение тем (FSRS) и MCP-сервер для ИИ-ассистентов.

## Возможности

- **Учебное пространство и уроки:** уроки 5–11 классов в Markdown + KaTeX с синхронизацией из внешнего каталога `content/notes/` и редактором в интерфейсе, векторные графики (`plot`) и чертежи (`geometry`), интерактивные блоки, личные заметки с привязкой к выделенному тексту, учебный план, режим «Рядом», пробный урок `/try` и PWA.
- **Задания с автопроверкой и фото тетради:** `choice`, `multi_choice`, `number`, `number_set`, `fraction`, `interval`, алгебраические `expression` (без `eval`, с `MathKeypad` и предпросмотром KaTeX), `matching`, `open`, вложенные `group` / `subquestions` с кастомной нумерацией, самооценка с учётом рода, загрузка фото/PDF всей работы (`Ctrl+V`, QR с телефона, Telegram-бот) и асинхронный GPU OCR.
- **Кабинет преподавателя:** очередь проверки, Split Review Workbench с подсветкой OCR-областей, SVG-аннотации поверх фото, цикл доработки, ученики и группы с массовым назначением, чат, курсы, банк заданий и конструктор работ.
- **Освоение тем (FSRS):** расчёт стабильности и забывания по каждой теме, тепловая карта у преподавателя и персональная тренировка слабых тем в один клик.
- **Уведомления и авторизация:** роли `student` / `teacher` / `admin`, инвайты и открытая регистрация, Telegram OIDC и интерактивный бот, SMTP-письма и нативные Web Push-уведомления.
- **MCP для ИИ-ассистентов:** Streamable HTTP `/api/mcp` с OAuth 2.1 (PKCE + DCR) и персональными ключами; актуальный список инструментов и описания ролей генерируются из runtime `tools/list` в [документации MCP](./docs/mcp.md) командой `bun run docs:mcp`.

## Быстрый старт

Нужен [Bun 1.4+](https://bun.sh). Локально бэкенд автоматически поднимается на встроенном PGlite (`.dev/pgdata`, каталог задаётся `ANYMATH_DEV_DIR`) без отдельной установки PostgreSQL.

```sh
bun install
bun run dev
```

Откройте `http://localhost:5173` (лендинг — `/landing`, пробный урок — `/try`).

При первом запуске создаются демо-аккаунты (пароль `demo1234`):

| Роль | Email |
| --- | --- |
| Ученик | `student@math.local`, `student2@math.local` |
| Преподаватель | `teacher@math.local` |
| Администратор | `admin@math.local` |

Проверка типов, всех тестов и сборки:

```sh
bun run check
```

## Команды разработки

| Команда | Назначение |
| --- | --- |
| `bun run dev` | Vite + Hono API на PGlite (`http://localhost:5173`) |
| `bun run doctor` | Проверка Bun, зависимостей, конфигурации, каталогов, контента и dev API |
| `bun run db:status` / `bun run dev:seed` | Статус миграций локальной PGlite / применение миграций и восстановление стартового контента и демо-аккаунтов |
| `bun run dev:reset --confirm` | Сброс локальной БД с резервной копией старого каталога PGlite |
| `bun run db:new <name>` | Создать следующую SQL-миграцию `server/migrations/NNNN_<name>.sql` |
| `bun run content:check` | Проверить подключённый внешний контент: уроки, учебники, стартовую работу и банк |
| `bun run test:unit` / `bun run test:integration` | Быстрые unit-тесты / интеграционные тесты |
| `bun run test:watch` / `bun run test:e2e` | Тесты в режиме наблюдения / E2E Playwright (Chromium desktop + mobile; production-сборка — `ANYMATH_E2E_PRODUCTION=1 bun run test:e2e`) |
| `bun run check:fast` | `typecheck` + `test:unit` |
| `bun run lint` / `bun run format` | Проверка / автоформатирование Biome |
| `bun run deadcode` / `bun run deps:check` | Проверка неиспользуемого кода и зависимостей через Knip |
| `bun run mcp:smoke` | MCP smoke-тест против запущенного сервера; по умолчанию только чтение, `--write` включает запись, `--review` с `SUBMISSION_ID=<id>` проверяет ревью |
| `bun run s3:smoke` | Проверка хранилища; по умолчанию только здоровье/чтение (локально с временным файлом и удалением), `--write` выполняет тестовый цикл put/get/delete |
| `bun run docs:mcp` / `bun run docs:mcp --check` | Обновить / проверить сгенерированный список инструментов MCP в `docs/mcp.md` |

Проверка production-сборки в браузерах:

```sh
bunx playwright install chromium firefox webkit
bun run build:client
ANYMATH_E2E_PRODUCTION=1 bun run test:e2e
```

- Для dev-сервера реальная отправка SMTP- и Telegram-уведомлений включается только явным `DEV_EXTERNAL_DELIVERY=1`; по умолчанию внешние уведомления из `bun run dev` не отправляются.
- `ANYMATH_DEV_DIR` переопределяет каталог локальных данных (по умолчанию `.dev`).

## Стек

| Слой | Технологии |
| --- | --- |
| Фронтенд | React 19, TypeScript (strict), Base UI, KaTeX, Lucide, Vite 8 |
| Бэкенд | Bun 1.4, Hono, Zod, `pg` (PostgreSQL 16 в production, PGlite в dev) |
| Хранилище и доставка | S3-совместимое хранилище (RustFS / MinIO / S3) или локальный том, Web Push (VAPID), Telegram Bot API / OIDC, SMTP |
| Интеграции | MCP SDK (Streamable HTTP + OAuth 2.1), локальный GPU OCR pull-воркер (`llama-server`) |
| Общий код | `shared/contracts`, `shared/homework`, `shared/math`; `lib.ts` — совместимый реэкспорт домашней логики |

## Документация

| Раздел | Описание |
| --- | --- |
| [Деплой и эксплуатация](./docs/deployment.md) | Docker Compose, переменные окружения ([`.env.example`](./.env.example)), S3, маршрутизация доменов, обновление с откатом образа, бэкапы с проверкой восстановления по умолчанию (`--no-verify` / `--verify-only`), мониторинг диска (`MIN_FREE_DISK_MIB`), smoke-проверки |
| [Задания, уроки и CLI](./docs/content-and-homework.md) | JSON-формат домашних работ, типы заданий, Markdown + KaTeX + SVG-диаграммы, банк заданий, локальные команды и CLI-скрипты |
| [MCP-интеграция](./docs/mcp.md) | Подключение по OAuth 2.1 и персональным ключам, сгенерированный список инструментов и ролей, проверка работ по фото и [пакет плагина](./plugins/anymath/README.md) |
| [Архитектура](./docs/architecture.md) | Структура репозитория (`shared/*`, `lib.ts` как реэкспорт), идемпотентные миграции, инварианты безопасности и FSRS |
| [GPU OCR-воркер](./scripts/ocr-worker/README.md) | Локальное распознавание рукописных решений на ПК с GPU без входящих портов |
