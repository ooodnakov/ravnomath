# AnyMath

Платформа для занятий и домашних работ по математике: учебные планы, уроки в Markdown + KaTeX с личными заметками, профиль ученика и самооценка с учётом рода, задания с автопроверкой и развёрнутыми ответами с фото/PDF (в том числе загрузка с телефона по QR), кабинет преподавателя с очередью проверки и аннотациями на фото, банк заданий, FSRS-освоение тем и MCP-интеграция для ИИ-ассистентов.

Фронтенд: React 19 + TypeScript + Base UI + Vite 8.
Бэкенд: Hono (`server/app-hono.js`), Bun 1.4 (`oven/bun:1-alpine`, совместимость с Node.js 22 через `@hono/node-server`), PostgreSQL 16 и версионированные SQL-миграции (`server/migrations/0001..0011`).
Локально: та же серверная логика работает на встроенном Postgres (PGlite) в `.dev/pgdata` с локальными файлами в `.dev/uploads`, боевая база не затрагивается.

## Возможности

- **Учётные записи, профиль и роли (RBAC)**: роли `student`, `teacher`, `admin`, cookie-сессии, регистрация по инвайтам (`/invite/:code`), вход через Telegram OIDC, подтверждение почты и восстановление пароля через SMTP (`/forgot-password`, `/reset-password`), первичная настройка администратора через `/api/auth/bootstrap-admin`. На странице `/profile` настраиваются имя, класс, предпочтение грамматического рода, часовой пояс, привязка/смена email (`POST /api/me/email`), переключение email-уведомлений (`emailNotifications`), привязка Telegram, смена пароля (`POST /api/auth/change-password`), персональные MCP-ключи (`/api/me/mcp-tokens` для всех ролей) и обзор личных заметок к урокам. Преподаватели видят только привязанных к ним учеников.
- **Рабочее место ученика**: сворачиваемое боковое меню, вкладки, режим «Рядом» на десктопе, учебный план (`/plan`), освоение тем (`/mastery`), профиль (`/profile`), уведомления в колокольчике (с дублированием в Telegram и на подтверждённый email при включённой настройке).
- **Типы заданий и самооценка**: `choice`, `number`, `fraction` (сравнение дробей по перекрёстному умножению: `2/4 = 1/2`) и `open` (развёрнутый ответ с предпросмотром KaTeX, критериями оценки и прикреплением фото/PDF). В каждом вопросе справа выводится переключатель самооценки с учётом выбранного рода (`Сама` / `Не поняла`, `Сам` / `Не понял` или `Самостоятельно` / `Не получилось`; для гостей сохраняется в `localStorage`).
- **Фото, вставка `Ctrl+V` и QR-загрузка с телефона**: загрузка JPEG, PNG, WebP и PDF с проверкой magic bytes и HMAC-подписанными ссылками (локальный диск или S3/RustFS) поддерживается как для персональных назначений (`assignmentId`), так и для обычных домашних работ (`homeworkId`), для отдельных вопросов и целиком ко всей работе (общий блок файлов; гостям предлагается войти). Перед отправкой изображения оптимизируются на клиенте (`src/platform/imageOptimize.ts`: очистка EXIF/GPS, масштабирование и сжатие в WebP); поддерживается вставка снимков из буфера обмена по `Ctrl+V`. На компьютере можно показать QR-код и сфотографировать тетрадь на телефоне через `/upload/:token` без повторного входа.
- **Кабинет преподавателя (`/teacher`)**:
  - Очередь проверки и двухпанельный Split Review Workbench (горячие клавиши `J`/`K`, общий блок прикреплённых файлов работы «Общие файлы работы», баллы, вердикты, комментарии в Markdown + KaTeX, отображение самооценки ученика с учётом рода, цикл доработки `needs_revision`).
  - SVG-аннотации поверх фото решений (точки и прямоугольники в нормализованных координатах — как к отдельным вопросам, так и к общим файлам работы).
  - Карточка ученика с тепловой картой освоения тем, конструктором учебного плана, назначением работ и удалением/отвязкой учеников с подтверждением (с очисткой медиафайлов в RustFS или на диске).
  - Курсы, модули, переиспользуемый банк заданий, конструктор домашних работ из банка заданий (`HomeworkFromBankDialog`), управление инвайтами, персональными MCP-токенами, пользователями (включая удаление других пользователей, кроме последнего активного администратора) и переход в `/profile` из шапки кабинета.
- **Освоение тем (FSRS)**: расчёт стабильности, сложности, забывания и флага «Пора повторить» по каждой теме.
- **Уроки (`/notes`) и личные заметки**: раздел переименован в интерфейсе из «Конспекты» в «Уроки» с сохранением маршрутов `/notes`, `/notes/:id`, `/api/notes` и каталога `content/notes/` для обратной совместимости. Поддерживаются Markdown + KaTeX, авто-оглавление, поиск, синхронизация локальных `.md`-файлов, отметка «Изучено» и личные заметки с привязкой к выделенному фрагменту текста урока (хранятся в Postgres для авторизованных пользователей и в `localStorage` для гостей).
- **Совместимость, безопасность, CI и автоматизация**: сохранены публичные `/api/homework`, `/api/notes`, `/api/submit`, кабинет `/admin`, CLI `scripts/tutor.mjs`, `scripts/sync-notes.mjs`, ролевой MCP-сервер (`/api/mcp`: 17 инструментов для преподавателя/администратора и 11 строго личных инструментов для ученика), GitHub Actions CI (`.github/workflows/ci.yml`), проверка восстановления бэкапов (`deploy/backup.sh --verify`) и мониторинг эндпоинтов (`deploy/health-check.sh`). Эндпоинт `/api/health` санитизирован и не раскрывает внутренние ошибки БД или параметры хранилища.

## Запуск локально

Нужны Bun 1.4+ и Node.js 22+.

```sh
bun install
bun run dev
```

Откройте http://localhost:5173. API обслуживается тем же процессом Vite: `dev/dev-api.mjs` поднимает PGlite, запускает миграции `0001..0011` и монтирует Hono-приложение на `/api/*`.

- Локальная база лежит в `.dev/pgdata`, загрузки — в `.dev/uploads` (обе папки в `.gitignore`). Сбросить локальные данные: `rm -rf .dev`.
- В dev-режиме при пустой таблице `users` создаются демо-аккаунты (пароль `demo1234`):
  - `student@math.local` — Софья Орлова (`student`)
  - `student2@math.local` — Иван Кузнецов (`student`)
  - `teacher@math.local` — Мария Петровна (`teacher`)
  - `admin@math.local` — Администратор (`admin`)
- Ключ админки берётся из `ADMIN_SECRET` в `.env.local` (локальный fallback: `local-dev-admin-secret-0123456789abcdef`); `TUTOR_SECRET` включает глобальный доступ к `/api/tutor/*` и `/api/mcp`.

Проверки:

```sh
bun run typecheck  # tsc --noEmit
bun run test       # node --test test.js test-core.js test-features.js test-uploads.js
bun run build      # typecheck + production-сборка в dist/
bun run mcp:smoke  # проверка MCP-сервера (BASE=http://localhost:5173/api/mcp)
```

## Деплой

Production работает на домашнем сервере `production-host` (`~/Projects/anymath`) в Docker Compose (`oven/bun:1-alpine`), за Nginx Proxy Manager. Vercel и Neon не используются.

```sh
cd ~/Projects/anymath
./deploy/setup.sh        # первичная настройка роли/БД, .env и запуск
./deploy/update.sh       # обновление из origin/main и пересборка контейнера
./deploy/backup.sh       # дамп Postgres + локальные загрузки/опц. S3 + --verify + ротация
./deploy/health-check.sh # cron-проверка /api/health и лендинга с алертами в Telegram
```

- Контейнер: `anymath` (образ `anymath:local`), порт `8095`, сеть `proxy`, том загрузок `anymath_uploads:/data/uploads` (fallback).
- База: `postgres:5432`, база и роль `anymath`.
- Объектное хранилище: `s3:9000` (RustFS в `~/Documents/shared-infra`, сеть `proxy`, консоль `:9001`, бакет `anymath`; без ключей `S3_*` используется локальный том).
- Nginx Proxy Manager: канонические домены проксируются на `anymath:8095` (схема `http`, без `Cache Assets`) — `https://example.com` отдаёт лендинг (а пути приложения перенаправляет `302` на `app.example.com`), `https://app.example.com` открывает основную платформу; старые домены `legacy.example.com` и `app.legacy.example.com` отвечают постоянным редиректом `301` на канонические адреса, при этом `/api/*` и `/api/mcp` остаются доступны на переходный период.
- Локальный просмотр лендинга в dev: http://localhost:5173/landing.

Переменные окружения (`~/Projects/anymath/.env`, не коммитится):

- `ANYMATH_DB_PASSWORD` — пароль роли `anymath`;
- `ADMIN_SECRET` — ключ администратора и первичного bootstrap (не менее 32 символов);
- `TUTOR_SECRET` — глобальный ключ ассистента и MCP (не менее 32 символов);
- Необязательно: `PORT` (`8095`), `PG_POOL_MAX` (`10`), `STATIC_DIR` (`/app/dist`), `UPLOAD_DIR` (`/data/uploads`), `MEDIA_SIGNING_SECRET`, `LANDING_HOST` (`example.com`), `APP_URL` (`https://app.example.com`), `LANDING_URL` (`https://example.com`), `LEGACY_LANDING_HOSTS` (`legacy.example.com`), `LEGACY_APP_HOSTS` (`app.legacy.example.com`), SMTP SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` или `MAIL_PASSWORD`, `SMTP_FROM`), Telegram (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_LOGIN_CLIENT_ID`, `TELEGRAM_LOGIN_CLIENT_SECRET`, `ALERT_TELEGRAM_CHAT_ID`), а также S3/RustFS-хранилище (`S3_ENDPOINT` — по умолчанию `http://s3:9000` в `docker-compose.yml`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, `S3_PREFIX`).

## Формат домашней работы

```json
{
  "title": "Дроби и уравнения",
  "description": "Тренировка",
  "questions": [
    {
      "id": "q1",
      "type": "fraction",
      "topic": "Дроби",
      "prompt": "Сократи дробь $\\frac{2}{4}$",
      "answer": "1/2",
      "hint": "Раздели числитель и знаменатель на 2."
    },
    {
      "id": "q2",
      "type": "open",
      "topic": "Геометрия",
      "prompt": "Запиши полное решение и прикрепи фото чертежа.",
      "rubric": "1 балл за чертёж, 2 балла за обоснование",
      "maxPoints": 3
    }
  ]
}
```

- `type`: `choice`, `number`, `fraction` или `open`.
- `choice`: `options` от 2 до 10 уникальных строк, `answer` — одна из них.
- `number`: `answer` — конечное число.
- `fraction`: `answer` — строка `"a/b"` с целыми `a` и `b`, `b ≠ 0`.
- `open`: необязательные `rubric`, `modelAnswer`, `maxPoints` (проверяется преподавателем вручную).
- Формулы пишутся в LaTeX между `$...$` или `$$...$$` (в JSON обратный слэш удваивается).

## CLI и MCP-интеграция

Локальный CLI (`TUTOR_SECRET` и `SITE_URL`):

```sh
bun scripts/tutor.mjs results        # сводка по попыткам и темам
bun scripts/tutor.mjs homework       # опубликованные работы
bun scripts/tutor.mjs publish homework.json
bun scripts/sync-notes.mjs           # синхронизация content/notes/**/*.md
bun scripts/s3-smoke.mjs             # проверка подключения к RustFS S3 (или локальному хранилищу)
```

Удалённый MCP-сервер доступен по адресу `https://app.example.com/api/mcp` и принимает универсальный персональный токен любого пользователя (`student`, `teacher`, `admin` — создаётся в `/profile` или через `/api/me/mcp-tokens`, а для преподавателей также в `/teacher` → «Инвайты и MCP») либо глобальный `TUTOR_SECRET` через заголовок `Authorization: Bearer <TOKEN>` или параметр `?key=<TOKEN>`.

Набор инструментов зависит от роли ключа:

- Для преподавателя, администратора или `TUTOR_SECRET` (17 инструментов):
  - Работы и результаты: `list_homeworks`, `get_homework`, `list_submissions`, `publish_homework`, `delete_submission`, `delete_all_submissions`.
  - Уроки: `list_notes`, `get_note`, `publish_note`, `update_note`, `delete_note` (изменение и удаление требуют прав администратора или `TUTOR_SECRET`).
  - Платформа преподавателя: `list_students`, `get_student_mastery`, `list_review_queue`, `create_assignment`, `manage_study_plan`, `list_question_bank` (ключи преподавателей строго ограничены их учениками).
- Для ученика (11 инструментов в `server/mcp-tools-student.js`, строго в рамках собственного аккаунта и без раскрытия эталонных ответов до проверки):
  - `get_my_profile_and_plan`, `list_my_assignments`, `get_my_assignment`, `list_my_submissions`, `get_my_submission`, `get_my_mastery`, `list_lessons`, `get_lesson`, `list_my_lesson_notes`, `save_my_lesson_note`, `delete_my_lesson_note`.

Пакет плагина для ChatGPT и инструкции модели находятся в `plugins/anymath/`.

## Структура

| Путь | Что там |
|---|---|
| `src/landing/` | Публичный лендинг (`example.com`) и интерактивные превью |
| `src/workspace/` | Рабочее место ученика: боковая панель, вкладки, режим «Рядом» |
| `src/platform/` | Авторизация, сброс пароля, профиль (`/profile`: почта, уведомления, MCP-ключи, заметки), учебный план, освоение тем, фото/`Ctrl+V`/QR-загрузка и оптимизация изображений, просмотр проверенной работы, уведомления |
| `src/teacher/` | Кабинет преподавателя: очередь проверки, Split Review Workbench (вкл. общие файлы работы), SVG-аннотации, ученики (вкл. удаление), курсы, банк заданий, конструктор работ из банка, инвайты, MCP и пользователи |
| `src/student/`, `src/notes/` | Лист заданий (самооценка с учётом рода, общие и пошаговые вложения, поддержка `open`) и каталог/читалка уроков с личными заметками по выделению |
| `src/admin/` | Классическая админка (`/admin`) |
| `src/math/` | Парсеры LaTeX, Markdown AST, YAML frontmatter и рендер через KaTeX |
| `server/app.js`, `server/app-hono.js` | Сервер Bun/Node, статика SPA, воркер фоновых задач и сборка Hono-модулей |
| `server/modules/` | Доменные модули: `auth*`, `email-verification`, `telegram-auth`, `curriculum`/`courses`/`plans`/`assignments`/`submissions`, `lesson-notes`, `media`, `review`, `mastery`, `notifications`, `bank`, `legacy` |
| `server/shared/` | Пароли (Argon2id/scrypt), хранилище (Local/S3), маршрутизация доменов (`301`/`302`), SMTP SMTP, HTTP-утилиты, очередь `SKIP LOCKED`, `entitlements`, rate-limit, логирование |
| `server/migrations/`, `server/migrate.js` | Версионированные SQL-миграции `0001..0011` и раннер |
| `server/mcp*.js`, `server/notes-sync.js` | MCP-сервер (17 инструментов для преподавателя/админа и 11 личных инструментов для ученика) и синхронизация `content/notes/**/*.md` |
| `dev/dev-api.mjs` | Локальный API на PGlite и вотчер уроков для `vite dev` |
| `lib.js`, `test*.js` | Валидация/оценивание и 4 набора тестов (`node --test`) |
| `content/notes/`, `homework-01.json` | Репозиторные уроки и стартовая работа |
| `.github/workflows/ci.yml`, `scripts/`, `plugins/anymath/`, `deploy/` | GitHub Actions CI, скрипты, схема БД, ChatGPT-плагин, резервное копирование, health-check и деплой |
