# Переменные окружения

Полный шаблон конфигурации хранится в корневом файле `.env.example` (рабочий `.env` никогда не коммитится в репозиторий). Секреты рекомендуется генерировать командой `openssl rand -hex 32`.

## Обязательные секреты

Все bearer-секреты должны быть длиной не менее 32 символов и проверяются на сервере через `sha256` и `timingSafeEqual`.

| Переменная | Назначение |
| --- | --- |
| `ANYMATH_DB_PASSWORD` | Пароль роли PostgreSQL `anymath` |
| `ADMIN_SECRET` | Секрет для первичного `POST /api/auth/bootstrap-admin` и административных операций |
| `TUTOR_SECRET` | Сервисный административный ключ для CLI (`scripts/tutor.ts`) и MCP |
| `MEDIA_SIGNING_SECRET` | Подпись HMAC для временных ссылок на вложения и OCR |

## PostgreSQL

| Переменная | Значение по умолчанию / описание |
| --- | --- |
| `PG_HOST` / `PG_CONTAINER` | По умолчанию `postgres` в Docker-сети |
| `DATABASE_URL` | Явная строка подключения `postgresql://anymath:password@postgres:5432/anymath` |
| `PG_POOL_MAX` | Размер пула соединений (по умолчанию `10`) |

## Домены и маршрутизация

| Переменная | Описание |
| --- | --- |
| `LANDING_HOST`, `LANDING_URL` | Домен и URL публичного лендинга |
| `APP_URL` | Основной URL приложения |
| `LEGACY_LANDING_HOSTS`, `LEGACY_APP_HOSTS` | Старые домены для `301`-редиректов с сохранением `/api/*` |
| `PUBLIC_SIGNUP_ENABLED` | Открытая регистрация пользователей (по умолчанию `true`) |

Правила маршрутизации (`server/shared/host-routing.ts`):
- Если `LANDING_HOST` и `APP_URL` не заданы, платформа работает на одном домене, а лендинг открывается по `/landing`.
- Если заданы разные домены, `LANDING_HOST` отдаёт лендинг, `/try`, `/privacy` и `/terms`, а остальные маршруты приложения перенаправляет `302` на `APP_URL`.

## Хранилище файлов (`S3_*`)

При отсутствии настроек `S3_*` файлы сохраняются в локальный том `/data/uploads`. Поддерживаются RustFS, MinIO, AWS S3 и другие S3-совместимые хранилища:

| Переменная | Описание |
| --- | --- |
| `S3_ENDPOINT` | URL S3-сервера (например, `http://s3:9000`) |
| `S3_BUCKET` | Имя бакета |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Ключи доступа |
| `S3_REGION` | Регион (по умолчанию `us-east-1`) |
| `S3_PREFIX` | Опциональный префикс ключей внутри бакета |
| `S3_VIRTUAL_HOSTED_STYLE` | `true` или `false` (по умолчанию `false`) |

## Почта (SMTP implicit TLS)

Включает подтверждение адреса, сброс пароля и email-уведомления:

| Переменная | Описание |
| --- | --- |
| `SMTP_HOST`, `SMTP_PORT` | Хост и порт implicit TLS (по умолчанию `465`) |
| `SMTP_USER`, `SMTP_PASS` | Учётные данные SMTP |
| `SMTP_FROM`, `SUPPORT_EMAIL` | Адрес отправителя и контакт поддержки |

## Telegram, Web Push и OCR

| Группа | Переменные |
| --- | --- |
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_HANDLE`, `TELEGRAM_BOT_MODE` (`polling` по умолчанию — исходящий HTTPS без входящих запросов от серверов Telegram; или `webhook` через `POST /api/admin/telegram/set-webhook`), `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_LOGIN_CLIENT_ID`, `TELEGRAM_LOGIN_CLIENT_SECRET`, `ALERT_TELEGRAM_CHAT_ID`, опционально `TELEGRAM_AI_BASE_URL`, `TELEGRAM_AI_API_KEY`, `TELEGRAM_AI_MODEL`. `POST /api/admin/telegram/start-polling` переводит бота в режим polling и обновляет команды, `POST /api/admin/telegram/set-webhook` регистрирует вебхук (`message`, `callback_query`) и меню команд бота (`setMyCommands`). Пользователи могут привязать Telegram в `/profile` через OIDC или одноразовую deep-link ссылку (`POST /api/auth/telegram/link-code`). |
| Web Push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (если не заданы, ключи генерируются автоматически и сохраняются в `app_settings`). |
| GPU OCR | `OCR_WORKER_SECRET` (≥ 32 символов) для внешнего pull-воркера (`scripts/ocr-worker/worker.py`). |
| Внешний контент | `CONTENT_HOST_DIR` (каталог на хосте, монтируется в `/app/content:ro`), `CONTENT_DIR`, `NOTES_DIR`, `STARTER_BANK_PATH`, `INITIAL_HOMEWORK_PATH`. |
