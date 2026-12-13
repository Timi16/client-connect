import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CURSOR_PREF_KEY,
  cursorMessage,
  meshOrigin,
  loadCursorPref,
  saveCursorPref,
  effectiveHide,
  acceptCursorMessage,
  type PrefStore,
  type IncomingMessage,
} from "./cursor.ts";

function fakeStore(initial: Record<string, string> = {}): PrefStore & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = v; },
  };
}

test("cursorMessage has the fixed, verifiable shape the viewer listens for", () => {
  assert.deepEqual(cursorMessage(true), { source: "client-connect", type: "cursor", hide: true });
  assert.deepEqual(cursorMessage(false), { source: "client-connect", type: "cursor", hide: false });
});

test("meshOrigin is the viewer host only (no path), for a safe postMessage target", () => {
  assert.equal(meshOrigin("https://mesh.example.com/sharing?c=abc#tsid=2"), "https://mesh.example.com");
  assert.equal(meshOrigin("https://mesh.example.com:8443/x"), "https://mesh.example.com:8443");
});

test("enabling the toggle persists it and it survives a reload", () => {
  const store = fakeStore();
  assert.equal(loadCursorPref(store), false); // default: cursor shown
  saveCursorPref(store, true);
  assert.equal(store.data[CURSOR_PREF_KEY], "1");
  assert.equal(loadCursorPref(store), true);
});

test("disabling the toggle persists it", () => {
  const store = fakeStore({ [CURSOR_PREF_KEY]: "1" });
  assert.equal(loadCursorPref(store), true);
  saveCursorPref(store, false);
  assert.equal(store.data[CURSOR_PREF_KEY], "0");
  assert.equal(loadCursorPref(store), false);
});

test("preference helpers never throw when storage is unavailable", () => {
  const broken: PrefStore = {
    getItem() { throw new Error("blocked"); },
    setItem() { throw new Error("blocked"); },
  };
  assert.equal(loadCursorPref(broken), false);
  assert.doesNotThrow(() => saveCursorPref(broken, true));
  assert.equal(loadCursorPref(null), false);
});

test("restore: the cursor hides only while turned on AND the viewer is focused", () => {
  assert.equal(effectiveHide(true, true), true);   // enabled + focused -> hidden
  assert.equal(effectiveHide(false, true), false);  // disabled -> shown
  assert.equal(effectiveHide(true, false), false);  // blurred / left the viewer -> restored
  assert.equal(effectiveHide(false, false), false);
});

const good: IncomingMessage = {
  framed: true,
  fromParent: true,
  origin: "https://connect.example.com",
  data: cursorMessage(true),
};

test("accept rule: a well-formed message from the embedding parent is accepted", () => {
  assert.equal(acceptCursorMessage(good), true);
});

test("accept rule: rejects messages that are not from the embedding parent", () => {
  assert.equal(acceptCursorMessage({ ...good, fromParent: false }), false); // another window
  assert.equal(acceptCursorMessage({ ...good, framed: false }), false);     // not embedded at all
});

test("accept rule: rejects opaque or non-http origins (strict origin check)", () => {
  assert.equal(acceptCursorMessage({ ...good, origin: "null" }), false);    // opaque (sandbox/file)
  assert.equal(acceptCursorMessage({ ...good, origin: null }), false);
  assert.equal(acceptCursorMessage({ ...good, origin: "https://connect.example.com/x" }), false); // origin only, no path
  assert.equal(acceptCursorMessage({ ...good, origin: "ftp://x" }), false);
});

test("accept rule: rejects foreign or malformed payloads", () => {
  assert.equal(acceptCursorMessage({ ...good, data: { source: "someone-else", type: "cursor", hide: true } }), false);
  assert.equal(acceptCursorMessage({ ...good, data: { source: "client-connect", type: "keys", hide: true } }), false);
  assert.equal(acceptCursorMessage({ ...good, data: { source: "client-connect", type: "cursor", hide: "yes" } }), false);
  assert.equal(acceptCursorMessage({ ...good, data: null }), false);
});
