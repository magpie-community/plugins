import assert from "node:assert/strict";
import test, { beforeEach, afterEach } from "node:test";
import { bankVerifier } from "../lib/banks.mjs";
import { configuration } from "../lib/config.mjs";
import { Hindsight } from "../lib/hindsight.mjs";
import { testConnection } from "../page/probe.mjs";
import { createService } from "../page/service.mjs";

const base = { hindsight_api: "https://memory.example/proxy", allowRemote: true, bank: "demo" };
const secret = "fixture-key-123";
const rotated = "replacement-key-456";
const saved = { ...base, api_key_env: "MAGPIE_HINDSIGHT_API_KEY" };
const keyEnv = saved.api_key_env;
const urlEnv = "MAGPIE_HINDSIGHT_API_URL";
const previous = new Map([keyEnv, urlEnv].map(name => [name, process.env[name]]));
beforeEach(() => {
  process.env[keyEnv] = secret;
  process.env[urlEnv] = base.hindsight_api;
});
afterEach(() => {
  for (const [name, value] of previous) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});
const directory = () => Response.json({ banks: [{ bank_id: "demo" }], total: 1 });

// Exercise the actual workbench request handler without binding a port or reading local activity.
async function workbench(respond, options = saved) {
  const requests = [];
  const service = createService({
    fetcher: async (url, init) => {
      requests.push({ url, method: init.method, authorization: new Headers(init.headers).get("authorization") });
      return respond(url, init);
    },
    readInventory: async () => ({ agents: [], native: {}, checkedAt: 1 }),
    stats: { summary: async () => ({ rows: [], recent: [] }), poll: async () => {} }
  });
  service.options(options);
  const host = "127.0.0.1:3482";
  const handle = (path, init = {}) => service.handle(new Request("http://" + host + path, {
    ...init, headers: { host, ...init.headers }
  }), { port: 3482 });
  const html = await (await handle("/workbench")).text();
  const token = html.match(/name="hindsight-token" content="([a-f0-9]+)"/)?.[1];
  assert.ok(token);
  assert.ok(!html.includes(secret));
  async function post(route, input = {}) {
    const response = await handle("/api/" + route, {
      method: "POST", headers: { "x-hindsight-token": token, "content-type": "application/json" },
      body: JSON.stringify(input)
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.ok(!body.includes(secret) && !body.includes(rotated), "workbench response exposed a credential");
    return JSON.parse(body);
  }
  return { post, requests, setOptions: service.options };
}

test("GET and POST share the optional Bearer header for recall, retain and operation status (#2944)", async () => {
  for (const [options, expected] of [[{}, null], [{ api_key: "" }, null], [saved, "Bearer " + secret]]) {
    const config = configuration(options);
    assert.equal(config.api_key, expected ? secret : "");
    const requests = [];
    const client = new Hindsight(config, async (url, init) => {
      requests.push({ url, ...init });
      return Response.json({ results: [] });
    });
    await client.recall("question", 2000);
    await client.retain({ query: "question", answer: "answer", documentId: "doc", operationId: "op" });
    await client.operation("op");
    assert.deepEqual(requests.map(req => req.method), ["POST", "POST", "GET"]);
    for (const req of requests) {
      const headers = new Headers(req.headers);
      assert.equal(headers.get("authorization"), expected);
      assert.equal(headers.get(req.method === "GET" ? "accept" : "content-type"), "application/json");
      assert.equal(req.redirect, "error");
      assert.ok(!req.url.includes(secret) && !req.body?.includes(secret));
    }
  }
});

test("malformed keys fail before a request without echoing their value", async () => {
  process.env[keyEnv] = "x".repeat(512);
  assert.equal(configuration(saved).api_key.length, 512);
  for (const value of ["", " ", "x".repeat(513), secret + "\r\n", secret + " word", secret + "中文"]) {
    process.env[keyEnv] = value;
    assert.throws(() => configuration(saved), /invalid plugin option: api_key_env/);
  }
  let attempts = 0;
  for (const api_key of [secret, false, 0, null, {}, [secret], "x".repeat(513), secret + "\r\n", "\t" + secret,
    secret + "\x00", secret + "\x7f", secret + " word", secret + "中文"]) {
    const options = { ...base, api_key };
    assert.throws(() => configuration(options), { message: "invalid plugin option: api_key" });
    const result = await testConnection(options, async () => { attempts++; });
    assert.equal(result.api, "invalid-options");
    assert.equal(result.field, "api_key");
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  assert.equal(attempts, 0);
});

test("environment credentials require explicit selection and an exact canonical endpoint including proxy path", async () => {
  const key = "MAGPIE_HINDSIGHT_API_KEY";
  const endpoint = "MAGPIE_HINDSIGHT_API_URL";
  const original = new Map([key, endpoint].map(name => [name, process.env[name]]));
  const options = { ...base, api_key_env: key };
  try {
    process.env[key] = secret;
    delete process.env[endpoint];
    assert.throws(() => configuration(options), /invalid plugin option: api_key_env/);
    process.env[endpoint] = "https://MEMORY.example:443/proxy/";
    assert.equal(configuration(base).api_key, "");
    assert.equal(configuration(options).api_key, secret);
    assert.throws(() => configuration({ ...options, api_key: rotated }), /invalid plugin option: api_key$/);
    assert.throws(() => configuration({ ...options, api_key_env: "OTHER_KEY" }), /invalid plugin option: api_key_env/);
    for (const hindsight_api of ["https://other.example/proxy", "https://memory.example:8443/proxy",
      "https://memory.example/other", "http://memory.example/proxy"]) {
      assert.throws(() => configuration({ ...options, hindsight_api, allowInsecureHttp: true }), /invalid plugin option: api_key_env/);
    }
    const { post, requests } = await workbench(directory, options);
    await post("banks");
    assert.equal(requests[0].authorization, "Bearer " + secret);
    delete process.env[key];
    assert.throws(() => configuration(options), /invalid plugin option: api_key_env/);
  } finally {
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("drafts never forward legacy keys or env credentials to a changed service", async () => {
  const { post, requests } = await workbench(directory);
  const options = { ...saved, hindsight_api: "https://MEMORY.example:443/proxy/" };
  await post("banks", { options });
  await post("banks", { options: base });
  assert.deepEqual(requests.map(req => req.authorization), ["Bearer " + secret, null]);
  for (const hindsight_api of ["https://memory.example/other", "https://other.example/proxy"]) {
    for (const route of ["banks", "preview", "check", "simulate"]) {
      for (const draft of [{ ...base, hindsight_api, api_key: secret }, { ...saved, hindsight_api }]) {
        const svc = await workbench(directory);
        const result = await svc.post(route, { options: draft, verifyBanks: true, query: "question", forceGateway: true });
        assert.equal(result.error ?? result.api, "invalid-options");
        assert.equal(result.field, draft.api_key ? "api_key" : "api_key_env");
        assert.equal(svc.requests.length, 0);
      }
    }
  }
  const legacy = await workbench(directory, { ...base, api_key: secret });
  assert.equal((await legacy.post("banks")).field, "api_key");
  assert.equal(legacy.requests.length, 0);
  assert.ok((await legacy.post("preview", { options: saved, verifyBanks: true })).revision);
  assert.equal(legacy.requests[0].authorization, "Bearer " + secret);
});

test("removing a key validates anonymous access to the default and overridden banks", async () => {
  const options = { ...base, agent_policies: { claude: { bank: "secondary" } } };
  const state = { ...options, api_key_env: keyEnv };
  const denied = await workbench(() => new Response(null, { status: 403 }), state);
  const payload = { options, verifyBanks: true };
  assert.deepEqual(await denied.post("preview", payload), {
    error: "bank-directory-unavailable", reason: "unauthorized"
  });
  assert.deepEqual(denied.requests.map(req => req.authorization), [null]);
  const partial = await workbench(directory, state);
  assert.deepEqual(await partial.post("preview", payload), { error: "bank-unverified", missing: ["secondary"] });
  const allowed = await workbench(directory);
  assert.ok((await allowed.post("preview", { options: base, verifyBanks: true })).revision);
  assert.deepEqual(allowed.requests.map(req => req.authorization), [null]);
});

test("rotating the key rechecks existing banks in both save validation and the gateway cache", async () => {
  const original = configuration(saved);
  const empty = () => Response.json({ banks: [], total: 0 });
  const { post, requests } = await workbench(empty);
  process.env[keyEnv] = rotated;
  const result = await post("preview", { options: saved, verifyBanks: true });
  assert.deepEqual(result, { error: "bank-unverified", missing: ["demo"] });
  assert.deepEqual(requests.map(req => req.authorization), ["Bearer " + rotated]);
  const seen = [];
  const verify = bankVerifier({ clock: () => 1, fetcher: async (_url, init) => {
    const auth = new Headers(init.headers).get("authorization");
    seen.push(auth);
    return auth === "Bearer " + secret ? directory() : empty();
  } });
  assert.equal(await verify(original), true);
  assert.equal(await verify(original), true);
  assert.equal(await verify(configuration(saved)), false);
  assert.deepEqual(seen, ["Bearer " + secret, "Bearer " + rotated]);
});

test("a same-port reload never trusts the previous identity after key rotation or removal", async () => {
  const { post, requests, setOptions } = await workbench((url, init) => {
    if (init.headers.Authorization !== "Bearer " + secret) return new Response(null, { status: 401 });
    if (url.endsWith("/health")) return Response.json({ status: "healthy" });
    if (url.endsWith("/stats")) return Response.json({ bank_id: "demo", total_documents: 12 });
    return directory();
  });
  await post("check");
  assert.equal((await post("status")).connection.stats.documents, 12);
  process.env[keyEnv] = rotated;
  assert.equal((await post("status")).connection, null);
  setOptions({ ...saved });
  assert.equal((await post("status")).connection, null);
  assert.deepEqual(await post("preview", { options: saved, verifyBanks: true }),
    { error: "bank-directory-unavailable", reason: "unauthorized" });
  assert.equal(requests.at(-1).authorization, "Bearer " + rotated);
  delete process.env[keyEnv];
  const invalid = await post("status");
  assert.ok(invalid.invalid);
  assert.equal(invalid.connection, null);
});

test("connection checks use authenticated GETs only and discard remote error text", async () => {
  const { post, requests } = await workbench(url => {
    if (url.endsWith("/health")) return Response.json({ status: "healthy", database: "connected" });
    if (url.endsWith("/stats")) return Response.json({ bank_id: "demo", total_documents: 3, detail: secret });
    return directory();
  });
  const result = await post("check", { options: saved });
  assert.equal(result.api, "connected");
  assert.equal(result.bankStatus, "accessible");
  assert.equal(result.stats.documents, 3);
  assert.equal(requests.length, 3);
  assert.ok(requests.every(req => req.method === "GET" && req.authorization === "Bearer " + secret));
  for (const status of [401, 403]) {
    const failed = await workbench(() => new Response("denied " + secret, { status }));
    assert.equal((await failed.post("check")).api, "unauthorized");
    await failed.post("status");
  }
  const offline = await workbench(() => { throw new Error("transport failed " + secret); });
  assert.equal((await offline.post("check")).api, "unavailable");
});

test("provider checks require confirmation, use saved settings and return only allowed status fields", async () => {
  const { post, requests } = await workbench(() => Response.json({
    bank_id: "demo", detail: secret, operations: [
      { operation: "retain", status: "connected", latency_ms: 25, model: "private", message: secret },
      { operation: "reflect", status: "auth_failed", latency_ms: -1, error: secret },
      { operation: secret, status: "connected" },
      { operation: "consolidation", status: secret }
    ]
  }));
  for (const confirm of [undefined, false, "true"]) {
    assert.deepEqual(await post("models", { confirm }), { error: "confirmation-required" });
  }
  assert.equal(requests.length, 0);
  const response = await post("models", { confirm: true, options: { ...base, bank: "other", api_key: rotated } });
  assert.deepEqual(requests, [{
    url: base.hindsight_api + "/v1/default/banks/demo/health/llm", method: "POST", authorization: "Bearer " + secret
  }]);
  assert.deepEqual(response, { operations: [
    { operation: "retain", status: "connected", ms: 25 },
    { operation: "reflect", status: "auth_failed", ms: null }
  ] });
});
