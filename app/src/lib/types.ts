export type MachineStatus = "online" | "offline" | "unknown";
export type Enrollment = "pending" | "approved" | "revoked";
export type MachineType = "physical" | "vm";

export interface Machine {
  id: string;
  hostname: string;
  label: string | null;
  operating_system: string | null;
  status: MachineStatus;
  enrollment: Enrollment;
  last_seen: number | null;
  machine_type: MachineType;
  parent_machine_id: string | null;
  created_at: number;
}

export interface Snapshot {
  connected: boolean;
  machines: Machine[];
}

export interface Installers {
  x64: string;
  arm64: string;
}

export type SessionStatus = "active" | "ending" | "ended" | "expired";

export interface SessionInfo {
  id: string;
  machine_id: string;
  machine_name: string;
  started_at: number;
  ended_at: number | null;
  status: SessionStatus;
}

export interface StartedSession {
  id: string;
  url: string;
  /** Windows session to show. Null is the console, the computer's normal screen. */
  screen: number | null;
  expiresAt: number;
  /** Operator-controlled local maintenance notice on the remote PC. */
  maintenance: boolean;
}
