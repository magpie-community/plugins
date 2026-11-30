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
import { createSandbox } from "./helpers/sandbox.mjs";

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
  return `44444444-5555-6666-7777-${String(suffix).padStart(12, "0")}`;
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

describe("Tier 4: Real-World Application Scenarios (6 workflows)", () => {
  test("T4-01: Multi-Turn Coding -> Comfort Alert -> /compact -> Checkpoint -> Brand-New Empty Session -> Step 1 Arrival", async () => {
    const convA = makeConvId(4011);
    const convB = makeConvId(4012);

    const stepsA = [sb.makeUserInput("Refactor core plugin architecture")];
    for (let i = 1; i <= 35; i++) {
      stepsA.push(
        sb.makeTranscriptStep({
          stepIndex: i,
          inputTokens: 10000 + i * 2000,
          cacheReadTokens: 50000 + i * 6000,
          outputTokens: 800,
        }),
      );
    }
    sb.writeTranscript(convA, stepsA);
    sb.writeActiveState({ activeConversationId: convA, updatedTs: Date.now() / 1000 });

    const srv = await sb.startPluginServer();
    const dash = trackHarness(
      await loadDashboard({
        url: `${srv.baseUrl}/?lang=en`,
        clipboardMode: "reject",
        execCommandResult: true,
      }),
    );

    await dash.waitFor(() => dash.document.querySelectorAll("#agy-bars .chart-bar, #agy-bars .bar").length === 30);
    expect(dash.document.getElementById("agy-hero-card").textContent).toContain("comfort line");

    // Copy /compact under sandbox clipboard fallback
    dash.document.getElementById("btn-copy-compact").click();
    await dash.flushMicrotasks();
    expect(dash.execCommands[0]).toEqual({ cmd: "copy", text: "/compact" });
    expect(dash.document.getElementById("btn-copy-compact").textContent).toBe("Copied /compact");

    // Append CHECKPOINT compaction step
    stepsA.push(
      sb.makeTranscriptStep({
        stepIndex: 36,
        type: "CHECKPOINT",
        inputTokens: 5000,
        cacheReadTokens: 15000,
        outputTokens: 300,
      }),
    );
    sb.writeTranscript(convA, stepsA);
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.querySelectorAll("#agy-bars .chart-bar.checkpoint, #agy-bars .bar.checkpoint").length === 1);

    // Hook switches to brand-new empty convB (no transcript yet)
    sb.writeActiveState({ activeConversationId: convB, updatedTs: Date.now() / 1000 + 60 });
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("agy-pct").textContent === "—");

    expect(Number.parseFloat(dash.document.getElementById("agy-bar").style.width)).toBe(0);
    expect(dash.document.querySelectorAll("#agy-bars .chart-bar, #agy-bars .bar").length).toBe(0);
    expect(dash.document.getElementById("agy-hero-card").textContent).not.toContain("comfort line");
    expect(dash.document.getElementById("agy-title").textContent).not.toContain("Refactor core plugin architecture");

    // Step 1 arrives in convB
    sb.writeTranscript(convB, [
      sb.makeUserInput("Brand new task in convB"),
      sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 8000, cacheReadTokens: 24000, outputTokens: 400 }),
    ]);
    await dash.advanceTime(2500);
    await dash.waitFor(() => dash.document.getElementById("agy-title").textContent.includes("Brand new task in convB"));
    expect(dash.document.getElementById("agy-hit").textContent).toBe("75.0%");
  }, { timeout: 15000 });

  test("T4-02: Multi-Model Magpie Gateway Burst (>512KB usage.jsonl + malformed rows + per-row limits)", async () => {
    sb.writeLargeUsageFile(
      620 * 1024,
      [
        { t: "2026-11-30T02:01:00Z", agent: "agent-a", model: "claude-sonnet-4-5-1m", in: 100000, cache_read: 0, out: 0, ep: "/v1/messages" },
        { t: "2026-11-30T02:02:00Z", agent: "agent-b", model: "deepseek-chat", in: 64000, cache_read: 0, out: 0, ep: "/v1/chat/completions" },
        "{malformed json burst line",
        { t: "2026-11-30T02:03:00Z", agent: "bad-tok", model: "gpt-5", in: "bad", out: null, ep: "/v1/responses" },
        { t: "2026-11-30T02:04:00Z", agent: "agent-c", model: "gpt-5", in: 100000, cache_read: 0, out: 0, ep: "/v1/responses" },
        { t: "2026-11-30T02:05:00Z", agent: "agent-d", model: "glm-4-air", in: 32000, cache_read: 0, out: 0, ep: "/v1/chat/completions" },
      ],
      { splitLineAtBoundary: true },
    );

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll("#gw-tbody tr").length > 5);

    const rows = dash.document.querySelectorAll("#gw-tbody tr");
    const findRow = (model) => rows.find((r) => r.textContent.includes(model));

    expect(findRow("claude-sonnet-4-5-1m")?.textContent).toContain("10.0%");
    expect(findRow("deepseek-chat")?.textContent).toContain("50.0%");
    expect(findRow("gpt-5")?.textContent).toContain("25.0%");
    expect(findRow("glm-4-air")?.textContent).toContain("25.0%");
    expect(dash.document.getElementById("gw-tbody").textContent).not.toContain("bad-tok");
  }, { timeout: 15000 });

  test("T4-03: Simulated yetone/magpie Sandboxed Iframe (boot.js) + _magpie/service/ Reverse Proxy + postMessage E2E", async () => {
    const cid = makeConvId(403);
    sb.writeTranscript(cid, [
      sb.makeUserInput("Magpie proxy E2E"),
      sb.makeTranscriptStep({ stepIndex: 1, inputTokens: 10000, cacheReadTokens: 30000, outputTokens: 500 }),
    ]);

    const srv = await sb.startPluginServer();
    const prefix = "/_magpie/plugin/testtok/_magpie/service/";
    const proxy = await sb.startProxyServer(srv.port, prefix, { enforceNullOrigin: true });

    // Non-"null" origin rejected by simulated proxy perimeter
    const badOriginResp = await fetch(`${proxy.baseUrl}api/health`, { headers: { Origin: "https://evil.example" } });
    expect(badOriginResp.status).toBe(403);

    const boot = trackHarness(
      await loadBootPage({
        url: "http://127.0.0.1:3425/_magpie/plugin/testtok/",
        magpie: {
          ready: Promise.resolve({ dark: false, lang: "en", tokens: { "--accent": "#10b981" } }),
          service: proxy.baseUrl,
          options: { get: async () => ({ port: srv.port }) },
        },
      }),
    );
    await boot.waitFor(() => boot.navigations.length === 1);
    expect(boot.navigations[0].url.startsWith(`${proxy.baseUrl}?`)).toBe(true);

    const dash = trackHarness(await loadDashboard({ url: boot.navigations[0].url, origin: "null" }));
    await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
    expect(dash.document.documentElement.style.getPropertyValue("--accent")).toBe("#10b981");

    // Host switches theme to dark + German
    dash.sendHostMessage({ magpie: 1, event: "theme", data: { dark: true, lang: "de" } });
    await dash.flushMicrotasks();
    expect(dash.document.documentElement.dataset.theme).toBe("dark");
    expect(dash.document.documentElement.lang).toBe("de");
    expect(dash.document.body.textContent).toContain("Kontextfenster");

    // Host hides iframe -> zero network polls reach proxy
    const reqsBeforeHide = proxy.capturedRequests.length;
    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: false } });
    await dash.advanceTime(6500);
    expect(proxy.capturedRequests.length).toBe(reqsBeforeHide);

    // Host shows iframe -> immediate refresh
    dash.sendHostMessage({ magpie: 1, event: "visibility", data: { visible: true } });
    await dash.waitFor(() => proxy.capturedRequests.length > reqsBeforeHide);
  });

  test("T4-04: Windows Companion HUD Subprocess Lifecycle & Fault Recovery", async () => {
    const cid = makeConvId(404);
    const realTp = sb.writeTranscript(
      cid,
      [
        sb.makeUserInput("HUD Lifecycle Session"),
        { type: "PLANNER_RESPONSE", step_index: 1, model: "claude-sonnet-4-5-1m", input_tokens: "bad", cache_read_tokens: null },
        sb.makeTranscriptStep({ stepIndex: 2, inputTokens: 6000, cacheReadTokens: 14000, outputTokens: 500 }),
      ],
      { filename: "transcript_full.jsonl" },
    );
    const mixedTp = process.platform === "win32"
      ? realTp.replace(/^[A-Z]:/, (m) => m.toLowerCase()).replace(/brain/i, "BRAIN").replace(/\\/g, "/")
      : realTp;
    sb.writeActiveState({ activeConversationId: cid, activeTranscriptPath: mixedTp, updatedTs: Date.now() / 1000 + 60 });
    sb.writeUsageRows([{ t: "2026-11-30T00:01:00Z", agent: "gw", model: "gpt-5", in: 5000, ep: "/v1/responses" }]);

    const selfTest = runHudSelfTest(sb.env());
    if (!selfTest.skipped) {
      expect(selfTest.status).toBe(0);
      expect(selfTest.json?.ok).toBe(true);
      expect(selfTest.json?.snapshot?.usedTokens).toBe(20500);
    }

    if (detectPython().available) {
      const probe = runHudPythonProbe(
        sb.env(),
        `
from pathlib import Path
app = hud.ContextHudApp()
orig_open = Path.open
fail = {"on": True}
def flaky(self, *a, **kw):
    if fail["on"] and self.name == "transcript_full.jsonl":
        fail["on"] = False
        raise PermissionError(13, "locked")
    return orig_open(self, *a, **kw)
Path.open = flaky
app._refresh_data()
sig1 = app.last_sig
app._refresh_data()
Path.open = orig_open
snap1 = app.last_snap["usedTokens"] if app.last_snap else None
Path(${JSON.stringify(realTp)}).write_text("", encoding="utf-8")
app._refresh_data()
print(json.dumps({"sig1": sig1, "snap1": snap1, "after_empty": app.last_snap}))
`,
      );
      expect(probe.status).toBe(0);
      expect(probe.json.sig1).toBeNull();
      expect(probe.json.snap1).toBe(20500);
      expect(probe.json.after_empty).toBeNull();
    }

    if (process.platform === "win32" && detectPython().hasTkinter) {
      const srv = await sb.startPluginServer();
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

        const stopResp = await srv.fetchApi("/api/hud", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "stop" }),
        });
        expect(stopResp.status).toBe(200);
        const stopped = await stopResp.json();
        expect(stopped.running).toBe(false);
        expect(existsSync(join(sb.stateDir, "hud.pid"))).toBe(false);
      } finally {
        await cleanupSandboxHudPid(sb.stateDir);
      }
    } else {
      const srv = await sb.spawnPlatformServer({ platform: "linux" });
      try {
        const resp = await fetch(`${srv.baseUrl}/api/hud`, {
          method: "POST",
          headers: { "X-CW-Token": srv.sessionToken, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "start" }),
        });
        expect([400, 501]).toContain(resp.status);
        const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
        await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
        expect(isHiddenElement(dash.document.getElementById("btn-hud"))).toBe(true);
      } finally {
        await srv.stop();
      }
    }
  }, { timeout: 15000 });

  test("T4-05: 5-Language Interactive Dashboard (en -> zh-TW -> ja -> de -> zh) & Sorting / Override Latency Workflow", async () => {
    const s1 = makeConvId(4051);
    const s2 = makeConvId(4052);
    const s3 = makeConvId(4053);
    sb.writeTranscript(s1, [sb.makeUserInput("Newest Light"), sb.makeTranscriptStep({ inputTokens: 10000, cacheReadTokens: 0, outputTokens: 0 })], {
      mtimeMs: Date.now() + 30000,
    });
    sb.writeTranscript(s2, [sb.makeUserInput("Middle Medium"), sb.makeTranscriptStep({ inputTokens: 40000, cacheReadTokens: 0, outputTokens: 0 })], {
      mtimeMs: Date.now() + 20000,
    });
    sb.writeTranscript(s3, [sb.makeUserInput("Oldest Heavy"), sb.makeTranscriptStep({ inputTokens: 100000, cacheReadTokens: 0, outputTokens: 0 })], {
      mtimeMs: Date.now() + 10000,
    });
    sb.writeUsageRows([{ t: "2026-11-30T00:01:00Z", agent: "gw", model: "claude-sonnet-4-5-1m", in: 64000, ep: "/v1/messages" }]);

    const srv = await sb.startPluginServer();
    const dash = trackHarness(await loadDashboard({ url: `${srv.baseUrl}/?lang=en` }));
    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item").length === 3);

    const expectedBrands = [
      ["en", "en", "Context Window", "Recent Magpie Gateway Requests", "1 reqs"],
      ["zh-TW", "zh-TW", "上下文視窗", "Magpie 閘道最近請求", "1 筆"],
      ["ja", "ja", "コンテキスト", "最近のゲートウェイリクエスト", "1 件"],
      ["de", "de", "Kontextfenster", "Letzte Magpie-Gateway-Anfragen", "1 Anfragen"],
      ["zh", "zh", "上下文窗口", "Magpie 网关最近请求", "1 条"],
    ];

    for (const [langCode, htmlLang, brand, tableTitle, gwCount] of expectedBrands) {
      dash.sendHostMessage({ magpie: 1, event: "theme", data: { lang: langCode } });
      await dash.flushMicrotasks();
      expect(dash.document.documentElement.lang).toBe(htmlLang);
      expect(dash.document.body.textContent).toContain(brand);
      expect(dash.document.body.textContent).toContain(tableTitle);
      expect(dash.document.getElementById("gw-count").textContent).toContain(gwCount);
    }

    // Sort & limit override with injected latency on intermediate requests
    const sortBtn =
      dash.document.getElementById("btn-sort") ||
      dash.document.querySelectorAll("button").find((b) => /按时间|按用量|sort/i.test(b.textContent));
    expect(sortBtn).toBeDefined();

    const gate128 = deferred();
    dash.setFetchInterceptor(async ({ url, realFetch }) => {
      if (url.includes("128000")) await gate128.promise;
      return realFetch();
    });

    sortBtn.click();
    await dash.waitFor(() => dash.document.querySelectorAll(".conv-item")[0]?.dataset?.id === s3);

    const sel = dash.document.getElementById("limit-select");
    sel.value = "128000";
    sel.dispatchEvent({ type: "change", target: sel });
    await dash.flushMicrotasks();

    sel.value = "1000000";
    sel.dispatchEvent({ type: "change", target: sel });
    await dash.waitFor(() => dash.document.getElementById("agy-ratio").textContent.includes("1.0M"));

    gate128.resolve();
    await dash.flushMicrotasks(12);
    expect(dash.document.getElementById("agy-ratio").textContent).toContain("1.0M");
    expect(dash.document.querySelectorAll(".conv-item")[0].dataset.id).toBe(s3);
  });

  test("T4-06: HUD Race Condition & Error-vs-Stopped Resilience", async () => {
    const canRunRealHud = process.platform === "win32" && detectPython().hasTkinter;
    const srv = await sb.spawnPlatformServer({ platform: "win32" });
    try {
      const postGate = deferred();
      let overviewHudMode = "normal"; // "normal" | "fault" | "stopped"

      const dash = trackHarness(
        await loadDashboard({
          url: `${srv.baseUrl}/?lang=en`,
          fetchInterceptor: async ({ url, method, realFetch }) => {
            if (url.includes("api/hud") && method === "POST") {
              await postGate.promise;
              if (canRunRealHud) {
                return realFetch();
              }
              return new Response(JSON.stringify({ ok: true, supported: true, running: true, pid: 54321, reason: "running" }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              });
            }
            if (url.includes("api/overview")) {
              const r = await realFetch();
              const j = await r.json();
              if (overviewHudMode === "fault") {
                // Simulate missing/invalid hud payload in api/overview
                j.hud = { supported: true, error: "hud_query_failed" };
                return new Response(JSON.stringify(j), { status: 200, headers: { "Content-Type": "application/json" } });
              }
              if (overviewHudMode === "stopped" && !canRunRealHud) {
                j.hud = { supported: true, running: false, pid: 0, reason: "stopped" };
                return new Response(JSON.stringify(j), { status: 200, headers: { "Content-Type": "application/json" } });
              }
              return new Response(JSON.stringify(j), { status: r.status, headers: { "Content-Type": "application/json" } });
            }
            return realFetch();
          },
        }),
      );

      await dash.waitFor(() => dash.document.getElementById("sync-status").textContent === "Live");
      const btn = dash.document.getElementById("btn-hud");
      expect(btn.disabled).toBe(false);

      // Click #btn-hud while POST is pending
      btn.click();
      expect(btn.disabled).toBe(true);

      // Two background overview polls return running: false during flight -> button MUST stay disabled
      await dash.advanceTime(2500);
      expect(btn.disabled).toBe(true);
      await dash.advanceTime(2500);
      expect(btn.disabled).toBe(true);

      // Complete POST -> unlocked & hudOn (with real hud.pid verification on Win32)
      postGate.resolve();
      await dash.waitFor(() => !btn.disabled);
      expect(btn.textContent).toBe("📌 HUD: On");
      if (canRunRealHud) {
        expect(existsSync(join(sb.stateDir, "hud.pid"))).toBe(true);
        expect(isPidAlive(Number.parseInt(sb.readHudPid() || "", 10))).toBe(true);
      }

      // Next api/overview returns error/malformed hud payload -> distinct error state, NOT "stopped"
      overviewHudMode = "fault";
      await dash.advanceTime(2500);
      await dash.waitFor(() => btn.classList.contains("error"));
      expect(btn.textContent).toBe("📌 HUD: Error");
      expect(btn.title).toContain("hud_query_failed");

      // Stop real HUD (on Win32) and let real api/overview report confirmed stopped -> recovers to hudOff cleanly
      if (canRunRealHud) {
        await fetch(`${srv.baseUrl}/api/hud`, {
          method: "POST",
          headers: { "X-CW-Token": srv.sessionToken, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "stop" }),
        });
      }
      overviewHudMode = "stopped";
      await dash.advanceTime(2500);
      await dash.waitFor(() => btn.textContent === "📌 HUD: Off");
      expect(btn.classList.contains("error")).toBe(false);
    } finally {
      await cleanupSandboxHudPid(sb.stateDir);
      await srv.stop();
    }
  }, { timeout: 15000 });
});
