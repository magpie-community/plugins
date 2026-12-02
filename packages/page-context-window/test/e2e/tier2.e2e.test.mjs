import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadBootPage, loadDashboard } from "./helpers/dom-harness.mjs";
import { detectPython, runHudPythonProbe, runHudSelfTest } from "./helpers/hud-probe.mjs";
import { createSandbox, rawHttpRequest } from "./helpers/sandbox.mjs";

let sb = null;
const harnesses = [];

function trackHarness(h) {
  harnesses.push(h);
  return h;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeConvId(suffix) {
  return `22222222-3333-4444-5555-${String(suffix).padStart(12, "0")}`;
}

function isHiddenElement(el) {
  if (!el) return true;
  if (el.hidden) return true;
  if (el.classList.contains("hidden")) return true;
  if (el.style?.display === "none") return true;
  return false;
}

beforeEach(() => {
  sb = createSandbox();
});

afterEach(async () => {
  while (harnesses.length > 0) {
    const h = harnesses.pop();
    try {
      h?.dispose?.();
    } catch {
      // ignore
    }
  }
  if (sb) {
    await sb.cleanup();
    sb = null;
  }
});

describe("Tier 2: Boundary & Corner Cases (60 cases)", () => {
  // =========================================================================
  // F1: Server & Entry Boundary Cases
  // =========================================================================
  test("T2-F01-01: unknown API and static routes return 404 { error: 'not_found' }", async () => {
    const srv = await sb.startPluginServer();
    const rApi = await srv.fetchApi("/api/unknown");
    expect(rApi.status).toBe(404);
    expect(await rApi.json()).toEqual({ error: "not_found" });

    const rStatic = await srv.fetchHtml("/secret.json");
    expect(rStatic.status).toBe(404);
    expect(await rStatic.json()).toEqual({ error: "not_found" });
  });

  test("T2-F01-02: unsupported HTTP methods (DELETE /api/overview, PUT /api/hud) return 404 or 405 with CSP", async () => {
    const srv = await sb.startPluginServer();
    for (const [method, path] of [
      ["DELETE", "/api/overview"],
      ["PUT", "/api/hud"],
    ]) {
      const r = await srv.fetchApi(path, { method });
      expect([404, 405]).toContain(r.status);
      expect(r.headers.get("content-security-policy")).toContain("default-src 'self'");
      const json = await r.json();
      expect(typeof json.error).toBe("string");
    }
  });

  test("T2-F01-03: corrupt config.json falls back cleanly to DEFAULT_CONFIG without crashing", async () => {
    const customRoot = sb.createCustomPluginRoot("{not valid json!!!");
    const srv = await sb.startPluginServer({ pluginRoot: customRoot });
    const r = await srv.fetchApi("/api/overview");
    expect(r.status).toBe(200);
    const data = await r.json();
    expect(data.config.warn_ratio).toBe(0.75);
    expect(data.config.comfort_tokens).toBe(300000);
  });

  test("T2-F01-04: negative and non-numeric ?limit= query params fall back to model limit", async () => {
    const cid = makeConvId(104);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Bad limit param"),
      sb.makeTranscriptStep({ model: "deepseek-chat", inputTokens: 10000, cacheReadTokens: 0, outputTokens: 0 }),
    ]);

    const srv = await sb.startPluginServer();
    for (const badLimit of ["-100", "abc", "0"]) {
      const data = await (await srv.fetchApi(`/api/overview?limit=${badLimit}`)).json();
      expect(data.antigravity.active.limitTokens).toBe(128000);
    }
  });

  test("T2-F01-05: corrupt JSON body on POST /api/hud is handled safely without 500", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const r = await fetch(`${srv.baseUrl}/api/hud`, {
        method: "POST",
        headers: { "X-CW-Token": srv.sessionToken, "Content-Type": "application/json" },
        body: "{bad json",
      });
      expect(r.status).toBeLessThan(500);
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  // =========================================================================
  // F2: Security Perimeter Fault Injection
  // =========================================================================
  test("T2-F02-01: non-loopback, wrong-port, spoofed, and empty Host headers return 403 forbidden_host", async () => {
    const srv = await sb.startPluginServer();
    const badHosts = [
      `evil.com:${srv.port}`,
      "127.0.0.1:9999",
      `127.0.0.1.evil.com:${srv.port}`,
      "",
    ];
    for (const host of badHosts) {
      const r = await rawHttpRequest({
        port: srv.port,
        path: "/api/health",
        headers: { Host: host },
      });
      expect(r.status).toBe(403);
      expect(r.json).toEqual({ error: "forbidden_host" });
    }
  });

  test("T2-F02-02: non-loopback, https-loopback, and spoofed Origin headers return 403 forbidden_origin", async () => {
    const srv = await sb.startPluginServer();
    const badOrigins = [
      "https://evil.com",
      "http://127.0.0.1.evil.com:3425",
      "https://127.0.0.1:3425",
      "http://192.168.1.2:3489",
    ];
    for (const orig of badOrigins) {
      const r = await srv.fetchApi("/api/overview", { headers: { Origin: orig } });
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: "forbidden_origin" });
    }
  });

  test("T2-F02-03: missing, empty, 63-char truncated, and wrong 64-char X-CW-Token return 403 forbidden_token", async () => {
    const srv = await sb.startPluginServer();
    const badTokens = [
      null,
      "",
      srv.sessionToken.slice(0, 63),
      "0".repeat(64),
    ];
    for (const tok of badTokens) {
      const r = await srv.fetchApi("/api/overview", { token: tok });
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: "forbidden_token" });
    }
  });

  test("T2-F02-04: POST /api/hud accepts exact 16384-byte body and rejects 16385-byte body with 413", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const templateLen = Buffer.byteLength('{"action":"stop","pad":""}', "utf-8");
      const exact16K = JSON.stringify({ action: "stop", pad: "a".repeat(16384 - templateLen) });
      const over16K = JSON.stringify({ action: "stop", pad: "a".repeat(16385 - templateLen) });

      expect(Buffer.byteLength(exact16K, "utf-8")).toBe(16384);
      expect(Buffer.byteLength(over16K, "utf-8")).toBe(16385);

      const rOk = await fetch(`${srv.baseUrl}/api/hud`, {
        method: "POST",
        headers: { "X-CW-Token": srv.sessionToken, "Content-Type": "application/json" },
        body: exact16K,
      });
      expect(rOk.status).toBe(200);

      const rOver = await fetch(`${srv.baseUrl}/api/hud`, {
        method: "POST",
        headers: { "X-CW-Token": srv.sessionToken, "Content-Type": "application/json" },
        body: over16K,
      });
      expect(rOver.status).toBe(413);
      const body = await rOver.json();
      expect(body).toMatchObject({ error: "payload_too_large" });
      expect(body.ok === false || body.ok === undefined).toBe(true);
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T2-F02-05: XSS script payload in transcript title is HTML-escaped (no inline script) and GET / has no CORS", async () => {
    const cid = makeConvId(205);
    sb.writeTranscript(cid, [
      sb.makeUserInput('<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>'),
      sb.makeTranscriptStep({ inputTokens: 1000 }),
    ]);

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item").length === 1);

    expect(dash.htmlHeaders["access-control-allow-origin"]).toBeUndefined();
    expect(dash.htmlHeaders["content-security-policy"]).toContain("script-src 'self'");
    expect(dash.window.__xss).toBeUndefined();
    expect(dash.document.querySelectorAll("#agy-conv-list script").length).toBe(0);
    expect(dash.document.querySelectorAll("#agy-conv-list img").length).toBe(0);
  });

  // =========================================================================
  // F3: Proxy & Boot Bridge Boundary Cases
  // =========================================================================
  test("T2-F03-01: page/boot.js 5s timeout in proxy mode renders localized offlineProxy + #boot-retry", async () => {
    const boot = trackHarness(
      await loadBootPage({
        url: "http://127.0.0.1:3425/_magpie/plugin/tok/",
        magpie: {
          ready: Promise.resolve({ dark: false, lang: "zh", tokens: {} }),
          service: "http://127.0.0.1:3425/_magpie/plugin/tok/_magpie/service/",
          options: { get: async () => ({ port: 3489 }) },
        },
        fakeTimers: true,
      }),
    );

    await boot.advanceTime(5100);
    expect(boot.document.getElementById("said").textContent).toContain("通过 Magpie 代理连接上下文监控服务超时");
    const retryBtn = boot.document.getElementById("boot-retry");
    expect(retryBtn).not.toBeNull();
    expect(retryBtn.textContent).toBe("重试");
  });

  test("T2-F03-02: page/boot.js handles rejected window.magpie.ready & options.get gracefully", async () => {
    const boot = trackHarness(
      await loadBootPage({
        url: "http://127.0.0.1:3425/_magpie/plugin/tok/",
        navigatorLanguage: "de-DE",
        magpie: {
          ready: Promise.reject(new Error("bridge failed")),
          service: "",
          options: {
            get: async () => {
              throw new Error("options failed");
            },
          },
        },
        fetchInterceptor: async ({ url }) => {
          if (url === "http://127.0.0.1:3489/api/health") {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          throw new Error(`unexpected fetch: ${url}`);
        },
      }),
    );

    await boot.waitFor(() => boot.navigations.length === 1);
    const target = new URL(boot.navigations[0].url);
    expect(target.origin).toBe("http://127.0.0.1:3489");
    expect(target.searchParams.get("lang")).toBe("de");
  });

  test("T2-F03-03: page/boot.js rejects non-http(s) javascript: scheme in magpie.service", async () => {
    const srv = await sb.startPluginServer();
    const boot = trackHarness(
      await loadBootPage({
        url: "http://127.0.0.1:3425/_magpie/plugin/tok/",
        magpie: {
          ready: Promise.resolve({ dark: false, lang: "en", tokens: {} }),
          service: "javascript:alert(1)",
          options: { get: async () => ({ port: srv.port }) },
        },
      }),
    );

    await boot.waitFor(() => boot.navigations.length === 1);
    expect(boot.navigations[0].url.startsWith(`http://127.0.0.1:${srv.port}/`)).toBe(true);
    expect(boot.navigations[0].url).not.toContain("javascript:");
  });

  test("T2-F03-04: page/boot.js appends & instead of second ? when magpie.service already has query string", async () => {
    const srv = await sb.startPluginServer();
    const proxy = await sb.startProxyServer(srv.port, "/_magpie/plugin/t/_magpie/service/");
    const boot = trackHarness(
      await loadBootPage({
        url: "http://127.0.0.1:3425/_magpie/plugin/t/",
        magpie: {
          ready: Promise.resolve({ dark: true, lang: "en", tokens: {} }),
          service: `${proxy.baseUrl}?v=1`,
          options: { get: async () => ({ port: srv.port }) },
        },
      }),
    );

    await boot.waitFor(() => boot.navigations.length === 1);
    const target = boot.navigations[0].url;
    expect(target.split("?").length).toBe(2);
    expect(target).toContain("?v=1&");
  });

  test("T2-F03-05: page/boot.js encodes and web/app.js decodes UTF-8 multi-byte CSS tokens cleanly", async () => {
    const srv = await sb.startPluginServer();
    const boot = trackHarness(
      await loadBootPage({
        url: "http://127.0.0.1:3425/_magpie/plugin/t/",
        magpie: {
          ready: Promise.resolve({ dark: true, lang: "zh", tokens: { font: "微软雅黑" } }),
          service: `${srv.baseUrl}/`,
          options: { get: async () => ({ port: srv.port }) },
        },
      }),
    );

    expect(boot.navigations.length).toBe(1);
    const dash = trackHarness(await loadDashboard({ url: boot.navigations[0].url }));
    await dash.waitFor(() => dash.fetchLog.length > 0);
    expect(dash.document.documentElement.style.getPropertyValue("--font")).toBe("微软雅黑");
  });

  // =========================================================================
  // F4: Gateway usage.jsonl Boundary Cases
  // =========================================================================
  test("T2-F04-01: usage.jsonl >512KB with line split across tail boundary discards partial line and parses tail", async () => {
    sb.writeLargeUsageFile(
      700 * 1024,
      [
        {
          t: "2026-11-30T01:00:00.000Z",
          agent: "tail-marker-agent",
          model: "gpt-5",
          served: "gpt-5",
          in: 40000,
          cache_read: 0,
          out: 0,
          ep: "/v1/responses",
        },
      ],
      { splitLineAtBoundary: true },
    );

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.gateway.exists).toBe(true);
    expect(data.gateway.latest.agent).toBe("tail-marker-agent");
    expect(data.gateway.latest.limitTokens).toBe(400000);
    expect(data.gateway.totalRequests).toBeGreaterThan(100);
  });

  test("T2-F04-02: longest-prefix model_limits matches claude-sonnet-4-5-1m (1M) and glm-4-plus (128K)", async () => {
    sb.writeUsageRows([
      { t: "2026-11-30T00:01:00Z", agent: "a", model: "claude-sonnet-4-5-1m", in: 1000, ep: "/v1/messages" },
      { t: "2026-11-30T00:02:00Z", agent: "a", model: "claude-3-5-sonnet", in: 1000, ep: "/v1/messages" },
      { t: "2026-11-30T00:03:00Z", agent: "a", model: "glm-4-plus", in: 1000, ep: "/v1/chat/completions" },
      { t: "2026-11-30T00:04:00Z", agent: "a", model: "glm-5", in: 1000, ep: "/v1/chat/completions" },
    ]);

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    const map = new Map(data.gateway.recent.map((r) => [r.model, r.limitTokens]));
    expect(map.get("claude-sonnet-4-5-1m")).toBe(1000000);
    expect(map.get("claude-3-5-sonnet")).toBe(200000);
    expect(map.get("glm-4-plus")).toBe(128000);
    expect(map.get("glm-5")).toBe(200000);
  });

  test("T2-F04-03: zero token and zero model_limits.default guards prevent NaN/Infinity", async () => {
    const customRoot = sb.createCustomPluginRoot({
      warn_ratio: 0.75,
      comfort_tokens: 300000,
      model_limits: { default: 0 },
    });
    sb.writeUsageRows([
      { t: "2026-11-30T00:01:00Z", agent: "a", model: "unknown-zero", in: 0, cache_read: 0, out: 0, ep: "/v1/chat/completions" },
      { t: "2026-11-30T00:02:00Z", agent: "a", model: "unknown-zero", in: 1000, cache_read: 0, out: 0, ep: "/v1/chat/completions" },
    ]);

    const srv = await sb.startPluginServer({ pluginRoot: customRoot });
    const resp = await srv.fetchApi("/api/overview");
    expect(resp.status).toBe(200);
    const text = await resp.text();
    expect(text).not.toContain("NaN");
    expect(text).not.toContain("Infinity");
    const data = JSON.parse(text);
    expect(Number.isFinite(data.gateway.latest.usageRatio)).toBe(true);
    expect(Number.isFinite(data.gateway.latest.cacheHitRate)).toBe(true);
  });

  test("T2-F04-04: corrupt JSON and non-numeric token rows in usage.jsonl are skipped safely", async () => {
    sb.writeUsageRows([], {
      rawLines: [
        "{bad json line",
        JSON.stringify({ t: "2026-11-30T00:01:00Z", agent: "bad", model: "gpt-5", in: "abc", out: null }),
        JSON.stringify({ t: "2026-11-30T00:02:00Z", agent: "good", model: "gpt-5", in: 2000, cache_read: 2000, out: 500, ep: "/v1/responses" }),
      ],
    });

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.gateway.totalRequests).toBe(1);
    expect(data.gateway.latest.agent).toBe("good");
    expect(data.gateway.latest.usedTokens).toBe(4500);
  });

  test("T2-F04-05: unknown model falls back to config.model_limits.default (200000)", async () => {
    sb.writeUsageRows([
      { t: "2026-11-30T00:01:00Z", agent: "a", model: "custom-local-llama", in: 50000, ep: "/v1/chat/completions" },
    ]);

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.gateway.latest.limitTokens).toBe(200000);
    expect(data.gateway.latest.usageRatio).toBeCloseTo(0.25, 4);
  });

  // =========================================================================
  // F5: Antigravity Chunked Transcript Boundary Cases
  // =========================================================================
  test("T2-F05-01: >1.6MB transcript extracts title from head AND tail steps/compactions cleanly", async () => {
    const cid = makeConvId(501);
    sb.writeLargeTranscript(cid, {
      targetBytes: 1700 * 1024,
      firstUserContent: "Head Title Extracted Cleanly",
      tailSteps: [
        sb.makeTranscriptStep({ stepIndex: 501, inputTokens: 80000, cacheReadTokens: 200000, outputTokens: 1000 }),
        sb.makeTranscriptStep({ stepIndex: 502, type: "CHECKPOINT", inputTokens: 5000, cacheReadTokens: 15000, outputTokens: 200 }),
      ],
    });

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.active.title).toContain("Head Title Extracted Cleanly");
    expect(data.antigravity.latest.stepIndex).toBe(502);
    expect(data.antigravity.latest.usedTokens).toBe(20200);
    expect(data.antigravity.compactions.length).toBeGreaterThanOrEqual(1);
  }, { timeout: 15000 });

  test("T2-F05-02: non-numeric token values in transcript do not produce NaN and valid steps survive", async () => {
    const cid = makeConvId(502);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Non numeric resilience"),
      { type: "PLANNER_RESPONSE", step_index: 1, model: "claude-sonnet-4-5-1m", input_tokens: "NaN", cache_read_tokens: "invalid", output_tokens: {} },
      sb.makeTranscriptStep({ stepIndex: 2, inputTokens: 3000, cacheReadTokens: 7000, outputTokens: 500 }),
    ]);

    const srv = await sb.startPluginServer();
    const resp = await srv.fetchApi("/api/overview");
    const raw = await resp.text();
    expect(raw).not.toContain("NaN");
    const data = JSON.parse(raw);
    expect(data.antigravity.latest.usedTokens).toBe(10500);
  });

  test("T2-F05-03: exact comfort_tokens boundary (299999 vs 300000 vs 300001) & DOM #agy-comfort-alert", async () => {
    const sBelow = makeConvId(5031);
    const sExact = makeConvId(5032);
    const sAbove = makeConvId(5033);

    sb.writeTranscript(sBelow, [sb.makeUserInput("Below"), sb.makeTranscriptStep({ inputTokens: 299999, cacheReadTokens: 0, outputTokens: 0 })], { mtimeMs: Date.now() + 30000 });
    sb.writeTranscript(sExact, [sb.makeUserInput("Exact"), sb.makeTranscriptStep({ inputTokens: 300000, cacheReadTokens: 0, outputTokens: 0 })], { mtimeMs: Date.now() + 20000 });
    sb.writeTranscript(sAbove, [sb.makeUserInput("Above"), sb.makeTranscriptStep({ inputTokens: 300001, cacheReadTokens: 0, outputTokens: 0 })], { mtimeMs: Date.now() + 10000 });

    const srv = await sb.startPluginServer();
    const dBelow = await (await srv.fetchApi(`/api/overview?conv=${sBelow}&followActive=0`)).json();
    const dExact = await (await srv.fetchApi(`/api/overview?conv=${sExact}&followActive=0`)).json();
    const dAbove = await (await srv.fetchApi(`/api/overview?conv=${sAbove}&followActive=0`)).json();

    expect(dBelow.antigravity.comfortThreshold).toBe(300000);
    expect(dBelow.antigravity.comfortExceeded).toBe(false);
    expect(dExact.antigravity.comfortThreshold).toBe(300000);
    expect(dExact.antigravity.comfortExceeded).toBe(true);
    expect(dAbove.antigravity.comfortExceeded).toBe(true);

    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item").length === 3);

    const alertEl = dash.document.getElementById("agy-comfort-alert");
    // Initial newest session is sBelow (299999) -> comfort alert banner must be hidden
    await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Below"));
    expect(isHiddenElement(alertEl)).toBe(true);
    expect(alertEl.textContent).toBe("");

    // Switch to sExact (300000) -> comfort alert banner becomes visible
    dash.document.querySelector(`.conv-item[data-id="${sExact}"]`).click();
    await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Exact"));
    expect(isHiddenElement(alertEl)).toBe(false);
    expect(alertEl.textContent).toContain("300K");

    // Switch to sAbove (300001) -> comfort alert banner stays visible
    dash.document.querySelector(`.conv-item[data-id="${sAbove}"]`).click();
    await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Above"));
    expect(isHiddenElement(alertEl)).toBe(false);
    expect(alertEl.textContent).toContain("300K");
  });

  test("T2-F05-04: >30 steps truncates history to latest 30 while totalSteps reports 45", async () => {
    const cid = makeConvId(504);
    const steps = [sb.makeUserInput("45 steps")];
    for (let i = 1; i <= 45; i++) {
      steps.push(sb.makeTranscriptStep({ stepIndex: i, inputTokens: i * 100, cacheReadTokens: 0, outputTokens: 0 }));
    }
    sb.writeTranscript(cid, steps);

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.totalSteps).toBe(45);
    expect(data.antigravity.history.length).toBe(30);
    expect(data.antigravity.history[0].stepIndex).toBe(16);
    expect(data.antigravity.history[29].stepIndex).toBe(45);
  });

  test("T2-F05-05: both transcript.jsonl and transcript_full.jsonl in same folder do not duplicate conversation", async () => {
    const cid = makeConvId(505);
    sb.writeTranscript(cid, [sb.makeUserInput("Older short"), sb.makeTranscriptStep({ inputTokens: 1000 })], {
      filename: "transcript.jsonl",
      mtimeMs: Date.now() + 10000,
    });
    sb.writeTranscript(cid, [sb.makeUserInput("Fresher full"), sb.makeTranscriptStep({ inputTokens: 9000 })], {
      filename: "transcript_full.jsonl",
      mtimeMs: Date.now() + 40000,
    });

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    const matches = data.antigravity.conversations.filter((c) => c.conversationId === cid);
    expect(matches.length).toBe(1);
    expect(matches[0].usedTokens).toBe(13300);
  });

  // =========================================================================
  // F6: Hook active_state.json Security & Boundary Cases
  // =========================================================================
  test("T2-F06-01: corrupt active_state.json falls back cleanly to latest_mtime without 500", async () => {
    const cid = makeConvId(601);
    sb.writeTranscript(cid, [sb.makeUserInput("Fallback"), sb.makeTranscriptStep({ inputTokens: 5000 })]);
    sb.writeActiveState("{truncated corrupt json");

    const srv = await sb.startPluginServer();
    const resp = await srv.fetchApi("/api/overview");
    expect(resp.status).toBe(200);
    const data = await resp.json();
    expect(data.antigravity.conversationId).toBe(cid);
    expect(data.antigravity.source).toBe("latest_mtime");
  });

  test("T2-F06-02: path traversal in activeTranscriptPath (../../ or external OS file) is rejected", async () => {
    const cid = makeConvId(602);
    const outsideFile = `${sb.sandboxRoot}/outside-secret.jsonl`;
    require("node:fs").writeFileSync(
      outsideFile,
      `${JSON.stringify(sb.makeUserInput("SECRET_LEAK"))}\n${JSON.stringify(sb.makeTranscriptStep({ inputTokens: 99999 }))}\n`,
    );
    sb.writeActiveState({
      activeConversationId: cid,
      activeTranscriptPath: outsideFile,
      updatedTs: Date.now() / 1000 + 60,
    });

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.hasLogs).toBe(false);
    expect(JSON.stringify(data)).not.toContain("SECRET_LEAK");
  });

  test("T2-F06-03: non-.jsonl activeTranscriptPath inside brain dir is rejected", async () => {
    const cid = makeConvId(603);
    const nonJsonl = sb.writeTranscript(cid, [sb.makeUserInput("SHOULD_NOT_PARSE"), sb.makeTranscriptStep({ inputTokens: 7777 })], {
      filename: "notes.txt",
    });
    sb.writeActiveState({
      activeConversationId: cid,
      activeTranscriptPath: nonJsonl,
      updatedTs: Date.now() / 1000 + 60,
    });

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.hasLogs).toBe(false);
    expect(JSON.stringify(data)).not.toContain("SHOULD_NOT_PARSE");
  });

  test("T2-F06-04: stale activeConversationId pointing to deleted folder returns active_empty without crash", async () => {
    const deletedCid = makeConvId(604);
    sb.writeActiveState({
      activeConversationId: deletedCid,
      updatedTs: Date.now() / 1000 + 60,
    });

    const srv = await sb.startPluginServer();
    const resp = await srv.fetchApi("/api/overview");
    expect(resp.status).toBe(200);
    const data = await resp.json();
    expect(data.antigravity.conversationId).toBe(deletedCid);
    expect(data.antigravity.hasLogs).toBe(false);
    expect(data.antigravity.source).toBe("active_empty");
  });

  test("T2-F06-05: path-traversal ?conv=../../secret never reads outside brain dir", async () => {
    const srv = await sb.startPluginServer();
    const resp = await srv.fetchApi("/api/overview?conv=../../secret&followActive=0");
    expect(resp.status).toBe(200);
    const data = await resp.json();
    expect(data.antigravity.hasLogs).toBe(false);
    expect(data.antigravity.latest).toBeNull();
  });

  // =========================================================================
  // F7: i18n & Theme Boundary Cases
  // =========================================================================
  test("T2-F07-01: unknown language (?lang=fr-FR and navigator.language='es') falls back to 'en'", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=fr-FR`, navigatorLanguage: "es" }));
    await dash.waitFor(() => dash.fetchLog.length > 0);
    expect(dash.document.documentElement.lang).toBe("en");
    expect(dash.document.body.textContent).toContain("Context Window");
  });

  test("T2-F07-02: empty/null lang in theme postMessage preserves active language", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=ja` }));
    await dash.waitFor(() => dash.fetchLog.length > 0);

    dash.sendHostMessage({ magpie: 1, event: "theme", data: { dark: true, lang: "" } });
    dash.sendHostMessage({ magpie: 1, event: "theme", data: { dark: false, lang: null } });
    await dash.flushMicrotasks();

    expect(dash.document.documentElement.lang).toBe("ja");
    expect(dash.document.body.textContent).toContain("コンテキスト");
  });

  test("T2-F07-03: malformed postMessage payloads cause zero uncaught errors and preserve UI", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");

    dash.sendHostMessage("not-an-object");
    dash.sendHostMessage(null);
    dash.sendHostMessage({ magpie: 2, event: "theme", data: { lang: "zh" } });
    dash.sendHostMessage({ magpie: 1, event: "theme", data: null });
    dash.sendHostMessage({ magpie: 1, event: "theme", data: { lang: "zh" } }, { fromParent: false }); // wrong source
    await dash.flushMicrotasks();

    expect(dash.document.documentElement.lang).toBe("en");
  });

  test("T2-F07-04: dynamic formatted strings (comfortAlert, gwCount, turnsSteps) re-render on live switch en -> de", async () => {
    const cid = makeConvId(704);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Dynamic i18n"),
      sb.makeTranscriptStep({ inputTokens: 320000, cacheReadTokens: 0, outputTokens: 0 }),
    ]);
    sb.writeUsageRows([{ t: "2026-11-30T00:01:00Z", agent: "a", model: "gpt-5", in: 1000, ep: "/v1/responses" }]);

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("gw-count").textContent.includes("1 reqs"));

    dash.sendHostMessage({ magpie: 1, event: "theme", data: { dark: false, lang: "de" } });
    await dash.flushMicrotasks();

    expect(dash.document.getElementById("gw-count").textContent).toContain("1 Anfragen");
    expect(dash.document.getElementById("agy-meta").textContent).toContain("Runden");
    expect(dash.document.getElementById("agy-hero-card").textContent).toContain("Grenze");
  });

  test("T2-F07-05: zh-HK renders Traditional Chinese while zh-CN renders Simplified Chinese", async () => {
    const srv = await sb.startPluginServer();
    const dashHk = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=zh-HK` }));
    await dashHk.waitFor(() => dashHk.fetchLog.length > 0);
    expect(dashHk.document.documentElement.lang).toBe("zh-TW");
    expect(dashHk.document.body.textContent).toContain("上下文視窗");

    const dashCn = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=zh-CN` }));
    await dashCn.waitFor(() => dashCn.fetchLog.length > 0);
    expect(dashCn.document.documentElement.lang).toBe("zh");
    expect(dashCn.document.body.textContent).toContain("上下文窗口");
  });

  // =========================================================================
  // F8: Polling Coalescing & Generation Invalidation Corner Cases
  // =========================================================================
  test("T2-F08-01: multiple timer ticks during 3.5x slow poll never starve or drop slow response", async () => {
    const cid = makeConvId(801);
    sb.writeTranscript(cid, [sb.makeUserInput("Ultra slow"), sb.makeTranscriptStep({ inputTokens: 15000, cacheReadTokens: 0, outputTokens: 0 })]);
    const srv = await sb.startPluginServer();

    const gate = deferred();
    const dash = trackHarness(
      await loadDashboard({
        url: `${srv.baseUrl}/?lang=en`,
        fetchInterceptor: async ({ url, realFetch }) => {
          if (url.includes("api/overview")) await gate.promise;
          return realFetch();
        },
      }),
    );

    await dash.advanceTime(7500);
    expect(dash.fetchLog.filter((f) => f.url.includes("api/overview")).length).toBe(1);

    gate.resolve();
    await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Ultra slow"));
  });

  test("T2-F08-02: rapid A -> B -> A selection bounce ignores delayed A1/B1 and keeps final A2", async () => {
    const sA = makeConvId(8021);
    const sB = makeConvId(8022);
    sb.writeTranscript(sA, [sb.makeUserInput("Alpha Initial"), sb.makeTranscriptStep({ inputTokens: 10000 })], {
      mtimeMs: Date.now() + 20000,
    });
    sb.writeTranscript(sB, [sb.makeUserInput("Beta Session"), sb.makeTranscriptStep({ inputTokens: 20000 })], {
      mtimeMs: Date.now() + 10000,
    });

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item").length === 2);

    // Update sA so final A2 has distinct token count from initial A1
    sb.writeTranscript(sA, [sb.makeUserInput("Alpha Updated"), sb.makeTranscriptStep({ inputTokens: 70000, cacheReadTokens: 0, outputTokens: 0 })]);

    const gateA1 = deferred();
    const gateB = deferred();
    let countA = 0;

    dash.setFetchInterceptor(async ({ url, realFetch }) => {
      if (url.includes("api/overview")) {
        if (url.includes(sB)) {
          await gateB.promise;
        } else if (url.includes(sA)) {
          countA += 1;
          if (countA === 1) await gateA1.promise;
        }
      }
      return realFetch();
    });

    const elA = dash.document.querySelector(`.conv-item[data-id="${sA}"]`);
    const elB = dash.document.querySelector(`.conv-item[data-id="${sB}"]`);

    elA.click();
    await dash.flushMicrotasks();
    elB.click();
    await dash.flushMicrotasks();
    elA.click();

    await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Alpha Updated"));
    gateB.resolve();
    gateA1.resolve();
    await dash.flushMicrotasks(12);

    expect(dash.document.getElementById("agy-title").textContent).toContain("Alpha Updated");
  });

  test("T2-F08-03: sort toggle invalidates in-flight poll so slow sort=recent cannot revert sort=usage", async () => {
    const s1 = makeConvId(8031);
    const s2 = makeConvId(8032);
    sb.writeTranscript(s2, [sb.makeUserInput("Heavy S2"), sb.makeTranscriptStep({ inputTokens: 100000 })], { mtimeMs: Date.now() + 10000 });
    sb.writeTranscript(s1, [sb.makeUserInput("Light S1"), sb.makeTranscriptStep({ inputTokens: 5000 })], { mtimeMs: Date.now() + 50000 });

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item").length === 2);

    const sortBtn =
      dash.document.getElementById("btn-sort") ||
      dash.document.querySelectorAll("button").find((b) => /sort|时间|時間|更新|zeit/i.test(b.textContent));
    expect(sortBtn).toBeDefined();

    const slowRecentGate = deferred();
    dash.setFetchInterceptor(async ({ url, realFetch }) => {
      if (url.includes("api/overview") && !url.includes("sort=usage")) {
        await slowRecentGate.promise;
      }
      return realFetch();
    });

    dash.document.getElementById("btn-refresh").click();
    await dash.flushMicrotasks();
    sortBtn.click();

    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item")[0]?.dataset?.id === s2);
    slowRecentGate.resolve();
    await dash.flushMicrotasks(12);

    expect(dash.document.querySelectorAll(".conv-item")[0].dataset.id).toBe(s2);
  });

  test("T2-F08-04: 3 consecutive 503 failures stay offline, 4th 200 poll recovers cleanly", async () => {
    const cid = makeConvId(804);
    sb.writeTranscript(cid, [sb.makeUserInput("Multi fail"), sb.makeTranscriptStep({ inputTokens: 4000 })]);
    const srv = await sb.startPluginServer();

    let failsRemaining = 3;
    const dash = trackHarness(
      await loadDashboard({
        url: `${srv.baseUrl}/?lang=en`,
        fetchInterceptor: async ({ url, realFetch }) => {
          if (url.includes("api/overview") && failsRemaining > 0) {
            failsRemaining -= 1;
            return new Response(JSON.stringify({ error: "unavailable" }), { status: 503 });
          }
          return realFetch();
        },
      }),
    );

    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Offline");
    await dash.advanceTime(2500);
    expect(dash.document.getElementById("sync-status").textContent).toBe("Offline");
    await dash.advanceTime(2500);
    expect(dash.document.getElementById("sync-status").textContent).toBe("Offline");
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
    expect(dash.document.getElementById("agy-title").textContent).toContain("Multi fail");
  });

  test("T2-F08-05: toggling followActive during slow poll discards stale manual selection response", async () => {
    const s1 = makeConvId(8051);
    const s2 = makeConvId(8052);
    sb.writeTranscript(s1, [sb.makeUserInput("Active Hook S1"), sb.makeTranscriptStep({ inputTokens: 30000 })], { mtimeMs: Date.now() + 20000 });
    sb.writeTranscript(s2, [sb.makeUserInput("Manual S2"), sb.makeTranscriptStep({ inputTokens: 10000 })], { mtimeMs: Date.now() + 10000 });
    sb.writeActiveState({ activeConversationId: s1, updatedTs: Date.now() / 1000 + 60 });

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item").length === 2);

    const gateS2 = deferred();
    dash.setFetchInterceptor(async ({ url, realFetch }) => {
      if (url.includes(s2)) await gateS2.promise;
      return realFetch();
    });

    dash.document.querySelector(`.conv-item[data-id="${s2}"]`).click();
    await dash.flushMicrotasks();

    // Immediately re-enable followActive
    dash.document.getElementById("btn-follow").click();
    await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Active Hook S1"));

    gateS2.resolve();
    await dash.flushMicrotasks(12);
    expect(dash.document.getElementById("agy-title").textContent).toContain("Active Hook S1");
  });

  // =========================================================================
  // F9: Empty Session & Deletion Boundary Cases
  // =========================================================================
  test("T2-F09-01: 0-byte transcript.jsonl clears metrics and sets hasLogs:false", async () => {
    const sZero = makeConvId(901);
    sb.writeTranscript(sZero, []);

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi(`/api/overview?conv=${sZero}&followActive=0`)).json();
    expect(data.antigravity.hasLogs).toBe(false);
    expect(data.antigravity.latest).toBeNull();
    expect(data.antigravity.totalSteps).toBe(0);

    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
    expect(dash.document.getElementById("agy-pct").textContent).toBe("—");
  });

  test("T2-F09-02: transcript with only USER_INPUT (0 planner steps) clears metrics cleanly without bleed", async () => {
    const sPrev = makeConvId(9021);
    const sOnlyUser = makeConvId(9022);
    sb.writeTranscript(sPrev, [sb.makeUserInput("Previous"), sb.makeTranscriptStep({ inputTokens: 80000 })]);
    sb.writeTranscript(sOnlyUser, [sb.makeUserInput("No planner response yet")]);

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi(`/api/overview?conv=${sOnlyUser}&followActive=0`)).json();
    expect(data.antigravity.hasLogs).toBe(false);
    expect(data.antigravity.totalSteps).toBe(0);
    expect(data.antigravity.latest).toBeNull();
  });

  test("T2-F09-03: deleting active session transcript mid-run clears UI metrics cleanly without falling back", async () => {
    const s0 = makeConvId(9030);
    const s1 = makeConvId(9031);
    sb.writeTranscript(s0, [sb.makeUserInput("Older S0"), sb.makeTranscriptStep({ inputTokens: 40000 })], { mtimeMs: Date.now() + 10000 });
    sb.writeTranscript(s1, [sb.makeUserInput("Active S1"), sb.makeTranscriptStep({ inputTokens: 90000 })], { mtimeMs: Date.now() + 30000 });
    sb.writeActiveState({ activeConversationId: s1, updatedTs: Date.now() / 1000 + 60 });

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Active S1"));

    sb.deleteTranscript(s1);
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent === "—");
    expect(dash.document.getElementById("agy-title").textContent).not.toContain("Older S0");
  });

  test("T2-F09-04: deleting usage.jsonl mid-run clears gateway hero and table to gwEmptyTitle/gwEmptyRow", async () => {
    sb.writeUsageRows([{ t: "2026-11-30T00:01:00Z", agent: "a", model: "gpt-5", in: 50000, ep: "/v1/responses" }]);
    const srv = await sb.startPluginServer();

    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("gw-pct").textContent !== "—");

    sb.deleteUsageFile();
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("gw-pct").textContent === "—");
    expect(dash.document.getElementById("gw-title").textContent).toBe("No gateway requests yet");
    expect(dash.document.getElementById("gw-tbody").textContent).toContain("No gateway billing rows found in usage.jsonl yet.");
  });

  test("T2-F09-05: comfort alert banner immediately clears when switching to an empty session", async () => {
    const sHigh = makeConvId(9051);
    const sEmpty = makeConvId(9052);
    sb.writeTranscript(sHigh, [sb.makeUserInput("High"), sb.makeTranscriptStep({ inputTokens: 350000 })]);
    sb.writeTranscript(sEmpty, []);

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("agy-hero-card").textContent.includes("comfort line"));

    sb.writeActiveState({ activeConversationId: sEmpty, updatedTs: Date.now() / 1000 + 60 });
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent === "—");
    expect(dash.document.getElementById("agy-hero-card").textContent).not.toContain("comfort line");
  });

  // =========================================================================
  // F10: Sandbox Bridge, postMessage & Visibility Edge Cases
  // =========================================================================
  test("T2-F10-01: untagged or id:0 postMessage replies never corrupt matched RPC state", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.parentMessages.length > 0);

    // Emit bogus id:0 & untagged payloads
    dash.sendHostMessage({ magpie: 1, id: 0, method: "theme", result: { lang: "de" } });
    dash.sendHostMessage({ magpie: 1, result: { lang: "ja" } });
    await dash.flushMicrotasks();

    // If web/app.js used id>=1 for RPC, id:0/untagged should be ignored
    const rpcMsg = dash.parentMessages.find((m) => m.msg?.method === "theme");
    expect(rpcMsg.msg.id).toBeGreaterThanOrEqual(1);
    expect(dash.document.documentElement.lang).toBe("en");
  });

  test("T2-F10-02: parallel postMessage responses delivered out-of-order correlate strictly by id", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.parentMessages.length >= 2);

    const themeReq = dash.parentMessages.find((m) => m.msg?.method === "theme");
    const helloReq = dash.parentMessages.find((m) => m.msg?.method === "hello");
    expect(themeReq).toBeDefined();
    expect(helloReq).toBeDefined();
    expect(themeReq.msg.id).not.toBe(helloReq.msg.id);

    // Unmatched id must be ignored
    dash.sendHostMessage({ magpie: 1, id: 9999, method: "theme", result: { lang: "zh" } });
    await dash.flushMicrotasks();
    expect(dash.document.documentElement.lang).toBe("en");

    // Out-of-order: reply to helloReq (id 2) first, then themeReq (id 1)
    dash.sendHostMessage({ magpie: 1, id: helloReq.msg.id, result: { dark: true, lang: "de" } });
    await dash.flushMicrotasks();
    expect(dash.document.documentElement.dataset.theme).toBe("dark");
    expect(dash.document.documentElement.lang).toBe("de");

    dash.sendHostMessage({ magpie: 1, id: themeReq.msg.id, result: { lang: "ja" } });
    await dash.flushMicrotasks();
    expect(dash.document.documentElement.lang).toBe("ja");
  });

  test("T2-F10-03: rapid visibility false -> true -> false debounce leaves polling paused", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.fetchLog.length > 0);

    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: false } });
    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: true } });
    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: false } });
    await dash.flushMicrotasks();

    const countAfterToggle = dash.fetchLog.filter((f) => f.url.includes("api/overview")).length;
    await dash.advanceTime(6500);
    expect(dash.fetchLog.filter((f) => f.url.includes("api/overview")).length).toBe(countAfterToggle);
  });

  test("T2-F10-04: conflict between document.hidden=true and host visible=true keeps polling paused", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.fetchLog.length > 0);

    dash.setDocumentVisibility("hidden");
    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: true } });
    await dash.flushMicrotasks();

    const baseline = dash.fetchLog.filter((f) => f.url.includes("api/overview")).length;
    await dash.advanceTime(6500);
    expect(dash.fetchLog.filter((f) => f.url.includes("api/overview")).length).toBe(baseline);
  });

  test("T2-F10-05: repeated /compact clicks under blocked clipboard reset feedback cleanly without errors", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(
      await loadDashboard({
        url: `${srv.baseUrl}/?lang=en`,
        clipboardMode: "reject",
        execCommandResult: true,
      }),
    );
    await dash.waitFor(() => dash.fetchLog.length > 0);

    const btn = dash.document.getElementById("btn-copy-compact");
    btn.click();
    await dash.flushMicrotasks();
    await dash.advanceTime(800);
    btn.click();
    await dash.flushMicrotasks();
    await dash.advanceTime(800);
    // Should still show copied state from second click until its timer finishes
    expect(btn.textContent).toBe("Copied /compact");
    await dash.advanceTime(1200);
    expect(btn.textContent).toBe("Copy /compact");
  });

  // =========================================================================
  // F11: HUD Web Controls Boundary & Race Cases
  // =========================================================================
  test("T2-F11-01: background api/overview poll returning running:false during POST flight MUST NOT re-enable #btn-hud", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const postGate = deferred();
      const dash = trackHarness(
        await loadDashboard({
          url: `${srv.baseUrl}/?lang=en`,
          fetchInterceptor: async ({ url, method, realFetch }) => {
            if (url.includes("api/hud") && method === "POST") {
              await postGate.promise;
              return new Response(JSON.stringify({ ok: true, supported: true, running: true, pid: 11111, reason: "running" }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              });
            }
            return realFetch();
          },
        }),
      );
      await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");

      const btn = dash.document.getElementById("btn-hud");
      btn.click();
      expect(btn.disabled).toBe(true);

      // Fire background poll while POST is still pending
      await dash.advanceTime(2500);
      expect(btn.disabled).toBe(true);

      postGate.resolve();
      await dash.waitFor(() => !btn.disabled);
      expect(btn.textContent).toBe("📌 HUD: On");
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T2-F11-02: missing/error api/overview hud payload shows error state distinct from confirmed stopped", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      let hudFaultMode = "none"; // "none" | "error_payload" | "missing_hud"
      const dash = trackHarness(
        await loadDashboard({
          url: `${srv.baseUrl}/?lang=en`,
          fetchInterceptor: async ({ url, realFetch }) => {
            if (url.includes("api/overview") && hudFaultMode !== "none") {
              const r = await realFetch();
              const j = await r.json();
              if (hudFaultMode === "error_payload") {
                j.hud = { supported: true, error: "hud_probe_failed" };
              } else if (hudFaultMode === "missing_hud") {
                delete j.hud;
              }
              return new Response(JSON.stringify(j), { status: 200, headers: { "Content-Type": "application/json" } });
            }
            return realFetch();
          },
        }),
      );
      await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
      const btn = dash.document.getElementById("btn-hud");
      expect(btn.classList.contains("error")).toBe(false);
      expect(btn.textContent).toBe("📌 HUD: Off");

      // Inject error payload in api/overview.hud (missing boolean running)
      hudFaultMode = "error_payload";
      await dash.advanceTime(2500);
      await dash.waitFor(() => btn.classList.contains("error"));
      expect(btn.textContent).toBe("📌 HUD: Error");
      expect(btn.title).toContain("hud_probe_failed");

      // Recover to confirmed stopped via normal api/overview
      hudFaultMode = "none";
      await dash.advanceTime(2500);
      await dash.waitFor(() => !btn.classList.contains("error"));
      expect(btn.textContent).toBe("📌 HUD: Off");

      // Inject missing api/overview.hud object
      hudFaultMode = "missing_hud";
      await dash.advanceTime(2500);
      await dash.waitFor(() => btn.classList.contains("error"));
      expect(btn.textContent).toBe("📌 HUD: Error");
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T2-F11-03: POST api/hud network rejection re-enables #btn-hud and shows error status", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const dash = trackHarness(
        await loadDashboard({
          url: `${srv.baseUrl}/?lang=en`,
          fetchInterceptor: async ({ url, method, realFetch }) => {
            if (url.includes("api/hud") && method === "POST") {
              throw new TypeError("network failure");
            }
            return realFetch();
          },
        }),
      );
      await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");

      const btn = dash.document.getElementById("btn-hud");
      btn.click();
      await dash.waitFor(() => !btn.disabled);

      const combined = `${btn.className} ${btn.textContent} ${btn.title}`.toLowerCase();
      expect(btn.classList.contains("error") || btn.classList.contains("hud-error") || /fail|error|失败|失敗|エラー|fehler/.test(combined)).toBe(true);
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T2-F11-04: stale hud.pid with dead PID is auto-cleaned by GET api/hud returning stopped", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      sb.writeHudPid("999999");
      const resp = await fetch(`${srv.baseUrl}/api/hud`, { headers: { "X-CW-Token": srv.sessionToken } });
      expect(resp.status).toBe(200);
      const data = await resp.json();
      expect(data.supported).toBe(true);
      expect(data.running).toBe(false);
      expect(data.reason).toBe("stopped");
      expect(sb.readHudPid()).toBeNull();
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T2-F11-05: corrupt hud.pid ('not-a-pid') safely returns running:false without throwing", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      sb.writeHudPid("not-a-pid\n");
      const resp = await fetch(`${srv.baseUrl}/api/hud`, { headers: { "X-CW-Token": srv.sessionToken } });
      expect(resp.status).toBe(200);
      const data = await resp.json();
      expect(data.running).toBe(false);
      expect(data.reason).toBe("stopped");
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  // =========================================================================
  // F12: context_hud.pyw Fault Injection & Boundary Cases
  // =========================================================================
  test("T2-F12-01: HUD zero-division guard handles zero limit/prompt/used tokens without ZeroDivisionError", async () => {
    const py = detectPython();
    if (!py.available) return;

    const cid = makeConvId(1201);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Zero tokens"),
      sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }),
    ]);

    const probe = runHudPythonProbe(
      sb.env(),
      `
from pathlib import Path
tp = Path(os.environ["ANTIGRAVITY_BRAIN_DIR"]) / ${JSON.stringify(cid)} / ".system_generated" / "logs" / "transcript.jsonl"
snap = hud.parse_transcript_snapshot(${JSON.stringify(cid)}, tp, 0)
print(json.dumps({"ok": True, "snap": dataclasses.asdict(snap)}))
`,
    );
    expect(probe.status).toBe(0);
    expect(probe.stderr).not.toContain("ZeroDivisionError");
    expect(probe.json.snap.status).toBe("ok");
    expect(probe.json.snap.snapshot.usageRatio).toBe(0);
    expect(probe.json.snap.snapshot.cacheHitRate).toBe(0);
  });

  test("T2-F12-02: HUD transient file-sharing read error does NOT cache last_sig and retries on next tick", async () => {
    const py = detectPython();
    if (!py.available) return;

    const cid = makeConvId(1202);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Transient lock"),
      sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 4000, cacheReadTokens: 6000, outputTokens: 200 }),
    ]);

    const probe = runHudPythonProbe(
      sb.env(),
      `
from pathlib import Path
app = hud.ContextHudApp()
orig_open = Path.open
fail_once = {"flag": True}

def flaky_open(self, *args, **kwargs):
    if fail_once["flag"] and self.name == "transcript.jsonl":
        fail_once["flag"] = False
        raise PermissionError(13, "File in use by another process")
    return orig_open(self, *args, **kwargs)

Path.open = flaky_open
app._refresh_data()
sig_after_err = app.last_sig
snap_after_err = app.last_snap

app._refresh_data()
sig_after_retry = app.last_sig
snap_after_retry = app.last_snap
Path.open = orig_open

print(json.dumps({
  "sig_after_err": sig_after_err,
  "snap_after_err": snap_after_err,
  "sig_after_retry": list(sig_after_retry) if sig_after_retry else None,
  "used_after_retry": snap_after_retry["usedTokens"] if snap_after_retry else None,
}))
`,
    );
    expect(probe.status).toBe(0);
    expect(probe.json.sig_after_err).toBeNull();
    expect(probe.json.snap_after_err).toBeNull();
    expect(probe.json.used_after_retry).toBe(10200);
  });

  test("T2-F12-03: HUD confirmed empty snapshot clears previous last_snap (distinct from transient error)", async () => {
    const py = detectPython();
    if (!py.available) return;

    const cid = makeConvId(1203);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Populated first"),
      sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 5000, cacheReadTokens: 5000, outputTokens: 100 }),
    ]);

    const probe = runHudPythonProbe(
      sb.env(),
      `
from pathlib import Path
app = hud.ContextHudApp()
app._refresh_data()
first_used = app.last_snap["usedTokens"] if app.last_snap else None

tp = Path(os.environ["ANTIGRAVITY_BRAIN_DIR"]) / ${JSON.stringify(cid)} / ".system_generated" / "logs" / "transcript.jsonl"
tp.write_text("", encoding="utf-8")
app._refresh_data()

print(json.dumps({
  "first_used": first_used,
  "after_empty_snap": app.last_snap,
}))
`,
    );
    expect(probe.status).toBe(0);
    expect(probe.json.first_used).toBe(10100);
    expect(probe.json.after_empty_snap).toBeNull();
  });

  test("T2-F12-04: HUD skips non-numeric token fields and continues scanning valid records", async () => {
    const cid = makeConvId(1204);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Corrupt tokens"),
      { type: "PLANNER_RESPONSE", step_index: 1, model: "claude-sonnet-4-5-1m", input_tokens: "bad", cache_read_tokens: "N/A", output_tokens: null },
      sb.makeTranscriptStep({ stepIndex: 2, inputTokens: 2500, cacheReadTokens: 7500, outputTokens: 500 }),
    ]);

    const res = runHudSelfTest(sb.env());
    if (res.skipped) return;
    expect(res.status).toBe(0);
    expect(res.json?.ok).toBe(true);
    expect(res.json?.snapshot?.usedTokens).toBe(10500);
  });

  test("T2-F12-05: HUD Hook transcriptPath accepts mixed-case transcript_full.jsonl and rejects traversal", async () => {
    const cid = makeConvId(1205);
    const realTp = sb.writeTranscript(
      cid,
      [sb.makeUserInput("Mixed case HUD"), sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 6000, cacheReadTokens: 0, outputTokens: 0 })],
      { filename: "transcript_full.jsonl" },
    );
    const mixedTp = process.platform === "win32"
      ? realTp
          .replace(/^[A-Z]:/, (m) => m.toLowerCase())
          .replace(/brain/i, "BRAIN")
          .replace(/\\/g, "/")
      : realTp;

    sb.writeActiveState({
      activeConversationId: cid,
      activeTranscriptPath: mixedTp,
      updatedTs: Date.now() / 1000 + 60,
    });
    const okRes = runHudSelfTest(sb.env());
    if (okRes.skipped) return;
    expect(okRes.status).toBe(0);
    expect(okRes.json?.ok).toBe(true);
    expect(okRes.json?.snapshot?.usedTokens).toBe(6000);

    // Now write traversal path outside brain dir
    const outsideTp = `${sb.sandboxRoot}/evil.jsonl`;
    require("node:fs").writeFileSync(
      outsideTp,
      `${JSON.stringify(sb.makeUserInput("EVIL"))}\n${JSON.stringify(sb.makeTranscriptStep({ inputTokens: 99999 }))}\n`,
    );
    sb.writeActiveState({
      activeConversationId: makeConvId(1206),
      activeTranscriptPath: "../../evil.jsonl",
      updatedTs: Date.now() / 1000 + 120,
    });
    const badRes = runHudSelfTest(sb.env());
    expect(badRes.status).toBe(0);
    expect(JSON.stringify(badRes.json)).not.toContain("99999");
  });
});
