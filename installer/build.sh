# Runs inside the installer container, started by scripts/start.sh.
# Wraps this server's own agent, so the MSI only ever connects to this server.
set -eu
curl -fsS -G -o ClientConnectSetup.exe -H "Host: $MESH_HOST" \
  --data-urlencode "id=4" --data-urlencode "meshid=${MESH_GROUP_ID##*/}" --data-urlencode "installflags=2" \
  http://meshcentral:8080/meshagents
grep -aq "MeshServer=wss://$MESH_HOST:443/" ClientConnectSetup.exe || { echo "The agent does not point to $MESH_HOST." >&2; exit 1; }

# Every build is newer than the last one, so running a new MSI always replaces an old install.
VERSION="$(date -u +%y.%-m).$(( $(date -u +%-d) * 1440 + $(date -u +%-H) * 60 + $(date -u +%-M) ))"
wixl -a x64 --ext ui -D Version="$VERSION" -o client-connect.msi client-connect.wxs 2>&1 | tee wixl.log
# wixl reports some mistakes only as warnings and still writes a broken file.
[ ! -s wixl.log ] && [ -s client-connect.msi ] || { echo "The installer did not build cleanly." >&2; exit 1; }

mkdir -p "/out/$INSTALL_TOKEN"
cp client-connect.msi "/out/$INSTALL_TOKEN/ClientConnect.msi"
chmod 755 /out "/out/$INSTALL_TOKEN"; chmod 644 "/out/$INSTALL_TOKEN/ClientConnect.msi"
echo "Built ClientConnect.msi $VERSION for $MESH_HOST"
