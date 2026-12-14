#!/usr/bin/env bash
# One-command deployment for the machine that runs Docker (usually the server).
#
# Safe to run again at any time. It keeps .env, runtime/, backups/ and every
# Docker volume; it never deletes the database or the MeshCentral identity.
#
#   scripts/deploy.sh                         # use MODE and hosts already in .env
#   scripts/deploy.sh --domain example.com    # mesh.example.com + connect.example.com
#   scripts/deploy.sh --mesh-host mesh.example.com --app-host connect.example.com
#   scripts/deploy.sh --mode lan              # same-network install
#   scripts/deploy.sh --mode tunnel           # temporary Cloudflare address
#   scripts/deploy.sh --no-pull               # deploy the checkout as it is
#   scripts/deploy.sh --no-backup             # skip the pre-deploy backup
#
# Options:
#   --mode lan|public|tunnel   Override MODE from .env
#   --domain example.com       Shorthand for --mesh-host mesh.example.com
#                              and --app-host connect.example.com
#   --mesh-host HOST           Address agents connect to
#   --app-host HOST            Address the dashboard is served from (public)
#   --no-pull                  Do not git pull, even on a clean checkout
#   --no-backup                Do not run scripts/backup.sh first
#   -h, --help                 Show this help
set -Eeuo pipefail
cd "$(dirname "$0")/.."

say()  { printf '\033[1m%s\033[0m\n' "$*"; }
note() { printf '  %s\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*" >&2; }
die()  { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

usage() {
  sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'
}

MODE_ARG=""
MESH_HOST_ARG=""
APP_HOST_ARG=""
DOMAIN_ARG=""
DO_PULL=1
DO_BACKUP=1

while [ $# -gt 0 ]; do
  case "$1" in
    --mode)       MODE_ARG="${2:?--mode needs lan, public or tunnel}"; shift 2 ;;
    --mesh-host)  MESH_HOST_ARG="${2:?--mesh-host needs a hostname}"; shift 2 ;;
    --app-host)   APP_HOST_ARG="${2:?--app-host needs a hostname}"; shift 2 ;;
    --domain)     DOMAIN_ARG="${2:?--domain needs a domain}"; shift 2 ;;
    --no-pull)    DO_PULL=0; shift ;;
    --no-backup)  DO_BACKUP=0; shift ;;
    -h|--help)    usage; exit 0 ;;
    *)            die "Unknown option: $1 (try --help)" ;;
  esac
done

# --- Prerequisites ---------------------------------------------------------

for command in docker curl openssl sed awk; do
  command -v "$command" >/dev/null 2>&1 || die "Missing '$command'. Install it and run this script again."
done
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required (docker compose, not docker-compose)."
docker info >/dev/null 2>&1 || die "Docker is not running or this account cannot use it. Start Docker and try again."

[ -f docker-compose.yml ] || die "Run this from the Client Connect repository (docker-compose.yml is missing)."
[ -f scripts/start.sh ] || die "scripts/start.sh is missing. The checkout is incomplete."
[ -f scripts/backup.sh ] || die "scripts/backup.sh is missing. The checkout is incomplete."

# The same .env format as scripts/start.sh. Never source .env: it is data, not code.
env_get() {
  [ -f .env ] || return 0
  sed -n "s/^$1=//p" .env | head -1 | sed "s/^'\(.*\)'$/\1/"
}

# --- Decide the mode without touching the current configuration -----------

if [ ! -f .env ] && [ -z "$MODE_ARG" ] && [ -z "$DOMAIN_ARG" ] && [ -z "$MESH_HOST_ARG" ] && [ -z "$APP_HOST_ARG" ]; then
  die "No .env yet. Choose a mode: scripts/deploy.sh --domain example.com, --mode public, --mode lan, or --mode tunnel."
fi

if [ -n "$DOMAIN_ARG" ]; then
  MESH_HOST_ARG="${MESH_HOST_ARG:-mesh.$DOMAIN_ARG}"
  APP_HOST_ARG="${APP_HOST_ARG:-connect.$DOMAIN_ARG}"
fi

MODE="${MODE_ARG:-$(env_get MODE)}"
MESH_HOST="${MESH_HOST_ARG:-$(env_get MESH_HOST)}"
APP_HOST="${APP_HOST_ARG:-$(env_get APP_HOST)}"

# Passing a domain or both hostnames is an explicit public deployment, even if
# .env still says lan from an earlier local test.
if [ -z "$MODE_ARG" ] && { [ -n "$DOMAIN_ARG" ] || { [ -n "$MESH_HOST_ARG" ] && [ -n "$APP_HOST_ARG" ]; }; }; then
  MODE=public
fi

if [ -z "$MODE" ]; then
  if [ -n "$MESH_HOST" ] && [ -n "$APP_HOST" ]; then
    MODE=public
  else
    MODE=lan
  fi
fi

case "$MODE" in
  public)
    [ -n "$MESH_HOST" ] && [ -n "$APP_HOST" ] || die \
      "public mode needs both hostnames. Use --domain example.com, or --mesh-host/--app-host, or set them in .env."
    [ "$MESH_HOST" != pending ] || die "MESH_HOST is still 'pending'. Pass --mesh-host or --domain."
    ;;
  lan)
    # The host is optional here; scripts/start.sh finds this computer's address.
    ;;
  tunnel)
    ;;
  *)
    die "MODE must be lan, public or tunnel (got '$MODE')."
    ;;
esac

say "Deploying Client Connect ($MODE mode)"
if [ "$MODE" = public ]; then
  note "Agents connect to: $MESH_HOST"
  note "Dashboard:        https://$APP_HOST"
fi

# --- Back up before changing code or restarting anything ------------------

# Only back up a stack that has actually been started. On a first deployment
# there is nothing to preserve yet.
if [ "$DO_BACKUP" = 1 ] && [ -f .env ] && docker volume inspect client-connect_app-data >/dev/null 2>&1; then
  say "Backing up the current data..."
  if ! bash scripts/backup.sh; then
    die "The backup failed. Nothing was changed. Fix the backup or run with --no-backup if you accept the risk."
  fi
else
  note "Skipping the pre-deploy backup."
fi

# --- Update the checkout, without overwriting local work -------------------

if [ "$DO_PULL" = 1 ] && [ -d .git ]; then
  command -v git >/dev/null 2>&1 || die "git is required to update this checkout. Install git, or run with --no-pull."
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    warn "This checkout has uncommitted changes; skipping git pull so nothing is overwritten."
    warn "Commit or stash them, then run the script again to update."
  else
    say "Pulling the latest code..."
    git fetch --prune
    git pull --ff-only || die "git pull --ff-only failed. Resolve the branch state on the server, then run again."
  fi
else
  note "Skipping git pull."
fi

# --- Start/update the stack ------------------------------------------------

say "Building and starting the services..."
case "$MODE" in
  public) set -- public "$MESH_HOST" "$APP_HOST" ;;
  lan)
    if [ -n "$MESH_HOST_ARG" ]; then set -- lan "$MESH_HOST_ARG"; else set -- lan; fi
    ;;
  tunnel) set -- tunnel ;;
esac

if ! bash scripts/start.sh "$@"; then
  warn "The stack did not start cleanly."
  warn "If a port is already in use, stop the other web server or container on 80/443 and run this script again."
  warn "Logs: docker compose logs --tail=100 app meshcentral installer caddy"
  exit 1
fi

# --- Verify the result -----------------------------------------------------

APP_URL="$(env_get APP_URL)"
MESH_HOST_FINAL="$(env_get MESH_HOST)"
[ -n "$APP_URL" ] || APP_URL="http://localhost:3000"

say "Waiting for the dashboard at $APP_URL ..."
READY=0
for _ in $(seq 1 60); do
  CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "$APP_URL/" 2>/dev/null || true)"
  case "$CODE" in
    2*|3*) READY=1; break ;;
  esac
  sleep 2
done

if [ "$READY" -ne 1 ]; then
  docker compose ps || true
  die "The dashboard did not answer at $APP_URL. Check: docker compose logs --tail=100 app meshcentral installer caddy"
fi

if docker compose ps --services --status running 2>/dev/null | grep -qx meshcentral; then
  if ! docker compose exec -T meshcentral curl -fsS http://localhost:8080/health.ashx >/dev/null 2>&1; then
    warn "MeshCentral did not pass its health check yet. Check: docker compose logs --tail=100 meshcentral"
  fi
fi

docker compose ps
echo
say "Deployed."
note "Dashboard: $APP_URL"
if [ -n "$MESH_HOST_FINAL" ] && [ "$MESH_HOST_FINAL" != pending ]; then
  note "Agents connect to: $MESH_HOST_FINAL"
fi
note "The database, MeshCentral identity and .env were left in place."
note "Backups are in backups/; keep a copy off the server."
if [ "$MODE" = public ]; then
  note "DNS for $MESH_HOST_FINAL and $APP_HOST must point at this server, and ports 80/443 must be free."
fi
