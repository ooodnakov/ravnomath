# AnyMath («Математика»)

Платформа для занятий и домашних работ по математике: учебные планы, 14 уроков в Markdown + KaTeX с SVG-графиками/чертежами и личными заметками, профиль ученика и самооценка с учётом рода, задания с автопроверкой (включая алгебраические выражения с `MathKeypad` и предпросмотром KaTeX, вложенные подзадания и кастомную нумерацию) и развёрнутыми ответами с загрузкой фото/PDF всей работы (с телефона по QR или прямо в Telegram-бот) и асинхронным GPU OCR, кабинет преподавателя с очередью проверки, аннотациями на фото и группами учеников, стартовый банк заданий, FSRS-освоение тем с тренировкой слабых тем в 1 клик, песочница `/try`, PWA, Web Push и MCP-интеграция (OAuth 2.1 + персональные ключи).

Фронтенд: React 19 + TypeScript (strict) + Base UI + Vite 8.
Бэкенд: TypeScript (strict) + Hono (`server/app-hono.ts`), Bun 1.4 (`oven/bun:1-alpine`), PostgreSQL 16 и версионированные SQL-миграции (`server/migrations/0001..0017`).
Локально: та же серверная логика работает на встроенном Postgres (PGlite) в `.dev/pgdata` с локальными файлами в `.dev/uploads`.

## Возможности

- **Учётные записи, роли (RBAC) и профиль**: роли `student`, `teacher`, `admin`, cookie-сессии, открытая саморегистрация учеников на `/register` (отключается через `PUBLIC_SIGNUP_ENABLED=false`), регистрация по инвайтам (`/invite/:code`), вход через Telegram OIDC, подтверждение почты и восстановление пароля через SMTP (`/forgot-password`, `/reset-password`), первичная настройка администратора через `/api/auth/bootstrap-admin`. В `/profile` настраиваются имя, класс, грамматический род, часовой пояс, email, уведомления (Web Push / Telegram / email), Telegram-привязка, смена пароля, персональные MCP-ключи (`/api/me/mcp-tokens` для всех ролей), подключённые OAuth-приложения и обзор личных заметок к урокам.
- **Лендинг, песочница `/try`, правовые страницы и PWA**: опциональное разделение на лендинг (`LANDING_HOST`) и основное приложение (`APP_URL`), интерактивная песочница `/try` без регистрации, страницы `/privacy` и `/terms`, установка как PWA (`public/manifest.webmanifest`, `public/sw.js` с `Cache-Control: no-cache` и обходом `/api/*`).
- **Рабочее место ученика и мультиканальные уведомления**: сворачиваемое боковое меню, вкладки, режим «Рядом» на десктопе, учебный план (`/plan`), освоение тем (`/mastery`) с 1-клик тренировкой слабых тем, профиль (`/profile`), уведомления в колокольчике и **нативные Web Push-уведомления** (VAPID `ES256` + RFC 8291 `aes128gcm`) с дублированием в Telegram и на подтверждённый email и гибкими категориями событий.
- **Типы заданий, алгебраический движок и самооценка**: `choice`, `number`, `fraction` (перекрёстное умножение: `2/4 = 1/2`), `expression` (проверка алгебраической эквивалентности без `eval` в `src/math/expression.ts`, `MathKeypad` и предпросмотр KaTeX), `open` (развёрнутый ответ с критериями и фото/PDF), а также группировка `group` с `subquestions` и кастомной нумерацией `number`. В каждом задании справа выводится самооценка с учётом рода (`Сама` / `Сам` / `Самостоятельно`).
- **Загрузка фото/PDF всей работы, QR-камера, Telegram-бот и GPU OCR**: единый блок загрузки фото/PDF на всю работу (до 20 файлов, JPEG/PNG/WebP/PDF до 15 МБ, проверка magic bytes, очистка EXIF/GPS и сжатие в WebP на клиенте, `Ctrl+V`, QR-загрузка с телефона `/upload/:token`, отправка фото в Telegram-бот `/plan`, `/due`, `/help`). При сдаче работы с вложениями создаётся фоновая задача `ocr_homework` для внешнего GPU pull-воркера (`scripts/ocr-worker/worker.py` на базе `llama-server` + VLM GGUF), который работает по исходящему HTTPS без получения эталонных ответов и возвращает дословное KaTeX-распознавание и координаты `bbox`; сервер авторитетно сверяет извлечённые ответы (`autoCheck`) без изменения оценки ученика.
- **Кабинет преподавателя (`/teacher`)**:
  - Очередь проверки с OCR-статусом и двухпанельный Split Review Workbench (горячие клавиши `J`/`K`, блок «Общие файлы работы» с автопереключением страницы и подсветкой OCR-области `bbox`, карточка распознавания, баллы, вердикты, комментарии в Markdown + KaTeX, цикл доработки `needs_revision`).
  - SVG-аннотации поверх фото решений (`pin` и `rect` в нормализованных координатах).
  - Карточка ученика с тепловой картой освоения тем, учебным планом, группами учеников (`GroupsPanel` + массовое назначение работ), курсами, переиспользуемым банком заданий (63 стартовые задачи из `content/bank/starter-bank.json` + импортер `scripts/import-library.ts`) и конструктором домашних работ из банка (`HomeworkFromBankDialog`).
- **Уроки (`/notes`), SVG-диаграммы и личные заметки**: 14 кураторских уроков в `content/notes/` синхронизируются автоматически. Поддерживаются Markdown + KaTeX, авто-оглавление, поиск, векторные SVG-графики (` ```plot `) и чертежи (` ```geometry `), отметка «Изучено» и заметки с привязкой к выделенному тексту.
- **Совместимость, безопасность и CI**: сохранены публичные `/api/homework`, `/api/notes`, `/api/submit`, кабинет `/admin`, CLI-инструменты, ролевой MCP-сервер (`/api/mcp`: 17 инструментов преподавателя/админа и 11 личных инструментов ученика), GitHub Actions CI (`.github/workflows/ci.yml`), проверка восстановления бэкапов (`deploy/backup.sh --verify`) и мониторинг (`deploy/health-check.sh`).

## Запуск локально

Нужен Bun 1.4+ (для локальных Python-скраперов и OCR-воркера дополнительно Python 3.11+).

```sh
bun install
bun run dev
```

Откройте http://localhost:5173. API обслуживается тем же процессом Vite: `dev/dev-api.ts` поднимает PGlite, запускает миграции `0001..0017`, синхронизирует уроки и стартовый банк заданий и монтирует Hono-приложение на `/api/*` и `/.well-known/*`.

- Локальная база лежит в `.dev/pgdata`, загрузки — в `.dev/uploads` (в `.gitignore`). Сбросить локальные данные: удалить папку `.dev`.
- В dev-режиме при пустой таблице `users` создаются демо-аккаунты (пароль `demo1234`):
  - `student@math.local` — Софья Орлова (`student`)
  - `student2@math.local` — Иван Кузнецов (`student`)
  - `teacher@math.local` — Мария Петровна (`teacher`)
  - `admin@math.local` — Администратор (`admin`)
- Ключ админки берётся из `ADMIN_SECRET` в `.env.local` (локальный fallback: `local-dev-admin-secret-0123456789abcdef`); `TUTOR_SECRET` включает глобальный доступ к `/api/tutor/*` и `/api/mcp`.

Проверки:

```sh
bun run typecheck  # tsc -p tsconfig.json --noEmit && tsc -p tsconfig.server.json --noEmit
bun run test       # bun test (все наборы в tests/*.test.ts)
bun run build      # typecheck + production-сборка в dist/
bun run check      # typecheck + test + build одной командой
bun run mcp:smoke  # проверка MCP-сервера (BASE=http://localhost:5173/api/mcp)
```

## Деплой (Docker Compose)

Production запускается в Docker Compose (`oven/bun:1-alpine`) за обратным прокси (Nginx / Nginx Proxy Manager / Caddy). Все домены, почта, S3 и Telegram настраиваются через `.env` — см. шаблон [`.env.example`](./.env.example).

```sh
cp .env.example .env
# заполните секреты и домены в .env
./deploy/setup.sh        # первичная настройка роли/БД в PostgreSQL и запуск
./deploy/update.sh       # обновление из origin/main, пересборка и ожидание /api/health
./deploy/backup.sh       # дамп Postgres + локальные загрузки/опц. S3 + --verify + ротация
./deploy/health-check.sh # cron-проверка /api/health (и опц. лендинга) с алертами в Telegram
```

- Контейнер: `anymath` (образ `anymath:local`), порт `8095`, внешняя сеть `proxy`, том загрузок `anymath_uploads:/data/uploads` (fallback, если не заданы `S3_*`).
- База: PostgreSQL 16 (`PG_HOST` / `DATABASE_URL` в `.env`).
- Объектное хранилище (опционально): любой S3-совместимый сервер (RustFS, MinIO, AWS S3) через `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`. Проверка: `docker exec anymath bun scripts/s3-smoke.ts`.
- Разделение лендинга и приложения (опционально): задайте `LANDING_HOST`, `LANDING_URL` и `APP_URL` в `.env` (и при необходимости `LEGACY_LANDING_HOSTS` / `LEGACY_APP_HOSTS` для `301`-редиректов). Если переменные не заданы, платформа работает на одном домене; локальный просмотр лендинга — http://localhost:5173/landing.
- Внешний GPU OCR-воркер (опционально): инструкция в [`scripts/ocr-worker/README.md`](./scripts/ocr-worker/README.md).

## Формат домашней работы

```json
{
  "title": "Дроби и уравнения",
  "description": "Тренировка",
  "questions": [
    {
      "id": "q1",
      "number": "1.1",
      "type": "fraction",
      "topic": "Дроби",
      "prompt": "Сократи дробь $\\frac{2}{4}$",
      "answer": "1/2",
      "hint": "Раздели числитель и знаменатель на 2."
    },
    {
      "id": "q2",
      "type": "expression",
      "topic": "Алгебра",
      "prompt": "Упрости выражение $2(x + 3) - x$",
      "answer": "x + 6",
      "variables": ["x"]
    },
    {
      "id": "q3",
      "type": "group",
      "number": "2",
      "topic": "Геометрия",
      "prompt": "Реши задачу по пунктам и прикрепи фото тетради.",
      "subquestions": [
        { "id": "q3a", "number": "2а", "type": "number", "prompt": "Найди сторону $a$.", "answer": 5 },
        { "id": "q3b", "number": "2б", "type": "open", "prompt": "Докажи подобие треугольников.", "maxPoints": 2 }
      ]
    }
  ]
}
```

- `type`: `choice`, `number`, `fraction`, `expression`, `open` или `group` (с `subquestions`).
- `choice`: `options` от 2 до 10 уникальных строк, `answer` — одна из них.
- `number`: `answer` — конечное число.
- `fraction`: `answer` — строка `"a/b"` с целыми `a` и `b`, `b ≠ 0`.
- `expression`: `answer` — алгебраическое выражение (эквивалентность проверяется численно на области определения, необязательные `variables` и `placeholder`).
- `open`: необязательные `rubric`, `modelAnswer`, `maxPoints` (проверяется преподавателем вручную).
- Формулы пишутся в LaTeX между `$...$` или `$$...$$` (в JSON обратный слэш удваивается).

## CLI и MCP-интеграция

Локальный CLI (`TUTOR_SECRET` и `SITE_URL`, по умолчанию `http://localhost:5173`):

```sh
bun scripts/tutor.ts results        # сводка по попыткам и темам
bun scripts/tutor.ts homework       # опубликованные работы
bun scripts/tutor.ts publish homework.json
bun scripts/sync-notes.ts           # синхронизация content/notes/**/*.md
bun scripts/seed-bank.ts            # заполнение question_bank из content/bank/starter-bank.json
bun scripts/import-library.ts       # импорт задач из локальной library/ в банк заданий
bun scripts/s3-smoke.ts             # проверка подключения к S3 или локальному хранилищу
```

Удалённый MCP-сервер доступен по адресу `<APP_URL>/api/mcp` и поддерживает **OAuth 2.1 + PKCE (`S256`) + Dynamic Client Registration** (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/authorize`, `/api/oauth/*`), а также универсальные персональные ключи (`student`, `teacher`, `admin` — создаются в `/profile`) и глобальный `TUTOR_SECRET` через `Authorization: Bearer <TOKEN>` или `?key=<TOKEN>`.

- **Преподаватель / админ / `TUTOR_SECRET` (17 инструментов):** `list_homeworks`, `get_homework`, `list_submissions`, `publish_homework`, `delete_submission`, `delete_all_submissions`, `list_notes`, `get_note`, `publish_note`, `update_note`, `delete_note`, `list_students`, `get_student_mastery`, `list_review_queue`, `create_assignment`, `manage_study_plan`, `list_question_bank`.
- **Ученик (11 личных инструментов):** `get_my_profile_and_plan`, `list_my_assignments`, `get_my_assignment`, `list_my_submissions`, `get_my_submission`, `get_my_mastery`, `list_lessons`, `get_lesson`, `list_my_lesson_notes`, `save_my_lesson_note`, `delete_my_lesson_note`.

Пакет плагина для ИИ-ассистентов находится в [`plugins/anymath/`](./plugins/anymath/).

## Структура

| Путь | Что там |
|---|---|
| `src/landing/`, `public/` | Лендинг, песочница `/try`, `/privacy`, `/terms` и PWA (`manifest.webmanifest`, `sw.js`, иконки) |
| `src/workspace/` | Рабочее место ученика: боковая панель, вкладки, режим «Рядом» |
| `src/platform/` | Авторизация, профиль (`/profile`), учебный план, FSRS + 1-клик тренировка, фото/`Ctrl+V`/QR-загрузка, просмотр проверенной работы, уведомления и OAuth-подключения |
| `src/teacher/` | Кабинет преподавателя: очередь проверки, Split Review Workbench с OCR-подсветкой `bbox`, SVG-аннотации, ученики, группы, курсы, банк заданий, конструктор работ, инвайты и пользователи |
| `src/student/`, `src/notes/`, `src/admin/` | Лист заданий (самооценка, `MathKeypad`, `expression`/`open`/`group`, общий блок файлов), каталог/читалка 14 уроков с заметками и классическая админка `/admin` |
| `src/math/` | Парсеры LaTeX, Markdown AST, YAML frontmatter, алгебраический движок `expression.ts`, SVG-диаграммы (`plot`/`geometry`) и рендер KaTeX |
| `server/` | Hono-монолит, `modules/*` (вкл. `ocr`, `oauth`, `push`, `groups`, `telegram-bot`, `reminders`), `shared/*`, `migrations/0001..0017`, `mcp*.ts`, `notes-sync.ts` |
| `dev/dev-api.ts` | Локальный API на PGlite и вотчер уроков для `vite dev` |
| `lib.ts`, `tests/` | Общая валидация/оценивание и 11 наборов тестов (`tests/*.test.ts`, `bun test`) |
| `content/`, `homework-01.json` | 14 уроков (`content/notes/`), стартовый банк из 63 заданий (`content/bank/`) и стартовая работа |
| `scripts/`, `plugins/anymath/`, `deploy/`, `.github/workflows/ci.yml` | CLI, GPU OCR-воркер, локальные скраперы, MCP-плагин, скрипты деплоя/бэкапов/мониторинга и CI |
