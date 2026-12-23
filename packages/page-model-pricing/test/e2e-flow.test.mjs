import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { startFeesService, probeExistingService, SERVICE_BUILD } from "../src/service.js";

const PROJECT_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PACKAGE_VERSION = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8")).version;

const CATALOG = [
  {
    id: "demo",
    name: "Demo Channel",
    accounts: [{ id: "account-a" }],
    signedIn: true,
    models: [
      { id: "m1", name: "Model One", rate: 1, context: 128000, output: 8192 },
      { id: "m2", name: "Model Two", rate: 2, context: 64000, output: 4096, image: true, reasoning: true },
    ],
  },
];

const STATE = {
  groups: [
    { id: "demoPool", name: "演示池", members: ["DEMO/M1", "demo/m2#variant", "openai/gpt-demo", "auto"] },
  ],
  providers: [
    { id: "demo", models: ["m1", "m2"] },
    { id: "openai", name: "OpenAI", key: "fixture-key", pickedFrom: ["gpt-demo"], models: ["gpt-demo"] },
  ],
};

function makeFixture(t, { catalog = CATALOG, state = STATE, catalogText, hidden } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-e2e-"));
  const catalogFile = path.join(dir, "plugin-providers.json");
  const stateFile = path.join(dir, "providers.json");
  const hiddenFile = path.join(dir, "hidden.json");
  const pageKeyFile = path.join(dir, "page-key");
  fs.writeFileSync(catalogFile, catalogText ?? JSON.stringify(catalog), "utf8");
  fs.writeFileSync(stateFile, JSON.stringify(state), "utf8");
  if (hidden !== undefined) fs.writeFileSync(hiddenFile, JSON.stringify({ models: hidden }), "utf8");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    catalogFile,
    stateFile,
    hiddenFile,
    pageKeyFile,
    options: { magpieDir: dir, hiddenFile, pageKeyFile, gateway: false },
    readHidden: () => JSON.parse(fs.readFileSync(hiddenFile, "utf8")).models,
  };
}

async function reserveEphemeralPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function assertPortReleased(port) {
  const server = net.createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
  } finally {
    if (server.listening) {
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  }
}

async function getJson(url, options = {}) {
  const response = await fetch(url, options);
  const body = await response.json();
  return { response, body };
}

function rawRequest({ port, pathname = "/", method = "GET", headers = {} }) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: pathname, method, headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    request.once("error", reject);
    request.end();
  });
}

function authHeaders(service, origin, extra = {}) {
  return { "x-magpie-key": service.key, origin, ...extra };
}

test("e2e: page, static assets, same-origin API, aggregation, hide/restore, CORS and port release", async (t) => {
  const fixture = makeFixture(t);
  const service = await startFeesService({ ...fixture.options, port: 0, intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  t.after(() => service.close());

  const page = await fetch(`${origin}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors/);
  const html = await page.text();
  assert.ok(html.includes(`window.__PAGE_KEY__=${JSON.stringify(service.key)}`), "page must receive the service key");
  assert.match(html, /(?:src|href)="app\.js"/);
  assert.match(html, /(?:src|href)="style\.css"/);
  assert.match(html, /(?:src|href)="channel-logos\.js"/);
  assert.doesNotMatch(html, /(?:src|href)="\//, "Magpie mobile/webview must use relative asset paths");

  for (const [asset, type] of [
    ["app.js", /text\/javascript/],
    ["channel-logos.js", /text\/javascript/],
    ["style.css", /text\/css/],
    ["icon.svg", /image\/svg\+xml/],
  ]) {
    const response = await fetch(`${origin}/${asset}`);
    assert.equal(response.status, 200, asset);
    assert.match(response.headers.get("content-type"), type, asset);
    assert.ok(Number(response.headers.get("content-length")) > 0, `${asset} should have a body`);
  }
  const head = await fetch(`${origin}/style.css`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const appSource = await fetch(`${origin}/app.js`).then((response) => response.text());
  assert.match(appSource, /\bapi\(\s*["'`]api\/data["'`]/, "API path must stay relative for Magpie webviews");
  assert.doesNotMatch(appSource, /\bapi\(\s*["'`]\/api\//);

  const health = await getJson(`${origin}/_health`);
  assert.equal(health.response.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.plugin, "model-pricing");
  assert.equal(health.body.build, `model-pricing@${PACKAGE_VERSION}`);
  assert.equal(typeof health.body.ready, "boolean");
  assert.equal(typeof health.body.cache?.loaded, "boolean");

  const denied = await getJson(`${origin}/api/data`);
  assert.equal(denied.response.status, 401);
  assert.match(denied.body.error, /key|密钥/i);

  const data = await getJson(`${origin}/api/data`, { headers: { "x-magpie-key": service.key } });
  assert.equal(data.response.status, 200);
  assert.equal(data.body.meta.source, "magpie");
  assert.equal(data.body.meta.channelCount, 2, "plugin and built-in providers must aggregate");
  assert.equal(data.body.meta.modelCount, 3);
  assert.equal(data.body.meta.poolCount, 1);
  assert.equal(data.body.meta.hiddenCount, 0);
  assert.equal(data.body.channels.find((channel) => channel.id === "demo").accountCount, 1);
  assert.equal(data.body.channels.find((channel) => channel.id === "openai").signedIn, true);
  assert.deepEqual(
    data.body.channels.find((channel) => channel.id === "demo").models.map((model) => model.model),
    ["m1", "m2"],
  );
  assert.deepEqual(
    data.body.channels.find((channel) => channel.id === "demo").models[0].routePools.map((pool) => pool.name),
    ["demoPool"],
  );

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

  const crossOrigin = await getJson(`${origin}/api/data`, {
    headers: { origin: "null", "x-magpie-key": service.key },
  });
  assert.equal(crossOrigin.response.status, 200);
  assert.equal(crossOrigin.response.headers.get("access-control-allow-origin"), "null");

  const hide = await getJson(`${origin}/api/models/hide`, {
    method: "POST",
    headers: authHeaders(service, origin, { "content-type": "application/json" }),
    body: JSON.stringify({ channel: "demo", model: "m1", hidden: true }),
  });
  assert.equal(hide.response.status, 200);
  assert.equal(hide.body.meta.hiddenCount, 1);
  assert.equal(hide.body.channels.find((channel) => channel.id === "demo").models.find((model) => model.model === "m1").hidden, true);
  assert.deepEqual(fixture.readHidden(), ["demo/m1"]);

  await service.refresh();
  const afterRefresh = await getJson(`${origin}/api/data`, { headers: { "x-magpie-key": service.key } });
  assert.equal(afterRefresh.body.meta.hiddenCount, 1);
  assert.equal(afterRefresh.body.channels.find((channel) => channel.id === "demo").models.find((model) => model.model === "m1").hidden, true);

  const restore = await getJson(`${origin}/api/models/hide`, {
    method: "POST",
    headers: authHeaders(service, origin, { "content-type": "application/json" }),
    body: JSON.stringify({ channel: "demo", model: "M1", hidden: false }),
  });
  assert.equal(restore.response.status, 200);
  assert.equal(restore.body.meta.hiddenCount, 0);
  assert.deepEqual(fixture.readHidden(), []);

  const invalid = await getJson(`${origin}/api/models/hide`, {
    method: "POST",
    headers: authHeaders(service, origin, { "content-type": "application/json" }),
    body: JSON.stringify({ channel: "demo", hidden: true }),
  });
  assert.equal(invalid.response.status, 400);

  const wrongContentType = await getJson(`${origin}/api/models/hide`, {
    method: "POST",
    headers: authHeaders(service, origin, { "content-type": "text/plain" }),
    body: JSON.stringify({ channel: "demo", model: "m1", hidden: true }),
  });
  assert.equal(wrongContentType.response.status, 415);

  const unknownModel = await getJson(`${origin}/api/models/hide`, {
    method: "POST",
    headers: authHeaders(service, origin, { "content-type": "application/json" }),
    body: JSON.stringify({ channel: "demo", model: "does-not-exist", hidden: true }),
  });
  assert.equal(unknownModel.response.status, 404);

  const wrongMethod = await getJson(`${origin}/api/data`, {
    method: "POST",
    headers: authHeaders(service, origin),
  });
  assert.equal(wrongMethod.response.status, 405);
  assert.equal((await fetch(`${origin}/missing`)).status, 404);

  const port = service.port;
  await service.close();
  await assertPortReleased(port);
});

test("e2e: corrupt Magpie config is surfaced without killing health, then recovers", async (t) => {
  const fixture = makeFixture(t, { catalogText: "{not-json" });
  const service = await startFeesService({ ...fixture.options, port: 0, intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  t.after(() => service.close());

  assert.equal((await fetch(`${origin}/_health`)).status, 200);
  const broken = await getJson(`${origin}/api/data`, { headers: { "x-magpie-key": service.key } });
  assert.equal(broken.response.status, 200);
  assert.equal(broken.body.error, true);
  assert.equal(broken.body.meta.stale, true);
  assert.match(broken.body.meta.staleReason, /Magpie 模型目录不可读/);

  fs.writeFileSync(fixture.catalogFile, JSON.stringify(CATALOG), "utf8");
  await service.refresh();
  const recovered = await getJson(`${origin}/api/data`, { headers: { "x-magpie-key": service.key } });
  assert.equal(recovered.body.error, undefined);
  assert.equal(recovered.body.meta.stale, false);
  assert.equal(recovered.body.meta.modelCount, 3);
});

test("e2e: refresh invalidates same-size catalog edits even when mtime is unchanged", async (t) => {
  const fixture = makeFixture(t);
  const service = await startFeesService({ ...fixture.options, port: 0, intervalMs: 10000 });
  t.after(() => service.close());

  await service.refresh();
  const first = await service.getData();
  const firstStat = fs.statSync(fixture.catalogFile);
  assert.equal(first.channels.find((channel) => channel.id === "demo").models.some((model) => model.model === "m1"), true);

  const changed = JSON.stringify(CATALOG).replaceAll('"m1"', '"m2"');
  assert.equal(Buffer.byteLength(changed), Buffer.byteLength(JSON.stringify(CATALOG)));
  fs.writeFileSync(fixture.catalogFile, changed, "utf8");
  fs.utimesSync(fixture.catalogFile, firstStat.atime, firstStat.mtime);
  await service.refresh();

  const sameSizeEdit = await service.getData();
  const demo = sameSizeEdit.channels.find((channel) => channel.id === "demo");
  assert.equal(demo.models.some((model) => model.model === "m1"), false);
  assert.equal(demo.models.some((model) => model.model === "m2"), true);
});

test("e2e: unreachable gateway falls back to local config with an explicit reason", async (t) => {
  const fixture = makeFixture(t);
  const closedPort = await reserveEphemeralPort();
  const service = await startFeesService({
    ...fixture.options,
    gatewayUrl: `http://127.0.0.1:${closedPort}`,
    port: 0,
    intervalMs: 10000,
  });
  t.after(() => service.close());
  const data = await getJson(`http://127.0.0.1:${service.port}/api/data`, {
    headers: { "x-magpie-key": service.key },
  });
  assert.equal(data.response.status, 200);
  assert.equal(data.body.meta.gateway, "config");
  assert.ok(data.body.meta.gatewayReason);
  assert.equal(data.body.meta.modelCount, 3);
});

test("e2e: an empty channel remains visible as an empty state instead of looking like a broken config", async (t) => {
  const fixture = makeFixture(t, {
    catalog: [{ id: "empty", name: "Empty Channel", signedIn: true, models: [] }],
    state: { groups: [], providers: [{ id: "empty", models: [] }] },
  });
  const service = await startFeesService({ ...fixture.options, port: 0, intervalMs: 10000 });
  t.after(() => service.close());
  const data = await getJson(`http://127.0.0.1:${service.port}/api/data`, {
    headers: { "x-magpie-key": service.key },
  });
  assert.equal(data.response.status, 200);
  assert.equal(data.body.error, undefined);
  assert.equal(data.body.meta.empty, true, "a valid empty catalog is not a source failure");
  const empty = data.body.channels.find((channel) => channel.id === "empty");
  assert.ok(empty, "the configured channel should not disappear");
  assert.deepEqual(empty.models, []);
  assert.equal(empty.empty, true);
  assert.equal(empty.catalogMissing, false);
  assert.equal(data.body.meta.channelCount, 1);
});

test("e2e: a valid empty catalog is reported as meta.empty rather than a source failure", async (t) => {
  const fixture = makeFixture(t, { catalog: [], state: { groups: [], providers: [] } });
  const service = await startFeesService({ ...fixture.options, port: 0, intervalMs: 10000 });
  t.after(() => service.close());
  const data = await getJson(`http://127.0.0.1:${service.port}/api/data`, {
    headers: { "x-magpie-key": service.key },
  });
  assert.equal(data.response.status, 200);
  assert.equal(data.body.error, undefined);
  assert.equal(data.body.meta.empty, true);
  assert.equal(data.body.meta.channelCount, 0);
  assert.equal(data.body.meta.modelCount, 0);
  assert.deepEqual(data.body.channels, []);
});

test("e2e: malicious and Host-spoofed origins cannot read the injected page key", async (t) => {
  const fixture = makeFixture(t);
  const service = await startFeesService({ ...fixture.options, port: 0, intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  t.after(() => service.close());

  const mismatched = await fetch(`${origin}/api/data`, {
    headers: { origin: "http://evil.example", "x-magpie-key": service.key },
  });
  assert.equal(mismatched.status, 403);
  const opaquePage = await fetch(`${origin}/`, { headers: { origin: "null" } });
  assert.equal(opaquePage.status, 200);
  assert.equal(opaquePage.headers.get("access-control-allow-origin"), null, "static HTML must not be readable by arbitrary opaque origins");
  await opaquePage.arrayBuffer();
  const maliciousPreflight = await fetch(`${origin}/api/data`, {
    method: "OPTIONS",
    headers: { origin: "http://evil.example", "access-control-request-method": "GET" },
  });
  assert.equal(maliciousPreflight.status, 403);

  const forgedHost = `evil.example:${service.port}`;
  const forgedOrigin = `http://${forgedHost}`;
  const rebound = await rawRequest({
    port: service.port,
    headers: { host: forgedHost, origin: forgedOrigin },
  });
  assert.equal(rebound.status, 403, "Host must not be trusted as an origin allowlist");
  assert.doesNotMatch(rebound.body, /__PAGE_KEY__/);

  const reboundApi = await rawRequest({
    port: service.port,
    pathname: "/api/data",
    headers: { host: forgedHost, origin: forgedOrigin, "x-magpie-key": service.key },
  });
  assert.equal(reboundApi.status, 403);
});

test("e2e: malformed and oversized JSON get client-error statuses and the service stays healthy", async (t) => {
  const fixture = makeFixture(t);
  const service = await startFeesService({ ...fixture.options, port: 0, intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  t.after(() => service.close());
  const headers = authHeaders(service, origin, { "content-type": "application/json" });

  const malformed = await getJson(`${origin}/api/models/hide`, { method: "POST", headers, body: "{" });
  assert.equal(malformed.response.status, 400);

  const empty = await getJson(`${origin}/api/models/hide`, { method: "POST", headers, body: "" });
  assert.equal(empty.response.status, 400);

  const oversized = await getJson(`${origin}/api/models/hide`, {
    method: "POST",
    headers,
    body: JSON.stringify({ channel: "demo", model: "m1", hidden: true, padding: "x".repeat(64 * 1024 + 1) }),
  });
  assert.equal(oversized.response.status, 413);
  assert.equal((await fetch(`${origin}/_health`)).status, 200);
  assert.deepEqual(fs.existsSync(fixture.hiddenFile) ? fixture.readHidden() : [], []);
});

test("e2e: a different plugin build on the port is rejected with a diagnostic mismatch", async (t) => {
  const fixture = makeFixture(t);
  const oldBuild = "model-pricing@2.2.0";
  const occupant = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, plugin: "model-pricing", build: oldBuild }));
  });
  await new Promise((resolve, reject) => {
    occupant.once("error", reject);
    occupant.listen(0, "127.0.0.1", resolve);
  });
  const port = occupant.address().port;
  t.after(() => new Promise((resolve) => occupant.close(resolve)));

  await assert.rejects(
    startFeesService({ ...fixture.options, port, intervalMs: 10000 }),
    (error) => {
      assert.equal(error.code, "EADDRINUSE");
      assert.match(error.message, new RegExp(oldBuild.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.match(error.message, new RegExp(SERVICE_BUILD.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      return true;
    },
  );
  assert.equal((await fetch(`http://127.0.0.1:${port}/_health`)).status, 200);
  await new Promise((resolve) => occupant.close(resolve));
  await assertPortReleased(port);
});

test("e2e: hidden matching keeps model case exact and rejects ambiguous wrong-case lookups", async (t) => {
  const models = [
    { id: "Model", rate: 1 },
    { id: "model", rate: 2 },
    { id: "team/Model", rate: 3 },
    { id: "team/model", rate: 4 },
  ];
  const fixture = makeFixture(t, {
    catalog: [{ id: "Demo", name: "Demo", signedIn: true, models }],
    state: { groups: [], providers: [{ id: "Demo", models: models.map((model) => model.id) }] },
  });
  const service = await startFeesService({ ...fixture.options, port: 0, intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  t.after(() => service.close());
  const headers = authHeaders(service, origin, { "content-type": "application/json" });

  const hide = await getJson(`${origin}/api/models/hide`, {
    method: "POST",
    headers,
    body: JSON.stringify({ channel: "demo", model: "Model", hidden: true }),
  });
  assert.equal(hide.response.status, 200);
  assert.deepEqual(fixture.readHidden(), ["Demo/Model"]);
  const hiddenState = new Map(hide.body.channels[0].models.map((model) => [model.model, model.hidden]));
  assert.equal(hiddenState.get("Model"), true);
  assert.equal(hiddenState.get("model"), false, "model ids must remain case-sensitive");
  assert.equal(hiddenState.get("team/Model"), false, "a bare legacy match must not become a prefix match");
  assert.equal(hiddenState.get("team/model"), false);

  const ambiguous = await getJson(`${origin}/api/models/hide`, {
    method: "POST",
    headers,
    body: JSON.stringify({ channel: "demo", model: "MODEL", hidden: true }),
  });
  assert.equal(ambiguous.response.status, 404);
  assert.match(ambiguous.body.error, /不存在/);
  assert.deepEqual(fixture.readHidden(), ["Demo/Model"], "a rejected lookup must not mutate hidden state");

  const restore = await getJson(`${origin}/api/models/hide`, {
    method: "POST",
    headers,
    body: JSON.stringify({ channel: "DEMO", model: "Model", hidden: false }),
  });
  assert.equal(restore.response.status, 200);
  assert.deepEqual(fixture.readHidden(), []);
  assert.equal(restore.body.channels[0].models.find((model) => model.model === "Model").hidden, false);
});

test("e2e: safeFullId avoids full/bare collisions and returns 409 when every variant collides", async (t) => {
  const otherModels = [
    { id: "Demo/team/Model", rate: 2 },
    { id: "demo/team/Model", rate: 3 },
    { id: "DEMO/team/Model", rate: 4 },
  ];
  const fixture = makeFixture(t, {
    catalog: [
      { id: "Demo", name: "Demo", signedIn: true, models: [{ id: "team/Model", rate: 1 }] },
      { id: "Other", name: "Other", signedIn: true, models: otherModels },
    ],
    state: {
      groups: [],
      providers: [
        { id: "Demo", models: ["team/Model"] },
        { id: "Other", models: otherModels.map((model) => model.id) },
      ],
    },
  });
  const service = await startFeesService({ ...fixture.options, port: 0, intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  t.after(() => service.close());
  const headers = authHeaders(service, origin, { "content-type": "application/json" });
  const hidePayload = { channel: "demo", model: "team/Model", hidden: true };

  const hide = await getJson(`${origin}/api/models/hide`, { method: "POST", headers, body: JSON.stringify(hidePayload) });
  assert.equal(hide.response.status, 200);
  assert.deepEqual(fixture.readHidden(), ["DEmo/team/Model"], "the provider-case variant must avoid canonical/lower/upper bare collisions");
  const demo = hide.body.channels.find((channel) => channel.id.toLowerCase() === "demo");
  const other = hide.body.channels.find((channel) => channel.id.toLowerCase() === "other");
  assert.equal(demo.models.find((model) => model.model === "team/Model").hidden, true);
  assert.ok(other.models.every((model) => model.hidden === false), "hiding a full id must not hide an identical bare id on another channel");

  const restore = await getJson(`${origin}/api/models/hide`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...hidePayload, hidden: false }),
  });
  assert.equal(restore.response.status, 200);
  assert.deepEqual(fixture.readHidden(), []);

  otherModels.push({ id: "DEmo/team/Model", rate: 5 });
  fs.writeFileSync(fixture.catalogFile, JSON.stringify([
    { id: "Demo", name: "Demo", signedIn: true, models: [{ id: "team/Model", rate: 1 }] },
    { id: "Other", name: "Other", signedIn: true, models: otherModels },
  ]), "utf8");
  fs.writeFileSync(fixture.stateFile, JSON.stringify({
    groups: [],
    providers: [
      { id: "Demo", models: ["team/Model"] },
      { id: "Other", models: otherModels.map((model) => model.id) },
    ],
  }), "utf8");
  await service.refresh();

  const collision = await getJson(`${origin}/api/models/hide`, { method: "POST", headers, body: JSON.stringify(hidePayload) });
  assert.equal(collision.response.status, 409);
  assert.match(collision.body.error, /冲突/);
  assert.deepEqual(fixture.readHidden(), [], "an ambiguous safeFullId must leave hidden state untouched");
});

test("e2e: legacy bare restore stays correct and indexes a 20k catalog without per-channel scans", async (t) => {
  const catalog = Array.from({ length: 500 }, (_, channelIndex) => {
    const models = [{ id: "legacy", rate: 1 }];
    if (channelIndex === 0) models.push({ id: "Legacy", rate: 1 });
    for (let modelIndex = 0; modelIndex < 39; modelIndex += 1) {
      models.push({ id: `m-${modelIndex}`, rate: modelIndex + 1 });
    }
    return { id: `p-${channelIndex}`, name: `Provider ${channelIndex}`, signedIn: true, models };
  });
  const fixture = makeFixture(t, {
    catalog,
    state: {
      groups: [],
      providers: catalog.map((channel) => ({ id: channel.id, models: channel.models.map((model) => model.id) })),
    },
    hidden: ["legacy"],
  });
  const service = await startFeesService({ ...fixture.options, port: 0, intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  t.after(() => service.close());
  const headers = authHeaders(service, origin, { "content-type": "application/json" });

  const originalFlatMap = Array.prototype.flatMap;
  let flatMapScans = 0;
  Array.prototype.flatMap = function patchedFlatMap(...args) {
    if (this.length && this[0] && Array.isArray(this[0].models)) flatMapScans += 1;
    return originalFlatMap.apply(this, args);
  };
  const started = performance.now();
  let restore;
  try {
    restore = await getJson(`${origin}/api/models/hide`, {
      method: "POST",
      headers,
      body: JSON.stringify({ channel: "p-0", model: "legacy", hidden: false }),
    });
  } finally {
    Array.prototype.flatMap = originalFlatMap;
  }
  const elapsedMs = performance.now() - started;

  assert.equal(restore.response.status, 200);
  assert.ok(flatMapScans <= 3, `legacy restore must use at most reload + bare-id + verification indexes; observed ${flatMapScans} channel-array flatMap scans`);
  assert.ok(elapsedMs < 5000, `legacy restore should remain bounded; observed ${elapsedMs.toFixed(1)}ms`);
  const hidden = fixture.readHidden();
  assert.equal(hidden.length, 499);
  assert.equal(hidden.includes("legacy"), false);
  assert.equal(hidden.includes("p-0/legacy"), false);
  assert.equal(hidden.includes("p-1/legacy"), true);
  assert.equal(hidden.includes("p-0/Legacy"), false, "legacy migration must not absorb a case-distinct model");

  const data = await getJson(`${origin}/api/data`, { headers: { "x-magpie-key": service.key } });
  assert.equal(data.response.status, 200);
  assert.equal(data.body.channels.find((channel) => channel.id === "p-0").models.find((model) => model.model === "legacy").hidden, false);
  assert.equal(data.body.channels.find((channel) => channel.id === "p-0").models.find((model) => model.model === "Legacy").hidden, false);
  assert.equal(data.body.channels.find((channel) => channel.id === "p-1").models.find((model) => model.model === "legacy").hidden, true);
});

test("e2e: unknown rates remain unpriced instead of collapsing to a zero-priced model", async (t) => {
  const models = [
    { id: "missing" },
    { id: "invalid", rate: "not-a-rate" },
    { id: "zero", rate: 0, free: false },
    { id: "free", rate: 0, free: true },
  ];
  const fixture = makeFixture(t, {
    catalog: [{ id: "rates", name: "Rates", signedIn: true, models }],
    state: { groups: [], providers: [{ id: "rates", models: models.map((model) => model.id) }] },
  });
  const service = await startFeesService({ ...fixture.options, port: 0, intervalMs: 10000 });
  t.after(() => service.close());
  const data = await getJson(`http://127.0.0.1:${service.port}/api/data`, {
    headers: { "x-magpie-key": service.key },
  });
  assert.equal(data.response.status, 200);
  const byId = new Map(data.body.channels[0].models.map((model) => [model.model, model]));
  for (const id of ["missing", "invalid"]) {
    assert.equal(byId.get(id).rate, null, `${id} must have a null rate`);
    assert.equal(byId.get(id).priced, false, `${id} must remain unpriced`);
    assert.equal(byId.get(id).free, false, `${id} must not become free`);
  }
  assert.equal(byId.get("zero").rate, 0);
  assert.equal(byId.get("zero").priced, true);
  assert.equal(byId.get("zero").free, false);
  assert.equal(byId.get("free").rate, 0);
  assert.equal(byId.get("free").priced, true);
  assert.equal(byId.get("free").free, true);
  assert.equal(data.body.meta.unpricedCount, 2);
  assert.equal(data.body.meta.freeCount, 1);
});

test("e2e: existing-service probe rejects redirects instead of adopting a redirected health payload", async (t) => {
  const payload = { ok: true, plugin: "model-pricing", build: SERVICE_BUILD, ready: true };
  const target = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  });
  await new Promise((resolve, reject) => {
    target.once("error", reject);
    target.listen(0, "127.0.0.1", resolve);
  });
  const targetPort = target.address().port;
  const redirect = http.createServer((_req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${targetPort}/_health` });
    res.end();
  });
  await new Promise((resolve, reject) => {
    redirect.once("error", reject);
    redirect.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => {
    redirect.close(() => target.close(resolve));
  }));

  assert.deepEqual(await probeExistingService(targetPort, { build: SERVICE_BUILD, timeoutMs: 500 }), payload);
  assert.equal(await probeExistingService(redirect.address().port, { build: SERVICE_BUILD, timeoutMs: 500 }), null);
});

test("e2e: theme, keyboard and mobile contracts remain present without a browser", async (t) => {
  const app = fs.readFileSync(path.join(PROJECT_ROOT, "page", "app.js"), "utf8");
  const styles = fs.readFileSync(path.join(PROJECT_ROOT, "page", "style.css"), "utf8");
  const boot = fs.readFileSync(path.join(PROJECT_ROOT, "page", "boot.js"), "utf8");
  assert.match(app, /matchMedia\(/);
  assert.match(app, /onTheme/);
  assert.match(app, /Escape/);
  assert.match(app, /key\s*===\s*["'`]\/["'`]/);
  assert.match(styles, /prefers-reduced-motion/);
  assert.match(styles, /max-width:\s*640px/);
  assert.match(boot, /new URL\("app\.html", base\)/);
  assert.match(boot, /location\.replace\(target\.href\)/);
  assert.doesNotMatch(boot, /XMLHttpRequest|fetch\s*\(|_health/);
  assert.match(boot, /本地服务尚未就绪/);
  const bootHtml = fs.readFileSync(path.join(PROJECT_ROOT, "page", "index.html"), "utf8");
  assert.match(bootHtml, /id="boot-retry"/);
  assert.match(bootHtml, /重试连接/);
});
