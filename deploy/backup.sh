#!/usr/bin/env bash
# Creates a PostgreSQL custom-format dump from `postgres`, archives
# local `/data/uploads` (when not using external RustFS S3), optionally syncs
# offsite via `rclone`, and rotates local backups older than 30 days.
#
# Usage:
#   ./deploy/backup.sh
#   BACKUP_DIR=/var/backups/anymath RCLONE_REMOTE=rustfs:anymath-backups ./deploy/backup.sh
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . "./.env"
  set +a
fi

BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/anymath}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
PG_CONTAINER="${PG_CONTAINER:-postgres}"
PG_USER="${PG_USER:-postgres}"
PG_DB="${PG_DB:-anymath}"
APP_CONTAINER="${APP_CONTAINER:-anymath}"
UPLOADS_VOLUME="${UPLOADS_VOLUME:-anymath_anymath_uploads}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"

mkdir -p "$BACKUP_DIR"

DB_FILE="$BACKUP_DIR/anymath-db-${STAMP}.dump"
UPLOADS_FILE="$BACKUP_DIR/anymath-uploads-${STAMP}.tar.gz"
ARCHIVED_UPLOADS=0

echo "[backup] Dumping database $PG_DB from $PG_CONTAINER..."
docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -d "$PG_DB" --format=custom --no-owner > "$DB_FILE"
echo "[backup] Database dump written: $DB_FILE ($(du -h "$DB_FILE" | cut -f1))"

if [ -n "${S3_BUCKET:-}" ] && [ -n "${S3_ACCESS_KEY_ID:-}" ] && [ -n "${S3_SECRET_ACCESS_KEY:-}" ]; then
  echo "[backup] Media storage is RustFS S3 (${S3_ENDPOINT:-http://s3:9000}/$S3_BUCKET); skipping local /data/uploads tar."
else
  echo "[backup] Archiving local /data/uploads..."
  if docker inspect -f '{{.State.Running}}' "$APP_CONTAINER" 2>/dev/null | grep -q true; then
    docker exec "$APP_CONTAINER" tar -czf - -C /data uploads > "$UPLOADS_FILE"
  else
    docker run --rm -v "${UPLOADS_VOLUME}:/data/uploads:ro" alpine:3.20 tar -czf - -C /data uploads > "$UPLOADS_FILE"
  fi
  ARCHIVED_UPLOADS=1
  echo "[backup] Uploads archive written: $UPLOADS_FILE ($(du -h "$UPLOADS_FILE" | cut -f1))"
fi

if [ -n "${RCLONE_REMOTE:-}" ]; then
  if command -v rclone >/dev/null 2>&1; then
    echo "[backup] Syncing to $RCLONE_REMOTE..."
    rclone copy "$DB_FILE" "$RCLONE_REMOTE"
    if [ "$ARCHIVED_UPLOADS" -eq 1 ]; then
      rclone copy "$UPLOADS_FILE" "$RCLONE_REMOTE"
    fi
    echo "[backup] Offsite sync complete."
  else
    echo "[backup] Warning: RCLONE_REMOTE is set but rclone is not installed; skipping offsite sync." >&2
  fi
fi

echo "[backup] Rotating local backups older than ${RETENTION_DAYS} days..."
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'anymath-db-*.dump' -o -name 'anymath-uploads-*.tar.gz' \) -mtime "+${RETENTION_DAYS}" -delete
echo "[backup] Done."
