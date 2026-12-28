import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { startFeesService } from "../src/service.js";

// v2.0.0 reads Magpie's local config files instead of the Manifold HTTP API,
// so every test builds a throwaway Magpie config directory and a throwaway
// hidden-models file: the developer's real ~/.config/magpie is never touched.
function makeMagpie({ catalog, state = {}, hidden = [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-magpie-"));
  const catalogFile = path.join(dir, "plugin-providers.json");
  const stateFile = path.join(dir, "providers.json");
  const hiddenFilePath = path.join(dir, "hidden.json");
  fs.writeFileSync(catalogFile, JSON.stringify(catalog), "utf8");
  fs.writeFileSync(stateFile, JSON.stringify(state), "utf8");
  fs.writeFileSync(hiddenFilePath, JSON.stringify({ models: hidden }), "utf8");
  return {
    dir,
    hiddenFile: hiddenFilePath,
    // The fixtures stand for a Magpie that is not running: no gateway to ask.
    options: { magpieDir: dir, hiddenFile: hiddenFilePath, gateway: false },
    readHidden: () => JSON.parse(fs.readFileSync(hiddenFilePath, "utf8")).models,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const demoCatalog = [
  {
    id: "demo",
    name: "Demo Channel",
    accounts: [{ id: "a" }],
    signedIn: true,
    models: [
      { id: "m1", rate: 1, context: 128000, output: 8192 },
      { id: "m2", rate: 2, context: 64000, output: 4096, image: true, reasoning: true },
    ],
  },
];

const demoState = {
  groups: [{ id: "demoPool", name: "演示池", members: ["demo/m1", "demo/m2#variant", "auto"] }],
  providers: [{ id: "demo", models: ["m1", "m2"] }],
};

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

test("service protects APIs and persists hidden models to the hidden file", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "test-key", intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  try {
    const health = await fetch(`${origin}/_health`).then((response) => response.json());
    assert.equal(health.ok, true);
    assert.equal(health.plugin, "model-pricing");

    await assert.rejects(() => startFeesService({ ...magpie.options, port: service.port, pageKey: "other-key", intervalMs: 10000 }), { code: "EADDRINUSE" });

    const denied = await fetch(`${origin}/api/data`);
    assert.equal(denied.status, 401);

    const before = await fetch(`${origin}/api/data`, { headers: { "x-magpie-key": "test-key" } }).then((response) => response.json());
    assert.equal(before.meta.source, "magpie");
    assert.equal(before.meta.channelCount, 1);
    assert.equal(before.meta.modelCount, 2);
    assert.equal(before.meta.poolCount, 1);
    assert.equal(before.channels[0].accountCount, 1);
    assert.equal(before.channels[0].signedIn, true);
    // Sorted by rate: the cheaper model lands first.
    assert.deepEqual(before.channels[0].models.map((model) => model.model), ["m1", "m2"]);
    assert.equal(before.channels[0].models[0].hidden, false);
    assert.equal(before.channels[0].models[0].contextWindow, 128000);
    assert.equal(before.channels[0].models[1].supportsImages, true);
    assert.deepEqual(before.channels[0].models[0].routePools.map((pool) => pool.name), ["demoPool"]);
    assert.equal(before.groupLabels.demoPool, "演示池");

    const headers = { "x-magpie-key": "test-key", "content-type": "application/json", origin };
    const [save1, save2] = await Promise.all([
      fetch(`${origin}/api/models/hide`, {
        method: "POST",
        headers,
        body: JSON.stringify({ channel: "demo", model: "m1", hidden: true }),
      }),
      fetch(`${origin}/api/models/hide`, {
        method: "POST",
        headers,
        body: JSON.stringify({ channel: "demo", model: "m2", hidden: true }),
      }),
    ]);
    assert.equal(save1.status, 200);
    assert.equal(save2.status, 200);
    const written = magpie.readHidden();
    assert.deepEqual(written, ["demo/m1", "demo/m2"]);
    const after = await fetch(`${origin}/api/data`, { headers: { "x-magpie-key": "test-key" } }).then((response) => response.json());
    assert.equal(after.meta.hiddenCount, 2);
    assert.deepEqual(after.channels[0].models.map((model) => model.hidden), [true, true]);

    const restore = await fetch(`${origin}/api/models/hide`, {
      method: "POST",
      headers,
      body: JSON.stringify({ channel: "demo", model: "m1", hidden: false }),
    });
    assert.equal(restore.status, 200);
    assert.deepEqual(magpie.readHidden(), ["demo/m2"]);
    assert.equal((await restore.json()).meta.hiddenCount, 1);

    const invalid = await fetch(`${origin}/api/models/hide`, {
      method: "POST",
      headers,
      body: JSON.stringify({ channel: "demo", hidden: true }),
    });
    assert.equal(invalid.status, 400);

    const evil = await fetch(`${origin}/api/data`, { headers: { "x-magpie-key": "test-key", origin: "http://evil.example" } });
    assert.equal(evil.status, 403);

    await assert.rejects(() => startFeesService({ ...magpie.options, port: service.port, pageKey: "takeover-key", intervalMs: 10000 }), { code: "EADDRINUSE" });
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("a model id written in another case is still restored once", async () => {
  const upper = [
    {
      id: "zcode",
      name: "ZCode",
      signedIn: true,
      models: [
        { id: "GLM-5.2", name: "GLM-5.2", rate: 0, context: 200000, output: 128000 },
        { id: "GLM-5.4", name: "GLM-5.4", rate: 0, context: 500000, output: 128000 },
      ],
    },
  ];
  const magpie = makeMagpie({ catalog: upper, state: { providers: [{ id: "zcode", models: [] }] } });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "case-key", intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  const headers = { "x-magpie-key": "case-key", "content-type": "application/json", origin };
  try {
    const hide = await fetch(`${origin}/api/models/hide`, {
      method: "POST",
      headers,
      body: JSON.stringify({ channel: "zcode", model: "GLM-5.2", hidden: true }),
    });
    assert.equal(hide.status, 200);
    assert.deepEqual(magpie.readHidden(), ["zcode/GLM-5.2"]);
    assert.equal((await hide.json()).channels[0].models.find((model) => model.model === "GLM-5.2").hidden, true);

    // Restoring with a different spelling must clear the old entry rather than
    // appending a second one, otherwise the model keeps a hidden entry forever.
    const restore = await fetch(`${origin}/api/models/hide`, {
      method: "POST",
      headers,
      body: JSON.stringify({ channel: "zcode", model: "glm-5.2", hidden: false }),
    });
    assert.equal(restore.status, 200);
    assert.deepEqual(magpie.readHidden(), []);
    assert.equal((await restore.json()).meta.hiddenCount, 0);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("service still listens when the Magpie config is unreadable, and reports the reason", async () => {
  const missing = path.join(os.tmpdir(), "model-pricing-missing-magpie", String(Date.now()));
  const hiddenFile = path.join(missing, "hidden.json");
  const startedAt = Date.now();
  const service = await startFeesService({ magpieDir: missing, hiddenFile, port: 0, pageKey: "stale-key", intervalMs: 10000 });
  try {
    assert.ok(Date.now() - startedAt < 1000, "service should listen without waiting for the Magpie config");
    const health = await fetch(`http://127.0.0.1:${service.port}/_health`);
    assert.equal(health.status, 200);
    const data = await service.getData();
    assert.equal(data.meta.stale, true);
    assert.equal(data.meta.modelCount, 0);
    assert.match(data.meta.staleReason, /Magpie 模型目录不可读/);
    const overHttp = await fetch(`http://127.0.0.1:${service.port}/api/data`, {
      headers: { "x-magpie-key": "stale-key" },
    }).then((response) => response.json());
    assert.equal(overHttp.error, true);
    assert.equal(overHttp.meta.stale, true);
  } finally {
    await service.close();
  }
});

test("a second service cannot adopt the host-owned port", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const first = await startFeesService({ ...magpie.options, port: 0, pageKey: "first-key", intervalMs: 10000 });
  try {
    await assert.rejects(() => startFeesService({ ...magpie.options, port: first.port, pageKey: "second-key", intervalMs: 10000 }), { code: "EADDRINUSE" });
    const health = await fetch(`http://127.0.0.1:${first.port}/_health`).then((response) => response.json());
    assert.equal(health.ready, true);
    assert.equal(health.process, undefined);
  } finally {
    await first.close();
    magpie.cleanup();
  }
});
test("answers the sandboxed page's cross-origin fetch and preflight", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "cors-key", intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  try {
    // The page in magpie's frame is sandboxed to allow-scripts: its origin is
    // "null", so the browser asks first (preflight) and reads only with
    // Access-Control-Allow-Origin back.
    const preflight = await fetch(`${origin}/api/data`, {
      method: "OPTIONS",
      headers: {
        origin: "null",
        "access-control-request-method": "GET",
        "access-control-request-headers": "x-magpie-key",
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "null");
    assert.match(preflight.headers.get("access-control-allow-headers"), /x-magpie-key/i);
    assert.match(preflight.headers.get("access-control-allow-methods"), /GET/);

    const data = await fetch(`${origin}/api/data`, {
      headers: { origin: "null", "x-magpie-key": "cors-key" },
    });
    assert.equal(data.status, 200);
    assert.equal(data.headers.get("access-control-allow-origin"), "null");

    const page = await fetch(`${origin}/app.html`, { headers: { origin: "null" } });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("access-control-allow-origin"), null,
      "static HTML contains the page key and must not be exposed through CORS");
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("page keys are per service instance when no key is supplied", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const first = await startFeesService({ ...magpie.options, port: 0, intervalMs: 10000 });
  const second = await startFeesService({ ...magpie.options, port: 0, intervalMs: 10000 });
  try {
    assert.notEqual(first.key, second.key);
    const denied = await fetch(`http://127.0.0.1:${second.port}/api/data`, { headers: { "x-magpie-key": first.key } });
    assert.equal(denied.status, 401);
  } finally {
    await first.close();
    await second.close();
    magpie.cleanup();
  }
});
