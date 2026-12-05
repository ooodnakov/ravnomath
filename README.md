# AnyMath

Сайт домашних работ по математике: задания с выбором ответа и числовым ответом, подсказки, серверная проверка и закрытый кабинет преподавателя.

Фронтенд: React 19 + TypeScript + Base UI, сборка Vite, пакетный менеджер Bun.
Бэкенд: serverless-функции Vercel (`api/`), Neon Postgres в production.
Локально: та же серверная логика работает на встроенном Postgres (PGlite), боевая база не затрагивается.

## Запуск локально

Нужны Bun и Node.js 22.12+.

```sh
bun install
bun run dev
```

Откройте http://localhost:5173. API обслуживается тем же процессом Vite: `dev/dev-api.mjs` поднимает PGlite и монтирует `server/handler.js` на `/api/*`.

- Локальная база лежит в `.dev/pgdata` и не коммитится. Удалить её: `rm -rf .dev`.
- При первом запросе создаются таблицы и публикуется `homework-01.json`.
- Ключ админки берётся из `ADMIN_SECRET` в `.env.local`. Если переменной нет, используется локальный ключ `local-dev-admin-secret-0123456789abcdef`; он годится только для localhost.
- Production-переменные можно подтянуть командой `vercel env pull .env.local --environment=development`. Секретный `ADMIN_SECRET` из Vercel не скачивается, поэтому локальный ключ задаётся отдельно.

Проверки:

```sh
bun run test      # тесты lib.js (node --test)
bun run typecheck # tsc --noEmit
bun run build     # typecheck + production-сборка в dist/
```

## Деплой

Проект Vercel: `owner/anymath`. Репозиторий привязан к проекту, push в `main` запускает production-деплой.

```sh
git push origin main
```

Vercel выполняет `bun install`, затем `bun run build` (TypeScript + Vite) и раздаёт `dist/`. Функции из `api/` деплоятся отдельно и работают на Node.js.

`vercel.json` задаёт команды сборки, `outputDirectory: dist` и rewrite `/admin` → `/index.html`, чтобы админка открывалась по прямому адресу. SPA определяет маршрут по `location.pathname`.

Нужные production-переменные:

- `DATABASE_URL` — подключение к Neon;
- `ADMIN_SECRET` — не короче 32 символов.

## Структура

| Путь | Что там |
|---|---|
| `index.html`, `src/` | React-приложение: страница ученицы и админка |
| `src/student/` | Список работ, лист заданий, черновики, отправка |
| `src/admin/` | Вход, результаты, публикация, список работ |
| `src/styles.css` | Токены, типографика, общие примитивы |
| `server/handler.js` | Маршруты API, работа с базой, авторизация |
| `api/[...path].js` | Vercel-адаптер: Neon + `server/handler.js` |
| `api/admin/*.js` | Маршруты админки для Vercel |
| `dev/dev-api.mjs` | Локальный API на PGlite |
| `lib.js` | Проверка структуры заданий и оценивание |
| `homework-01.json` | Первая работа: публикуется при пустой базе |
| `scripts/schema.sql` | SQL-схема |
| `test.js` | Тесты проверки заданий и ответов |

Опубликованные работы хранятся в Postgres. Правка `homework-01.json` в Git не обновляет уже созданную работу: сид вставляется только при отсутствии записи `initial-homework-01`. Новые работы публикуются через админку.

Работы не редактируются после публикации, поэтому старые попытки сохраняют исходные условия и ответы. Каждая отправка создаёт новую попытку; правильность ответов ученице не показывается.

## Добавление типа задания

1. `lib.js` — разрешить тип, проверить формат ответа и сравнение.
2. `src/types.ts` — расширить union `Question`.
3. `src/student/` — отрисовать ввод.
4. `src/admin/` — показать ответ в результатах.
5. `test.js` — покрыть проверку и оценивание.

## Ограничения

- Публичный `/api/submit` не имеет rate limit: спам-защиту нужно настраивать отдельно.
- Черновики хранятся в `localStorage` браузера.
- Локальный PGlite не является копией production: данные окружений не пересекаются.
