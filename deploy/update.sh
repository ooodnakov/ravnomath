#!/usr/bin/env bash
# Pulls the latest main, rebuilds the image, restarts the container,
# and waits until local /api/health reports healthy.
# Usage: ./deploy/update.sh
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . "./.env"
  set +a
fi

PORT="${PORT:-8095}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${PORT}/api/health}"
WAIT_SECONDS="${WAIT_SECONDS:-30}"

git fetch --quiet origin main
git reset --hard origin/main

docker compose build anymath
docker compose up -d anymath

for i in $(seq 1 "$WAIT_SECONDS"); do
  if body="$(curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null)" \
    && printf '%s' "$body" | grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' \
    && printf '%s' "$body" | grep -Eq '"db"[[:space:]]*:[[:space:]]*"ok"'; then
    echo "[update] PASS (${i}s): ${HEALTH_URL} -> ${body}"
    docker compose ps anymath
    exit 0
  fi
  sleep 1
done

echo "[update] FAIL: ${HEALTH_URL} did not become healthy within ${WAIT_SECONDS}s" >&2
docker compose ps anymath >&2 || true
docker logs --tail 40 anymath >&2 || true
exit 1
