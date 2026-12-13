import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAMERA_ICE_LIMIT,
  CameraError,
  adminEndBlocked,
  adminRequestBlocked,
  adminSignalBlocked,
  cleanIce,
  cleanSdp,
  deviceClaimBlocked,
  deviceSignalBlocked,
  isOpenCameraStatus,
} from "./camera.ts";

const machine = { id: "m", enrollment: "approved" as const, status: "online" as const };

test("camera requests require an approved, online machine", () => {
  assert.equal(adminRequestBlocked(machine), null);
  assert.match(adminRequestBlocked({ ...machine, enrollment: "pending" })!, /Approve/);
  assert.match(adminRequestBlocked({ ...machine, enrollment: "revoked" })!, /Approve/);
  assert.match(adminRequestBlocked({ ...machine, status: "offline" })!, /offline/);
  assert.match(adminRequestBlocked(null)!, /no longer exists/);
});

test("only a pending or active session can be ended", () => {
  assert.equal(adminEndBlocked("pending"), null);
  assert.equal(adminEndBlocked("active"), null);
  assert.match(adminEndBlocked("ended")!, /already ended/);
  assert.match(adminEndBlocked("denied")!, /already ended/);
});

test("administrators negotiate media as soon as they start an active session", () => {
  assert.equal(adminSignalBlocked("active"), null);
  assert.match(adminSignalBlocked("pending")!, /not active/);
  assert.match(adminSignalBlocked("expired")!, /not active/);
});

test("the device companion can claim only an active, unclaimed session", () => {
  assert.equal(deviceClaimBlocked("active", false), null);
  assert.match(deviceClaimBlocked("active", true)!, /already open/);
  assert.match(deviceClaimBlocked("pending", false)!, /not active/);
  assert.match(deviceClaimBlocked("ended", false)!, /not active/);
});

test("the device answers only once the session is active", () => {
  assert.equal(deviceSignalBlocked("active"), null);
  assert.match(deviceSignalBlocked("pending")!, /not active/);
  assert.match(deviceSignalBlocked("ended")!, /not active/);
});

test("open status helper is exact", () => {
  assert.equal(isOpenCameraStatus("pending"), true);
  assert.equal(isOpenCameraStatus("active"), true);
  assert.equal(isOpenCameraStatus("ended"), false);
  assert.equal(isOpenCameraStatus("denied"), false);
  assert.equal(isOpenCameraStatus("expired"), false);
});

test("SDP is opaque but bounded and must look like SDP", () => {
  assert.equal(cleanSdp("v=0\r\n"), "v=0\r\n");
  assert.throws(() => cleanSdp(""), (error: unknown) => error instanceof CameraError);
  assert.throws(() => cleanSdp("x".repeat(200_000)), (error: unknown) => error instanceof CameraError);
  assert.throws(() => cleanSdp(null), (error: unknown) => error instanceof CameraError);
});

test("ICE candidates are filtered, bounded, and not interpreted", () => {
  assert.deepEqual(cleanIce(["a", "b", 3, null]), ["a", "b"]);
  assert.deepEqual(cleanIce("nope"), []);
  assert.equal(cleanIce(Array.from({ length: 200 }, (_, i) => `${i}`)).length, CAMERA_ICE_LIMIT);
  assert.equal(cleanIce([`x`.repeat(5_000)])[0].length, 2048);
});
