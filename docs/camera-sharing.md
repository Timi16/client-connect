# Camera sharing

Status: implemented and unit-tested; not yet tested with a real Windows camera. Last updated 2026-12-13.

Camera sharing lets the owner of a machine start that machine's webcam from the dashboard. There is no approval dialog on the device: the administrator starts a session, the device companion opens the capture page, and that page turns the camera on automatically. Windows camera privacy settings and the camera indicator still apply, and whoever is using the computer can stop sharing at any time.

## 1. What was assessed

The feature was built on the existing stack rather than adding a second one.

**MeshCentral 1.3.2 has no webcam module.** Its agent (`MeshAgent`) has no camera capture code. The browser client has audio/video for messenger calls, but that is browser-to-browser and is not usable to view a managed device's camera. MeshCentral's relay can carry WebRTC data channels and binary data, and `webRTC` exists in its config, but those paths are for desktop/terminal/file transfer, not managed camera media, and the pinned `meshcentral/config.template.json` sets `webRTC` off. Turning that on would mean running a second, undocumented media stack through MeshCentral.

**The existing pieces were reused:**

| Need | Reused |
|---|---|
| Tenant and account | `users`, session cookie (`cc_session`), `sessions_valid_from` |
| Machine identity and approval | `machines`, MeshCentral node id, `enrollment` (`pending`/`approved`/`revoked`) |
| Device reachability | MeshCentral agent already installed and connected |
| Signalling transport | The existing Next.js app over HTTPS; no new server, port or dependency |
| Device list and status | Dashboard, machine list, existing SSE updates |

**Media transport:** WebRTC, with the app acting only as the signalling channel. Video flows directly between the device browser and the administrator's browser. This keeps the server out of the media path and needs no native addon.

**Windows camera access:** the device browser's `getUserMedia`. This is TypeScript-native, dependency-free, and automatically honours Windows *Settings → Privacy & security → Camera* and the OS camera indicator. A Media Foundation/DirectShow addon would duplicate that work, need code signing and could bypass the visible indicator, so it was rejected for this version.

**Consequence:** the app uses a public STUN server by default, which is enough for ordinary home/office NATs. Deployments that must cross restrictive (symmetric) NATs need a TURN server; `CAMERA_ICE_SERVERS` accepts a JSON array of standard WebRTC ICE servers. Set it to `[]` to disable STUN and use direct host candidates only (LAN).

## 2. Components

```
 Administrator browser                         Device (Windows)
 ┌──────────────────────┐                    ┌───────────────────────────────┐
 │ CameraView dialog    │                    │ camera-agent.ts               │
 │  start / end         │                    │  poll, claim, open page       │
 │  WebRTC offer        │                    └──────────────┬────────────────┘
 │  <video> remote feed │                                   │ device secret
 └──────────┬───────────┘                                   v
            │                              ┌───────────────────────────────┐
            │ HTTPS signalling             │ /camera/<session token>       │
            v                              │  auto-start getUserMedia      │
 ┌──────────────────────────────────────┐   │  WebRTC answer                │
 │ Client Connect (Next.js)             │<──┤  Stop / pagehide ends session │
 │  tenant-scoped admin API             │   └───────────────────────────────┘
 │  device API (bearer secret)          │
 │  capture API (session token)         │
 │  SQLite: camera_devices,             │
 │          camera_sessions             │
 └──────────────────────────────────────┘
            ▲
            │ WebRTC media (direct, not through the app)
            └───────────────────────────────────────────────► Administrator browser
```

- `app/src/components/camera-view.tsx` — administrator dialog. Starting it creates an active session and begins WebRTC negotiation; it can also end the session.
- `app/src/components/camera-capture.tsx` and `app/src/app/camera/[token]/page.tsx` — device page. Turns the camera on automatically, answers the administrator's offer, and offers a visible Stop button.
- `agent/camera-agent.ts` — per-device companion. Proves the tenant and MeshCentral node, polls for administrator-started sessions, claims one, and opens its capture page. It shows no prompt and makes no decision.
- `app/src/server/camera-store.ts` — persistence and authorization, testable against an in-memory database.
- `app/src/lib/camera.ts` — state policy, limits and validation shared by server and tests.

## 3. Session lifecycle

```
              admin starts camera
                       │
                       v
                  ┌────────┐   device claims (no prompt)   ┌──────────────────┐
                  │ active │──────────────────────────────►│ capture page     │
                  │ unclaimed                              │ camera auto-on   │
                  └────┬───┘                               └────────┬─────────┘
                       │                                            │ offer/answer
                       │                                            v
                       │                                      ┌──────────┐
                       │                                      │ live feed│
                       │                                      └────┬─────┘
                       │ admin ends / device stops / revoke / stale │
                       └────────────────────────────────────────────┴──► ended
                       │ hard expiry
                       v
                  ┌─────────┐
                  │ expired │
                  └─────────┘
```

The session is `active` as soon as the administrator starts it; there is no `pending` state in the new flow (old `pending` rows are still expired by the sweep). The device companion's claim only binds a single-use capture token to the machine and opens the page.

Limits:

| Limit | Value | Where |
|---|---|---|
| One live camera session | 15 minutes | `CAMERA_ACTIVE_MS` |
| Session with no capture heartbeat/signal | closed after 45 s | `CAMERA_STALE_MS` |
| Open sessions per machine | 1 | `requestCameraSession` |
| SDP body | 128 KiB, must start with `v=` | `cleanSdp` |
| ICE payload | 64 entries, 2 KiB each | `cleanIce` |

The server sweeps expired and stale rows every 5 seconds (`sweepCameras`) and also lazily on each session read. If the device companion is not running, the session is closed by the stale sweep rather than staying open.

## 4. Security model

1. **Only the tenant administrator starts the camera.** `POST /api/machines/:id/camera-sessions` requires the session cookie, checks that the machine belongs to that user, and requires `enrollment = 'approved'` and `status = 'online'`. There is no device-side approval step.
2. **The device still cannot be impersonated.** The companion claims the session with its machine-bound secret. The server stores only `SHA-256("client-connect-camera-v1" + secret)`. Registration requires a valid tenant `install_token` and the MeshCentral node id of an already-enrolled machine owned by that tenant. The node id comes from `MeshAgent -nodeid` (hex → base64 with `+`→`@`, `/`→`$`), not from the hostname.
3. **Capture tokens are single-session and hashed.** `/api/agent/camera/:id/claim` returns a random capture token once; the database keeps only its SHA-256. The token is scoped to that one session and becomes invalid when the session ends. A second claim is refused.
4. **Browser and Windows privacy are not bypassed.** The capture page uses `getUserMedia`, so Windows camera privacy and the camera indicator behave exactly as for any other webcam page. The browser may still ask for camera permission the first time on a device; that prompt belongs to the browser/OS and cannot be removed by a web page.
5. **The person at the computer can always stop.** The capture page shows a Stop button and ends the session on `pagehide`; closing the tab or browser releases the camera.
6. **Tenant scoping.** Every administrator query filters by `user_id`. Another tenant receives 404, not 403, so session existence is not leaked. Signalling, ending and reading all apply the same filter.
7. **No share URLs are exposed.** Camera sessions live in their own table and never return a MeshCentral share link. `remote_sessions` is untouched.
8. **Ending is immediate and idempotent.** Closing the dialog, clicking **End**, the device pressing **Stop**, closing the tab (`pagehide`), revoking the machine, deleting the account, expiry or a missing heartbeat all close the session. The administrator's poll receives 410 and closes the peer connection.
9. **Transport hardening.** The capture page sets `Referrer-Policy: no-referrer`, the global Next.js headers set `X-Frame-Options: DENY`, and capture API responses are `Cache-Control: no-store`.
10. **Cursor hiding is separate and local.** The remote viewer's **Hide cursor** toggle only hides the operator's own mouse pointer over the remote screen, inside the operator's browser. It sends no message to the agent and never changes the remote computer's cursor. See `app/src/lib/cursor.ts`.

## 5. API

Administrator (session cookie, tenant-scoped):

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/machines/:id/camera-sessions` | The open session for this machine, if any, plus ICE servers |
| `POST` | `/api/machines/:id/camera-sessions` | Start a session (immediately active) |
| `GET` | `/api/camera-sessions/:id` | Session status + ICE servers |
| `DELETE` | `/api/camera-sessions/:id` | End the session |
| `POST` | `/api/camera-sessions/:id/offer` | Store the administrator's SDP offer (active only) |
| `GET` | `/api/camera-sessions/:id/signal` | Poll for the device's answer |

Device (bearer device secret):

| Method | Route | Purpose |
|---|---|---|
| `POST` | `/api/agent/register` | Bind a device secret to an enrolled machine |
| `GET` | `/api/agent/camera/requests` | Active, unclaimed sessions for this machine |
| `POST` | `/api/agent/camera/:id/claim` | Bind a capture token; returns `captureUrl` once |
| `POST` | `/api/agent/camera/:id/end` | Device ends a session |

Capture page (session token):

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/camera/capture/:token` | Validate the link, return ICE servers |
| `GET` | `/api/camera/capture/:token/signal` | Poll for the administrator's offer |
| `POST` | `/api/camera/capture/:token/answer` | Store the device's SDP answer (active only) |
| `POST` | `/api/camera/capture/:token/heartbeat` | Keepalive while the page is open |
| `POST` | `/api/camera/capture/:token/end` | Stop, including from `sendBeacon`/`pagehide` |
| `DELETE` | `/api/camera/capture/:token` | Stop and return the session |

Page: `GET /camera/:token`.

## 6. Windows integration

- The camera is captured by the browser on the device, not by the agent. Edge and Chrome use the standard Windows camera stack, so the privacy toggle and camera LED behave exactly as for any other webcam page.
- The companion opens the capture page with the default browser and does not show a dialog. **Run it in the user's interactive session**, so the browser opens on the desktop that owns the camera.
- **Startup is independent of the install script.** The MSI installs the companion's config into `%ProgramData%\ClientConnect\` and adds a `HKLM\...\CurrentVersion\Run` entry that starts it (hidden, via `camera-agent.vbs`) at logon for every user. A PowerShell step then tries to start it immediately in the signed-in user's session; if that fails it writes `%ProgramData%\ClientConnect\camera-install.log` and the Run entry starts it at the next logon.
- **Packaging:** the normal `ClientConnect.msi` from **Add machine** installs the companion too. `installer/build.sh` bundles a pinned Node runtime (`node.exe`), `camera-agent.ts`, the MSI-installed config in `%ProgramData%\ClientConnect\`, and an `HKLM\...\Run` launcher, so a person only double-clicks one installer. The install step additionally starts it immediately for the signed-in user. `agent/install.ps1` remains for development machines and installs from source. The companion has no npm dependencies.
- The MeshCentral node id is read from the installed agent (`ClientConnect.exe` / `MeshAgent.exe`, or the service `ImagePath`), so no extra identity is introduced.

## 7. Configuration

| Variable | Default | Meaning |
|---|---|---|
| `CAMERA_ICE_SERVERS` | public STUN | JSON array passed to `RTCPeerConnection`, e.g. `[{"urls":"turn:turn.example.com:3478","username":"...","credential":"..."}]`. Set `[]` to disable STUN (LAN only). |

`getUserMedia` requires a secure context: use HTTPS in production (`Caddy` already provides it). `http://localhost` also works for local testing.

## 8. Tests

Run from `app/`:

```bash
npm test        # includes camera tests and the node-id conversion test
npm run lint
npx tsc --noEmit
npm run build
```

Covered by `app/src/lib/camera.test.ts`:

- approved/online requirement, end rules, signalling rules;
- an active session can negotiate media immediately;
- the device companion can claim only an active, unclaimed session;
- SDP/ICE validation and bounds.

Covered by `app/src/server/camera-store.test.ts` (in-memory SQLite, real schema):

- an administrator starts a session in `active` state;
- an administrator can send media signalling at once;
- a device credential for another machine cannot claim (404);
- a claim is single-use and a second claim is refused;
- tenant isolation for read, offer and end;
- only approved, online machines can be started;
- one open session per machine; ending allows another;
- an unclaimed session expires and cannot be claimed later;
- offer → capture signal → answer → admin signal → device end (410 afterwards);
- capture token scoping;
- device-secret binding and rejection of unknown secrets;
- stale and hard-expiry sweeps;
- machine revoke and account deletion close sessions;
- double-end is refused;
- malformed SDP and oversized ICE are rejected/bounded.

Covered by `agent/camera-agent.test.ts`:

- hex → MeshCentral node id, including `+`→`@` and `/`→`$`;
- case/whitespace handling;
- malformed MeshAgent output is refused instead of guessed.

Manual Windows checklist (not yet run):

- [ ] Starting the camera in the dashboard opens the capture page on the device with no approval dialog.
- [ ] The camera turns on automatically and the dashboard shows the live feed.
- [ ] Windows shows its camera indicator while live, and stopping hides it.
- [ ] Blocking the browser in Windows camera privacy produces the guidance message and **Try again**.
- [ ] Closing the capture tab stops the feed and the dashboard returns to ended.
- [ ] Revoking the machine or deleting the account drops a live feed.
- [ ] Two networks behind NAT connect with a configured TURN server.

## 9. Known limitations

- **TURN is required for some networks.** The app uses a public STUN server by default so ordinary NATs connect, but it deliberately does not run a TURN service. Deployments that must work everywhere need a TURN service and `CAMERA_ICE_SERVERS`.
- **Multiple signed-in users.** The companion starts at logon for every user. A session is claimed once, so on a computer with two active sessions the capture page may open in the other one. Normal single-session PCs are unaffected.
- **The companion must be running.** It is the only code that opens the capture page; without it the session is closed by the stale sweep.
- **First-run browser permission.** A web page cannot grant itself camera permission. The first capture on a device may show the browser's permission prompt; after that it is automatic unless the user or Windows blocks the camera.
- **No audio.** Video only.
- **One viewer per session.** There is one offer/answer lane per session. Additional viewers need an SFU or separate sessions.
- **One camera per device.** The browser's default camera is used. Camera selection is a browser-level setting.
- **Administrator means the tenant owner.** Roles and sub-administrators do not exist in this app yet.
- **Not yet verified on real Windows hardware.** Virtual and Linux testing of the existing remote-access stack does not exercise the Windows camera stack.
