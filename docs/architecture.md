# Client Connect: Architecture and Build Plan

Status: first version built and tested with Linux test machines. **Not yet tested on Windows.** Last updated 2026-12-12.

Client Connect lets one operator see and control authorised remote computers from one dashboard. It is a thin app on top of MeshCentral, which does all the remote-access work.

Section 11 lists what has been tested and what has not.

## 1. Key decisions

| Decision | Choice | Why |
|---|---|---|
| Remote engine | MeshCentral 1.3.2, pinned, `-slim` image | Local file database only, so no extra database container |
| Viewer embedding | Per-session **device share link** in an iframe | Limited to one machine, desktop only, with an expiry. See section 4 |
| Backend | Next.js route handlers, no separate API service | One app, one container, one process |
| MeshCentral integration | One server-side WebSocket to `control.ashx` | Gives the device list, live online/offline events and session commands on one connection |
| App database | SQLite, using Node's built-in driver | Two tables do not need an ORM or a native package |
| Operator access | One password, stored as a hash in the environment | Not a user system, but the dashboard must never be open |
| Installer | MSI from WiX source, wrapping MeshCentral's own agent installer | The agent already handles its service, updates and removal |

**Out of scope:** user registration, customer accounts, organisations, multi-tenancy, teams, RBAC, billing, Redis, PostgreSQL, monitoring stacks, Kubernetes, email, microservices, hypervisor control and VM provisioning.

## 2. System overview

```
 Operator browser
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
- MeshCentral owns connectivity and identity. Client Connect owns the display name, approval state, host/VM relationships and session history.

## 3. Components

### Client Connect (Next.js)

- **Dashboard:** machines grouped by connected and disconnected, with name, OS, status and last seen.
- **Viewer:** the iframe, plus connect, end session and switch machine.
- **Mesh client:** a single long-lived WebSocket, started with the server. It reconnects with backoff. While it is down, machines show as **unknown**, not offline.
- **Live updates:** server-sent events from the app to the dashboard.

The app must run as one process, because it holds the MeshCentral connection and writes to SQLite.

| Route | Purpose |
|---|---|
| `POST /api/login`, `POST /api/logout` | Operator password gate |
| `GET /api/machines` | Machine list |
| `PATCH /api/machines/:id` | Rename, approve, set type or parent |
| `DELETE /api/machines/:id` | Revoke the machine |
| `POST /api/machines/:id/sessions` | Start a session, returns the iframe URL |
| `POST /api/sessions/:id/ping` | Viewer is still open |
| `DELETE /api/sessions/:id` | End the session |
| `GET /api/events` | Live status stream |

### MeshCentral

There is one device group, `Client Connect`, and two accounts:

| Account | Used by | Access |
|---|---|---|
| `admin` | The operator, for setup and emergencies | Full, with two-factor login |
| `cc-service` | The Client Connect backend | That one device group only, not a site admin |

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

1. The operator clicks a machine. The app checks the operator login, and that the machine is approved and online.
2. The app sends `createDeviceShareLink` with desktop only, an expiry, and the consent flags.
3. The app stores the session and returns the share URL.
4. The browser loads the URL in the iframe. The session is silent: the consent flags are 0, so the remote user sees no notification and no privacy bar. The owner agreed to this at install.

**Ending a session**

- Closing the viewer, switching machines or clicking **End** sends `removeDeviceShare`, which closes the live connection.
- If the browser crashes, pings stop and the app ends the session after 2 minutes.
- The expiry is the final backstop.

Only one session per machine is allowed at a time. Share URLs grant access to anyone holding them, so they are never logged or stored in SQLite.

## 5. Data model

```
machines
  id                     text primary key
  hostname               text not null
  label                  text              -- name chosen by the operator
  operating_system       text
  status                 text not null     -- online | offline | unknown
  enrollment             text not null     -- pending | approved | revoked
  last_seen              integer
  machine_type           text not null     -- physical | vm
  parent_machine_id      text references machines(id)
  meshcentral_device_id  text not null unique
  created_at             integer not null

remote_sessions
  id                     text primary key
  machine_id             text not null references machines(id)
  mesh_share_id          text not null     -- needed to end the session
  started_at             integer not null
  expires_at             integer not null
  ended_at               integer
  status                 text not null     -- active | ending | ended | expired
```

Four columns go beyond the original spec:

- `label` keeps the operator's name for a machine separate from its Windows name.
- `enrollment` supports approval and revocation.
- `mesh_share_id` is required to end a session.
- `expires_at` lets the app clean up after a restart.

A session stays `ending` until MeshCentral confirms the link is gone, and the app keeps retrying until then.

Rules:

- A parent must be a `physical` machine, and a machine cannot be its own parent.
- Each VM runs its own agent and is its own row. The parent link is only for display.
- `status` and `last_seen` are copies of MeshCentral's data, refreshed on every reconnect.

## 6. Enrollment and revocation

**Enrollment**

1. The operator sends the MSI to the machine's owner.
2. The owner opens it and clicks **Install** under the remote-access disclosure.
3. The agent connects and the machine appears as **pending**.
4. The operator approves it. Sessions are refused until then.

The MSI contains the device group ID, so anyone who has the file can enroll a machine. That cannot give them access to other machines, but it is why the approval step exists.

**Revocation**

1. End any active session.
2. Tell the agent to uninstall itself.
3. Remove the device from MeshCentral.
4. Keep the SQLite row as `revoked`.

An offline machine cannot receive the uninstall command. If it reconnects later, the app recognises its device ID, keeps it blocked and repeats the removal, waiting longer after each failed attempt (1 to 60 minutes).

## 7. Windows installer

`scripts/start.sh` builds `ClientConnect.msi` for the current server address and publishes it at `https://<mesh host>/get/<token>/ClientConnect.msi`. **Add machine** shows that link. The source is in `installer/`.

**For the computer's owner:** open the file, click **Install**, choose **Yes** when Windows asks. The one window says what the software does. It closes by itself when the agent is running.

**Contents:** this server's own agent, a cleanup script and the Apache 2.0 licence.

| Action | What the MSI does |
|---|---|
| Install | Runs the agent with `-fullinstall`, elevated, then checks that its service exists |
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

- The dashboard refuses to start without an operator password hash. Login attempts are rate limited.
- The operator session is a signed, HTTP-only, SameSite cookie. Every API route checks it.
- Only Caddy publishes ports. The app and MeshCentral stay on the internal Docker network.
- MeshCentral's own login page is also public, so new accounts are off and `admin` uses two-factor login.
- `cc-service` credentials stay on the server. They are never sent to the browser.
- Only `connect.example.com` can embed MeshCentral pages.
- Sessions are silent: no notification and no privacy bar, so the operator can work on an unattended machine. This is only acceptable because the owner installs the agent themselves and the install screen discloses, before they agree, that the operator can see and control the computer at any time without any on-screen sign. The agent stays clearly named in Windows Apps and is uninstallable at any time; it is never hidden.
- Secrets live in `.env`, which is never committed.

## 9. Deployment

`scripts/start.sh` runs the same stack in three modes:

| Mode | How machines reach MeshCentral | Use |
|---|---|---|
| `lan` | Caddy with its own certificate, on this computer's network address | Same-network testing |
| `tunnel` | Temporary Cloudflare address | Testing with a computer elsewhere |
| `public` | Caddy with a trusted certificate, on your own domain | Production |

In `lan` and `tunnel` modes the dashboard is only reachable from the computer running it. The script creates all secrets, the MeshCentral accounts and the device group, and is safe to run again.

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
meshcentral/
  config.template.json        # rendered to runtime/config.json by start.sh
  bootstrap.js                # creates the device group and cc-service
  web/                        # auto-connect and styling for the viewer
scripts/                      # start, stop, backup, restore, set-password
app/                          # Next.js
  src/app/                    # pages and API routes
  src/components/
  src/server/                 # mesh.ts (MeshCentral client), core.ts (rules), db.ts, auth.ts
docs/architecture.md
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
