#!/usr/bin/env bash
# Imports a validated question-bank JSON file into the running AnyMath container,
# either locally on the server or remotely over SSH with gzip streaming.
#
# Usage:
#   Local mode (run on the server):
#     ./deploy/import-bank.sh /path/to/valid-bank.json [import.ts options]
#
#   Remote SSH mode (run from a workstation):
#     ./deploy/import-bank.sh --remote <ssh-host> [--remote-dir /path/to/anymath] /path/to/valid-bank.json [import.ts options]
#
# Environment variables (also read from .env when present):
#   APP_CONTAINER   Docker container name (default: anymath)
#   REMOTE_HOST     Default SSH host when --remote is omitted (optional)
#   REMOTE_DIR      Optional remote repository directory (used to read .env on remote host)
#   SSH_BIN         SSH binary to use (default: ssh)
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  ./deploy/import-bank.sh [options] <path/to/valid-bank.json[.gz]> [-- <extra import.ts flags>]

Options:
  --remote <ssh-host>     Stream gzip-compressed bank over SSH and import on the remote host
  --remote-dir <dir>      Remote repo directory (reads .env for APP_CONTAINER if not overridden)
  --container <name>      Target Docker container name (default: $APP_CONTAINER or anymath)
  --no-upsert             Insert only; skip existing records instead of updating (--upsert is default)
  --dry-run               Pass --dry-run to scripts/bank/import.ts (skip live DB summary)
  --verified-only         Pass --verified-only to scripts/bank/import.ts
  --auto-only             Pass --auto-only to scripts/bank/import.ts
  --with-visual           Pass --with-visual to scripts/bank/import.ts
  --grades <spec>         Pass --grades <spec> (e.g. 5-11 or 7,8,9)
  --source <name>         Pass --source <name>
  --limit <N>             Pass --limit <N>
  --batch-size <N>        Pass --batch-size <N>
  -h, --help              Show this help message

Examples:
  ./deploy/import-bank.sh /path/to/valid-bank.json
  ./deploy/import-bank.sh --remote user@server --remote-dir /srv/anymath /path/to/valid-bank.json
  ./deploy/import-bank.sh --remote user@server --dry-run /path/to/valid-bank.json
EOF
}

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

sh_quote() {
  printf "'%s'" "${1//\'/\'\\\'\'}"
}

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
load_dotenv "${REPO_ROOT}/.env"

APP_CONTAINER_CLI=""
REMOTE_HOST="${REMOTE_HOST:-}"
REMOTE_DIR="${REMOTE_DIR:-}"
SSH_BIN="${SSH_BIN:-ssh}"
USE_UPSERT=1
DRY_RUN=0
INPUT_FILE=""
EXTRA_IMPORT_ARGS=()

while [ "$#" -gt 0 ]; do
  case "$1" in
    --remote)
      [ "$#" -ge 2 ] || { echo "[import-bank] Missing value for --remote" >&2; exit 2; }
      REMOTE_HOST="$2"
      shift 2
      ;;
    --remote=*)
      REMOTE_HOST="${1#--remote=}"
      shift
      ;;
    --remote-dir)
      [ "$#" -ge 2 ] || { echo "[import-bank] Missing value for --remote-dir" >&2; exit 2; }
      REMOTE_DIR="$2"
      shift 2
      ;;
    --remote-dir=*)
      REMOTE_DIR="${1#--remote-dir=}"
      shift
      ;;
    --container)
      [ "$#" -ge 2 ] || { echo "[import-bank] Missing value for --container" >&2; exit 2; }
      APP_CONTAINER_CLI="$2"
      shift 2
      ;;
    --container=*)
      APP_CONTAINER_CLI="${1#--container=}"
      shift
      ;;
    --no-upsert)
      USE_UPSERT=0
      shift
      ;;
    --upsert)
      USE_UPSERT=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      EXTRA_IMPORT_ARGS+=("--dry-run")
      shift
      ;;
    --verified-only|--auto-only|--with-visual)
      EXTRA_IMPORT_ARGS+=("$1")
      shift
      ;;
    --grades|--source|--limit|--batch-size)
      [ "$#" -ge 2 ] || { echo "[import-bank] Missing value for $1" >&2; exit 2; }
      EXTRA_IMPORT_ARGS+=("$1" "$2")
      shift 2
      ;;
    --grades=*|--source=*|--limit=*|--batch-size=*)
      EXTRA_IMPORT_ARGS+=("$1")
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      shift
      while [ "$#" -gt 0 ]; do
        EXTRA_IMPORT_ARGS+=("$1")
        shift
      done
      ;;
    -*)
      echo "[import-bank] Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [ -n "$INPUT_FILE" ]; then
        echo "[import-bank] Unexpected extra positional argument: $1" >&2
        usage >&2
        exit 2
      fi
      INPUT_FILE="$1"
      shift
      ;;
  esac
done

if [ -z "$INPUT_FILE" ]; then
  echo "[import-bank] Missing path to valid-bank.json." >&2
  usage >&2
  exit 2
fi

if [ ! -f "$INPUT_FILE" ] || [ ! -s "$INPUT_FILE" ]; then
  echo "[import-bank] Input file does not exist or is empty: ${INPUT_FILE}" >&2
  exit 1
fi

APP_CONTAINER="${APP_CONTAINER_CLI:-${APP_CONTAINER:-anymath}}"

IMPORT_ARGS=()
if [ "$USE_UPSERT" -eq 1 ]; then
  IMPORT_ARGS+=("--upsert")
fi
if [ "${#EXTRA_IMPORT_ARGS[@]}" -gt 0 ]; then
  IMPORT_ARGS+=("${EXTRA_IMPORT_ARGS[@]}")
fi

IFS= read -r -d '' STATS_JS <<'STATS_EOF' || true
import { createPool, createSql } from "./server/db.ts";
const url = process.env.DATABASE_URL?.trim();
if (!url) { console.error("[import-bank] DATABASE_URL is not set inside container."); process.exit(1); }
const pool = createPool(url);
const sql = createSql(pool);
try {
  const cols = await sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'question_bank' AND column_name = 'textbook_id'`;
  const hasTextbook = cols.length > 0;
  const [counts] = hasTextbook
    ? await sql`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE verified)::int AS verified, COUNT(*) FILTER (WHERE question ? 'visual')::int AS with_visual, COUNT(*) FILTER (WHERE textbook_id IS NOT NULL)::int AS with_textbook FROM question_bank`
    : await sql`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE verified)::int AS verified, COUNT(*) FILTER (WHERE question ? 'visual')::int AS with_visual, 0::int AS with_textbook FROM question_bank`;
  const byGrade = await sql`SELECT COALESCE(grade::text, 'none') AS grade, COUNT(*)::int AS cnt FROM question_bank GROUP BY grade ORDER BY grade NULLS LAST`;
  const gradeLine = byGrade.map((r) => `${r.grade}:${r.cnt}`).join(", ");
  console.log(`[import-bank] Live DB counts: total=${counts.total}, verified=${counts.verified}, with_visual=${counts.with_visual}, with_textbook=${counts.with_textbook}`);
  if (gradeLine) console.log(`[import-bank] By grade: ${gradeLine}`);
} finally {
  await sql.end();
}
STATS_EOF

if [ -z "$REMOTE_HOST" ]; then
  if ! command -v docker >/dev/null 2>&1; then
    echo "[import-bank] docker is not installed or not in PATH." >&2
    exit 1
  fi

  CONTAINER_TMP="/tmp/valid-bank-$$.json"
  LOCAL_TMP=""

  cleanup_local() {
    [ -n "$LOCAL_TMP" ] && rm -f "$LOCAL_TMP" || true
    docker exec "$APP_CONTAINER" rm -f "$CONTAINER_TMP" >/dev/null 2>&1 || true
  }
  trap cleanup_local EXIT

  SOURCE_JSON="$INPUT_FILE"
  if [[ "$INPUT_FILE" == *.gz ]]; then
    if ! command -v gzip >/dev/null 2>&1; then
      echo "[import-bank] gzip is required to decompress ${INPUT_FILE}." >&2
      exit 1
    fi
    LOCAL_TMP="$(mktemp "${TMPDIR:-/tmp}/anymath-bank-XXXXXX.json")"
    gzip -dc "$INPUT_FILE" > "$LOCAL_TMP"
    if [ ! -s "$LOCAL_TMP" ]; then
      echo "[import-bank] Decompressed file is empty: ${INPUT_FILE}" >&2
      exit 1
    fi
    SOURCE_JSON="$LOCAL_TMP"
  fi

  echo "[import-bank] Copying $(basename "$INPUT_FILE") into container '${APP_CONTAINER}'..."
  docker cp "$SOURCE_JSON" "${APP_CONTAINER}:${CONTAINER_TMP}"

  if [ -n "$LOCAL_TMP" ]; then
    rm -f "$LOCAL_TMP"
    LOCAL_TMP=""
  fi

  echo "[import-bank] Running scripts/bank/import.ts inside '${APP_CONTAINER}'..."
  docker exec "$APP_CONTAINER" bun scripts/bank/import.ts --in "$CONTAINER_TMP" "${IMPORT_ARGS[@]}"

  if [ "$DRY_RUN" -eq 0 ]; then
    docker exec "$APP_CONTAINER" bun -e "$STATS_JS"
  fi

  echo "[import-bank] Done."
  exit 0
fi

# Remote SSH mode
if ! command -v "$SSH_BIN" >/dev/null 2>&1; then
  echo "[import-bank] SSH binary not found: ${SSH_BIN}" >&2
  exit 1
fi
if [[ "$INPUT_FILE" != *.gz ]] && ! command -v gzip >/dev/null 2>&1; then
  echo "[import-bank] gzip is required for remote streaming." >&2
  exit 1
fi

IFS= read -r -d '' REMOTE_SCRIPT <<'REMOTE_EOF' || true
set -euo pipefail
container="$1"
container_forced="$2"
remote_dir="$3"
dry_run="$4"
stats_js="$5"
shift 5

if [ -n "$remote_dir" ]; then
  cd "$remote_dir"
  if [ "$container_forced" != "1" ] && [ -f ".env" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      line="${line%$'\r'}"
      line="${line#"${line%%[![:space:]]*}"}"
      case "$line" in
        export[[:space:]]*) line="${line#export}"; line="${line#"${line%%[![:space:]]*}"}" ;;
      esac
      case "$line" in
        APP_CONTAINER=*)
          val="${line#APP_CONTAINER=}"
          val="${val#"${val%%[![:space:]]*}"}"
          val="${val%"${val##*[![:space:]]}"}"
          sq="'"
          val="${val#\"}"; val="${val%\"}"
          val="${val#"$sq"}"; val="${val%"$sq"}"
          [ -n "$val" ] && container="$val"
          break
          ;;
      esac
    done < ".env"
  fi
fi

remote_tmp="$(mktemp /tmp/anymath-bank-XXXXXX.json)"
container_tmp="/tmp/valid-bank-$$.json"
cleanup() {
  rm -f "$remote_tmp" || true
  docker exec "$container" rm -f "$container_tmp" >/dev/null 2>&1 || true
}
trap cleanup EXIT

gzip -dc > "$remote_tmp"
if [ ! -s "$remote_tmp" ]; then
  echo "[import-bank] Received empty payload on remote host." >&2
  exit 1
fi

echo "[import-bank] Copying payload into container '${container}'..."
docker cp "$remote_tmp" "${container}:${container_tmp}"
rm -f "$remote_tmp"

echo "[import-bank] Running scripts/bank/import.ts inside '${container}'..."
docker exec "$container" bun scripts/bank/import.ts --in "$container_tmp" "$@"

if [ "$dry_run" -eq 0 ]; then
  docker exec "$container" bun -e "$stats_js"
fi
echo "[import-bank] Done."
REMOTE_EOF

CONTAINER_FORCED=0
if [ -n "$APP_CONTAINER_CLI" ]; then
  CONTAINER_FORCED=1
fi

REMOTE_CMD="bash -c $(sh_quote "$REMOTE_SCRIPT") _ $(sh_quote "$APP_CONTAINER") $(sh_quote "$CONTAINER_FORCED") $(sh_quote "$REMOTE_DIR") $(sh_quote "$DRY_RUN") $(sh_quote "$STATS_JS")"
for arg in "${IMPORT_ARGS[@]}"; do
  REMOTE_CMD+=" $(sh_quote "$arg")"
done

echo "[import-bank] Streaming $(basename "$INPUT_FILE") over SSH to '${REMOTE_HOST}'..."
if [[ "$INPUT_FILE" == *.gz ]]; then
  "$SSH_BIN" "$REMOTE_HOST" "$REMOTE_CMD" < "$INPUT_FILE"
else
  gzip -c "$INPUT_FILE" | "$SSH_BIN" "$REMOTE_HOST" "$REMOTE_CMD"
fi
