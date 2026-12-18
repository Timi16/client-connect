# Client Connect: Architecture and Build Plan

Status: first version built and tested with Linux test machines. **Not yet tested on Windows.** Last updated 2026-12-13.

Client Connect lets anyone sign up, enroll their own remote computers, and see and control them from one dashboard. Each account is a tenant: it sees only its own machines. It is a thin app on top of MeshCentral, which does all the remote-access work.

Section 11 lists what has been tested and what has not.

## 1. Key decisions

| Decision | Choice | Why |
|---|---|---|
| Remote engine | MeshCentral 1.3.2, pinned, `-slim` image | Local file database only, so no extra database container |
| Viewer embedding | Per-session **device share link** in an iframe | Limited to one machine, desktop only, with an expiry. See section 4 |
| Backend | Next.js route handlers, no separate API service | One app, one container, one process |
| MeshCentral integration | One server-side WebSocket to `control.ashx` | Gives the device list, live online/offline events and session commands on one connection |
| App database | SQLite, using Node's built-in driver | A handful of tables do not need an ORM or a native package |
| Tenancy | Every account is its own tenant, with its own MeshCentral device group | One service account, app-layer isolation by `user_id`, no per-tenant MeshCentral account |
| User access | Self sign-up with email and password, gated by `SIGNUP_MODE` | Users open their own accounts and manage only their own machines |
| Installer | Per-tenant MSI from WiX source, wrapping MeshCentral's own agent installer | The agent already handles its service, updates and removal; each MSI is bound to one tenant's group |

**Out of scope:** roles, admin tiers and RBAC (every account is an equal tenant over its own machines, nothing more), organisations and teams, billing (the operator covers all costs; the app is free for users), Redis, PostgreSQL, monitoring stacks, Kubernetes, microservices, hypervisor control and VM provisioning.

## 2. System overview

```
 User browser (one tenant)
   |                                |
   | dashboard                      | iframe: live desktop
   v                                v
 connect.example.com            mesh.example.com
   |                                |
   +------------ Caddy (TLS) -------+
   |                                |
   v                                v
 Client Connect  --WebSocket-->  MeshCentral  <--outbound wss--  Agents
 (Next.js)        control.ashx      |                            (Windows PCs and VMs)
   |                                |
 SQLite volume                  meshcentral-data volume
```

- Agents connect **out** to MeshCentral on port 443. Remote machines need no open ports.
- Desktop video and input go directly between the browser and MeshCentral. They never pass through the Next.js app.
- MeshCentral owns connectivity and identity. Client Connect owns accounts, the mapping of each machine to its owner, display names, approval state, host/VM relationships and session history.
- Each account has its own MeshCentral device group. A node's group tells the app which tenant owns it, and every database query is scoped to the signed-in user.

## 3. Components

### Client Connect (Next.js)

- **Sign-up and login:** anyone can create an account, subject to `SIGNUP_MODE`. On first use the app provisions the tenant's MeshCentral device group.
- **Dashboard:** the signed-in user's own machines, grouped by connected and disconnected, with name, OS, status and last seen.
- **Account:** change password, sign out everywhere, delete the account (which removes the tenant's machines and MeshCentral group).
- **Activity:** the user's live sessions, with an end control, and their session history.
- **Viewer:** the iframe, plus connect, end session, switch machine, and a local-only **Hide cursor** toggle for the operator's mouse over the remote screen.
- **Camera:** an administrator-started webcam session; the device companion opens the capture page without a local approval prompt. Windows privacy and the camera indicator still apply. See `docs/camera-sharing.md`.
- **Remote maintenance overlay:** while an authorized remote session is active, the operator can toggle **Maintenance mode** in the connected-session toolbar. The local Windows desktop then shows a full-screen layered click-through WinForms/GDI notice for five minutes, with a separate non-layered **End remote support session** button the person can press at any time to end the session immediately. The windows call `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` and there is a startup GDI BitBlt capture probe. Device confirmation is required while the notice window is active; stale confirmation or loss of approval ends the session by removing the MeshCentral share. After five minutes the notice hides automatically and the remote session continues. Real Windows verification is still required; see `docs/remote-maintenance-overlay.md`.
- **Mesh client:** a single long-lived WebSocket, started with the server, shared across all tenants. It reconnects with backoff. While it is down, machines show as **unknown**, not offline.
- **Live updates:** server-sent events from the app to the dashboard, per tenant.

The app must run as one process, because it holds the MeshCentral connection and writes to SQLite. Every API route authenticates the session cookie, loads the user, and scopes its work to that user; a request for another tenant's machine is treated as not found.

| Route | Purpose |
|---|---|
| `POST /api/signup` | Create an account (honours `SIGNUP_MODE`), then sign in |
| `POST /api/login`, `POST /api/logout` | Email + password gate |
| `GET /api/machines` | The user's machine list |
| `PATCH /api/machines/:id` | Rename, approve, set type or parent (own machine only) |
| `DELETE /api/machines/:id` | Revoke the machine (own machine only) |
| `POST /api/machines/:id/sessions` | Start a session, returns the iframe URL |
| `POST /api/sessions/:id/ping` | Viewer is still open |
| `DELETE /api/sessions/:id` | End the session |
| `GET`, `POST /api/machines/:id/camera-sessions` | Read the open camera session, or start one (active at once) |
| `GET`, `DELETE /api/camera-sessions/:id` | Camera status, or end it |
| `POST /api/camera-sessions/:id/offer`, `GET .../signal` | WebRTC signalling for the viewer |
| `POST /api/agent/register`, `GET /api/agent/camera/requests` | Camera companion registration and polling |
| `POST /api/agent/camera/:id/{claim,end}` | Claim an administrator-started session and get its capture URL; device-authenticated |
| `GET /api/agent/overlay`, `POST /api/agent/overlay/end` | Local maintenance overlay state poll and device-authenticated session end; the overlay notice is a five-minute window. The dashboard's **Maintenance mode** toggle uses `PATCH /api/sessions/:id` (`{ maintenance }`). |
| `GET/DELETE /api/camera/capture/:token` | Device capture page; session token is its credential |
| `POST /api/installer` | Build (if needed) and return this tenant's installer links |
| `GET /api/activity` | The user's live sessions and history |
| `POST /api/account/password` | Change password (re-issues the session) |
| `POST /api/account/logout-all` | Revoke every session for the account |
| `DELETE /api/account` | Delete the account, its machines and its MeshCentral group |
| `GET /api/events` | Live status stream, scoped to the user |

### MeshCentral

There is one MeshCentral account for the backend, plus a device group per tenant:

| Account | Used by | Access |
|---|---|---|
| `admin` | The operator, for setup and emergencies | Full, with two-factor login |
| `cc-service` | The Client Connect backend | Creates, uses and deletes tenant device groups; not a site admin |

Each tenant has its own device group, created with `createmesh` when the account first signs in and removed with `deletemesh` when the account is deleted. `cc-service` owns every tenant group it creates, so it holds the same rights on each. A node's group identifies its owner during sync; the app never relies on MeshCentral for tenant isolation, only for connectivity.

`cc-service` gets these device group rights, total `558604`:

| Right | Value |
|---|---|
| Manage computers | 4 |
| Remote control | 8 |
| No terminal | 512 |
| No files | 1024 |
| Uninstall agent | 32768 |
| Guest sharing | 524288 |

It signs in with a MeshCentral login token, which can be revoked without changing the account password.

Settings that matter in `config.json`:

```jsonc
{
  "settings": {
    "cert": "mesh.example.com",
    "port": 443,
    "aliasPort": 443,
    "tlsOffload": "<caddy container IP>",     // trust forwarded headers from Caddy only
    "sessionSecure": true,
    "allowedFramingOrigins": ["https://connect.example.com"],
    "allowLoginToken": false,                  // not needed, see section 4
    "selfUpdate": false,
    "mpsPort": 0,                              // Intel AMT, unused
    "agentPong": 300
  },
  "domains": {
    "": {
      "newAccounts": false,
      "certUrl": "https://mesh.example.com",   // agents must be told which TLS cert to expect
      "guestDeviceSharing": { "maxSessionTime": 480 },
      "userConsentFlags": { "desktopnotify": true, "desktopprivacybar": true },
      "agentCustomization": {
        "displayName": "Client Connect Remote Access Agent",
        "companyName": "Client Connect",
        "serviceName": "clientconnectagent"
      }
    }
  }
}
```

Set the `agentCustomization` names before the first real install. They decide the service name and install folder on every machine.

## 4. Remote sessions

MeshCentral supports two ways to embed a desktop:

| | Login token in the URL | Device share link (**chosen**) |
|---|---|---|
| What the browser gets | A full MeshCentral login for that account | One machine, desktop only |
| Expiry | Token is valid for 60 minutes, then becomes a normal login session | Set per session, and the connection closes when it expires |
| Revocation | End the account's login | Delete the share and the live connection drops |
| Third-party cookies | Needed | Not needed, the viewer authenticates through its URL |

The share page has its own small toolbar. `meshcentral/web/custom.js` makes it connect as soon as it opens, and `custom.css` matches it to the dashboard.

The viewer connects once and does not retry by itself. The dashboard reopens the screen only when the machine went offline and came back.

**Starting a session**

1. The user clicks a machine. The app checks the session, that the machine belongs to this user, and that it is approved and online.
2. The app sends `createDeviceShareLink` with desktop only, an expiry, and the consent flags.
3. The app stores the session and returns the share URL.
4. The browser loads the URL in the iframe. MeshCentral's own consent flags are 0, so no MeshCentral notification or privacy bar is added. When the device companion is installed on Windows 10 2004+/11 and the operator switches on **Maintenance mode**, the local user should see the Client Connect full-screen remote-maintenance notice on the remote PC's physical monitor for five minutes; the notice uses `WDA_EXCLUDEFROMCAPTURE` and is intended to be excluded from the operator's capture. Real Windows verification is required; see `docs/remote-maintenance-overlay.md`. The owner agreed to remote access at install.

**Ending a session**

- Closing the viewer, switching machines or clicking **End** sends `removeDeviceShare`, which closes the live connection.
- If the browser crashes, pings stop and the app ends the session after 2 minutes.
- The expiry is the final backstop.

Only one session per machine is allowed at a time. Share URLs grant access to anyone holding them, so they are never logged or stored in SQLite.

## 5. Data model

```
users
  id                     text primary key
  email                  text not null unique
  name                   text
  password_hash          text not null     -- scrypt, stored as salt:hash hex
  mesh_group_id          text unique       -- this tenant's MeshCentral device group
  install_token          text unique       -- path segment for this tenant's installer
  email_verified         integer not null  -- 0 | 1
  sessions_valid_from    integer not null  -- cookies issued before this are rejected
  created_at             integer not null

invites
  code                   text primary key
  created_at             integer not null
  used_by                text references users(id)
  used_at                integer

machines
  id                     text primary key
  user_id                text not null references users(id) on delete cascade
  hostname               text not null
  label                  text              -- name chosen by the owner
  operating_system       text
  status                 text not null     -- online | offline | unknown
  enrollment             text not null     -- pending | approved | revoked
  last_seen              integer
  machine_type           text not null     -- physical | vm
  parent_machine_id      text references machines(id)
  meshcentral_device_id  text not null unique
  created_at             integer not null
  -- index machines_by_user on (user_id)

remote_sessions
  id                     text primary key
  machine_id             text not null references machines(id)
  mesh_share_id          text not null     -- needed to end the session
  started_at             integer not null
  expires_at             integer not null
  ended_at               integer
  status                 text not null     -- active | ending | ended | expired

camera_devices
  machine_id             text primary key references machines(id) on delete cascade
  secret_hash            text not null unique -- SHA-256 of the device-generated secret
  created_at             integer not null
  last_seen              integer

camera_sessions
  id                     text primary key
  machine_id             text not null references machines(id) on delete cascade
  user_id                text not null references users(id) on delete cascade
  requested_by           text not null references users(id) on delete cascade
  status                 text not null     -- active on start; pending is legacy
  capture_token_hash     text unique       -- SHA-256; the token is shown once to the device
  created_at             integer not null
  accepted_at            integer
  ended_at               integer
  expires_at             integer not null
  last_seen              integer not null
  offer_sdp              text
  answer_sdp             text
  offer_ice              text not null default '[]'
  answer_ice             text not null default '[]'
  end_reason             text
```

Camera sessions are deliberately separate from `remote_sessions`: they use WebRTC signalling through the app, never a MeshCentral share link. An administrator starts a session directly and it is `active` at once; the device companion only claims it (binding `capture_token_hash`) before opening the capture page.

Notes:

- `users` is the tenant table. `mesh_group_id` and `install_token` are filled lazily, the first time the account is used, so a half-provisioned account can finish setup on its next request.
- `sessions_valid_from` is how a password change or "sign out everywhere" revokes old cookies: any cookie issued before this timestamp is refused.
- `invites` backs `SIGNUP_MODE=invite`. A code is consumed (its `used_by`/`used_at` set) as part of sign-up, inside the same transaction that creates the account.
- `machines.user_id` is the isolation boundary. Deleting a user cascades to their machines. The `machines_by_user` index is created after the column is added, never in the base schema, because the table predates the column on an upgrade.
- `label` keeps the owner's name for a machine separate from its Windows name.
- `enrollment` supports approval and revocation; `mesh_share_id` is required to end a session; `expires_at` lets the app clean up after a restart.

A session stays `ending` until MeshCentral confirms the link is gone, and the app keeps retrying until then.

Rules:

- A parent must be a `physical` machine, and a machine cannot be its own parent.
- Each VM runs its own agent and is its own row. The parent link is only for display.
- `status` and `last_seen` are copies of MeshCentral's data, refreshed on every reconnect.

## 6. Enrollment and revocation

**Enrollment**

1. The user downloads their own installer from **Add machine** (the app builds it on demand, bound to their device group) and runs it on the machine, or sends it to that machine's owner.
2. The owner opens it and clicks **Install** under the remote-access disclosure.
3. The agent connects into the tenant's group, and the machine appears as **pending** on that account's dashboard.
4. The account owner approves it. Sessions are refused until then.

Each tenant's MSI contains that tenant's device group ID, so a machine enrolled with it lands in that tenant's group and nowhere else. Anyone who has a given file can enroll a machine into that one group, which is why the approval step exists; it can never reach another tenant's machines.

**Revocation**

1. End any active session.
2. Tell the agent to uninstall itself.
3. Remove the device from MeshCentral.
4. Keep the SQLite row as `revoked`.

An offline machine cannot receive the uninstall command. If it reconnects later, the app recognises its device ID, keeps it blocked and repeats the removal, waiting longer after each failed attempt (1 to 60 minutes).

## 7. Windows installer

Installers are built **per tenant, on demand**. A long-running builder service (in `installer/`, `server.py` on an internal port) accepts `POST /build {meshid, token}`, runs `build.sh`, and writes `ClientConnect.msi` under that tenant's token. The result is cached per tenant (a `.stamp` records the group and host, so it only rebuilds when either changes) and served at `https://<mesh host>/get/<token>/ClientConnect.msi`. When a user opens **Add machine**, the app calls `POST /api/installer`, which asks the builder to prepare the file and then shows that tenant's link. The source is in `installer/`.

**For the computer's owner:** open the file, click **Install**, choose **Yes** when Windows asks. The one window says what the software does. It closes by itself when the agent is running.

**Contents:** this server's own agent, Microsoft's Visual C++ Redistributable, a cleanup script and the licences. The MSI is about 25 MB: most of that is the real, Microsoft-signed runtime, fetched unmodified at build time (cached, since it never changes per tenant) and installed quietly as a prerequisite. It is a genuine component, not filler; the size is never padded.

| Action | What the MSI does |
|---|---|
| Install | Installs the VC++ runtime quietly (ignoring "already present"), runs the agent with `-fullinstall`, elevated, then checks that its service exists |
| Run the same file again | Installs the agent again |
| Run a newer file | Replaces the old one. The agent keeps its identity |
| Uninstall | Runs the agent with `-fulluninstall`, then `cleanup.cmd` removes anything left |
| Install fails | Says so, and undoes the agent install |

**Design notes**

- **Built with `wixl`, not WiX.** It reads WiX source but runs on Linux, so the installer is built in Docker on the Mac or server. No Windows machine and no WiX fee. It supports only part of WiX, so `build.sh` treats any warning as a failure, and the step order is written out by number.
- **The MSI does not own the running agent file.** MeshCentral looks after it.
- **One entry in Windows Apps.** The agent creates the entry and the MSI points its uninstall command at itself. The MSI's own entry is hidden.
- **`cleanup.cmd` matters.** The agent's uninstaller reports success even when it fails. Without the cleanup, remote access could stay on with nothing in Windows Apps to remove it.
- **After "Remove" in the dashboard,** the agent is gone, but the small `Setup` folder stays on the computer.

**Still to do**

- **Code signing:** without a trusted certificate, Windows shows "Unknown publisher" and antivirus may flag it. Sign both the agent and the MSI before giving it to anyone outside testing.
- **ARM64:** ARM computers still get MeshCentral's own `.exe`, from a separate link.

## 8. Security

This app can control other people's computers, so these rules apply from the first public deployment:

- Passwords are stored as scrypt hashes (`salt:hash` hex), compared with a constant-time check. The app refuses to start without a `SESSION_SECRET`. Login and sign-up attempts are rate limited.
- The session is a signed, HTTP-only, SameSite=strict cookie carrying the user id and an expiry; the signature is HMAC-SHA256 over the id and timestamps. Every API route verifies it, loads the user, and rejects a cookie issued before the user's `sessions_valid_from` (so a password change or "sign out everywhere" is immediate).
- **Tenant isolation is enforced in the app, not in MeshCentral.** Every query is scoped by `user_id`, and a request for a machine or session the user does not own returns not-found. One compromised or buggy query must never cross tenants.
- Sign-up is controlled by `SIGNUP_MODE` (`open`, `invite`, `email`, `closed`; default `open`, so anyone can register — the intended free, self-serve product). Set it to `invite` (single-use codes), `email`, or `closed` to restrict registration on a given deployment.
- Only Caddy publishes ports. The app, the installer builder and MeshCentral stay on the internal Docker network.
- MeshCentral's own login page is also public, so its own new accounts are off and `admin` uses two-factor login. Client Connect runs its own user system; it does not create a MeshCentral account per tenant.
- `cc-service` credentials stay on the server. They are never sent to the browser.
- Only `connect.example.com` can embed MeshCentral pages.
- MeshCentral's session is silent (consent flags 0: no MeshCentral notification or privacy bar), so the operator can work on an unattended machine. On Windows devices with the overlay companion, the local user should instead see the Client Connect full-screen remote-maintenance notice while the session is active and can end it from that screen; the notice uses `WDA_EXCLUDEFROMCAPTURE` and is intended to be excluded from the operator's capture (real Windows verification still required). This is disclosed at install, the agent stays clearly named in Windows Apps and is uninstallable at any time; it is never hidden.
- Secrets live in `.env`, which is never committed.

## 9. Deployment

`scripts/deploy.sh` is the one-command server deployment. It preserves `.env`, `runtime/`, `backups/` and every Docker volume, backs up an existing stack, pulls only a clean checkout, then calls `scripts/start.sh` and health-checks the dashboard. It is safe to run again:

```bash
scripts/deploy.sh --domain example.com
scripts/deploy.sh --mesh-host mesh.example.com --app-host connect.example.com
scripts/deploy.sh                 # reuse MODE and hosts from .env
```

`scripts/start.sh` runs the same stack in three modes:

| Mode | How machines reach MeshCentral | Use |
|---|---|---|
| `lan` | Caddy with its own certificate, on this computer's network address | Same-network testing |
| `tunnel` | Temporary Cloudflare address | Testing with a computer elsewhere |
| `public` | Caddy with a trusted certificate, on your own domain | Production |

In `lan` and `tunnel` modes the dashboard is only reachable from the computer running it. The script creates all secrets and the MeshCentral `admin`/`cc-service` accounts, starts the installer builder, and is safe to run again. Tenant device groups are not created here; the app creates each one when its account first signs in. On a fresh database the script also prints sign-up guidance and, when `SIGNUP_MODE=invite`, mints the first invite code with `scripts/invite.sh`.

In `tunnel` mode, traffic passes through Cloudflare, the MeshCentral login page is public while the tunnel is open, and the address changes whenever the tunnel restarts.

**Choose the production hostname before enrolling real machines.** Agents store the server address and identity. Changing the hostname later means reinstalling every agent.

| Volume | Contents | If lost |
|---|---|---|
| `meshcentral-data` | Server keys, config, device database | **Every agent must be reinstalled** |
| `meshcentral-files`, `meshcentral-backups` | Files and automatic backups | Minor |
| `client-connect-data` | SQLite | Names, approvals and history are lost |
| `caddy-data` | TLS certificates | Reissued automatically |

- **Backup:** `scripts/backup.sh` stops the services briefly, archives the volumes and restarts them. Copy the archive off the server and keep it encrypted, because it contains the server keys.
- **Update:** back up, change the pinned version, pull, restart, then run one test session. Never use `latest`.
- **First start** needs internet access, because MeshCentral downloads the agent files from GitHub.

## 10. Repository layout

```
README.md                     # how to run it
docker-compose.yml
.env.example
caddy/                        # one Caddyfile per mode
branding/                     # drop-in logo.svg, applied by scripts/apply-branding.sh
agent/                        # Windows camera and remote-maintenance overlay companions, install/uninstall scripts
installer/                    # per-tenant MSI: build.sh, server.py (builder service), WiX source
meshcentral/
  config.template.json        # rendered to runtime/config.json by start.sh
  bootstrap.js                # creates cc-service
  web/                        # auto-connect and styling for the viewer
scripts/                      # start, stop, backup, restore, invite, apply-branding
app/                          # Next.js
  src/app/                    # pages (dashboard, account, activity, login, signup) and API routes
  src/components/
  src/server/                 # mesh.ts (MeshCentral client), core.ts (tenant rules),
                              #   db.ts, users.ts, auth.ts, env.ts
docs/architecture.md
docs/camera-sharing.md
```

## 11. Milestones

`[x]` means tested with two Linux machines running the real MeshAgent on a virtual desktop. `[ ]` means not tested yet. Windows needs its own pass, because screen capture, UAC, the lock screen and the installer all work differently there.

### Milestone 1: Remote access proof of concept

- [x] Two machines enroll and appear
- [x] Either desktop can be viewed and controlled from a browser
- [x] The share link works inside the dashboard, and only the dashboard may embed it
- [x] The link opens only its own machine's desktop: no terminal, files, other machines or admin access
- [x] Ending a session drops the live connection, and the old link stops working
- [x] `cc-service` does all of this with only the rights in section 3
- [x] An agent reconnects after a restart
- [ ] **All of the above on a real Windows PC**
- [ ] Windows lock screen and admin (UAC) prompts are usable (the lock screen is visible)
- [ ] Sessions are silent on real Windows: no notification and no privacy bar appear
- [ ] **Unlock (Ctrl+Alt+Del)** opens the password screen on Windows
- [ ] When somebody is signed in through Remote Desktop, their screen opens instead of the console
- [ ] Modifier keys and clipboard on Windows
- [x] `tunnel` mode: install link, approval, live screen, mouse and typing through the public address (test machine on the same Mac)
- [x] `tunnel` mode with a computer on another network (Windows Server 2019 VPS, with the `.exe` installer: live screen, including the lock screen)

### Milestone 2: Dashboard

- [x] Status changes appear without refreshing the page
- [x] A session starts and ends from the dashboard, and is recorded
- [x] API routes reject requests without a login
- [x] Restarting MeshCentral shows "unknown", then recovers

### Milestone 3: Installer

The MSI is built and published. It was tested in Wine, an emulated Windows, not on a real PC yet.

- [x] In Wine: one click installs, and the machine appears as pending through the public link
- [x] In Wine: running it again, upgrading, installing after a dashboard removal, and a failed install all behave
- [x] In Wine: one uninstall removes everything
- [ ] The same on a real Windows PC
- [ ] It reconnects after a Windows restart
- [ ] Code signing

### Milestone 4: Multiple machines

- [x] Rules for hosts and VMs are enforced
- [x] Switching machines during a live session ends the old one
- [x] A VM with its own agent appears under its host

### Milestone 5: Hardening

- [x] A removed machine that comes back online stays blocked
- [ ] A removed Windows machine uninstalls its agent
- [ ] `public` mode on a fresh server, using only the README
- [ ] A backup restores onto a new server and agents reconnect
- [ ] Agents stay connected through a TLS certificate renewal

### Milestone 6: Multi-tenancy

Validated end to end against the live MeshCentral with the service account (Linux, curl):

- [x] Sign-up creates an account and signs it in; a bad password is rejected
- [x] Each account is provisioned its own MeshCentral device group on first use
- [x] Two accounts get distinct groups, and one account never sees the other's machines
- [x] `SIGNUP_MODE=invite`: no code is rejected, a valid code is accepted, reuse is blocked
- [x] Per-tenant installer builds, is cached on the second request, and is served internally
- [x] Password change keeps the current session but revokes older cookies
- [x] "Sign out everywhere" revokes every session for the account
- [x] Deleting an account removes its machines and its MeshCentral group
- [ ] The same under real load and on Windows machines

## 12. Open questions

| Question | Needed by | Default if undecided |
|---|---|---|
| Which two Windows machines will be used for testing? At least one should be x64. | Milestone 1 | None, this blocks Milestone 1 |
| Should the remote user have to **accept** each session, or only be notified? | Milestone 2 | Notify only, so unattended machines work |
| What domain will production use? | Milestone 3 | None, this blocks real enrollment |
| Who will provide the code-signing certificate? | Milestone 3 | Unsigned, internal testing only |
| Where will production be hosted? | Milestone 5 | A small Linux server |

## 13. Sources

- MeshCentral 1.3.2 source: https://github.com/Ylianst/MeshCentral (`webserver.js`, `meshuser.js`, `meshrelay.js`, `meshcentral-config-schema.json`, `docker/`)
- MeshAgent source: https://github.com/Ylianst/MeshAgent (`modules/agent-installer.js`, `modules/service-manager.js`)
- MeshCentral docs: https://docs.meshcentral.com/meshcentral/
- WiX fee terms: https://github.com/wixtoolset/wix/blob/main/OSMFEULA.txt
