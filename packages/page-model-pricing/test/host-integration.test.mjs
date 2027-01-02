import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import plugin from "../index.js";
import { magpieDir, hiddenFile } from "../src/magpie.js";
import { defaultSnapshotFile } from "../src/changes.js";

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test("host server binds the second-argument port and closes with the host", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-host-"));
  fs.writeFileSync(path.join(dir, "plugin-providers.json"), JSON.stringify([
    { id: "demo", name: "Demo", models: [{ id: "m1", name: "M1", rate: 0.5 }] },
  ]));
  fs.writeFileSync(path.join(dir, "providers.json"), JSON.stringify({ providers: [{ id: "demo", models: ["m1"] }], groups: [] }));
  const port = await reservePort();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = await plugin.server({ port: 1 }, { port, refreshMs: 10000, magpieDir: dir, hiddenFile: path.join(dir, "hidden.json"), gateway: false });
  try {
    assert.equal(result.port, port);
    assert.notEqual(port, 8793);
    const response = await fetch(`http://127.0.0.1:${port}/api/data`, { headers: { "x-magpie-key": "invalid" } });
    assert.equal(response.status, 401);
    const health = await fetch(`http://127.0.0.1:${port}/_health`).then((value) => value.json());
    assert.equal(health.ready, true);
    assert.equal(health.process, undefined);
  } finally {
    await result.close();
  }
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", resolve);
  });
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));

  const restarted = await plugin.server({}, { port, refreshMs: 10000, magpieDir: dir, hiddenFile: path.join(dir, "hidden.json"), gateway: false });
  try {
    let restartedHealth;
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        restartedHealth = await fetch(`http://127.0.0.1:${port}/_health`, { headers: { connection: "close" } }).then((value) => value.json());
        break;
      } catch (error) {
        if (attempt === 9) throw error;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    assert.equal(restartedHealth.ready, true);
    assert.equal(restartedHealth.process, undefined);
  } finally {
    await restarted.close();
  }
});

test("config resolution follows portable cwd, XDG and explicit overrides", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-config-")));
  const oldCwd = process.cwd();
  const oldXdg = process.env.XDG_CONFIG_HOME;
  const oldState = process.env.XDG_STATE_HOME;
  const oldOverride = process.env.MAGPIE_CONFIG_DIR;
  t.after(() => {
    process.chdir(oldCwd);
    if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = oldXdg;
    if (oldState === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = oldState;
    if (oldOverride === undefined) delete process.env.MAGPIE_CONFIG_DIR; else process.env.MAGPIE_CONFIG_DIR = oldOverride;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const portable = path.join(root, "portable");
  fs.mkdirSync(portable);
  fs.writeFileSync(path.join(portable, "providers.json"), "{}");
  process.chdir(portable);
  delete process.env.MAGPIE_CONFIG_DIR;
  delete process.env.XDG_CONFIG_HOME;
  assert.equal(magpieDir(), portable);

  process.chdir(oldCwd);
  process.env.XDG_CONFIG_HOME = path.join(root, "xdg");
  assert.equal(magpieDir(), path.join(root, "xdg", "magpie"));
  process.env.MAGPIE_CONFIG_DIR = path.join(root, "explicit");
  assert.equal(magpieDir(), path.join(root, "explicit"));

  process.env.XDG_STATE_HOME = path.join(root, "state");
  assert.equal(hiddenFile(), path.join(root, "state", "magpie-model-pricing", "hidden.json"));
  assert.equal(defaultSnapshotFile(), path.join(root, "state", "magpie-model-pricing", "model-snapshot.json"));
});

// magpie calls server() once a host, so a service that stops trying for its
// port stays unanswered until the next restart.
test("the service takes its port however long the host before it holds it", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-busy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const holder = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => holder.listen(0, "127.0.0.1", resolve));
  t.after(() => holder.close());
  const { port } = holder.address();
  const result = await plugin.server({}, { port, refreshMs: 10000, magpieDir: dir, hiddenFile: path.join(dir, "hidden.json"), gateway: false, portWaitMs: 50, retryMs: 10 });
  try {
    assert.equal(result.ok, false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await new Promise((resolve) => holder.close(resolve));
    let health;
    for (let attempt = 0; attempt < 200 && !health; attempt++) {
      health = await fetch(`http://127.0.0.1:${port}/_health`, { headers: { connection: "close" } }).then((value) => value.json()).catch(() => null);
      if (!health) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(health?.plugin, "model-pricing");
  } finally {
    await result.close();
  }
});

test("closed while its port is taken, the service never takes it", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-busy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const holder = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => holder.listen(0, "127.0.0.1", resolve));
  t.after(() => holder.close());
  const { port } = holder.address();
  const result = await plugin.server({}, { port, refreshMs: 10000, magpieDir: dir, hiddenFile: path.join(dir, "hidden.json"), gateway: false, portWaitMs: 50, retryMs: 10 });
  await result.close();
  await new Promise((resolve) => holder.close(resolve));
  await new Promise((resolve) => setTimeout(resolve, 100));
  await assert.rejects(fetch(`http://127.0.0.1:${port}/_health`));
});
