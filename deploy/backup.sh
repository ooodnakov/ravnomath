#!/usr/bin/env bash
# Creates a PostgreSQL custom-format dump from `$PG_CONTAINER` (default `postgres`), backs up
# local `/data/uploads` (or optionally mirrors RustFS S3 media), optionally
# verifies restore into a temporary PostgreSQL database (`--verify`), syncs
# offsite via `rclone`, rotates local backups older than RETENTION_DAYS
# (default 14), and sends a Telegram failure alert when configured.
#
# Usage:
#   ./deploy/backup.sh
#   ./deploy/backup.sh --verify
#   ./deploy/backup.sh --verify-only
#   BACKUP_DIR=/var/backups/anymath RETENTION_DAYS=14 RCLONE_REMOTE=offsite:anymath ./deploy/backup.sh --verify
set -Eeuo pipefail
umask 077

VERIFY_RESTORE=0
VERIFY_ONLY=0

usage() {
  cat <<'EOF'
Usage: ./deploy/backup.sh [--verify] [--verify-only]

Options:
  --verify       After creating the dump, test-restore the latest dump into a temporary DB.
  --verify-only  Skip creating a new dump and test-restore the latest existing dump in BACKUP_DIR.
  -h, --help     Show this help message.

Environment variables (also read from .env when present):
  BACKUP_DIR              Local backup directory (default: $HOME/backups/anymath)
  RETENTION_DAYS          Days to keep local dumps/archives (default: 14)
  PG_CONTAINER            PostgreSQL Docker container name (default: postgres)
  PG_USER                 PostgreSQL superuser/role (default: postgres)
  PG_DB                   Database name (default: anymath)
  APP_CONTAINER           App container name for local uploads backup (default: anymath)
  UPLOADS_VOLUME          Docker volume fallback for local uploads (default: anymath_anymath_uploads)
  BACKUP_S3               Set to 1 to mirror RustFS S3 bucket via rclone into BACKUP_DIR/s3-media
  S3_RCLONE_SOURCE        Optional preconfigured rclone source (e.g. rustfs:anymath)
  RCLONE_REMOTE           Optional offsite rclone destination (e.g. b2:anymath-backups)
  TELEGRAM_BOT_TOKEN      Optional Telegram bot token for failure alerts
  ALERT_TELEGRAM_CHAT_ID  Optional Telegram chat ID for failure alerts
EOF
}

for arg in "$@"; do
  case "$arg" in
    --verify)
      VERIFY_RESTORE=1
      ;;
    --verify-only)
      VERIFY_RESTORE=1
      VERIFY_ONLY=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[backup] Unknown argument: $arg" >&2
      usage >&2
      exit 2
      ;;
  esac
done

cd "$(dirname "$0")/.."

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . "./.env"
  set +a
fi

BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/anymath}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
PG_CONTAINER="${PG_CONTAINER:-postgres}"
PG_USER="${PG_USER:-postgres}"
PG_DB="${PG_DB:-anymath}"
APP_CONTAINER="${APP_CONTAINER:-anymath}"
UPLOADS_VOLUME="${UPLOADS_VOLUME:-anymath_anymath_uploads}"
BACKUP_S3="${BACKUP_S3:-0}"
S3_RCLONE_SOURCE="${S3_RCLONE_SOURCE:-}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"
TELEGRAM_BOT_TOKEN="${TELEGRAM_BOT_TOKEN:-}"
ALERT_TELEGRAM_CHAT_ID="${ALERT_TELEGRAM_CHAT_ID:-}"
HOST_LABEL="${HOST_LABEL:-$(hostname -s 2>/dev/null || echo anymath)}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"

if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || [ "$RETENTION_DAYS" -lt 1 ]; then
  echo "[backup] RETENTION_DAYS must be a positive integer (got: '$RETENTION_DAYS')." >&2
  exit 2
fi

CURRENT_STEP="init"
DB_TMP=""
UPLOADS_TMP=""
VERIFY_DB=""
ALERT_SENT=0

send_telegram_alert() {
  local message="$1"
  if [ -z "$TELEGRAM_BOT_TOKEN" ] || [ -z "$ALERT_TELEGRAM_CHAT_ID" ]; then
    return 0
  fi
  if ! command -v curl >/dev/null 2>&1; then
    echo "[backup] Warning: curl is not installed; cannot send Telegram failure alert." >&2
    return 0
  fi
  curl -fsS --max-time 10 \
    -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${ALERT_TELEGRAM_CHAT_ID}" \
    --data-urlencode "text=${message}" \
    >/dev/null 2>&1 || echo "[backup] Warning: failed to deliver Telegram alert." >&2
}

cleanup_verify_db() {
  if [ -n "$VERIFY_DB" ]; then
    docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 -c \
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${VERIFY_DB}' AND pid <> pg_backend_pid();" \
      >/dev/null 2>&1 || true
    docker exec "$PG_CONTAINER" dropdb -U "$PG_USER" --if-exists "$VERIFY_DB" >/dev/null 2>&1 || true
    VERIFY_DB=""
  fi
}

cleanup() {
  [ -n "$DB_TMP" ] && rm -f "$DB_TMP" || true
  [ -n "$UPLOADS_TMP" ] && rm -f "$UPLOADS_TMP" || true
  cleanup_verify_db
}

on_error() {
  local exit_code="$?"
  echo "[backup] ERROR during step '${CURRENT_STEP}' (exit ${exit_code})." >&2
  cleanup
  if [ "$ALERT_SENT" -eq 0 ]; then
    ALERT_SENT=1
    local ts
    ts="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
    send_telegram_alert "AnyMath backup failed on ${HOST_LABEL} at step '${CURRENT_STEP}' (exit ${exit_code}) at ${ts}."
  fi
  exit "$exit_code"
}

trap on_error ERR
trap cleanup EXIT

mkdir -p "$BACKUP_DIR"

DB_FILE="$BACKUP_DIR/anymath-db-${STAMP}.dump"
UPLOADS_FILE="$BACKUP_DIR/anymath-uploads-${STAMP}.tar.gz"
ARCHIVED_UPLOADS=0
SYNCED_S3=0

if [ "$VERIFY_ONLY" -eq 0 ]; then
  CURRENT_STEP="pg_dump"
  DB_TMP="${DB_FILE}.tmp"
  echo "[backup] Dumping database '${PG_DB}' from '${PG_CONTAINER}'..."
  docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -d "$PG_DB" \
    --format=custom --no-owner --no-privileges > "$DB_TMP"
  if [ ! -s "$DB_TMP" ]; then
    echo "[backup] Database dump is empty: $DB_TMP" >&2
    exit 1
  fi

  CURRENT_STEP="pg_restore_list"
  docker exec -i "$PG_CONTAINER" pg_restore --list < "$DB_TMP" >/dev/null
  mv "$DB_TMP" "$DB_FILE"
  DB_TMP=""
  echo "[backup] Database dump written: $DB_FILE ($(du -h "$DB_FILE" | cut -f1))"

  CURRENT_STEP="media_backup"
  if [ -n "${S3_BUCKET:-}" ] && [ -n "${S3_ACCESS_KEY_ID:-}" ] && [ -n "${S3_SECRET_ACCESS_KEY:-}" ]; then
    if [ "$BACKUP_S3" = "1" ] || [ -n "$S3_RCLONE_SOURCE" ]; then
      if ! command -v rclone >/dev/null 2>&1; then
        echo "[backup] S3 media backup requested, but rclone is not installed." >&2
        exit 1
      fi
      S3_LOCAL_DIR="$BACKUP_DIR/s3-media"
      mkdir -p "$S3_LOCAL_DIR"
      if [ -n "$S3_RCLONE_SOURCE" ]; then
        echo "[backup] Mirroring RustFS S3 media from ${S3_RCLONE_SOURCE}..."
        rclone sync "$S3_RCLONE_SOURCE" "$S3_LOCAL_DIR"
      else
        echo "[backup] Mirroring RustFS S3 bucket '${S3_BUCKET}'..."
        RCLONE_CONFIG_ANYMATHS3_TYPE=s3 \
        RCLONE_CONFIG_ANYMATHS3_PROVIDER=Other \
        RCLONE_CONFIG_ANYMATHS3_ENDPOINT="${S3_ENDPOINT:-http://s3:9000}" \
        RCLONE_CONFIG_ANYMATHS3_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" \
        RCLONE_CONFIG_ANYMATHS3_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" \
        RCLONE_CONFIG_ANYMATHS3_FORCE_PATH_STYLE=true \
          rclone sync "anymaths3:${S3_BUCKET}" "$S3_LOCAL_DIR"
      fi
      SYNCED_S3=1
      echo "[backup] RustFS S3 mirror updated: $S3_LOCAL_DIR"
    else
      echo "[backup] Media storage is S3 (${S3_ENDPOINT:-http://s3:9000}/$S3_BUCKET); set BACKUP_S3=1 to mirror via rclone."
    fi
  else
    echo "[backup] Archiving local /data/uploads..."
    UPLOADS_TMP="${UPLOADS_FILE}.tmp"
    if docker inspect -f '{{.State.Running}}' "$APP_CONTAINER" 2>/dev/null | grep -q true; then
      docker exec "$APP_CONTAINER" tar -czf - -C /data uploads > "$UPLOADS_TMP"
    else
      docker run --rm -v "${UPLOADS_VOLUME}:/data/uploads:ro" alpine:3.20 tar -czf - -C /data uploads > "$UPLOADS_TMP"
    fi
    if [ ! -s "$UPLOADS_TMP" ]; then
      echo "[backup] Uploads archive is empty: $UPLOADS_TMP" >&2
      exit 1
    fi
    mv "$UPLOADS_TMP" "$UPLOADS_FILE"
    UPLOADS_TMP=""
    ARCHIVED_UPLOADS=1
    echo "[backup] Uploads archive written: $UPLOADS_FILE ($(du -h "$UPLOADS_FILE" | cut -f1))"
  fi
fi

if [ "$VERIFY_RESTORE" -eq 1 ]; then
  CURRENT_STEP="verify_restore"
  LATEST_DUMP=""
  if [ "$VERIFY_ONLY" -eq 0 ] && [ -f "$DB_FILE" ]; then
    LATEST_DUMP="$DB_FILE"
  else
    LATEST_DUMP="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'anymath-db-*.dump' | sort | tail -n 1)"
  fi

  if [ -z "$LATEST_DUMP" ] || [ ! -s "$LATEST_DUMP" ]; then
    echo "[backup] No non-empty dump found in $BACKUP_DIR for --verify." >&2
    exit 1
  fi

  VERIFY_DB="anymath_verify_${STAMP//-/}_$$"
  echo "[backup] Verifying restore of $(basename "$LATEST_DUMP") into temporary DB '${VERIFY_DB}'..."
  docker exec "$PG_CONTAINER" createdb -U "$PG_USER" "$VERIFY_DB"
  docker exec -i "$PG_CONTAINER" pg_restore -U "$PG_USER" -d "$VERIFY_DB" \
    --no-owner --no-privileges --exit-on-error < "$LATEST_DUMP"

  MIGRATIONS_COUNT="$(docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$VERIFY_DB" -tAc \
    "SELECT COUNT(*) FROM schema_migrations;")"
  USERS_COUNT="$(docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$VERIFY_DB" -tAc \
    "SELECT COUNT(*) FROM users;")"
  cleanup_verify_db
  echo "[backup] Restore verification passed (migrations=${MIGRATIONS_COUNT}, users=${USERS_COUNT})."
fi

if [ "$VERIFY_ONLY" -eq 0 ]; then
  if [ -n "$RCLONE_REMOTE" ]; then
    CURRENT_STEP="rclone_offsite"
    if ! command -v rclone >/dev/null 2>&1; then
      echo "[backup] RCLONE_REMOTE is set, but rclone is not installed." >&2
      exit 1
    fi
    echo "[backup] Syncing to ${RCLONE_REMOTE}..."
    rclone copy "$DB_FILE" "$RCLONE_REMOTE"
    if [ "$ARCHIVED_UPLOADS" -eq 1 ]; then
      rclone copy "$UPLOADS_FILE" "$RCLONE_REMOTE"
    fi
    if [ "$SYNCED_S3" -eq 1 ]; then
      rclone sync "$BACKUP_DIR/s3-media" "${RCLONE_REMOTE%/}/s3-media"
    fi
    echo "[backup] Offsite sync complete."
  fi

  CURRENT_STEP="retention_rotate"
  echo "[backup] Rotating local backups older than ${RETENTION_DAYS} days..."
  find "$BACKUP_DIR" -maxdepth 1 -type f \
    \( -name 'anymath-db-*.dump' -o -name 'anymath-uploads-*.tar.gz' \) \
    -mtime "+${RETENTION_DAYS}" -delete
fi

echo "[backup] Done."
