#!/usr/bin/env bash
# Health check for production AnyMath endpoints (`$APP_URL/api/health` and
# optional `$LANDING_URL/`). Designed for cron execution: exits non-zero on
# failure, deduplicates Telegram down alerts using a state file, and sends a
# single recovery notice when all endpoints become healthy again.
#
# Usage:
#   ./deploy/health-check.sh
#   APP_HEALTH_URL=https://app.example.com/api/health LANDING_HEALTH_URL=https://example.com/ ./deploy/health-check.sh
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

DEFAULT_APP_HEALTH_URL="http://127.0.0.1:${PORT:-8095}/api/health"
if [ -n "${APP_URL:-}" ]; then
  DEFAULT_APP_HEALTH_URL="${APP_URL%/}/api/health"
fi
APP_HEALTH_URL="${APP_HEALTH_URL:-$DEFAULT_APP_HEALTH_URL}"
LANDING_HEALTH_URL="${LANDING_HEALTH_URL:-${LANDING_URL:+${LANDING_URL%/}/}}"
CHECK_TIMEOUT="${CHECK_TIMEOUT:-10}"
STATE_FILE="${HEALTH_STATE_FILE:-/tmp/anymath-health-state}"
TELEGRAM_BOT_TOKEN="${TELEGRAM_BOT_TOKEN:-}"
ALERT_TELEGRAM_CHAT_ID="${ALERT_TELEGRAM_CHAT_ID:-}"
HOST_LABEL="${HOST_LABEL:-$(hostname -s 2>/dev/null || echo anymath)}"

if ! [[ "$CHECK_TIMEOUT" =~ ^[0-9]+([.][0-9]+)?$ ]] || [ "$CHECK_TIMEOUT" = "0" ]; then
  echo "[health-check] CHECK_TIMEOUT must be a positive number (got: '${CHECK_TIMEOUT}')." >&2
  exit 2
fi
if ! command -v curl >/dev/null 2>&1; then
  echo "[health-check] curl is required but not installed." >&2
  exit 1
fi

NOW_UTC="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

send_telegram() {
  local message="$1"
  if [ -z "$TELEGRAM_BOT_TOKEN" ] || [ -z "$ALERT_TELEGRAM_CHAT_ID" ]; then
    return 0
  fi
  curl -fsS --max-time 10 \
    -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${ALERT_TELEGRAM_CHAT_ID}" \
    --data-urlencode "text=${message}" \
    >/dev/null 2>&1 || echo "[health-check] Warning: failed to send Telegram notification." >&2
}

read_prev_state() {
  PREV_STATUS="up"
  PREV_SINCE=""
  if [ -f "$STATE_FILE" ]; then
    PREV_STATUS="$(awk -F= '$1=="STATUS"{print $2; exit}' "$STATE_FILE" 2>/dev/null || echo "up")"
    PREV_SINCE="$(awk -F= '$1=="SINCE"{print substr($0, index($0, "=") + 1); exit}' "$STATE_FILE" 2>/dev/null || true)"
  fi
  if [ -z "$PREV_STATUS" ]; then
    PREV_STATUS="up"
  fi
}

write_state() {
  local status="$1"
  local since="$2"
  local reason="${3:-}"
  local state_dir
  state_dir="$(dirname "$STATE_FILE")"
  mkdir -p "$state_dir"
  local state_tmp
  state_tmp="$(mktemp "${state_dir}/.anymath-health-state.XXXXXX")"
  if ! {
    printf 'STATUS=%s\n' "$status"
    printf 'SINCE=%s\n' "$since"
    printf 'UPDATED=%s\n' "$NOW_UTC"
    if [ -n "$reason" ]; then
      printf 'REASON=%s\n' "$reason"
    fi
  } > "$state_tmp"; then
    rm -f "$state_tmp"
    return 1
  fi
  mv "$state_tmp" "$STATE_FILE"
}

FAILURES=()

# 1. Check API health endpoint
APP_BODY="$TMP_DIR/app-health.json"
APP_CODE=""
if ! APP_CODE="$(curl -sS --max-time "$CHECK_TIMEOUT" -o "$APP_BODY" -w '%{http_code}' "$APP_HEALTH_URL" 2>"$TMP_DIR/app.err")"; then
  APP_CODE="${APP_CODE:-000}"
fi
APP_CODE="${APP_CODE##*$'\n'}"
if [ "$APP_CODE" != "200" ]; then
  ERR_DETAIL="$(tr '\n' ' ' < "$TMP_DIR/app.err" | sed 's/[[:space:]]*$//')"
  FAILURES+=("app API ${APP_HEALTH_URL} returned HTTP ${APP_CODE}${ERR_DETAIL:+ (${ERR_DETAIL})}")
else
  if ! grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' "$APP_BODY" \
    || ! grep -Eq '"db"[[:space:]]*:[[:space:]]*"ok"' "$APP_BODY" \
    || grep -Eq '"ok"[[:space:]]*:[[:space:]]*false' "$APP_BODY"; then
    FAILURES+=("app API ${APP_HEALTH_URL} reported unhealthy payload")
  fi
fi

# 2. Check optional landing page when configured
if [ -n "$LANDING_HEALTH_URL" ]; then
  LANDING_BODY="$TMP_DIR/landing.html"
  LANDING_CODE=""
  if ! LANDING_CODE="$(curl -sS --max-time "$CHECK_TIMEOUT" -o "$LANDING_BODY" -w '%{http_code}' "$LANDING_HEALTH_URL" 2>"$TMP_DIR/landing.err")"; then
    LANDING_CODE="${LANDING_CODE:-000}"
  fi
  LANDING_CODE="${LANDING_CODE##*$'\n'}"
  if [ "$LANDING_CODE" != "200" ]; then
    ERR_DETAIL="$(tr '\n' ' ' < "$TMP_DIR/landing.err" | sed 's/[[:space:]]*$//')"
    FAILURES+=("landing ${LANDING_HEALTH_URL} returned HTTP ${LANDING_CODE}${ERR_DETAIL:+ (${ERR_DETAIL})}")
  elif ! grep -qi '<html' "$LANDING_BODY"; then
    FAILURES+=("landing ${LANDING_HEALTH_URL} did not return HTML")
  fi
fi

read_prev_state

if [ "${#FAILURES[@]}" -gt 0 ]; then
  REASON="$(printf '%s; ' "${FAILURES[@]}")"
  REASON="${REASON%; }"
  echo "[health-check] FAILED (${NOW_UTC}): ${REASON}" >&2

  if [ "$PREV_STATUS" != "down" ]; then
    write_state "down" "$NOW_UTC" "$REASON"
    send_telegram "AnyMath DOWN (${HOST_LABEL}, ${NOW_UTC}): ${REASON}"
  else
    echo "[health-check] Alert suppressed (already down since ${PREV_SINCE:-unknown})." >&2
  fi
  exit 1
fi

if [ "$PREV_STATUS" = "down" ]; then
  write_state "up" "$NOW_UTC" ""
  HEALTH_TARGETS="${APP_HEALTH_URL}${LANDING_HEALTH_URL:+ and ${LANDING_HEALTH_URL}}"
  send_telegram "AnyMath RECOVERED (${HOST_LABEL}, ${NOW_UTC}): ${HEALTH_TARGETS} healthy (was down since ${PREV_SINCE:-unknown})."
  echo "[health-check] RECOVERED (${NOW_UTC}, was down since ${PREV_SINCE:-unknown})."
else
  write_state "up" "${PREV_SINCE:-$NOW_UTC}" ""
  echo "[health-check] OK (${NOW_UTC})."
fi
