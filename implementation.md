# Remote Maintenance Overlay — Implementation Summary

This file summarizes what is implemented for the Windows-style remote maintenance overlay. The broader design, corrected behavior, limitations, and **required real Windows verification** are in `docs/remote-maintenance-overlay.md`.

## Goal

When an authorized remote support session is active on a Windows machine:

- the local user sees a full-screen Client Connect maintenance notice and a working **End remote support session** button;
- the remote operator still sees and controls the real desktop through MeshCentral;
- the overlay is not included in MeshCentral's screen capture (subject to real Windows verification);
- the overlay appears and disappears automatically with the remote session;
- the overlay cannot take keyboard focus or block local/injected mouse/keyboard input outside the End button;
- loss of authorization or loss of device confirmation revokes remote control via MeshCentral share removal, not just hiding the local overlay.

## Corrected design (after critical review)

### 1. Cross-process click-through fixed

The previous `WM_NCHITTEST → HTTRANSPARENT` hook was incorrect: Windows only forwards to windows in the same thread, so cross-process clicks and MeshAgent `SendInput` still hit the overlay.

The overlay now uses two top-level WPF windows:

- **Visual notice window**: `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW` + `SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA)` (opaque visually, excluded from hit-testing across processes). No interactive controls.
- **End button window**: separate non-layered small top-level window positioned on the primary monitor's work area, `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`, handles `WM_MOUSEACTIVATE` with `MA_NOACTIVATE`. It is the only interactive rectangle; writes `overlay-end-request` on click without stealing focus.

Both windows are positioned using Win32 coordinates (`GetSystemMetrics` virtual screen for the visual window, `SystemParametersInfo(SPI_GETWORKAREA)` for the button window).

### 2. Capture exclusion handling and honest verification bounds

- Both windows call `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)` before display; failure closes the overlay.
- Build must be Windows 10 2004 (19041) or newer; otherwise the overlay refuses to show.
- Visual window uses `AllowsTransparency=False` + `WS_EX_LAYERED` + `SetLayeredWindowAttributes` (not WPF per-pixel/`UpdateLayeredWindow`), because layered-window WDA behavior is build/path dependent and needs real Windows validation.
- **Startup GDI BitBlt probe**: renders a tiny `#010203` marker in the visual window, samples it with `BitBlt` from `GetDC(NULL)` with `CAPTUREBLT` (same GDI capture class as MeshAgent's Windows KVM path). If the marker is captured, or the sample is black (possible `WDA_MONITOR` fallback or black desktop), or the probe is unavailable after retries, the overlay logs the failure, closes both windows, and never writes the ready marker. Fail-closed by design.
- **Still not verified on real Windows here**: layered `WDA_EXCLUDEFROMCAPTURE` under the actual MeshCentral 1.3.2 MeshAgent binary, DXGI/DWM capture paths, multi-monitor, screenshots/recordings, input, and lock/UAC behavior. No Windows host/VM was available in this environment.

### 3. Fail-closed authorization / heartbeat

Schema / migration:

- `remote_sessions.device_confirmed_at INTEGER` added to `SCHEMA` and `migrate()` via `addColumn` for existing databases.

`app/src/server/overlay-store.ts`:

- `overlayActive(db, device, now)` (approved machine, active/unexpired, `maintenance_mode=1`, ended_at null, tenant-scoped).
- `setMaintenanceMode(db, userId, sessionId, enabled, now)` toggles the owner's active session, resets `maintenance_started_at`, and clears `device_confirmed_at`.
- `confirmOverlayDevice(db, device, now)` updates `device_confirmed_at` only for that device's approved machine's active/unexpired sessions with maintenance mode on.
- `deviceConfirmationExpired(session, now, timeoutMs = 30_000)` returns false when maintenance mode is off; otherwise uses `device_confirmed_at ?? maintenance_started_at ?? started_at`.
- `openSessionsForDevice` unchanged (device+tenant scoped open sessions).

`app/src/server/core.ts`:

- `Core.overlayState(device, shown)` returns `{ active }`; only `shown=true` updates the heartbeat.
- `Core.startSession` returns `maintenance: false`; `Core.ping` returns current `maintenance`; `Core.setMaintenanceMode(userId, id, enabled)` validates ownership/live session and toggles the notice.
- Dashboard connected-session toolbar has a **Maintenance mode** button (calls `PATCH /api/sessions/:id`); only the operator sees it and the notice still never appears in the operator stream.
- `Core.updateMachine(...)` is now async: un-approving a machine (any enrollment other than `approved`) closes camera sessions and ends open remote sessions.
- `Core.sweep()` revokes remote control itself. For each open session it checks `machine.enrollment !== 'approved'` and, only when `maintenance_mode=1`, `deviceConfirmationExpired(session, now)` against the 30-second timeout (measured from `device_confirmed_at`, `maintenance_started_at`, or `started_at`). On loss of approval or confirmation it immediately marks the row `status='ending'` even when MeshCentral is disconnected, so the session can no longer appear active or be confirmed; when MeshCentral is connected it then awaits `endSession()` → `MeshClient.removeShare()`. If removal cannot complete, the row stays `ending` and the existing sweep retries. It still handles expiry, stale viewer pings, and `ending` retry.
- `Core.revoke` ends sessions; `Core.endSession` marks `ending`, awaits `MeshClient.removeShare`, restores the remote cursor, and only then marks `ended`/`expired` (or leaves `ending` for sweep retry if MeshCentral fails).
- `MeshClient.removeShare` calls MeshCentral `removeDeviceShare`; in MeshCentral 1.3.2 this deletes the share and closes both sides of matching live relay sessions.

Routes:

- `GET /api/agent/overlay?shown=1` confirms heartbeat only while a session has maintenance mode on and the device has a verified-visible notice.
- `POST /api/agent/overlay/end` ends this device's machine's sessions.
- `PATCH /api/sessions/:id` with `{ maintenance: boolean }` toggles maintenance mode for the owner's active session; `POST /api/sessions/:id/ping` returns `{ screen, maintenance }`.
- `PATCH /api/machines/:id` awaits the async `updateMachine`.

### 4. Agent and ready-marker protocol

`agent/overlay-agent.ts`:

- Added `overlay-ready` file. The agent clears it on startup, before spawning the window, on stop, and on cleanup, and passes `-ReadyPath`.
- `OVERLAY_READY_MAX_AGE_MS = 4_000`; exported `readyTimestampFresh()` and `overlayReady()`. Freshness rejects non-finite/zero stamps and timestamps more than 1 second in the future.
- Polls `GET /api/agent/overlay?shown=1` only when its overlay process exists, is not stopping, and `overlay-ready` is fresh.
- Sends `?shown=1` only when the window script has verified display affinity + capture probe and is actively touching the ready file each second.
- Unreachable server path still hides the overlay after 10s (`CONFIRM_GRACE_MS`), clears lease/ready, and stops confirming; the server sweep then revokes after the 30s confirmation timeout when the server is reachable. Queued end request is retained/retried.
- Cleanup removes lease/ready and kills the window process.

`agent/overlay-window.ps1`:

- Full rewrite to two-window architecture (visual click-through + separate End button).
- Per-window WDA application, style setup, topmost reassertion, no-activate behavior; refuses to run below Windows build 19041.
- Button click writes `overlay-end-request`, disables button, updates subtitle; `WM_MOUSEACTIVATE` returns `MA_NOACTIVATE` so focus stays with desktop apps.
- Startup BitBlt capture probe: samples the `#010203` probe marker with `BitBlt(..., SRCCOPY | CAPTUREBLT)` from the screen DC. If the marker is seen, the sample is black (unverifiable), or the probe stays unavailable after retries, the script logs and closes both windows without writing ready. Ready file is written only after the probe passes, then touched every second.
- Watchdog checks parent PID and lease freshness (15s stale) every second, removes ready and closes both windows on failure, re-asserts topmost on both windows, and repositions the End button inside the primary work area.

## Installer / uninstaller updates

- `installer/client-connect.wxs`: overlay component/files and `ClientConnectOverlay` HKLM Run entry; disclosure text updated.
- `installer/build.sh`: copies/verifies overlay agent/window/launcher; package message updated.
- `installer/camera-install.ps1`: starts camera and overlay companions immediately in the signed-in user session via scheduled tasks.
- `installer/camera-uninstall.ps1`: stops both companions/tasks and removes ProgramData state including `overlay-ready`, `overlay-lease`, `overlay-end-request`, and logs.
- `installer/overlay-agent.vbs`: hidden launcher for `node.exe --experimental-strip-types overlay-agent.ts`.

## Overlay startup decoupled from the camera companion

The maintenance overlay now starts itself, independent of the camera companion:

- `installer/overlay-install.ps1` (new) starts **only** the overlay companion's
  scheduled task (`Client Connect Overlay Agent`) in the signed-in user's
  session. It derives its folder from `$PSScriptRoot` instead of a quoted `-Dir`
  argument (which `wixl` has been seen to pass with a stray trailing quote), so
  the overlay no longer depends on `camera-install.ps1` succeeding.
- `installer/client-connect.wxs`: added the `OverlayInstall` file, an
  `InstallOverlay` custom action (sequence 4036, `NOT (REMOVE="ALL")`) and its
  progress text. The existing `OverlayStartup` HKLM Run entry still starts the
  overlay at every logon; `camera-uninstall.ps1` already stops and unregisters
  the `Client Connect Overlay Agent` task and removes the overlay state files.
- `installer/build.sh`: verifies `overlay-install.ps1` is present before build.
- The camera companion, its installer, Run entry and custom action are left
  exactly as previously committed; this change neither fixes nor starts them.

## Documentation updates

- `docs/remote-maintenance-overlay.md`: corrected architecture, click-through explanation, capture probe/caveats, fail-closed revocation, residual app-server-down limit, and detailed real Windows verification procedure (Windows 10 22H2 + Windows 11, multi-monitor, session/control/input/capture/lock/UAC/server loss/crash/uninstall).
- `README.md`, `docs/architecture.md`, `agent/README.md`: updated overlay mentions.

## Tests and verification run

### Unit tests added/updated

- `app/src/server/overlay-store.test.ts`: existing overlay activity tests plus heartbeat confirmation scoping and timeout tests (approved/active/unexpired tenant-scoped only; ignores ending/ended/expired/pending/revoked/wrong tenant; expiry from start or last confirmation).
- `agent/overlay-agent.test.ts`: confirmation grace period plus ready-marker freshness tests.
- `agent/camera-agent.test.ts`: existing tests for Node ID conversion and shared secret behavior.

### Commands run (local environment)

- **Commands run (local environment)**

- `cd app && npm test` — 49 tests passed, 0 failed (includes maintenance-mode toggle, heartbeat scoping/timeout, and ready-marker freshness tests).
- `cd app && npx tsc --noEmit` — clean.
- `cd app && npm run build` — succeeded; `/api/agent/overlay`, `/api/agent/overlay/end`, and `PATCH /api/sessions/[id]` compiled.
- Installer MSI validated with `wixl` in the running installer container using the updated `overlay-window.ps1`, `overlay-agent.ts`, and installer scripts — `MSI_OK` (no `wixl.log` warnings/errors).
- `npm run lint` — 3 pre-existing errors in `activity-view.tsx` / `add-machine.tsx` and warnings in unrelated files; no reported errors in changed files.
- `pwsh` is not installed in this macOS environment, so `overlay-window.ps1` was **not** parsed or executed; these checks do **not** execute any Windows API or validate PowerShell syntax/UI behavior.

### Dashboard Maintenance mode toggle (latest addition)

- Added `remote_sessions.maintenance_mode` (default 0) and `maintenance_started_at` in `schema.ts` with migrations in `db.ts`.
- Added `setMaintenanceMode` in `overlay-store.ts`; `overlayActive` and `confirmOverlayDevice` require `maintenance_mode=1`; confirmation timeout starts from `maintenance_started_at` when maintenance mode is switched on and is not enforced while it is off.
- Added `PATCH /api/sessions/:id` (`{ maintenance: boolean }`) and included `maintenance` in `POST /api/sessions/:id/ping` and `StartedSession`.
- Added a **Maintenance mode** toggle button to the connected-session toolbar in `screen.tsx`; it controls the remote PC's local notice without affecting the operator's view. Server-only change: no new MSI/Windows reinstall is needed for this toggle once the overlay companion from the previous MSI is installed.

### Latest correction pass (recorded for continuity)

All edits below are currently uncommitted:

1. Rewrote `agent/overlay-window.ps1` to split the layered click-through visual window from the non-layered End button window; removed `WM_NCHITTEST`/`HTTRANSPARENT`; added per-window display affinity, build check, marker BitBlt probe (fail-closed on marker detected, black capture, or unavailable probe), ready file, and watchdog.
2. Added `device_confirmed_at` to schema + migration, heartbeat helpers in `overlay-store.ts`, `Core.overlayState(device, shown)`, fail-closed sweep revocation (marks `ending` even when MeshCentral disconnected), async `updateMachine` ending remote sessions on loss of approval, and awaited `PATCH /api/machines/:id`.
3. Updated `overlay-agent.ts` to gate `?shown=1` on live process + fresh `overlay-ready` (4s max age, 1s future-skew guard); updated `overlay-agent.test.ts` and `overlay-store.test.ts`.
4. Updated the overlay GET route to pass the `shown` flag; `camera-uninstall.ps1` removes `overlay-ready`.
5. Rewrote `docs/remote-maintenance-overlay.md` and updated `implementation.md`, `README.md`, `docs/architecture.md`, `agent/README.md` to remove outdated claims and document the residual total-app-outage bound and real Windows test procedure.

## Deprecated / removed claims

The following earlier claims are no longer made because they were incorrect or unverified:

- **Against automatic notice**: the overlay now appears only when the operator turns on the dashboard **Maintenance mode** toggle during an active remote session (off by default). This is operator-controlled; turning it off hides the notice while leaving the remote session running.
- `WM_NCHITTEST → HTTRANSPARENT` provides cross-process click-through — removed; replaced with layered `WS_EX_TRANSPARENT` visual + separate button window.
- Server-unreachable locally only hides overlay — server now sweeps stale device confirmation and calls `removeShare`; residual total app-server outage bounded by MeshCentral share expiry.
- WDA exclusion proven for MeshCentral capture — only API application + GDI BitBlt probe implemented; real Windows verification checklist is mandatory and still outstanding in this environment.

## Deployment note

After pulling these changes, rebuild both services so the new routes and installer assets are included:

```bash
docker compose up -d --build app installer
```

## Not yet verified (blocking Windows acceptance)

The Windows overlay windows, WDA capture exclusion under the real MeshAgent path, cross-process click-through for both local and MeshAgent injected input, multi-monitor coverage, screenshots/recordings, lock/UAC, crash/network/server-outage revocation timing, and uninstall cleanup have **not** been executed on a real Windows host here. Follow `docs/remote-maintenance-overlay.md` section 7 on Windows 10 22H2 and Windows 11 before claiming success.
