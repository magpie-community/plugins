import { request } from "node:http";
import { createServer as createNetServer } from "node:net";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startServer } from "../lib/server.mjs";
import { acquireLock } from "../lib/collector.mjs";
import plugin from "../index.mjs";

test("loopback service protects every API and accepts authenticated sandbox requests", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "amp-service-"));
  let scanned = 0;
  const fake = {
    view: () => ({ phase: "idle" }),
    run: async () => {
      scanned++;
    },
    close: async () => {},
  };
  const s = await startServer({
    port: 0,
    dataDir: dir,
    configDir: dir,
    collector: fake,
  });
  t.after(async () => {
    await s.close();
    await rm(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${s.port}`;
  // Only a navigation reads the page that carries the token; Node's fetch
  // always says cors.
  const page = (mode) =>
    new Promise((resolve, reject) => {
      const req = request(
        base,
        { headers: { "sec-fetch-mode": mode } },
        (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () =>
            resolve({ status: res.statusCode, body, headers: res.headers }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });
  assert.equal((await page("cors")).status, 403);
  const root = await page("navigate");
  assert.equal(root.headers["access-control-allow-origin"], undefined);
  assert.ok(root.headers["content-security-policy"].endsWith(`frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`));
  const token = root.body.match(
    /name="service-token" content="([a-f0-9]+)"/,
  )[1];
  const denied = await fetch(base + "/api/status", {
    headers: { origin: "null", "x-amp-usage-token": "stale" },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("access-control-allow-origin"), "null");
  assert.equal(denied.headers.get("vary"), "Origin");
  assert.equal((await denied.json()).code, "reconnect");
  const staleRefresh = await fetch(base + "/api/refresh", {
    method: "POST",
    headers: {
      origin: "null",
      "x-amp-usage-token": "stale",
      "content-type": "application/json",
    },
    body: "{}",
  });
  assert.equal(staleRefresh.status, 403);
  assert.equal(staleRefresh.headers.get("access-control-allow-origin"), "null");
  assert.equal(scanned, 0);
  const foreign = await fetch(base + "/api/status", {
    headers: { "x-amp-usage-token": token, origin: "https://evil.test" },
  });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get("access-control-allow-origin"), null);
  const badHost = await new Promise((resolve, reject) => {
    const req = request(
      base + "/api/status",
      { headers: { "x-amp-usage-token": token, Host: "evil.test" } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(badHost, 403);
  const response = await fetch(base + "/api/refresh", {
    method: "POST",
    headers: {
      "x-amp-usage-token": token,
      origin: "null",
      "content-type": "application/json",
    },
    body: "{}",
  });
  assert.equal(response.status, 202);
  assert.equal(response.headers.get("access-control-allow-origin"), "null");
  assert.equal(scanned, 1);
  assert.equal(
    (
      await fetch(base + "/api/refresh", {
        method: "POST",
        headers: {
          "x-amp-usage-token": token,
          "content-type": "application/json",
        },
        body: "{",
      })
    ).status,
    400,
  );
  assert.equal((await fetch(base + "/unknown")).status, 404);
});

test("a page opened before the service restarts keeps working", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "amp-service-"));
  const fake = { view: () => ({ phase: "idle" }), close: async () => {} };
  const tokenOf = async (s) => {
    const html = await new Promise((resolve, reject) => {
      const req = request(
        `http://127.0.0.1:${s.port}/`,
        { headers: { "sec-fetch-mode": "navigate" } },
        (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve(body));
        },
      );
      req.on("error", reject);
      req.end();
    });
    return html.match(/name="service-token" content="([a-f0-9]+)"/)[1];
  };
  const first = await startServer({ port: 0, dataDir: dir, collector: fake });
  const token = await tokenOf(first);
  await first.close();
  const second = await startServer({ port: 0, dataDir: dir, collector: fake });
  t.after(async () => {
    await second.close();
    await rm(dir, { recursive: true, force: true });
  });
  const r = await fetch(`http://127.0.0.1:${second.port}/api/status`, {
    headers: { origin: "null", "x-amp-usage-token": token },
  });
  assert.equal(r.status, 200);
  assert.equal(await tokenOf(second), token);
});

// Every wait here is bounded in real time (Date.now, which the mock leaves
// alone) and ends with the test, and the after hook puts the real setTimeout
// back itself: bun's runner never restores a mock when a test times out or an
// after hook hangs, and every later file's timers in the same `bun test` then
// stop firing (plugins#1380).
test("a service whose lock is still held waits for it without blocking the host", { timeout: 60_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "amp-service-"));
  const port = await new Promise((resolve) => {
    const s = createNetServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
  let last = 0;
  const status = () =>
    new Promise((resolve) => {
      const req = request(`http://127.0.0.1:${port}/`, (res) => {
        res.resume();
        resolve((last = res.statusCode));
      });
      req.on("error", () => resolve((last = 0)));
      req.end();
    });
  let over = false;
  let kill, mocked = false;
  // acquireLock signals the PID in a lock it finds, so each signal is the
  // plugin finding the lock held.
  const checks = () =>
    kill?.mock.calls.filter((c) => c.arguments[0] === process.pid && c.arguments[1] === 0).length ?? 0;
  // Polls until ok(), ticking the mocked clock between polls when asked to: a
  // tick fires only a timer already set, so a retry whose wait is set after
  // one tick is fired by the next. Bun's HTTP client sets 5s socket timeouts
  // through the same mocked setTimeout, so the plugin's waits can't be told
  // apart by their length and counted.
  const until = async (what, ok, { tick = false, ms = 15_000, hook = false } = {}) => {
    const end = Date.now() + ms;
    while (!(await ok())) {
      if (over && !hook) throw new Error(`the test ended while waiting for ${what}`);
      if (Date.now() > end)
        throw new Error(`waited ${ms}ms for ${what} (last status ${last}, lock checks ${checks()})`);
      if (tick && mocked) t.mock.timers.tick(5_000);
      await new Promise((r) => setImmediate(r));
    }
  };
  // A retiring host's service, as Magpie's update restart leaves it.
  const release = await acquireLock(join(dir, "amp-usage"));
  t.after(async () => {
    over = true;
    try {
      release();
      // An invalid port fails at once, after closing the service it replaces.
      // A retry still waiting on the mocked clock is ticked on, so the old
      // service ends instead of holding this hook.
      let settled = null;
      plugin.server({ directory: dir }, { port: -1 }).then(
        () => (settled = { ok: true }),
        (e) => (settled = { error: e }),
      );
      await until("the old service to close", () => settled, { tick: true, ms: 10_000, hook: true });
      assert.match(String(settled.error), /Invalid service port/);
    } finally {
      t.mock.timers.reset();
      t.mock.restoreAll();
      await rm(dir, { recursive: true, force: true });
    }
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  mocked = true;
  const warned = t.mock.method(console, "warn", () => {});
  kill = t.mock.method(process, "kill");
  assert.deepEqual(await plugin.server({ directory: dir }, { port }), {});
  assert.equal(warned.mock.callCount(), 1);
  assert.equal(checks(), 1);
  assert.equal(await status(), 0);
  // the retry finds the lock still held and waits again
  await until("a retry", () => checks() >= 2, { tick: true });
  assert.equal(await status(), 0);
  release();
  await until("the service", async () => (await status()) === 200, { tick: true });
  assert.equal(warned.mock.callCount(), 1);
});
