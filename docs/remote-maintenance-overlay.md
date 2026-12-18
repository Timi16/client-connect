# Remote maintenance overlay

Status: server lifecycle logic is unit-tested; the Windows window and capture
exclusion have **not** been run on a real Windows host in this repository's
current development environment. Last updated 2026-12-18.

When an authorized remote support session is active on a Windows machine, the
operator can turn on **Maintenance mode** for that session. The person at the
computer then sees a full-screen Client Connect maintenance notice for five
minutes:

- Client Connect branding;
- **Remote maintenance in progress**;
- an animated activity indicator;
- **A support technician is working on your device.**;
- a clear statement that this is remote support, not a Windows Update;
- a clearly visible **End remote support session** button;
- a note that the notice closes automatically after five minutes.

Pressing **End remote support session** ends the session immediately, through the
same `Core.endSession` path as the dashboard. The button is live the whole time
the notice is shown; it does **not** wait for the five-minute window or for any
"maintenance complete" condition. It is the person's own way to stop the session.

At the same time, the remote operator must see and control the real desktop
through MeshCentral. The local notice must not appear in the operator's captured
frames, recordings, or screenshots, must not take keyboard focus, and must not
intercept local or injected (MeshAgent `SendInput`) mouse/keyboard input.

## 1. Why not an HTML overlay in the viewer?

A page or iframe in the operator's dashboard only changes what the operator sees.
It cannot appear on the remote computer's local monitor. The notice has to be a
real Windows window on the remote computer, and it must be excluded from screen
capture.

## 2. Architecture

```
Operator starts a session
        |
        v
POST /api/machines/:id/sessions
  -> remote_sessions row status='active', device_confirmed_at=NULL
  -> MeshCentral createDeviceShareLink (desktop capture)
        |                                  |
        |                                  +--> operator sees the real desktop
        v
overlay-agent.ts (per signed-in Windows user)
  GET /api/agent/overlay?shown=1 every 2s (device bearer secret)
        |
        +-- active=true, not shown -> refresh lease, start overlay-window.ps1
        +-- active=true, shown=1   -> server updates device_confirmed_at
        +-- active=false           -> kill window, clear lease/ready
        +-- unreachable >10s       -> kill window, stop refreshing lease/ready
        |
        v
overlay-window.ps1 (PowerShell + WinForms/GDI, signed-in user session)
  visual window:  layered + WS_EX_TRANSPARENT window (cross-process
                  click-through), opaque alpha 255, WDA_EXCLUDEFROMCAPTURE,
                  topmost, no-activate, no interactive controls
  button window:  separate non-layered top-level window, WDA_EXCLUDEFROMCAPTURE,
                  topmost, no-activate; only it receives clicks (End session)
  startup probe:  GDI BitBlt from screen DC; if the overlay marker is captured,
                  close both windows and do not write the ready file
  ready file:     touched every second only after probe passes
        |
        v
server sweep (every 15s)
  -> maintenance notice window over 5 min: clear maintenance mode, keep session
  -> session unconfirmed for >30s inside the window, machine not approved/revoked,
     expired, or viewer ping stale
  -> Core.endSession -> MeshClient.removeShare -> MeshCentral closes live relay
```

The overlay follows the existing remote-session state in SQLite and uses
MeshCentral as the only screen/input channel. The overlay companion reuses the
camera companion's device identity (`%ProgramData%\ClientConnect\camera-agent.json`
and `camera-secret`), so existing devices only need the updated MSI.

### Five-minute maintenance window

`MAINTENANCE_WINDOW_MS = 5 * 60_000` in `app/src/server/overlay-store.ts`.

- Turning maintenance mode on sets `maintenance_mode=1` and
  `maintenance_started_at=now` and clears `device_confirmed_at`.
- `overlayActive` is true only while the session is approved, active, unexpired,
  has `maintenance_mode=1`, and the window is still open
  (`coalesce(maintenance_started_at, started_at) + 300000 > now`).
- When the five minutes end, the next device poll returns `active=false`, the
  agent kills the notice window, and the sweep clears `maintenance_mode`,
  `maintenance_started_at`, and `device_confirmed_at`. The remote support session
  itself is **not** ended and continues to work.
- `deviceConfirmationExpired` returns false once the five-minute window has
  ended, so a session is never revoked merely because the notice auto-hid. Inside
  the window the ordinary 30-second device-confirmation requirement still
  applies.

Turning the toggle off before five minutes hides the notice immediately while
leaving the remote session running. Turning it on again starts a fresh
five-minute window.

### Server endpoints

Both are device-authenticated with the existing per-device bearer secret
(`deviceRoute`):

| Route | Purpose |
|---|---|
| `GET /api/agent/overlay` | Returns `{ active: boolean }` for this device's own approved machine and tenant |
| `GET /api/agent/overlay?shown=1` | Same response, and records `device_confirmed_at` for matching active, unexpired, approved sessions inside the maintenance window |
| `POST /api/agent/overlay/end` | Device-authenticated endpoint that ends every open remote session for this device's own machine; returns `{ ended: number }`. Retained for compatibility; the overlay no longer has a local End button. |

Maintenance mode is controlled per session from the operator's dashboard
(**Maintenance mode** toggle in the connected-session toolbar); it is off when a
session starts. `PATCH /api/sessions/:id` with `{ "maintenance": true|false }`
sets it for the owner's active session, resets `maintenance_started_at`, and
clears `device_confirmed_at` so the 30-second confirmation clock starts from the
toggle. Ending a session via the dashboard or the device endpoint calls the same
`Core.endSession` path: it asks MeshCentral to remove the share, restores the
remote cursor setting, and updates the session row. If MeshCentral is temporarily
unreachable the session moves to `ending` (so the overlay hides) and the existing
sweeper retries `removeShare`.

The dashboard's `removeDeviceShare` path was restored in `MeshClient` because
closing/expiring sessions depended on it; `Core.endSession` awaits it.
MeshCentral 1.3.2's `removeDeviceShare` deletes the share and its relay handler
closes both sides of a live share session.

### Fail-closed revocation

- `remote_sessions.device_confirmed_at` is updated only by a device poll with
  `shown=1` inside the five-minute window, and the agent sends `shown=1` only
  when `overlay-window.ps1` is running and its `overlay-ready` file is fresh
  (written after display affinity succeeds and the BitBlt probe passes). A merely
  requested or crashed overlay does not keep a session alive.
- `Core.sweep()` ends a session (calls `removeShare`) during the maintenance
  window when the machine is not approved or when `device_confirmed_at` is more
  than 30 seconds stale. Before the first confirmation, the 30-second clock
  starts at session start or at the moment maintenance mode was switched on, so
  an unresponsive overlay companion cannot leave the notice unverified or keep
  remote control running. After the five-minute window ends, maintenance mode is
  cleared and no overlay heartbeat is required.
- Un-approving a machine (`PATCH /api/machines/:id` with `enrollment: 'pending'`)
  ends its open remote sessions and closes camera sessions. Revoking a machine
  (`DELETE`) already ends its sessions and removes the agent.
- If the device loses the app connection: the agent hides the overlay after 10
  seconds and stops confirming; if the app server is still running, its sweeper
  removes the MeshCentral share within roughly 30–45 seconds if the maintenance
  window is still active.
- If MeshCentral itself is unreachable from the app: the sweeper marks a
  stale/unapproved session `ending` immediately (overlay state is false and no
  new confirmation is accepted) and retries `removeShare` as soon as MeshCentral
  is reachable. The live MeshCentral relay can remain until that removal succeeds
  or the share expires; `SESSION_MINUTES` is the outer bound.
- **Residual limit:** if the app server process/host is completely down, nothing
  can call MeshCentral `removeDeviceShare`; MeshCentral's share expiry
  (`SESSION_MINUTES`, default 240) is the outer bound. A local **End** click
  while the server is down is queued in `overlay-end-request` and retried by the
  agent as soon as the server returns.

## 3. Windows APIs, click-through, and capture exclusion

All of these are in the user's interactive session, launched at logon in the same
way as the camera companion.

### Cross-process click-through

`WM_NCHITTEST` returning `HTTRANSPARENT` is **not** sufficient: Windows only
forwards to windows in the same thread, so a cross-process click (including
MeshAgent's `SendInput`) still hits the overlay. The overlay instead uses two
top-level windows:

- **Visual notice window**: has `WS_EX_LAYERED | WS_EX_TRANSPARENT |
  WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`, with `SetLayeredWindowAttributes(hwnd, 0,
  255, LWA_ALPHA)` so it is visually opaque but excluded from hit-testing for
  every process. It has no interactive controls. `WS_EX_TRANSPARENT` on a layered
  window makes Windows ignore the window shape for hit-testing and pass mouse
  input to windows underneath.
- **End-button window**: a separate non-layered top-level window, also
  `WDA_EXCLUDEFROMCAPTURE`, topmost and no-activate. Because it is not
  `WS_EX_TRANSPARENT`, it is the only surface that receives clicks; clicking it
  writes `overlay-end-request`, which the agent delivers to
  `POST /api/agent/overlay/end`. Everything outside the button stays click-through
  to the real desktop, so injected and local input reach the apps underneath.

The visual window is sized/positioned with Win32 coordinates (`GetSystemMetrics`
virtual screen) to cover multiple monitors.

### Capture exclusion and its verification limits

- **`SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)`** (`0x11`) is
  applied to the top-level window after style changes and before display. If it
  fails, the overlay refuses to show.
- **Windows build check**: requires Windows 10 version 2004 (build 19041) or
  later; an older build refuses to show the notice rather than falling back to
  `WDA_MONITOR` (which blacks out the captured desktop).
- **Layered-window caveat**: `WDA_EXCLUDEFROMCAPTURE` on layered windows has
  known conflicting reports, especially WPF
  `AllowsTransparency=True`/`UpdateLayeredWindow` paths. This implementation uses
  WinForms/GDI with `AllowsTransparency` off and `WS_EX_LAYERED` plus
  `SetLayeredWindowAttributes` alpha 255. Whether that combination excludes the
  window from every MeshAgent capture path on Windows 10 22H2 and Windows 11 must
  be verified on real Windows hardware.
- **Startup GDI BitBlt probe**: after the window is shown, the script samples a
  tiny `#010203` marker rendered in the visual window using `BitBlt` from
  `GetDC(NULL)` with `CAPTUREBLT` (the GDI screen-capture path MeshAgent's
  Windows KVM path uses). It is a polled, fail-closed check:
  - if capture returns the exact marker color, capture exclusion is considered
    failed;
  - if capture returns black (`0x000000`), the script cannot distinguish a
    successful exclusion over a black desktop from a `WDA_MONITOR`-style black
    fallback, so it treats the probe as unverified and refuses to show the
    overlay;
  - if the probe cannot read the screen after retries, it also fails closed.

  On any probe failure, the window closes, the ready file is never written, and
  the agent stops confirming the session heartbeat so the server ends the session
  during the maintenance window. The probe is intentionally conservative. It does
  not prove exclusion for every capture API; the real Windows verification
  checklist remains mandatory.
- **Not yet empirically verified here**: no Windows host/VM with the actual
  MeshCentral 1.3.2-bundled MeshAgent binary was available in this environment.
  Do not treat TypeScript tests, a passing build, or an MSI build as verification
  of capture exclusion, click-through, multi-monitor coverage, or input behavior.
  Run section 7 on real Windows 10 22H2 and Windows 11.

## 4. Lifecycle, crashes, and disconnects

`overlay-agent.ts` runs as the signed-in user (HKLM Run launcher and scheduled
task for immediate start, same pattern as the camera companion) and polls every
2 seconds.

- **Session starts**: maintenance mode starts off. The operator clicks
  **Maintenance mode** in the connected-session toolbar; `PATCH /api/sessions/:id`
  sets `maintenance_mode=1`, records `maintenance_started_at`, and the next device
  poll returns `active=true`. The agent writes the lease file and starts
  `overlay-window.ps1` with its own PID, lease path, ready path, and log path.
  The script never holds the device secret. Once the window is shown and the
  capture probe passes, it updates `overlay-ready` every second; only then does
  the agent send `shown=1` and the server update `device_confirmed_at`.
- **Five-minute window ends**: `overlayActive` becomes false, the agent hides the
  overlay and removes lease/ready, and the server sweep clears maintenance mode.
  The remote session continues normally. Turning the toggle on again starts a
  fresh five-minute window.
- **Toggle turned off early**: the next poll returns `active=false` and the agent
  kills the overlay while the remote session continues.
- **Session ends normally**: operator ends/closes the viewer, activity page ends
  it, expiry passes, or the machine is revoked/unapproved. The next poll returns
  `active=false`; the agent kills the window and removes lease/ready. If the
  machine/authorization path freed the session, the server also calls
  `removeShare`, closing any live viewer relay.
- **Companion crashes or is killed**: the window checks its parent PID every
  second and closes immediately; independently the lease expires after 15
  seconds. No ready file updates follow, so during the maintenance window the
  server sweep ends the session after the 30-second confirmation timeout.
- **Server/app unreachable or network loss**: after 10 seconds without a
  confirmed active state, the agent kills the window and stops refreshing
  lease/ready; the server heartbeat is no longer updated. If the app server is
  still running, sweep ends the session and calls `removeShare` within ~30–45
  seconds while the maintenance window is active. If the app server itself is
  down, MeshCentral share expiry remains the final backstop. If connectivity
  returns with an active five-minute window, the overlay can reappear; a session
  whose window expired is cleared by the sweep and keeps running.
- **Window process crashes while the session is active**: the agent notices the
  exit and restarts it (with a short backoff on repeated non-zero exits). During
  the gap the ready file is stale, so no heartbeat is confirmed; if the window
  cannot come back within 30 seconds inside the maintenance window, the server
  ends the session.
- **Browser/tab crash without clicking End**: the existing dashboard ping timeout
  ends the session after 2 minutes, and the overlay hides on the next poll.
- **Uninstall/rollback**: the MSI removes the Run entry and files;
  `camera-uninstall.ps1` stops both companions and deletes their ProgramData
  state, including `overlay-ready` and any legacy `overlay-end-request` file.

## 5. Files and packaging

| Path | Purpose |
|---|---|
| `app/src/server/overlay-store.ts` | Device-scoped active-session, five-minute maintenance-window, heartbeat confirmation, and open-session queries |
| `app/src/app/api/agent/overlay/route.ts` | Poll overlay state and confirm a verified-visible notice |
| `app/src/app/api/agent/overlay/end/route.ts` | Device-authenticated endpoint to end this machine's remote sessions |
| `agent/overlay-agent.ts` | Polling companion, lease/ready handling, registration retry |
| `agent/overlay-window.ps1` | Visual click-through notice window, display affinity, BitBlt probe, watchdog |
| `installer/overlay-agent.vbs` | Starts the companion hidden at logon |
| `installer/client-connect.wxs` / `installer/build.sh` | Adds the overlay files and `ClientConnectOverlay` Run entry to the MSI |

The MSI places `overlay-agent.ts`, `overlay-window.ps1` and `overlay-agent.vbs`
in `%ProgramFiles%\Client Connect\Camera` alongside the pinned `node.exe` and
camera companion files (so the Node runtime is not duplicated). Runtime files in
`%ProgramData%\ClientConnect\`: `overlay-lease`, `overlay-ready`,
`overlay-agent.log`, `overlay.log`. An old `overlay-end-request` file is legacy
and is ignored by the current agent (and removed by the uninstaller).

## 6. Limitations and security notes

- **Requires Windows 10 build 19041+ / Windows 11** with DWM composition. On
  older Windows versions or if `SetWindowDisplayAffinity` fails, the overlay
  refuses to show; the remote session itself still works until the server
  heartbeat timeout ends it during the maintenance window (because no verified
  notice can be confirmed).
- **Secure desktops and other sessions**: the overlay is in the interactive user's
  normal desktop. It is not visible on the Windows lock screen, UAC secure
  desktop, Ctrl+Alt+Del screen, or a different signed-in user's session. The
  companion runs per logged-in user, so if someone is signed into another session,
  their own companion shows the notice. If no interactive user is logged in, no
  overlay companion can confirm the session, so fail-closed sweep ends remote
  control after 30 seconds during the maintenance window.
- **Multi-monitor / mixed DPI**: the visual window is sized to the Win32 virtual
  screen. Mixed-DPI layouts and monitor hot-plug must be verified on Windows.
- **Capture-method dependence**: `WDA_EXCLUDEFROMCAPTURE` is the supported
  Windows API, but layered-window support varies by Windows build/capture API.
  The BitBlt probe only covers the GDI screen-DC path; DXGI Desktop Duplication,
  DWM thumbnails, and third-party capture/recording tools must be checked in the
  Windows verification checklist. If the probe sees the overlay marker, returns
  black (possible `WDA_MONITOR` fallback or a black desktop), or cannot read the
  screen, the overlay fails closed and the session heartbeat expires.
- **The overlay is intentionally full-screen and opaque locally**: the local user
  cannot see the desktop through the notice, but all mouse/keyboard input passes
  through to the desktop because the window is click-through. Task Manager,
  security tools, and Windows controls are not disabled. The local user can still
  kill the companion (the overlay closes and the server ends the session after
  heartbeat timeout during the maintenance window) or uninstall Client Connect in
  Windows Settings.
- **No local End button**: the notice is informational and has no interactive
  controls. After the five-minute window ends, the notice disappears and remote
  control continues without a local notice. A local user who wants to stop remote
  access must uninstall/disable the agent or disconnect the network; there is no
  local end request queued while the app server is down. This is the deliberate
  behaviour of the button-free five-minute window.
- **Disclosure**: the MSI install dialog and README tell the owner that a
  full-screen maintenance notice appears for five minutes while Maintenance mode
  is on. This replaces the earlier "nothing appears" wording.

## 7. Real Windows verification procedure (required before claiming success)

Run these tests with the real installed MSI, the real MeshCentral
container/bundled Windows MeshAgent, and real signed-in interactive user sessions.
Repeat on **Windows 10 22H2** and **Windows 11**, including a machine with
**multiple monitors** (and at least one mixed-DPI layout if available). Record OS
build, MeshAgent version/build, MeshCentral version, and results.

Preparation:
- Set `SESSION_MINUTES` to a short value (for example 2) on a test deployment so
  the app-server-down backstop can be observed within a reasonable time; restore
  the normal value afterwards.
- Keep `%ProgramData%\ClientConnect\overlay.log`, `overlay-agent.log`, and
  `camera-install.log` open for support evidence.
- Use a test desktop with recognizable windows/content so leaked overlay pixels
  or a black rectangle are obvious.

1. **Install and baseline**: install the per-tenant MSI on an approved online
   machine; confirm the toast/log shows both companions started, the
   `overlay-ready` file exists only during a session, and the Windows Task
   Manager shows the overlay window process only while active.
2. **Maintenance mode toggle — local vs operator**: start a remote session from
   the dashboard. Confirm the notice is not shown yet and the operator's stream
   shows the real desktop. Click **Maintenance mode** in the connected-session
   toolbar. Confirm the remote PC's local physical monitor shows **Remote
   maintenance in progress** with a visible **End remote support session** button.
   Confirm the operator's stream still shows the real desktop with **no overlay
   pixels, no marker, and no black rectangle**. Confirm `overlay.log` contains
   `capture probe passed` and not `capture probe saw the overlay marker`. Click
   the toggle again and confirm the notice disappears locally while the remote
   session continues.
3. **Five-minute auto-hide**: turn Maintenance mode on and wait five minutes while
   keeping the remote session open. Confirm the notice disappears within one poll
   (~2s) of the five-minute mark, `overlay-ready` is removed, the dashboard toggle
   returns to off, and the operator can still control the remote desktop after the
   notice hides. Confirm `overlay.log` does not report a probe/affinity failure
   during the hide.
4. **Remote control (MeshAgent injected input)**: from the operator, click, drag,
   type, use scroll wheel, open apps/windows, and interact with a window across
   each monitor. Confirm every injected click/keystroke reaches the real desktop
   underneath and is not swallowed by the notice. Verify the notice never
   activates or takes keyboard focus.
5. **Local input**: at the local machine, click/type/drag in several locations
   (including where the notice visually covers the desktop) and confirm input
   reaches the apps underneath. Confirm local keyboard focus stays with the
   desktop app, not the notice, and that clicking the notice does not focus it.
6. **Capture and recordings**: while the overlay is visible, capture the
   operator's stream, take screenshots from MeshCentral and a Windows screenshot
   tool, and start/stop a screen recording. Confirm the notice does not appear in
   any captured frame/screenshot/recording and that the real desktop is visible
   instead of a black box. Repeat on both Windows 10 22H2 and Windows 11, with
   the session on each monitor/multi-monitor virtual desktop.
7. **Dashboard end / expiry**: start another session, turn on Maintenance mode,
   then end it from the dashboard (and separately let a short expiry elapse).
   Confirm the overlay disappears within one poll (~2s) and the viewer relay
   closes.
8. **Revocation and unapproval**: start a session with Maintenance mode on, then
   revoke the machine (DELETE) and separately unapprove it with `PATCH` enrollment
   `pending`. Confirm the live session is ended/relay closed promptly (not merely
   hidden locally) and the overlay disappears.
9. **Companion loss / crash**: while Maintenance mode is active, kill
   `overlay-agent.ts`/its Node process: the notice closes within ~1s or lease
   expiry, and the server ends the session and removes the share within ~30–45s
   (sweep 15s + 30s confirmation timeout; wait at least 60s). Repeat by killing
   `overlay-window.ps1`: the agent restarts it with backoff; if it cannot recover
   within 30s, the server ends the session. Verify no orphaned window or process
   remains.
10. **Device-server network loss**: while Maintenance mode is active, block the
    device's access to the app server only. Confirm the overlay hides after ~10s,
    the server ends the session and removes the share within ~30–45s, and the
    operator loses control. Restore connectivity and confirm no stale overlay
    returns for an ended session.
11. **App server outage (residual bound)**: while active, stop the app
    process/container (not MeshCentral) so the device cannot confirm. Confirm the
    overlay hides after the grace period; confirm remote control ends no later
    than the MeshCentral share expiry (`SESSION_MINUTES` in the test). Restore the
    app server and confirm no stale overlay returns for an expired maintenance
    window and the session behaves consistently. Document any window where remote
    control remained possible until expiry; this is the known residual limit.
12. **MeshCentral outage**: while a maintenance window is active, stop
    MeshCentral (app still up). Confirm the session/sweep behavior is consistent
    while it is down and that no stuck active overlay remains after it returns
    and the window ends. Confirm `removeDeviceShare` succeeds when MeshCentral
    returns for any session the sweeper marked `ending`.
13. **Lock, UAC, secure desktop**: lock Windows, unlock, trigger a UAC prompt, and
    dismiss it. Confirm the overlay is not present on the lock/UAC secure desktop,
    returns correctly after unlock if a maintenance window is still active, and
    no permanent window remains after the session or five-minute window ends.
    Check behavior when the user logs out and another user logs in.
14. **Multi-monitor / hot-plug**: verify visual coverage on all monitors,
    click-through on secondary monitors, and behavior when a monitor is
    connected/disconnected or DPI changes during an active maintenance window.
15. **Uninstall / rollback**: uninstall from Windows Settings > Apps. Confirm no
    `overlay-agent.ts`, `overlay-window.ps1`, Node process for the overlay,
    scheduled task, Run entry, `overlay-lease`, `overlay-ready`, legacy
    `overlay-end-request`, or overlay logs remain; confirm the dashboards/activity
    reflect any active session ending.

A result is not verified until these steps have been executed and recorded. Local
TypeScript unit tests, `tsc`, Next.js build, and `wixl` MSI validation do not cover
Windows UI, display affinity, click-through, multi-monitor, or crash/network
behavior.
