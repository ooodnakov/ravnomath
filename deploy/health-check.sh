#!/usr/bin/env bash
# Health check for production AnyMath endpoints (`$APP_URL/api/health` and
# optional `$LANDING_URL/`) plus a low-disk warning when available space on the
# project filesystem drops below `MIN_FREE_DISK_MIB` (default 8192 MiB).
# Designed for cron execution: exits non-zero on app failure, low disk, or a disk
# measurement error; deduplicates Telegram alerts using state files. App-down and
# low-disk alerts are tracked and recovered independently, and send once per state
# transition. Disk alerts never mark the app as down, and app alerts never clear or
# suppress disk state.
#
# Usage:
#   ./deploy/health-check.sh
#   APP_HEALTH_URL=https://app.example.com/api/health LANDING_HEALTH_URL=https://example.com/ ./deploy/health-check.sh
#   MIN_FREE_DISK_MIB=16384 ./deploy/health-check.sh
#
# Environment:
#   MIN_FREE_DISK_MIB  Minimum free MiB on the project filesystem (default: 8192)
#   HEALTH_STATE_FILE  App health state file (disk state uses "${HEALTH_STATE_FILE}.disk")
set -euo pipefail

cd "$(dirname "$0")/.."
PROJECT_ROOT="$PWD"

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
DISK_STATE_FILE="${STATE_FILE}.disk"
MIN_FREE_DISK_MIB="${MIN_FREE_DISK_MIB:-8192}"
TELEGRAM_BOT_TOKEN="${TELEGRAM_BOT_TOKEN:-}"
ALERT_TELEGRAM_CHAT_ID="${ALERT_TELEGRAM_CHAT_ID:-}"
HOST_LABEL="${HOST_LABEL:-$(hostname -s 2>/dev/null || echo anymath)}"

if ! [[ "$CHECK_TIMEOUT" =~ ^[0-9]+([.][0-9]+)?$ ]] || [ "$CHECK_TIMEOUT" = "0" ]; then
  echo "[health-check] CHECK_TIMEOUT must be a positive number (got: '${CHECK_TIMEOUT}')." >&2
  exit 2
fi
if ! [[ "$MIN_FREE_DISK_MIB" =~ ^[0-9]+$ ]] || [ "$MIN_FREE_DISK_MIB" -lt 1 ]; then
  echo "[health-check] MIN_FREE_DISK_MIB must be a positive integer (got: '${MIN_FREE_DISK_MIB}')." >&2
  exit 2
fi
MIN_FREE_DISK_MIB=$((10#$MIN_FREE_DISK_MIB))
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

read_disk_state() {
  DISK_PREV_STATUS="ok"
  DISK_PREV_SINCE=""
  if [ -f "$DISK_STATE_FILE" ]; then
    DISK_PREV_STATUS="$(awk -F= '$1=="STATUS"{print $2; exit}' "$DISK_STATE_FILE" 2>/dev/null || echo "ok")"
    DISK_PREV_SINCE="$(awk -F= '$1=="SINCE"{print substr($0, index($0, "=") + 1); exit}' "$DISK_STATE_FILE" 2>/dev/null || true)"
  fi
  if [ -z "$DISK_PREV_STATUS" ]; then
    DISK_PREV_STATUS="ok"
  fi
}

write_disk_state() {
  local status="$1"
  local since="$2"
  local reason="${3:-}"
  local state_dir state_tmp
  state_dir="$(dirname "$DISK_STATE_FILE")"
  mkdir -p "$state_dir"
  state_tmp="$(mktemp "${state_dir}/.anymath-disk-state.XXXXXX")"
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
  mv "$state_tmp" "$DISK_STATE_FILE"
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

APP_FAILED=0
if [ "${#FAILURES[@]}" -gt 0 ]; then
  APP_FAILED=1
  REASON="$(printf '%s; ' "${FAILURES[@]}")"
  REASON="${REASON%; }"
  echo "[health-check] FAILED (${NOW_UTC}): ${REASON}" >&2

  if [ "$PREV_STATUS" != "down" ]; then
    write_state "down" "$NOW_UTC" "$REASON"
    send_telegram "AnyMath DOWN (${HOST_LABEL}, ${NOW_UTC}): ${REASON}"
  else
    echo "[health-check] Alert suppressed (already down since ${PREV_SINCE:-unknown})." >&2
  fi
elif [ "$PREV_STATUS" = "down" ]; then
  write_state "up" "$NOW_UTC" ""
  HEALTH_TARGETS="${APP_HEALTH_URL}${LANDING_HEALTH_URL:+ and ${LANDING_HEALTH_URL}}"
  send_telegram "AnyMath RECOVERED (${HOST_LABEL}, ${NOW_UTC}): ${HEALTH_TARGETS} healthy (was down since ${PREV_SINCE:-unknown})."
  echo "[health-check] RECOVERED (${NOW_UTC}, was down since ${PREV_SINCE:-unknown})."
else
  write_state "up" "${PREV_SINCE:-$NOW_UTC}" ""
  echo "[health-check] OK (${NOW_UTC})."
fi

DISK_WARNING=0
DISK_CHECK_ERROR=0
if ! DISK_FREE_KIB="$(df -Pk "$PROJECT_ROOT" 2>"$TMP_DIR/df.err" \
  | awk 'NF >= 4 && $4 ~ /^[0-9]+$/ { available = $4 } END { if (available != "") print available }')" \
  || [ -z "$DISK_FREE_KIB" ]; then
  echo "[health-check] ERROR (${NOW_UTC}): could not determine free space on project filesystem." >&2
  DISK_CHECK_ERROR=1
else
  DISK_FREE_MIB=$((10#$DISK_FREE_KIB / 1024))
  read_disk_state
  if [ "$DISK_FREE_MIB" -lt "$MIN_FREE_DISK_MIB" ]; then
    DISK_WARNING=1
    if [ "$DISK_PREV_STATUS" != "low" ]; then
      DISK_REASON="${DISK_FREE_MIB} MiB free on project filesystem, below minimum ${MIN_FREE_DISK_MIB} MiB"
      write_disk_state "low" "$NOW_UTC" "$DISK_REASON"
      send_telegram "AnyMath LOW DISK (${HOST_LABEL}, ${NOW_UTC}): ${DISK_REASON}."
      echo "[health-check] LOW DISK (${NOW_UTC}): ${DISK_REASON}." >&2
    fi
  elif [ "$DISK_PREV_STATUS" = "low" ]; then
    write_disk_state "ok" "$NOW_UTC" ""
    send_telegram "AnyMath DISK RECOVERED (${HOST_LABEL}, ${NOW_UTC}): ${DISK_FREE_MIB} MiB free on project filesystem (minimum ${MIN_FREE_DISK_MIB} MiB, was low since ${DISK_PREV_SINCE:-unknown})."
    echo "[health-check] DISK RECOVERED (${NOW_UTC}, was low since ${DISK_PREV_SINCE:-unknown})."
  fi
fi

if [ "$APP_FAILED" -eq 1 ] || [ "$DISK_WARNING" -eq 1 ] || [ "$DISK_CHECK_ERROR" -eq 1 ]; then
  exit 1
fi
