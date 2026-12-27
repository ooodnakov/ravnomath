# Локальный запуск

Для локального запуска требуется [Bun 1.4+](https://bun.sh) (в репозитории зафиксирован `bun@1.4.5`). Отдельно ставить PostgreSQL не нужно: dev-сервер автоматически запускает то же Hono-приложение поверх встроенного PGlite в `.dev/pgdata`, а загруженные файлы складывает в `.dev/uploads`.

## Установка и старт

```sh
git clone https://github.com/ooodnakov/ravnomath.git
cd ravnomath
bun install
bun run dev
```

После запуска откройте `http://localhost:5173`:
- `/` — рабочее пространство приложения;
- `/landing` — лендинг (когда `LANDING_HOST` и `APP_URL` не разделены по разным доменам);
- `/try` — пробный урок без регистрации.

В режиме `bun run dev` автоматически работает вотчер каталога `content/notes/` (или пути из `NOTES_DIR` / `CONTENT_DIR`): если вы подключили внешний каталог уроков, правки в Markdown-файлах синхронизируются в локальную базу на лету.

## Локальные данные и изоляция

- **`ANYMATH_DEV_DIR`** задаёт каталог локальных данных вместо `.dev`: файловую PGlite (`pgdata`), загрузки по умолчанию (`uploads`) и блокировку БД (`db.lock`). Например, `ANYMATH_DEV_DIR=.dev-alt bun run dev` поднимет отдельный стенд, не пересекаясь с основной базой.
- **`DEV_EXTERNAL_DELIVERY=1`** включает внешние интеграции, включая SMTP, Telegram, Web Push и S3. Используйте отдельные тестовые ключи и бакет. По умолчанию dev-сервер хранит файлы локально и не отправляет уведомления наружу.
- Перед `dev:reset` и `db:status` остановите dev-сервер: файловая PGlite не должна открываться Vite и CLI одновременно, конфликт ловит `dev/db-lock.ts`.

```sh
ANYMATH_DEV_DIR=.dev-alt bun run dev
DEV_EXTERNAL_DELIVERY=1 bun run dev
```

## Демо-аккаунты

При первом запуске `dev/dev-api.ts` применяет все миграции, при наличии внешнего каталога `content/` подгружает уроки и стартовый банк, а также создаёт тестовые учётные записи с паролем `demo1234`:

| Роль | Email | Назначение |
| --- | --- | --- |
| Ученик | `student@math.local`, `student2@math.local` | Уроки, задания, сдача ответов и фото, FSRS |
| Преподаватель | `teacher@math.local` | Очередь проверки, группы, курсы, банк заданий, конструктор |
| Администратор | `admin@math.local` | Полный доступ, управление пользователями и уроками |

Для локального тестирования административных API без настройки `.env` используется dev-ключ по умолчанию `local-dev-admin-secret-0123456789abcdef`. Если демо-пользователи удалены, их можно восстановить командой `bun run dev:seed` без пересоздания базы.

## Команды разработки

### Запуск, сборка и проверки

| Команда | Назначение |
| --- | --- |
| `bun run dev` | Vite + Hono API на встроенном PGlite (`http://localhost:5173`) |
| `bun run start` | Production-сервер `bun server/app.ts` на порту `8095` |
| `bun run build` | `typecheck` + сборка клиентского бандла Vite в `dist/` |
| `bun run check` | Полная кроссплатформенная проверка: `typecheck` + `test` + `build` |
| `bun run check:fast` | Быстрая проверка: `typecheck` + `test:unit` без интеграционных тестов и сборки |
| `bun run typecheck` | Проверка типов клиента (`tsconfig.json`), сервера/скриптов (`tsconfig.server.json`) и тестов (`tsconfig.tests.json`) |
| `bun run test` | Все тестовые наборы (`bun test ./tests`) |
| `bun run test:unit` | Быстрые unit-тесты из группы `unit` (`scripts/test-group.ts`) |
| `bun run test:integration` | Интеграционные тесты (остальные наборы, включая PGlite и HTTP) |
| `bun run test:watch` | Тесты в режиме наблюдения (`bun test --watch ./tests`) |
| `bun run test:e2e` | Сквозные браузерные тесты Playwright (`playwright test`); перед первым запуском установите все браузеры: `bunx playwright install chromium firefox webkit` |

Запуск отдельного набора во время работы:

```sh
bun test tests/math-engine.test.ts
```

Проверка production-сборки клиента в браузерах (Chromium, WebKit и Firefox):

```sh
bunx playwright install chromium firefox webkit
bun run build:client
ANYMATH_E2E_PRODUCTION=1 bun run test:e2e
```

Обычный `bun run test:e2e` поднимает изолированный Vite-dev стенд с PGlite и проверяет desktop- и mobile-сценарии в Chromium; с `ANYMATH_E2E_PRODUCTION=1` тесты работают против собранного `dist/` и дополнительно запускают production smoke в WebKit и Firefox.

### Локальная база, контент и диагностика

| Команда | Назначение |
| --- | --- |
| `bun run doctor` | Проверка версии Bun, установленных зависимостей, конфигурации, каталогов, внешнего контента и доступности dev API |
| `bun run db:status` | Показать, создана ли локальная PGlite, применённые и ожидающие миграции |
| `bun run dev:seed` | Применить ожидающие миграции, загрузить стартовый контент и восстановить отсутствующих демо-пользователей |
| `bun run dev:reset --confirm` | Сохранить старую PGlite и собрать новую. Сначала остановите dev-сервер. Без `--confirm` команда откажется работать |
| `bun run db:new <name>` | Создать следующую миграцию `server/migrations/NNNN_<name>.sql` (имя в `snake_case`); затем синхронизируйте `scripts/schema.sql` |
| `bun run content:check` | Проверить подключённый внешний контент: уроки, учебники, стартовую работу и стартовый банк |

### Качество кода

| Команда | Назначение |
| --- | --- |
| `bun run lint` | Линтер Biome (`biome lint --error-on-warnings .`). Предупреждения останавливают проверку |
| `bun run format` | Автоформатирование Biome (`biome format --write .`) |
| `bun run deadcode` | Knip: неиспользуемые экспорты и типы останавливают проверку CI |
| `bun run deps:check` | Проверка зависимостей через Knip (`knip --dependencies`) |

### Smoke-проверки и документация

| Команда | Назначение |
| --- | --- |
| `bun run mcp:smoke` | MCP smoke-тест против запущенного сервера (`BASE=...`); по умолчанию только чтение |
| `bun run mcp:smoke --write` | Дополнительно создать, изменить и удалить тестовые работу и конспект |
| `SUBMISSION_ID=<id> bun run mcp:smoke --review` | Изменить статус указанной работы (по умолчанию `in_review`). Для чтения уберите `--review` |
| `bun run s3:smoke` | Проверить конфигурацию и здоровье S3-совместимого или локального хранилища (для S3 — только чтение; локально `checkHealth()` создаёт и сразу удаляет служебный файл) |
| `bun run s3:smoke --write` | Дополнительно выполнить тестовый цикл `put -> exists -> get -> delete` в `_smoke/` |
| `bun run docs:mcp` | Обновить список инструментов и ролей MCP в `docs/mcp.md` из runtime `tools/list` изолированного in-memory MCP |
| `bun run docs:mcp --check` | Проверить актуальность сгенерированного списка MCP без записи (используется в CI) |

::: info Особенности среды разработки
- TypeScript разделён на три конфигурации с общими параметрами в `tsconfig.base.json`: `tsconfig.json` охватывает `src/` и `shared/`, `tsconfig.server.json` — `lib.ts`, `shared/`, `server/`, `dev/`, `scripts/` и `vite.config.ts`, `tsconfig.tests.json` — тесты. Вне `src/` в относительных импортах указывается явное расширение `.ts`.
- `lib.ts` — совместимый реэкспорт общей логики домашних заданий из `shared/homework/*`, а безопасный парсер выражений и общие математические модули находятся в `shared/math/*`.
- В Windows PowerShell 5.1 предпочтительно вызывать единые команды `bun run check` или `bun run check:fast` вместо цепочек с `&&`.
- После серии быстрых правок Vite может кэшировать устаревший модуль — при расхождении перезапустите `bun run dev`.
- Сборка документации выполняет `bun run docs:mcp --check`, затем `npm ci` и `npm run docs:build` в каталоге `site/`.
:::
