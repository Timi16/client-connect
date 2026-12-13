# Builds the Windows installer on any computer, without Windows, and serves a
# small per-tenant build API on the internal network.
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      wixl msitools curl ca-certificates python3 \
    && rm -rf /var/lib/apt/lists/*
COPY . /src
WORKDIR /src
EXPOSE 8099
CMD ["python3", "server.py"]
