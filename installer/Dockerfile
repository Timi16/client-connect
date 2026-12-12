# Builds the Windows installer on any computer, without Windows.
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends wixl msitools curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY . /src
WORKDIR /src
CMD ["sh", "build.sh"]
