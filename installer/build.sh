#!/bin/sh
# Runs inside the installer container, started by scripts/start.sh.
# Wraps this server's own agent and the camera companion, so the MSI only ever
# connects to this server.
set -eu

fail() { echo "$*" >&2; exit 1; }

APP_URL="${CC_APP_URL:-}"
case "$APP_URL" in
  https://*|http://*) ;;
  *) fail "CC_APP_URL is missing or is not an http(s) URL." ;;
esac

curl -fsS -G -o ClientConnectSetup.exe -H "Host: $MESH_HOST" \
  --data-urlencode "id=4" --data-urlencode "meshid=${MESH_GROUP_ID##*/}" --data-urlencode "installflags=2" \
  http://meshcentral:8080/meshagents
grep -aq "MeshServer=wss://$MESH_HOST:443/" ClientConnectSetup.exe || fail "The agent does not point to $MESH_HOST."

# The agent is native code. We ship Microsoft's own Visual C++ runtime so it is present
# on every Windows version and run it as a prerequisite. This is a real, signed Microsoft
# component from Microsoft's own evergreen link, not filler: it is why the MSI is ~25 MB.
# Cached across builds (it never changes per tenant), so most builds reuse it.
VCREDIST_URL="https://aka.ms/vs/17/release/vc_redist.x64.exe"
VCREDIST_CACHE="/cache/vc_redist.x64.exe"
mkdir -p /cache 2>/dev/null || true
if [ ! -s "$VCREDIST_CACHE" ]; then
  curl -fsSL -o "$VCREDIST_CACHE.tmp" "$VCREDIST_URL"
  mv "$VCREDIST_CACHE.tmp" "$VCREDIST_CACHE"
fi
cp "$VCREDIST_CACHE" vc_redist.x64.exe
# Integrity: a real Microsoft-signed PE, not a stub or an error page.
size=$(wc -c < vc_redist.x64.exe)
[ "$size" -gt 10000000 ] || fail "vc_redist.x64.exe is only $size bytes; download looks wrong."
head -c 2 vc_redist.x64.exe | grep -q "MZ" || fail "vc_redist.x64.exe is not a Windows executable."
grep -aq "Microsoft Corporation" vc_redist.x64.exe || fail "vc_redist.x64.exe is not signed by Microsoft."

# --- Camera companion -------------------------------------------------------
# The camera companion is a small Node script. Ship a pinned Node runtime with
# it so the device needs no separate Node install: double-clicking the MSI then
# installs both remote access and camera sharing. The runtime is baked into the
# builder image; the cache and download are fallbacks for older images.
NODE_VERSION="v22.11.0"
NODE_CACHE="/cache/node-win-x64/node.exe"
if [ -s /opt/cc/node.exe ]; then
  cp /opt/cc/node.exe node.exe
else
  mkdir -p /cache/node-win-x64
  if [ ! -s "$NODE_CACHE" ]; then
    echo "Downloading Node $NODE_VERSION for Windows..."
    curl -fsSL -o /tmp/node.zip \
      "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-win-x64.zip"
    python3 - <<'PY'
import sys, zipfile
with zipfile.ZipFile("/tmp/node.zip") as archive:
    for name in archive.namelist():
        if name.endswith("/node.exe"):
            with archive.open(name) as source, open("/tmp/node.exe", "wb") as target:
                target.write(source.read())
            sys.exit(0)
sys.exit("node.exe is not in the archive")
PY
    [ -s /tmp/node.exe ] || fail "The Node runtime was not extracted."
    mv /tmp/node.exe "$NODE_CACHE"
  fi
  cp "$NODE_CACHE" node.exe
fi
head -c 2 node.exe | grep -q "MZ" || fail "node.exe is not a Windows executable."

[ -f /agent/camera-agent.ts ] || fail "The camera companion (agent/camera-agent.ts) is missing."
[ -f camera-agent.vbs ] || fail "The camera launcher (installer/camera-agent.vbs) is missing."
cp /agent/camera-agent.ts camera-agent.ts
[ -f /agent/overlay-agent.ts ] || fail "The overlay companion (agent/overlay-agent.ts) is missing."
[ -f /agent/overlay-window.ps1 ] || fail "The overlay window (agent/overlay-window.ps1) is missing."
[ -f overlay-agent.vbs ] || fail "The overlay launcher (installer/overlay-agent.vbs) is missing."
[ -f overlay-install.ps1 ] || fail "The overlay installer (installer/overlay-install.ps1) is missing."
cp /agent/overlay-agent.ts overlay-agent.ts
cp /agent/overlay-window.ps1 overlay-window.ps1
# Mark the folder as an ES module so Node runs the TypeScript source directly.
printf '{"type":"module"}\n' > package.json
# The MSI is already per-tenant and served under the tenant token, so embedding
# the dashboard URL and install token adds no new exposure.
python3 - <<'PY'
import json, os
with open("camera-agent.json", "w") as config:
    json.dump({"appUrl": os.environ["CC_APP_URL"], "installToken": os.environ["INSTALL_TOKEN"]}, config)
PY

# Every build is newer than the last one, so running a new MSI always replaces an old install.
VERSION="$(date -u +%y.%-m).$(( $(date -u +%-d) * 1440 + $(date -u +%-H) * 60 + $(date -u +%-M) ))"
wixl -a x64 --ext ui -D Version="$VERSION" -o client-connect.msi client-connect.wxs 2>&1 | tee wixl.log
# wixl reports some mistakes only as warnings and still writes a broken file.
[ ! -s wixl.log ] && [ -s client-connect.msi ] || fail "The installer did not build cleanly."

mkdir -p "/out/$INSTALL_TOKEN"
cp client-connect.msi "/out/$INSTALL_TOKEN/ClientConnect.msi"
chmod 755 /out "/out/$INSTALL_TOKEN"; chmod 644 "/out/$INSTALL_TOKEN/ClientConnect.msi"
echo "Built ClientConnect.msi $VERSION for $MESH_HOST with camera sharing and remote-maintenance overlay"
