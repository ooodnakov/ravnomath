#!/usr/bin/env bash
# Pulls the latest main, rebuilds the image, restarts the container,
# and waits until local /api/health returns HTTP 200 with migrations ready
# while the container remains running (not crash-looping).
# Usage: ./deploy/update.sh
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
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${PORT}/api/health}"
WAIT_SECONDS="${WAIT_SECONDS:-30}"
APP_CONTAINER="${APP_CONTAINER:-anymath}"
SKIP_GIT_SYNC="${SKIP_GIT_SYNC:-0}"

if [ "$SKIP_GIT_SYNC" != "1" ]; then
  git fetch --quiet origin main
  git reset --hard origin/main

  CONTENT_HOST_DIR="${CONTENT_HOST_DIR:-./content}"
  mkdir -p "$CONTENT_HOST_DIR"
  if [ -d "$CONTENT_HOST_DIR/.git" ]; then
    echo "[update] syncing external content repo in ${CONTENT_HOST_DIR}..."
    git -C "$CONTENT_HOST_DIR" pull --ff-only --quiet
  fi
fi

docker compose build anymath
docker compose up -d anymath

HEALTH_BODY_FILE="$(mktemp)"
trap 'rm -f "$HEALTH_BODY_FILE"' EXIT

get_container_state() {
  local cid
  cid="$(docker compose ps -q anymath 2>/dev/null | head -n 1 || true)"
  if [ -z "$cid" ]; then
    cid="$APP_CONTAINER"
  fi
  docker inspect -f '{{.State.Status}}|{{.State.Running}}|{{.State.Restarting}}|{{.RestartCount}}|{{.State.ExitCode}}' "$cid" 2>/dev/null || true
}

fail_deploy() {
  local msg="$1"
  echo "[update] FAIL: ${msg}" >&2
  docker compose ps anymath >&2 || true
  docker logs --tail 40 anymath >&2 || true
  exit 1
}

is_health_payload_ready() {
  local compact
  compact="$(tr -d '\n\r' < "$HEALTH_BODY_FILE")"
  printf '%s' "$compact" | grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' \
    && ! printf '%s' "$compact" | grep -Eq '"ok"[[:space:]]*:[[:space:]]*false' \
    && printf '%s' "$compact" | grep -Eq '"db"[[:space:]]*:[[:space:]]*"ok"' \
    && printf '%s' "$compact" | grep -Eq '"migrations"[[:space:]]*:[[:space:]]*\{[^}]*"ready"[[:space:]]*:[[:space:]]*true' \
    && printf '%s' "$compact" | grep -Eq '"migrations"[[:space:]]*:[[:space:]]*\{[^}]*"status"[[:space:]]*:[[:space:]]*"ready"'
}

INITIAL_STATE="$(get_container_state)"
INITIAL_RESTARTS="0"
if [ -n "$INITIAL_STATE" ]; then
  IFS='|' read -r _ _ _ INITIAL_RESTARTS _ <<< "$INITIAL_STATE"
fi

last_http_code="000"
for i in $(seq 1 "$WAIT_SECONDS"); do
  state="$(get_container_state)"
  if [ -n "$state" ]; then
    IFS='|' read -r c_status c_running c_restarting c_restarts c_exit_code <<< "$state"
    if [ "$c_status" = "exited" ] || [ "$c_status" = "dead" ]; then
      fail_deploy "container '${APP_CONTAINER}' stopped with status '${c_status}' (exit=${c_exit_code})"
    fi
    if [ "${c_restarts:-0}" -gt "$((INITIAL_RESTARTS + 1))" ] \
      || { [ "$c_restarting" = "true" ] && [ "${c_restarts:-0}" -gt "$INITIAL_RESTARTS" ]; }; then
      fail_deploy "container '${APP_CONTAINER}' appears to be crash-looping (restarts=${c_restarts}, status=${c_status}, exit=${c_exit_code})"
    fi
  fi

  http_code="$(curl -sS --max-time 3 -o "$HEALTH_BODY_FILE" -w '%{http_code}' "$HEALTH_URL" 2>/dev/null || true)"
  http_code="${http_code##*$'\n'}"
  last_http_code="${http_code:-000}"

  if [ "$last_http_code" = "200" ] && is_health_payload_ready; then
    sleep 1
    post_state="$(get_container_state)"
    if [ -n "$post_state" ]; then
      IFS='|' read -r p_status p_running p_restarting p_restarts p_exit_code <<< "$post_state"
      baseline_restarts="${c_restarts:-$INITIAL_RESTARTS}"
      if [ "$p_running" != "true" ] \
        || [ "$p_restarting" = "true" ] \
        || [ "$p_status" != "running" ] \
        || [ "${p_restarts:-0}" -gt "$baseline_restarts" ]; then
        fail_deploy "container '${APP_CONTAINER}' did not stay running stably after health check (status=${p_status}, running=${p_running}, restarts=${p_restarts}, exit=${p_exit_code})"
      fi
    fi

    body="$(cat "$HEALTH_BODY_FILE")"
    echo "[update] PASS (${i}s): ${HEALTH_URL} -> ${body}"
    docker compose ps anymath
    exit 0
  fi
  sleep 1
done

fail_deploy "${HEALTH_URL} did not return HTTP 200 with ready migrations within ${WAIT_SECONDS}s (last_http=${last_http_code})"
