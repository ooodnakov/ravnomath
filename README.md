# AnyMath

Сайт домашних работ по математике: задания с выбором ответа, числовым и дробным ответом, подсказки, самооценка, пропуск задач, серверная проверка и закрытый кабинет преподавателя с разбором по темам.

Фронтенд: React 19 + TypeScript + Base UI, сборка Vite, пакетный менеджер Bun.
Бэкенд: Node.js 22 (`server/app.js`), Postgres. Production — Docker Compose на домашнем сервере `production-host`, база в общем контейнере `postgres`.
Локально: та же серверная логика работает на встроенном Postgres (PGlite), боевая база не затрагивается.

## Возможности

- Список работ и лист заданий с черновиком в браузере.
- Раздел конспектов (`/notes`) с темами, поиском, оглавлением, Markdown-форматированием и формулами KaTeX.
- Типы заданий: `choice`, `number`, `fraction`. Дробный ответ вводится числителем и знаменателем; равнозначные дроби (1/2 и 2/4) считаются верными.
- Формулы в условиях, вариантах, подсказках и конспектах: LaTeX между `$...$` или `$$...$$`, рендер через KaTeX.
- Самооценка по каждому заданию: «Сама», «С подсказкой», «Не поняла». Открытие подсказки фиксируется автоматически.
- Пропуск отдельных заданий и частичная отправка остальных.
- Кабинет преподавателя: результат по темам, разбор каждого ответа, комментарии к заданиям, история прогресса по темам, редактор конспектов с предпросмотром.
- Удаление отдельной попытки с подтверждением и полная очистка ответов через MCP.
- Конструктор домашней работы без JSON и импорт JSON.
- MCP-сервер и плагин для ChatGPT: чтение результатов, публикация, удаление ответов.
- Отдельный токен для ассистента: доступ к `/api/tutor/*` и `/api/mcp` без ключа администратора.

## Запуск локально

Нужны Bun и Node.js 22+.

```sh
bun install
bun run dev
```

Откройте http://localhost:5173. API обслуживается тем же процессом Vite: `dev/dev-api.mjs` поднимает PGlite и монтирует `server/handler.js` на `/api/*`.

- Локальная база лежит в `.dev/pgdata` и не коммитится. Удалить её: `rm -rf .dev`.
- При первом запросе создаются таблицы и публикуется `homework-01.json`.
- Ключ админки берётся из `ADMIN_SECRET` в `.env.local`; если переменной нет, используется локальный ключ `local-dev-admin-secret-0123456789abcdef`.
- `TUTOR_SECRET` в `.env.local` включает локальный доступ ассистента к `/api/tutor/*`.

Проверки:

```sh
bun run test      # тесты проверки и оценивания (node --test)
bun run typecheck # tsc --noEmit
bun run build     # typecheck + production-сборка в dist/
```

## Деплой

Production живёт на домашнем сервере `production-host` (`~/Projects/anymath`), в Docker Compose, за Nginx Proxy Manager. Vercel и Neon не используются.

Первичная настройка на сервере (идемпотентно: создаёт роль и базу `anymath` в общем контейнере `postgres`, генерирует `.env`, собирает и запускает контейнер):

```sh
cd ~/Projects/anymath
./deploy/setup.sh
```

Обновление после пуша в `main`:

```sh
cd ~/Projects/anymath && ./deploy/update.sh
```

Скрипт делает `git reset --hard origin/main`, пересобирает образ и перезапускает контейнер.

- Контейнер: `anymath` (образ `anymath:local`).
- Порт внутри Docker-сети: `8095`.
- База: `postgres:5432`, база и роль `anymath`.
- Сеть: внешняя `proxy`, чтобы Nginx Proxy Manager видел контейнер по имени.

Внешний домен в Nginx Proxy Manager: forward hostname `anymath`, forward port `8095`, схема `http`.

Переменные окружения лежат в `~/Projects/anymath/.env` (не в git):

- `ANYMATH_DB_PASSWORD` — пароль роли `anymath`;
- `ADMIN_SECRET` — ключ админки, минимум 32 символа;
- `TUTOR_SECRET` — ключ ассистента и MCP, минимум 32 символа.

Схема обновляется идемпотентно при первом запросе: добавляются колонки `skipped`, `self_checks`, `hints_opened`, `comments`, а опубликованной первой работе проставляются темы и LaTeX.

Необязательно: `PORT` (по умолчанию 8095), `PG_POOL_MAX` (10), `STATIC_DIR` (`dist`).

## Формат домашней работы

```json
{
  "title": "Дроби",
  "description": "Тренировка",
  "questions": [
    {
      "id": "q1",
      "type": "fraction",
      "topic": "Дроби",
      "prompt": "Сократи дробь 2/4",
      "answer": "1/2",
      "hint": "Раздели числитель и знаменатель на 2."
    }
  ]
}
```

- `type`: `choice`, `number` или `fraction`.
- `choice`: `options` от 2 до 10 уникальных строк, `answer` — одна из них.
- `number`: `answer` — конечное число.
- `fraction`: `answer` — строка `"a/b"` с целыми `a` и `b`, `b ≠ 0`.
- `topic` необязателен; задания без темы попадают в «Без темы».
- `hint` необязателен.
- Формулы пишутся в LaTeX между `$...$`: `Найди $\\frac{3}{5}$ от 200`. В JSON обратный слэш удваивается: `"prompt": "Найди $\\\\frac{3}{5}$"`. Двойные доллары `$$...$$` дают выключную формулу.

Опубликованные работы не редактируются. Правка `homework-01.json` в Git не меняет уже созданную работу: сид вставляется только при отсутствии записи `initial-homework-01`.

## Доступ ассистента

Скрипт `scripts/tutor.mjs` использует `TUTOR_SECRET` и `SITE_URL` (по умолчанию production-адрес):

```sh
bun scripts/tutor.mjs results        # сводка по попыткам и темам
bun scripts/tutor.mjs results --json # сырые данные
bun scripts/tutor.mjs homework       # опубликованные работы
bun scripts/tutor.mjs publish homework.json
```

Токен даёт только чтение результатов, публикацию и удаление ответов через MCP. Он не открывает админку и не совпадает с `ADMIN_SECRET`. Храните его в `.env.local` или в окружении, не коммитьте.

## ChatGPT-плагин

Плагин устроен как удалённый MCP-сервер; адрес — `https://legacy.example.com/api/mcp?key=<TUTOR_SECRET>`.

Готовый пакет лежит в `plugins/anymath`:

- `plugin.json` — манифест плагина;
- `mcp.json` — подключение к серверу с плейсхолдером вместо ключа;
- `skills/anymath-homework/SKILL.md` — инструкции для модели: как смотреть результаты и публиковать домашку;
- `README.md` — как подключить в ChatGPT.

Перед подключением замените в `plugins/anymath/mcp.json` домен на тот, что настроен в Nginx Proxy Manager, и вставьте `TUTOR_SECRET` из `~/Projects/anymath/.env`.

Подключение: ChatGPT → Plugins → плюс → Add custom MCP server → вставить адрес с вашим `TUTOR_SECRET` → Create as a plugin. Запись/удаление доступны на Business и Enterprise; на Pro — только чтение.

Инструменты MCP: `list_homeworks`, `get_homework`, `list_submissions`, `publish_homework`, `delete_submission`, `delete_all_submissions` (требует `confirm: "DELETE"`), `list_notes`, `get_note`, `publish_note`, `update_note`, `delete_note`. Локальная проверка: `BASE=http://localhost:5173/api/mcp bun scripts/mcp-smoke.mjs`.

Удаление в админке: у каждой попытки кнопка с корзиной и диалогом подтверждения. Тестовые ответы можно убрать по одному через `/api/admin/delete` или `bun scripts/tutor.mjs delete <id>` с `ADMIN_SECRET`.

## Структура

| Путь | Что там |
|---|---|
| `index.html`, `src/` | React-приложение |
| `src/student/` | Список работ, лист заданий, типы ответов, самооценка, пропуск, черновики |
| `src/notes/` | Каталог конспектов по темам, поиск, чтение с оглавлением |
| `src/admin/AdminApp.tsx` | Вход, оболочка, вкладки, загрузка данных |
| `src/admin/ResultsView.tsx` | Результаты, темы, комментарии |
| `src/admin/ProgressView.tsx` | История прогресса по темам |
| `src/admin/HomeworkEditor.tsx` | Конструктор заданий и JSON-импорт |
| `src/admin/NotesManager.tsx` | Управление конспектами и Markdown+KaTeX редактор |
| `src/math/MathText.tsx` | Рендер LaTeX через KaTeX |
| `src/math/MathMarkdown.tsx` | Рендер Markdown + KaTeX для конспектов |
| `src/math/parse.js`, `src/math/markdown.js` | Разбор `$...$`/`$$...$$` и Markdown AST |
| `server/mcp.js` | MCP-сервер для ChatGPT: инструменты и авторизация |
| `server/app.js` | HTTP-сервер: API, MCP, статика SPA |
| `server/db.js` | Пул node-postgres и sql-шим |
| `dev/dev-api.mjs` | Локальный API на PGlite (только vite dev) |
| `scripts/mcp-smoke.mjs` | Локальная проверка MCP-сервера |
| `plugins/anymath/` | Пакет ChatGPT-плагина |
| `docker-compose.yml`, `Dockerfile` | Production-образ и сервис |
| `deploy/setup.sh`, `deploy/update.sh` | Первичная настройка и обновление |
| `src/styles.css` | Токены, типографика, общие примитивы |
| `server/handler.js` | Маршруты API, работа с базой, авторизация |
| `scripts/tutor.mjs` | CLI ассистента для результатов и публикации |
| `lib.js` | Проверка структуры заданий и оценивание |
| `homework-01.json` | Первая работа: публикуется при пустой базе |
| `notes-01.json` | Стартовые конспекты: добавляются один раз при пустой таблице `notes` |
| `scripts/schema.sql` | SQL-схема |
| `test.js` | Тесты проверки заданий и ответов |

## Ограничения

- Публичный `/api/submit` не имеет rate limit: спам-защиту нужно настраивать отдельно.
- Черновики хранятся в `localStorage` браузера.
- Локальный PGlite не является копией production: данные окружений не пересекаются.
