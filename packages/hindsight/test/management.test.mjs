import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createWorkbenchPlugin } from "../page/service.mjs";
import { buildMaintenanceCommand, createManagement } from "../page/management.mjs";
import {
  formatMaintainProgress,
  formatMaintainSummary,
  installWeb,
  latestVersions,
  parseLocalApiUrl,
  probe,
  runMaintain,
  runMaintainCli,
  upgradeApi
} from "../page/local.mjs";

test("a handoff returns before the old listener exits and retries without another server call", async () => {
  let occupied = true, closed = 0, attempts = 0;
  const plugin = createWorkbenchPlugin(() => {
    attempts++;
    if (occupied) throw Object.assign(Error(), { code: "EADDRINUSE" });
    return { stop() { closed++; } };
  }, 5);
  const handle = await plugin.server({}, {});
  assert.equal(attempts, 1);
  occupied = false;
  await wait(35);
  handle.close();
  assert.equal(attempts, 2);
  assert.equal(closed, 1);
  occupied = true;
  const next = await plugin.server({}, {});
  next.close();
  await wait(20);
  assert.equal(attempts, 3);
});

test("dashboard, service identity and API reachability are distinct checks", async () => {
  let connected = true, identity = "hindsight-control-plane";
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, "error");
    if (url.endsWith("/dashboard"))
      return new Response("<title>Hindsight Control Plane</title>", { headers: { "Content-Type": "text/html" } });
    assert.ok(url.endsWith("/api/health"));
    return Response.json({ service: identity, status: "ok", dataplane: { status: connected ? "connected" : "offline" } });
  };
  assert.deepEqual(await probe(9999, fetcher), { port: 9999, connected: true });
  connected = false;
  assert.deepEqual(await probe(19999, fetcher), { port: 19999, connected: false });
  identity = "another-service";
  assert.equal(await probe(9999, fetcher), null);
  assert.equal(await probe(9999, async () => new Response("unrelated service")), null);
});

test("management refuses arbitrary arguments, other platforms, concurrent starts and remote upgrades", async () => {
  const calls = [];
  let finish;
  const run = async action => {
    calls.push(action);
    if (action === "start") return new Promise(resolve => { finish = resolve; });
    if (action === "version") return { version: "1.2.3" };
    if (action === "latest") return { api: "1.3.3", web: "1.3.3" };
    return { online: true };
  };
  const manage = createManagement(run, "win32");
  for (const input of [{ action: "run" }, { action: "stop", pid: 123 }, { action: "open", url: "file:///tmp" }])
    assert.equal((await manage(input, {})).error, "invalid-action");
  assert.equal((await createManagement(run, "linux")({ action: "start" }, {})).error, "unsupported");
  assert.equal((await manage({ action: "update" }, { hindsight_api: "https://remote.example" })).error, "not-local");
  assert.deepEqual(calls, []);
  assert.equal((await manage({ action: "start" }, {})).job.running, true);
  assert.equal((await manage({ action: "stop" }, {})).error, "busy");
  finish({});
  await wait(0);
  const status = await manage({ action: "status" }, {});
  assert.equal(status.apiVersion, "1.2.3");
  assert.equal(status.job.running, false);
  assert.deepEqual(calls.slice().sort(), ["latest", "start", "status", "version"]);
});

function pipFixture(dependency, existing, suffix = "none-any") {
  const calls = [];
  const run = async (python, args) => {
    calls.push(args);
    assert.ok(args.includes("utf8"));
    if (args.includes("--dry-run")) return { stdout: JSON.stringify({ install: [
      { metadata: { name: "hindsight-api", version: "1.3.3" } },
      { metadata: { name: dependency, version: "1.0.0" }, download_info: { url: "https://example.org/pkg-py3-" + suffix + ".whl" } }
    ] }) };
    if (args.includes("list")) return { stdout: JSON.stringify(existing.map(name => ({ name }))) };
    return { stdout: "" };
  };
  return { calls, run };
}

test("update pins the preflight plan and checks the environment after installation", async () => {
  const { calls, run } = pipFixture("azure-core", ["torch"]);
  assert.deepEqual(await upgradeApi("python", run), { changed: true, pins: ["hindsight-api==1.3.3", "azure-core==1.0.0"] });
  assert.deepEqual(calls[2].slice(-3), ["--no-deps", "hindsight-api==1.3.3", "azure-core==1.0.0"]);
  assert.equal(calls[3].at(-1), "check");
});

test("dry runs, dependency replacements and new binary dependencies never install anything", async () => {
  const dry = pipFixture("msal", []);
  assert.equal((await upgradeApi("python", dry.run, true)).changed, false);
  assert.equal(dry.calls.length, 2);
  for (const fixture of [pipFixture("azure-core", ["Azure_Core"]), pipFixture("torch", [], "cp312-win_amd64")]) {
    assert.equal((await upgradeApi("python", fixture.run)).error, "dependency-change");
    assert.equal(fixture.calls.length, 2);
  }
});

test("update emits ordered progress steps and preserves error details", async () => {
  const steps = [];
  const { run } = pipFixture("azure-core", ["torch"]);
  const result = await upgradeApi("python", run, false, event => steps.push(event.step));
  assert.equal(result.changed, true);
  assert.deepEqual(steps, [2, 3, 4]);

  let finish;
  const manage = createManagement(async (action, onProgress) => {
    if (action === "update") {
      onProgress({ step: 2, total: 5, label: "查询 PyPI 更新计划", detail: "dry-run" });
      return new Promise(resolve => { finish = resolve; });
    }
    if (action === "version") return { version: "1.3.1", locked: true };
    if (action === "latest") return { api: "1.3.3", web: "1.3.3" };
    return { online: true };
  }, "win32");
  const started = await manage({ action: "update" }, {});
  assert.equal(started.job.running, true);
  const mid = await manage({ action: "status" }, {});
  assert.equal(mid.job.step, 2);
  assert.equal(mid.job.label, "查询 PyPI 更新计划");
  assert.equal(mid.apiLocked, true);
  finish({ error: "api-running", detail: "locked hindsight-api.exe" });
  await wait(0);
  const done = await manage({ action: "status" }, {});
  assert.equal(done.job.running, false);
  assert.equal(done.job.error, "api-running");
  assert.equal(done.job.detail, "locked hindsight-api.exe");
});

test("latestVersions extracts valid versions and fails softly", async () => {
  const ok = await latestVersions(async url => url.includes("pypi")
    ? Response.json({ info: { version: "1.3.3" } })
    : Response.json({ version: "1.3.4" }));
  assert.deepEqual(ok, { api: "1.3.3", web: "1.3.4" });
  const bad = await latestVersions(async () => { throw Error("offline"); });
  assert.deepEqual(bad, { api: "", web: "" });
});

test("buildMaintenanceCommand returns one short single-quoted line without Stop-Process or --stream", () => {
  const { maintenanceCommand, diagnosticCommand } = buildMaintenanceCommand({
    root: "C:\\Users\\O'Brien\\Hindsight",
    script: "C:\\magpie\\O'Brien\\local.mjs",
    nodePath: "E:\\nodejs\\O'Brien\\node.exe",
    locked: true,
    broken: ["~indsight_api"]
  });
  assert.equal(
    maintenanceCommand,
    "& 'E:\\nodejs\\O''Brien\\node.exe' 'C:\\magpie\\O''Brien\\local.mjs' maintain"
  );
  assert.ok(!maintenanceCommand.includes("\n"));
  assert.ok(!maintenanceCommand.includes("Stop-Process"));
  assert.ok(!maintenanceCommand.includes("--stream"));
  assert.ok(diagnosticCommand.includes("Get-ChildItem -LiteralPath"));
  assert.ok(diagnosticCommand.includes("~indsight*"));
  assert.ok(!diagnosticCommand.includes("Remove-Item"));

  const custom = buildMaintenanceCommand({
    script: "C:\\magpie\\local.mjs",
    nodePath: "E:\\nodejs\\node.exe",
    locked: true,
    port: 8899
  });
  assert.equal(
    custom.maintenanceCommand,
    "& 'E:\\nodejs\\node.exe' 'C:\\magpie\\local.mjs' maintain --port 8899"
  );
});

test("parseLocalApiUrl accepts local ports and rejects remote or invalid URLs", () => {
  assert.deepEqual(parseLocalApiUrl(), { localApi: true, port: 8888 });
  assert.deepEqual(parseLocalApiUrl("http://127.0.0.1:8888/"), { localApi: true, port: 8888 });
  assert.deepEqual(parseLocalApiUrl("http://localhost:8899"), { localApi: true, port: 8899 });
  assert.deepEqual(parseLocalApiUrl("http://localhost"), { localApi: true, port: 8888 });
  assert.deepEqual(parseLocalApiUrl("https://remote.example:8888"), { localApi: false, port: 8888 });
  assert.deepEqual(parseLocalApiUrl("http://127.0.0.1:99999"), { localApi: false, port: 8888 });
  assert.deepEqual(parseLocalApiUrl("http://127.0.0.1:0"), { localApi: false, port: 8888 });
});

test("copy-maintenance enforces allowlist, platform, fresh status, and copies exact 1-line command", async () => {
  const copied = [];
  let locked = true;
  let versionCalls = 0;
  const run = async action => {
    if (action === "version") {
      versionCalls++;
      return { version: "1.3.1", root: "C:\\Hindsight", locked, broken: [] };
    }
    if (action === "latest") return { api: "1.3.3", web: "1.3.3" };
    return { online: true };
  };
  const manage = createManagement(run, "win32", async text => { copied.push(text); }, async () => "E:\\nodejs\\node.exe");
  assert.equal((await manage({ action: "copy-maintenance", text: "whoami" }, {})).error, "invalid-action");
  assert.equal((await createManagement(run, "linux", async () => {})({ action: "copy-maintenance" }, {})).error, "unsupported");
  const ok = await manage({ action: "copy-maintenance" }, { hindsight_api: "http://127.0.0.1:8899" });
  assert.deepEqual(ok, { copied: true });
  assert.equal(copied.length, 1);
  assert.ok(copied[0].startsWith("& 'E:\\nodejs\\node.exe' "));
  assert.ok(copied[0].endsWith(" maintain --port 8899"));
  assert.ok(!copied[0].includes("Stop-Process"));
  assert.ok(!copied[0].includes("--stream"));
  const before = await manage({ action: "status" }, { hindsight_api: "http://127.0.0.1:8899" });
  assert.equal(before.apiLocked, true);
  assert.equal(before.maintenanceCommand, copied[0]);
  assert.equal(before.job, undefined);
  // Lock released — next status must immediately reflect fresh apiLocked without waiting 30s cache.
  locked = false;
  const after = await manage({ action: "status" }, {});
  assert.equal(after.apiLocked, false);
  assert.equal(after.maintenanceCommand, "");
  assert.equal(versionCalls, 3);
  assert.equal((await manage({ action: "copy-maintenance" }, {})).error, "no-command");
});

function makeMaintainDeps(overrides = {}) {
  const lines = [];
  const calls = { stop: 0, start: 0, upgrade: 0, installWeb: 0, health: 0 };
  let tick = 0;
  let sigintHandler;
  const base = {
    platform: "win32",
    now: () => tick,
    sleep: async ms => { tick += ms; },
    write: line => lines.push(line),
    acquireLock: async () => async () => {},
    onSigint: handler => { sigintHandler = handler; return () => { sigintHandler = null; }; },
    apiInstallation: async () => ({ root: "C:\\Hindsight", python: "C:\\Hindsight\\.venv\\Scripts\\python.exe", sitePackages: "C:\\Hindsight\\.venv\\Lib\\site-packages", version: "1.3.1", broken: [] }),
    checkApiLock: async () => "",
    latestVersions: async () => ({ api: "1.3.3", web: "1.3.3" }),
    webPackage: async () => ({ version: "1.3.3" }),
    installWeb: async () => { calls.installWeb++; return "1.3.3"; },
    upgradeApi: async (_py, _run, _dry, onProgress) => {
      calls.upgrade++;
      onProgress?.({ step: 2, total: 5, label: "查询 PyPI 更新计划", detail: "解析依赖" });
      return { changed: true, pins: ["hindsight-api==1.3.3"] };
    },
    isAdmin: async () => true,
    inspectTask: async () => ({ exists: true, state: "Ready", enabled: true }),
    startTask: async () => { calls.start++; },
    listProcesses: async () => ({ named: [], venvPython: [], listeners: [] }),
    stopProcesses: async () => { calls.stop++; },
    pollHealth: async () => {
      calls.health++;
      return { ready: true, version: "1.3.3", status: "healthy", database: "connected" };
    }
  };
  return { deps: { ...base, ...overrides }, lines, calls, triggerSigint: () => sigintHandler?.() };
}

test("runMaintain formats human output without raw JSON and handles CLI arg errors", async () => {
  assert.equal(formatMaintainProgress({ step: 2, total: 5, label: "查询", detail: "ok" }), "[2/5] 查询 — ok");
  const summary = formatMaintainSummary({ exitCode: 0, elapsedMs: 131000, api: "1.3.1 -> 1.3.3", web: "1.3.3" });
  assert.ok(summary.includes("2m 11s"));
  assert.ok(summary.includes("1.3.1 -> 1.3.3"));

  const out = [];
  assert.equal((await runMaintainCli(["--bogus"], { write: l => out.push(l) })).exitCode, 2);
  assert.equal((await runMaintainCli(["--port", "0"], { write: l => out.push(l) })).exitCode, 2);
  assert.equal((await runMaintainCli(["--port", "abc"], { write: l => out.push(l) })).exitCode, 2);
  assert.equal((await runMaintainCli(["--port", "8888", "--port", "8889"], { write: l => out.push(l) })).exitCode, 2);
});

test("runMaintain fast-exits up-to-date and updates Web-only without stopping service", async () => {
  const up = makeMaintainDeps({
    apiInstallation: async () => ({ root: "C:\\H", python: "py", sitePackages: "sp", version: "1.3.3", broken: [] }),
    checkApiLock: async () => "C:\\H\\.venv\\Scripts\\hindsight-api.exe",
    latestVersions: async () => ({ api: "1.3.3", web: "1.3.3" }),
    webPackage: async () => ({ version: "1.3.3" })
  });
  const r1 = await runMaintain(up.deps, { port: 8888 });
  assert.equal(r1.exitCode, 0);
  assert.equal(up.calls.stop, 0);
  assert.equal(up.calls.upgrade, 0);
  assert.ok(up.lines.some(l => l.includes("已是最新")));
  assert.ok(up.lines.some(l => l.includes("connected")));
  assert.ok(up.lines.every(l => !l.includes('{"type":"progress"') && !l.includes('{"type":"result"')));

  const webOnly = makeMaintainDeps({
    apiInstallation: async () => ({ root: "C:\\H", python: "py", sitePackages: "sp", version: "1.3.3", broken: [] }),
    checkApiLock: async () => "C:\\H\\.venv\\Scripts\\hindsight-api.exe",
    latestVersions: async () => ({ api: "1.3.3", web: "1.3.4" }),
    webPackage: async () => ({ version: "1.3.3" }),
    installWeb: async () => { webOnly.calls.installWeb++; return "1.3.4"; }
  });
  const r2 = await runMaintain(webOnly.deps, { port: 8888 });
  assert.equal(r2.exitCode, 0);
  assert.equal(webOnly.calls.stop, 0);
  assert.equal(webOnly.calls.installWeb, 1);
});

test("runMaintain refuses non-admin locked, broken, missing, busy, and foreign port without stopping", async () => {
  const nonAdmin = makeMaintainDeps({
    checkApiLock: async () => "hindsight-api.exe",
    isAdmin: async () => false
  });
  assert.equal((await runMaintain(nonAdmin.deps)).exitCode, 5);
  assert.equal(nonAdmin.calls.stop, 0);

  const broken = makeMaintainDeps({
    apiInstallation: async () => ({ root: "C:\\H", python: "py", sitePackages: "C:\\H\\.venv\\Lib\\site-packages", version: "1.3.1", broken: ["~indsight_api"] })
  });
  assert.equal((await runMaintain(broken.deps)).exitCode, 1);
  assert.equal(broken.calls.stop, 0);
  assert.ok(broken.lines.some(l => l.includes("Get-ChildItem -LiteralPath")));

  const missing = makeMaintainDeps({ apiInstallation: async () => undefined });
  assert.equal((await runMaintain(missing.deps)).exitCode, 1);
  assert.equal(missing.calls.stop, 0);

  const busy = makeMaintainDeps({ acquireLock: async () => null });
  assert.equal((await runMaintain(busy.deps)).exitCode, 1);
  assert.equal(busy.calls.stop, 0);

  const foreign = makeMaintainDeps({
    checkApiLock: async () => "hindsight-api.exe",
    listProcesses: async () => ({ named: [], venvPython: [], listeners: [{ pid: 999, name: "nginx", path: "C:\\nginx\\nginx.exe" }] })
  });
  assert.equal((await runMaintain(foreign.deps)).exitCode, 1);
  assert.equal(foreign.calls.stop, 0);
  assert.ok(foreign.lines.some(l => l.includes("nginx")));
});

test("runMaintain restarts State=Ready task when python listener ran, skips missing/disabled/stopped tasks", async () => {
  let lockChecks = 0;
  let apiCalls = 0;
  const ready = makeMaintainDeps({
    apiInstallation: async () => ({
      root: "C:\\H", python: "py", sitePackages: "sp",
      version: apiCalls++ === 0 ? "1.3.1" : "1.3.3", broken: []
    }),
    checkApiLock: async () => (lockChecks++ === 0 ? "hindsight-api.exe" : ""),
    inspectTask: async () => ({ exists: true, state: "Ready", enabled: true }),
    listProcesses: async () => (lockChecks <= 1
      ? { named: [], venvPython: [{ pid: 42, name: "python", path: "C:\\H\\.venv\\Scripts\\python.exe" }], listeners: [{ pid: 42, name: "python", path: "C:\\H\\.venv\\Scripts\\python.exe" }] }
      : { named: [], venvPython: [], listeners: [] })
  });
  const res = await runMaintain(ready.deps, { port: 8899, lockTimeoutMs: 2000, lockIntervalMs: 100, healthTimeoutMs: 4000, healthIntervalMs: 100 });
  assert.equal(res.exitCode, 0);
  assert.equal(ready.calls.stop, 1);
  assert.equal(ready.calls.upgrade, 1);
  assert.equal(ready.calls.start, 1);
  assert.ok(ready.lines.some(l => l.includes("[2/5] 查询 PyPI 更新计划")));
  assert.ok(ready.lines.some(l => l.includes("1.3.1 -> 1.3.3")));
  assert.ok(ready.lines.every(l => !l.includes('{"type":"progress"') && !l.includes('{"type":"result"')));

  for (const task of [
    { exists: false, state: "", enabled: false },
    { exists: true, state: "Disabled", enabled: false }
  ]) {
    let lc = 0;
    const t = makeMaintainDeps({
      checkApiLock: async () => (lc++ === 0 ? "hindsight-api.exe" : ""),
      inspectTask: async () => task,
      listProcesses: async () => ({ named: [], venvPython: [], listeners: [] })
    });
    assert.equal((await runMaintain(t.deps, { lockTimeoutMs: 500, lockIntervalMs: 50 })).exitCode, 0);
    assert.equal(t.calls.start, 0);
  }

  const stopped = makeMaintainDeps({
    checkApiLock: async () => "",
    inspectTask: async () => ({ exists: true, state: "Ready", enabled: true }),
    listProcesses: async () => ({ named: [], venvPython: [], listeners: [] })
  });
  assert.equal((await runMaintain(stopped.deps)).exitCode, 0);
  assert.equal(stopped.calls.stop, 0);
  assert.equal(stopped.calls.start, 0);
});

test("runMaintain aborts without duplicate start on lock timeout and restarts on update/web/health failure or SIGINT", async () => {
  const stuck = makeMaintainDeps({
    checkApiLock: async () => "hindsight-api.exe",
    listProcesses: async () => ({ named: [], venvPython: [], listeners: [{ pid: 7, name: "python", path: "" }] })
  });
  assert.equal((await runMaintain(stuck.deps, { lockTimeoutMs: 200, lockIntervalMs: 50 })).exitCode, 1);
  assert.equal(stuck.calls.upgrade, 0);
  assert.equal(stuck.calls.start, 0);

  for (const err of [
    { error: "dependency-change", detail: "torch==2.5" },
    { error: "api-timeout", detail: "timed out" },
    { error: "api-update", detail: "boom" }
  ]) {
    let lc = 0;
    const failed = makeMaintainDeps({
      checkApiLock: async () => (lc++ === 0 ? "hindsight-api.exe" : ""),
      upgradeApi: async () => err
    });
    const res = await runMaintain(failed.deps, { lockTimeoutMs: 500, lockIntervalMs: 50, healthTimeoutMs: 500, healthIntervalMs: 50 });
    assert.equal(res.exitCode, 1);
    assert.equal(failed.calls.start, 1);
    assert.ok(failed.lines.some(l => l.includes("下一步：")));
  }

  let lcWeb = 0;
  const webFail = makeMaintainDeps({
    checkApiLock: async () => (lcWeb++ === 0 ? "hindsight-api.exe" : ""),
    webPackage: async () => ({ version: "1.3.2" }),
    installWeb: async () => { throw Error("npm-503"); }
  });
  const wf = await runMaintain(webFail.deps, { lockTimeoutMs: 500, lockIntervalMs: 50, healthTimeoutMs: 500, healthIntervalMs: 50 });
  assert.equal(wf.exitCode, 1);
  assert.equal(webFail.calls.start, 1);

  let lcHealth = 0;
  const unhealthy = makeMaintainDeps({
    checkApiLock: async () => (lcHealth++ === 0 ? "hindsight-api.exe" : ""),
    pollHealth: async () => ({ ready: false, version: "1.3.3", status: "degraded", database: "error" })
  });
  const uh = await runMaintain(unhealthy.deps, { lockTimeoutMs: 500, lockIntervalMs: 50, healthTimeoutMs: 250, healthIntervalMs: 50 });
  assert.equal(uh.exitCode, 1);
  assert.equal(unhealthy.calls.start, 1);
  assert.ok(unhealthy.lines.some(l => l.includes("degraded")));

  let lcInt = 0;
  const sig = makeMaintainDeps({
    checkApiLock: async () => (lcInt++ === 0 ? "hindsight-api.exe" : ""),
    upgradeApi: async () => { sig.triggerSigint(); return { changed: true }; }
  });
  const sr = await runMaintain(sig.deps, { lockTimeoutMs: 500, lockIntervalMs: 50, healthTimeoutMs: 500, healthIntervalMs: 50 });
  assert.equal(sr.exitCode, 130);
  assert.equal(sig.calls.start, 1);
});

test("copy-maintenance reports copy-failed cleanly when clipboard helper rejects", async () => {
  const run = async action => action === "version"
    ? { version: "1.3.1", root: "C:\\Hindsight", locked: true, broken: [] }
    : { online: true };
  const manage = createManagement(run, "win32", async () => { throw Error("clipboard-denied"); });
  const res = await manage({ action: "copy-maintenance" }, {});
  assert.equal(res.error, "copy-failed");
  assert.ok(res.detail.includes("clipboard-denied"));
});

test("installWeb cleans up leaked pending staging directory on failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hindsight-install-"));
  try {
    const events = [];
    await assert.rejects(() => installWeb(e => events.push(e), {
      step: 1, total: 2, runtimeDir: dir,
      runner: async (_cmd, args) => {
        const prefixIdx = args.indexOf("--prefix");
        const { mkdir } = await import("node:fs/promises");
        await mkdir(args[prefixIdx + 1], { recursive: true });
        throw Error("npm-failed");
      }
    }));
    assert.equal(events[0].step, 1);
    assert.equal(events[0].total, 2);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
