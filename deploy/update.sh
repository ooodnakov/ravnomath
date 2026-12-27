#!/usr/bin/env bash
# Fast-forward main and replace the Compose service. Restore only the image
# on failure: migrations, files and external content are never rewound.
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
SKIP_GIT_SYNC="${SKIP_GIT_SYNC:-0}"
previous_image=""
replacement_started=0

fail_deploy() {
  echo "[update] FAIL: $1" >&2
  exit 1
}

require_clean_main() {
  local branch changes
  branch="$(git symbolic-ref -q HEAD)" && [ "$branch" = refs/heads/main ] \
    || fail_deploy 'expected a checkout of main'
  changes="$(git status --porcelain --untracked-files=normal --ignore-submodules=none)" \
    && [ -z "$changes" ] || fail_deploy 'expected a clean working tree and index'
}

sync_repositories() {
  local target
  require_clean_main
  git fetch --quiet origin refs/heads/main >/dev/null 2>&1 || fail_deploy 'cannot fetch origin/main'
  target="$(git rev-parse --verify FETCH_HEAD)" || fail_deploy 'cannot resolve fetched main'
  git merge-base --is-ancestor HEAD "$target" || fail_deploy 'main is ahead of or diverged from origin/main'
  git merge --ff-only --no-overwrite-ignore --quiet "$target" >/dev/null 2>&1 \
    || fail_deploy 'fast-forward failed'
  require_clean_main

  CONTENT_HOST_DIR="${CONTENT_HOST_DIR:-./content}"
  mkdir -p -- "$CONTENT_HOST_DIR"
  if [ -d "$CONTENT_HOST_DIR/.git" ]; then
    echo '[update] syncing external content repo...'
    git -C "$CONTENT_HOST_DIR" pull --ff-only --quiet >/dev/null 2>&1 \
      || fail_deploy 'external content fast-forward failed'
  fi
}

# Empty output is legitimate only before the first deployment. Never guess a
# container by name or infer the running image from the mutable :local tag.
running_container() {
  local cid
  cid="$(docker compose ps -q --status running anymath 2>/dev/null)" || return 1
  [[ "$cid" != *$'\n'* ]] || return 1
  printf '%s' "$cid"
}

container_state() {
  docker inspect -f '{{.Image}}|{{.State.Status}}|{{.State.Running}}|{{.State.Restarting}}|{{.RestartCount}}|{{.State.StartedAt}}' "$1" 2>/dev/null
}

health_ready() {
  local code
  code="$(curl -q -sS --max-time 3 -o "$HEALTH_BODY_FILE" -w '%{http_code}' -- "$HEALTH_URL" 2>/dev/null)" \
    && [ "$code" = 200 ] || return 1

  # A proxy or stale port can answer for a different process. Probe loopback
  # inside this exact container too, using its Bun to parse both JSON bodies.
  docker exec -i "$1" bun -e '
    const ready = h => h?.ok === true && h.db === "ok" && h.storage?.ok === true &&
      h.migrations?.ready === true && h.migrations.status === "ready";
    if (!ready(await new Response(Bun.stdin.stream()).json())) process.exit(1);
    const r = await fetch("http://127.0.0.1:8095/api/health", {
      redirect: "error", signal: AbortSignal.timeout(3000)
    });
    if (r.status !== 200 || !ready(await r.json())) process.exit(1);
  ' < "$HEALTH_BODY_FILE" >/dev/null 2>&1
}

wait_ready() {
  local expected="$1" cid state current ready deadline=$((SECONDS + WAIT_SECONDS))
  cid="$(running_container)" && [ -n "$cid" ] || return 1
  state="$(container_state "$cid")" || return 1
  # Both starts force a new container. Even a restart before the first probe
  # is a failed release; StartedAt also catches manual restarts.
  [[ "$state" == "$expected|running|true|false|0|"?* ]] || return 1
  while :; do
    ready=0
    if health_ready "$cid"; then
      ready=1
    elif (( SECONDS + 1 >= deadline )); then
      return 1
    fi
    sleep 1 || return 1
    current="$(running_container)" && [ "$current" = "$cid" ] || return 1
    current="$(container_state "$cid")" && [ "$current" = "$state" ] || return 1
    if [ "$ready" = 1 ]; then
      return 0
    fi
  done
}

start_service() {
  docker compose up -d --no-build --pull never --force-recreate anymath >/dev/null 2>&1
}

finish() {
  local status=$?
  trap - EXIT
  if [ "$replacement_started" = 1 ]; then
    status=1
    if [ -z "$previous_image" ]; then
      echo '[update] No previous running image; rollback unavailable.' >&2
    elif docker image tag "$previous_image" anymath:local >/dev/null 2>&1 \
      && start_service && wait_ready "$previous_image"; then
      echo '[update] Rollback verified: previous image is ready.' >&2
    else
      echo '[update] ROLLBACK FAILED: manual intervention required (anymath:rollback).' >&2
    fi
  fi
  rm -f -- "$HEALTH_BODY_FILE"
  exit "$status"
}

main() {
  local cid state candidate
  [[ "$WAIT_SECONDS" =~ ^[1-9][0-9]*$ ]] || fail_deploy 'WAIT_SECONDS must be a positive integer'
  command -v curl >/dev/null || fail_deploy 'curl is required'
  # Serialize tag changes without leaving a lock file in the working tree.
  exec 9<.
  flock -n 9 || fail_deploy 'cannot lock deployment directory'
  if [ "$SKIP_GIT_SYNC" != 1 ]; then
    sync_repositories
  fi

  HEALTH_BODY_FILE="$(mktemp)"
  trap finish EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  cid="$(running_container)" || fail_deploy 'cannot identify Compose service'
  if [ -n "$cid" ]; then
    state="$(container_state "$cid")" || fail_deploy 'cannot inspect previous container'
    [[ "$state" == ?*'|running|true|false|'* ]] || fail_deploy 'previous container not running'
    previous_image="${state%%|*}"
    docker image tag "$previous_image" anymath:rollback >/dev/null 2>&1 \
      || fail_deploy 'cannot protect previous image'
  fi

  echo '[update] Building anymath:local...'
  docker compose build anymath >/dev/null 2>&1 || fail_deploy 'build failed; service not replaced'
  candidate="$(docker image inspect -f '{{.Id}}' anymath:local 2>/dev/null)" \
    && [ -n "$candidate" ] || fail_deploy 'cannot identify built image'

  replacement_started=1
  start_service || fail_deploy 'Compose replacement failed'
  wait_ready "$candidate" || fail_deploy 'new container is unstable or not ready'
  replacement_started=0
  echo '[update] PASS: new image is ready.'
}

main
