#!/usr/bin/env bash
# Changes the dashboard password. Existing logins are signed out.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Run scripts/start.sh first."; exit 1; }
read -rsp "New dashboard password: " P; echo
HASH=$(printf %s "$P" | scripts/hash-password.sh)
TMP=$(mktemp)
sed -e "s/^OPERATOR_PASSWORD_HASH=.*/OPERATOR_PASSWORD_HASH=$HASH/" -e "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env > "$TMP"
cat "$TMP" > .env; rm -f "$TMP"
docker compose up -d app
echo "Password changed."
