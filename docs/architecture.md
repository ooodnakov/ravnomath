# Архитектура и безопасность

Платформа собрана как модульный монолит на TypeScript (strict) с единой кодовой базой для двух сред:
- **Production:** `bun server/app.ts` поверх Hono, PostgreSQL 16 и S3-совместимого хранилища (либо локального тома `/data/uploads`).
- **Local dev:** `bun run dev` — Vite + middleware `dev/dev-api.ts`, монтирующий то же Hono-приложение поверх встроенного PGlite (`.dev/pgdata`, каталог переопределяется `ANYMATH_DEV_DIR`) и локальной папки загрузок (`.dev/uploads`).

## Структура репозитория

| Путь | Назначение |
| --- | --- |
| `src/landing/`, `public/` | Лендинг, пробный урок `/try`, правовые страницы `/privacy` и `/terms`, PWA (`manifest.webmanifest`, `sw.js`) |
| `src/workspace/` | Рабочее место ученика: боковая панель, вкладки, режим «Рядом» |
| `src/platform/` | Авторизация, профиль (`/profile`), учебный план, FSRS-освоение и 1-клик тренировка, загрузка фото/`Ctrl+V`/QR, просмотр проверки, уведомления, чат и OAuth-подключения |
| `src/teacher/` | Кабинет преподавателя: очередь проверки, Split Review Workbench с OCR-подсветкой `bbox`, SVG-аннотации на фото, ученики и группы, курсы, банк заданий, конструктор работ, генератор вариантов ОГЭ/ЕГЭ, инвайты и пользователи |
| `src/student/`, `src/notes/`, `src/admin/` | Лист заданий (`MathKeypad`, самооценка с учётом рода, общие файлы работы), каталог и читалка уроков с заметками по выделению, классическая админка `/admin` |
| `shared/` | Общие для клиента и сервера модули: контракты (`shared/contracts/*`), домашка (`shared/homework/*`: типы, валидация, санитизация, оценивание) и математическое ядро (`shared/math/*`, включая Markdown AST, YAML frontmatter и безопасный парсер выражений `expression.ts`) |
| `src/math/` | UI-слой математики: визуализация Markdown AST, SVG-диаграммы (`plot`, `geometry`, `numberline`, `chart`) с математическими подписями, интерактивные блоки и геометрические модели, рендер KaTeX |
| `server/` | Hono-сервер (`app.ts`, `app-hono.ts`), доменные модули (`modules/*`), инфраструктура (`shared/*`), SQL-миграции (`migrations/*.sql`), MCP (`mcp*.ts`) и синхронизация уроков (`notes-sync.ts`) |
| `lib.ts` | Совместимый реэкспорт общей логики домашних заданий из `shared/homework/*`; самостоятельной реализации не содержит |
| `dev/` | Локальный dev-адаптер `dev-api.ts` на PGlite и вотчер `content/notes/`, блокировка файловой БД `db-lock.ts` |
| `tests/` | Автоматические наборы (`bun test`), helpers с общим снимком мигрированной PGlite (`tests/helpers/db.ts`) и разделением на группы unit/integration (`scripts/test-group.ts`) |
| `content/` | Опциональный внешний (gitignored) каталог с уроками (`content/notes/`), стартовым банком (`content/bank/starter-bank.json`) и стартовой работой (`content/homeworks/homework-01.json`) |
| `scripts/`, `deploy/`, `plugins/anymath/` | CLI-утилиты и генератор документации MCP, GPU OCR pull-воркер, скрипты деплоя, бэкапов и мониторинга, MCP-плагин |

## Ключевые инварианты

- **Проверка только на сервере:** `sanitizeHomework` удаляет `answer`, `rubric` и `modelAnswer` из ответов для ученика и гостей. При статусе `needs_revision` правильные ответы и автопроверка остаются скрытыми до финализации в `reviewed`.
- **Безопасная математика и единая HTML-граница:** алгебраические выражения вычисляются собственным recursive-descent парсером `shared/math/expression.ts` без `eval` и `new Function`; это ядро используют и клиент, и сервер. Весь рендер KaTeX проходит через единственный компонент `src/math/MathText.tsx` (`katex.renderToString(..., { trust: false, throwOnError: false })`) — единственную точку `dangerouslySetInnerHTML`.
- **Безопасность и RBAC:** пароли хэшируются Argon2id (с fallback `scrypt`, `server/shared/password.ts`), cookie-сессии `HttpOnly` + `SameSite=Lax` с TTL 30 дней, сравнение bearer-секретов через `sha256` + `timingSafeEqual`. Преподаватели строго ограничены списком `teacher_students`, ученические MCP-токены — собственными данными.
- **Загрузка файлов и PDF:** проверка magic bytes, очистка EXIF/GPS на клиенте, выдача PDF с заголовком `Content-Security-Policy: default-src 'none'; sandbox`.
- **Фоновые задачи и уведомления:** внутрипроцессная очередь `FOR UPDATE SKIP LOCKED` (`server/shared/jobs.ts`) обслуживает Web Push (RFC 8291 + VAPID), Telegram и SMTP, а планировщик `server/modules/reminders.ts` отправляет напоминания о дедлайнах и повторении FSRS.
- **Асинхронный OCR:** при сдаче работы с вложениями создаётся задача `ocr_homework`, которую забирает внешний GPU pull-воркер по исходящему HTTPS без получения эталонных ответов; сервер самостоятельно вычисляет `autoCheck`, не меняя оценку ученика.
- **FSRS без двойного счёта:** автопроверяемые пункты обновляют `topic_mastery` при сдаче, а открытые — ровно один раз при первой финализации в `reviewed`.
- **База данных и миграции:** последовательные идемпотентные SQL-миграции в `server/migrations/` совместимы с PostgreSQL 16 и PGlite (`IF NOT EXISTS`) и зеркалируются в `scripts/schema.sql`. Файловая PGlite в dev не открывается Vite и CLI `scripts/dev.ts` одновременно — это гарантирует `dev/db-lock.ts`.

## Локальная разработка и проверки

- `bun run dev` поднимает Vite и Hono API на PGlite; каталог локальных данных задаётся `ANYMATH_DEV_DIR` (по умолчанию `.dev`). `bun run doctor`, `bun run db:status`, `bun run dev:seed`, `bun run dev:reset --confirm`, `bun run db:new <name>` и `bun run content:check` обслуживают локальную БД, миграции, контент и диагностику.
- Тестовые наборы разделены на быстрые unit-тесты (`bun run test:unit`, `bun run check:fast`) и интеграционные (`bun run test:integration`); полный прогон — `bun run test`, E2E — `bun run test:e2e` (Playwright).
- Качество кода: `bun run lint` и `bun run format` (Biome), `bun run deadcode` и `bun run deps:check` (Knip), `bun run typecheck` (три конфигурации TypeScript: клиент, сервер и тесты).
- Документация MCP не пишется вручную: `bun run docs:mcp` генерирует списки инструментов и ролей из runtime `tools/list` в изолированном in-memory MCP, `bun run docs:mcp --check` проверяет актуальность в CI.
- В dev-режиме реальная отправка SMTP- и Telegram-уведомлений по умолчанию отключена; внешняя доставка включается только явным `DEV_EXTERNAL_DELIVERY=1`.
