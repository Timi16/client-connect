# Client Connect camera companion

This is the small Windows-side agent for camera sharing. It proves which tenant
and MeshCentral node this computer is, polls the app for administrator-started
camera sessions, claims one, and opens its capture page. There is no approval
dialog: the administrator starts the camera, and the page turns it on
automatically. The person at the computer can always press **Stop sharing**.

See `docs/camera-sharing.md` for the full design.

## Requirements

- Windows 10/11 with a default browser that can use the camera.
- Node.js 22 or newer on the computer, until the MSI bundles a runtime.
- The MeshCentral agent already installed and this computer approved in the
  dashboard.
- The app served over HTTPS (the capture page uses `getUserMedia`).

## Files placed on the device

| Path | Purpose |
|---|---|
| `%ProgramFiles%\Client Connect Camera\camera-agent.ts` | This agent |
| `%ProgramData%\ClientConnect\camera-agent.json` | `appUrl` and `installToken` |
| `%ProgramData%\ClientConnect\camera-secret` | Random device secret, mode 0600 |

The secret never leaves the computer; the server stores only its SHA-256 hash.

## Install

From an elevated PowerShell prompt in this folder:

```powershell
.\install.ps1 -AppUrl https://connect.example.com -InstallToken <tenant install token>
```

This registers a scheduled task that starts the agent at logon **in the user's
session**, so the capture page opens on the desktop that owns the camera.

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
