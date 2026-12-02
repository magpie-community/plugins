import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadBootPage, loadDashboard } from "./helpers/dom-harness.mjs";
import {
  cleanupSandboxHudPid,
  detectPython,
  isPidAlive,
  readHudSourceText,
  runHudPythonProbe,
  runHudSelfTest,
} from "./helpers/hud-probe.mjs";
import { createSandbox, findFreePort, PLUGIN_ROOT, rawHttpRequest } from "./helpers/sandbox.mjs";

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
  return `11111111-2222-3333-4444-${String(suffix).padStart(12, "0")}`;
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

describe("Tier 1: Feature Coverage (60 cases)", () => {
  // =========================================================================
  // F1: Health, Overview API & Plugin/Standalone Entry
  // =========================================================================
  test("T1-F01-01: GET api/health returns 200 { ok: true }", async () => {
    const srv = await sb.startPluginServer();
    const resp = await fetch(`${srv.baseUrl}/api/health`);
    expect(resp.status).toBe(200);
    expect(await resp.json()).toEqual({ ok: true });
  });

  test("T1-F01-02: GET api/overview returns full { config, antigravity, gateway, hud } payload", async () => {
    const cid = makeConvId(1);
    sb.writeUsageRows([
      {
        t: "2026-11-30T00:00:00.000Z",
        agent: "magpie-cli",
        provider: "anthropic",
        model: "claude-sonnet-4-5-1m",
        served: "claude-sonnet-4-5-1m",
        in: 1200,
        cache_read: 4800,
        cache_write: 0,
        out: 300,
        ms: 210,
        status: 200,
        ep: "/v1/messages",
      },
    ]);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Check context window"),
      sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 1000, cacheReadTokens: 3000, outputTokens: 200 }),
    ]);

    const srv = await sb.startPluginServer();
    const resp = await srv.fetchApi("/api/overview");
    expect(resp.status).toBe(200);
    const data = await resp.json();

    expect(data.config).toBeDefined();
    expect(data.config.comfort_tokens).toBeGreaterThan(0);
    expect(data.antigravity).toBeDefined();
    expect(data.antigravity.exists).toBe(true);
    expect(data.antigravity.conversationId).toBe(cid);
    expect(data.antigravity.hasLogs).toBe(true);
    expect(data.antigravity.totalSteps).toBe(1);
    expect(Array.isArray(data.antigravity.history)).toBe(true);
    expect(Array.isArray(data.antigravity.compactions)).toBe(true);
    expect(data.gateway).toBeDefined();
    expect(data.gateway.exists).toBe(true);
    expect(data.gateway.totalRequests).toBe(1);
    expect(Array.isArray(data.gateway.recent)).toBe(true);
    expect(data.gateway.recent.length).toBe(1);
    expect(data.hud).toBeDefined();
    expect(typeof data.hud.supported).toBe("boolean");
    expect(typeof data.hud.running).toBe("boolean");
    expect(["running", "stopped", "unsupported"]).toContain(data.hud.reason);
  });

  test("T1-F01-03: index.mjs default export has id & server(input, opts) returning {} and starting HTTP server", async () => {
    const freePort = await findFreePort();
    const probeScript = `
      import plugin from ${JSON.stringify(join(PLUGIN_ROOT, "index.mjs"))};
      if (plugin.id !== "magpie-context-window") throw new Error("bad id: " + plugin.id);
      const ret = await plugin.server({}, { port: ${freePort} });
      if (!ret || typeof ret !== "object" || Object.keys(ret).length !== 0) {
        throw new Error("unexpected return: " + JSON.stringify(ret));
      }
      const r = await fetch("http://127.0.0.1:${freePort}/api/health");
      const j = await r.json();
      console.log(JSON.stringify({ id: plugin.id, status: r.status, body: j }));
      process.exit(0);
    `;
    const child = spawn(process.execPath, ["-e", probeScript], {
      cwd: PLUGIN_ROOT,
      env: sb.env(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = await new Promise((resolveOut, rejectOut) => {
      let stdout = "";
      let stderr = "";
      const t = setTimeout(() => {
        child.kill("SIGKILL");
        rejectOut(new Error(`plugin.server probe timeout: ${stdout} ${stderr}`));
      }, 10000);
      child.stdout.on("data", (d) => (stdout += d.toString("utf-8")));
      child.stderr.on("data", (d) => (stderr += d.toString("utf-8")));
      child.once("exit", (code) => {
        clearTimeout(t);
        if (code !== 0) rejectOut(new Error(`exit ${code}: ${stderr} ${stdout}`));
        else resolveOut(stdout);
      });
    });

    const jsonLine = out
      .trim()
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.startsWith("{"));
    expect(jsonLine).toBeTruthy();
    const parsed = JSON.parse(jsonLine);
    expect(parsed.id).toBe("magpie-context-window");
    expect(parsed.status).toBe(200);
    expect(parsed.body).toEqual({ ok: true });
  }, { timeout: 15000 });

  test("T1-F01-04: standalone CLI (bun index.mjs --standalone) binds PORT and serves /api/health", async () => {
    const freePort = await findFreePort();
    const proc = await sb.spawnStandalone(freePort);
    expect(proc.stdout()).toContain(`listening on http://127.0.0.1:${freePort}`);
    const resp = await fetch(`${proc.baseUrl}/api/health`);
    expect(resp.status).toBe(200);
    expect(await resp.json()).toEqual({ ok: true });
  }, { timeout: 15000 });

  test("T1-F01-05: GET api/overview supports ?conv=, ?limit=, and ?sort=usage", async () => {
    const cid1 = makeConvId(101);
    const cid2 = makeConvId(102);
    const cid3 = makeConvId(103);

    sb.writeTranscript(cid1, [sb.makeUserInput("S1"), sb.makeTranscriptStep({ inputTokens: 5000, cacheReadTokens: 0, outputTokens: 0 })], {
      mtimeMs: Date.now() + 10000,
    });
    sb.writeTranscript(cid2, [sb.makeUserInput("S2"), sb.makeTranscriptStep({ inputTokens: 80000, cacheReadTokens: 0, outputTokens: 0 })], {
      mtimeMs: Date.now() + 20000,
    });
    sb.writeTranscript(cid3, [sb.makeUserInput("S3"), sb.makeTranscriptStep({ inputTokens: 20000, cacheReadTokens: 0, outputTokens: 0 })], {
      mtimeMs: Date.now() + 30000,
    });

    const srv = await sb.startPluginServer();
    const resp = await srv.fetchApi(`/api/overview?conv=${cid2}&limit=400000&sort=usage`);
    expect(resp.status).toBe(200);
    const data = await resp.json();

    expect(data.antigravity.conversationId).toBe(cid2);
    expect(data.antigravity.active.limitTokens).toBe(400000);
    expect(data.antigravity.conversations.map((c) => c.conversationId)).toEqual([cid2, cid3, cid1]);
  });

  // =========================================================================
  // F2: Security Perimeter (X-CW-Token, Loopback Host/Origin, Strict CSP)
  // =========================================================================
  test("T1-F02-01: valid loopback Host variants (127.0.0.1, localhost, [::1]) succeed", async () => {
    const srv = await sb.startPluginServer();
    for (const host of [`127.0.0.1:${srv.port}`, `localhost:${srv.port}`, `[::1]:${srv.port}`]) {
      const r = await rawHttpRequest({ port: srv.port, path: "/api/health", headers: { Host: host } });
      expect(r.status).toBe(200);
      expect(r.json).toEqual({ ok: true });
    }
  });

  test("T1-F02-02: valid Origin variants (empty, 'null', loopback proxy ports) succeed", async () => {
    const srv = await sb.startPluginServer();

    const rNoOrigin = await rawHttpRequest({
      port: srv.port,
      path: "/api/overview",
      headers: { Host: `127.0.0.1:${srv.port}`, "X-CW-Token": srv.sessionToken },
    });
    expect(rNoOrigin.status).toBe(200);

    const rNullOrigin = await srv.fetchApi("/api/overview", { headers: { Origin: "null" } });
    expect(rNullOrigin.status).toBe(200);
    expect(rNullOrigin.headers.get("access-control-allow-origin")).toBe("null");
    expect(rNullOrigin.headers.get("vary")).toBe("Origin");

    for (const orig of ["http://127.0.0.1:3425", "http://localhost:9999", "http://[::1]:5173"]) {
      const r = await srv.fetchApi("/api/overview", { headers: { Origin: orig } });
      expect(r.status).toBe(200);
    }
  });

  test("T1-F02-03: HTML injects 64-hex meta cw-token without CORS and enforces X-CW-Token on /api/overview", async () => {
    const srv = await sb.startPluginServer();
    const htmlResp = await srv.fetchHtml("/");
    expect(htmlResp.status).toBe(200);
    expect(htmlResp.headers.get("access-control-allow-origin")).toBeNull();
    const html = await htmlResp.text();
    const m = html.match(/<meta\s+name="cw-token"\s+content="([0-9a-f]{64})"/i);
    expect(m).not.toBeNull();
    expect(m[1]).toBe(srv.sessionToken);

    const apiResp = await srv.fetchApi("/api/overview", { token: m[1] });
    expect(apiResp.status).toBe(200);
  });

  test("T1-F02-04: strict CSP & security headers present on HTML, JS, CSS, and API responses", async () => {
    const srv = await sb.startPluginServer();
    const expectedCsp =
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'";

    for (const route of ["/", "/style.css", "/i18n.js", "/app.js"]) {
      const r = await srv.fetchHtml(route);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-security-policy")).toBe(expectedCsp);
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("referrer-policy")).toBe("no-referrer");
      expect(r.headers.get("cache-control")).toBe("no-store");
    }

    const apiResp = await srv.fetchApi("/api/overview");
    expect(apiResp.status).toBe(200);
    expect(apiResp.headers.get("content-security-policy")).toBe(expectedCsp);
    expect(apiResp.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("T1-F02-05: OPTIONS /api/overview preflight handles Origin: null and Private-Network", async () => {
    const srv = await sb.startPluginServer();
    const resp = await fetch(`${srv.baseUrl}/api/overview`, {
      method: "OPTIONS",
      headers: {
        Origin: "null",
        "Access-Control-Request-Private-Network": "true",
      },
    });
    expect(resp.status).toBe(204);
    expect(resp.headers.get("access-control-allow-methods")).toBe("GET, POST, OPTIONS");
    expect(resp.headers.get("access-control-allow-headers")).toBe("Content-Type, X-CW-Token");
    expect(resp.headers.get("access-control-allow-origin")).toBe("null");
    expect(resp.headers.get("access-control-allow-private-network")).toBe("true");
  });

  // =========================================================================
  // F3: Relative Paths, Proxy Subpath & page/boot.js Bridge
  // =========================================================================
  test("T1-F03-01: HTML references style.css, i18n.js, and app.js using pure relative paths", async () => {
    const srv = await sb.startPluginServer();
    const html = await (await srv.fetchHtml("/")).text();

    expect(html).toContain('href="style.css"');
    expect(html).toContain('src="i18n.js"');
    expect(html).toContain('src="app.js"');
    expect(html).not.toMatch(/(?:href|src)="\/(?:style\.css|i18n\.js|app\.js)/);
  });

  test("T1-F03-02: dashboard runs end-to-end under simulated /_magpie/plugin/<tok>/_magpie/service/ reverse proxy", async () => {
    const srv = await sb.startPluginServer();
    const prefix = "/_magpie/plugin/tok123/_magpie/service/";
    const proxy = await sb.startProxyServer(srv.port, prefix, { forwardOrigin: "http://127.0.0.1:3425" });

    const dash = trackHarness(await loadDashboard({ url: proxy.baseUrl }));
    await dash.waitFor(() => dash.document.getElementById("sync-status")?.textContent !== "同步中" && dash.fetchLog.length > 0);

    expect(dash.fetchLog.some((f) => f.url.startsWith(`${proxy.baseUrl}api/overview`))).toBe(true);
    expect(proxy.capturedRequests.some((r) => r.strippedPath.startsWith("/api/overview"))).toBe(true);
    expect(dash.document.getElementById("sync-status").textContent).not.toMatch(/offline|离线|離線|オフライン/i);
  });

  test("T1-F03-03: page/boot.js desktop handoff builds loopback target with theme, lang, and base64 tokens", async () => {
    const srv = await sb.startPluginServer();
    const boot = trackHarness(
      await loadBootPage({
        url: "http://127.0.0.1:3425/_magpie/plugin/tok/",
        magpie: {
          ready: Promise.resolve({ dark: true, lang: "ja", tokens: { "--magpie-bg": "#111" } }),
          service: "",
          options: { get: async () => ({ port: srv.port }) },
        },
      }),
    );

    await boot.waitFor(() => boot.navigations.length === 1);
    const targetUrl = new URL(boot.navigations[0].url);
    expect(targetUrl.origin).toBe(`http://127.0.0.1:${srv.port}`);
    expect(targetUrl.searchParams.get("theme")).toBe("dark");
    expect(targetUrl.searchParams.get("lang")).toBe("ja");
    const decodedTokens = JSON.parse(atob(targetUrl.searchParams.get("tokens")));
    expect(decodedTokens["--magpie-bg"]).toBe("#111");
  });

  test("T1-F03-04: page/boot.js proxy handoff preserves _magpie/service subpath", async () => {
    const srv = await sb.startPluginServer();
    const proxy = await sb.startProxyServer(srv.port, "/_magpie/plugin/abc/_magpie/service/");
    const boot = trackHarness(
      await loadBootPage({
        url: "https://remote.example/_magpie/plugin/abc/",
        magpie: {
          ready: Promise.resolve({ dark: false, lang: "zh-TW", tokens: {} }),
          service: proxy.baseUrl,
          options: { get: async () => ({ port: srv.port }) },
        },
      }),
    );

    await boot.waitFor(() => boot.navigations.length === 1);
    const target = boot.navigations[0].url;
    expect(target.startsWith(`${proxy.baseUrl}?`)).toBe(true);
    const parsed = new URL(target);
    expect(parsed.searchParams.get("theme")).toBe("light");
    expect(parsed.searchParams.get("lang")).toBe("zh-TW");
  });

  test("T1-F03-05: page/boot.js on non-loopback hostname without service shows remote hint + Proceed button", async () => {
    const srv = await sb.startPluginServer();
    const boot = trackHarness(
      await loadBootPage({
        url: "http://192.168.1.50:3425/_magpie/plugin/abc/",
        magpie: {
          ready: Promise.resolve({ dark: false, lang: "en", tokens: {} }),
          service: "",
          options: { get: async () => ({ port: srv.port }) },
        },
      }),
    );

    expect(boot.navigations.length).toBe(0);
    const said = boot.document.getElementById("said");
    expect(said.textContent).toContain(`Forward port ${srv.port}`);
    const btn = said.querySelector("button");
    expect(btn).not.toBeNull();
    expect(btn.textContent).toBe("Continue");
    btn.click();
    await boot.waitFor(() => boot.navigations.length === 1);
    expect(boot.navigations[0].url).toContain(`http://127.0.0.1:${srv.port}/`);
  });

  // =========================================================================
  // F4: Magpie Gateway usage.jsonl 512KB Tail-Read & Per-Row limitTokens
  // =========================================================================
  test("T1-F04-01: parses 5 valid usage.jsonl rows and exposes totalRequests, latest, and cacheHitRate", async () => {
    const rows = [1, 2, 3, 4, 5].map((i) => ({
      t: `2026-11-30T00:0${i}:00.000Z`,
      agent: "codex",
      provider: "anthropic",
      model: "claude-sonnet-4-5-1m",
      served: "claude-sonnet-4-5-1m",
      in: i * 1000,
      cache_read: i * 4000,
      cache_write: 0,
      out: i * 100,
      ms: 150 + i,
      status: 200,
      ep: "/v1/messages",
    }));
    sb.writeUsageRows(rows);

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.gateway.exists).toBe(true);
    expect(data.gateway.totalRequests).toBe(5);
    expect(data.gateway.latest.usedTokens).toBe(5000 + 20000 + 500);
    expect(data.gateway.latest.cacheHitRate).toBeCloseTo(20000 / 25000, 5);
  });

  test("T1-F04-02: gateway.recent computes independent limitTokens and usageRatio per row model", async () => {
    sb.writeUsageRows([
      { t: "2026-11-30T00:01:00Z", agent: "a", model: "claude-sonnet-4-5-1m", in: 50000, cache_read: 0, out: 0, ep: "/v1/messages" },
      { t: "2026-11-30T00:02:00Z", agent: "b", model: "deepseek-chat", in: 64000, cache_read: 0, out: 0, ep: "/v1/chat/completions" },
      { t: "2026-11-30T00:03:00Z", agent: "c", model: "gpt-5", in: 100000, cache_read: 0, out: 0, ep: "/v1/responses" },
      { t: "2026-11-30T00:04:00Z", agent: "d", model: "kimi-k2", in: 128000, cache_read: 0, out: 0, ep: "/v1/chat/completions" },
    ]);

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    const byModel = new Map(data.gateway.recent.map((r) => [r.model, r]));

    expect(byModel.get("claude-sonnet-4-5-1m").limitTokens).toBe(1000000);
    expect(byModel.get("claude-sonnet-4-5-1m").usageRatio).toBeCloseTo(0.05, 4);
    expect(byModel.get("deepseek-chat").limitTokens).toBe(128000);
    expect(byModel.get("deepseek-chat").usageRatio).toBeCloseTo(0.5, 4);
    expect(byModel.get("gpt-5").limitTokens).toBe(400000);
    expect(byModel.get("gpt-5").usageRatio).toBeCloseTo(0.25, 4);
    expect(byModel.get("kimi-k2").limitTokens).toBe(256000);
    expect(byModel.get("kimi-k2").usageRatio).toBeCloseTo(0.5, 4);
  });

  test("T1-F04-03: frontend gateway table renders each row against its own r.limitTokens", async () => {
    sb.writeUsageRows([
      { t: "2026-11-30T00:01:00Z", agent: "a", model: "deepseek-chat", in: 64000, cache_read: 0, out: 0, ep: "/v1/chat/completions" },
      { t: "2026-11-30T00:02:00Z", agent: "b", model: "claude-sonnet-4-5-1m", in: 100000, cache_read: 0, out: 0, ep: "/v1/messages" },
    ]);

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll("#gw-tbody tr").length === 2);

    const rows = dash.document.querySelectorAll("#gw-tbody tr");
    const deepseekRow = rows.find((r) => r.textContent.includes("deepseek-chat"));
    expect(deepseekRow).toBeDefined();
    expect(deepseekRow.textContent).toContain("50.0%");
    expect(deepseekRow.textContent).not.toContain("6.4%");
  });

  test("T1-F04-04: ?limit=500000 overrides both antigravity and every gateway.recent[i].limitTokens", async () => {
    const cid = makeConvId(404);
    sb.writeTranscript(cid, [sb.makeUserInput("Override test"), sb.makeTranscriptStep({ inputTokens: 100000, cacheReadTokens: 0, outputTokens: 0 })]);
    sb.writeUsageRows([
      { t: "2026-11-30T00:01:00Z", agent: "a", model: "deepseek-chat", in: 50000, cache_read: 0, out: 0, ep: "/v1/chat/completions" },
      { t: "2026-11-30T00:02:00Z", agent: "b", model: "claude-sonnet-4-5-1m", in: 250000, cache_read: 0, out: 0, ep: "/v1/messages" },
    ]);

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview?limit=500000")).json();
    expect(data.antigravity.active.limitTokens).toBe(500000);
    for (const row of data.gateway.recent) {
      expect(row.limitTokens).toBe(500000);
    }
  });

  test("T1-F04-05: read-only zero-middleware guarantee keeps usage.jsonl bytes/mtime untouched", async () => {
    const usagePath = sb.writeUsageRows([
      { t: "2026-11-30T00:01:00Z", agent: "a", model: "gpt-5", in: 1000, cache_read: 0, out: 100, ep: "/v1/responses" },
    ]);
    const beforeBytes = readFileSync(usagePath, "utf-8");
    const beforeMtime = statSync(usagePath).mtimeMs;

    const srv = await sb.startPluginServer();
    const resp = await srv.fetchApi("/api/overview");
    expect(resp.status).toBe(200);

    const afterBytes = readFileSync(usagePath, "utf-8");
    const afterMtime = statSync(usagePath).mtimeMs;
    expect(afterBytes).toBe(beforeBytes);
    expect(afterMtime).toBe(beforeMtime);
  });

  // =========================================================================
  // F5: Antigravity Chunked Transcript, Compaction & Comfort Line
  // =========================================================================
  test("T1-F05-01: parses multi-turn transcript.jsonl with accurate turnCount, stepCount, cacheHitRate, and history", async () => {
    const cid = makeConvId(501);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Turn 1"),
      sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 1000, cacheReadTokens: 3000, outputTokens: 200 }),
      sb.makeUserInput("Turn 2"),
      sb.makeTranscriptStep({ stepIndex: 2, inputTokens: 2000, cacheReadTokens: 8000, outputTokens: 500 }),
    ]);

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.active.turnCount).toBe(2);
    expect(data.antigravity.active.stepCount).toBe(2);
    expect(data.antigravity.totalSteps).toBe(2);
    expect(data.antigravity.latest.usedTokens).toBe(10500);
    expect(data.antigravity.latest.cacheHitRate).toBeCloseTo(8000 / 10000, 5);
    expect(data.antigravity.history.length).toBe(2);
  });

  test("T1-F05-02: discovers and parses transcript_full.jsonl identically to transcript.jsonl", async () => {
    const cid = makeConvId(502);
    sb.writeTranscript(
      cid,
      [
        sb.makeUserInput("Full transcript session"),
        sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 4000, cacheReadTokens: 6000, outputTokens: 400 }),
      ],
      { filename: "transcript_full.jsonl" },
    );

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.exists).toBe(true);
    expect(data.antigravity.conversationId).toBe(cid);
    expect(data.antigravity.latest.usedTokens).toBe(10400);
  });

  test("T1-F05-03: detects CHECKPOINT compaction events in API & renders checkpoint bar in UI", async () => {
    const cid = makeConvId(503);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Before compact"),
      sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 100000, cacheReadTokens: 250000, outputTokens: 1000 }),
      sb.makeTranscriptStep({ stepIndex: 2, type: "CHECKPOINT", inputTokens: 10000, cacheReadTokens: 15000, outputTokens: 200 }),
    ]);

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.compactions.length).toBeGreaterThanOrEqual(1);
    expect(data.antigravity.active.isPostCheckpoint).toBe(true);

    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll("#agy-bars .chart-bar, #agy-bars .bar").length === 2);
    expect(dash.document.querySelectorAll("#agy-bars .chart-bar.checkpoint, #agy-bars .bar.checkpoint").length).toBe(1);
  });

  test("T1-F05-04: exceeds comfort_tokens (300000) sets comfortExceeded and renders comfort alert in UI", async () => {
    const cid = makeConvId(504);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Heavy context"),
      sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 120000, cacheReadTokens: 200000, outputTokens: 5000 }),
    ]);

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.comfortThreshold).toBe(300000);
    expect(data.antigravity.comfortExceeded).toBe(true);

    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent !== "—");
    const agyCardText = dash.document.getElementById("agy-hero-card").textContent;
    expect(agyCardText).toContain("comfort line");
  });

  test("T1-F05-05: sort=recent vs sort=usage orders conversations accurately", async () => {
    const s1 = makeConvId(5051);
    const s2 = makeConvId(5052);
    sb.writeTranscript(s2, [sb.makeUserInput("Older heavy"), sb.makeTranscriptStep({ inputTokens: 150000, cacheReadTokens: 0, outputTokens: 0 })], {
      mtimeMs: Date.now() + 10000,
    });
    sb.writeTranscript(s1, [sb.makeUserInput("Newer light"), sb.makeTranscriptStep({ inputTokens: 10000, cacheReadTokens: 0, outputTokens: 0 })], {
      mtimeMs: Date.now() + 50000,
    });

    const srv = await sb.startPluginServer();
    const recentData = await (await srv.fetchApi("/api/overview?sort=recent")).json();
    expect(recentData.antigravity.conversations.map((c) => c.conversationId)).toEqual([s1, s2]);

    const usageData = await (await srv.fetchApi("/api/overview?sort=usage")).json();
    expect(usageData.antigravity.conversations.map((c) => c.conversationId)).toEqual([s2, s1]);
  });

  // =========================================================================
  // F6: Hook active_state.json & Windows Normalized transcriptPath
  // =========================================================================
  test("T1-F06-01: active_state.json takes priority over newer mtime transcript with source='active_state'", async () => {
    const sOld = makeConvId(6011);
    const sActive = makeConvId(6012);

    const activeTp = sb.writeTranscript(sActive, [sb.makeUserInput("Hook active"), sb.makeTranscriptStep({ inputTokens: 5000 })], {
      mtimeMs: Date.now() + 10000,
    });
    sb.writeTranscript(sOld, [sb.makeUserInput("Newer mtime"), sb.makeTranscriptStep({ inputTokens: 9000 })], {
      mtimeMs: Date.now() + 20000,
    });
    sb.writeActiveState({
      activeConversationId: sActive,
      activeTranscriptPath: activeTp,
      updatedTs: (Date.now() + 30000) / 1000,
    });

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview?followActive=1")).json();
    expect(data.antigravity.conversationId).toBe(sActive);
    expect(data.antigravity.source).toBe("active_state");
  });

  test("T1-F06-02: explicit ?conv= selection with followActive=0 overrides active_state.json", async () => {
    const s1 = makeConvId(6021);
    const s2 = makeConvId(6022);
    const tp1 = sb.writeTranscript(s1, [sb.makeUserInput("S1"), sb.makeTranscriptStep({ inputTokens: 2000 })]);
    sb.writeTranscript(s2, [sb.makeUserInput("S2"), sb.makeTranscriptStep({ inputTokens: 7000 })]);
    sb.writeActiveState({ activeConversationId: s1, activeTranscriptPath: tp1, updatedTs: Date.now() / 1000 });

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi(`/api/overview?conv=${s2}&followActive=0`)).json();
    expect(data.antigravity.conversationId).toBe(s2);
    expect(data.antigravity.selectedConversationId).toBe(s2);
    expect(data.antigravity.source).toBe("selected");
  });

  test("T1-F06-03: falls back to sessions[cid].transcriptPath when top-level activeTranscriptPath is absent", async () => {
    const s1 = makeConvId(6031);
    const tp1 = sb.writeTranscript(s1, [sb.makeUserInput("Sessions map"), sb.makeTranscriptStep({ inputTokens: 3333 })], {
      filename: "transcript_full.jsonl",
    });
    sb.writeActiveState({
      activeConversationId: s1,
      updatedTs: Date.now() / 1000 + 60,
      sessions: {
        [s1]: { transcriptPath: tp1 },
      },
    });

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.conversationId).toBe(s1);
    expect(data.antigravity.latest.usedTokens).toBe(7633);
  });

  test("T1-F06-04: accepts Windows mixed-case drive/folders and forward slashes in activeTranscriptPath", async () => {
    const cid = makeConvId(6041);
    const realTp = sb.writeTranscript(
      cid,
      [sb.makeUserInput("Mixed case path"), sb.makeTranscriptStep({ inputTokens: 4200, cacheReadTokens: 0, outputTokens: 0 })],
      { filename: "transcript_full.jsonl" },
    );

    const mixedCaseTp = process.platform === "win32"
      ? realTp
          .replace(/^[A-Z]:/, (m) => m.toLowerCase())
          .replace(/brain/i, "BRAIN")
          .replace(/logs/i, "LOGS")
          .replace(/\\/g, "/")
      : realTp;

    sb.writeActiveState({
      activeConversationId: cid,
      activeTranscriptPath: mixedCaseTp,
      updatedTs: Date.now() / 1000 + 60,
    });

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.conversationId).toBe(cid);
    expect(data.antigravity.hasLogs).toBe(true);
    expect(data.antigravity.latest.usedTokens).toBe(4200);
  });

  test("T1-F06-05: falls back to latest_mtime when active_state.json is absent", async () => {
    const sOld = makeConvId(6051);
    const sNew = makeConvId(6052);
    sb.writeTranscript(sOld, [sb.makeUserInput("Old"), sb.makeTranscriptStep({ inputTokens: 1000 })], { mtimeMs: Date.now() + 10000 });
    sb.writeTranscript(sNew, [sb.makeUserInput("New"), sb.makeTranscriptStep({ inputTokens: 2000 })], { mtimeMs: Date.now() + 40000 });
    sb.deleteActiveState();

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.conversationId).toBe(sNew);
    expect(data.antigravity.source).toBe("latest_mtime");
  });

  // =========================================================================
  // F7: 5-Language i18n & Host Theme Sync
  // =========================================================================
  test("T1-F07-01: URL ?lang= renders all 5 languages (en, zh, zh-TW, ja, de) matching CW_I18N", async () => {
    const srv = await sb.startPluginServer();
    const i18nCode = readFileSync(join(PLUGIN_ROOT, "web", "i18n.js"), "utf-8");
    const probeEnv = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    probeEnv.executeScript(i18nCode, "i18n.js");
    const i18n = probeEnv.window.CW_I18N;

    for (const lang of ["en", "zh", "zh-TW", "ja", "de"]) {
      const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=${lang}` }));
      await dash.waitFor(() => dash.document.getElementById("sync-status").textContent !== "");
      expect(dash.document.documentElement.lang).toBe(lang);
      expect(dash.document.body.textContent).toContain(i18n[lang].brand);
      expect(dash.document.querySelector('[data-tab="all"]').textContent).toBe(i18n[lang].tabAll);
      expect(dash.document.body.textContent).toContain(i18n[lang].gwTableTitle);
    }
  });

  test("T1-F07-02: host postMessage theme event switches language live without reload", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");

    dash.sendHostMessage({ magpie: 1, event: "theme", data: { dark: false, lang: "zh-TW" } });
    await dash.flushMicrotasks();

    expect(dash.document.documentElement.lang).toBe("zh-TW");
    expect(dash.document.body.textContent).toContain("上下文視窗");
    expect(dash.document.querySelector('[data-tab="all"]').textContent).toBe("綜合總覽");
  });

  test("T1-F07-03: locale normalization maps zh-HK, zh-Hant, ja-JP, de-AT to zh-TW, zh-TW, ja, de", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.fetchLog.length > 0);

    const cases = [
      ["zh-HK", "zh-TW", "上下文視窗"],
      ["zh-Hant", "zh-TW", "上下文視窗"],
      ["ja-JP", "ja", "コンテキスト"],
      ["de-AT", "de", "Kontextfenster"],
    ];
    for (const [rawLang, expectedLocale, expectedBrand] of cases) {
      dash.sendHostMessage({ magpie: 1, event: "theme", data: { lang: rawLang } });
      await dash.flushMicrotasks();
      expect(dash.document.documentElement.lang).toBe(expectedLocale);
      expect(dash.document.body.textContent).toContain(expectedBrand);
    }
  });

  test("T1-F07-04: host theme dark/light toggle & CSS tokens apply cleanly", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.fetchLog.length > 0);

    dash.sendHostMessage({
      magpie: 1,
      event: "theme",
      data: { dark: true, tokens: { bg: "#0a0e1a", accent: "#22d3ee" } },
    });
    await dash.flushMicrotasks();
    expect(dash.document.documentElement.dataset.theme).toBe("dark");
    expect(dash.document.documentElement.style.getPropertyValue("--bg")).toBe("#0a0e1a");
    expect(dash.document.documentElement.style.getPropertyValue("--accent")).toBe("#22d3ee");

    dash.sendHostMessage({ magpie: 1, event: "theme", data: { dark: false } });
    await dash.flushMicrotasks();
    expect(dash.document.documentElement.dataset.theme).toBe("light");
  });

  test("T1-F07-05: obsolete #btn-clear-gw is removed from web/index.html DOM", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    expect(dash.document.getElementById("btn-clear-gw")).toBeNull();
  });

  // =========================================================================
  // F8: Frontend Slow-Poll Coalescing & Request-Generation Invalidation
  // =========================================================================
  test("T1-F08-01: slow poll coalescing keeps at most 1 in-flight overview poll and applies slow response cleanly", async () => {
    const cid = makeConvId(801);
    sb.writeTranscript(cid, [sb.makeUserInput("Slow poll"), sb.makeTranscriptStep({ inputTokens: 12000, cacheReadTokens: 0, outputTokens: 0 })]);
    const srv = await sb.startPluginServer();

    let inFlight = 0;
    let maxInFlight = 0;
    const gate = deferred();

    const dash = trackHarness(
      await loadDashboard({
        url: `${srv.baseUrl}/?lang=en`,
        fetchInterceptor: async ({ url, realFetch }) => {
          if (url.includes("api/overview")) {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await gate.promise;
            try {
              return await realFetch();
            } finally {
              inFlight -= 1;
            }
          }
          return realFetch();
        },
      }),
    );

    // Advance past multiple 2s poll intervals while first request is still pending
    await dash.advanceTime(6500);
    const overviewCalls = dash.fetchLog.filter((f) => f.url.includes("api/overview"));
    expect(maxInFlight).toBe(1);
    expect(overviewCalls.length).toBe(1);

    gate.resolve();
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent !== "—");
    expect(dash.document.getElementById("sync-status").textContent).toBe("Live");
  });

  test("T1-F08-02: clicking #btn-refresh during slow poll recovers cleanly without infinite syncing", async () => {
    const cid = makeConvId(802);
    sb.writeTranscript(cid, [sb.makeUserInput("Refresh"), sb.makeTranscriptStep({ inputTokens: 20000, cacheReadTokens: 0, outputTokens: 0 })]);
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

    dash.document.getElementById("btn-refresh").click();
    await dash.flushMicrotasks();
    gate.resolve();
    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
    expect(dash.document.getElementById("agy-title").textContent).toContain("Refresh");
  });

  test("T1-F08-03: switching conversation invalidates stale slow response so S2 is not overwritten by late S1", async () => {
    const s1 = makeConvId(8031);
    const s2 = makeConvId(8032);
    sb.writeTranscript(s1, [sb.makeUserInput("Session One"), sb.makeTranscriptStep({ inputTokens: 10000, cacheReadTokens: 0, outputTokens: 0 })], {
      mtimeMs: Date.now() + 20000,
    });
    sb.writeTranscript(s2, [sb.makeUserInput("Session Two"), sb.makeTranscriptStep({ inputTokens: 80000, cacheReadTokens: 0, outputTokens: 0 })], {
      mtimeMs: Date.now() + 10000,
    });

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item").length === 2);

    const slowS1Gate = deferred();
    let holdNextS1 = true;
    dash.setFetchInterceptor(async ({ url, realFetch }) => {
      if (url.includes("api/overview") && !url.includes(s2) && holdNextS1) {
        holdNextS1 = false;
        await slowS1Gate.promise;
      }
      return realFetch();
    });

    // Trigger a slow poll for S1, then immediately click S2
    dash.document.getElementById("btn-refresh").click();
    await dash.flushMicrotasks();
    const item2 = dash.document.querySelector(`.conv-item[data-id="${s2}"]`);
    expect(item2).not.toBeNull();
    item2.click();

    await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Session Two"));
    // Now release the stale slow S1 response
    slowS1Gate.resolve();
    await dash.flushMicrotasks(12);

    expect(dash.document.getElementById("agy-title").textContent).toContain("Session Two");
  });

  test("T1-F08-04: changing #limit-select invalidates stale slow response", async () => {
    const cid = makeConvId(804);
    sb.writeTranscript(cid, [sb.makeUserInput("Limit Race"), sb.makeTranscriptStep({ inputTokens: 64000, cacheReadTokens: 0, outputTokens: 0 })]);
    const srv = await sb.startPluginServer();

    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("agy-ratio").textContent.includes("200K") || dash.document.getElementById("agy-ratio").textContent.includes("1.0M"));

    const slowGate = deferred();
    dash.setFetchInterceptor(async ({ url, realFetch }) => {
      if (url.includes("api/overview") && !url.includes("128000")) {
        await slowGate.promise;
      }
      return realFetch();
    });

    dash.document.getElementById("btn-refresh").click();
    await dash.flushMicrotasks();

    const sel = dash.document.getElementById("limit-select");
    sel.value = "128000";
    sel.dispatchEvent({ type: "change", target: sel });

    await dash.waitFor(() => dash.document.getElementById("agy-ratio").textContent.includes("128K"));
    slowGate.resolve();
    await dash.flushMicrotasks(12);

    expect(dash.document.getElementById("agy-ratio").textContent).toContain("128K");
    expect(dash.document.getElementById("agy-pct").textContent).toBe("50.0%");
  });

  test("T1-F08-05: transient 500 failure displays offline status, next poll recovers to live", async () => {
    const cid = makeConvId(805);
    sb.writeTranscript(cid, [sb.makeUserInput("Recover"), sb.makeTranscriptStep({ inputTokens: 1000 })]);
    const srv = await sb.startPluginServer();

    let failOnce = true;
    const dash = trackHarness(
      await loadDashboard({
        url: `${srv.baseUrl}/?lang=en`,
        fetchInterceptor: async ({ url, realFetch }) => {
          if (url.includes("api/overview") && failOnce) {
            failOnce = false;
            return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
          }
          return realFetch();
        },
      }),
    );

    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Offline");
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
  });

  // =========================================================================
  // F9: Empty/New Session State Preservation & Complete UI Clear
  // =========================================================================
  test("T1-F09-01: selecting empty session returns hasLogs:false, latest:null, source:'selected_empty'", async () => {
    const sPop = makeConvId(9011);
    const sEmpty = makeConvId(9012);
    sb.writeTranscript(sPop, [sb.makeUserInput("Populated"), sb.makeTranscriptStep({ inputTokens: 50000 })]);
    sb.writeTranscript(sEmpty, []); // 0-byte / empty

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi(`/api/overview?conv=${sEmpty}&followActive=0`)).json();

    expect(data.antigravity.conversationId).toBe(sEmpty);
    expect(data.antigravity.selectedConversationId).toBe(sEmpty);
    expect(data.antigravity.hasLogs).toBe(false);
    expect(data.antigravity.latest).toBeNull();
    expect(data.antigravity.history).toEqual([]);
    expect(data.antigravity.compactions).toEqual([]);
    expect(data.antigravity.comfortExceeded).toBe(false);
    expect(data.antigravity.totalSteps).toBe(0);
    expect(data.antigravity.source).toBe("selected_empty");
  });

  test("T1-F09-02: hook pointing to brand-new empty session returns source:'active_empty' with NO fallback", async () => {
    const sOld = makeConvId(9021);
    const sBrandNew = makeConvId(9022);
    sb.writeTranscript(sOld, [sb.makeUserInput("Old Populated"), sb.makeTranscriptStep({ inputTokens: 80000 })]);
    sb.writeActiveState({
      activeConversationId: sBrandNew,
      updatedTs: Date.now() / 1000 + 100,
    });

    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.antigravity.conversationId).toBe(sBrandNew);
    expect(data.antigravity.hasLogs).toBe(false);
    expect(data.antigravity.latest).toBeNull();
    expect(data.antigravity.totalSteps).toBe(0);
    expect(data.antigravity.source).toBe("active_empty");
  });

  test("T1-F09-03: frontend completely clears old high-usage metrics, chart, and comfort alert on empty session switch", async () => {
    const s1 = makeConvId(9031);
    const sEmpty = makeConvId(9032);
    sb.writeTranscript(s1, [
      sb.makeUserInput("High Usage Session"),
      sb.makeTranscriptStep({ inputTokens: 150000, cacheReadTokens: 200000, outputTokens: 5000 }),
    ]);

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll("#agy-bars .chart-bar, #agy-bars .bar").length === 1);
    expect(dash.document.getElementById("agy-hero-card").textContent).toContain("comfort line");

    // Hook switches to brand new empty session
    sb.writeActiveState({ activeConversationId: sEmpty, updatedTs: Date.now() / 1000 + 200 });
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent === "—");

    expect(Number.parseFloat(dash.document.getElementById("agy-bar").style.width)).toBe(0);
    expect(dash.document.getElementById("agy-uncached").textContent).toBe("—");
    expect(dash.document.getElementById("agy-cached").textContent).toBe("—");
    expect(dash.document.getElementById("agy-hit").textContent).toBe("—");
    expect(dash.document.querySelectorAll("#agy-bars .chart-bar, #agy-bars .bar").length).toBe(0);
    expect(dash.document.getElementById("agy-hero-card").textContent).not.toContain("comfort line");
  });

  test("T1-F09-04: empty session transitions live to step 1 metrics once first transcript step arrives", async () => {
    const sNew = makeConvId(9041);
    sb.writeActiveState({ activeConversationId: sNew, updatedTs: Date.now() / 1000 + 100 });

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
    expect(dash.document.getElementById("agy-pct").textContent).toBe("—");

    sb.writeTranscript(sNew, [
      sb.makeUserInput("First real turn"),
      sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 5000, cacheReadTokens: 15000, outputTokens: 500 }),
    ]);
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent !== "—");
    expect(dash.document.getElementById("agy-title").textContent).toContain("First real turn");
    expect(dash.document.getElementById("agy-hit").textContent).toBe("75.0%");
  });

  test("T1-F09-05: missing usage.jsonl returns gateway.exists:false and renders localized gwEmptyTitle & gwEmptyRow", async () => {
    sb.deleteUsageFile();
    const srv = await sb.startPluginServer();
    const data = await (await srv.fetchApi("/api/overview")).json();
    expect(data.gateway.exists).toBe(false);
    expect(data.gateway.recent).toEqual([]);

    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
    expect(dash.document.getElementById("gw-title").textContent).toBe("No gateway requests yet");
    expect(dash.document.getElementById("gw-tbody").textContent).toContain("No gateway billing rows found in usage.jsonl yet.");
  });

  // =========================================================================
  // F10: Sandbox Clipboard Fallback, id-Matched postMessage & Dual visibility
  // =========================================================================
  test("T1-F10-01: clipboard primary writeText('/compact') updates button to copiedCompact", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en`, clipboardMode: "resolve" }));
    await dash.waitFor(() => dash.fetchLog.length > 0);

    dash.document.getElementById("btn-copy-compact").click();
    await dash.flushMicrotasks();
    expect(dash.clipboardWrites).toEqual(["/compact"]);
    expect(dash.document.getElementById("btn-copy-compact").textContent).toBe("Copied /compact");
  });

  test("T1-F10-02: blocked clipboard.writeText falls back to textarea + document.execCommand('copy')", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(
      await loadDashboard({
        url: `${srv.baseUrl}/?lang=en`,
        clipboardMode: "reject",
        execCommandResult: true,
      }),
    );
    await dash.waitFor(() => dash.fetchLog.length > 0);

    dash.document.getElementById("btn-copy-compact").click();
    await dash.flushMicrotasks();
    expect(dash.execCommands.length).toBeGreaterThanOrEqual(1);
    expect(dash.execCommands[0]).toEqual({ cmd: "copy", text: "/compact" });
    expect(dash.document.getElementById("btn-copy-compact").textContent).toBe("Copied /compact");
  });

  test("T1-F10-03: rejected clipboard AND false execCommand shows copyFallback prompt cleanly", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(
      await loadDashboard({
        url: `${srv.baseUrl}/?lang=en`,
        clipboardMode: "reject",
        execCommandResult: false,
      }),
    );
    await dash.waitFor(() => dash.fetchLog.length > 0);

    dash.document.getElementById("btn-copy-compact").click();
    await dash.flushMicrotasks();
    expect(dash.document.getElementById("btn-copy-compact").textContent).toBe("Type /compact manually");
  });

  test("T1-F10-04: postMessage theme RPC ignores mismatched id and applies matching id", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.parentMessages.length > 0);

    const themeReq = dash.parentMessages.find((m) => m.msg?.method === "theme");
    expect(themeReq).toBeDefined();
    const reqId = themeReq.msg.id;

    // Send wrong id first
    dash.sendHostMessage({ magpie: 1, id: reqId + 999, method: "theme", result: { dark: true, lang: "de" } });
    await dash.flushMicrotasks();
    expect(dash.document.documentElement.lang).toBe("en");

    // Send exact matching id
    dash.sendHostMessage({ magpie: 1, id: reqId, method: "theme", result: { dark: true, lang: "de" } });
    await dash.flushMicrotasks();
    expect(dash.document.documentElement.dataset.theme).toBe("dark");
    expect(dash.document.documentElement.lang).toBe("de");
  });

  test("T1-F10-05: both document.visibilityState='hidden' and host visibility:false pause polling; visible resumes", async () => {
    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.fetchLog.length > 0);

    const beforeHide = dash.fetchLog.filter((f) => f.url.includes("api/overview")).length;
    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: false } });
    await dash.advanceTime(6500);
    expect(dash.fetchLog.filter((f) => f.url.includes("api/overview")).length).toBe(beforeHide);

    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: true } });
    await dash.flushMicrotasks();
    const afterHostVisible = dash.fetchLog.filter((f) => f.url.includes("api/overview")).length;
    expect(afterHostVisible).toBeGreaterThan(beforeHide);

    dash.setDocumentVisibility("hidden");
    await dash.advanceTime(6500);
    expect(dash.fetchLog.filter((f) => f.url.includes("api/overview")).length).toBe(afterHostVisible);

    dash.setDocumentVisibility("visible");
    await dash.flushMicrotasks();
    expect(dash.fetchLog.filter((f) => f.url.includes("api/overview")).length).toBeGreaterThan(afterHostVisible);
  });

  // =========================================================================
  // F11: Web HUD Controls (Toggle Lock, Error-vs-Stopped, Non-Win Hiding)
  // =========================================================================
  test("T1-F11-01: #btn-hud is hidden when hud.supported === false", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "linux" });
    try {
      const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
      await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
      expect(isHiddenElement(dash.document.getElementById("btn-hud"))).toBe(true);
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T1-F11-02: #btn-hud is visible, enabled, and shows localized hudOff when supported & stopped", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
      await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
      const btn = dash.document.getElementById("btn-hud");
      expect(isHiddenElement(btn)).toBe(false);
      expect(btn.disabled).toBe(false);
      expect(btn.textContent).toBe("📌 HUD: Off");
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T1-F11-03: clicking #btn-hud keeps button disabled for entire duration of pending POST api/hud", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const postGate = deferred();
      const dash = trackHarness(
        await loadDashboard({
          url: `${srv.baseUrl}/?lang=en`,
          fetchInterceptor: async ({ url, method, realFetch }) => {
            if (url.includes("api/hud") && method === "POST") {
              await postGate.promise;
              return new Response(JSON.stringify({ ok: true, supported: true, running: true, pid: 12345, reason: "running" }), {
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

      await dash.flushMicrotasks();
      expect(btn.disabled).toBe(true);

      postGate.resolve();
      await dash.waitFor(() => !btn.disabled);
      expect(btn.textContent).toBe("📌 HUD: On");
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T1-F11-04: confirmed stopped GET api/hud & api/overview render hudOff without error state", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const hudResp = await fetch(`${srv.baseUrl}/api/hud`, {
        headers: { "X-CW-Token": srv.sessionToken },
      });
      expect(hudResp.status).toBe(200);
      expect(await hudResp.json()).toMatchObject({
        ok: true,
        supported: true,
        running: false,
        reason: "stopped",
      });

      const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
      await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
      const btn = dash.document.getElementById("btn-hud");
      expect(isHiddenElement(btn)).toBe(false);
      expect(btn.textContent).toBe("📌 HUD: Off");
      expect(btn.classList.contains("error") || btn.classList.contains("hud-error")).toBe(false);
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T1-F11-05: failed POST api/hud (HTTP 500) displays distinct error indicator on #btn-hud rather than confirmed stopped", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const dash = trackHarness(
        await loadDashboard({
          url: `${srv.baseUrl}/?lang=en`,
          fetchInterceptor: async ({ url, method, realFetch }) => {
            if (url.includes("api/hud") && method === "POST") {
              return new Response(JSON.stringify({ error: "internal_error" }), {
                status: 500,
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
      await dash.waitFor(() => !btn.disabled);

      expect(btn.classList.contains("error")).toBe(true);
      expect(btn.textContent).toBe("📌 HUD: Error");
      expect(btn.title).toContain("500");
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  // =========================================================================
  // F12: Windows Companion HUD (context_hud.pyw) CLI/Retry/Paths & Lifecycle
  // =========================================================================
  test("T1-F12-01: context_hud.pyw --self-test runs in isolated sandbox and outputs valid JSON snapshot", async () => {
    const cid = makeConvId(1201);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Self test session"),
      sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 10000, cacheReadTokens: 30000, outputTokens: 1000 }),
    ]);

    const res = runHudSelfTest(sb.env());
    if (res.skipped) return;
    expect(res.status).toBe(0);
    expect(res.json).not.toBeNull();
    expect(res.json.ok).toBe(true);
    expect(res.json.snapshot.conversationId).toBe(cid);
    expect(res.json.snapshot.usedTokens).toBe(41000);
  });

  test("T1-F12-02: HUD reads MAGPIE_CONFIG_DIR/usage.jsonl directly without deprecated gateway-latest.json", async () => {
    sb.writeUsageRows([
      {
        t: new Date().toISOString(),
        agent: "magpie-gw",
        model: "gpt-5",
        served: "gpt-5",
        in: 12000,
        cache_read: 8000,
        cache_write: 0,
        out: 1000,
        ms: 120,
        status: 200,
        ep: "/v1/responses",
      },
    ]);

    const res = runHudSelfTest(sb.env());
    if (res.skipped) return;
    expect(res.status).toBe(0);
    expect(res.json?.ok).toBe(true);
    expect(res.json?.snapshot?.model).toBe("gpt-5");
    expect(res.json?.snapshot?.usedTokens).toBe(21000);
  });

  test("T1-F12-03: HUD resolves state files under MAGPIE_CONTEXT_STATE_DIR and has zero personal hardcoding", async () => {
    const src = readHudSourceText();
    expect(src).not.toContain("原神");
    expect(src.toLowerCase()).not.toContain("genshin");
    expect(src).not.toContain("gateway-latest.json");

    const py = detectPython();
    if (!py.available) return;
    const probe = runHudPythonProbe(
      sb.env(),
      `
app = hud.ContextHudApp()
app._save_position()
print(json.dumps({
  "pos_exists": (Path(os.environ["MAGPIE_CONTEXT_STATE_DIR"]) / "hud_pos.json").is_file(),
  "repo_runtime_exists": (Path(${JSON.stringify(PLUGIN_ROOT)}) / ".runtime" / "hud_pos.json").exists(),
}))
`,
    );
    expect(probe.status).toBe(0);
    expect(probe.json.pos_exists).toBe(true);
    expect(probe.json.repo_runtime_exists).toBe(false);
  });

  test("T1-F12-04: HUD Windows subprocess start writes hud.pid and stop terminates PID & cleans hud.pid", async () => {
    const srv = await sb.startPluginServer();
    if (process.platform !== "win32") {
      const resp = await srv.fetchApi("/api/hud", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start" }),
      });
      expect([400, 501]).toContain(resp.status);
      return;
    }

    const py = detectPython();
    if (!py.available || !py.hasTkinter) return;

    try {
      const startResp = await srv.fetchApi("/api/hud", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start" }),
      });
      expect(startResp.status).toBe(200);
      const started = await startResp.json();
      expect(started.ok).toBe(true);
      expect(started.supported).toBe(true);
      expect(started.running).toBe(true);
      expect(started.pid).toBeGreaterThan(0);
      expect(isPidAlive(started.pid)).toBe(true);
      expect(sb.readHudPid()).toBe(String(started.pid));

      const stopResp = await srv.fetchApi("/api/hud", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop" }),
      });
      expect(stopResp.status).toBe(200);
      const stopped = await stopResp.json();
      expect(stopped.ok).toBe(true);
      expect(stopped.running).toBe(false);
      expect(stopped.reason).toBe("stopped");
      expect(existsSync(join(sb.stateDir, "hud.pid"))).toBe(false);
    } finally {
      await cleanupSandboxHudPid(sb.stateDir);
    }
  }, { timeout: 15000 });

  test("T1-F12-05: non-Windows POST api/hud returns 400 or 501 { ok: false, supported: false, reason: 'unsupported' }", async () => {
    const srv = await sb.spawnPlatformServer({ platform: "linux" });
    try {
      const resp = await fetch(`${srv.baseUrl}/api/hud`, {
        method: "POST",
        headers: { "X-CW-Token": srv.sessionToken, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle" }),
      });
      expect([400, 501]).toContain(resp.status);
      const json = await resp.json();
      expect(json.ok).toBe(false);
      expect(json.supported).toBe(false);
      expect(json.running).toBe(false);
      expect(json.reason).toBe("unsupported");
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });
});
