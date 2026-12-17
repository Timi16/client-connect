import "server-only";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { Enrollment, Installers, Machine, MachineType, SessionInfo, Snapshot, StartedSession } from "@/lib/types";
import { CameraError, type CameraClaimResult, type CameraSessionInfo, type CameraSignal, type CameraStartInfo } from "@/lib/camera";
import { UserError } from "./auth";
import { setMeshGroup, type User } from "./users";
import { db } from "./db";
import { env } from "./env";
import { MeshClient } from "./mesh";
import { clearExpiredMaintenanceMode, confirmOverlayDevice, deviceConfirmationExpired, maintenanceWindowExpired, openSessionsForDevice, overlayActive as deviceOverlayActive, setMaintenanceMode as setSessionMaintenanceMode } from "./overlay-store";
import {
  cameraCaptureInfo,
  cameraDeviceBySecret,
  cameraForMachine,
  cameraInfo,
  cameraSignalForAdmin,
  cameraSignalForCapture,
  cameraStartRequests,
  claimCameraSession,
  closeCameraSessionsForMachine,
  closeCameraSessionsForUser,
  endCameraSessionAdmin,
  endCameraSessionCapture,
  endCameraSessionDevice,
  heartbeatCapture,
  registerCameraDevice,
  requestCameraSession,
  setCameraAnswer,
  setCameraOffer,
  sweepCameraSessions,
  type CameraDevice,
} from "./camera-store";

type MachineRow = Machine & { meshcentral_device_id: string; user_id: string };
interface SessionRow {
  id: string; machine_id: string; mesh_share_id: string; started_at: number; expires_at: number;
  ended_at: number | null; status: string; device_id: string; enrollment: Enrollment;
  device_confirmed_at: number | null; maintenance_mode: number; maintenance_started_at: number | null;
}

const PING_TIMEOUT = 2 * 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isCameraError = (error: unknown): error is CameraError =>
  error instanceof CameraError || (error instanceof Error && error.name === "CameraError");

class Core extends EventEmitter {
  readonly mesh = new MeshClient();
  private pings = new Map<string, number>();
  /** The Windows session each remote session shows. Null is the console. */
  private screens = new Map<string, number | null>();
  private starting = new Set<string>();
  private provisioning = new Map<string, Promise<string | null>>();
  private removals = new Map<string, { attempts: number; nextAt: number }>();
  private syncing = false;
  private syncAgain = false;
  private sweeping = false;

  start() {
    this.setMaxListeners(1000);
    db().exec("UPDATE machines SET status = 'unknown'");
    this.mesh.on("up", () => void this.sync());
    this.mesh.on("devices", () => void this.sync());
    this.mesh.on("down", () => {
      // Not "offline": we simply cannot see the machines right now.
      db().exec("UPDATE machines SET status = 'unknown'");
      this.changed();
    });
    this.mesh.start();
    setInterval(() => void this.sync(), 60_000);
    setInterval(() => void this.sweep(), 15_000);
    setInterval(() => this.sweepCameras(), 5_000);
  }

  private changed() { this.emit("change"); }

  /** Converts store-level authorization failures into API-safe user errors. */
  private camera<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (isCameraError(error)) throw new UserError(error.message, error.status);
      throw error;
    }
  }

  // --- Tenants ---

  /**
   * Makes sure the user has their own MeshCentral device group, creating it on
   * first use. Returns the group id, or null if MeshCentral is briefly unreachable
   * (the caller shows a "still setting up" state and the user retries).
   */
  async ensureTenant(user: User): Promise<string | null> {
    if (user.mesh_group_id) return user.mesh_group_id;
    if (!this.mesh.connected) return null;
    let pending = this.provisioning.get(user.id);
    if (!pending) {
      pending = (async () => {
        const groupId = await this.mesh.createGroup(`Client Connect — ${user.id}`);
        setMeshGroup(user.id, groupId);
        await this.sync();
        return groupId;
      })();
      this.provisioning.set(user.id, pending);
      pending.finally(() => this.provisioning.delete(user.id));
    }
    try { return await pending; } catch (error) {
      console.error("Could not create a device group:", (error as Error).message);
      return null;
    }
  }

  // --- Installer ---

  /** The download links for this user's machines. */
  installerLinks(user: User): Installers {
    const base = `https://${env.meshHost}`;
    const x64 = `${base}/get/${user.install_token}/ClientConnect.msi`;
    const arm64 = user.mesh_group_id
      ? `${base}/meshagents?${new URLSearchParams({ id: "43", meshid: user.mesh_group_id.split("/")[2], installflags: "2" })}`
      : x64;
    return { x64, arm64 };
  }

  /** Asks the builder to produce this user's installer (cached per tenant). True when ready to download. */
  async ensureInstaller(user: User): Promise<boolean> {
    if (!user.mesh_group_id) return false;
    try {
      const res = await fetch(`${env.builderUrl}/build`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ meshid: user.mesh_group_id, token: user.install_token, appUrl: env.appUrl }),
        signal: AbortSignal.timeout(90_000),
      });
      const data = (await res.json().catch(() => ({}))) as { ready?: boolean; error?: string; detail?: string };
      if (!res.ok || data.ready !== true) {
        console.error("Installer build failed:", data.error ?? data.detail ?? res.status);
        return false;
      }
      return true;
    } catch (error) {
      console.error("Could not reach the installer builder:", (error as Error).message);
      return false;
    }
  }

  // --- Machines ---

  private async sync() {
    if (!this.mesh.connected) return;
    if (this.syncing) { this.syncAgain = true; return; }
    this.syncing = true;
    try {
      do {
        this.syncAgain = false;
        this.store(await this.mesh.nodes());
        await sleep(250); // MeshCentral sends changes in bursts
      } while (this.syncAgain);
    } catch (error) {
      console.error("Could not refresh machines:", (error as Error).message);
    } finally {
      this.syncing = false;
    }
  }

  private store(nodes: Awaited<ReturnType<MeshClient["nodes"]>>) {
    const now = Date.now();
    // Map each device group to the user who owns it. Nodes in unowned groups are ignored.
    const owners = new Map<string, string>();
    for (const row of db().prepare("SELECT id, mesh_group_id FROM users WHERE mesh_group_id IS NOT NULL").all() as unknown as { id: string; mesh_group_id: string }[]) {
      owners.set(row.mesh_group_id, row.id);
    }
    const save = db().prepare(`
      INSERT INTO machines (id, user_id, hostname, operating_system, status, last_seen, meshcentral_device_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (meshcentral_device_id) DO UPDATE SET
        user_id = excluded.user_id,
        hostname = excluded.hostname,
        operating_system = coalesce(excluded.operating_system, operating_system),
        status = excluded.status,
        last_seen = coalesce(excluded.last_seen, last_seen)`);
    const seen = new Set<string>();
    for (const node of nodes) {
      const userId = owners.get(node.meshid);
      if (!userId) continue; // not one of our tenants' groups
      const online = ((node.conn ?? 0) & 1) !== 0;
      save.run(randomUUID(), userId, node.name, node.osdesc ?? null, online ? "online" : "offline", online ? now : null, node._id, now);
      seen.add(node._id);
    }
    const rows = db().prepare("SELECT * FROM machines").all() as unknown as MachineRow[];
    for (const row of rows) {
      if (!seen.has(row.meshcentral_device_id)) {
        db().prepare("UPDATE machines SET status = 'offline' WHERE id = ?").run(row.id);
      } else if (row.enrollment === "revoked") {
        // A revoked machine came back, for example because it was offline when it was revoked.
        void this.purge(row.meshcentral_device_id);
      }
    }
    this.changed();
  }

  snapshot(userId: string): Snapshot {
    const machines = db().prepare(`
      SELECT id, hostname, label, operating_system, status, enrollment, last_seen, machine_type, parent_machine_id, created_at
      FROM machines WHERE user_id = ? ORDER BY coalesce(label, hostname) COLLATE NOCASE, created_at`).all(userId) as unknown as Machine[];
    return { connected: this.mesh.connected, machines: machines.map((machine) => ({ ...machine })) };
  }

  /** Loads a machine and checks it belongs to this user. */
  private machine(userId: string, id: string): MachineRow {
    const row = db().prepare("SELECT * FROM machines WHERE id = ? AND user_id = ?").get(id, userId) as unknown as MachineRow | undefined;
    if (!row) throw new UserError("That machine no longer exists.", 404);
    return row;
  }

  async updateMachine(userId: string, id: string, change: { label?: string | null; enrollment?: Enrollment; machine_type?: MachineType; parent_machine_id?: string | null }) {
    const row = this.machine(userId, id);
    const type = change.machine_type ?? row.machine_type;
    let parent = change.parent_machine_id === undefined ? row.parent_machine_id : change.parent_machine_id;
    if (type === "physical") parent = null;
    if (parent) {
      if (parent === id) throw new UserError("A machine cannot be its own host.");
      if (this.machine(userId, parent).machine_type !== "physical") throw new UserError("The host must be a physical machine.");
    }
    if (type === "vm" && db().prepare("SELECT 1 FROM machines WHERE parent_machine_id = ?").get(id)) {
      throw new UserError("This machine hosts other VMs. Move them to another host first.");
    }
    if (change.enrollment) this.removals.delete(row.meshcentral_device_id);
    const label = change.label === undefined ? row.label : change.label?.trim() || null;
    const enrollment = change.enrollment ?? row.enrollment;
    db().prepare("UPDATE machines SET label = ?, enrollment = ?, machine_type = ?, parent_machine_id = ? WHERE id = ?")
      .run(label, enrollment, type, parent, id);
    if (enrollment !== "approved") {
      // Un-approving a machine must stop camera and remote desktop access that
      // is already in progress, not just refuse the next session.
      closeCameraSessionsForMachine(db(), id);
      for (const session of this.openSessions("s.machine_id = ?", id)) await this.endSession(session.id);
    }
    this.changed();
  }

  async revoke(userId: string, id: string) {
    const row = this.machine(userId, id);
    if (!this.mesh.connected) throw new UserError("Not connected to MeshCentral. Try again in a moment.", 503);
    db().prepare("UPDATE machines SET enrollment = 'revoked' WHERE id = ?").run(id);
    closeCameraSessionsForMachine(db(), id);
    this.changed();
    for (const session of this.openSessions("s.machine_id = ?", id)) await this.endSession(session.id);
    this.removals.delete(row.meshcentral_device_id);
    await this.purge(row.meshcentral_device_id);
  }

  /**
   * Uninstalls the agent and removes the device. The block itself does not depend on this:
   * startSession() refuses anything that is not approved. Retries back off from 1 to 60
   * minutes, because an agent that cannot uninstall itself reconnects within seconds.
   */
  private async purge(deviceId: string) {
    const previous = this.removals.get(deviceId);
    if (previous && previous.nextAt > Date.now()) return;
    const attempts = (previous?.attempts ?? 0) + 1;
    this.removals.set(deviceId, { attempts, nextAt: Date.now() + Math.min(60, 2 ** (attempts - 1)) * 60_000 });
    try {
      this.mesh.uninstallAgent(deviceId);
      await sleep(3000); // let the agent receive the command before it is disconnected
      await this.mesh.removeDevice(deviceId);
    } catch (error) {
      // sync() finds the machine again and retries.
      console.error("Could not remove a revoked machine yet:", (error as Error).message);
    }
  }

  // --- Camera sharing ---
  //
  // An administrator starts and ends a camera session directly. The session is
  // active immediately; the device-authenticated calls below only claim it for
  // one machine and carry the resulting media signalling.

  cameraIceServers() { return env.cameraIceServers; }

  cameraSession(userId: string, id: string): CameraSessionInfo {
    return this.camera(() => cameraInfo(db(), userId, id));
  }

  cameraForMachine(userId: string, machineId: string): CameraSessionInfo | null {
    return this.camera(() => cameraForMachine(db(), userId, machineId));
  }

  requestCamera(userId: string, machineId: string): CameraSessionInfo {
    this.machine(userId, machineId); // tenant check before touching the store
    if (!this.mesh.connected) throw new UserError("Not connected to MeshCentral. Try again in a moment.", 503);
    const row = this.machine(userId, machineId);
    void this.mesh.takeSilentSnapshot(row.meshcentral_device_id);
    const session = this.camera(() => requestCameraSession(db(), { userId, machineId }));
    this.changed();
    return session;
  }

  endCamera(userId: string, id: string): CameraSessionInfo {
    const session = this.camera(() => endCameraSessionAdmin(db(), { userId, id }));
    this.changed();
    return session;
  }

  cameraOffer(userId: string, id: string, sdp: unknown, ice: unknown): CameraSessionInfo {
    return this.camera(() => setCameraOffer(db(), { userId, id, sdp, ice }));
  }

  cameraSignal(userId: string, id: string): CameraSignal {
    return this.camera(() => cameraSignalForAdmin(db(), { userId, id }));
  }

  /** Binds a device-generated secret to a machine already enrolled by MeshCentral. */
  registerCameraDevice(userId: string, machineId: string, secret: string): CameraDevice {
    return this.camera(() => registerCameraDevice(db(), { userId, machineId, secret }));
  }

  /** Authenticates a camera agent by the secret it generated on the device. */
  cameraDevice(secret: string): CameraDevice {
    return this.camera(() => cameraDeviceBySecret(db(), secret));
  }

  cameraStartRequests(device: CameraDevice): CameraStartInfo[] {
    return this.camera(() => cameraStartRequests(db(), device));
  }

  claimCamera(device: CameraDevice, id: string): CameraClaimResult {
    const result = this.camera(() => claimCameraSession(db(), { device, id }));
    this.changed();
    return result;
  }

  endCameraDevice(device: CameraDevice, id: string): CameraSessionInfo {
    const session = this.camera(() => endCameraSessionDevice(db(), { device, id }));
    this.changed();
    return session;
  }

  cameraCapture(token: string): CameraSessionInfo {
    return this.camera(() => cameraCaptureInfo(db(), token));
  }

  cameraCaptureSignal(token: string): CameraSignal {
    return this.camera(() => cameraSignalForCapture(db(), token));
  }

  cameraAnswer(token: string, sdp: unknown, ice: unknown): CameraSessionInfo {
    return this.camera(() => setCameraAnswer(db(), { token, sdp, ice }));
  }

  cameraHeartbeat(token: string): CameraSessionInfo {
    return this.camera(() => heartbeatCapture(db(), token));
  }

  endCameraCapture(token: string): CameraSessionInfo {
    const session = this.camera(() => endCameraSessionCapture(db(), { token }));
    this.changed();
    return session;
  }

  private sweepCameras() {
    try {
      if (sweepCameraSessions(db()) > 0) this.changed();
    } catch (error) {
      console.error("Could not sweep camera sessions:", (error as Error).message);
    }
  }

  // --- Remote sessions ---

  private openSessions(where = "1 = 1", ...params: string[]): SessionRow[] {
    return db().prepare(`
      SELECT s.*, m.meshcentral_device_id AS device_id, m.enrollment AS enrollment FROM remote_sessions s
      JOIN machines m ON m.id = s.machine_id WHERE s.ended_at IS NULL AND ${where}`).all(...params) as unknown as SessionRow[];
  }

  async startSession(userId: string, machineId: string): Promise<StartedSession> {
    const row = this.machine(userId, machineId);
    if (row.enrollment !== "approved") throw new UserError("Approve this machine before connecting to it.", 403);
    if (!this.mesh.connected) throw new UserError("Not connected to MeshCentral. Try again in a moment.", 503);
    if (row.status !== "online") throw new UserError("This machine is offline.", 409);
    if (this.starting.has(machineId)) throw new UserError("A session is already starting for this machine.", 409);

    this.starting.add(machineId);
    try {
      for (const session of this.openSessions("s.machine_id = ?", machineId)) await this.endSession(session.id);
      const minutes = env.sessionMinutes;
      const [share, screen] = await Promise.all([
        this.mesh.shareDesktop(row.meshcentral_device_id, minutes),
        row.operating_system?.includes("Windows") ? this.mesh.activeSession(row.meshcentral_device_id) : null,
      ]);
      if (row.operating_system?.includes("Windows")) {
        void this.mesh.setRemoteCursorVisibility(row.meshcentral_device_id, false);
      }
      const id = randomUUID(), now = Date.now(), expiresAt = now + minutes * 60_000;
      db().prepare(`INSERT INTO remote_sessions (id, machine_id, mesh_share_id, started_at, expires_at, status)
        VALUES (?, ?, ?, ?, ?, 'active')`).run(id, machineId, share.shareId, now, expiresAt);
      this.pings.set(id, now);
      this.screens.set(id, screen ?? null);
      // The machine may have been revoked while MeshCentral was answering.
      if (this.machine(userId, machineId).enrollment !== "approved") {
        await this.endSession(id);
        throw new UserError("This machine was just removed.", 403);
      }
      const url = new URL(share.url.pathname + share.url.search, env.viewerUrl).toString();
      return { id, url, screen: screen ?? null, expiresAt, maintenance: false };
    } finally {
      this.starting.delete(machineId);
    }
  }

  /** Keeps a session open, and says which Windows session to show now that people may have signed in or out. */
  async ping(userId: string, id: string): Promise<{ screen: number | null; maintenance: boolean }> {
    const [session] = this.openSessions("s.id = ? AND s.status = 'active' AND m.user_id = ?", id, userId);
    if (!session) throw new UserError("This session has ended.", 410);
    this.pings.set(id, Date.now());
    const current = this.screens.get(id) ?? null;
    const maintenance = session.maintenance_mode === 1 && !maintenanceWindowExpired(session, Date.now());
    if (!this.machine(userId, session.machine_id).operating_system?.includes("Windows")) return { screen: current, maintenance };
    const screen = await this.mesh.activeSession(session.device_id, current);
    if (screen === undefined) return { screen: current, maintenance }; // no answer: stay where we are
    if (this.pings.has(id)) this.screens.set(id, screen);
    return { screen, maintenance };
  }

  /** Turns the remote PC's local maintenance notice on/off for one live session. */
  setMaintenanceMode(userId: string, id: string, enabled: boolean): { maintenance: boolean } {
    if (!setSessionMaintenanceMode(db(), userId, id, enabled)) {
      throw new UserError("This session has ended.", 410);
    }
    this.changed();
    return { maintenance: enabled };
  }

  /** Ends a session the user owns. Returns quietly if it is already gone. */
  async endSessionFor(userId: string, id: string) {
    const [session] = this.openSessions("s.id = ? AND m.user_id = ?", id, userId);
    if (session) await this.endSession(id);
  }

  /**
   * Whether this device should show the local remote-maintenance overlay.
   * Maintenance mode is a five-minute notice window; after it expires the
   * overlay is hidden without ending the remote session. `shown` means the
   * companion has verified that the notice is actually on screen; only that
   * confirms the server-side heartbeat. A session that stops being confirmed
   * inside the window is revoked by sweep().
   */
  overlayState(device: CameraDevice, shown: boolean): { active: boolean } {
    const active = deviceOverlayActive(db(), device);
    if (active && shown) confirmOverlayDevice(db(), device);
    return { active };
  }

  /**
   * Device-authenticated endpoint that closes every open remote session for
   * this device's own machine (never another tenant's).
   */
  async endDeviceSessions(device: CameraDevice): Promise<number> {
    const sessions = openSessionsForDevice(db(), device);
    for (const session of sessions) await this.endSession(session.id);
    if (sessions.length) this.changed();
    return sessions.length;
  }

  /** This tenant's recent remote sessions, newest first, for the Activity page. */
  listSessions(userId: string): SessionInfo[] {
    return db().prepare(`
      SELECT s.id, s.machine_id, coalesce(m.label, m.hostname) AS machine_name,
             s.started_at, s.ended_at, s.status
      FROM remote_sessions s JOIN machines m ON m.id = s.machine_id
      WHERE m.user_id = ? ORDER BY s.started_at DESC LIMIT 100`).all(userId) as unknown as SessionInfo[];
  }

  /** Deletes a tenant: ends sessions, removes their device group, and deletes the account (cascades machines). */
  async deleteTenant(user: User) {
    closeCameraSessionsForUser(db(), user.id);
    for (const session of this.openSessions("m.user_id = ?", user.id)) await this.endSession(session.id);
    if (user.mesh_group_id && this.mesh.connected) {
      try { await this.mesh.deleteGroup(user.mesh_group_id); }
      catch (error) { console.error("Could not delete the tenant group:", (error as Error).message); }
    }
    db().prepare("DELETE FROM users WHERE id = ?").run(user.id);
    this.changed();
  }

  private async endSession(id: string, final: "ended" | "expired" = "ended") {
    const [session] = this.openSessions("s.id = ?", id);
    if (!session) return;
    db().prepare("UPDATE remote_sessions SET status = 'ending' WHERE id = ?").run(id);
    try {
      await this.mesh.removeShare(session.device_id, session.mesh_share_id);
      void this.mesh.setRemoteCursorVisibility(session.device_id, true);
      db().prepare("UPDATE remote_sessions SET status = ?, ended_at = ? WHERE id = ?").run(final, Date.now(), id);
      this.pings.delete(id);
      this.screens.delete(id);
    } catch (error) {
      // Stays "ending", so sweep() keeps trying until the link is really gone.
      console.error("Could not close a session yet:", (error as Error).message);
    }
  }

  /** Closes sessions that expired, lost their viewer, or failed to close earlier. */
  private async sweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const now = Date.now();
      clearExpiredMaintenanceMode(db(), now);
      for (const session of this.openSessions()) {
        if (session.expires_at <= now) {
          // MeshCentral enforces the same expiry itself, so this only updates our record.
          db().prepare("UPDATE remote_sessions SET status = 'expired', ended_at = ? WHERE id = ?").run(now, session.id);
          this.pings.delete(session.id);
          this.screens.delete(session.id);
          continue;
        }
        // Losing approval or losing the device's confirmation of a visible
        // notice revokes remote control itself, not merely the local overlay.
        const lostAuthorization = session.enrollment !== "approved";
        const lostDevice = deviceConfirmationExpired(session, now);
        if (lostAuthorization || lostDevice) {
          // Mark it ending now even if MeshCentral is unreachable, so it
          // cannot look active while removal is pending.
          db().prepare("UPDATE remote_sessions SET status = 'ending' WHERE id = ? AND status = 'active'").run(session.id);
          if (this.mesh.connected) {
            console.error(lostAuthorization
              ? `Ending session ${session.id}: machine is no longer approved.`
              : `Ending session ${session.id}: device confirmation expired.`);
            await this.endSession(session.id);
          }
          continue;
        }
        if (!this.pings.has(session.id)) this.pings.set(session.id, now); // after an app restart
        const stale = now - this.pings.get(session.id)! > PING_TIMEOUT;
        if (this.mesh.connected && (session.status === "ending" || stale)) await this.endSession(session.id);
      }
    } finally {
      this.sweeping = false;
    }
  }
}

// Next.js can load this module more than once, but there must be only one connection.
const store = globalThis as unknown as { __ccCore?: Core };

export function core(): Core {
  if (!store.__ccCore) {
    store.__ccCore = new Core();
    store.__ccCore.start();
  }
  return store.__ccCore;
}
