#!/usr/bin/env bash
# Replaces all current data with a backup: scripts/restore.sh backups/<file>.tgz
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f "${1:-}" ] || { echo "Usage: scripts/restore.sh backups/<file>.tgz"; exit 1; }
FILE="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
read -rp "This replaces ALL current Client Connect data. Type RESTORE to continue: " OK
[ "$OK" = RESTORE ] || { echo "Cancelled."; exit 1; }
[ ! -f .env ] || docker compose --profile lan --profile public --profile tunnel down
docker run --rm \
  -v client-connect_mesh-data:/v/mesh-data -v client-connect_mesh-files:/v/mesh-files \
  -v client-connect_app-data:/v/app-data -v "$FILE:/backup.tgz:ro" \
  caddy:2-alpine sh -c 'find /v/mesh-data /v/mesh-files /v/app-data -mindepth 1 -delete; tar xzf /backup.tgz -C /v ./mesh-data ./mesh-files ./app-data'
umask 077
tar xzOf "$FILE" ./env > .env
echo "Restored. Now run scripts/start.sh"
