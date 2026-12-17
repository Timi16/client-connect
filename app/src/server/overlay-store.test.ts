import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA } from "./schema.ts";
import { registerCameraDevice } from "./camera-store.ts";
import {
  DEVICE_CONFIRM_TIMEOUT_MS,
  MAINTENANCE_WINDOW_MS,
  clearExpiredMaintenanceMode,
  confirmOverlayDevice,
  deviceConfirmationExpired,
  maintenanceWindowExpired,
  openSessionsForDevice,
  overlayActive,
  setMaintenanceMode,
} from "./overlay-store.ts";

const START = 1_700_000_000_000;
const SECRET = "a".repeat(64);

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  const user = db.prepare(`INSERT INTO users (id,email,name,password_hash,install_token,email_verified,created_at)
    VALUES (?,?,?,?,?,?,?)`);
  user.run("u1", "one@example.com", "One", "x", "install-one", 1, START);
  user.run("u2", "two@example.com", "Two", "x", "install-two", 1, START);

  const machine = db.prepare(`INSERT INTO machines
    (id,user_id,hostname,label,operating_system,status,enrollment,meshcentral_device_id,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  machine.run("m1", "u1", "PC-ONE", null, "Windows 11", "online", "approved", "node//one", START);
  machine.run("m2", "u2", "PC-TWO", null, "Windows 11", "online", "approved", "node//two", START);
  machine.run("m3", "u1", "PC-PENDING", null, "Windows 11", "online", "pending", "node//three", START);

  const one = registerCameraDevice(db, { userId: "u1", machineId: "m1", secret: SECRET, now: START });
  return { db, one };
}

function addRemoteSession(db: DatabaseSync, id: string, machineId: string, overrides: {
  startedAt?: number; expiresAt?: number; endedAt?: number | null; status?: string;
  deviceConfirmedAt?: number | null; maintenanceMode?: number; maintenanceStartedAt?: number | null;
} = {}) {
  db.prepare(`INSERT INTO remote_sessions
    (id, machine_id, mesh_share_id, started_at, expires_at, ended_at, status, device_confirmed_at,
     maintenance_mode, maintenance_started_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    id,
    machineId,
    `share-${id}`,
    overrides.startedAt ?? START,
    overrides.expiresAt ?? START + 60_000,
    overrides.endedAt ?? null,
    overrides.status ?? "active",
    overrides.deviceConfirmedAt ?? null,
    overrides.maintenanceMode ?? 0,
    overrides.maintenanceStartedAt ?? null,
  );
}

function confirmedAt(db: DatabaseSync, id: string): number | null {
  const row = db.prepare("SELECT device_confirmed_at FROM remote_sessions WHERE id = ?").get(id) as
    { device_confirmed_at: number | null } | undefined;
  return row?.device_confirmed_at ?? null;
}

function maintenanceState(db: DatabaseSync, id: string): { maintenance_mode: number; maintenance_started_at: number | null } | undefined {
  return db.prepare("SELECT maintenance_mode, maintenance_started_at FROM remote_sessions WHERE id = ?").get(id) as
    { maintenance_mode: number; maintenance_started_at: number | null } | undefined;
}

test("overlay is inactive with no remote session", () => {
  const { db, one } = setup();
  assert.equal(overlayActive(db, one, START), false);
  assert.deepEqual(openSessionsForDevice(db, one), []);
});

test("overlay is inactive until the operator turns maintenance mode on", () => {
  const { db, one } = setup();
  addRemoteSession(db, "s1", "m1");
  assert.equal(overlayActive(db, one, START + 1000), false);

  addRemoteSession(db, "s2", "m1", { maintenanceMode: 1 });
  assert.equal(overlayActive(db, one, START + 1000), true);
});

test("overlay ignores ended and ending sessions", () => {
  const { db, one } = setup();
  addRemoteSession(db, "ended", "m1", { status: "ended", endedAt: START + 10, maintenanceMode: 1 });
  addRemoteSession(db, "ending-but-open", "m1", { status: "ending", maintenanceMode: 1 });
  assert.equal(overlayActive(db, one, START + 1000), false);

  // The ending row is still open so a device End request can retry closing it.
  assert.deepEqual(openSessionsForDevice(db, one).map((s) => s.id), ["ending-but-open"]);
});

test("overlay ignores expired sessions, including active rows past expiry", () => {
  const { db, one } = setup();
  addRemoteSession(db, "expired", "m1", { status: "expired", expiresAt: START - 1, endedAt: START - 1, maintenanceMode: 1 });
  assert.equal(overlayActive(db, one, START), false);

  const { db: db2, one: one2 } = setup();
  addRemoteSession(db2, "too-late", "m1", { status: "active", expiresAt: START - 1, maintenanceMode: 1 });
  assert.equal(overlayActive(db2, one2, START), false);
});

test("overlay is inactive for a pending or revoked machine and never crosses tenants", () => {
  const { db, one } = setup();
  addRemoteSession(db, "s1", "m1", { maintenanceMode: 1 });
  // Another tenant's device cannot see m1's session.
  const two = registerCameraDevice(db, { userId: "u2", machineId: "m2", secret: "b".repeat(64), now: START });
  assert.equal(overlayActive(db, two, START), false);
  assert.deepEqual(openSessionsForDevice(db, two), []);

  db.prepare("UPDATE machines SET enrollment = 'pending' WHERE id = 'm1'").run();
  assert.equal(overlayActive(db, one, START), false);

  db.prepare("UPDATE machines SET enrollment = 'revoked' WHERE id = 'm1'").run();
  assert.equal(overlayActive(db, one, START), false);

  db.prepare("UPDATE machines SET enrollment = 'approved' WHERE id = 'm1'").run();
  assert.equal(overlayActive(db, one, START), true);
});

test("openSessionsForDevice lists only open sessions for this machine and tenant", () => {
  const { db, one } = setup();
  addRemoteSession(db, "s1", "m1");
  addRemoteSession(db, "s2", "m1");
  addRemoteSession(db, "closed", "m1", { status: "ended", endedAt: START + 1 });
  addRemoteSession(db, "other", "m2");
  assert.deepEqual(openSessionsForDevice(db, one).map((s) => s.id), ["s1", "s2"]);
});

test("confirmOverlayDevice records a heartbeat only for approved live maintenance sessions of this device", () => {
  const { db, one } = setup();
  addRemoteSession(db, "live", "m1", { maintenanceMode: 1 });
  addRemoteSession(db, "off", "m1", { maintenanceMode: 0 });
  addRemoteSession(db, "ending", "m1", { status: "ending", maintenanceMode: 1 });
  addRemoteSession(db, "ended", "m1", { status: "ended", endedAt: START + 1, maintenanceMode: 1 });
  addRemoteSession(db, "expired", "m1", { expiresAt: START - 1, maintenanceMode: 1 });
  addRemoteSession(db, "other-tenant", "m2", { maintenanceMode: 1 });
  const two = registerCameraDevice(db, { userId: "u2", machineId: "m2", secret: "b".repeat(64), now: START });

  const now = START + 5_000;
  assert.equal(confirmOverlayDevice(db, one, now), 1);
  assert.equal(confirmedAt(db, "live"), now);
  assert.equal(confirmedAt(db, "off"), null);
  assert.equal(confirmedAt(db, "ending"), null);
  assert.equal(confirmedAt(db, "ended"), null);
  assert.equal(confirmedAt(db, "expired"), null);
  assert.equal(confirmedAt(db, "other-tenant"), null);

  // A pending/revoked machine cannot refresh a stale heartbeat.
  db.prepare("UPDATE machines SET enrollment = 'pending' WHERE id = 'm1'").run();
  assert.equal(confirmOverlayDevice(db, one, now + 2_000), 0);
  assert.equal(confirmedAt(db, "live"), now);

  // The other tenant's device can only confirm its own machine.
  assert.equal(confirmOverlayDevice(db, two, now + 3_000), 1);
  assert.equal(confirmedAt(db, "other-tenant"), now + 3_000);
  assert.equal(confirmedAt(db, "live"), now);
});

test("device confirmation is required in maintenance mode and expires from the last confirmation or start", () => {
  assert.equal(deviceConfirmationExpired({ started_at: START, device_confirmed_at: null, maintenance_mode: 0 }, START + 1_000_000), false);

  assert.equal(deviceConfirmationExpired({ started_at: START, device_confirmed_at: null, maintenance_mode: 1 }, START + DEVICE_CONFIRM_TIMEOUT_MS), false);
  assert.equal(deviceConfirmationExpired({ started_at: START, device_confirmed_at: null, maintenance_mode: 1 }, START + DEVICE_CONFIRM_TIMEOUT_MS + 1), true);

  const enabled = { started_at: START - 100_000, maintenance_started_at: START, maintenance_mode: 1 };
  assert.equal(deviceConfirmationExpired(enabled, START + DEVICE_CONFIRM_TIMEOUT_MS), false);
  assert.equal(deviceConfirmationExpired(enabled, START + DEVICE_CONFIRM_TIMEOUT_MS + 1), true);

  const confirmed = { started_at: START, device_confirmed_at: START + 10_000, maintenance_mode: 1 };
  assert.equal(deviceConfirmationExpired(confirmed, START + 10_000 + DEVICE_CONFIRM_TIMEOUT_MS), false);
  assert.equal(deviceConfirmationExpired(confirmed, START + 10_000 + DEVICE_CONFIRM_TIMEOUT_MS + 1), true);
});

test("maintenance notice is a five-minute window and then lets the session continue", () => {
  const { db, one } = setup();
  const enabledAt = START + 10_000;
  addRemoteSession(db, "s1", "m1", {
    expiresAt: START + 30 * 60_000,
    maintenanceMode: 1,
    maintenanceStartedAt: enabledAt,
  });

  assert.equal(overlayActive(db, one, enabledAt), true);
  assert.equal(overlayActive(db, one, enabledAt + MAINTENANCE_WINDOW_MS - 1), true);
  assert.equal(maintenanceWindowExpired({ started_at: START, maintenance_started_at: enabledAt }, enabledAt + MAINTENANCE_WINDOW_MS - 1), false);

  // At five minutes the notice is no longer active, but the session must not
  // be ended for missing confirmation after the window is over.
  const afterWindow = enabledAt + MAINTENANCE_WINDOW_MS;
  assert.equal(overlayActive(db, one, afterWindow), false);
  assert.equal(maintenanceWindowExpired({ started_at: START, maintenance_started_at: enabledAt }, afterWindow), true);
  assert.equal(deviceConfirmationExpired({
    started_at: START,
    device_confirmed_at: null,
    maintenance_mode: 1,
    maintenance_started_at: enabledAt,
  }, afterWindow + DEVICE_CONFIRM_TIMEOUT_MS + 1), false);

  // A late confirmation cannot revive maintenance mode after the window.
  assert.equal(confirmOverlayDevice(db, one, afterWindow), 0);
  assert.equal(clearExpiredMaintenanceMode(db, afterWindow), 1);
  const cleared = maintenanceState(db, "s1");
  assert.equal(cleared?.maintenance_mode, 0);
  assert.equal(cleared?.maintenance_started_at, null);
  assert.equal(confirmedAt(db, "s1"), null);
});

test("setMaintenanceMode toggles only the owner's active session and resets the confirmation clock", () => {
  const { db } = setup();
  addRemoteSession(db, "s1", "m1", { deviceConfirmedAt: START + 500 });
  addRemoteSession(db, "ended", "m1", { status: "ended", endedAt: START + 1 });

  const now = START + 10_000;
  assert.equal(setMaintenanceMode(db, "u2", "s1", true, now), false);
  assert.equal(maintenanceState(db, "s1")?.maintenance_mode, 0);
  assert.equal(setMaintenanceMode(db, "u1", "ended", true, now), false);
  assert.equal(setMaintenanceMode(db, "u1", "s1", true, now), true);
  const on = maintenanceState(db, "s1");
  assert.equal(on?.maintenance_mode, 1);
  assert.equal(on?.maintenance_started_at, now);
  assert.equal(confirmedAt(db, "s1"), null);

  assert.equal(setMaintenanceMode(db, "u1", "s1", false, now + 1000), true);
  const off = maintenanceState(db, "s1");
  assert.equal(off?.maintenance_mode, 0);
  assert.equal(off?.maintenance_started_at, null);
  assert.equal(confirmedAt(db, "s1"), null);
});
