import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA } from "./schema.ts";
import {
  CAMERA_ACTIVE_MS,
  CAMERA_STALE_MS,
  CameraError,
} from "../lib/camera.ts";
import {
  cameraCaptureInfo,
  cameraDeviceBySecret,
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
  registerCameraDevice,
  requestCameraSession,
  setCameraAnswer,
  setCameraOffer,
  sweepCameraSessions,
} from "./camera-store.ts";

const START = 1_700_000_000_000;
const SECRET = "a".repeat(64);
const OTHER_SECRET = "b".repeat(64);
const SDP = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";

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
  machine.run("m3", "u1", "PC-OFFLINE", null, "Windows 11", "offline", "approved", "node//three", START);
  machine.run("m4", "u1", "PC-PENDING", null, "Windows 11", "online", "pending", "node//four", START);

  const one = registerCameraDevice(db, { userId: "u1", machineId: "m1", secret: SECRET, now: START });
  return { db, one };
}

test("an administrator starts a session directly in the active state", () => {
  const { db } = setup();
  const session = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });
  assert.equal(session.status, "active");
  assert.equal(session.accepted_at, START);
  assert.ok(session.expires_at >= START + CAMERA_ACTIVE_MS);
  assert.equal(session.offer_ready, false);
  assert.equal(session.answer_ready, false);
  assert.equal(session.claimed, false);
});

test("an administrator can send media signalling as soon as the session starts", () => {
  const { db } = setup();
  const session = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });
  const offered = setCameraOffer(db, { userId: "u1", id: session.id, sdp: SDP, ice: [], now: START + 1 });
  assert.equal(offered.offer_ready, true);
});

test("the device companion claims a started session with no local approval", () => {
  const { db, one } = setup();
  const session = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });

  // The device credential is bound to m1. A credential for another machine cannot claim it.
  const other = registerCameraDevice(db, { userId: "u2", machineId: "m2", secret: OTHER_SECRET, now: START });
  assert.throws(
    () => claimCameraSession(db, { device: other, id: session.id, now: START + 1 }),
    (error: unknown) => error instanceof CameraError && error.status === 404,
  );

  assert.deepEqual(cameraStartRequests(db, one, START + 1).map((request) => request.id), [session.id]);
  const claimed = claimCameraSession(db, { device: one, id: session.id, now: START + 1 });
  assert.equal(claimed.session.status, "active");
  assert.equal(claimed.session.claimed, true);
  assert.ok(claimed.captureToken.length >= 32);
  assert.ok(claimed.session.expires_at >= START + CAMERA_ACTIVE_MS);
  assert.equal(cameraInfo(db, "u1", session.id, START + 1).status, "active");

  // The session now belongs to exactly one capture page and is not offered again.
  assert.deepEqual(cameraStartRequests(db, one, START + 2), []);
  assert.throws(
    () => claimCameraSession(db, { device: one, id: session.id, now: START + 2 }),
    (error: unknown) => error instanceof CameraError && error.status === 409,
  );
});

test("tenant isolation: another account cannot see, signal, or end the session", () => {
  const { db } = setup();
  const session = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });
  assert.throws(() => cameraInfo(db, "u2", session.id, START), (error: unknown) => error instanceof CameraError && error.status === 404);
  assert.throws(() => endCameraSessionAdmin(db, { userId: "u2", id: session.id, now: START }), (error: unknown) => error instanceof CameraError && error.status === 404);
  assert.throws(() => setCameraOffer(db, { userId: "u2", id: session.id, sdp: SDP, ice: [], now: START }), (error: unknown) => error instanceof CameraError && error.status === 404);
});

test("only approved, online machines can receive a camera session", () => {
  const { db } = setup();
  assert.throws(() => requestCameraSession(db, { userId: "u1", machineId: "m3", now: START }), (error: unknown) => error instanceof CameraError && error.status === 409);
  assert.throws(() => requestCameraSession(db, { userId: "u1", machineId: "m4", now: START }), (error: unknown) => error instanceof CameraError && error.status === 409);
});

test("one open camera session per machine; ending allows a new start", () => {
  const { db } = setup();
  const first = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });
  assert.throws(() => requestCameraSession(db, { userId: "u1", machineId: "m1", now: START + 1 }), (error: unknown) => error instanceof CameraError && error.status === 409);
  const ended = endCameraSessionAdmin(db, { userId: "u1", id: first.id, now: START + 2 });
  assert.equal(ended.status, "ended");
  const second = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START + 3 });
  assert.equal(second.status, "active");
});

test("an unclaimed started session expires and cannot be claimed later", () => {
  const { db, one } = setup();
  const session = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });
  const later = START + CAMERA_ACTIVE_MS + 1;
  assert.deepEqual(cameraStartRequests(db, one, later), []);
  assert.throws(
    () => claimCameraSession(db, { device: one, id: session.id, now: later }),
    (error: unknown) => error instanceof CameraError && error.status === 410,
  );
  assert.equal(cameraInfo(db, "u1", session.id, later).status, "expired");
});

test("offer, answer, live signal, and immediate termination", () => {
  const { db, one } = setup();
  const requested = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });
  const { captureToken } = claimCameraSession(db, { device: one, id: requested.id, now: START + 1 });

  const offered = setCameraOffer(db, { userId: "u1", id: requested.id, sdp: SDP, ice: ["candidate:1 1 udp 1 127.0.0.1 5000 typ host"], now: START + 2 });
  assert.equal(offered.offer_ready, true);

  const deviceSignal = cameraSignalForCapture(db, captureToken, START + 3);
  assert.equal(deviceSignal.status, "active");
  assert.equal(deviceSignal.sdp, SDP);

  setCameraAnswer(db, { token: captureToken, sdp: SDP, ice: [], now: START + 4 });
  const adminSignal = cameraSignalForAdmin(db, { userId: "u1", id: requested.id, now: START + 5 });
  assert.equal(adminSignal.sdp, SDP);

  const ended = endCameraSessionCapture(db, { token: captureToken, now: START + 6 });
  assert.equal(ended.status, "ended");
  assert.equal(ended.end_reason, "device");
  assert.throws(() => cameraCaptureInfo(db, captureToken, START + 7), (error: unknown) => error instanceof CameraError && error.status === 410);
  assert.throws(() => cameraSignalForAdmin(db, { userId: "u1", id: requested.id, now: START + 7 }), (error: unknown) => error instanceof CameraError && error.status === 410);
});

test("a capture token is scoped to its own session", () => {
  const { db, one } = setup();
  const first = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });
  const { captureToken } = claimCameraSession(db, { device: one, id: first.id, now: START + 1 });

  assert.throws(() => cameraCaptureInfo(db, "not-a-real-token-but-long-enough-1234567890", START + 2), (error: unknown) => error instanceof CameraError && error.status === 404);
  // A token for a second session cannot be used before that session exists.
  assert.throws(() => cameraCaptureInfo(db, captureToken + "x", START + 2), (error: unknown) => error instanceof CameraError && error.status === 404);
});

test("the device agent secret is bound to one machine", () => {
  const { db } = setup();
  assert.equal(cameraDeviceBySecret(db, SECRET, START).machine_id, "m1");
  assert.throws(() => cameraDeviceBySecret(db, "c".repeat(64), START), (error: unknown) => error instanceof CameraError && error.status === 401);
});

test("stale live sessions are closed, and active sessions have a hard expiry", () => {
  const { db, one } = setup();
  const first = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });
  claimCameraSession(db, { device: one, id: first.id, now: START + 1 });
  assert.equal(sweepCameraSessions(db, START + CAMERA_STALE_MS + 2), 1);
  assert.equal(cameraInfo(db, "u1", first.id, START + CAMERA_STALE_MS + 2).status, "ended");

  const second = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START + 1_000 });
  claimCameraSession(db, { device: one, id: second.id, now: START + 1_001 });
  assert.equal(sweepCameraSessions(db, START + 1_001 + CAMERA_ACTIVE_MS + 1) >= 1, true);
  assert.equal(cameraInfo(db, "u1", second.id, START + 1_001 + CAMERA_ACTIVE_MS + 1).status, "expired");
});

test("revoking a machine or deleting an account closes camera sessions", () => {
  const { db } = setup();
  const first = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });
  assert.equal(closeCameraSessionsForMachine(db, "m1", START + 1), 1);
  assert.equal(cameraInfo(db, "u1", first.id, START + 1).status, "ended");

  const second = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START + 2 });
  assert.equal(closeCameraSessionsForUser(db, "u1", START + 3), 1);
  assert.equal(cameraInfo(db, "u1", second.id, START + 3).status, "ended");
});

test("the device can end an active session, and it cannot be ended twice", () => {
  const { db, one } = setup();
  const session = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });
  claimCameraSession(db, { device: one, id: session.id, now: START + 1 });
  assert.equal(endCameraSessionDevice(db, { device: one, id: session.id, now: START + 2 }).status, "ended");
  assert.throws(() => endCameraSessionDevice(db, { device: one, id: session.id, now: START + 3 }), (error: unknown) => error instanceof CameraError && error.status === 409);
});

test("malformed SDP and oversized ICE input are rejected or bounded", () => {
  const { db, one } = setup();
  const session = requestCameraSession(db, { userId: "u1", machineId: "m1", now: START });
  claimCameraSession(db, { device: one, id: session.id, now: START + 1 });
  assert.throws(() => setCameraOffer(db, { userId: "u1", id: session.id, sdp: "not sdp", ice: [], now: START + 2 }), (error: unknown) => error instanceof CameraError);
  const offered = setCameraOffer(db, {
    userId: "u1", id: session.id, sdp: SDP,
    ice: Array.from({ length: 200 }, (_, i) => `${i}`),
    now: START + 2,
  });
  assert.equal(offered.offer_ready, true);
});
