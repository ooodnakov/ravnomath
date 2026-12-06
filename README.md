# AnyMath

Платформа для занятий и домашних работ по математике: учебные планы, уроки в Markdown + KaTeX с личными заметками, профиль ученика и самооценка с учётом рода, задания с автопроверкой и развёрнутыми ответами с фото/PDF (в том числе загрузка с телефона по QR), кабинет преподавателя с очередью проверки и аннотациями на фото, банк заданий, FSRS-освоение тем и MCP-интеграция для ИИ-ассистентов.

Фронтенд: React 19 + TypeScript + Base UI + Vite 8.
Бэкенд: Hono (`server/app-hono.js`), Bun 1.4 (`oven/bun:1-alpine`, совместимость с Node.js 22 через `@hono/node-server`), PostgreSQL 16 и версионированные SQL-миграции (`server/migrations/0001..0008`).
Локально: та же серверная логика работает на встроенном Postgres (PGlite) в `.dev/pgdata` с локальными файлами в `.dev/uploads`, боевая база не затрагивается.

## Возможности

- **Учётные записи, профиль и роли (RBAC)**: роли `student`, `teacher`, `admin`, cookie-сессии, регистрация по инвайтам (`/invite/:code`), первичная настройка администратора через `/api/auth/bootstrap-admin`. На странице `/profile` настраиваются имя, класс, предпочтение грамматического рода, часовой пояс, Telegram ID, смена пароля (`POST /api/auth/change-password`) и обзор личных заметок к урокам. Преподаватели видят только привязанных к ним учеников.
- **Рабочее место ученика**: сворачиваемое боковое меню, вкладки, режим «Рядом» на десктопе, учебный план (`/plan`), освоение тем (`/mastery`), профиль (`/profile`), уведомления в колокольчике.
- **Типы заданий и самооценка**: `choice`, `number`, `fraction` (сравнение дробей по перекрёстному умножению: `2/4 = 1/2`) и `open` (развёрнутый ответ с предпросмотром KaTeX, критериями оценки и прикреплением фото/PDF). В каждом вопросе справа выводится переключатель самооценки с учётом выбранного рода (`Сама` / `Не поняла`, `Сам` / `Не понял` или `Самостоятельно` / `Не получилось`; для гостей сохраняется в `localStorage`).
- **Фото и QR-загрузка с телефона**: загрузка JPEG, PNG, WebP и PDF с проверкой magic bytes и HMAC-подписанными ссылками (локальный диск или S3/RustFS). На компьютере можно показать QR-код и сфотографировать тетрадь на телефоне через `/upload/:token` без повторного входа.
- **Кабинет преподавателя (`/teacher`)**:
  - Очередь проверки и двухпанельный Split Review Workbench (горячие клавиши `J`/`K`, баллы, вердикты, комментарии в Markdown + KaTeX, отображение самооценки ученика с учётом рода, цикл доработки `needs_revision`).
  - SVG-аннотации поверх фото решений (точки и прямоугольники в нормализованных координатах).
  - Карточка ученика с тепловой картой освоения тем, конструктором учебного плана, назначением работ и удалением/отвязкой учеников с подтверждением (с очисткой медиафайлов в RustFS или на диске).
  - Курсы, модули, переиспользуемый банк заданий, управление инвайтами, персональными MCP-токенами, пользователями (включая удаление других пользователей, кроме последнего активного администратора) и переход в `/profile` из шапки кабинета.
- **Освоение тем (FSRS)**: расчёт стабильности, сложности, забывания и флага «Пора повторить» по каждой теме.
- **Уроки (`/notes`) и личные заметки**: раздел переименован в интерфейсе из «Конспекты» в «Уроки» с сохранением маршрутов `/notes`, `/notes/:id`, `/api/notes` и каталога `content/notes/` для обратной совместимости. Поддерживаются Markdown + KaTeX, авто-оглавление, поиск, синхронизация локальных `.md`-файлов, отметка «Изучено» и панель личных заметок внутри каждого урока (хранятся в Postgres для авторизованных пользователей и в `localStorage` для гостей).
- **Совместимость, безопасность и автоматизация**: сохранены публичные `/api/homework`, `/api/notes`, `/api/submit`, кабинет `/admin`, CLI `scripts/tutor.mjs`, `scripts/sync-notes.mjs` и 17 инструментов MCP (`/api/mcp`). Эндпоинт `/api/health` санитизирован и не раскрывает внутренние ошибки БД или параметры хранилища.

## Запуск локально

Нужны Bun 1.4+ и Node.js 22+.

```sh
bun install
bun run dev
```

Откройте http://localhost:5173. API обслуживается тем же процессом Vite: `dev/dev-api.mjs` поднимает PGlite, запускает миграции `0001..0008` и монтирует Hono-приложение на `/api/*`.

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
bun run test       # node --test test.js test-core.js test-features.js
bun run build      # typecheck + production-сборка в dist/
bun run mcp:smoke  # проверка MCP-сервера (BASE=http://localhost:5173/api/mcp)
```

## Деплой

Production работает на домашнем сервере `production-host` (`~/Projects/anymath`) в Docker Compose (`oven/bun:1-alpine`), за Nginx Proxy Manager. Vercel и Neon не используются.

```sh
cd ~/Projects/anymath
./deploy/setup.sh   # первичная настройка роли/БД, .env и запуск
./deploy/update.sh  # обновление из origin/main и пересборка контейнера
./deploy/backup.sh  # дамп Postgres + архив /data/uploads + ротация (опц. rclone)
```

- Контейнер: `anymath` (образ `anymath:local`), порт `8095`, сеть `proxy`, том загрузок `anymath_uploads:/data/uploads` (fallback).
- База: `postgres:5432`, база и роль `anymath`.
- Объектное хранилище: `s3:9000` (RustFS в `~/Documents/shared-infra`, сеть `proxy`, консоль `:9001`, бакет `anymath`; без ключей `S3_*` используется локальный том).
- Nginx Proxy Manager: оба домена проксируются на `anymath:8095` (схема `http`) — `https://legacy.example.com` отдаёт лендинг (а старые ссылки приложения перенаправляет `302` на `app.legacy.example.com`), `https://app.legacy.example.com` открывает основную платформу; `/api/*` и `/api/mcp` работают на обоих доменах.
- Локальный просмотр лендинга в dev: http://localhost:5173/landing.

Переменные окружения (`~/Projects/anymath/.env`, не коммитится):

- `ANYMATH_DB_PASSWORD` — пароль роли `anymath`;
- `ADMIN_SECRET` — ключ администратора и первичного bootstrap (не менее 32 символов);
- `TUTOR_SECRET` — глобальный ключ ассистента и MCP (не менее 32 символов);
- Необязательно: `PORT` (`8095`), `PG_POOL_MAX` (`10`), `STATIC_DIR` (`/app/dist`), `UPLOAD_DIR` (`/data/uploads`), `MEDIA_SIGNING_SECRET`, `TELEGRAM_BOT_TOKEN`, а также S3/RustFS-хранилище (`S3_ENDPOINT` — по умолчанию `http://s3:9000` в `docker-compose.yml`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, `S3_PREFIX`).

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

Удалённый MCP-сервер доступен по адресу `https://legacy.example.com/api/mcp` и принимает персональный токен преподавателя (создаётся в `/teacher` → «Инвайты и MCP» и ограничен только его учениками) либо глобальный `TUTOR_SECRET` через заголовок `Authorization: Bearer <TOKEN>` или параметр `?key=<TOKEN>`.

Доступны 17 инструментов MCP:

- Работы и результаты: `list_homeworks`, `get_homework`, `list_submissions`, `publish_homework`, `delete_submission`, `delete_all_submissions`.
- Уроки: `list_notes`, `get_note`, `publish_note`, `update_note`, `delete_note` (изменение и удаление требуют прав администратора или `TUTOR_SECRET`).
- Платформа преподавателя: `list_students`, `get_student_mastery`, `list_review_queue`, `create_assignment`, `manage_study_plan`, `list_question_bank`.

Пакет плагина для ChatGPT и инструкции модели находятся в `plugins/anymath/`.

## Структура

| Путь | Что там |
|---|---|
| `src/landing/` | Публичный лендинг (`legacy.example.com`) и интерактивные превью |
| `src/workspace/` | Рабочее место ученика: боковая панель, вкладки, режим «Рядом» |
| `src/platform/` | Авторизация, профиль (`/profile`), учебный план, освоение тем, фото/QR-загрузка, просмотр проверенной работы, уведомления |
| `src/teacher/` | Кабинет преподавателя: очередь проверки, Split Review Workbench, SVG-аннотации, ученики (вкл. удаление), курсы, банк заданий, инвайты, MCP и пользователи |
| `src/student/`, `src/notes/` | Лист заданий (самооценка с учётом рода, поддержка `open`) и каталог/читалка уроков с панелью личных заметок |
| `src/admin/` | Классическая админка (`/admin`) |
| `src/math/` | Парсеры LaTeX, Markdown AST, YAML frontmatter и рендер через KaTeX |
| `server/app.js`, `server/app-hono.js` | Сервер Bun/Node, статика SPA, воркер фоновых задач и сборка Hono-модулей |
| `server/modules/` | Доменные модули: `auth*`, `curriculum`/`courses`/`plans`/`assignments`/`submissions`, `lesson-notes`, `media`, `review`, `mastery`, `notifications`, `bank`, `legacy` |
| `server/shared/` | Пароли (Argon2id/scrypt), хранилище (Local/S3), маршрутизация доменов, HTTP-утилиты, очередь `SKIP LOCKED`, `entitlements`, rate-limit, логирование |
| `server/migrations/`, `server/migrate.js` | Версионированные SQL-миграции `0001..0008` и раннер |
| `server/mcp*.js`, `server/notes-sync.js` | MCP-сервер (17 инструментов в `mcp-tools-core.js` и `mcp-tools-platform.js`) и синхронизация `content/notes/**/*.md` |
| `dev/dev-api.mjs` | Локальный API на PGlite и вотчер уроков для `vite dev` |
| `lib.js`, `test*.js` | Валидация/оценивание и тесты (`node --test`) |
| `content/notes/`, `homework-01.json` | Репозиторные уроки и стартовая работа |
| `scripts/`, `plugins/anymath/`, `deploy/` | Скрипты, схема БД, ChatGPT-плагин, резервное копирование и деплой |
