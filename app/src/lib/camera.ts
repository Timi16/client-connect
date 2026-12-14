/**
 * Shared camera-session types and policy.
 *
 * A tenant administrator starts a camera session directly: the session is
 * created in the "active" state, with no approval step on the device. The
 * device companion still has to prove which machine it is before it can claim
 * the session's single-use capture token, so a tenant can never capture a
 * machine that is not enrolled in that tenant.
 *
 * The policy functions are deliberately small and dependency-free so they can
 * be unit-tested and reused by the SQLite store.
 */

export type CameraStatus = "pending" | "active" | "denied" | "ended" | "expired";

export interface CameraIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface CameraSessionInfo {
  id: string;
  machine_id: string;
  machine_name: string;
  status: CameraStatus;
  created_at: number;
  accepted_at: number | null;
  ended_at: number | null;
  expires_at: number;
  end_reason: string | null;
  offer_ready: boolean;
  answer_ready: boolean;
  /** The device companion has opened the capture page for this session. */
  claimed: boolean;
}

/** An administrator-started session that the device companion has not claimed yet. */
export interface CameraStartInfo {
  id: string;
  machine_name: string;
  requested_by: string;
  created_at: number;
  expires_at: number;
}

export interface CameraClaimResult {
  session: CameraSessionInfo;
  /** Returned once, to the device agent. Stored as a hash in SQLite. */
  captureToken: string;
}

export interface CameraSignal {
  status: CameraStatus;
  sdp: string | null;
  ice: string[];
}

export interface CameraMachineState {
  id: string;
  enrollment: "pending" | "approved" | "revoked";
  status: "online" | "offline" | "unknown";
}

/** Hard limit for one live camera session. */
export const CAMERA_ACTIVE_MS = 15 * 60_000;
/** A live session with no signal/heartbeat for this long is closed. */
export const CAMERA_STALE_MS = 45_000;
/** After this many bytes an SDP body is rejected rather than stored. */
export const CAMERA_SDP_LIMIT = 128 * 1024;
export const CAMERA_ICE_LIMIT = 64;
export const CAMERA_ICE_ENTRY_LIMIT = 2048;

export const isOpenCameraStatus = (status: CameraStatus): boolean => status === "pending" || status === "active";

/** Why a tenant administrator cannot start a camera session right now. */
export function adminRequestBlocked(machine: CameraMachineState | null): string | null {
  if (!machine) return "That machine no longer exists.";
  if (machine.enrollment !== "approved") return "Approve this machine before starting its camera.";
  if (machine.status !== "online") return "This machine is offline.";
  return null;
}

/** Only open sessions can be ended. */
export function adminEndBlocked(status: CameraStatus): string | null {
  return isOpenCameraStatus(status) ? null : "This camera session has already ended.";
}

/**
 * An administrator-started session is active immediately, so the viewer may
 * send its media offer at once. There is no device-side approval to wait for.
 */
export function adminSignalBlocked(status: CameraStatus): string | null {
  return status === "active" ? null : "This camera session is not active.";
}

/**
 * The device companion claims an administrator-started session to get its
 * capture token. It may claim only an active session that has no token yet, so
 * two browser pages can never race for the same feed.
 */
export function deviceClaimBlocked(status: CameraStatus, claimed: boolean): string | null {
  if (status !== "active") return "This camera session is not active.";
  if (claimed) return "This camera session is already open on the device.";
  return null;
}

/** The capture page may answer only while the session is active. */
export function deviceSignalBlocked(status: CameraStatus): string | null {
  return status === "active" ? null : "This camera session is not active.";
}

/** ICE candidates are opaque to us, but bounded and never interpreted as HTML/JS. */
export function cleanIce(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.slice(0, CAMERA_ICE_ENTRY_LIMIT))
    .slice(0, CAMERA_ICE_LIMIT);
}

/** SDP is passed through opaquely, but a sane size and shape are required. */
export function cleanSdp(value: unknown): string {
  if (typeof value !== "string" || value.length > CAMERA_SDP_LIMIT || !value.startsWith("v=")) {
    throw new CameraError("The camera connection description is not valid.", 400);
  }
  return value;
}

export class CameraError extends Error {
  override readonly name = "CameraError";
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}
