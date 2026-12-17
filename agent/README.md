# Client Connect camera companion

This is the small Windows-side agent for camera sharing. It proves which tenant
and MeshCentral node this computer is, polls the app for administrator-started
camera sessions, claims one, and opens its capture page. There is no approval
dialog: the administrator starts the camera, and the page turns it on
automatically. The person at the computer can always press **Stop sharing**.

See `docs/camera-sharing.md` for the camera companion design, and
`docs/remote-maintenance-overlay.md` for the remote-maintenance overlay companion
(`overlay-agent.ts` and `overlay-window.ps1`), which shares `camera-agent.json`
and `camera-secret` and is installed by the same MSI.

## Requirements

- Windows 10/11 with a default browser that can use the camera.
- The MeshCentral agent already installed and this computer approved in the
  dashboard. The normal Client Connect installer from **Add machine** includes
  this companion, so there is nothing else to install.
- The app served over HTTPS (the capture page uses `getUserMedia`).

Installing from source instead needs Node.js 22 or newer on the computer.

## Files placed on the device

| Path | Purpose |
|---|---|
| `%ProgramFiles%\Client Connect Camera\camera-agent.ts` | This agent |
| `%ProgramFiles%\Client Connect Camera\camera-agent.vbs` | Starts it without a console window |
| `%ProgramFiles%\Client Connect Camera\node.exe` | Pinned Node runtime (MSI install only) |
| `%ProgramData%\ClientConnect\camera-agent.json` | `appUrl` and `installToken` (installed by the MSI) |
| `%ProgramData%\ClientConnect\camera-secret` | Random device secret |
| `%ProgramData%\ClientConnect\camera-agent.log` | Recent output, for support (capped at 1 MB) |
| `%ProgramData%\ClientConnect\camera-install.log` | Result of the MSI's immediate-start step |

The secret never leaves the computer; the server stores only its SHA-256 hash.

## Install

The **Add machine** installer already does this. It installs the config and an
`HKLM\...\Run` entry that starts the companion at logon for every user, and
tries to start it immediately in the signed-in session.

To install from source on a development machine, run in an elevated PowerShell
prompt in this folder:

```powershell
.\install.ps1 -AppUrl https://connect.example.com -InstallToken <tenant install token>
```

This copies the companion, registers a scheduled task that starts it at logon
**in the user's session**, and starts it now, so the capture page opens on the
desktop that owns the camera.

To remove:

```powershell
.\uninstall.ps1
```

## Run manually (for testing)

```powershell
New-Item -ItemType Directory -Force "$env:ProgramData\ClientConnect" | Out-Null
'{ "appUrl": "https://connect.example.com", "installToken": "<token>" }' |
  Set-Content "$env:ProgramData\ClientConnect\camera-agent.json"
node --experimental-strip-types camera-agent.ts
```

## Behaviour

1. Reads `-nodeid` from the installed MeshCentral agent and converts the hex to
   a MeshCentral node id (`node//...`).
2. `POST /api/agent/register` with `installToken`, `nodeId` and its secret.
3. Polls `GET /api/agent/camera/requests` every 5 seconds for sessions an
   administrator started.
4. `POST .../claim` returns a single-session capture URL, and the default browser
   opens `/camera/<token>`.
5. That page starts the camera and connects it to the administrator
   automatically. The person at the computer sees the camera indicator and a
   **Stop sharing** button.

If the server rejects the secret (for example after a database reset), the agent
registers again once and continues polling.
