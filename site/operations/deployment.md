# Деплой и скрипты

Production-экземпляр запускается в Docker Compose (`oven/bun:1-alpine`, порт `8095`) за обратным прокси (Nginx, Nginx Proxy Manager или Caddy) с PostgreSQL 16 и опциональным S3-совместимым хранилищем. Внешние облачные платформы вроде Vercel или Neon не используются.

## Первичная установка на сервере

```sh
cp .env.example .env
# заполните секреты, подключение к PostgreSQL и домены в .env
./deploy/setup.sh
```

После первого запуска создайте первого администратора через эндпоинт `POST /api/auth/bootstrap-admin` с заголовком `Authorization: Bearer <ADMIN_SECRET>`. Эндпоинт активен только пока в базе нет ни одного пользователя с ролью `admin`.

## Скрипты в `deploy/`

| Скрипт | Назначение |
| --- | --- |
| `./deploy/setup.sh` | Первичная настройка роли и базы `anymath` в PostgreSQL, генерация `.env`, сборка и запуск контейнера |
| `./deploy/update.sh` | Обновление из `origin/main`, пересборка образа, перезапуск контейнера и ожидание `/api/health` (до 30 с) |
| `./deploy/backup.sh` | Дамп PostgreSQL, архив локальных загрузок или снимок S3 (автоматически при заданных `S3_*` / `S3_RCLONE_SOURCE`), опциональная проверка восстановления (`--verify` / `--verify-only`), ротация и алерты в Telegram |
| `./deploy/health-check.sh` | Cron-проверка `/api/health` и опционального лендинга с дедупликацией алертов в Telegram |
| `./deploy/import-bank.sh` | Импорт валидированного JSON-банка заданий в работающий контейнер (`--upsert` по умолчанию), локально на сервере или удалённо по SSH с gzip-сжатием |

## Импорт банка заданий

Для загрузки или обновления банка заданий (32 000+ задач) в production-контейнере предусмотрен скрипт `./deploy/import-bank.sh`. Он копирует файл во временный путь внутри контейнера `APP_CONTAINER` (по умолчанию `anymath`), запускает `bun scripts/bank/import.ts --in /tmp/... --upsert`, удаляет временные файлы через `trap` и печатает актуальные счётчики таблицы `question_bank`:

```sh
# Локально на сервере
./deploy/import-bank.sh /path/to/valid-bank.json

# Удалённо по SSH (gzip-поток)
./deploy/import-bank.sh --remote user@server --remote-dir /path/to/anymath /path/to/valid-bank.json

# Пробный прогон без записи в БД
./deploy/import-bank.sh --remote user@server --dry-run /path/to/valid-bank.json
```

Параметры можно задавать флагами (`--remote`, `--remote-dir`, `--container`, `--no-upsert`, `--grades`, `--source`) или через переменные окружения `REMOTE_HOST`, `REMOTE_DIR`, `APP_CONTAINER`.

## Контейнер и обратный прокси

- Контейнер: `anymath`, образ `anymath:local`, внутренний порт `8095`, внешняя сеть Docker `proxy` (переопределяется в `docker-compose.yml`).
- Целевая сборка совместима с ARM64 Docker-хостами: в серверных зависимостях нет x86-only нативных бинарников.
- Проксируйте домены на `http://anymath:8095` без кэширования HTML и API (`Cache Assets` отключён):
  - `/assets/*` отдаются самим приложением с `immutable`;
  - `/sw.js` и HTML отдаются с `no-cache`.
- Эндпоинт `GET /api/health` санитизирован и не раскрывает внутренние ошибки БД или параметры хранилища.

## Проверка хранилища загрузок

После настройки S3-совместимого сервера (RustFS, MinIO, AWS S3) или локального тома `/data/uploads` выполните smoke-проверку внутри контейнера:

```sh
docker exec anymath bun scripts/s3-smoke.ts
```
