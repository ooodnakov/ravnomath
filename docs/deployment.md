# Деплой и эксплуатация

Production запускается в Docker Compose (`oven/bun:1-alpine`, порт `8095`) за обратным прокси (Nginx, Nginx Proxy Manager или Caddy) с PostgreSQL 16 и опциональным S3-совместимым хранилищем.

## Быстрый старт на сервере

```sh
cp .env.example .env
# заполните секреты, подключение к PostgreSQL и домены в .env
./deploy/setup.sh
```

Скрипты в [`deploy/`](../deploy/):

| Скрипт | Назначение |
| --- | --- |
| `./deploy/setup.sh` | Первичная настройка роли и базы `anymath` в PostgreSQL, генерация `.env`, сборка и запуск контейнера |
| `./deploy/update.sh` | Обновление из `origin/main`, пересборка образа, перезапуск и ожидание `/api/health` (до 30 с) |
| `./deploy/backup.sh` | Дамп PostgreSQL, архив локальных загрузок или снимок S3 (автоматически при заданных `S3_*` / `S3_RCLONE_SOURCE`), опциональная проверка восстановления (`--verify` / `--verify-only`), ротация и алерты в Telegram |
| `./deploy/health-check.sh` | Cron-проверка `/api/health` и опционального лендинга с дедупликацией алертов в Telegram |
| `./deploy/import-bank.sh` | Импорт валидированного JSON-банка заданий в работающий контейнер (`--upsert` по умолчанию), локально на сервере или по SSH с gzip-потоком и выводом сводки по БД |

После первого запуска создайте первого администратора через `POST /api/auth/bootstrap-admin` с заголовком `Authorization: Bearer <ADMIN_SECRET>` (эндпоинт работает только пока в базе нет ни одного администратора).

## Переменные окружения

Полный шаблон находится в [`.env.example`](../.env.example). Основные группы:

- **Обязательные секреты (≥ 32 символов):** `ANYMATH_DB_PASSWORD`, `ADMIN_SECRET`, `TUTOR_SECRET`, `MEDIA_SIGNING_SECRET`.
- **PostgreSQL:** `PG_HOST` / `PG_CONTAINER` (по умолчанию `postgres`) или явный `DATABASE_URL`, опционально `PG_POOL_MAX` (`10`).
- **Домены и маршрутизация:** `LANDING_HOST`, `LANDING_URL`, `APP_URL`, опционально `LEGACY_LANDING_HOSTS` и `LEGACY_APP_HOSTS` (для `301`-редиректов со старых доменов с сохранением `/api/*`), `PUBLIC_SIGNUP_ENABLED` (`true`).
  - Если `LANDING_HOST` и `APP_URL` не заданы, платформа работает на одном домене; лендинг доступен по `/landing`.
  - Если заданы разные домены, `LANDING_HOST` отдаёт лендинг, `/try`, `/privacy` и `/terms`, а маршруты приложения перенаправляет `302` на `APP_URL`.
- **Хранилище файлов (`S3_*`):** любой S3-совместимый сервер (RustFS, MinIO, AWS S3) через `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, `S3_PREFIX`, `S3_VIRTUAL_HOSTED_STYLE`. Без настроек S3 используется локальный том `/data/uploads`. Проверка:
  ```sh
  docker exec anymath bun scripts/s3-smoke.ts
  ```
- **Почта (SMTP implicit TLS):** `SMTP_HOST`, `SMTP_PORT` (`465`), `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SUPPORT_EMAIL` — включает подтверждение почты, сброс пароля и email-уведомления.
- **Telegram:** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_HANDLE`, `TELEGRAM_BOT_MODE` (`polling` по умолчанию — исходящий HTTPS long polling, работает за NAT/фаерволами без входящего доступа от Telegram; либо `webhook` с регистрацией через `POST /api/admin/telegram/set-webhook`), `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_LOGIN_CLIENT_ID`, `TELEGRAM_LOGIN_CLIENT_SECRET`, `ALERT_TELEGRAM_CHAT_ID`, а также опциональные `TELEGRAM_AI_BASE_URL`, `TELEGRAM_AI_API_KEY`, `TELEGRAM_AI_MODEL`. `POST /api/admin/telegram/start-polling` переключает бота на polling (удаляет вебхук и обновляет команды), `POST /api/admin/telegram/set-webhook` регистрирует вебхук (`message` и `callback_query`) и меню команд бота (`setMyCommands`); пользователи привязывают Telegram в `/profile` через OIDC или одноразовую deep-link ссылку (`POST /api/auth/telegram/link-code`).
- **Web Push:** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (если не заданы, пара ключей генерируется автоматически и сохраняется в таблице `app_settings`).
- **Внешний GPU OCR-воркер:** `OCR_WORKER_SECRET` (≥ 32 символов). Инструкция по запуску pull-воркера на ПК с GPU находится в [`scripts/ocr-worker/README.md`](../scripts/ocr-worker/README.md).
- **Внешний каталог контента:** опциональные `CONTENT_HOST_DIR` (по умолчанию `./content`, монтируется в контейнер как `/app/content:ro`), `CONTENT_DIR`, `NOTES_DIR`, `STARTER_BANK_PATH`, `INITIAL_HOMEWORK_PATH`. Если в `CONTENT_HOST_DIR` клонирован отдельный git-репозиторий с уроками и заданиями, `./deploy/update.sh` автоматически обновляет его через `git pull --ff-only`.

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

- Контейнер: `anymath`, образ `anymath:local`, порт `8095`, внешняя сеть `proxy` (переопределяется в `docker-compose.yml`).
- Проксируйте домены на `http://anymath:8095` без кэширования HTML/API (`Cache Assets` отключён; `/assets/*` отдаются сервером с `immutable`, а `/sw.js` и HTML — с `no-cache`).
- Эндпоинт `GET /api/health` санитизирован и не раскрывает внутренние ошибки БД или параметры хранилища.
