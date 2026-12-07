import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ColabCliPlugin } from "../index.mjs";
import {
  normalizeAcceleratorInput,
  normalizeShapeInput,
  normalizeVariantInput,
  parseCcuInfoPayload,
} from "../src/console/colab-api.mjs";
import { ColabConsoleManager } from "../src/console/manager.mjs";
import { dispatchConsoleTool } from "../src/console/mcp-server.mjs";
import { startConsoleServer } from "../src/console/server.mjs";
import { MultiAccountTokenStore } from "../src/console/token-store.mjs";

function makeFakeConfigDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-console-test-"));
  const colabDir = path.join(root, "colab-cli");
  const dataDir = path.join(root, "console-data");
  fs.mkdirSync(path.join(colabDir, "accounts", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(colabDir, "accounts", "beta"), { recursive: true });

  const futureExpiry = new Date(Date.now() + 3600_000).toISOString();
  const pastExpiry = new Date(Date.now() - 3600_000).toISOString();

  fs.writeFileSync(
    path.join(colabDir, "token.json"),
    JSON.stringify({
      token: "mock-default-token",
      refresh_token: "mock-default-refresh",
      client_id: "mock-client-id",
      client_secret: "mock-client-secret",
      token_uri: "https://oauth2.googleapis.com/token",
      scopes: ["openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/colaboratory"],
      expiry: futureExpiry,
    }),
  );
  fs.writeFileSync(
    path.join(colabDir, "accounts", "alpha", "token.json"),
    JSON.stringify({
      token: "mock-alpha-expired",
      refresh_token: "mock-alpha-refresh",
      client_id: "mock-client-id",
      client_secret: "mock-client-secret",
      token_uri: "https://oauth2.googleapis.com/token",
      scopes: ["openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/colaboratory"],
      expiry: pastExpiry,
    }),
  );
  fs.writeFileSync(
    path.join(colabDir, "accounts", "beta", "token.json"),
    JSON.stringify({
      token: "mock-beta-token",
      refresh_token: "mock-beta-refresh",
      client_id: "mock-client-id",
      token_uri: "https://oauth2.googleapis.com/token",
      scopes: ["openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/colaboratory"],
      expiry: futureExpiry,
    }),
  );
  return { root, colabDir, dataDir };
}

function makeMockFetcher() {
  return async (url, init = {}) => {
    const u = String(url);
    const auth = init?.headers?.Authorization || "";
    if (u.includes("oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({ access_token: "mock-alpha-refreshed", expires_in: 3600 }), { status: 200 });
    }
    if (u.includes("ccu-info")) {
      const bal = auth.includes("default") ? 105.38 : auth.includes("alpha") ? 222.92 : 156.35;
      return new Response(`)]}'\n${JSON.stringify({ currentBalance: bal, consumptionRateHourly: 0, assignmentsCount: auth.includes("alpha") ? 1 : 0 })}`, { status: 200 });
    }
    if (u.includes("/tun/m/assignments")) {
      const assignments = auth.includes("alpha")
        ? [{
            endpoint: "m-s-alpha-1",
            accelerator: "L4",
            variant: 1,
            machineShape: 0,
            runtimeProxyInfo: { url: "https://proxy.example", token: "secret-proxy-token", tokenExpiresInSeconds: 3600 },
          }]
        : [];
      return new Response(`)]}'\n${JSON.stringify({ assignments })}`, { status: 200 });
    }
    if (u.includes("/tun/m/unassign/m-s-alpha-1")) {
      if (!init.method || init.method === "GET") {
        return new Response(`)]}'\n${JSON.stringify({ token: "mock-xsrf" })}`, { status: 200 });
      }
      assert.equal(init.headers["X-Goog-Colab-Token"], "mock-xsrf");
      return new Response(`)]}'\n{}`, { status: 200 });
    }
    if (u.startsWith("https://proxy.example/api/status")) {
      return new Response(JSON.stringify({ kernels: 1, last_activity: new Date().toISOString() }), { status: 200 });
    }
    if (u.startsWith("https://proxy.example/api/colab/resources")) {
      return new Response(`)]}'\n${JSON.stringify({ memory: { totalBytes: 50_000_000_000, freeBytes: 30_000_000_000 }, gpus: [{ name: "NVIDIA L4", memoryUsedBytes: 8_000_000_000, memoryTotalBytes: 24_000_000_000 }] })}`, { status: 200 });
    }
    return new Response(JSON.stringify({ error: { message: `Unhandled URL ${u}` } }), { status: 404 });
  };
}

test("ccu-info XSSI parser and spec normalizers handle Colab responses", () => {
  const parsed = parseCcuInfoPayload(")]}'\n{\"currentBalance\": 222.92, \"consumptionRateHourly\": 1.85, \"assignmentsCount\": 1}");
  assert.equal(parsed.balance, 222.92);
  assert.equal(parsed.hourly_rate, 1.85);
  assert.equal(parsed.assignments_count, 1);
  assert.equal(normalizeAcceleratorInput("NVIDIA_L4"), "L4");
  assert.equal(normalizeAcceleratorInput("cpu"), "NONE");
  assert.equal(normalizeVariantInput("", "L4"), "GPU");
  assert.equal(normalizeVariantInput("", "V5E1"), "TPU");
  assert.equal(normalizeShapeInput("SHAPE_HIGHMEM"), "HIGHMEM");
});

test("MultiAccountTokenStore discovers accounts, refreshes expired token atomically, and redacts secrets", async (t) => {
  const { root, colabDir } = makeFakeConfigDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new MultiAccountTokenStore({ configDir: colabDir, fetcher: makeMockFetcher() });
  const listed = store.listAccounts();
  assert.deepEqual(listed.map((a) => a.id), ["default", "alpha", "beta"]);
  const serialized = JSON.stringify(listed);
  assert.ok(!serialized.includes("mock-default-token"));
  assert.ok(!serialized.includes("mock-alpha-refresh"));
  assert.ok(!serialized.includes("mock-client-secret"));

  const refreshed = await store.getAccessToken("alpha");
  assert.equal(refreshed, "mock-alpha-refreshed");
  const disk = JSON.parse(fs.readFileSync(path.join(colabDir, "accounts", "alpha", "token.json"), "utf8"));
  assert.equal(disk.token, "mock-alpha-refreshed");
  assert.equal(disk.refresh_token, "mock-alpha-refresh");
});

test("Standalone Console server, bridge.json, CSRF guard, MCP dispatch, and Magpie enableConsoleTools work end-to-end", async (t) => {
  const { root, colabDir, dataDir } = makeFakeConfigDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const mgr = new ColabConsoleManager({
    dataDir,
    configDir: colabDir,
    fetcher: makeMockFetcher(),
    startTimers: false,
  });
  const srv = await startConsoleServer({ port: 0, manager: mgr, writeBridge: true });
  t.after(() => srv.close());

  // 1. Serves HTML UI
  const uiRes = await fetch(`${srv.url}/`);
  assert.equal(uiRes.status, 200);
  assert.ok((await uiRes.text()).includes("Magpie Colab Console"));

  // 2. Rejects cross-origin POST without token
  const csrfRes = await fetch(`${srv.url}/api/overview`, {
    method: "POST",
    headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(csrfRes.status, 403);

  // 3. Overview aggregates all 3 accounts and strips proxy tokens
  const ov = await dispatchConsoleTool("colab_console_overview", { refresh: true }, { bridgePath: mgr.bridgePath });
  assert.equal(ov.summary.account_count, 3);
  assert.equal(ov.summary.best_account, "alpha");
  assert.equal(ov.summary.total_balance_cu, Number((105.38 + 222.92 + 156.35).toFixed(2)));
  assert.equal(ov.summary.total_active_runtimes, 1);
  assert.ok(!JSON.stringify(ov).includes("secret-proxy-token"));

  // 4. Delete runtime via MCP bridge (XSRF unassign handshake)
  const del = await dispatchConsoleTool("colab_runtime_delete", { account: "alpha", name: "m-s-alpha-1" }, { bridgePath: mgr.bridgePath });
  assert.equal(del.ok, true);
  assert.equal(del.deleted, "m-s-alpha-1");

  // 5. Magpie plugin exposes 9 tools when enableConsoleTools=true and 2 by default
  const defaultHooks = await ColabCliPlugin({});
  assert.equal(Object.keys(defaultHooks.tool).length, 2);
  const fullHooks = await ColabCliPlugin({}, { enableConsoleTools: true, consoleBridgePath: mgr.bridgePath });
  assert.equal(Object.keys(fullHooks.tool).length, 9);
  const viaMagpie = JSON.parse(await fullHooks.tool.console_overview.execute({ refresh: false }));
  assert.equal(viaMagpie.summary.account_count, 3);
});

test("Console server supports Magpie sandboxed iframe (Origin: null + injected token) while rejecting external origins", async () => {
  const { root, colabDir, dataDir } = makeFakeConfigDir();
  const mgr = new ColabConsoleManager({
    dataDir,
    configDir: colabDir,
    fetcher: makeMockFetcher(),
    startTimers: false,
  });
  const srv = await startConsoleServer({ port: 0, manager: mgr, writeBridge: true });
  try {
    // GET / injects per-session token and never emits CORS headers
    const pageRes = await fetch(`${srv.url}/`, { headers: { Origin: "null" } });
    assert.equal(pageRes.status, 200);
    assert.equal(pageRes.headers.get("access-control-allow-origin"), null);
    const html = await pageRes.text();
    assert.ok(html.includes(`window.__CONSOLE_TOKEN__=${JSON.stringify(srv.token)}`));

    // OPTIONS preflight from sandboxed iframe succeeds
    const preflight = await fetch(`${srv.url}/api/overview`, {
      method: "OPTIONS",
      headers: { Origin: "null", "Access-Control-Request-Headers": "content-type, x-console-token" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "null");
    assert.ok(preflight.headers.get("access-control-allow-headers").includes("x-console-token"));

    // Sandboxed iframe without token is rejected
    const noTokSnap = await fetch(`${srv.url}/api/snapshot`, { headers: { Origin: "null" } });
    assert.equal(noTokSnap.status, 403);
    const noTokPost = await fetch(`${srv.url}/api/overview`, {
      method: "POST",
      headers: { Origin: "null", "Content-Type": "application/json" },
      body: JSON.stringify({ refresh: false }),
    });
    assert.equal(noTokPost.status, 403);

    // Sandboxed iframe with token succeeds and echoes Access-Control-Allow-Origin: null
    const okSnap = await fetch(`${srv.url}/api/snapshot`, {
      headers: { Origin: "null", "x-console-token": srv.token },
    });
    assert.equal(okSnap.status, 200);
    assert.equal(okSnap.headers.get("access-control-allow-origin"), "null");
    const snapJson = await okSnap.json();
    assert.equal(snapJson.summary.account_count, 3);

    const okPost = await fetch(`${srv.url}/api/overview`, {
      method: "POST",
      headers: { Origin: "null", "Content-Type": "application/json", "x-console-token": srv.token },
      body: JSON.stringify({ refresh: false }),
    });
    assert.equal(okPost.status, 200);
    assert.equal(okPost.headers.get("access-control-allow-origin"), "null");

    // SSE with ?token= succeeds for sandboxed iframe
    const ac = new AbortController();
    const sseRes = await fetch(`${srv.url}/api/events?token=${encodeURIComponent(srv.token)}`, {
      headers: { Origin: "null" },
      signal: ac.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.equal(sseRes.headers.get("access-control-allow-origin"), "null");
    assert.ok((sseRes.headers.get("content-type") || "").includes("text/event-stream"));
    ac.abort();

    // External site is rejected EVEN WITH the valid token
    const evilWithToken = await fetch(`${srv.url}/api/overview`, {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json", "x-console-token": srv.token },
      body: JSON.stringify({ refresh: false }),
    });
    assert.equal(evilWithToken.status, 403);
  } finally {
    await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("ColabCliPlugin auth & usage auto-discover local colab-cli accounts when options.accounts is empty", async () => {
  const { root, colabDir, dataDir } = makeFakeConfigDir();
  const prevDir = process.env.COLAB_CLI_CONFIG_DIR;
  process.env.COLAB_CLI_CONFIG_DIR = colabDir;
  const mgr = new ColabConsoleManager({
    dataDir,
    configDir: colabDir,
    fetcher: makeMockFetcher(),
    startTimers: false,
  });
  const srv = await startConsoleServer({ port: 0, manager: mgr, writeBridge: true });
  try {
    const hooks = await ColabCliPlugin({}, { consoleBridgePath: mgr.bridgePath });
    // methods[0] is native Browser OAuth when options.accounts is empty; methods[1] links existing local accounts
    assert.equal(hooks.auth.methods.length, 2);
    assert.ok(hooks.auth.methods[0].label.includes("Google"));
    const method = hooks.auth.methods[1];
    // Blank input auto-selects "default"
    const defAuth = await (await method.authorize({ profileId: "" })).callback();
    assert.equal(defAuth.accountId, "default");
    assert.equal(defAuth.profileId, "default");
    // Specific discovered account works
    const alphaAuth = await (await method.authorize({ profileId: "alpha" })).callback();
    assert.equal(alphaAuth.accountId, "alpha");
    // Unknown account fails with discovered hint
    const missing = await method.authorize({ profileId: "nonexistent" });
    assert.equal(missing.type, "failed");
    assert.ok(missing.error.includes("alpha"));
    // auth.usage reports live CU balance from console bridge
    const usage = await hooks.auth.usage(async () => ({ profileId: "alpha" }));
    assert.equal(usage.user, "alpha");
    assert.equal(usage.windows[0].balance, 222.92);
    assert.equal(usage.windows[0].unit, "CU");
  } finally {
    if (prevDir === undefined) delete process.env.COLAB_CLI_CONFIG_DIR;
    else process.env.COLAB_CLI_CONFIG_DIR = prevDir;
    await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Console GUI OAuth PKCE flow supports both loopback redirect and manual callback URL without leaking secrets", async () => {
  const { root, colabDir, dataDir } = makeFakeConfigDir();
  const oauthMockFetcher = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({
        access_token: "ya29.mock-fresh-access",
        refresh_token: "1//mock-fresh-refresh",
        expires_in: 3600,
        scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/colaboratory",
      }), { status: 200 });
    }
    if (u.includes("googleapis.com/oauth2/v2/userinfo")) {
      return new Response(JSON.stringify({ email: "newuser@example.com" }), { status: 200 });
    }
    return makeMockFetcher()(url, init);
  };
  const mgr = new ColabConsoleManager({
    dataDir,
    configDir: colabDir,
    fetcher: oauthMockFetcher,
    startTimers: false,
  });
  const srv = await startConsoleServer({ port: 0, manager: mgr, writeBridge: true });
  try {
    // 1. Start OAuth login via Console API (no browser spawn in test)
    const startRes = await fetch(`${srv.url}/api/oauth/start`, {
      method: "POST",
      headers: { Origin: "null", "Content-Type": "application/json", "x-console-token": srv.token },
      body: JSON.stringify({ alias: "", open_browser: false }),
    });
    assert.equal(startRes.status, 200);
    const started = await startRes.json();
    assert.equal(started.ok, true);
    assert.equal(started.oauth.active, true);
    assert.ok(started.oauth.auth_url.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"));
    const authUrl = new URL(started.oauth.auth_url);
    assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
    const redirectUri = authUrl.searchParams.get("redirect_uri");
    const state = authUrl.searchParams.get("state");

    // 2. Complete via manual callback URL submission (same as Gemini CLI paste fallback)
    const completeRes = await fetch(`${srv.url}/api/oauth/complete`, {
      method: "POST",
      headers: { Origin: "null", "Content-Type": "application/json", "x-console-token": srv.token },
      body: JSON.stringify({ callback_url: `${redirectUri}?code=mock-auth-code&state=${state}` }),
    });
    assert.equal(completeRes.status, 200);
    const completed = await completeRes.json();
    assert.equal(completed.ok, true);
    assert.equal(completed.account_id, "newuser");
    assert.equal(completed.email, "newuser@example.com");
    // Ensure zero secrets leaked in API response
    assert.ok(!JSON.stringify(completed).includes("ya29.mock-fresh-access"));
    assert.ok(!JSON.stringify(completed).includes("1//mock-fresh-refresh"));

    // 3. Verify token was saved atomically into colab-cli accounts directory and discovered immediately
    const savedPath = path.join(colabDir, "accounts", "newuser", "token.json");
    assert.ok(fs.existsSync(savedPath));
    assert.ok(mgr.listAccounts().some((a) => a.id === "newuser" && a.authenticated));
  } finally {
    await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
