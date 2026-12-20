# Архитектура и безопасность

RavnoMath построен как модульный монолит на TypeScript (strict) с единой серверной логикой для двух сред:
- **Production:** `bun server/app.ts` поверх Hono, PostgreSQL 16 и S3-совместимого хранилища (либо локального тома `/data/uploads`).
- **Local dev:** `bun run dev` — Vite + middleware `dev/dev-api.ts`, монтирующий то же Hono-приложение поверх встроенного PGlite (`.dev/pgdata`) и локальной папки загрузок (`.dev/uploads`).

## Карта репозитория

| Путь | Назначение |
| --- | --- |
| `src/landing/`, `public/` | Лендинг, пробный урок `/try`, правовые страницы `/privacy` и `/terms`, PWA (`manifest.webmanifest`, `sw.js`) |
| `src/workspace/` | Рабочее место ученика: боковая панель, вкладки, режим «Рядом» |
| `src/platform/` | Авторизация, профиль (`/profile`), учебный план, FSRS-освоение и 1-клик тренировка, загрузка фото (`Ctrl+V`/QR), просмотр проверки, уведомления, OAuth-подключения |
| `src/teacher/` | Кабинет преподавателя: очередь проверки, Split Review Workbench с подсветкой OCR `bbox`, SVG-аннотации на фото, ученики и группы, курсы, банк 32 000+ заданий с привязкой к учебникам, генератор вариантов ОГЭ/ЕГЭ по ФИПИ, конструктор работ, инвайты и пользователи |
| `src/student/`, `src/notes/`, `src/admin/` | Лист заданий (`MathKeypad`, самооценка, общие файлы работы), каталог 322 уроков и центрированная читалка с настраиваемой шириной и заметками по выделению, классическая админка `/admin` |
| `src/math/` | Парсер `$...$` / `$$...$$`, Markdown AST, YAML frontmatter, алгебраический движок `expression.ts`, SVG-диаграммы (`plot`, `geometry`, `numberline`, `chart`) с математическими подписями, 75 интерактивных геометрических моделей и рендер KaTeX |
| `server/` | Hono-сервер (`app.ts`, `app-hono.ts`), доменные модули (`modules/*`), инфраструктура (`shared/*`), миграции `0001..0031`, MCP (`mcp*.ts`) и синхронизация уроков (`notes-sync.ts`) |
| `lib.ts` | Общая валидация, разворачивание подзаданий, санитизация ответов и серверная проверка |
| `dev/dev-api.ts` | Локальный dev-адаптер на PGlite и вотчер `content/notes/` |
| `tests/` | Автоматические тесты (`bun test`, `tests/*.test.ts`) с общим снимком мигрированной PGlite (`tests/helpers/db.ts`) |
| `content/` | Опциональный внешний (gitignored) каталог с уроками (`content/notes/`), стартовым банком (`content/bank/starter-bank.json`) и стартовой работой (`content/homeworks/homework-01.json`) |
| `scripts/`, `deploy/`, `plugins/anymath/` | CLI-утилиты, GPU OCR pull-воркер, скрипты деплоя, бэкапов и мониторинга, пакет MCP-плагина |

## Инварианты безопасности

- **Серверная проверка и санитизация:** `sanitizeHomework` удаляет `answer`, `rubric` и `modelAnswer` из всех ученических и публичных ответов. При статусе `needs_revision` эталонные ответы и вердикты автопроверки скрыты до финализации в `reviewed`.
- **Безопасный математический движок и единая HTML-граница:** алгебраические выражения вычисляются чистым recursive-descent парсером `src/math/expression.ts` (без `eval` и `new Function`). Весь рендер KaTeX идёт строго через `src/math/MathText.tsx` (`katex.renderToString(..., { trust: false, throwOnError: false })`) — единственную точку `dangerouslySetInnerHTML`.
- **Аутентификация и RBAC:** cookie-сессии (`HttpOnly`, `SameSite=Lax`, TTL 30 дней), хэширование паролей Argon2id с fallback на `scrypt` (`server/shared/password.ts`), сравнение bearer-секретов через `sha256` + `timingSafeEqual`. Преподаватели строго ограничены списком `teacher_students`, а ученические MCP-токены — собственными данными.
- **Загрузка файлов и PDF:** проверка magic bytes, очистка EXIF/GPS на клиенте, выдача PDF с заголовком `Content-Security-Policy: default-src 'none'; sandbox`.

## База данных, фоновые задачи и FSRS

- **Идемпотентные миграции (`0001..0031`):** SQL-файлы `server/migrations/0001_baseline.sql` … `0031_question_bank_textbook_link.sql` совместимы с PostgreSQL 16 и PGlite (`IF NOT EXISTS`) и зеркалируются в `scripts/schema.sql`.
- **Внутрипроцессная очередь задач:** `server/shared/jobs.ts` на `FOR UPDATE SKIP LOCKED` доставляет Web Push (RFC 8291 + VAPID), Telegram и SMTP, а `server/modules/reminders.ts` рассылает напоминания о дедлайнах и повторении FSRS.
- **Учёт FSRS без двойного счёта:** автопроверяемые пункты обновляют `topic_mastery` при сдаче, а открытые — ровно один раз при первой финализации в `reviewed`.
- **Тестовое покрытие:** тестовые наборы в `tests/*.test.ts` (более 50 наборов, включая математический движок, геометрические построения, банк заданий, OAuth, OCR, практику, push, Telegram-бот, загрузки и UI-инварианты) запускаются через `bun run test` или `bun run check`.
