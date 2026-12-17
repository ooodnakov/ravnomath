#!/usr/bin/env bash
# Bidirectional sync between Postgres notes (MCP/admin edits) and external content Git repo.
# Intended for cron on the production host, e.g.:
#   */5 * * * * /path/to/anymath/deploy/sync-notes-cron.sh >> /tmp/anymath-notes-sync.log 2>&1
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

load_dotenv ".env"

PORT="${PORT:-8095}"
SITE_URL="${SYNC_SITE_URL:-http://127.0.0.1:${PORT}}"
CONTENT_HOST_DIR="${CONTENT_HOST_DIR:-./content}"
LOCK_FILE="${SYNC_LOCK_FILE:-/tmp/anymath-notes-sync.lock}"
IMAGE_NAME="${SYNC_DOCKER_IMAGE:-anymath:local}"

if [ -z "${ADMIN_SECRET:-}" ]; then
  echo "[sync-notes-cron] ADMIN_SECRET is not set in .env" >&2
  exit 1
fi

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  exit 0
fi

if [ ! -d "$CONTENT_HOST_DIR/.git" ]; then
  echo "[sync-notes-cron] ${CONTENT_HOST_DIR} is not a git repo" >&2
  exit 1
fi

# 1. Pull DB/MCP edits (source='db') into local content repo and promote them back to source='repo'
case "$CONTENT_HOST_DIR" in
  /*) CONTENT_MOUNT_SRC="$CONTENT_HOST_DIR" ;;
  *) CONTENT_MOUNT_SRC="$PWD/${CONTENT_HOST_DIR#./}" ;;
esac

if command -v docker >/dev/null 2>&1 && docker image inspect "$IMAGE_NAME" >/dev/null 2>&1; then
  docker run --rm --network host \
    -v "${CONTENT_MOUNT_SRC}:/app/content" \
    -v "$PWD/scripts:/app/scripts:ro" \
    -e SITE_URL="$SITE_URL" \
    -e ADMIN_SECRET="$ADMIN_SECRET" \
    "$IMAGE_NAME" bun scripts/sync-notes.ts --pull --promote
else
  BUN_BIN="$(command -v bun || true)"
  if [ -z "$BUN_BIN" ] && [ -x "$HOME/.bun/bin/bun" ]; then
    BUN_BIN="$HOME/.bun/bin/bun"
  fi
  if [ -z "$BUN_BIN" ]; then
    echo "[sync-notes-cron] neither docker image ${IMAGE_NAME} nor bun binary found" >&2
    exit 1
  fi
  SITE_URL="$SITE_URL" ADMIN_SECRET="$ADMIN_SECRET" "$BUN_BIN" scripts/sync-notes.ts --pull --promote
fi

if [ -n "$(git -C "$CONTENT_HOST_DIR" status --porcelain)" ]; then
  git -C "$CONTENT_HOST_DIR" add -A
  git -C "$CONTENT_HOST_DIR" commit -m "sync(notes): pull DB/MCP edits" --quiet
fi

# 2. Rebase with origin/main and push local commits if any
git -C "$CONTENT_HOST_DIR" fetch --quiet origin main
LOCAL_HEAD="$(git -C "$CONTENT_HOST_DIR" rev-parse HEAD)"
REMOTE_HEAD="$(git -C "$CONTENT_HOST_DIR" rev-parse origin/main)"
if [ "$LOCAL_HEAD" != "$REMOTE_HEAD" ]; then
  if ! git -C "$CONTENT_HOST_DIR" pull --rebase --quiet origin main; then
    git -C "$CONTENT_HOST_DIR" rebase --abort >/dev/null 2>&1 || true
    echo "[sync-notes-cron] ERROR: git pull --rebase failed in ${CONTENT_HOST_DIR}; rebase aborted, manual resolution required" >&2
    exit 1
  fi
  if [ "$(git -C "$CONTENT_HOST_DIR" rev-list --count origin/main..HEAD)" -gt 0 ]; then
    git -C "$CONTENT_HOST_DIR" push --quiet origin main
  fi
fi

# 3. Trigger in-container repo -> DB sync without restarting the app
SYNC_RESP="$(curl -fsS -X POST -H "Authorization: Bearer ${ADMIN_SECRET}" "${SITE_URL}/api/admin/notes/sync")"
echo "[sync-notes-cron] $(date -Is) ${SYNC_RESP}"
