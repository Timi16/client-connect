import type { DatabaseSync } from "node:sqlite";
import type { CameraDevice } from "./camera-store.ts";

/**
 * Remote-maintenance overlay queries. Kept independent of Next.js so the
 * lifecycle tests can run against an in-memory SQLite database.
 *
 * The overlay is only for authorized remote desktop sessions. Camera sessions
 * and revoked/pending machines never show it.
 */

/** How long a session may go without the device confirming a visible notice. */
export const DEVICE_CONFIRM_TIMEOUT_MS = 30_000;

/** How long the local maintenance notice stays up after Maintenance mode is switched on. */
export const MAINTENANCE_WINDOW_MS = 5 * 60_000;

/**
 * True when the maintenance notice window for this session has already ended.
 * The notice is a five-minute window; after that the session no longer shows
 * the overlay and no longer needs device confirmation. Remote control itself
 * continues until the operator or the ordinary session lifecycle ends it.
 */
export function maintenanceWindowExpired(
  session: {
    started_at: number;
    maintenance_started_at?: number | null;
  },
  now: number,
  windowMs = MAINTENANCE_WINDOW_MS,
): boolean {
  const started = session.maintenance_started_at ?? session.started_at;
  return now - started >= windowMs;
}

/** True when this device's machine has an active, unexpired remote support session with maintenance mode on. */
export function overlayActive(
  db: DatabaseSync,
  device: Pick<CameraDevice, "machine_id" | "user_id">,
  now = Date.now(),
): boolean {
  const row = db.prepare(`
    SELECT 1 FROM remote_sessions s
    JOIN machines m ON m.id = s.machine_id
    WHERE s.machine_id = ? AND m.user_id = ?
      AND m.enrollment = 'approved'
      AND s.status = 'active' AND s.ended_at IS NULL AND s.expires_at > ?
      AND s.maintenance_mode = 1
      AND coalesce(s.maintenance_started_at, s.started_at) + ? > ?
    LIMIT 1`).get(device.machine_id, device.user_id, now, MAINTENANCE_WINDOW_MS, now);
  return row !== undefined;
}

/** Toggles maintenance mode for a live session the user owns. Returns false if there is no such session. */
export function setMaintenanceMode(
  db: DatabaseSync,
  userId: string,
  sessionId: string,
  enabled: boolean,
  now = Date.now(),
): boolean {
  const result = db.prepare(`
    UPDATE remote_sessions
    SET maintenance_mode = ?,
        maintenance_started_at = ?,
        device_confirmed_at = NULL
    WHERE id = ? AND status = 'active' AND ended_at IS NULL AND expires_at > ?
      AND EXISTS (
        SELECT 1 FROM machines m
        WHERE m.id = remote_sessions.machine_id AND m.user_id = ?
      )`).run(enabled ? 1 : 0, enabled ? now : null, sessionId, now, userId);
  return Number(result.changes) > 0;
}

/**
 * Records that the device companion has verified the local notice is actually
 * on screen. Only an approved machine's own active, unexpired sessions are
 * confirmed; a rejected poll cannot keep a revoked session alive.
 */
export function confirmOverlayDevice(
  db: DatabaseSync,
  device: Pick<CameraDevice, "machine_id" | "user_id">,
  now = Date.now(),
): number {
  const result = db.prepare(`
    UPDATE remote_sessions
    SET device_confirmed_at = ?
    WHERE machine_id = ?
      AND status = 'active' AND ended_at IS NULL AND expires_at > ?
      AND maintenance_mode = 1
      AND coalesce(maintenance_started_at, started_at) + ? > ?
      AND EXISTS (
        SELECT 1 FROM machines m
        WHERE m.id = remote_sessions.machine_id
          AND m.user_id = ? AND m.enrollment = 'approved'
      )`).run(now, device.machine_id, now, MAINTENANCE_WINDOW_MS, now, device.user_id);
  return Number(result.changes);
}

/**
 * True when maintenance mode is on inside its five-minute notice window and
 * the device has gone too long without confirming a visible notice. Before the
 * first confirmation, the clock starts at session start (or when maintenance
 * mode was enabled) so an offline or broken overlay companion cannot leave
 * remote control running indefinitely. Missing confirmation uses the same
 * timeout; session expiry is enforced separately. With maintenance mode off,
 * or once the five-minute notice window has ended, no heartbeat is required.
 */
export function deviceConfirmationExpired(
  session: {
    started_at: number;
    device_confirmed_at?: number | null;
    maintenance_mode?: number | boolean | null;
    maintenance_started_at?: number | null;
  },
  now: number,
  timeoutMs = DEVICE_CONFIRM_TIMEOUT_MS,
): boolean {
  if (!session.maintenance_mode) return false;
  // Once the five-minute notice window ends, the notice is gone and no
  // heartbeat is required; keep the remote session alive.
  if (maintenanceWindowExpired(session, now)) return false;
  const lastConfirmed = session.device_confirmed_at ?? session.maintenance_started_at ?? session.started_at;
  return now - lastConfirmed > timeoutMs;
}

/**
 * Clears maintenance mode whose five-minute notice window has ended, so the
 * dashboard toggle and ping state reflect that the notice is no longer shown.
 */
export function clearExpiredMaintenanceMode(
  db: DatabaseSync,
  now = Date.now(),
  windowMs = MAINTENANCE_WINDOW_MS,
): number {
  const result = db.prepare(`
    UPDATE remote_sessions
    SET maintenance_mode = 0, maintenance_started_at = NULL, device_confirmed_at = NULL
    WHERE maintenance_mode = 1
      AND coalesce(maintenance_started_at, started_at) + ? <= ?`).run(windowMs, now);
  return Number(result.changes);
}

/** Open remote sessions for this device's machine, scoped to the device's tenant. */
export function openSessionsForDevice(
  db: DatabaseSync,
  device: Pick<CameraDevice, "machine_id" | "user_id">,
): { id: string }[] {
  return db.prepare(`
    SELECT s.id FROM remote_sessions s
    JOIN machines m ON m.id = s.machine_id
    WHERE s.machine_id = ? AND m.user_id = ? AND s.ended_at IS NULL
    ORDER BY s.started_at`).all(device.machine_id, device.user_id) as unknown as { id: string }[];
}
