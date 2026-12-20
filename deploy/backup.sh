#!/usr/bin/env bash
# Creates a PostgreSQL custom-format dump from `$PG_CONTAINER` (default `postgres`), backs up
# local `/data/uploads` or creates a timestamped snapshot archive of RustFS S3 media
# matching the DB dump timestamp, optionally verifies DB + matching attachment snapshot
# restoration (`--verify`), syncs offsite via `rclone`, rotates local backups older than
# RETENTION_DAYS (default 14), and sends a Telegram failure alert when configured.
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
  --verify       After creating the dump and attachment snapshot, test-restore the DB dump
                 and verify all referenced attachment keys exist in the matching snapshot.
  --verify-only  Skip creating a new dump and verify the latest existing DB dump + matching
                 attachment snapshot in BACKUP_DIR.
  -h, --help     Show this help message.

Environment variables (also read from .env when present):
  BACKUP_DIR              Local backup directory (default: $HOME/backups/anymath)
  RETENTION_DAYS          Days to keep local dumps/archives (default: 14)
  PG_CONTAINER            PostgreSQL Docker container name (default: postgres)
  PG_USER                 PostgreSQL superuser/role (default: postgres)
  PG_DB                   Database name (default: anymath)
  APP_CONTAINER           App container name for local uploads backup (default: anymath)
  UPLOADS_VOLUME          Docker volume fallback for local uploads (default: anymath_anymath_uploads)
  S3_RCLONE_SOURCE        Optional preconfigured rclone source (e.g. rustfs:anymath)
  S3_ENDPOINT             S3 endpoint URL when S3 storage is configured (default: http://s3:9000)
  S3_BACKUP_ENDPOINT      Optional host-reachable S3 endpoint override for rclone
  S3_BUCKET               S3 bucket name (automatically snapshotted via rclone when S3 is configured)
  S3_ACCESS_KEY_ID        S3 access key ID
  S3_SECRET_ACCESS_KEY    S3 secret access key
  S3_REGION               Optional S3 region (default: us-east-1)
  S3_PREFIX               Optional S3 object key prefix
  S3_VIRTUAL_HOSTED_STYLE Set to true if bucket uses virtual-hosted-style URLs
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

load_dotenv ".env"

BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/anymath}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
PG_CONTAINER="${PG_CONTAINER:-postgres}"
PG_USER="${PG_USER:-postgres}"
PG_DB="${PG_DB:-anymath}"
APP_CONTAINER="${APP_CONTAINER:-anymath}"
UPLOADS_VOLUME="${UPLOADS_VOLUME:-anymath_anymath_uploads}"
S3_RCLONE_SOURCE="${S3_RCLONE_SOURCE:-}"
S3_BACKUP_ENDPOINT="${S3_BACKUP_ENDPOINT:-}"
S3_REGION="${S3_REGION:-}"
S3_PREFIX="${S3_PREFIX:-}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"
TELEGRAM_BOT_TOKEN="${TELEGRAM_BOT_TOKEN:-}"
ALERT_TELEGRAM_CHAT_ID="${ALERT_TELEGRAM_CHAT_ID:-}"
HOST_LABEL="${HOST_LABEL:-$(hostname -s 2>/dev/null || echo anymath)}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"

if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || [ "$RETENTION_DAYS" -lt 1 ]; then
  echo "[backup] RETENTION_DAYS must be a positive integer (got: '$RETENTION_DAYS')." >&2
  exit 2
fi

S3_PREFIX_CLEAN="${S3_PREFIX#/}"
S3_PREFIX_CLEAN="${S3_PREFIX_CLEAN%/}"

is_s3_configured() {
  [ -n "$S3_RCLONE_SOURCE" ] \
    || [ -n "${S3_ENDPOINT:-}" ] \
    || [ -n "${S3_BUCKET:-}" ] \
    || [ -n "${S3_ACCESS_KEY_ID:-}" ] \
    || [ -n "${S3_SECRET_ACCESS_KEY:-}" ]
}

resolve_docker_bridge_ip() {
  local target_host="$1"
  local container_id="" running_ids="" app_nets="" net_ips="" fallback_ip="" net="" ip="" driver=""

  container_id="$(docker inspect -f '{{if .State.Running}}{{.Id}}{{end}}' "$target_host" 2>/dev/null || true)"
  if [ -z "$container_id" ]; then
    running_ids="$(docker ps -q 2>/dev/null || true)"
    if [ -n "$running_ids" ]; then
      # shellcheck disable=SC2086
      container_id="$(docker inspect -f '{{.Id}} {{range .NetworkSettings.Networks}}{{range .Aliases}}{{.}} {{end}}{{range .DNSNames}}{{.}} {{end}}{{end}}' $running_ids 2>/dev/null \
        | awk -v h="$target_host" '{ for (i = 2; i <= NF; i++) if (!found && $i == h) { print $1; found = 1 } }' || true)"
    fi
  fi

  if [ -z "$container_id" ]; then
    return 0
  fi

  app_nets="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$APP_CONTAINER" 2>/dev/null || true)"
  net_ips="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{if $v.IPAddress}}{{$k}} {{$v.IPAddress}}{{"\n"}}{{end}}{{end}}' "$container_id" 2>/dev/null || true)"

  while read -r net ip; do
    if [ -z "$net" ] || [ -z "$ip" ]; then
      continue
    fi
    driver="$(docker network inspect -f '{{.Driver}}' "$net" 2>/dev/null || true)"
    if [ "$driver" != "bridge" ]; then
      continue
    fi
    case " $app_nets " in
      *" $net "*)
        printf '%s\n' "$ip"
        return 0
        ;;
    esac
    if [ -z "$fallback_ip" ]; then
      fallback_ip="$ip"
    fi
  done <<< "$net_ips"

  if [ -n "$fallback_ip" ]; then
    printf '%s\n' "$fallback_ip"
  fi
  return 0
}

resolve_s3_endpoint() {
  local raw="$1"
  if [ -n "$S3_BACKUP_ENDPOINT" ]; then
    printf '%s\n' "$S3_BACKUP_ENDPOINT"
    return 0
  fi

  if [[ ! "$raw" =~ ^([a-zA-Z][a-zA-Z0-9+.-]*://)([^/:?#]+)(.*)$ ]]; then
    printf '%s\n' "$raw"
    return 0
  fi

  local scheme="${BASH_REMATCH[1]}"
  local host="${BASH_REMATCH[2]}"
  local rest="${BASH_REMATCH[3]}"

  if [[ "$host" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || [[ "$host" == *:* ]] || [[ "$host" == *@* ]]; then
    printf '%s\n' "$raw"
    return 0
  fi

  if command -v getent >/dev/null 2>&1 && getent ahosts "$host" >/dev/null 2>&1; then
    printf '%s\n' "$raw"
    return 0
  fi

  if ! command -v docker >/dev/null 2>&1; then
    printf '%s\n' "$raw"
    return 0
  fi

  local bridge_ip
  bridge_ip="$(resolve_docker_bridge_ip "$host")"
  if [ -n "$bridge_ip" ]; then
    printf '%s%s%s\n' "$scheme" "$bridge_ip" "$rest"
    return 0
  fi

  printf '%s\n' "$raw"
  return 0
}

CURRENT_STEP="init"
DB_TMP=""
UPLOADS_TMP=""
S3_ARCHIVE_TMP=""
VERIFY_TMP_DIR=""
VERIFY_DB=""
ALERT_SENT=0
ALERTS_ARMED=1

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
  [ -n "$S3_ARCHIVE_TMP" ] && rm -f "$S3_ARCHIVE_TMP" || true
  [ -n "$VERIFY_TMP_DIR" ] && rm -rf "$VERIFY_TMP_DIR" || true
  cleanup_verify_db
}

notify_failure() {
  local exit_code="$1"
  if [ "$ALERTS_ARMED" -eq 1 ] && [ "$ALERT_SENT" -eq 0 ]; then
    ALERT_SENT=1
    local ts
    ts="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
    send_telegram_alert "AnyMath backup failed on ${HOST_LABEL} at step '${CURRENT_STEP}' (exit ${exit_code}) at ${ts}."
  fi
}

on_error() {
  local exit_code="$?"
  echo "[backup] ERROR during step '${CURRENT_STEP}' (exit ${exit_code})." >&2
  cleanup
  notify_failure "$exit_code"
  exit "$exit_code"
}

on_exit() {
  local exit_code="$?"
  cleanup
  if [ "$exit_code" -ne 0 ] && [ "$ALERT_SENT" -eq 0 ]; then
    echo "[backup] ERROR during step '${CURRENT_STEP}' (exit ${exit_code})." >&2
    notify_failure "$exit_code"
  fi
}

trap on_error ERR
trap on_exit EXIT

mkdir -p "$BACKUP_DIR"

DB_FILE="$BACKUP_DIR/anymath-db-${STAMP}.dump"
UPLOADS_FILE="$BACKUP_DIR/anymath-uploads-${STAMP}.tar.gz"
S3_ARCHIVE_FILE="$BACKUP_DIR/anymath-s3-${STAMP}.tar.gz"
ARCHIVED_UPLOADS=0
ARCHIVED_S3=0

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
  if is_s3_configured; then
    if ! command -v rclone >/dev/null 2>&1; then
      echo "[backup] S3 media storage is configured, but rclone is not installed." >&2
      exit 1
    fi
    if [ -z "$S3_RCLONE_SOURCE" ] && { [ -z "${S3_BUCKET:-}" ] || [ -z "${S3_ACCESS_KEY_ID:-}" ] || [ -z "${S3_SECRET_ACCESS_KEY:-}" ]; }; then
      echo "[backup] Incomplete S3 configuration: set S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY (or S3_RCLONE_SOURCE)." >&2
      exit 1
    fi

    S3_MIRROR_DIR="$BACKUP_DIR/s3-media"
    mkdir -p "$S3_MIRROR_DIR"
    if [ -n "$S3_RCLONE_SOURCE" ]; then
      echo "[backup] Mirroring S3 media from ${S3_RCLONE_SOURCE}..."
      rclone sync "$S3_RCLONE_SOURCE" "$S3_MIRROR_DIR"
    else
      S3_REMOTE_PATH="anymaths3:${S3_BUCKET}"
      if [ -n "$S3_PREFIX_CLEAN" ]; then
        S3_REMOTE_PATH="${S3_REMOTE_PATH}/${S3_PREFIX_CLEAN}"
      fi
      S3_FORCE_PATH_STYLE="true"
      if [ "${S3_VIRTUAL_HOSTED_STYLE:-false}" = "true" ]; then
        S3_FORCE_PATH_STYLE="false"
      fi
      RAW_S3_ENDPOINT="${S3_ENDPOINT:-http://s3:9000}"
      EFFECTIVE_S3_ENDPOINT="$(resolve_s3_endpoint "$RAW_S3_ENDPOINT")"
      echo "[backup] Mirroring S3 bucket '${S3_BUCKET}'${S3_PREFIX_CLEAN:+ (prefix '${S3_PREFIX_CLEAN}')}..."
      if [ "$EFFECTIVE_S3_ENDPOINT" != "$RAW_S3_ENDPOINT" ]; then
        echo "[backup] Resolved S3 endpoint '${RAW_S3_ENDPOINT}' -> '${EFFECTIVE_S3_ENDPOINT}'"
      fi
      RCLONE_CONFIG=/dev/null \
      RCLONE_CONFIG_ANYMATHS3_TYPE=s3 \
      RCLONE_CONFIG_ANYMATHS3_PROVIDER=Other \
      RCLONE_CONFIG_ANYMATHS3_ENDPOINT="$EFFECTIVE_S3_ENDPOINT" \
      RCLONE_CONFIG_ANYMATHS3_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" \
      RCLONE_CONFIG_ANYMATHS3_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" \
      RCLONE_CONFIG_ANYMATHS3_REGION="${S3_REGION:-us-east-1}" \
      RCLONE_CONFIG_ANYMATHS3_FORCE_PATH_STYLE="$S3_FORCE_PATH_STYLE" \
        rclone --config /dev/null sync "$S3_REMOTE_PATH" "$S3_MIRROR_DIR"
    fi

    S3_ARCHIVE_TMP="${S3_ARCHIVE_FILE}.tmp"
    tar -czf "$S3_ARCHIVE_TMP" -C "$S3_MIRROR_DIR" .
    if [ ! -s "$S3_ARCHIVE_TMP" ]; then
      echo "[backup] S3 snapshot archive is empty: $S3_ARCHIVE_TMP" >&2
      exit 1
    fi
    tar -tzf "$S3_ARCHIVE_TMP" >/dev/null
    mv "$S3_ARCHIVE_TMP" "$S3_ARCHIVE_FILE"
    S3_ARCHIVE_TMP=""
    ARCHIVED_S3=1
    echo "[backup] S3 snapshot archive written: $S3_ARCHIVE_FILE ($(du -h "$S3_ARCHIVE_FILE" | cut -f1))"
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
    tar -tzf "$UPLOADS_TMP" >/dev/null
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

  DUMP_BASENAME="$(basename "$LATEST_DUMP")"
  DUMP_STAMP="${DUMP_BASENAME#anymath-db-}"
  DUMP_STAMP="${DUMP_STAMP%.dump}"
  if [ -z "$DUMP_STAMP" ] || [ "$DUMP_STAMP" = "$DUMP_BASENAME" ]; then
    echo "[backup] Could not parse timestamp from dump filename: $DUMP_BASENAME" >&2
    exit 1
  fi

  MATCHING_ARCHIVE=""
  ARCHIVE_KIND=""
  if is_s3_configured; then
    MATCHING_ARCHIVE="$BACKUP_DIR/anymath-s3-${DUMP_STAMP}.tar.gz"
    ARCHIVE_KIND="s3"
  elif [ -f "$BACKUP_DIR/anymath-uploads-${DUMP_STAMP}.tar.gz" ]; then
    MATCHING_ARCHIVE="$BACKUP_DIR/anymath-uploads-${DUMP_STAMP}.tar.gz"
    ARCHIVE_KIND="local"
  elif [ -f "$BACKUP_DIR/anymath-s3-${DUMP_STAMP}.tar.gz" ]; then
    MATCHING_ARCHIVE="$BACKUP_DIR/anymath-s3-${DUMP_STAMP}.tar.gz"
    ARCHIVE_KIND="s3"
  else
    MATCHING_ARCHIVE="$BACKUP_DIR/anymath-uploads-${DUMP_STAMP}.tar.gz"
    ARCHIVE_KIND="local"
  fi

  if [ ! -s "$MATCHING_ARCHIVE" ]; then
    echo "[backup] Missing matching ${ARCHIVE_KIND} attachment snapshot for dump '${DUMP_BASENAME}': ${MATCHING_ARCHIVE}" >&2
    exit 1
  fi

  VERIFY_TMP_DIR="$(mktemp -d)"
  ARCHIVE_ENTRIES="$VERIFY_TMP_DIR/archive-entries.txt"
  EXPECTED_KEYS="$VERIFY_TMP_DIR/expected-keys.txt"
  MISSING_KEYS="$VERIFY_TMP_DIR/missing-keys.txt"

  echo "[backup] Verifying attachment snapshot integrity: $(basename "$MATCHING_ARCHIVE")..."
  tar -tzf "$MATCHING_ARCHIVE" > "$ARCHIVE_ENTRIES"

  VERIFY_DB="anymath_verify_${STAMP//-/}_$$"
  echo "[backup] Verifying restore of ${DUMP_BASENAME} into temporary DB '${VERIFY_DB}'..."
  docker exec "$PG_CONTAINER" createdb -U "$PG_USER" "$VERIFY_DB"
  docker exec -i "$PG_CONTAINER" pg_restore -U "$PG_USER" -d "$VERIFY_DB" \
    --no-owner --no-privileges --exit-on-error < "$LATEST_DUMP"

  MIGRATIONS_COUNT="$(docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$VERIFY_DB" -tAc \
    "SELECT COUNT(*) FROM schema_migrations;")"
  USERS_COUNT="$(docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$VERIFY_DB" -tAc \
    "SELECT COUNT(*) FROM users;")"

  : > "$EXPECTED_KEYS"
  if [ "$(docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$VERIFY_DB" -tAc \
    "SELECT to_regclass('public.submission_attachments') IS NOT NULL;")" = "t" ]; then
    docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$VERIFY_DB" -tAc \
      "SELECT DISTINCT storage_key FROM submission_attachments WHERE storage_key IS NOT NULL AND storage_key <> '';" >> "$EXPECTED_KEYS"
  fi
  if [ "$(docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$VERIFY_DB" -tAc \
    "SELECT to_regclass('public.chat_attachments') IS NOT NULL;")" = "t" ]; then
    docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$VERIFY_DB" -tAc \
      "SELECT DISTINCT storage_key FROM chat_attachments WHERE storage_key IS NOT NULL AND storage_key <> '';" >> "$EXPECTED_KEYS"
  fi

  cleanup_verify_db

  KEY_PREFIX=""
  if [ "$ARCHIVE_KIND" = "local" ]; then
    KEY_PREFIX="uploads/"
  elif [ -n "$S3_RCLONE_SOURCE" ] && [ -n "$S3_PREFIX_CLEAN" ]; then
    case "${S3_RCLONE_SOURCE%/}" in
      *"/${S3_PREFIX_CLEAN}") KEY_PREFIX="" ;;
      *) KEY_PREFIX="${S3_PREFIX_CLEAN}/" ;;
    esac
  fi

  awk -v key_prefix="$KEY_PREFIX" '
    NR == FNR {
      sub(/^\.\//, "", $0)
      if ($0 != "" && substr($0, length($0), 1) != "/") {
        entries[$0] = 1
      }
      next
    }
    {
      gsub(/\r/, "", $0)
      sub(/^[[:space:]]+/, "", $0)
      sub(/[[:space:]]+$/, "", $0)
      if ($0 == "") next
      sub(/^\/+/, "", $0)
      total += 1
      expected = key_prefix $0
      if (!(expected in entries)) {
        missing += 1
        print expected > missing_file
      }
    }
    END {
      printf "%d %d\n", total + 0, missing + 0
    }
  ' missing_file="$MISSING_KEYS" "$ARCHIVE_ENTRIES" "$EXPECTED_KEYS" > "$VERIFY_TMP_DIR/summary.txt"

  read -r CHECKED_KEYS MISSING_COUNT < "$VERIFY_TMP_DIR/summary.txt"
  if [ "${MISSING_COUNT:-0}" -gt 0 ]; then
    echo "[backup] Attachment verification FAILED: ${MISSING_COUNT} of ${CHECKED_KEYS} referenced key(s) missing from $(basename "$MATCHING_ARCHIVE"):" >&2
    head -n 10 "$MISSING_KEYS" | sed 's/^/  - /' >&2
    exit 1
  fi

  rm -rf "$VERIFY_TMP_DIR"
  VERIFY_TMP_DIR=""
  echo "[backup] Restore verification passed (migrations=${MIGRATIONS_COUNT}, users=${USERS_COUNT}, attachments_checked=${CHECKED_KEYS:-0}, snapshot=$(basename "$MATCHING_ARCHIVE"))."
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
    if [ "$ARCHIVED_S3" -eq 1 ]; then
      rclone copy "$S3_ARCHIVE_FILE" "$RCLONE_REMOTE"
    fi
    echo "[backup] Offsite sync complete."
  fi

  CURRENT_STEP="retention_rotate"
  echo "[backup] Rotating local backups older than ${RETENTION_DAYS} days..."
  find "$BACKUP_DIR" -maxdepth 1 -type f \
    \( -name 'anymath-db-*.dump' -o -name 'anymath-uploads-*.tar.gz' -o -name 'anymath-s3-*.tar.gz' \) \
    -mtime "+${RETENTION_DAYS}" -delete
fi

echo "[backup] Done."
