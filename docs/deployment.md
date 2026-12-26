# Деплой и эксплуатация

Production-экземпляр запускается в Docker Compose (`oven/bun:1-alpine`, порт `8095`) за обратным прокси (Nginx, Nginx Proxy Manager или Caddy) с PostgreSQL 16 и опциональным S3-совместимым хранилищем. Внешние облачные платформы вроде Vercel или Neon не используются.

## Быстрый старт на сервере

```sh
cp .env.example .env
# заполните секреты, подключение к PostgreSQL и домены в .env
./deploy/setup.sh
```

Скрипты в [`deploy/`](https://github.com/ooodnakov/ravnomath/tree/main/deploy):

| Скрипт | Назначение |
| --- | --- |
| `./deploy/setup.sh` | Первичная настройка роли и базы `anymath` в PostgreSQL, генерация `.env`, сборка и запуск контейнера |
| `./deploy/update.sh` | Обновление из `origin/main`, пересборка образа, перезапуск, ожидание `/api/health` (до 30 с) и `git pull --ff-only` для внешнего каталога контента |
| `./deploy/backup.sh` | Дамп PostgreSQL, архив локальных загрузок или снимок S3 (автоматически при заданных `S3_*` / `S3_RCLONE_SOURCE`), опциональная проверка восстановления (`--verify` / `--verify-only`), ротация и алерты в Telegram |
| `./deploy/health-check.sh` | Cron-проверка `/api/health` и опционального лендинга с дедупликацией алертов в Telegram |
| `./deploy/import-bank.sh` | Импорт валидированного JSON-банка заданий в работающий контейнер (`--upsert` по умолчанию), локально на сервере или по SSH с gzip-потоком и выводом сводки по БД |

После первого запуска создайте первого администратора через `POST /api/auth/bootstrap-admin` с заголовком `Authorization: Bearer <ADMIN_SECRET>`. Эндпоинт активен только пока в базе нет ни одного администратора.

## Переменные окружения

Полный шаблон конфигурации хранится в корневом файле [`.env.example`](https://github.com/ooodnakov/ravnomath/blob/main/.env.example); рабочий `.env` никогда не коммитится в репозиторий. Секреты рекомендуется генерировать командой `openssl rand -hex 32`.

<!-- #region environment -->
### Обязательные секреты

Все bearer-секреты должны быть длиной не менее 32 символов и проверяются на сервере через `sha256` и `timingSafeEqual`.

| Переменная | Назначение |
| --- | --- |
| `ANYMATH_DB_PASSWORD` | Пароль роли PostgreSQL `anymath` |
| `ADMIN_SECRET` | Секрет для первичного `POST /api/auth/bootstrap-admin` и административных операций |
| `TUTOR_SECRET` | Сервисный административный ключ для CLI (`scripts/tutor.ts`) и MCP |
| `MEDIA_SIGNING_SECRET` | Подпись HMAC для временных ссылок на вложения и OCR |

### PostgreSQL

| Переменная | Значение по умолчанию / описание |
| --- | --- |
| `PG_HOST` / `PG_CONTAINER` | По умолчанию `postgres` в Docker-сети |
| `DATABASE_URL` | Явная строка подключения `postgresql://anymath:password@postgres:5432/anymath` |
| `PG_POOL_MAX` | Размер пула соединений (по умолчанию `10`) |

### Домены и маршрутизация

| Переменная | Описание |
| --- | --- |
| `LANDING_HOST`, `LANDING_URL` | Домен и URL публичного лендинга |
| `APP_URL` | Основной URL приложения |
| `LEGACY_LANDING_HOSTS`, `LEGACY_APP_HOSTS` | Старые домены для `301`-редиректов с сохранением `/api/*` |
| `PUBLIC_SIGNUP_ENABLED` | Открытая регистрация пользователей (по умолчанию `true`) |

Правила маршрутизации (`server/shared/host-routing.ts`):
- Если `LANDING_HOST` и `APP_URL` не заданы, платформа работает на одном домене, а лендинг открывается по `/landing`.
- Если заданы разные домены, `LANDING_HOST` отдаёт лендинг, `/try`, `/privacy` и `/terms`, а остальные маршруты приложения перенаправляет `302` на `APP_URL`.

### Хранилище файлов (`S3_*`)

При отсутствии настроек `S3_*` файлы сохраняются в локальный том `/data/uploads`. Поддерживаются RustFS, MinIO, AWS S3 и другие S3-совместимые хранилища:

| Переменная | Описание |
| --- | --- |
| `S3_ENDPOINT` | URL S3-сервера (например, `http://s3:9000`) |
| `S3_BUCKET` | Имя бакета |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Ключи доступа |
| `S3_REGION` | Регион (по умолчанию `us-east-1`) |
| `S3_PREFIX` | Опциональный префикс ключей внутри бакета |
| `S3_VIRTUAL_HOSTED_STYLE` | `true` или `false` (по умолчанию `false`) |

### Почта (SMTP implicit TLS)

Включает подтверждение адреса, сброс пароля и email-уведомления:

| Переменная | Описание |
| --- | --- |
| `SMTP_HOST`, `SMTP_PORT` | Хост и порт implicit TLS (по умолчанию `465`) |
| `SMTP_USER`, `SMTP_PASS` | Учётные данные SMTP (поддерживается fallback `MAIL_PASSWORD` для пароля) |
| `SMTP_FROM`, `SUPPORT_EMAIL` | Адрес отправителя и контакт поддержки |

### Telegram, Web Push и OCR

| Группа | Переменные |
| --- | --- |
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_HANDLE`, `TELEGRAM_BOT_MODE` (`polling` по умолчанию — исходящий HTTPS без входящих запросов от серверов Telegram; либо `webhook` через `POST /api/admin/telegram/set-webhook`), `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_LOGIN_CLIENT_ID`, `TELEGRAM_LOGIN_CLIENT_SECRET`, `ALERT_TELEGRAM_CHAT_ID`, `TELEGRAM_CHAT_NOTIFY_DELAY_SEC`, опционально `TELEGRAM_AI_BASE_URL`, `TELEGRAM_AI_API_KEY`, `TELEGRAM_AI_MODEL`. `POST /api/admin/telegram/start-polling` переводит бота в режим polling и обновляет команды, `POST /api/admin/telegram/set-webhook` регистрирует вебхук (`message`, `callback_query`) и меню команд бота (`setMyCommands`); пользователи привязывают Telegram в `/profile` через OIDC или одноразовую deep-link ссылку (`POST /api/auth/telegram/link-code`). |
| Web Push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (если не заданы, ключи генерируются автоматически и сохраняются в таблице `app_settings`). |
| GPU OCR | `OCR_WORKER_SECRET` (≥ 32 символов) для внешнего pull-воркера (`scripts/ocr-worker/worker.py`). |
| Внешний контент | `CONTENT_HOST_DIR` (каталог на хосте, по умолчанию `./content`, монтируется в контейнер как `/app/content:ro`), `CONTENT_DIR`, `NOTES_DIR`, `STARTER_BANK_PATH`, `INITIAL_HOMEWORK_PATH`, `TEXTBOOKS_PATH`. |

### Локальная разработка

Эти переменные действуют только для локального стенда (`bun run dev` и CLI `scripts/dev.ts`); production-контейнер их не использует.

| Переменная | Описание |
| --- | --- |
| `ANYMATH_DEV_DIR` | Каталог локальных данных вместо `.dev`: файловая PGlite (`pgdata`), загрузки по умолчанию (`uploads`) и блокировка БД (`db.lock`). Работает для `bun run dev`, `doctor`, `db:status`, `dev:seed`, `dev:reset --confirm`. |
| `DEV_EXTERNAL_DELIVERY` | `true`/`1` разрешает в dev-режиме внешние интеграции (SMTP, Telegram, Web Push и S3) через настроенные учётные данные. Используйте отдельные тестовые ключи и бакет. По умолчанию внешние уведомления из `bun run dev` подавляются; в production значение запрещено. |
| `UPLOAD_DIR` | Явный каталог локальных загрузок (по умолчанию `<ANYMATH_DEV_DIR>/uploads`). |
| `BASE`, `KEY`, `SUBMISSION_ID` | Параметры `mcp:smoke`: адрес `/api/mcp` (по умолчанию `http://localhost:5173/api/mcp`), ключ (`KEY` или `TUTOR_SECRET`) и сдача для сценария `--review`. |

<!-- #endregion environment -->
## Импорт банка заданий в production

Скрипт `./deploy/import-bank.sh` загружает валидированный файл банка (`valid-bank.json` или `.json.gz`) в работающий контейнер `APP_CONTAINER` (по умолчанию `anymath`), выполняет `bun scripts/bank/import.ts --in /tmp/... --upsert`, гарантированно удаляет временные файлы через `trap` и выводит актуальные счётчики таблицы `question_bank`:

```sh
# Локально на сервере
./deploy/import-bank.sh /path/to/valid-bank.json

# Удалённо с рабочей машины по SSH (с gzip-сжатием потока)
./deploy/import-bank.sh --remote user@server --remote-dir /path/to/anymath /path/to/valid-bank.json

# Проверка без записи в БД и фильтрация
./deploy/import-bank.sh --remote user@server --dry-run --grades 5-11 /path/to/valid-bank.json
```

Параметры хоста и контейнера можно передавать как флагами (`--remote`, `--remote-dir`, `--container`), так и переменными окружения (`REMOTE_HOST`, `REMOTE_DIR`, `APP_CONTAINER`).

## Обратный прокси и контейнер

- Контейнер: `anymath`, образ `anymath:local`, внутренний порт `8095`, внешняя сеть Docker `proxy` (переопределяется в `docker-compose.yml`).
- Целевая сборка совместима с ARM64 Docker-хостами: в серверных зависимостях нет x86-only нативных бинарников.
- Проксируйте домены на `http://anymath:8095` без кэширования HTML и API (`Cache Assets` отключён):
  - `/assets/*` отдаются самим приложением с `immutable`;
  - `/sw.js` и HTML отдаются с `no-cache`.
- Эндпоинт `GET /api/health` санитизирован и не раскрывает внутренние ошибки БД или параметры хранилища.

## Smoke-проверки и документация

Обе smoke-команды по умолчанию работают в режиме только чтения и не изменяют данные.

```sh
# MCP: только tools/list и read-only проверки
BASE=http://localhost:5173/api/mcp bun run mcp:smoke

# MCP: записывающие проверки с созданием и очисткой тестовых данных
bun run mcp:smoke --write

# MCP: сценарий ревью конкретной сдачи
SUBMISSION_ID=<id> bun run mcp:smoke --review

# Хранилище: проверка конфигурации и доступности без записи
bun run s3:smoke
docker exec anymath bun scripts/s3-smoke.ts

# Хранилище: тестовый цикл put -> exists -> get -> delete
bun run s3:smoke --write
```

- `mcp:smoke` требует `KEY` или `TUTOR_SECRET` и запущенный сервер. Без флагов выполняется только чтение; при заданном `SUBMISSION_ID` (или `--submission-id`) дополнительно читаются `get_submission` и `get_submission_photos`, но `review_submission` не вызывается. `--write` создаёт, обновляет и удаляет тестовые работу и конспект; `--review` вместе с `SUBMISSION_ID` вызывает `review_submission` (`--review-status` принимает `reviewed`, `needs_revision` или `in_review`, по умолчанию `in_review`; `--review-comment` задаёт итоговый комментарий).
- `s3:smoke` без флагов проверяет драйвер и `checkHealth()`: для S3 это только чтение, а для локального хранилища `checkHealth()` создаёт и сразу удаляет служебный пробный файл. `--write` дополнительно записывает временный объект в `_smoke/`, сверяет чтение и удаляет его.
- Документация MCP генерируется из runtime `tools/list` изолированного in-memory MCP: `bun run docs:mcp` обновляет `docs/mcp.md`, `bun run docs:mcp --check` проверяет актуальность без записи (используется в CI и при сборке документации). Для полной проверки локального стенда используйте `bun run doctor`.
