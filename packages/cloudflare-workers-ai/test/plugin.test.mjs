import test from "node:test";
import assert from "node:assert/strict";
import { CloudflareWorkersAIPlugin } from "../index.mjs";
import { STATIC_MODEL_DEFS } from "../src/static-catalog.mjs";

const ACCOUNT_ID = "a".repeat(32);
const KNOWN_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const DEEPSEEK_1214 = "@cf/deepseek-ai/deepseek-v4.1-flash-1214";

function acct(n) {
  return n.toString(16).padStart(32, "0");
}

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  fn.calls = calls;
  return fn;
}

function fakeCatalog() {
  return {
    "cloudflare-workers-ai": {
      models: {
        [KNOWN_MODEL]: {
          name: "Llama 3.3 70B",
          limit: { context: 24000, output: 24000 },
          tool_call: true,
          cost: { input: 0.293, output: 2.253 },
          modalities: { input: ["text"], output: ["text"] },
        },
        "@cf/example/live-only": {
          name: "Live Only",
          limit: { context: 8192, output: 4096 },
          tool_call: false,
          modalities: { input: ["text"], output: ["text"] },
        },
      },
    },
  };
}

function opts(overrides = {}) {
  return {
    accountId: ACCOUNT_ID,
    verifyToken: false,
    discoveryTTLMs: 0,
    fetchImpl: mockFetch(async () => new Response(JSON.stringify(fakeCatalog()))),
    ...overrides,
  };
}

async function loaderFor(plugin, auth = { key: "tok", metadata: { accountId: ACCOUNT_ID } }) {
  return plugin.auth.loader(async () => auth);
}

test("opencode entry exports exactly one plugin function", async () => {
  const mod = await import("../opencode.mjs");
  const fns = Object.values(mod).filter((v) => typeof v === "function");
  assert.equal(fns.length, 1);
  assert.equal(typeof mod.CloudflareWorkersAIPlugin, "function");
});

test("config registers static models without any network call", async () => {
  const fetchImpl = mockFetch(async () => {
    throw new Error("config must not touch the network");
  });
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl }));
  const cfg = {};
  await plugin.config(cfg);
  const p = cfg.provider["cloudflare-workers-ai"];
  assert.ok(p);
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(p.api, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/v1`);
  assert.ok(p.models[DEEPSEEK_1214], "latest DeepSeek is in the static fallback");
  assert.match(p.models[DEEPSEEK_1214].name, /\(Paid\)$/);
  assert.equal(p.models[DEEPSEEK_1214].tool_call, true);
  assert.equal(p.models[DEEPSEEK_1214].reasoning, true);
  assert.deepEqual(p.models[DEEPSEEK_1214].modalities.input, ["text", "image"]);
  assert.equal(p.models[KNOWN_MODEL].limit.context, 24000);
});

test("init succeeds without accountId option and keeps the template placeholder", async () => {
  const plugin = await CloudflareWorkersAIPlugin({}, { verifyToken: false, fetchImpl: mockFetch(async () => new Response("{}")) });
  const cfg = {};
  await plugin.config(cfg);
  const p = cfg.provider["cloudflare-workers-ai"];
  assert.ok(p);
  assert.match(p.api, /\$\{CLOUDFLARE_ACCOUNT_ID\}/);
  assert.ok(Object.keys(p.models).length > 0);
});

test("static catalog covers the official text-generation models with explicit capabilities", async () => {
  assert.ok(Object.keys(STATIC_MODEL_DEFS).length >= 40);
  const deepseek = STATIC_MODEL_DEFS[DEEPSEEK_1214];
  assert.equal(deepseek.context, 1048576);
  assert.equal(deepseek.tool_call, true);
  assert.equal(deepseek.reasoning, true);
  assert.equal(deepseek.vision, true);
  assert.equal(deepseek.paid, true);
  for (const def of Object.values(STATIC_MODEL_DEFS)) {
    assert.equal(typeof def.tool_call, "boolean");
    assert.equal(typeof def.reasoning, "boolean");
    assert.equal(typeof def.vision, "boolean");
    assert.equal(typeof def.paid, "boolean");
    assert.ok(def.context > 0);
  }
});

test("provider.models declares all five modality booleans and top-level toolcall", async () => {
  const plugin = await CloudflareWorkersAIPlugin({}, opts({
    fetchImpl: mockFetch(async () => new Response("boom", { status: 500 })),
  }));
  const models = await plugin.provider.models({ models: {} }, { auth: { key: "tok", metadata: { accountId: ACCOUNT_ID } } });
  const m = models[KNOWN_MODEL];
  assert.equal(typeof m.toolcall, "boolean");
  for (const key of ["text", "image", "audio", "video", "pdf"]) {
    assert.equal(typeof m.capabilities.input[key], "boolean", `input.${key}`);
    assert.equal(typeof m.capabilities.output[key], "boolean", `output.${key}`);
  }
  assert.equal(models[Symbol.for("magpie.fellBack")], true);
});

test("authorize rejects empty token, bad account id and missing account id", async () => {
  const plugin = await CloudflareWorkersAIPlugin({}, opts());
  const method = plugin.auth.methods[0];
  assert.deepEqual(await method.authorize({ token: "" }), { type: "failed", error: "API Token required" });
  assert.match((await method.authorize({ token: "tok", accountId: "xyz" })).error, /32 hex/);
  const noAccount = await CloudflareWorkersAIPlugin({}, { verifyToken: false, fetchImpl: mockFetch(async () => new Response("{}")) });
  assert.match((await noAccount.auth.methods[0].authorize({ token: "tok" })).error, /Account ID required/);
});

test("authorize accepts valid credentials and writes type last with account identity", async () => {
  const plugin = await CloudflareWorkersAIPlugin({}, opts());
  const result = await plugin.auth.methods[0].authorize({ token: "tok", accountId: ACCOUNT_ID });
  assert.equal(result.type, "success");
  assert.equal(Object.keys(result).at(-1), "type");
  assert.equal(result.key, "tok");
  assert.equal(result.uid, ACCOUNT_ID);
  assert.equal(result.metadata.accountId, ACCOUNT_ID);
  assert.ok(result.accountId);
});

test("authorize rejects a token Cloudflare verifies as invalid, but not a network failure", async () => {
  const rejected = await CloudflareWorkersAIPlugin({}, opts({
    verifyToken: true,
    fetchImpl: mockFetch(async (url) => {
      if (url.includes("/user/tokens/verify")) return new Response("{}", { status: 401 });
      return new Response("{}");
    }),
  }));
  assert.match((await rejected.auth.methods[0].authorize({ token: "tok", accountId: ACCOUNT_ID })).error, /rejected/);

  const offline = await CloudflareWorkersAIPlugin({}, opts({
    verifyToken: true,
    fetchImpl: mockFetch(async () => {
      throw new Error("offline");
    }),
  }));
  assert.equal((await offline.auth.methods[0].authorize({ token: "tok", accountId: ACCOUNT_ID })).type, "success");
});

test("unauthenticated loader answers 401 with sign-in expired and never calls upstream", async () => {
  const fetchImpl = mockFetch(async () => new Response("{}"));
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl }));
  const loader = await plugin.auth.loader(async () => null);
  const resp = await loader.fetch("https://api.cloudflare.com/client/v4/accounts/x/ai/v1/chat/completions", { method: "POST", body: "{}" });
  assert.equal(resp.status, 401);
  assert.equal(resp.headers.get("x-magpie-sign-in"), "expired");
  assert.equal(fetchImpl.calls.length, 0);
});

test("loader rejects an invalid account id with 400", async () => {
  const plugin = await CloudflareWorkersAIPlugin({}, opts());
  const loader = await plugin.auth.loader(async () => ({ key: "tok", metadata: { accountId: "bad" } }));
  const resp = await loader.fetch("https://api.cloudflare.com/client/v4/accounts/bad/ai/v1/chat/completions", { method: "POST", body: "{}" });
  assert.equal(resp.status, 400);
});

test("loader forwards chat with bearer token, accept header and include_usage", async () => {
  let seen;
  const fetchImpl = mockFetch(async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  });
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl }));
  const loader = await loaderFor(plugin);
  const req = new Request(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream", "cf-aig-authorization": "z" },
    body: JSON.stringify({ model: KNOWN_MODEL, messages: [], stream: true }),
  });
  const resp = await loader.fetch(req, {});
  assert.equal(resp.status, 200);
  assert.equal(seen.init.headers.get("authorization"), "Bearer tok");
  assert.equal(seen.init.headers.get("accept"), "text/event-stream");
  assert.equal(seen.init.headers.get("cf-aig-authorization"), "z");
  const sent = JSON.parse(seen.init.body);
  assert.equal(sent.stream_options.include_usage, true);
});

test("loader returns a model-level 404 for unknown chat models instead of throwing", async () => {
  const plugin = await CloudflareWorkersAIPlugin({}, opts());
  const loader = await loaderFor(plugin);
  const resp = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "@cf/nope" }),
  });
  assert.equal(resp.status, 404);
  assert.equal(resp.headers.get("x-magpie-sign-in"), "kept");
  const body = await resp.json();
  assert.equal(body.error.code, "model_unavailable");
});

test("allowUnknownModels forwards models absent from the catalog", async () => {
  let seen;
  const fetchImpl = mockFetch(async (url, init) => {
    seen = { url, body: init.body };
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl, allowUnknownModels: true }));
  const loader = await loaderFor(plugin);
  const resp = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "@cf/brand-new" }),
  });
  assert.equal(resp.status, 200);
  assert.equal(JSON.parse(seen.body).model, "@cf/brand-new");
});

test("429 code 3036 gets Retry-After until next UTC midnight and strips compression headers", async () => {
  const fetchImpl = mockFetch(async () => new Response(JSON.stringify({ success: false, errors: [{ code: 3036, message: "used up your daily free allocation" }] }), {
    status: 429,
    headers: { "content-type": "application/json", "content-encoding": "gzip", "content-length": "999" },
  }));
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl }));
  const loader = await loaderFor(plugin);
  const resp = await loader.fetch(`${loader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: KNOWN_MODEL }) });
  assert.equal(resp.status, 429);
  assert.equal(resp.headers.get("x-magpie-sign-in"), "kept");
  assert.equal(resp.headers.get("content-encoding"), null);
  assert.equal(resp.headers.get("content-length"), null);
  const retry = Number(resp.headers.get("retry-after"));
  assert.ok(retry > 0 && retry <= 86400);
});

test("a plain 429 keeps a short Retry-After, not a day-long one", async () => {
  const fetchImpl = mockFetch(async () => new Response(JSON.stringify({ errors: [{ code: 3040, message: "capacity" }] }), {
    status: 429,
    headers: { "content-type": "application/json" },
  }));
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl }));
  const loader = await loaderFor(plugin);
  const resp = await loader.fetch(`${loader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: KNOWN_MODEL }) });
  assert.equal(resp.status, 429);
  assert.equal(Number(resp.headers.get("retry-after")), 30);
});

test("401 is marked expired; 403 paid-plan and 410 deprecated become model-level 404", async () => {
  const cases = [
    { status: 401, body: { errors: [{ code: 10000, message: "Authentication error" }] }, expect: 401, signIn: "expired" },
    { status: 403, body: { errors: [{ code: 5035, message: "Workers Paid required" }] }, expect: 404, signIn: "kept" },
    { status: 410, body: { errors: [{ code: 5028, message: "deprecated" }] }, expect: 404, signIn: "kept" },
  ];
  for (const c of cases) {
    const fetchImpl = mockFetch(async () => new Response(JSON.stringify(c.body), { status: c.status, headers: { "content-type": "application/json" } }));
    const plugin = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl }));
    const loader = await loaderFor(plugin);
    const resp = await loader.fetch(`${loader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: KNOWN_MODEL }) });
    assert.equal(resp.status, c.expect);
    assert.equal(resp.headers.get("x-magpie-sign-in"), c.signIn);
  }
});

test("network failure is 503 kept, cancellation is 499, timeout is 504", async () => {
  const failing = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl: mockFetch(async () => { throw new Error("boom"); }) }));
  const loader = await loaderFor(failing);
  const resp = await loader.fetch(`${loader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: KNOWN_MODEL }) });
  assert.equal(resp.status, 503);
  assert.equal(resp.headers.get("x-magpie-sign-in"), "kept");
  assert.equal(resp.headers.get("retry-after"), "5");

  const controller = new AbortController();
  controller.abort();
  let called = 0;
  const cancelled = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl: mockFetch(async () => { called++; return new Response("{}"); }) }));
  const loader2 = await loaderFor(cancelled);
  const resp2 = await loader2.fetch(`${loader2.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: KNOWN_MODEL }), signal: controller.signal });
  assert.equal(resp2.status, 499);
  assert.equal(called, 0);

  const hanging = await CloudflareWorkersAIPlugin({}, opts({ timeoutMs: 20, fetchImpl: mockFetch(() => new Promise(() => {})) }));
  const loader3 = await loaderFor(hanging);
  const resp3 = await loader3.fetch(`${loader3.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: KNOWN_MODEL }) });
  assert.equal(resp3.status, 504);
});

test("SSE responses pass through unchanged when the idle watchdog is disabled", async () => {
  const sse = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n';
  const fetchImpl = mockFetch(async () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }));
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl, idleTimeoutMs: 0 }));
  const loader = await loaderFor(plugin);
  const resp = await loader.fetch(`${loader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: KNOWN_MODEL, stream: true }) });
  assert.equal(resp.headers.get("content-type"), "text/event-stream");
  assert.equal(await resp.text(), sse);
});

test("SSE idle watchdog surfaces a timeout instead of silently truncating", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[]}\n\n'));
      // never close
    },
  });
  const fetchImpl = mockFetch(async () => new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }));
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl, idleTimeoutMs: 30 }));
  const loader = await loaderFor(plugin);
  const resp = await loader.fetch(`${loader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: KNOWN_MODEL, stream: true }) });
  const reader = resp.body.getReader();
  await reader.read();
  await assert.rejects(() => reader.read(), /upstream_idle_timeout/);
});

test("200 JSON business-error envelopes are normalized, not swallowed as content", async () => {
  const fetchImpl = mockFetch(async () => new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }), {
    status: 200,
    headers: { "content-type": "application/json", "content-encoding": "gzip" },
  }));
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl }));
  const loader = await loaderFor(plugin);
  const resp = await loader.fetch(`${loader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: KNOWN_MODEL }) });
  assert.equal(resp.status, 502);
  assert.equal(resp.headers.get("content-encoding"), null);
  const body = await resp.json();
  assert.match(body.error.message, /Authentication error/);
});

test("embeddinggemma-2 reroutes to /ai/run and unwraps result, stripping compression headers", async () => {
  const payload = { object: "list", data: [{ object: "embedding", index: 0, embedding: [0.1] }] };
  let seen;
  const fetchImpl = mockFetch(async (url, init) => {
    seen = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ result: payload, success: true, errors: [], messages: [] }), {
      status: 200,
      headers: { "content-type": "application/json", "content-length": "999", "content-encoding": "gzip" },
    });
  });
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ fetchImpl }));
  const loader = await loaderFor(plugin);
  const resp = await loader.fetch(`${loader.baseURL}/embeddings`, { method: "POST", body: JSON.stringify({ model: "@cf/google/embeddinggemma-2", input: ["test"] }) });
  assert.equal(seen.url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/@cf/google/embeddinggemma-2`);
  assert.deepEqual(await resp.json(), payload);
  assert.equal(resp.headers.get("content-length"), null);
  assert.equal(resp.headers.get("content-encoding"), null);
});

test("usage reports the free allowance with real used neurons and free flag on Free plan", async () => {
  const id = acct(1);
  const fetchImpl = mockFetch(async (url) => {
    if (url.endsWith(`/accounts/${id}`)) return new Response(JSON.stringify({ result: { plan: { name: "Workers Free" } } }));
    if (url.endsWith("/graphql")) return new Response(JSON.stringify({ data: { viewer: { accounts: [{ aiInferenceAdaptiveGroups: [{ sum: { totalNeurons: 2500 } }] }] } } }));
    return new Response("{}");
  });
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ accountId: id, fetchImpl }));
  const usage = await plugin.auth.usage(async () => ({ key: "tok", metadata: { accountId: id } }));
  const w = usage.windows[0];
  assert.equal(usage.plan, "Workers Free");
  assert.equal(w.amount, 2500);
  assert.equal(w.used, 25);
  assert.equal(w.free, true);
  assert.equal(w.aside, false);
  assert.equal(w.limit, 10000);
});

test("usage keeps paid accounts routable and unknown usage display-only", async () => {
  const id = acct(2);
  const paid = await CloudflareWorkersAIPlugin({}, opts({
    accountId: id,
    fetchImpl: mockFetch(async (url) => {
      if (url.endsWith(`/accounts/${id}`)) return new Response(JSON.stringify({ result: { plan: { name: "Workers Paid" } } }));
      return new Response(JSON.stringify({ data: { viewer: { accounts: [{ aiInferenceAdaptiveGroups: [{ sum: { totalNeurons: 12000 } }] }] } } }));
    }),
  }));
  const w = (await paid.auth.usage(async () => ({ key: "tok", metadata: { accountId: id } }))).windows[0];
  assert.equal(w.used, 100);
  assert.equal(w.aside, true);

  const id2 = acct(3);
  const unknown = await CloudflareWorkersAIPlugin({}, opts({
    accountId: id2,
    fetchImpl: mockFetch(async (url) => {
      if (url.endsWith(`/accounts/${id2}`)) return new Response(JSON.stringify({ result: { plan: { name: "Workers Free" } } }));
      return new Response(JSON.stringify({ errors: [{ message: "no scope" }] }));
    }),
  }));
  const w2 = (await unknown.auth.usage(async () => ({ key: "tok", metadata: { accountId: id2 } }))).windows[0];
  assert.equal(w2.amount, null);
  assert.equal(w2.used, undefined);
  assert.ok(w2.display);
});

test("usage caches successful reads and dedupes inflight calls per account", async () => {
  const id = acct(4);
  let calls = 0;
  const fetchImpl = mockFetch(async (url) => {
    calls++;
    if (url.endsWith(`/accounts/${id}`)) return new Response(JSON.stringify({ result: { plan: { name: "Workers Free" } } }));
    return new Response(JSON.stringify({ data: { viewer: { accounts: [{ aiInferenceAdaptiveGroups: [] }] } } }));
  });
  const plugin = await CloudflareWorkersAIPlugin({}, opts({ accountId: id, fetchImpl }));
  const auth = async () => ({ key: "tok", metadata: { accountId: id } });
  const [a, b] = await Promise.all([plugin.auth.usage(auth), plugin.auth.usage(auth)]);
  assert.equal(a.windows[0].amount, 0);
  assert.equal(b.windows[0].amount, 0);
  const afterFirst = calls;
  await plugin.auth.usage(auth);
  assert.equal(calls, afterFirst, "second read within TTL must hit cache");
});

test("provider.models merges live catalog over static fallback and rewrites per-account base URL", async () => {
  const other = acct(5);
  const plugin = await CloudflareWorkersAIPlugin({}, opts());
  const models = await plugin.provider.models({ models: {} }, { auth: { key: "tok", metadata: { accountId: other } } });
  assert.ok(models["@cf/example/live-only"], "live model present");
  assert.ok(models[DEEPSEEK_1214], "static model kept");
  assert.equal(models[KNOWN_MODEL].api.url, `https://api.cloudflare.com/client/v4/accounts/${other}/ai/v1`);
  assert.equal(models[DEEPSEEK_1214].api.url, `https://api.cloudflare.com/client/v4/accounts/${other}/ai/v1`);
});

test("static API token declares no refresh hook", async () => {
  const plugin = await CloudflareWorkersAIPlugin({}, opts());
  assert.equal(plugin.auth.refresh, undefined);
  assert.equal(plugin.auth.maxConcurrency, 8);
});
