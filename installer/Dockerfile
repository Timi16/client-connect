# Builds the Windows installer on any computer, without Windows, and serves a
# small per-tenant build API on the internal network.
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      wixl msitools curl ca-certificates python3 \
    && rm -rf /var/lib/apt/lists/*

# The Windows Node runtime that the camera companion uses. Baked in at image
# build time so per-tenant builds need no outbound access to nodejs.org.
ARG NODE_VERSION=v22.11.0
RUN mkdir -p /opt/cc \
    && curl -fsSL -o /tmp/node.zip \
         "https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-win-x64.zip" \
    && python3 -c "import sys, zipfile; z = zipfile.ZipFile('/tmp/node.zip'); \
names = [n for n in z.namelist() if n.endswith('/node.exe')]; \
sys.exit('node.exe is not in the archive') if not names else None; \
open('/opt/cc/node.exe', 'wb').write(z.read(names[0]))" \
    && rm -f /tmp/node.zip \
    && head -c 2 /opt/cc/node.exe | grep -q MZ

COPY . /src
WORKDIR /src
EXPOSE 8099
CMD ["python3", "server.py"]
