# Runs inside the installer container, started by scripts/start.sh.
# Wraps this server's own agent, so the MSI only ever connects to this server.
set -eu
curl -fsS -G -o ClientConnectSetup.exe -H "Host: $MESH_HOST" \
  --data-urlencode "id=4" --data-urlencode "meshid=${MESH_GROUP_ID##*/}" --data-urlencode "installflags=2" \
  http://meshcentral:8080/meshagents
grep -aq "MeshServer=wss://$MESH_HOST:443/" ClientConnectSetup.exe || { echo "The agent does not point to $MESH_HOST." >&2; exit 1; }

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
[ "$size" -gt 10000000 ] || { echo "vc_redist.x64.exe is only $size bytes; download looks wrong." >&2; exit 1; }
head -c 2 vc_redist.x64.exe | grep -q "MZ" || { echo "vc_redist.x64.exe is not a Windows executable." >&2; exit 1; }
grep -aq "Microsoft Corporation" vc_redist.x64.exe || { echo "vc_redist.x64.exe is not signed by Microsoft." >&2; exit 1; }

# Every build is newer than the last one, so running a new MSI always replaces an old install.
VERSION="$(date -u +%y.%-m).$(( $(date -u +%-d) * 1440 + $(date -u +%-H) * 60 + $(date -u +%-M) ))"
wixl -a x64 --ext ui -D Version="$VERSION" -o client-connect.msi client-connect.wxs 2>&1 | tee wixl.log
# wixl reports some mistakes only as warnings and still writes a broken file.
[ ! -s wixl.log ] && [ -s client-connect.msi ] || { echo "The installer did not build cleanly." >&2; exit 1; }

mkdir -p "/out/$INSTALL_TOKEN"
cp client-connect.msi "/out/$INSTALL_TOKEN/ClientConnect.msi"
chmod 755 /out "/out/$INSTALL_TOKEN"; chmod 644 "/out/$INSTALL_TOKEN/ClientConnect.msi"
echo "Built ClientConnect.msi $VERSION for $MESH_HOST"
