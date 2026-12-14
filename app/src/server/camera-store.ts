import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CAMERA_ACTIVE_MS,
  CAMERA_STALE_MS,
  CameraError,
  adminEndBlocked,
  adminRequestBlocked,
  adminSignalBlocked,
  cleanIce,
  cleanSdp,
  deviceClaimBlocked,
  deviceSignalBlocked,
  isOpenCameraStatus,
  type CameraClaimResult,
  type CameraSessionInfo,
  type CameraSignal,
  type CameraStartInfo,
  type CameraStatus,
} from "../lib/camera.ts";

/**
 * Camera persistence and authorization, independent of Next.js. Every function
 * takes the database so the lifecycle tests can run against an in-memory copy.
 *
 * Scoping rules:
 *  - an administrator's calls always carry user_id and are filtered by it;
 *  - an administrator starts a session directly; it is active immediately;
 *  - a device call carries the credential bound to one machine and can only
 *    claim that machine's unclaimed session;
 *  - a capture page carries the session-specific token issued by that claim.
 */

export interface CameraDevice {
  machine_id: string;
  user_id: string;
  hostname: string;
  label: string | null;
  enrollment: "pending" | "approved" | "revoked";
  status: "online" | "offline" | "unknown";
}

interface MachineRow {
  id: string;
  user_id: string;
  hostname: string;
  label: string | null;
  enrollment: "pending" | "approved" | "revoked";
  status: "online" | "offline" | "unknown";
  meshcentral_device_id: string;
}

interface CameraSessionRow {
  id: string;
  machine_id: string;
  user_id: string;
  requested_by: string;
  status: CameraStatus;
  capture_token_hash: string | null;
  created_at: number;
  accepted_at: number | null;
  ended_at: number | null;
  expires_at: number;
  last_seen: number;
  offer_sdp: string | null;
  answer_sdp: string | null;
  offer_ice: string;
  answer_ice: string;
  end_reason: string | null;
  machine_name: string;
}

export const CAMERA_HASH_DOMAIN = "client-connect-camera-v1";

/** SHA-256 is enough for high-entropy secrets; no password-style KDF is needed. */
export const hashSecret = (secret: string): string =>
  createHash("sha256").update(CAMERA_HASH_DOMAIN).update(secret).digest("hex");

export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

function parseIce(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return cleanIce(parsed);
  } catch {
    return [];
  }
}

function info(row: CameraSessionRow): CameraSessionInfo {
  return {
    id: row.id,
    machine_id: row.machine_id,
    machine_name: row.machine_name,
    status: row.status,
    created_at: row.created_at,
    accepted_at: row.accepted_at,
    ended_at: row.ended_at,
    expires_at: row.expires_at,
    end_reason: row.end_reason,
    offer_ready: typeof row.offer_sdp === "string" && row.offer_sdp.length > 0,
    answer_ready: typeof row.answer_sdp === "string" && row.answer_sdp.length > 0,
    claimed: typeof row.capture_token_hash === "string" && row.capture_token_hash.length > 0,
  };
}

function selectSession(db: DatabaseSync, where: string, ...params: (string | number)[]): CameraSessionRow | undefined {
  return db.prepare(`
    SELECT s.*, coalesce(m.label, m.hostname) AS machine_name
    FROM camera_sessions s JOIN machines m ON m.id = s.machine_id
    WHERE ${where}`).get(...params) as unknown as CameraSessionRow | undefined;
}

/** Marks a pending/active row expired so callers never act on a stale request. */
function expireIfNeeded(db: DatabaseSync, row: CameraSessionRow, now: number): CameraSessionRow {
  if (!isOpenCameraStatus(row.status) || row.expires_at > now) return row;
  db.prepare("UPDATE camera_sessions SET status = 'expired', ended_at = ?, end_reason = 'expired' WHERE id = ?")
    .run(now, row.id);
  return { ...row, status: "expired", ended_at: now, end_reason: "expired" };
}

// --- Device identity -------------------------------------------------------

/**
 * Binds a device-generated secret to a machine. The install token proves the
 * tenant; the MeshCentral node id proves which machine (it is derived from the
 * agent's private key and cannot be claimed by another computer).
 */
export function registerCameraDevice(
  db: DatabaseSync,
  input: { userId: string; machineId: string; secret: string; now?: number },
): CameraDevice {
  const now = input.now ?? Date.now();
  const machine = db.prepare("SELECT * FROM machines WHERE id = ? AND user_id = ?")
    .get(input.machineId, input.userId) as unknown as MachineRow | undefined;
  if (!machine) throw new CameraError("This computer is not enrolled in your account yet.", 404);
  if (machine.enrollment === "revoked") throw new CameraError("This computer was removed from the account.", 403);
  if (typeof input.secret !== "string" || input.secret.length < 32) {
    throw new CameraError("The camera agent secret is not valid.", 400);
  }
  try {
    db.prepare(`INSERT INTO camera_devices (machine_id, secret_hash, created_at, last_seen)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (machine_id) DO UPDATE SET
        secret_hash = excluded.secret_hash,
        created_at = excluded.created_at,
        last_seen = excluded.last_seen`)
      .run(machine.id, hashSecret(input.secret), now, now);
  } catch {
    // UNIQUE(secret_hash): the same secret was already bound to another machine.
    throw new CameraError("That camera agent secret is already in use.", 409);
  }
  return {
    machine_id: machine.id,
    user_id: machine.user_id,
    hostname: machine.hostname,
    label: machine.label,
    enrollment: machine.enrollment,
    status: machine.status,
  };
}

export function cameraDeviceBySecret(db: DatabaseSync, secret: string, now = Date.now()): CameraDevice {
  if (typeof secret !== "string" || secret.length < 32) throw new CameraError("Not signed in as a device.", 401);
  const row = db.prepare(`
    SELECT d.machine_id, m.user_id, m.hostname, m.label, m.enrollment, m.status
    FROM camera_devices d JOIN machines m ON m.id = d.machine_id
    WHERE d.secret_hash = ?`).get(hashSecret(secret)) as unknown as CameraDevice | undefined;
  if (!row) throw new CameraError("Not signed in as a device.", 401);
  db.prepare("UPDATE camera_devices SET last_seen = ? WHERE machine_id = ?").run(now, row.machine_id);
  return row;
}

// --- Administrator side ----------------------------------------------------

export function requestCameraSession(
  db: DatabaseSync,
  input: { userId: string; machineId: string; now?: number },
): CameraSessionInfo {
  const now = input.now ?? Date.now();
  const machine = db.prepare("SELECT * FROM machines WHERE id = ? AND user_id = ?")
    .get(input.machineId, input.userId) as unknown as MachineRow | undefined;
  const blocked = adminRequestBlocked(machine ?? null);
  if (blocked) throw new CameraError(blocked, machine ? 409 : 404);

  const open = selectSession(db, "s.machine_id = ? AND s.status IN ('pending','active')", machine!.id);
  if (open) {
    const current = expireIfNeeded(db, open, now);
    if (isOpenCameraStatus(current.status)) {
      throw new CameraError("A camera session is already open for this machine.", 409);
    }
  }

  const id = randomUUID();
  // Administrator-initiated: the session is live at once. The device companion
  // claims it on its next poll and opens the capture page; no one at the
  // computer has to approve anything.
  db.prepare(`INSERT INTO camera_sessions
    (id, machine_id, user_id, requested_by, status, created_at, accepted_at, expires_at, last_seen)
    VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`)
    .run(id, machine!.id, input.userId, input.userId, now, now, now + CAMERA_ACTIVE_MS, now);
  return cameraInfo(db, input.userId, id, now);
}

export function cameraInfo(db: DatabaseSync, userId: string, id: string, now = Date.now()): CameraSessionInfo {
  const row = selectSession(db, "s.id = ? AND s.user_id = ?", id, userId);
  if (!row) throw new CameraError("That camera session no longer exists.", 404);
  return info(expireIfNeeded(db, row, now));
}

export function cameraForMachine(db: DatabaseSync, userId: string, machineId: string, now = Date.now()): CameraSessionInfo | null {
  const row = selectSession(db, "s.machine_id = ? AND s.user_id = ? AND s.status IN ('pending','active')", machineId, userId);
  if (!row) return null;
  const current = expireIfNeeded(db, row, now);
  return isOpenCameraStatus(current.status) ? info(current) : null;
}

export function endCameraSessionAdmin(
  db: DatabaseSync,
  input: { userId: string; id: string; now?: number },
): CameraSessionInfo {
  const now = input.now ?? Date.now();
  const row = selectSession(db, "s.id = ? AND s.user_id = ?", input.id, input.userId);
  if (!row) throw new CameraError("That camera session no longer exists.", 404);
  const current = expireIfNeeded(db, row, now);
  const blocked = adminEndBlocked(current.status);
  if (blocked) throw new CameraError(blocked, 409);
  db.prepare(`UPDATE camera_sessions SET status = 'ended', ended_at = ?, end_reason = 'admin' WHERE id = ?`)
    .run(now, input.id);
  return cameraInfo(db, input.userId, input.id, now);
}

export function setCameraOffer(
  db: DatabaseSync,
  input: { userId: string; id: string; sdp: unknown; ice: unknown; now?: number },
): CameraSessionInfo {
  const now = input.now ?? Date.now();
  const row = selectSession(db, "s.id = ? AND s.user_id = ?", input.id, input.userId);
  if (!row) throw new CameraError("That camera session no longer exists.", 404);
  const current = expireIfNeeded(db, row, now);
  const blocked = adminSignalBlocked(current.status);
  if (blocked) throw new CameraError(blocked, 409);
  const sdp = cleanSdp(input.sdp);
  const ice = cleanIce(input.ice);
  db.prepare(`UPDATE camera_sessions SET offer_sdp = ?, offer_ice = ?, last_seen = ? WHERE id = ?`)
    .run(sdp, JSON.stringify(ice), now, input.id);
  return cameraInfo(db, input.userId, input.id, now);
}

export function cameraSignalForAdmin(
  db: DatabaseSync,
  input: { userId: string; id: string; now?: number },
): CameraSignal {
  const now = input.now ?? Date.now();
  const row = selectSession(db, "s.id = ? AND s.user_id = ?", input.id, input.userId);
  if (!row) throw new CameraError("That camera session no longer exists.", 404);
  const current = expireIfNeeded(db, row, now);
  if (current.status === "pending") return { status: current.status, sdp: null, ice: [] };
  if (current.status !== "active") throw new CameraError("This camera session has ended.", 410);
  // Deliberately do not refresh last_seen here: it records device liveness, so
  // an administrator polling a device that vanished still lets the sweep close
  // the session instead of keeping a dead feed "alive" until the hard expiry.
  return { status: current.status, sdp: current.answer_sdp, ice: parseIce(current.answer_ice) };
}

// --- Device side (companion opens the capture page) ------------------------

/**
 * The device companion polls this. It returns administrator-started sessions
 * for this one machine that no capture page has claimed yet. There is no local
 * approval step: the device secret only proves which machine this is.
 */
export function cameraStartRequests(db: DatabaseSync, device: CameraDevice, now = Date.now()): CameraStartInfo[] {
  // Never hand out a link that has already hit its hard expiry.
  db.prepare(`UPDATE camera_sessions SET status = 'expired', ended_at = ?, end_reason = 'expired'
    WHERE status = 'active' AND expires_at <= ?`).run(now, now);
  const rows = db.prepare(`
    SELECT s.id, coalesce(m.label, m.hostname) AS machine_name,
           coalesce(u.name, u.email) AS requested_by, s.created_at, s.expires_at
    FROM camera_sessions s
    JOIN machines m ON m.id = s.machine_id
    JOIN users u ON u.id = s.requested_by
    WHERE s.machine_id = ? AND s.user_id = ?
      AND s.status = 'active' AND s.capture_token_hash IS NULL
    ORDER BY s.created_at`).all(device.machine_id, device.user_id) as unknown as CameraStartInfo[];
  return rows;
}

/**
 * Called by the device companion when it sees an administrator-started session.
 * This does not activate anything: the session is already active. It only binds
 * a fresh single-session capture token to this machine, so the browser page can
 * fetch the offer and post the answer.
 */
export function claimCameraSession(
  db: DatabaseSync,
  input: { device: CameraDevice; id: string; now?: number },
): CameraClaimResult {
  const now = input.now ?? Date.now();
  const row = selectSession(db, "s.id = ? AND s.machine_id = ? AND s.user_id = ?",
    input.id, input.device.machine_id, input.device.user_id);
  if (!row) throw new CameraError("That camera session no longer exists.", 404);
  const current = expireIfNeeded(db, row, now);
  const claimed = typeof current.capture_token_hash === "string" && current.capture_token_hash.length > 0;
  const blocked = deviceClaimBlocked(current.status, claimed);
  if (blocked) throw new CameraError(blocked, claimed ? 409 : 410);
  if (input.device.enrollment !== "approved") {
    throw new CameraError("This machine is not approved for remote sessions.", 403);
  }

  const captureToken = newSecret();
  db.prepare(`UPDATE camera_sessions SET capture_token_hash = ?, last_seen = ? WHERE id = ?`)
    .run(hashSecret(captureToken), now, input.id);
  return { session: cameraInfo(db, input.device.user_id, input.id, now), captureToken };
}

export function endCameraSessionDevice(
  db: DatabaseSync,
  input: { device: CameraDevice; id: string; now?: number },
): CameraSessionInfo {
  const now = input.now ?? Date.now();
  const row = selectSession(db, "s.id = ? AND s.machine_id = ? AND s.user_id = ?",
    input.id, input.device.machine_id, input.device.user_id);
  if (!row) throw new CameraError("That camera session no longer exists.", 404);
  const current = expireIfNeeded(db, row, now);
  if (!isOpenCameraStatus(current.status)) throw new CameraError("This camera session has already ended.", 409);
  db.prepare(`UPDATE camera_sessions SET status = 'ended', ended_at = ?, end_reason = 'device' WHERE id = ?`)
    .run(now, input.id);
  return cameraInfo(db, input.device.user_id, input.id, now);
}

// --- Capture page (session token) -----------------------------------------

function captureRow(db: DatabaseSync, token: string): CameraSessionRow | undefined {
  if (typeof token !== "string" || token.length < 32 || token.length > 256) return undefined;
  return selectSession(db, "s.capture_token_hash = ?", hashSecret(token));
}

export function cameraCaptureInfo(db: DatabaseSync, token: string, now = Date.now()): CameraSessionInfo {
  const row = captureRow(db, token);
  if (!row) throw new CameraError("This camera link is not valid.", 404);
  const current = expireIfNeeded(db, row, now);
  if (current.status !== "active") throw new CameraError("This camera session has ended.", 410);
  db.prepare("UPDATE camera_sessions SET last_seen = ? WHERE id = ?").run(now, current.id);
  return info(current);
}

export function setCameraAnswer(
  db: DatabaseSync,
  input: { token: string; sdp: unknown; ice: unknown; now?: number },
): CameraSessionInfo {
  const now = input.now ?? Date.now();
  const row = captureRow(db, input.token);
  if (!row) throw new CameraError("This camera link is not valid.", 404);
  const current = expireIfNeeded(db, row, now);
  const blocked = deviceSignalBlocked(current.status);
  if (blocked) throw new CameraError(blocked, 410);
  const sdp = cleanSdp(input.sdp);
  const ice = cleanIce(input.ice);
  db.prepare(`UPDATE camera_sessions SET answer_sdp = ?, answer_ice = ?, last_seen = ? WHERE id = ?`)
    .run(sdp, JSON.stringify(ice), now, current.id);
  return cameraInfo(db, current.user_id, current.id, now);
}

export function cameraSignalForCapture(db: DatabaseSync, token: string, now = Date.now()): CameraSignal {
  const row = captureRow(db, token);
  if (!row) throw new CameraError("This camera link is not valid.", 404);
  const current = expireIfNeeded(db, row, now);
  if (current.status !== "active") throw new CameraError("This camera session has ended.", 410);
  db.prepare("UPDATE camera_sessions SET last_seen = ? WHERE id = ?").run(now, current.id);
  return { status: current.status, sdp: current.offer_sdp, ice: parseIce(current.offer_ice) };
}

export function heartbeatCapture(db: DatabaseSync, token: string, now = Date.now()): CameraSessionInfo {
  return cameraCaptureInfo(db, token, now);
}

export function endCameraSessionCapture(
  db: DatabaseSync,
  input: { token: string; now?: number },
): CameraSessionInfo {
  const now = input.now ?? Date.now();
  const row = captureRow(db, input.token);
  if (!row) throw new CameraError("This camera link is not valid.", 404);
  const current = expireIfNeeded(db, row, now);
  if (isOpenCameraStatus(current.status)) {
    db.prepare(`UPDATE camera_sessions SET status = 'ended', ended_at = ?, end_reason = 'device' WHERE id = ?`)
      .run(now, current.id);
  }
  return cameraInfo(db, current.user_id, current.id, now);
}

// --- Lifecycle -------------------------------------------------------------

/** Closes expired requests, expired live sessions, and live sessions with no heartbeat. */
export function sweepCameraSessions(db: DatabaseSync, now = Date.now()): number {
  const expired = db.prepare(`UPDATE camera_sessions
    SET status = 'expired', ended_at = ?, end_reason = 'expired'
    WHERE status IN ('pending','active') AND expires_at <= ?`).run(now, now);
  const stale = db.prepare(`UPDATE camera_sessions
    SET status = 'ended', ended_at = ?, end_reason = 'timeout'
    WHERE status = 'active' AND last_seen < ?`).run(now, now - CAMERA_STALE_MS);
  return Number(expired.changes ?? 0) + Number(stale.changes ?? 0);
}

export function closeCameraSessionsForMachine(db: DatabaseSync, machineId: string, now = Date.now()): number {
  const result = db.prepare(`UPDATE camera_sessions
    SET status = 'ended', ended_at = ?, end_reason = 'machine'
    WHERE machine_id = ? AND status IN ('pending','active')`).run(now, machineId);
  return Number(result.changes ?? 0);
}

export function closeCameraSessionsForUser(db: DatabaseSync, userId: string, now = Date.now()): number {
  const result = db.prepare(`UPDATE camera_sessions
    SET status = 'ended', ended_at = ?, end_reason = 'account'
    WHERE user_id = ? AND status IN ('pending','active')`).run(now, userId);
  return Number(result.changes ?? 0);
}
