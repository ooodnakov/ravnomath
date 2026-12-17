#!/usr/bin/env bash
# First-time server setup: creates the Postgres role and database in the
# PostgreSQL Docker container (`PG_CONTAINER`, default `postgres`), writes .env,
# builds and starts the app.
# Idempotent: safe to re-run.
set -euo pipefail

cd "$(dirname "$0")/.."

load_dotenv() {
  local env_file="${1:-.env}"
  [ -f "$env_file" ] || return 0
  local line key val
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    line="${line#"${line%%[![:space:]]*}"}"
    case "$line" in
      ""|\#*) continue ;;
    esac
    if [[ "$line" == export[[:space:]]* ]]; then
      line="${line#export}"
      line="${line#"${line%%[![:space:]]*}"}"
    fi
    [[ "$line" == *=* ]] || continue
    key="${line%%=*}"
    val="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    if [ -n "${!key+x}" ]; then
      continue
    fi
    val="${val#"${val%%[![:space:]]*}"}"
    val="${val%"${val##*[![:space:]]}"}"
    if [ "${#val}" -ge 2 ]; then
      case "$val" in
        \"*\") val="${val#\"}"; val="${val%\"}" ;;
        \'*\') val="${val#\'}"; val="${val%\'}" ;;
      esac
    fi
    export "$key=$val"
  done < "$env_file"
}

ENV_FILE=.env
if [ ! -f "$ENV_FILE" ]; then
  _gen_db_password="$(openssl rand -hex 24)"
  _gen_admin_secret="$(openssl rand -hex 32)"
  _gen_tutor_secret="$(openssl rand -hex 32)"
  _gen_media_signing_secret="$(openssl rand -hex 32)"
  cat > "$ENV_FILE" <<EOF
ANYMATH_DB_PASSWORD=$_gen_db_password
ADMIN_SECRET=$_gen_admin_secret
TUTOR_SECRET=$_gen_tutor_secret
MEDIA_SIGNING_SECRET=$_gen_media_signing_secret

# Optional S3-compatible storage (RustFS / MinIO; uncomment after creating bucket "anymath")
# S3_ENDPOINT=http://s3:9000
# S3_BUCKET=anymath
# S3_ACCESS_KEY_ID=
# S3_SECRET_ACCESS_KEY=
# S3_REGION=us-east-1
# S3_PREFIX=
EOF
  chmod 600 "$ENV_FILE"
  echo "Создан $ENV_FILE со сгенерированными секретами."
else
  echo "$ENV_FILE уже существует, секреты не меняются."
fi

load_dotenv "$ENV_FILE"

PG_CONTAINER="${PG_CONTAINER:-postgres}"

echo "Проверяю роль и базу anymath в ${PG_CONTAINER}…"
docker exec -i "$PG_CONTAINER" psql -U "${PG_USER:-postgres}" -v ON_ERROR_STOP=1 \
  -v db_password="$ANYMATH_DB_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE anymath LOGIN PASSWORD %L', :'db_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anymath')\gexec
SELECT format('ALTER ROLE anymath PASSWORD %L', :'db_password')\gexec
SELECT 'CREATE DATABASE anymath OWNER anymath'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'anymath')\gexec
SQL

echo "Собираю образ и запускаю контейнер…"
mkdir -p "${CONTENT_HOST_DIR:-./content}"
docker compose build anymath
docker compose up -d anymath

echo
docker compose ps anymath
echo
echo "Дальше: в Nginx Proxy Manager проксируйте домен на anymath:8095 (сеть proxy)."
echo "Для хранения фото решений в S3 создайте бакет 'anymath', задайте S3_ENDPOINT / S3_BUCKET / S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY в .env и проверьте: docker exec anymath bun scripts/s3-smoke.ts"
