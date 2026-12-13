#!/usr/bin/env bash
# Mints one sign-up invite code and prints it. The dashboard must be running.
# Use when SIGNUP_MODE=invite to let a specific person create an account.
set -euo pipefail
cd "$(dirname "$0")/.."

docker compose exec -T app node -e '
const { randomBytes } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/data/client-connect.db");
const code = randomBytes(9).toString("base64url");
db.prepare("INSERT INTO invites (code, created_at) VALUES (?, ?)").run(code, Date.now());
process.stdout.write(code);
'
echo
