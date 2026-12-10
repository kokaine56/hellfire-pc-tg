#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

echo "[HELLFIRE] Pulling latest code..."
git pull --ff-only

echo "[HELLFIRE] Building/pulling Docker container..."
docker compose pull || true
docker compose build --pull

echo "[HELLFIRE] Restarting service..."
docker compose up -d --remove-orphans

echo "[HELLFIRE] Cleaning unused images..."
docker image prune -f

echo "[HELLFIRE] Deploy complete."
