import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadBootPage, loadDashboard } from "./helpers/dom-harness.mjs";
import {
  cleanupSandboxHudPid,
  detectPython,
  isPidAlive,
  runHudPythonProbe,
  runHudSelfTest,
} from "./helpers/hud-probe.mjs";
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
  return `33333333-4444-5555-6666-${String(suffix).padStart(12, "0")}`;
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

describe("Tier 3: Cross-Feature Pairwise Integration (18 cases covering 66/66 feature pairs)", () => {
  test("T3-01 (F1,F2,F3,F4): proxy subpath + X-CW-Token + Origin:3425 + multi-model usage.jsonl per-row limits", async () => {
    sb.writeUsageRows([
      { t: "2026-11-30T00:01:00Z", agent: "a", model: "deepseek-chat", in: 64000, cache_read: 0, out: 0, ep: "/v1/chat/completions" },
      { t: "2026-11-30T00:02:00Z", agent: "b", model: "claude-sonnet-4-5-1m", in: 100000, cache_read: 0, out: 0, ep: "/v1/messages" },
    ]);

    const srv = await sb.startPluginServer();
    const proxy = await sb.startProxyServer(srv.port, "/_magpie/plugin/tok1/_magpie/service/", {
      forwardOrigin: "http://127.0.0.1:3425",
    });

    // Unauthenticated API request via proxy must fail 403
    const unauth = await fetch(`${proxy.baseUrl}api/overview`);
    expect(unauth.status).toBe(403);

    const dash = trackHarness(await loadDashboard({ url: `${proxy.baseUrl}?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll("#gw-tbody tr").length === 2);

    expect(dash.htmlHeaders["content-security-policy"]).toContain("default-src 'self'");
    expect(proxy.capturedRequests.some((r) => r.headers["x-cw-token"] === srv.sessionToken)).toBe(true);
    const dsRow = dash.document.querySelectorAll("#gw-tbody tr").find((r) => r.textContent.includes("deepseek-chat"));
    expect(dsRow.textContent).toContain("50.0%");
  });

  test("T3-02 (F1,F2,F5,F6): Host:localhost + X-CW-Token + Hook mixed-case >1MB transcript_full.jsonl", async () => {
    const cid = makeConvId(302);
    const { path: realTp } = sb.writeLargeTranscript(cid, {
      targetBytes: 1300 * 1024,
      firstUserContent: "Pairwise Large Hook Transcript",
      tailSteps: [sb.makeTranscriptStep({ stepIndex: 201, inputTokens: 25000, cacheReadTokens: 75000, outputTokens: 1000 })],
      filename: "transcript_full.jsonl",
    });
    const mixedTp = process.platform === "win32"
      ? realTp.replace(/^[A-Z]:/, (m) => m.toLowerCase()).replace(/brain/i, "BRAIN").replace(/\\/g, "/")
      : realTp;
    sb.writeActiveState({ activeConversationId: cid, activeTranscriptPath: mixedTp, updatedTs: Date.now() / 1000 + 60 });

    const srv = await sb.startPluginServer();
    const bad = await rawHttpRequest({
      port: srv.port,
      path: "/api/overview",
      headers: { Host: `localhost:${srv.port}`, "X-CW-Token": "bad" },
    });
    expect(bad.status).toBe(403);

    const ok = await rawHttpRequest({
      port: srv.port,
      path: "/api/overview",
      headers: { Host: `localhost:${srv.port}`, "X-CW-Token": srv.sessionToken },
    });
    expect(ok.status).toBe(200);
    expect(ok.json.antigravity.source).toBe("active_state");
    expect(ok.json.antigravity.active.title).toContain("Pairwise Large Hook Transcript");
    expect(ok.json.antigravity.latest.usedTokens).toBe(101000);
  }, { timeout: 15000 });

  test("T3-03 (F1,F2,F7,F8): authenticated slow polling while switching lang (en->ja) & sort=usage", async () => {
    const s1 = makeConvId(3031);
    const s2 = makeConvId(3032);
    sb.writeTranscript(s2, [sb.makeUserInput("Heavy S2"), sb.makeTranscriptStep({ inputTokens: 90000 })], { mtimeMs: Date.now() + 10000 });
    sb.writeTranscript(s1, [sb.makeUserInput("Light S1"), sb.makeTranscriptStep({ inputTokens: 5000 })], { mtimeMs: Date.now() + 50000 });

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item").length === 2);

    const slowRecentGate = deferred();
    dash.setFetchInterceptor(async ({ url, realFetch }) => {
      if (url.includes("api/overview") && !url.includes("sort=usage")) {
        await slowRecentGate.promise;
      }
      return realFetch();
    });

    dash.document.getElementById("btn-refresh").click();
    await dash.flushMicrotasks();
    dash.sendHostMessage({ magpie: 1, event: "theme", data: { lang: "ja" } });
    const sortBtn =
      dash.document.getElementById("btn-sort") ||
      dash.document.querySelectorAll("button").find((b) => /sort|更新順|使用量順/i.test(b.textContent));
    sortBtn.click();

    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item")[0]?.dataset?.id === s2);
    slowRecentGate.resolve();
    await dash.flushMicrotasks(10);

    expect(dash.document.documentElement.lang).toBe("ja");
    expect(dash.document.querySelectorAll(".conv-item")[0].dataset.id).toBe(s2);
    expect(dash.fetchLog.filter((f) => f.url.includes("api/overview")).every((f) => f.headers["X-CW-Token"] === srv.sessionToken || f.headers["x-cw-token"] === srv.sessionToken)).toBe(true);
  });

  test("T3-04 (F1,F2,F9,F10): sandboxed Origin:null + clipboard fallback + empty session clear + visibility pause", async () => {
    const sPop = makeConvId(3041);
    const sEmpty = makeConvId(3042);
    sb.writeTranscript(sPop, [sb.makeUserInput("Populated"), sb.makeTranscriptStep({ inputTokens: 320000 })]);

    const srv = await sb.startPluginServer();
    const preflight = await fetch(`${srv.baseUrl}/api/overview`, { method: "OPTIONS", headers: { Origin: "null" } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("null");

    const dash = trackHarness(
      await loadDashboard({
        url: `${srv.baseUrl}/?lang=en`,
        origin: "null",
        clipboardMode: "reject",
        execCommandResult: true,
      }),
    );
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent !== "—");

    dash.document.getElementById("btn-copy-compact").click();
    await dash.flushMicrotasks();
    expect(dash.execCommands[0]).toEqual({ cmd: "copy", text: "/compact" });

    sb.writeActiveState({ activeConversationId: sEmpty, updatedTs: Date.now() / 1000 + 60 });
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent === "—");
    expect(dash.document.getElementById("agy-hero-card").textContent).not.toContain("comfort line");

    const beforeHide = dash.fetchLog.filter((f) => f.url.includes("api/overview")).length;
    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: false } });
    await dash.advanceTime(6500);
    expect(dash.fetchLog.filter((f) => f.url.includes("api/overview")).length).toBe(beforeHide);
  });

  test("T3-05 (F1,F2,F11,F12): authenticated GET/POST api/hud perimeter + HUD --self-test state dir alignment", async () => {
    const cid = makeConvId(305);
    sb.writeTranscript(cid, [sb.makeUserInput("HUD auth"), sb.makeTranscriptStep({ inputTokens: 7000 })]);
    const srv = await sb.startPluginServer();

    const unauthHud = await srv.fetchApi("/api/hud", {
      method: "POST",
      token: "invalid",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "start" }),
    });
    expect(unauthHud.status).toBe(403);
    expect(sb.readHudPid()).toBeNull();

    const selfTest = runHudSelfTest(sb.env());
    if (!selfTest.skipped) {
      expect(selfTest.status).toBe(0);
      expect(selfTest.json?.ok).toBe(true);
    }

    if (process.platform === "win32" && detectPython().hasTkinter) {
      try {
        const startResp = await srv.fetchApi("/api/hud", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "start" }),
        });
        expect(startResp.status).toBe(200);
        const started = await startResp.json();
        expect(started.running).toBe(true);
        expect(existsSync(join(sb.stateDir, "hud.pid"))).toBe(true);
        expect(isPidAlive(started.pid)).toBe(true);
      } finally {
        await cleanupSandboxHudPid(sb.stateDir);
      }
    }
  }, { timeout: 15000 });

  test("T3-06 (F3,F4,F5,F6): boot.js proxy redirect into dashboard with >512KB usage.jsonl + >1MB transcript_full.jsonl", async () => {
    sb.writeLargeUsageFile(640 * 1024, [
      { t: "2026-11-30T01:00:00Z", agent: "gw-tail", model: "deepseek-chat", in: 32000, cache_read: 0, out: 0, ep: "/v1/chat/completions" },
    ]);
    const cid = makeConvId(306);
    const { path: tp } = sb.writeLargeTranscript(cid, {
      targetBytes: 1200 * 1024,
      firstUserContent: "Proxy Full Boot Session",
      tailSteps: [sb.makeTranscriptStep({ stepIndex: 99, inputTokens: 15000, cacheReadTokens: 45000, outputTokens: 500 })],
      filename: "transcript_full.jsonl",
    });
    sb.writeActiveState({ activeConversationId: cid, activeTranscriptPath: tp, updatedTs: Date.now() / 1000 + 60 });

    const srv = await sb.startPluginServer();
    const proxy = await sb.startProxyServer(srv.port, "/_magpie/plugin/tok6/_magpie/service/");
    const boot = trackHarness(
      await loadBootPage({
        url: "http://127.0.0.1:3425/_magpie/plugin/tok6/",
        magpie: {
          ready: Promise.resolve({ dark: true, lang: "en", tokens: {} }),
          service: proxy.baseUrl,
          options: { get: async () => ({ port: srv.port }) },
        },
      }),
    );
    await boot.waitFor(() => boot.navigations.length === 1);

    const dash = trackHarness(await loadDashboard({ url: boot.navigations[0].url }));
    await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Proxy Full Boot Session"));
    expect(dash.document.getElementById("gw-tbody").textContent).toContain("deepseek-chat");
    expect(dash.document.getElementById("gw-tbody").textContent).toContain("25.0%");
  }, { timeout: 15000 });

  test("T3-07 (F3,F4,F7,F8): proxy subpath + slow gateway poll + zh-TW lang switch + limitOverride invalidation", async () => {
    sb.writeUsageRows([
      { t: "2026-11-30T00:01:00Z", agent: "gw", model: "claude-sonnet-4-5-1m", in: 100000, cache_read: 0, out: 0, ep: "/v1/messages" },
    ]);
    const srv = await sb.startPluginServer();
    const proxy = await sb.startProxyServer(srv.port, "/_magpie/plugin/tok7/_magpie/service/");

    const dash = trackHarness(await loadDashboard({ url: `${proxy.baseUrl}?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("gw-pct").textContent === "10.0%");

    const slowDefaultGate = deferred();
    dash.setFetchInterceptor(async ({ url, realFetch }) => {
      if (url.includes("api/overview") && !url.includes("200000")) {
        await slowDefaultGate.promise;
      }
      return realFetch();
    });

    dash.document.getElementById("btn-refresh").click();
    await dash.flushMicrotasks();
    dash.sendHostMessage({ magpie: 1, event: "theme", data: { lang: "zh-TW" } });
    const sel = dash.document.getElementById("limit-select");
    sel.value = "200000";
    sel.dispatchEvent({ type: "change", target: sel });

    await dash.waitFor(() => dash.document.getElementById("gw-pct").textContent === "50.0%");
    slowDefaultGate.resolve();
    await dash.flushMicrotasks(10);

    expect(dash.document.documentElement.lang).toBe("zh-TW");
    expect(dash.document.getElementById("gw-pct").textContent).toBe("50.0%");
  });

  test("T3-08 (F3,F4,F9,F10): proxy subpath + usage.jsonl deleted while hidden + visibility resume + id-matched RPC", async () => {
    sb.writeUsageRows([{ t: "2026-11-30T00:01:00Z", agent: "gw", model: "gpt-5", in: 40000, ep: "/v1/responses" }]);
    const srv = await sb.startPluginServer();
    const proxy = await sb.startProxyServer(srv.port, "/_magpie/plugin/tok8/_magpie/service/");

    const dash = trackHarness(await loadDashboard({ url: `${proxy.baseUrl}?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("gw-pct").textContent === "10.0%");

    const reqId = dash.parentMessages.find((m) => m.msg?.method === "theme")?.msg?.id;
    dash.sendHostMessage({ magpie: 1, id: reqId + 5, method: "theme", result: { lang: "de" } });
    await dash.flushMicrotasks();
    expect(dash.document.documentElement.lang).toBe("en");

    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: false } });
    sb.deleteUsageFile();
    await dash.advanceTime(4500);
    // Still shows old data while paused
    expect(dash.document.getElementById("gw-pct").textContent).toBe("10.0%");

    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: true } });
    await dash.waitFor(() => dash.document.getElementById("gw-pct").textContent === "—");
    expect(dash.document.getElementById("gw-title").textContent).toBe("No gateway requests yet");
  });

  test("T3-09 (F3,F4,F11,F12): proxy subpath + usage.jsonl shared with HUD --self-test + non-Win #btn-hud hidden", async () => {
    sb.writeUsageRows([{ t: new Date().toISOString(), agent: "gw", model: "kimi-k2", in: 128000, ep: "/v1/chat/completions" }]);
    const srv = await sb.spawnPlatformServer({ platform: "linux" });
    try {
      const proxy = await sb.startProxyServer(srv.port, "/_magpie/plugin/tok9/_magpie/service/");
      const dash = trackHarness(await loadDashboard({ url: `${proxy.baseUrl}?lang=en` }));
      await dash.waitFor(() => dash.document.getElementById("gw-pct").textContent === "50.0%");
      expect(isHiddenElement(dash.document.getElementById("btn-hud"))).toBe(true);

      const res = runHudSelfTest(sb.env());
      if (!res.skipped) {
        expect(res.status).toBe(0);
        expect(res.json?.snapshot?.limitTokens).toBe(256000);
        expect(res.json?.snapshot?.usageRatio).toBeCloseTo(0.5, 4);
      }
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T3-10 (F5,F6,F7,F8): comfort alert in German while slow Hook poll races with manual selection", async () => {
    const sHook = makeConvId(3101);
    const sManual = makeConvId(3102);
    sb.writeTranscript(sHook, [sb.makeUserInput("Hook Comfort"), sb.makeTranscriptStep({ inputTokens: 320000 })], { mtimeMs: Date.now() + 20000 });
    sb.writeTranscript(sManual, [sb.makeUserInput("Manual Comfort"), sb.makeTranscriptStep({ inputTokens: 350000 })], { mtimeMs: Date.now() + 10000 });
    sb.writeActiveState({ activeConversationId: sHook, updatedTs: Date.now() / 1000 + 60 });

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=de` }));
    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item").length === 2);

    const slowHookGate = deferred();
    dash.setFetchInterceptor(async ({ url, realFetch }) => {
      if (url.includes("api/overview") && !url.includes(sManual)) {
        await slowHookGate.promise;
      }
      return realFetch();
    });

    dash.document.getElementById("btn-refresh").click();
    await dash.flushMicrotasks();
    dash.document.querySelector(`.conv-item[data-id="${sManual}"]`).click();

    await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Manual Comfort"));
    slowHookGate.resolve();
    await dash.flushMicrotasks(12);

    expect(dash.document.getElementById("agy-title").textContent).toContain("Manual Comfort");
    expect(dash.document.getElementById("agy-hero-card").textContent).toContain("Grenze");
  });

  test("T3-11 (F5,F6,F9,F10): comfort alert -> sandbox /compact copy -> Hook empty session reset -> host hide", async () => {
    const s1 = makeConvId(3111);
    const s2 = makeConvId(3112);
    sb.writeTranscript(s1, [sb.makeUserInput("Over Comfort"), sb.makeTranscriptStep({ inputTokens: 330000 })]);

    const srv = await sb.startPluginServer();
    const dash = trackHarness(
      await loadDashboard({ url: `${srv.baseUrl}/?lang=en`, clipboardMode: "reject", execCommandResult: true }),
    );
    await dash.waitFor(() => dash.document.getElementById("agy-hero-card").textContent.includes("comfort line"));

    dash.document.getElementById("btn-copy-compact").click();
    await dash.flushMicrotasks();
    expect(dash.execCommands[0].text).toBe("/compact");

    sb.writeActiveState({ activeConversationId: s2, updatedTs: Date.now() / 1000 + 90 });
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent === "—");
    expect(dash.document.getElementById("agy-hero-card").textContent).not.toContain("comfort line");

    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: false } });
    const count = dash.fetchLog.filter((f) => f.url.includes("api/overview")).length;
    await dash.advanceTime(5000);
    expect(dash.fetchLog.filter((f) => f.url.includes("api/overview")).length).toBe(count);
  });

  test("T3-12 (F5,F6,F11,F12): mixed-case transcript_full.jsonl via Hook shared between api/overview, #btn-hud, and HUD error-retry", async () => {
    const cid = makeConvId(312);
    const realTp = sb.writeTranscript(
      cid,
      [sb.makeUserInput("Shared Hook"), sb.makeTranscriptStep({ inputTokens: 5000, cacheReadTokens: 15000, outputTokens: 500 })],
      { filename: "transcript_full.jsonl" },
    );
    const mixedTp = process.platform === "win32"
      ? realTp.replace(/^[A-Z]:/, (m) => m.toLowerCase()).replace(/brain/i, "BRAIN").replace(/\\/g, "/")
      : realTp;
    sb.writeActiveState({ activeConversationId: cid, activeTranscriptPath: mixedTp, updatedTs: Date.now() / 1000 + 60 });

    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const apiResp = await fetch(`${srv.baseUrl}/api/overview`, { headers: { "X-CW-Token": srv.sessionToken } });
      expect(apiResp.status).toBe(200);
      const apiData = await apiResp.json();
      expect(apiData.antigravity.source).toBe("active_state");
      expect(apiData.antigravity.latest.usedTokens).toBe(20500);

      // F11: verify GET /api/hud contract and #btn-hud UI state in dashboard
      const hudResp = await fetch(`${srv.baseUrl}/api/hud`, { headers: { "X-CW-Token": srv.sessionToken } });
      expect(hudResp.status).toBe(200);
      expect(await hudResp.json()).toMatchObject({ ok: true, supported: true, running: false, reason: "stopped" });

      const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
      await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Shared Hook"));
      const btn = dash.document.getElementById("btn-hud");
      expect(isHiddenElement(btn)).toBe(false);
      expect(btn.disabled).toBe(false);
      expect(btn.textContent).toBe("📌 HUD: Off");
      expect(btn.classList.contains("error")).toBe(false);

      const py = detectPython();
      if (py.available) {
        const probe = runHudPythonProbe(
          sb.env(),
          `
from pathlib import Path
app = hud.ContextHudApp()
orig_open = Path.open
flag = {"fail": True}
def flaky_open(self, *a, **kw):
    if flag["fail"] and self.name == "transcript_full.jsonl":
        flag["fail"] = False
        raise PermissionError(13, "transient")
    return orig_open(self, *a, **kw)
Path.open = flaky_open
app._refresh_data()
first_sig = app.last_sig
app._refresh_data()
Path.open = orig_open
print(json.dumps({"first_sig": first_sig, "used": app.last_snap["usedTokens"] if app.last_snap else None}))
`,
        );
        expect(probe.status).toBe(0);
        expect(probe.json.first_sig).toBeNull();
        expect(probe.json.used).toBe(20500);
      }
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T3-13 (F7,F8,F9,F10): switch en->zh->zh-TW while slow poll lands on empty session + document.hidden toggle", async () => {
    const sPop = makeConvId(3131);
    const sEmpty = makeConvId(3132);
    sb.writeTranscript(sPop, [sb.makeUserInput("Initial"), sb.makeTranscriptStep({ inputTokens: 20000 })]);

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent !== "—");

    const gate = deferred();
    dash.setFetchInterceptor(async ({ url, realFetch }) => {
      if (url.includes("api/overview")) await gate.promise;
      return realFetch();
    });

    sb.writeActiveState({ activeConversationId: sEmpty, updatedTs: Date.now() / 1000 + 100 });
    await dash.advanceTime(2500);

    dash.sendHostMessage({ magpie: 1, event: "theme", data: { lang: "zh" } });
    dash.sendHostMessage({ magpie: 1, event: "theme", data: { lang: "zh-TW" } });
    gate.resolve();
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent === "—");

    expect(dash.document.documentElement.lang).toBe("zh-TW");
    expect(dash.document.getElementById("agy-meta").textContent).toContain("工作階段");

    dash.setDocumentVisibility("hidden");
    const c = dash.fetchLog.filter((f) => f.url.includes("api/overview")).length;
    await dash.advanceTime(5000);
    expect(dash.fetchLog.filter((f) => f.url.includes("api/overview")).length).toBe(c);
  });

  test("T3-14 (F7,F8,F11,F12): HUD toggle in Japanese during slow overview poll + api/overview hud fault + context_hud.pyw --self-test", async () => {
    const cid = makeConvId(314);
    sb.writeTranscript(cid, [sb.makeUserInput("Japanese HUD"), sb.makeTranscriptStep({ inputTokens: 12000, cacheReadTokens: 8000, outputTokens: 500 })]);

    // F12: genuine context_hud.pyw --self-test verification against sandbox state
    const selfTest = runHudSelfTest(sb.env());
    if (!selfTest.skipped) {
      expect(selfTest.status).toBe(0);
      expect(selfTest.json?.ok).toBe(true);
      expect(selfTest.json?.snapshot?.usedTokens).toBe(20500);
    }

    const canRunRealHud = process.platform === "win32" && detectPython().hasTkinter;
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const postGate = deferred();
      let injectOverviewHudFault = false;
      const dash = trackHarness(
        await loadDashboard({
          url: `${srv.baseUrl}/?lang=ja`,
          fetchInterceptor: async ({ url, method, realFetch }) => {
            if (url.includes("api/hud") && method === "POST") {
              await postGate.promise;
              if (canRunRealHud) {
                return realFetch();
              }
              return new Response(JSON.stringify({ ok: true, supported: true, running: true, pid: 2222, reason: "running" }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              });
            }
            if (url.includes("api/overview") && injectOverviewHudFault) {
              const r = await realFetch();
              const j = await r.json();
              j.hud = { supported: true, error: "hud_err" };
              return new Response(JSON.stringify(j), { status: 200, headers: { "Content-Type": "application/json" } });
            }
            return realFetch();
          },
        }),
      );
      await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "ライブ");

      const btn = dash.document.getElementById("btn-hud");
      btn.click();
      expect(btn.disabled).toBe(true);
      await dash.advanceTime(2500);
      expect(btn.disabled).toBe(true);

      postGate.resolve();
      await dash.waitFor(() => !btn.disabled);
      expect(btn.textContent).toBe("📌 HUD: ON");

      if (canRunRealHud) {
        expect(existsSync(join(sb.stateDir, "hud.pid"))).toBe(true);
        const livePid = Number.parseInt(sb.readHudPid() || "", 10);
        expect(isPidAlive(livePid)).toBe(true);
        await fetch(`${srv.baseUrl}/api/hud`, {
          method: "POST",
          headers: { "X-CW-Token": srv.sessionToken, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "stop" }),
        });
      }

      injectOverviewHudFault = true;
      await dash.advanceTime(2500);
      await dash.waitFor(() => btn.classList.contains("error"));
      expect(btn.textContent).toBe("📌 HUD: 取得失敗");
    } finally {
      await cleanupSandboxHudPid(sb.stateDir);
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T3-15 (F9,F10,F11,F12): empty session reset + visibility resume + #btn-hud / GET api/hud + --self-test empty snapshot", async () => {
    const sEmpty = makeConvId(315);
    sb.writeActiveState({ activeConversationId: sEmpty, updatedTs: Date.now() / 1000 + 60 });

    const selfTest = runHudSelfTest(sb.env());
    if (!selfTest.skipped) {
      expect(selfTest.status).toBe(0);
      expect(selfTest.json?.ok).toBe(false);
    }

    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const hudResp = await fetch(`${srv.baseUrl}/api/hud`, { headers: { "X-CW-Token": srv.sessionToken } });
      expect(hudResp.status).toBe(200);
      expect(await hudResp.json()).toMatchObject({ ok: true, supported: true, running: false, reason: "stopped" });

      const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
      await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
      expect(dash.document.getElementById("agy-pct").textContent).toBe("—");

      const btn = dash.document.getElementById("btn-hud");
      expect(isHiddenElement(btn)).toBe(false);
      expect(btn.disabled).toBe(false);
      expect(btn.textContent).toBe("📌 HUD: Off");
      expect(btn.classList.contains("error")).toBe(false);

      dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: false } });
      const before = dash.fetchLog.length;
      await dash.advanceTime(4500);
      expect(dash.fetchLog.length).toBe(before);

      dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: true } });
      await dash.flushMicrotasks();
      expect(dash.fetchLog.length).toBeGreaterThan(before);
      expect(dash.document.getElementById("agy-pct").textContent).toBe("—");
      expect(btn.textContent).toBe("📌 HUD: Off");
      expect(btn.classList.contains("error")).toBe(false);
    } finally {
      await srv.stop();
    }
  }, { timeout: 15000 });

  test("T3-16 (F2,F3,F7,F10): proxy subpath + X-CW-Token + en->ja switch + visibility pause stops network polls completely", async () => {
    const srv = await sb.startPluginServer();
    const proxy = await sb.startProxyServer(srv.port, "/_magpie/plugin/tok/_magpie/service/");

    const dash = trackHarness(await loadDashboard({ url: `${proxy.baseUrl}?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");

    dash.sendHostMessage({ magpie: 1, event: "theme", data: { lang: "ja" } });
    await dash.flushMicrotasks();
    expect(dash.document.body.textContent).toContain("コンテキスト");

    const proxyCountBeforeHide = proxy.capturedRequests.length;
    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: false } });
    await dash.advanceTime(7000);
    expect(proxy.capturedRequests.length).toBe(proxyCountBeforeHide);

    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: true } });
    await dash.waitFor(() => proxy.capturedRequests.length > proxyCountBeforeHide);
    expect(proxy.capturedRequests.filter((r) => r.strippedPath.startsWith("/api/")).every((r) => r.headers["x-cw-token"] === srv.sessionToken)).toBe(true);
  });

  test("T3-17 (F4,F9,F12): brand-new empty session clears Antigravity while usage.jsonl stays live across web & HUD", async () => {
    const sPop = makeConvId(3171);
    const sNew = makeConvId(3172);
    sb.writeTranscript(sPop, [sb.makeUserInput("Old Pop"), sb.makeTranscriptStep({ inputTokens: 80000 })]);
    sb.writeUsageRows([{ t: new Date().toISOString(), agent: "gw-live", model: "gpt-5", in: 100000, ep: "/v1/responses" }]);

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent !== "—");

    sb.writeActiveState({ activeConversationId: sNew, updatedTs: Date.now() / 1000 + 120 });
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent === "—");
    expect(dash.document.getElementById("gw-pct").textContent).toBe("25.0%");

    const hudRes = runHudSelfTest(sb.env());
    if (!hudRes.skipped) {
      expect(hudRes.status).toBe(0);
      expect(hudRes.json?.ok).toBe(true);
      expect(hudRes.json?.snapshot?.model).toBe("gpt-5");
    }
  });

  test("T3-18 (F1,F8,F11): slow POST api/hud + background overview poll + malformed overview hud payload error distinction", async () => {
    const canRunRealHud = process.platform === "win32" && detectPython().hasTkinter;
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const postGate = deferred();
      let injectHudFault = false;
      const dash = trackHarness(
        await loadDashboard({
          url: `${srv.baseUrl}/?lang=en`,
          fetchInterceptor: async ({ url, method, realFetch }) => {
            if (url.includes("api/hud") && method === "POST") {
              await postGate.promise;
              if (canRunRealHud) {
                return realFetch();
              }
              return new Response(JSON.stringify({ ok: true, supported: true, running: true, pid: 3333, reason: "running" }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              });
            }
            if (url.includes("api/overview") && injectHudFault) {
              const r = await realFetch();
              const j = await r.json();
              j.hud = { supported: true, error: "probe_fail" };
              return new Response(JSON.stringify(j), { status: 200, headers: { "Content-Type": "application/json" } });
            }
            return realFetch();
          },
        }),
      );
      await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");

      const btn = dash.document.getElementById("btn-hud");
      btn.click();
      expect(btn.disabled).toBe(true);

      // Overview poll during POST flight must NOT unlock btn-hud
      await dash.advanceTime(2500);
      expect(btn.disabled).toBe(true);

      postGate.resolve();
      await dash.waitFor(() => !btn.disabled);
      expect(btn.textContent).toBe("📌 HUD: On");

      if (canRunRealHud) {
        await fetch(`${srv.baseUrl}/api/hud`, {
          method: "POST",
          headers: { "X-CW-Token": srv.sessionToken, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "stop" }),
        });
      }

      // Inject malformed/error hud payload in api/overview -> distinct error state on #btn-hud
      injectHudFault = true;
      await dash.advanceTime(2500);
      await dash.waitFor(() => btn.classList.contains("error"));
      expect(btn.textContent).toBe("📌 HUD: Error");
      expect(btn.title).toContain("probe_fail");
    } finally {
      await cleanupSandboxHudPid(sb.stateDir);
      await srv.stop();
    }
  }, { timeout: 15000 });
});
