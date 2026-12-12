import test from "node:test";
import assert from "node:assert/strict";
import { clientOf } from "../src/identity.mjs";

for (const name of ["orca_desktop", "t3_code", "another-app-server-client"]) {
  test(`${name}: native Codex metadata identifies an app-server client`, () => {
    const headers = new Headers({ "user-agent": `${name}/0.174.0`, originator: name });
    const metadata = JSON.stringify({ session_id: "parent", thread_id: "child" });
    assert.equal(clientOf(headers, { client_metadata: { "x-codex-turn-metadata": metadata } }), "codex");
    assert.equal(clientOf(headers, { client_metadata: { "x-codex-window-id": "child:0" } }), "codex");
    headers.set("x-codex-turn-metadata", metadata);
    assert.equal(clientOf(headers), "codex");
  });
}

test("client detection preserves known clients and skips unrelated requests", () => {
  for (const [userAgent, expected] of [
    ["codex_cli_rs/0.174.0", "codex"],
    ["claude-cli/2.1.330", "claude"],
    ["claude-cli/2.1.330 (claude-desktop-3p)", "claude-desktop"],
    ["unrelated-client", ""],
    ["magpie-call-compact", ""],
  ]) {
    assert.equal(clientOf(new Headers({ "user-agent": userAgent })), expected);
  }
  assert.equal(clientOf(new Headers(), { client_metadata: { session_id: "ordinary-session" } }), "");
  assert.equal(clientOf(new Headers(), null), "");
});
