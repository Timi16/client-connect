# Client Connect

A small multi-tenant service for remote machine access. People sign up for their
own account, add their own computers, and see and control only their own
machines. Remote access runs on [MeshCentral](https://github.com/Ylianst/MeshCentral).
The design is in [docs/architecture.md](docs/architecture.md).

You need Docker Desktop (or Docker on Linux) and an internet connection for the first start.

## Start

Pick the mode that matches where the machines are:

| Command | Use it when |
|---|---|
| `scripts/start.sh lan` | The machines are on the same network |
| `scripts/start.sh tunnel` | Testing with a machine somewhere else. Opens a temporary public address |
| `scripts/start.sh public mesh.example.com connect.example.com` | Running for real on a server, with two DNS names pointing at it |

Then open http://localhost:3000 (or your own dashboard domain) and **create your
account**. New sign-ups need an invite code by default; the first start prints
one, and `scripts/invite.sh` makes more. Change how sign-ups work with
`SIGNUP_MODE` in `.env`: `invite` (default), `open`, `email`, or `closed`.

Each account is private: a user only ever sees the machines they added, in their
own MeshCentral device group.

## Add a computer

1. Click **Add machine**. The dashboard builds an installer tied to *your*
   account (a few seconds the first time), then gives you a link to send. The
   download is about 25 MB: it bundles Microsoft's Visual C++ runtime, which it
   installs as a prerequisite.
2. The owner opens the download, clicks **Install** and chooses **Yes**. Windows
   may warn about an unknown publisher, because the installer is not code signed yet.
3. Approve the computer when it appears in your dashboard, then click it.

**Stuck at the Windows lock screen?** Clicks do nothing there. Press
**Unlock (Ctrl+Alt+Del)** under the screen, then type the computer's Windows
password. If somebody is signed in through Remote Desktop when you connect, you
see their screen instead.

The agent runs quietly in the background. The person at the computer sees nothing
while you are connected, so the install screen tells them plainly, before they
agree, that you can watch and control it at any time without warning. They can
uninstall it from Windows Settings > Apps at any time.

**Changing mode or address means reinstalling agents.** The server address is
built into the installer. In `lan` mode the address is this computer's network
IP, and in `tunnel` mode it changes every time the tunnel restarts.

## Accounts

- **Activity** shows your live sessions (with an End button) and your history.
- **Account** lets you change your password, sign out everywhere, or delete your
  account (which removes your device group and machines).

## Branding

Replace `branding/logo.svg` with your own mark and run `scripts/apply-branding.sh`.
It updates the dashboard logo, the browser-tab favicon, and the installer icon.

## Everyday commands

| Command | What it does |
|---|---|
| `scripts/stop.sh` | Stops everything and closes the tunnel. Data is kept |
| `scripts/invite.sh` | Mints a sign-up invite code (needs the dashboard running) |
| `scripts/backup.sh` | Saves all data to `backups/` |
| `scripts/restore.sh backups/<file>.tgz` | Replaces all data with a backup |
| `docker compose logs -f app meshcentral installer` | Shows logs |

Backups and `.env` contain the server's keys. Keep copies somewhere safe and
private: without them, every agent has to be reinstalled.

## Update

1. Run `scripts/backup.sh`.
2. Change the MeshCentral version in `docker-compose.yml` and `scripts/start.sh`.
3. Run `scripts/start.sh`, then open one machine to check it.

## MeshCentral's own admin page

You rarely need it. It is at http://localhost:8086 on this computer, or at your
`mesh` domain in `public` mode. Sign in as `admin` with `MESH_ADMIN_PASSWORD`
from `.env`. Turn on two-factor login there before running in `public` mode.

## Develop

```
cd app && npm ci && npm run build && npm run lint
docker compose up -d --build app
```
