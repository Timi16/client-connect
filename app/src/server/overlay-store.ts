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

/** True when this device's machine has an active, unexpired remote support session. */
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
    LIMIT 1`).get(device.machine_id, device.user_id, now);
  return row !== undefined;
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
      AND EXISTS (
        SELECT 1 FROM machines m
        WHERE m.id = remote_sessions.machine_id
          AND m.user_id = ? AND m.enrollment = 'approved'
      )`).run(now, device.machine_id, now, device.user_id);
  return Number(result.changes);
}

/**
 * True when a session has gone too long without device confirmation. Before
 * the first confirmation, the clock starts at session start so an offline or
 * broken overlay companion cannot leave remote control running indefinitely.
 * Missing confirmation uses the same timeout; expiry is enforced separately.
 */
export function deviceConfirmationExpired(
  session: { started_at: number; device_confirmed_at?: number | null },
  now: number,
  timeoutMs = DEVICE_CONFIRM_TIMEOUT_MS,
): boolean {
  const lastConfirmed = session.device_confirmed_at ?? session.started_at;
  return now - lastConfirmed > timeoutMs;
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
