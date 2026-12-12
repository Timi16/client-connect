#!/usr/bin/env bash
# Saves all data to backups/. The archive contains server keys: store it somewhere safe.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
mkdir -p backups
FILE="client-connect-$(date +%Y%m%d-%H%M%S).tgz"
RUNNING=$(docker compose ps --services --status running | grep -E '^(app|meshcentral)$' || true)
restart() { [ -z "$RUNNING" ] || docker compose start $RUNNING; }
trap restart EXIT
docker compose stop app meshcentral
docker run --rm \
  -v client-connect_mesh-data:/v/mesh-data:ro -v client-connect_mesh-files:/v/mesh-files:ro \
  -v client-connect_app-data:/v/app-data:ro -v "$PWD/.env:/v/env:ro" -v "$PWD/backups:/out" \
  caddy:2-alpine sh -c "umask 077; tar czf /out/$FILE -C /v ."
chmod 600 "backups/$FILE"
echo "Saved backups/$FILE"
