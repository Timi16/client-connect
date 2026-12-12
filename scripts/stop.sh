#!/usr/bin/env bash
# Stops everything and closes any tunnel. Data is kept.
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose --profile lan --profile public --profile tunnel down
