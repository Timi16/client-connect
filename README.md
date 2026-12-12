# Client Connect

See and control your authorised computers from one dashboard. Remote access runs on [MeshCentral](https://github.com/Ylianst/MeshCentral). The design is in [docs/architecture.md](docs/architecture.md).

You need Docker Desktop (or Docker on Linux) and an internet connection for the first start.

## Start

Pick the mode that matches where the other computer is:

| Command | Use it when |
|---|---|
| `scripts/start.sh lan` | The other computer is on the same network |
| `scripts/start.sh tunnel` | Testing with a computer somewhere else. Opens a temporary public address |
| `scripts/start.sh public mesh.example.com connect.example.com` | Running for real on a server, with two DNS names pointing at it |

Then open http://localhost:3000 (or your own dashboard domain). The first start prints your dashboard password once. Change it any time with `scripts/set-password.sh`.

## Add a computer

1. Click **Add machine** and send the link to the computer's owner.
2. They open the download, click **Install** and choose **Yes**. Windows may warn about an unknown publisher, because the installer is not code signed yet.
3. Approve the computer when it appears in the dashboard, then click it.

**Stuck at the Windows lock screen?** Clicks do nothing there. Press **Unlock (Ctrl+Alt+Del)** under the screen, then type the computer's Windows password. If somebody is signed in through Remote Desktop when you connect, you see their screen instead.

The agent runs quietly in the background. The person at the computer sees nothing while you are connected, so the install screen tells them plainly, before they agree, that you can watch and control it at any time without warning. They can uninstall it from Windows Settings > Apps at any time.

**Changing mode or address means reinstalling agents.** The server address is built into the installer. In `lan` mode the address is this computer's network IP, and in `tunnel` mode it changes every time the tunnel restarts.

## Everyday commands

| Command | What it does |
|---|---|
| `scripts/stop.sh` | Stops everything and closes the tunnel. Data is kept |
| `scripts/backup.sh` | Saves all data to `backups/` |
| `scripts/restore.sh backups/<file>.tgz` | Replaces all data with a backup |
| `docker compose logs -f app meshcentral` | Shows logs |

Backups and `.env` contain the server's keys. Keep copies somewhere safe and private: without them, every agent has to be reinstalled.

## Update

1. Run `scripts/backup.sh`.
2. Change the MeshCentral version in `docker-compose.yml`, `scripts/start.sh` and `scripts/hash-password.sh`.
3. Run `scripts/start.sh`, then open one machine to check it.

## MeshCentral's own admin page

You rarely need it. It is at http://localhost:8086 on this computer, or at your `mesh` domain in `public` mode. Sign in as `admin` with `MESH_ADMIN_PASSWORD` from `.env`. Turn on two-factor login there before running in `public` mode.

## Develop

```
cd app && npm ci && npm run build && npm run lint
docker compose up -d --build app
```
