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
| `./deploy/backup.sh` | Дамп PostgreSQL, архив локальных загрузок или зеркало S3 (`BACKUP_S3=1`), опциональная проверка восстановления (`--verify` / `--verify-only`), ротация и алерты в Telegram |
| `./deploy/health-check.sh` | Cron-проверка `/api/health` и опционального лендинга с дедупликацией алертов в Telegram |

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
