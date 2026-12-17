import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONFIRM_GRACE_MS,
  OVERLAY_READY_MAX_AGE_MS,
  confirmationExpired,
  readyTimestampFresh,
} from "./overlay-agent.ts";

test("the overlay stays up while the active session is recently confirmed", () => {
  assert.equal(confirmationExpired(1000, 1000 + CONFIRM_GRACE_MS), false);
  assert.equal(confirmationExpired(1000, 1000 + CONFIRM_GRACE_MS - 1), false);
});

test("the overlay hides once the active session cannot be confirmed in time", () => {
  assert.equal(confirmationExpired(1000, 1000 + CONFIRM_GRACE_MS + 1), true);
});

test("without a confirmed active session there is nothing to expire", () => {
  assert.equal(confirmationExpired(0, 10_000_000), false);
});

test("only a fresh verified-visible marker confirms the device heartbeat", () => {
  const now = 1_000_000;
  assert.equal(readyTimestampFresh(now, now), true);
  assert.equal(readyTimestampFresh(now - OVERLAY_READY_MAX_AGE_MS, now), true);
  assert.equal(readyTimestampFresh(now - OVERLAY_READY_MAX_AGE_MS - 1, now), false);
  assert.equal(readyTimestampFresh(now + 5_000, now), false);
  assert.equal(readyTimestampFresh(0, now), false);
  assert.equal(readyTimestampFresh(Number.NaN, now), false);
});
