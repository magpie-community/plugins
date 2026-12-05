import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHosts } from "../lib/hosts.mjs";

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hosts-test-"));
}

function makeEnv(root, extra = {}) {
  return {
    MAGPIE_CONFIG_DIR: path.join(root, "magpie"),
    SKIN_DIR: path.join(root, "skin"),
    TOKENLENS_DIR: path.join(root, "dash"),
    NODE_EXE: "node",
    ...extra
  };
}

function fakeChild(pid) {
  return { pid, exitCode: null, signalCode: null, killed: false, on() {}, kill() {} };
}

test("resolves sibling dirs from env overrides and reports missing scripts", () => {
  const root = tempRoot();
  const env = makeEnv(root);
  const hosts = createHosts({ env, spawnImpl: () => fakeChild(1), killTreeImpl() {}, killMatchImpl() {} });
  const status = hosts.status();
  assert.equal(status.skin.dir, path.join(root, "skin"));
  assert.equal(status.dashboard.script, path.join(root, "dash", "standalone", "tokenlens-host.mjs"));
  assert.equal(status.skin.exists, false);
  assert.equal(status.dashboard.exists, false);
});

test("toggle on spawns the host and marks it running; toggle off kills the tree", () => {
  const root = tempRoot();
  const env = makeEnv(root);
  fs.mkdirSync(path.join(root, "skin"), { recursive: true });
  fs.writeFileSync(path.join(root, "skin", "skin-host.ps1"), "x");
  const spawned = [];
  const killed = [];
  const hosts = createHosts({
    env,
    spawnImpl: (exe, args) => { const c = fakeChild(1000 + spawned.length); spawned.push([exe, args]); return c; },
    killTreeImpl: (pid) => killed.push(pid),
    killMatchImpl: () => {}
  });

  let status = hosts.set("skin", true);
  assert.equal(spawned.length, 1);
  assert.match(spawned[0][0], /powershell/i);
  assert.equal(status.skin.running, true);
  assert.equal(status.skin.enabled, true);
  assert.equal(status.skin.pid, 1000);

  status = hosts.set("skin", false);
  assert.deepEqual(killed, [1000]);
  assert.equal(status.skin.running, false);
  assert.equal(status.skin.enabled, false);
});

test("enabling a host with a missing script throws and reverts the stored switch", () => {
  const root = tempRoot();
  const env = makeEnv(root);
  const hosts = createHosts({ env, spawnImpl: () => fakeChild(1), killTreeImpl() {}, killMatchImpl() {} });
  assert.throws(() => hosts.set("dashboard", true), /找不到 任务仪表盘 宿主脚本/);
  assert.equal(hosts.status().dashboard.enabled, false);
});

test("switch state persists and reconcile respawns a desired-on host, killing orphans first", () => {
  const root = tempRoot();
  const env = makeEnv(root);
  fs.mkdirSync(path.join(root, "dash", "standalone"), { recursive: true });
  fs.writeFileSync(path.join(root, "dash", "standalone", "tokenlens-host.mjs"), "x");

  const first = createHosts({ env, spawnImpl: () => fakeChild(7), killTreeImpl() {}, killMatchImpl() {} });
  first.set("dashboard", true);

  const patterns = [];
  const spawned = [];
  const second = createHosts({
    env,
    spawnImpl: () => { const c = fakeChild(2000 + spawned.length); spawned.push(1); return c; },
    killTreeImpl() {},
    killMatchImpl: (p) => patterns.push(p), unregisterTaskImpl: () => {}
  });
  const before = second.status();
  assert.equal(before.dashboard.enabled, true);
  assert.equal(before.dashboard.running, false);

  const after = second.reconcile();
  assert.deepEqual(patterns.sort(), ["skin-host[.]ps1", "tokenlens-host[.]mjs"]);
  assert.equal(after.dashboard.running, true);
  assert.equal(spawned.length, 1);
});

test("unknown host name is rejected", () => {
  const root = tempRoot();
  const hosts = createHosts({ env: makeEnv(root), spawnImpl: () => fakeChild(1), killTreeImpl() {}, killMatchImpl() {} });
  assert.throws(() => hosts.set("nope", true), /unknown host/);
});