# Архитектура

Платформа собрана как модульный монолит на TypeScript (strict) с единой кодовой базой для двух сред:
- **Production:** `bun server/app.ts` (Hono + PostgreSQL 16 + S3/локальный том).
- **Local dev:** `bun run dev` (Vite + middleware `dev/dev-api.ts`, монтирующий то же Hono-приложение поверх встроенного PGlite в `.dev/pgdata` и локальных файлов `.dev/uploads`).

## Структура репозитория

| Путь | Назначение |
| --- | --- |
| `src/landing/`, `public/` | Лендинг, пробный урок `/try`, правовые страницы `/privacy` и `/terms`, PWA (`manifest.webmanifest`, `sw.js`) |
| `src/workspace/` | Рабочее место ученика: боковая панель, вкладки, режим «Рядом» |
| `src/platform/` | Авторизация, профиль (`/profile`), учебный план, FSRS-освоение и 1-клик тренировка, фото/`Ctrl+V`/QR-загрузка, просмотр проверки, уведомления, OAuth-подключения |
| `src/teacher/` | Кабинет преподавателя: очередь проверки, Split Review Workbench с OCR-подсветкой `bbox`, SVG-аннотации на фото, ученики и группы, курсы, банк заданий, конструктор работ, инвайты и пользователи |
| `src/student/`, `src/notes/`, `src/admin/` | Лист заданий (`MathKeypad`, самооценка с учётом рода, общие файлы работы), каталог/читалка уроков с заметками по выделению и классическая админка `/admin` |
| `src/math/` | Парсер `$...$` / `$$...$$`, Markdown AST, YAML frontmatter, алгебраический движок `expression.ts`, SVG-диаграммы (`plot`/`geometry`) и рендер KaTeX |
| `server/` | Hono-сервер (`app.ts`, `app-hono.ts`), доменные модули (`modules/*`), инфраструктура (`shared/*`), миграции (`migrations/*.sql`), MCP (`mcp*.ts`) и синхронизация уроков (`notes-sync.ts`) |
| `lib.ts` | Общая валидация, разворачивание подзаданий, санитизация ответов и серверная проверка |
| `dev/dev-api.ts` | Локальный dev-адаптер на PGlite и вотчер `content/notes/` |
| `tests/` | 11 наборов тестов (`bun test`) с общим снимком мигрированной PGlite (`tests/helpers/db.ts`) |
| `content/` | Опциональный внешний (gitignored) каталог с уроками (`content/notes/`), стартовым банком (`content/bank/starter-bank.json`) и стартовой работой (`content/homeworks/homework-01.json`) |
| `scripts/`, `deploy/`, `plugins/anymath/` | CLI-инструменты, GPU OCR pull-воркер, скрипты деплоя/бэкапов/мониторинга и MCP-плагин |

## Ключевые инварианты

- **Проверка только на сервере:** `sanitizeHomework` удаляет `answer`, `rubric` и `modelAnswer` из ответов для ученика и гостей. При статусе `needs_revision` правильные ответы и автопроверка остаются скрытыми до финализации в `reviewed`.
- **Безопасная математика и рендер:** алгебраические выражения вычисляются собственным recursive-descent парсером `src/math/expression.ts` без `eval` и `new Function`. Весь рендер KaTeX проходит через единственный компонент `src/math/MathText.tsx` (`trust: false`).
- **Безопасность и RBAC:** пароли хэшируются Argon2id (с fallback `scrypt`), cookie-сессии `HttpOnly` + `SameSite=Lax`, сравнение секретов через `sha256` + `timingSafeEqual`. Загружаемые файлы проходят проверку magic bytes, EXIF/GPS очищаются на клиенте, а PDF отдаются с `Content-Security-Policy: default-src 'none'; sandbox`.
- **Фоновые задачи и уведомления:** внутрипроцессная очередь `FOR UPDATE SKIP LOCKED` (`server/shared/jobs.ts`) обслуживает Web Push (RFC 8291 + VAPID), Telegram и SMTP, а планировщик `server/modules/reminders.ts` отправляет напоминания о дедлайнах и повторении FSRS.
- **Асинхронный OCR:** при сдаче работы с вложениями создаётся задача `ocr_homework`, которую забирает внешний GPU pull-воркер по исходящему HTTPS без получения эталонных ответов; сервер самостоятельно вычисляет `autoCheck`, не меняя оценку ученика.
- **База данных и миграции:** последовательные идемпотентные SQL-миграции (25+, от `0001_baseline.sql`) в `server/migrations/` совместимы с PostgreSQL 16 и PGlite и зеркалируются в `scripts/schema.sql`.
