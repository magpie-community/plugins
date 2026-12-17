import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MonidTools } from "../index.mjs";

const dirs = [];
const previousFetch = globalThis.fetch;

function home() {
  const dir = mkdtempSync(join(tmpdir(), "monid-plugin-"));
  dirs.push(dir);
  return dir;
}

function input(directory = home()) {
  return {
    directory,
    client: { auth: { set: async () => {} } },
  };
}

function ctx(extra = {}) {
  return { abort: new AbortController().signal, ...extra };
}

function sse(payload) {
  return `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
}

afterEach(() => {
  globalThis.fetch = previousFetch;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("exports the official MCP tool set and sign-in hooks", async () => {
  const plugin = await MonidTools(input());
  const cfg = { provider: {} };
  await plugin.config(cfg);
  assert.deepEqual(cfg.provider.monid, { name: "Monid", models: {} });
  assert.equal(plugin.auth.provider, "monid");
  assert.deepEqual(
    plugin.auth.methods.map((method) => method.type),
    ["oauth", "api"],
  );
  assert.equal(typeof plugin.auth.methods[0].authorize, "function");
  assert.equal(typeof plugin.auth.refresh, "function");

  const official = JSON.parse(readFileSync(new URL("../src/tools.json", import.meta.url), "utf8"));
  const expected = official.map((tool) => tool.name.replace(/^monid_/, "")).sort();
  assert.deepEqual(Object.keys(plugin.tool).sort(), expected);
  assert.equal(Object.keys(plugin.tool).length, 18);

  for (const [name, tool] of Object.entries(plugin.tool)) {
    assert.match(name, /^[A-Za-z0-9_-]{1,48}$/);
    assert.equal(typeof tool.description, "string");
    assert.ok(tool.description.length > 0);
    assert.equal(typeof tool.args, "object");
    assert.equal(typeof tool.execute, "function");
  }
});

test("calls the remote MCP server with an API key and returns content", async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(
      sse({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [{ type: "text", text: '{"results":[]}' }],
          structuredContent: { results: [] },
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
  };

  const plugin = await MonidTools(input(), {
    apiKey: "monid_live_test_secret_1234567890",
    mcpUrl: "http://127.0.0.1:9999/v1",
  });
  const result = await plugin.tool.discover.execute({ query: "weather", limit: 2 }, ctx());
  assert.deepEqual(result, {
    content: [{ type: "text", text: '{"results":[]}' }],
    structuredContent: { results: [] },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:9999/v1");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer monid_live_test_secret_1234567890");
  assert.equal(calls[0].init.headers["MCP-Protocol-Version"], "2025-11-25");
  assert.match(calls[0].init.headers["User-Agent"], /^monid-magpie\//);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.method, "tools/call");
  assert.equal(body.params.name, "monid_discover");
  assert.deepEqual(body.params.arguments, { query: "weather", limit: 2 });
});

test("plain JSON MCP replies and ctx.getAuth account tokens work", async () => {
  let seenAuth = "";
  globalThis.fetch = async (url, init) => {
    seenAuth = init.headers.Authorization;
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: '{"balance":{"value":1}}' }] },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  const plugin = await MonidTools(input());
  const result = await plugin.tool.balance.execute({}, ctx({
    getAuth: async () => ({ type: "oauth", access: "oauth-access-token" }),
  }));
  assert.equal(seenAuth, "Bearer oauth-access-token");
  assert.equal(result.content[0].text, '{"balance":{"value":1}}');
});

test("MCP isError and HTTP 401 fail the tool call", async () => {
  globalThis.fetch = async () =>
    new Response(
      sse({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [{ type: "text", text: '{"error":"Run nope not found","errorCode":"NOT_FOUND"}' }],
          isError: true,
        },
      }),
      { status: 200 },
    );
  const plugin = await MonidTools(input(), { apiKey: "monid_live_test_secret_1234567890" });
  await assert.rejects(
    () => plugin.tool.get_run.execute({ runId: "nope" }, ctx()),
    /Monid tool failed.*NOT_FOUND/,
  );

  globalThis.fetch = async () => new Response("unauthorized", { status: 401 });
  await assert.rejects(
    () => plugin.tool.balance.execute({}, ctx()),
    (error) => error.status === 401 && /refused/.test(error.message),
  );
});

test("reads API-key sign-ins from plugin-auth.json and MONID_API_KEY", async () => {
  const directory = home();
  writeFileSync(
    join(directory, "plugin-auth.json"),
    JSON.stringify({ monid: { type: "api", key: "monid_live_from_auth_file_123456" } }),
  );
  let seenAuth = "";
  globalThis.fetch = async (url, init) => {
    seenAuth = init.headers.Authorization;
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "ok" }] } }),
      { status: 200 },
    );
  };

  const plugin = await MonidTools(input(directory));
  await plugin.tool.balance.execute({}, ctx());
  assert.equal(seenAuth, "Bearer monid_live_from_auth_file_123456");

  const previousEnv = process.env.MONID_API_KEY;
  process.env.MONID_API_KEY = "monid_live_from_env_1234567890";
  try {
    const fromEnv = await MonidTools(input());
    await fromEnv.tool.balance.execute({}, ctx());
    assert.equal(seenAuth, "Bearer monid_live_from_env_1234567890");
  } finally {
    if (previousEnv === undefined) delete process.env.MONID_API_KEY;
    else process.env.MONID_API_KEY = previousEnv;
  }
});

test("usage reports the wallet balance and held funds", async () => {
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [{ type: "text", text: "{}" }],
          structuredContent: {
            balance: { value: 1, currency: "USD" },
            held: { value: 0.125, currency: "USD" },
          },
        },
      }),
      { status: 200 },
    );
  };
  const plugin = await MonidTools(input(), { apiKey: "monid_live_test_secret_1234567890" });
  const usage = await plugin.auth.usage(
    async () => ({ type: "api", key: "monid_live_test_secret_1234567890" }),
    {},
    {},
  );
  assert.equal(bodies[0].params.name, "monid_balance");
  assert.equal(usage.plan, "Monid");
  assert.equal(usage.balance, undefined);
  assert.deepEqual(usage.windows[0], {
    name: "Wallet",
    balance: 1,
    unit: "USD",
    balanceText: "$1.00",
  });
  assert.equal(usage.windows[1].name, "Held");
  assert.equal(usage.windows[1].amount, 0.125);
  assert.equal(usage.windows[1].display, "$0.13");
});

test("usage reports a refused sign-in", async () => {
  globalThis.fetch = async () => new Response("no", { status: 401 });
  const plugin = await MonidTools(input(), { apiKey: "monid_live_test_secret_1234567890" });
  const usage = await plugin.auth.usage(
    async () => ({ type: "api", key: "monid_live_test_secret_1234567890" }),
    {},
    {},
  );
  assert.equal(usage.signIn, "expired");
  assert.equal(usage.windows.length, 0);
  assert.match(usage.error, /refused/);
});

test("refreshes an expired OAuth token and saves it through client.auth.set", async () => {
  const saved = [];
  const client = { auth: { set: async (payload) => saved.push(payload) } };
  const dir = home();
  writeFileSync(
    join(dir, "plugin-auth.json"),
    JSON.stringify({
      monid: {
        type: "oauth",
        access: "expired-access",
        refresh: "refresh-token-1",
        expires: Date.now() - 1000,
        clientId: "client-1",
        tokenEndpoint: "https://clerk.app.monid.ai/oauth/token",
        issuer: "https://clerk.app.monid.ai",
      },
    }),
  );
  let tokenRequests = 0;
  let seenAuth = "";
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/oauth/token")) {
      tokenRequests += 1;
      return new Response(
        JSON.stringify({
          access_token: "fresh-access",
          refresh_token: "refresh-token-2",
          expires_in: 3600,
          token_type: "Bearer",
        }),
        { status: 200 },
      );
    }
    seenAuth = init.headers.Authorization;
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "ok" }] } }),
      { status: 200 },
    );
  };
  const plugin = await MonidTools({ directory: dir, client });
  await plugin.tool.balance.execute({}, ctx());
  assert.equal(tokenRequests, 1);
  assert.equal(seenAuth, "Bearer fresh-access");
  assert.equal(saved.length, 1);
  assert.equal(saved[0].path.id, "monid");
  assert.equal(saved[0].body.access, "fresh-access");
  assert.equal(saved[0].body.refresh, "refresh-token-2");
});
