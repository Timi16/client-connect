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
account**. Sign-ups are open by default: anyone can register with no code. To
lock that down, set `SIGNUP_MODE` in `.env` to `invite` (codes from
`scripts/invite.sh`), `email`, or `closed`.

On a server, use the one-command deploy script instead. It keeps the existing
`.env`, database and MeshCentral identity, backs up first, and is safe to run
again:

```bash
scripts/deploy.sh --domain example.com
```

That deploys the dashboard at `connect.example.com` and MeshCentral at
`mesh.example.com`. Pass `--mesh-host` and `--app-host` separately if the names
differ, or run `scripts/deploy.sh` with no arguments to reuse the mode and hosts
already in `.env`.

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

The agent runs quietly in the background. During a remote session, the operator can turn on a dashboard **Maintenance mode** toggle; the person at
the computer then sees a full-screen **Remote maintenance in progress** notice on
their local monitor for five minutes, with an **End remote support session**
button they can press at any time to stop the session immediately. The notice is
designed to stay out of your screen stream and not block their mouse or keyboard
(outside that button). The installer discloses
remote access and the notice before they agree. They can also uninstall Client
Connect from Windows Settings > Apps.

**Changing mode or address means reinstalling agents.** The server address is
built into the installer. In `lan` mode the address is this computer's network
IP, and in `tunnel` mode it changes every time the tunnel restarts.

## Remote maintenance notice

While a remote session is active on Windows 10 version 2004 or newer, the operator can switch on **Maintenance mode** in the connected-session toolbar. The local
screen then shows a full-screen Client Connect **Remote maintenance in progress**
notice for five minutes, with a visible **End remote support session** button the
person can press to stop the session at once. It uses `WDA_EXCLUDEFROMCAPTURE`, a
layered click-through visual window plus a separate non-layered button window, and
a startup GDI capture probe. The overlay companion is included
in the same **Add machine** installer as the camera companion. Real Windows 10
22H2 / Windows 11 verification is still required as described in the document
below.

See [docs/remote-maintenance-overlay.md](docs/remote-maintenance-overlay.md) for
the Windows APIs, crash/disconnect cleanup, limitations, and the required
real-Windows test procedure.

## Camera sharing

Click the camera button next to an approved, online machine to start its webcam.
There is no approval prompt on the device: the companion opens the capture page
and the camera turns on automatically. Windows camera privacy settings and the
camera indicator still apply, and either side can stop instantly. The browser on
the device may ask for camera permission the first time; that is browser/Windows
security, not a Client Connect prompt.

The camera companion is included in the normal **Add machine** installer, so
installing the agent is all a Windows computer needs. The source and a manual
install script are in `agent/`; see
[docs/camera-sharing.md](docs/camera-sharing.md) for setup, the security model
and the TURN limitation for networks that block direct WebRTC connections.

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
| `scripts/deploy.sh` | Updates a server in place: backup, pull, rebuild, health-check. Keeps all data |
| `scripts/stop.sh` | Stops everything and closes the tunnel. Data is kept |
| `scripts/invite.sh` | Mints a sign-up invite code (needs the dashboard running) |
| `scripts/backup.sh` | Saves all data to `backups/` |
| `scripts/restore.sh backups/<file>.tgz` | Replaces all data with a backup |
| `docker compose logs -f app meshcentral installer` | Shows logs |

Backups and `.env` contain the server's keys. Keep copies somewhere safe and
private: without them, every agent has to be reinstalled.

## Update

On the server, run:

```bash
scripts/deploy.sh
```

It backs up the data, pulls the latest code only if the checkout has no local
changes, rebuilds the app, and health-checks the dashboard. If you changed the
pinned MeshCentral version, update it in `docker-compose.yml` and
`scripts/start.sh` first. Then open one machine to check it.

To deploy the checkout exactly as it is, without pulling, use
`scripts/deploy.sh --no-pull`. To skip the pre-deploy backup, use
`scripts/deploy.sh --no-backup` (not recommended).

## MeshCentral's own admin page

You rarely need it. It is at http://localhost:8086 on this computer, or at your
`mesh` domain in `public` mode. Sign in as `admin` with `MESH_ADMIN_PASSWORD`
from `.env`. Turn on two-factor login there before running in `public` mode.

## Develop

```
cd app && npm ci && npm run build && npm run lint
docker compose up -d --build app
```
