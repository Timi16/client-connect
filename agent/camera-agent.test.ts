import { test } from "node:test";
import assert from "node:assert/strict";
import { toMeshNodeId } from "./camera-agent.ts";

test("a MeshAgent hex node id becomes a MeshCentral node id", () => {
  assert.equal(
    toMeshNodeId("000102030405060708090a0b0c0d0e0f"),
    "node//AAECAwQFBgcICQoLDA0ODw",
  );
});

test("MeshCentral's base64 substitutions are applied", () => {
  const hex = "fbfdffbffefdfbfffbfdffbffefdfbfffbfdffbffefdfbfffbfdffbffefdfbff";
  assert.equal(
    toMeshNodeId(hex),
    "node//@$3$v$79@$$7$f@$$v37$$v9$7$@$fv$@$3$v$79@$8",
  );
});

test("hex output is accepted regardless of case and surrounding whitespace", () => {
  assert.equal(
    toMeshNodeId("  000102030405060708090A0B0C0D0E0F\r\n"),
    "node//AAECAwQFBgcICQoLDA0ODw",
  );
});

test("unexpected MeshAgent output is refused rather than guessed", () => {
  for (const value of ["", "not-hex", "abc", "zz".repeat(16), "0x00"]) {
    assert.throws(() => toMeshNodeId(value), /unexpected node id|unexpected/i);
  }
});
