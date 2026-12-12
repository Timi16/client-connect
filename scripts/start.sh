#!/usr/bin/env bash
# Starts Client Connect. Safe to run again at any time.
#
#   scripts/start.sh lan                    test machines on the same network
#   scripts/start.sh tunnel                 temporary public address, works anywhere
#   scripts/start.sh public MESH_HOST APP_HOST   your own domain on a server
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE=ghcr.io/ylianst/meshcentral:1.3.2-slim
say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

docker info >/dev/null 2>&1 || die "Docker is not running. Open Docker Desktop and try again."

umask 077
[ -f .env ] || cp .env.example .env
mkdir -p runtime/get

get() { sed -n "s/^$1=//p" .env | head -1 | sed "s/^'\(.*\)'$/\1/"; }
put() {
  local tmp; tmp=$(mktemp)
  KEY="$1" VAL="$2" awk 'BEGIN{k=ENVIRON["KEY"];v=ENVIRON["VAL"]} index($0,k"=")==1{print k"="v;f=1;next} {print} END{if(!f)print k"="v}' .env > "$tmp"
  cat "$tmp" > .env; rm -f "$tmp"
}
secret() { openssl rand -hex "$1"; }

MODE="${1:-$(get MODE)}"
OLD_HOST="$(get MESH_HOST)"
VIEWER_URL=http://localhost:8086
APP_URL=http://localhost:3000
CERT_URL=https://caddy:443

case "$MODE" in
  lan)
    IFACE=$(route -n get default 2>/dev/null | awk '/interface:/{print $2}' || true)
    HOST="${2:-$(ipconfig getifaddr "${IFACE:-en0}" 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || true)}"
    [ -n "$HOST" ] || die "Could not find this computer's network address. Run: scripts/start.sh lan <ip-address>"
    ;;
  tunnel) HOST="" ;;
  public)
    HOST="${2:-$OLD_HOST}"; APP_HOST="${3:-$(get APP_HOST)}"
    [ -n "$HOST" ] && [ -n "$APP_HOST" ] || die "Usage: scripts/start.sh public mesh.example.com connect.example.com"
    put APP_HOST "$APP_HOST"
    VIEWER_URL="https://$HOST"; APP_URL="https://$APP_HOST"
    ;;
  *) die "Usage: scripts/start.sh lan | tunnel | public MESH_HOST APP_HOST" ;;
esac

[ -n "$(get MESH_ADMIN_PASSWORD)" ] || put MESH_ADMIN_PASSWORD "$(secret 16)Aa1!"
[ -n "$(get MESH_SESSION_KEY)" ] || put MESH_SESSION_KEY "$(secret 32)"
[ -n "$(get INSTALL_TOKEN)" ] || put INSTALL_TOKEN "$(secret 8)"
[ -n "$(get SESSION_SECRET)" ] || put SESSION_SECRET "$(secret 32)"

NEW_PASSWORD=""
if [ -z "$(get OPERATOR_PASSWORD_HASH)" ]; then
  NEW_PASSWORD="$(secret 8)"
  put OPERATOR_PASSWORD_HASH "$(printf %s "$NEW_PASSWORD" | scripts/hash-password.sh)"
fi

put MODE "$MODE"
# Compose reads every variable even for a single service, so give it values before the first call.
[ -n "$HOST" ] && put MESH_HOST "$HOST" || { [ -n "$OLD_HOST" ] || put MESH_HOST pending; }
put VIEWER_URL "$VIEWER_URL"
put APP_URL "$APP_URL"
[ -f runtime/config.json ] || echo '{}' > runtime/config.json

if [ "$MODE" = tunnel ]; then
  say "Opening a temporary public address..."
  docker compose --profile lan --profile public rm -sf caddy >/dev/null 2>&1 || true
  # A tunnel that is still running keeps its address. A stopped one gets a new address,
  # so remove it first: its old logs would otherwise show the previous address.
  # Cloudflare also deletes the address when this computer sleeps, while the tunnel still looks running.
  if ! docker compose --profile tunnel ps --services --status running | grep -qx tunnel ||
     docker compose --profile tunnel logs tunnel --tail 5 2>/dev/null | grep -q 'Tunnel not found'; then
    docker compose --profile tunnel rm -sf tunnel >/dev/null 2>&1 || true
  fi
  docker compose --profile tunnel up -d tunnel >/dev/null
  for _ in $(seq 1 30); do
    HOST=$(docker compose --profile tunnel logs tunnel 2>/dev/null | grep -oE '[a-z0-9-]+\.trycloudflare\.com' | grep -v '^api\.' | tail -1 || true)
    [ -n "$HOST" ] && break; sleep 1
  done
  [ -n "$HOST" ] || die "The tunnel did not start. Check: docker compose --profile tunnel logs tunnel"
  put MESH_HOST "$HOST"
  CERT_URL="https://$HOST"
else
  docker compose --profile tunnel rm -sf tunnel >/dev/null 2>&1 || true
fi

VIEWER_HOST=$(printf %s "$VIEWER_URL" | sed -E 's#^https?://##; s#:.*##')
sed -e "s#__MESH_HOST__#$HOST#g" -e "s#__APP_URL__#$APP_URL#g" -e "s#__CERT_URL__#$CERT_URL#g" \
    -e "s#__VIEWER_HOST__#$VIEWER_HOST#g" -e "s#__SESSION_KEY__#$(get MESH_SESSION_KEY)#g" \
    meshcentral/config.template.json > runtime/config.json

if [ "$MODE" != tunnel ]; then docker compose --profile "$MODE" up -d --force-recreate caddy; fi

# The first admin account has to be created while the server is stopped.
if ! docker compose run --rm --no-deps -T --entrypoint sh meshcentral -c 'test -f /opt/meshcentral/meshcentral-data/.cc-admin' 2>/dev/null; then
  say "Creating the MeshCentral admin account..."
  docker compose stop meshcentral >/dev/null 2>&1 || true
  docker compose run --rm --no-deps -T -e ADMIN_PASSWORD="$(get MESH_ADMIN_PASSWORD)" --entrypoint sh meshcentral -c '
    cd /opt/meshcentral
    M="node meshcentral/meshcentral --configfile /opt/client-connect/config.json"
    $M --createaccount admin --pass "$ADMIN_PASSWORD" && $M --adminaccount admin && touch meshcentral-data/.cc-admin'
fi

say "Starting MeshCentral..."
docker compose up -d --force-recreate --wait meshcentral

OUT=$(docker compose exec -T -e ADMIN_PASSWORD="$(get MESH_ADMIN_PASSWORD)" -e TOKEN_USER="$(get MESH_TOKEN_USER)" -e TOKEN_PASS="$(get MESH_TOKEN_PASS)" \
  meshcentral node /opt/client-connect/bootstrap.js) || die "MeshCentral setup failed. See the message above."
field() { printf %s "$OUT" | sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }
put MESH_GROUP_ID "'$(field groupId)'"
put MESH_TOKEN_USER "'$(field tokenUser)'"
put MESH_TOKEN_PASS "'$(field tokenPass)'"

say "Building the Windows installer..."
docker compose build -q installer && docker compose run --rm -T installer || die "The Windows installer could not be built. See the message above."

say "Starting the dashboard..."
docker compose up -d --build app

echo
say "Client Connect is running: $APP_URL"
[ -n "$NEW_PASSWORD" ] && say "Your dashboard password: $NEW_PASSWORD   (shown once, save it now)"
echo "Machines connect to: $HOST"
if [ "$MODE" = tunnel ]; then
  echo "This address is public and temporary. It changes if the tunnel or Docker restarts, and agents installed"
  echo "with the old address will stop connecting. Run scripts/stop.sh when you finish testing."
fi
if [ -n "$OLD_HOST" ] && [ "$OLD_HOST" != pending ] && [ "$OLD_HOST" != "$HOST" ]; then
  echo "The address changed from $OLD_HOST. Machines installed before now must be reinstalled."
fi
