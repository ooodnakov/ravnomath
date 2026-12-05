#!/usr/bin/env bash
# Pulls the latest main, rebuilds the image, and restarts the container.
# Usage: ./deploy/update.sh
set -euo pipefail

cd "$(dirname "$0")/.."

git fetch --quiet origin main
git reset --hard origin/main

docker compose build anymath
docker compose up -d anymath

docker compose ps anymath
