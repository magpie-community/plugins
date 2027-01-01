import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateway } from "../lib/gateway.mjs";
import { loopbackFetch } from "../lib/loopback.mjs";
import { startServer } from "../lib/server.mjs";
import { DEFAULT_PROMPT } from "../lib/core.mjs";

const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="8"/></svg>';
const models = [{ id: "mock/one", name: "One", provider: "Mock" }, { id: "mock/two", name: "Two", provider: "Mock" }];
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

async function session(t, gateway) {
  const info = await startServer({ port: 0, gateway });
  t.after(() => info.close());
  const base = `http://127.0.0.1:${info.port}`;
  const html = await (await loopbackFetch(base)).text();
  const token = html.match(/<meta\s+name=["']pelican-token["']\s+content=["']([a-f0-9]{64})["']/i)?.[1];
  assert.ok(token, "UI must have a server-injected session token meta tag");
  const api = async (path, data, extra = {}) => loopbackFetch(`${base}/api/${path}`, {
    headers: { "x-pelican-token": token, ...(data !== undefined ? { "content-type": "application/json" } : {}), ...extra },
    ...(data !== undefined ? { method: "POST", body: JSON.stringify(data) } : {}),
  });
  return { base, token, api, info };
}

async function fixture(t, generate = async () => ({ text: svg }), listModels = async () => models) {
  return session(t, { generate, listModels });
}

const options = (overrides = {}) => ({ models: models.map((model) => model.id), prompt: DEFAULT_PROMPT, concurrency: 2, timeoutMs: 600_000, ...overrides });

test("serves a native UI with no HTML CORS, and rejects missing token, wrong origin and rebinding", async (t) => {
  const { base, api, token, info } = await fixture(t);
  const html = await loopbackFetch(base, { headers: { origin: "null" } });
  assert.equal(html.headers.get("access-control-allow-origin"), null);
  const csp = html.headers.get("content-security-policy");
  const directives = Object.fromEntries(csp.split(";").map((part) => {
    const [name, ...values] = part.trim().split(/\s+/);
    return [name, values];
  }));
  const own = [`http://127.0.0.1:${info.port}`, `http://localhost:${info.port}`];
  for (const name of ["script-src", "style-src", "img-src", "connect-src", "frame-src"]) {
    assert.ok(directives[name]?.includes("'self'"), `${name} must include 'self'`);
    for (const origin of own) {
      assert.ok(directives[name]?.includes(origin), `${name} must include ${origin} for WebKit opaque sandbox frames`);
    }
  }
  assert.ok(directives["frame-ancestors"]?.includes("'self'"));
  // magpie's window; on macOS and Linux wails.localhost is any page's
  assert.deepEqual(directives["frame-ancestors"].filter((x) => x.includes("wails")), [process.platform === "win32" ? "http://wails.localhost:*" : "wails:"]);
  assert.ok(directives["frame-ancestors"]?.includes("http://127.0.0.1:*"));
  assert.ok(directives["frame-ancestors"]?.includes("http://localhost:*"));
  assert.ok(!directives["frame-ancestors"]?.includes("*"), "frame-ancestors must not allow arbitrary remote origins");
  const code = await loopbackFetch(`${base}/core.mjs`, { headers: { origin: "null" } });
  assert.equal(code.status, 200);
  assert.equal(code.headers.get("access-control-allow-origin"), "null");
  assert.equal((await loopbackFetch(`${base}/api/models`, { headers: { origin: "null" } })).status, 403);
  const foreign = await api("models", undefined, { origin: "https://evil.example" });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get("access-control-allow-origin"), null);
  const rebound = await new Promise((resolve, reject) => {
    // Use raw HTTP for this Host check and bypass Node's optional env-proxy
    // global agent; the probe must reach only this temporary loopback server.
    const req = request(`${base}/api/models`, { agent: false, headers: { host: "evil.example", "x-pelican-token": token } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(rebound, 403);
  assert.equal((await api("models", undefined, { origin: "null" })).status, 200);
  assert.equal((await loopbackFetch(`${base}/package.json`)).status, 404);
});

test("waits for a retiring Magpie page service to release its port instead of giving up", async (t) => {
  const blocker = (await import("node:http")).createServer((_req, res) => res.end("previous host"));
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, "127.0.0.1", resolve);
  });
  const port = blocker.address().port;
  let released = false;
  const release = setTimeout(() => {
    released = true;
    blocker.close();
  }, 1400);
  const start = Date.now();
  let info;
  try {
    info = await startServer({ port, bindTries: Infinity, gateway: {
      listModels: async () => models,
      generate: async () => ({ text: svg }),
    } });
    assert.equal(info.port, port);
    assert.equal(released, true);
    assert.ok(Date.now() - start >= 1000);
    const page = await loopbackFetch(`http://127.0.0.1:${port}/`);
    assert.equal(page.status, 200);
  } finally {
    clearTimeout(release);
    if (blocker.listening) await new Promise((resolve) => blocker.close(resolve));
    await info?.close();
  }
});

test("bounded jobs continue on the server without a page connection and isolate one model failure", async (t) => {
  const gate = deferred();
  const called = [];
  const { api } = await fixture(t, async ({ model, prompt, onText }) => {
    called.push({ id: model.id, prompt });
    await gate.promise;
    if (model.id === "mock/two") throw new Error("Mock failure");
    onText(svg);
    return { finishReason: "stop" };
  });
  const started = await api("run", options());
  assert.equal(started.status, 202);
  assert.equal((await api("run", options())).status, 409);
  assert.equal((await (await api("state")).json()).running, true);
  gate.resolve();
  // Synchronize with request processing rather than a wall-clock sleep.
  let final;
  for (let n = 0; n < 20; n++) {
    final = await (await api("state")).json();
    if (!final.running) break;
  }
  assert.equal(final.running, false);
  assert.equal(final.source, "manual");
  assert.ok(final.records.every((record) => record.attempt === 1));
  assert.equal(final.records[0].status, "completed");
  assert.equal(final.records[1].status, "failed");
  assert.ok(final.endedAt);
  assert.equal(called.length, 2);
  assert.ok(called.every((call) => call.prompt === DEFAULT_PROMPT));
  assert.equal(final.records[0].output, undefined);
  assert.equal(final.records[0].artwork.code, undefined);
  assert.equal(final.records[0].outputLength, svg.length);
  const output = await (await api(`output?job=${final.id}&index=0`)).json();
  assert.equal(output.output, svg);
  const { previewId } = final.records[0];
  assert.match(previewId, /^[a-f0-9]{48}$/);
  const stateAgain = await (await api("state")).json();
  assert.equal(stateAgain.records[0].previewId, previewId);
});

test("cancel aborts the active gateway call and leaves queued models unstarted", async (t) => {
  let count = 0;
  const { api } = await fixture(t, ({ signal }) => new Promise((resolve, reject) => {
    count++;
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  await api("run", options({ concurrency: 1 }));
  assert.equal((await api("cancel", {})).status, 200);
  const state = await (await api("state")).json();
  assert.equal(state.running, false);
  assert.ok(state.records.every((record) => record.status === "cancelled"));
  assert.equal(count, 1);
});

test("an invalid explicit gatewayKeyName returns 400 for /api/models and /api/run without upstream calls", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pelican-lab-name-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "caller-keys.json"), JSON.stringify([{ secret: "other-key", name: "other" }]));
  let calls = 0;
  const gatewayFor = (gatewayKeyName) => createGateway({ configDir: dir, env: {}, gatewayKeyName,
    fetcher: async () => { calls++; throw new Error("upstream must not be called"); } });

  const missing = await session(t, gatewayFor("missing"));
  const modelsReply = await missing.api("models");
  assert.equal(modelsReply.status, 400);
  assert.equal((await modelsReply.json()).error, "指定的 Magpie 调用密钥名不存在、未启用或不唯一；请核对 gatewayKeyName。");
  const runReply = await missing.api("run", options());
  assert.equal(runReply.status, 400);
  assert.equal((await runReply.json()).error, "指定的 Magpie 调用密钥名不存在、未启用或不唯一；请核对 gatewayKeyName。");

  const blank = await session(t, gatewayFor("   "));
  const blankReply = await blank.api("models");
  assert.equal(blankReply.status, 400);
  assert.equal((await blankReply.json()).error, "gatewayKeyName 必须为非空的精确调用密钥名。");
  assert.equal(calls, 0);

  // Unrelated failures must stay opaque rather than reusing the new 400 path.
  const broken = await session(t, { listModels: async () => { throw new Error("internal secret detail"); },
    generate: async () => ({ text: svg }) });
  const failure = await broken.api("models");
  assert.equal(failure.status, 500);
  assert.ok(!(await failure.json()).error.includes("internal secret detail"));
});

test("validates model membership, limits and prompt before any generation", async (t) => {
  let calls = 0;
  const { api } = await fixture(t, async () => { calls++; return { text: svg }; });
  for (const patch of [{ models: ["nonexistent/model"] }, { models: [] }, { models: Array(65).fill("mock/one") },
    { concurrency: 10 }, { prompt: "" }, { timeoutMs: 10 }, { timeoutMs: 4_000_000 }]) {
    assert.equal((await api("run", options(patch))).status, 400);
  }
  assert.equal(calls, 0);
});

test("previews are isolated read-only random capabilities, invalidated by the next round", async (t) => {
  const { base, api, token } = await fixture(t);
  await api("run", options({ models: [models[0].id] }));
  const state = await (await api("state")).json();
  const id = state.records[0].previewId;
  assert.match(id, /^[a-f0-9]{48}$/);
  assert.equal((await loopbackFetch(`${base}/preview/${id}`)).status, 404);
  const payload = await (await loopbackFetch(`${base}/preview/${id}/payload`, { headers: { origin: "null" } })).json();
  assert.equal(payload.code, svg);
  assert.ok(!JSON.stringify(payload).includes(token));
  assert.equal((await loopbackFetch(`${base}/preview/${"0".repeat(48)}/payload`)).status, 404);
  assert.equal((await api(`output?job=old-round&index=0`)).status, 404);
  await api("run", options({ models: [models[0].id] }));
  assert.equal((await loopbackFetch(`${base}/preview/${id}/payload`)).status, 404);
});

test("new retry and monitor APIs retain the existing authenticated same-origin boundary", async (t) => {
  const { base, api } = await fixture(t);
  assert.equal((await loopbackFetch(`${base}/api/monitor`)).status, 403);
  assert.equal((await loopbackFetch(`${base}/api/retry`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ job: "invalid", indices: [0] }) })).status, 403);
  assert.equal((await api("monitor", undefined, { origin: "https://evil.example" })).status, 403);
  const monitor = await (await api("monitor")).json();
  assert.equal(monitor.config.enabled, false);
  assert.deepEqual(monitor.config.models, []);
  assert.equal(monitor.nextRunAt, null);
  assert.equal((await api("retry", { job: "invalid", indices: [0] })).status, 409);
});
