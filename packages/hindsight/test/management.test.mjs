import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createWorkbenchPlugin } from "../page/service.mjs";
import { buildMaintenanceCommand, createManagement } from "../page/management.mjs";
import {
  formatMaintainProgress,
  formatMaintainSummary,
  defaultPollHealth,
  defaultInspectTask,
  apiInstallation,
  maintenanceEnv,
  update,
  installWeb,
  latestVersions,
  parseLocalApiUrl,
  probe,
  inspectWeb,
  resumeWeb,
  runMaintain,
  runMaintainCli,
  upgradeApi
} from "../page/local.mjs";

test("Windows task discovery runs both PowerShell branches without contacting the scheduler",
  { skip: process.platform !== "win32" }, async () => {
    const inspect = task => defaultInspectTask(async (exe, args, opts) => {
      const script = args.pop();
      const fake = "function Get-ScheduledTask { " + task + " }\n";
      const stdout = execFileSync(exe, [...args, fake + script], { ...opts, encoding: "utf8" });
      return { stdout };
    });
    assert.deepEqual(await inspect("return $null"), { exists: false, enabled: false, state: "", root: "" });
    const task = await inspect(String.raw`[pscustomobject]@{State='Ready'; Actions=@(@{ Arguments='"C:\My Server\start-hidden.vbs"' })}`);
    assert.deepEqual(task, { exists: true, enabled: true, state: "Ready", root: "C:\\My Server" });
  });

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

test("a stale marker never hides a usable second port or grants control over it", async () => {
  const saved = { pid: 17, port: 9999, version: "old", state: "alive" };
  const inspect = overrides => inspectWeb({
    records: async () => [saved], installed: async () => ({ version: "current" }),
    bind: async port => port === 9999 ? "free" : "EADDRINUSE",
    check: async port => port === 19999 ? { port, connected: true } : null, ...overrides
  });
  const other = await inspect({});
  assert.equal(other.port, 19999);
  assert.equal(other.online, true);
  assert.equal(other.managed, false);
  assert.equal(other.version, undefined);
  const owned = await inspect({ records: async () => [saved, { pid: 18, port: 19999, state: "alive", version: "real" }] });
  assert.equal(owned.managed, true);
  assert.equal(owned.version, "real");
  const slow = await inspect({ bind: async () => "EADDRINUSE", check: async () => null });
  assert.equal(slow.managed, true);
  assert.equal(slow.online, false);
  const occupied = await inspect({ records: async () => [], bind: async () => "EADDRINUSE", check: async () => null });
  assert.equal(occupied.available, undefined);
  assert.equal(occupied.uncertain, true);
});

test("a verified Web wrapper can be stopped before it listens, without offering a duplicate start", async () => {
  const wrapper = { name: "starting.json", pid: 49, port: 9999, state: "alive" };
  const inspect = state => inspectWeb({
    records: async () => [{ ...wrapper, state }], light: true,
    bind: async () => "free", check: async () => assert.fail("free ports have no dashboard")
  });
  const waiting = await inspect("alive");
  assert.equal(waiting.online, false);
  assert.equal(waiting.managed, true);
  assert.equal(waiting.instance, wrapper.name);
  assert.equal(waiting.port, 9999);
  assert.notEqual(waiting.available, waiting.port);
  const gone = await inspect("dead");
  assert.equal(gone.interrupted, true);
  assert.equal(gone.instance, "free-9999");
  assert.equal((await inspect("unknown")).managed, false);
});

test("a foreign listener cannot force an unbounded Web probe or stall cancellation", async () => {
  const oversized = { service: "hindsight-control-plane", status: "ok",
    dataplane: { status: "connected" }, body: "x".repeat(70000) };
  const fetcher = async url => url.endsWith("/api/health") ? Response.json(oversized) : new Response("other app");
  assert.equal(await probe(9999, fetcher, true), null);
  const stalled = async url => url.endsWith("/api/health") ? new Response("not JSON") :
    new Response(new ReadableStream({ cancel: () => new Promise(() => {}) }), { status: 503 });
  assert.equal(await Promise.race([probe(9999, stalled), wait(350, "timeout")]), null);
});

test("resume is one-shot and limited to a confirmed Web lost with the previous host of this Magpie session", async () => {
  const ticket = { session: "123@456", pid: 45, host: 89, name: "abc", port: 9999 };
  const owner = { name: "abc", port: 9999, pid: 45, state: "dead" };
  const tries = [];
  const attempt = overrides => resumeWeb({
    session: async () => ticket.session, ticket: async () => ticket, records: async () => [owner],
    hostGone: () => true, consume: async () => tries.push("consumed"),
    start: async (_notify, options) => { tries.push(options); return { online: true, managed: true }; },
    ...overrides
  });
  for (const overrides of [
    { session: async () => "" }, { session: async () => "123@789" },
    { ticket: async () => null }, { records: async () => [] }, { hostGone: () => false },
    { records: async () => [{ ...owner, pid: 46 }] },
    { records: async () => [{ ...owner, name: "other" }] },
    { records: async () => [{ ...owner, state: "permission" }] },
    { records: async () => [{ ...owner, state: "alive" }] }
  ]) await attempt(overrides);
  assert.deepEqual(tries, []);
  assert.equal((await attempt({})).online, true);
  assert.deepEqual(tries, ["consumed", { resume: true, port: 9999, session: ticket.session }]);
});

test("the host reports pending recovery immediately and cancels on close or a changed connection", async () => {
  const calls = [];
  const manage = createManagement(async action => {
    calls.push(action);
    return { online: false, interrupted: true, available: 9999, instance: "free-9999" };
  }, "win32");
  let options = {};
  const schedule = () => manage.scheduleRecovery(() => options, () => true, 20);
  const cancel = schedule();
  const status = await manage({ action: "web" });
  assert.equal(status.job.action, "resume");
  assert.equal(status.job.running, true);
  assert.equal((await manage({ action: "start", instance: status.instance })).error, "busy");
  cancel();
  assert.equal((await manage({ action: "web" })).job, undefined);
  schedule();
  options = { api_key_env: "MAGPIE_HINDSIGHT_API_KEY" };
  await wait(40);
  assert.equal(calls.includes("resume"), false);
  options = {};
  assert.equal((await manage({ action: "web" })).job, undefined);
  schedule();
  await wait(40);
  assert.equal(calls.filter(call => call === "resume").length, 1);
  assert.equal((await manage({ action: "web" })).job.running, false);
});

test("the light Web check never scans Python or queries npm and discards an old result after a job", async () => {
  const calls = [];
  let finish;
  const manage = createManagement(async action => {
    calls.push(action);
    if (calls.length === 1) return { available: 9999, instance: "free-9999" };
    if (action === "web" && calls.length === 2) return new Promise(resolve => { finish = resolve; });
    return { online: true, managed: true };
  }, "win32");
  const { instance } = await manage({ action: "web" });
  const before = manage({ action: "web" });
  await manage({ action: "start", instance });
  await wait(0);
  const after = manage({ action: "web" });
  finish({ online: false });
  assert.equal((await before).error, "refresh-required");
  assert.equal((await after).online, true);
  assert.deepEqual(calls, ["web", "web", "start", "web"]);
});

test("management refuses arbitrary arguments, other platforms, concurrent starts and remote upgrades", async () => {
  const calls = [];
  let finish;
  const run = async action => {
    calls.push(action);
    if (action === "web") return { available: 9999, instance: "free-9999" };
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
  const { instance } = await manage({ action: "web" });
  assert.equal((await manage({ action: "start", instance }, {})).job.running, true);
  assert.equal((await manage({ action: "stop" }, {})).error, "busy");
  finish({});
  await wait(0);
  const status = await manage({ action: "status" }, {});
  assert.equal(status.apiVersion, "1.2.3");
  assert.equal(status.job.running, false);
  assert.equal(status.latest, undefined);
  assert.equal(status.latestCheckedAt, 0);
  assert.deepEqual(calls.slice().sort(), ["start", "status", "version", "web"]);
});

test("local status never contacts registries and explicit checks share in-flight work", async () => {
  const calls = [];
  let resolveStatus, resolveLatest;
  const run = async action => {
    calls.push(action);
    if (action === "status") return new Promise(resolve => { resolveStatus = resolve; });
    if (action === "latest") return new Promise(resolve => { resolveLatest = resolve; });
    if (action === "version") return { version: "1.3.3" };
  };
  const manage = createManagement(run, "win32", undefined, async () => "node");
  const status = manage({ action: "status" });
  const first = manage({ action: "latest" });
  const second = manage({ action: "latest" });
  resolveStatus({ online: true });
  assert.equal((await status).checkingLatest, true);
  assert.equal(calls.filter(a => a === "status").length, 1);
  assert.equal(calls.filter(a => a === "latest").length, 1);
  resolveLatest({ api: "1.4.1", web: "1.4.1" });
  const result = await first;
  assert.deepEqual(result, await second);
  assert.deepEqual(result.latest, { api: "1.4.1", web: "1.4.1" });
  assert.equal(result.apiVersion, "1.3.3");
  assert.ok(result.latestCheckedAt > 0);
  assert.equal(result.checkingLatest, false);
  const cached = manage({ action: "status" });
  resolveStatus({ online: true });
  assert.deepEqual(await cached, result);
  assert.equal(calls.filter(a => a === "latest").length, 1);
  const retry = manage({ action: "latest" });
  resolveStatus({ online: true });
  resolveLatest(Promise.reject(Error("offline")));
  assert.deepEqual((await retry).latest, { api: "", web: "" });
});

test("update needs no prior online check and reports the confirmed API version on the job", async () => {
  const calls = [];
  const manage = createManagement(async action => {
    calls.push(action);
    if (action === "update") return { changed: true, apiVersion: "1.4.1" };
    return {};
  }, "win32", undefined, async () => "node");
  assert.equal((await manage({ action: "update" })).job.running, true);
  await wait(0);
  const { job } = await manage({ action: "status" });
  assert.equal(job.apiVersion, "1.4.1");
  assert.equal(job.changed, true);
  assert.deepEqual(calls.sort(), ["status", "update", "version"]);
});

test("maintenance children receive no plugin credential regardless of environment key casing", async () => {
  const fake = Object.freeze({ PATH: "test", MAGPIE_HINDSIGHT_API_KEY: "fake", Magpie_Hindsight_Api_Key: "fake2" });
  assert.deepEqual(maintenanceEnv(fake), { PATH: "test" });
  await upgradeApi("fake", async (_cmd, args, options) => {
    assert.ok(options.env && !Object.keys(options.env).some(key => key.toUpperCase() === "MAGPIE_HINDSIGHT_API_KEY"));
    assert.ok(args.includes("--dry-run"));
    return { stdout: '{"install":[]}' };
  });
});

test("every local action fails closed before inspection, job disclosure or clipboard access for unsupported targets", async () => {
  const calls = [];
  const spy = async (...args) => { calls.push(args); return {}; };
  const manage = createManagement(spy, "win32", spy, spy);
  for (const config of [
    { hindsight_api: "https://remote.example" }, { hindsight_api: "http://localhost:8899/" },
    { hindsight_api: "http://127.0.0.1" }, { hindsight_api: "http://127.0.0.1:8888/v1" },
    { hindsight_api: "http://key@127.0.0.1:8888" }, { hindsight_api: "https://localhost:8888" },
    { hindsight_api: "http://localhost:8888", api_key: "fake-key" }, { api_key_env: "MISSING_VAR" }
  ]) {
    for (const action of ["web", "status", "latest", "start", "stop", "open", "update", "copy-maintenance"]) {
      assert.deepEqual(await manage({ action }, config), { error: "not-local" });
    }
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await manage(null, {}), { error: "invalid-action" });
  assert.equal((await manage({ action: "status" }, { hindsight_api: "http://localhost:8888/" })).localApi, true);
});

test("maintenance accepts both /version formats and rejects a disconnected database", async () => {
  for (const version of [{ version: "1.4.1" }, { api_version: "1.3.3" }]) {
    const check = database => defaultPollHealth(8888, async (url, options) => {
      assert.equal(options.redirect, "error");
      return Response.json(url.endsWith("/version") ? version : { status: "healthy", database });
    });
    assert.equal((await check("connected")).ready, true);
    assert.equal((await check("error")).ready, false);
  }
});

test("1.4.1 slim-only installations stay slim and ambiguous installations cannot update", async () => {
  const root = await mkdtemp(join(tmpdir(), "hindsight-venv-"));
  try {
    const site = join(root, ".venv", "Lib", "site-packages");
    await mkdir(join(root, ".venv", "Scripts"), { recursive: true });
    await writeFile(join(root, ".venv", "Scripts", "python.exe"), "");
    await mkdir(join(site, "hindsight_api_slim-1.4.1.dist-info"), { recursive: true });
    const api = await apiInstallation(root);
    assert.equal(api.version, "1.4.1");
    assert.equal(api.distribution, "hindsight-api-slim");
    assert.equal(api.ambiguous, false);
    const requests = [];
    const execute = async (_, args) => { requests.push(args); return { stdout: '{"install":[]}' }; };
    await upgradeApi(api.python, execute, true, undefined, api.distribution);
    assert.equal(requests[0].at(-1), "hindsight-api-slim");
    await mkdir(join(site, "hindsight_api-1.4.1.dist-info"));
    const full = await apiInstallation(root);
    assert.equal(full.distribution, "hindsight-api");
    assert.equal(full.ambiguous, false);
    await mkdir(join(site, "hindsight_api-1.3.3.dist-info"));
    const mixed = await apiInstallation(root);
    assert.equal(mixed.ambiguous, true);
    assert.equal((await update(undefined, { apiInstallation: async () => mixed, execute })).error, "api-unverified");
    assert.equal(requests.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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
  assert.deepEqual(parseLocalApiUrl("http://localhost"), { localApi: true, port: 80 });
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
  const ok = await manage({ action: "copy-maintenance" }, { hindsight_api: "http://127.0.0.1:8888" });
  assert.deepEqual(ok, { copied: true });
  assert.equal(copied.length, 1);
  assert.ok(copied[0].startsWith("& 'E:\\nodejs\\node.exe' "));
  assert.ok(copied[0].endsWith(" maintain"));
  assert.ok(!copied[0].includes("Stop-Process"));
  assert.ok(!copied[0].includes("--stream"));
  const before = await manage({ action: "status" }, { hindsight_api: "http://127.0.0.1:8888" });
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

function runningSnapshot(root = "C:\\Hindsight") {
  const launcher = { pid: 40, path: root + "\\.venv\\Scripts\\hindsight-api.exe", born: 1 };
  const venv = { pid: 41, path: root + "\\.venv\\Scripts\\python.exe", born: 2, parent: 40 };
  const listener = { pid: 42, name: "python", path: "C:\\Python\\python.exe", born: 3, parent: 41 };
  return { named: [launcher, venv, listener], listeners: [listener] };
}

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
    apiInstallation: async () => ({ root: "C:\\Hindsight", python: "C:\\Hindsight\\.venv\\Scripts\\python.exe", sitePackages: "C:\\Hindsight\\.venv\\Lib\\site-packages", version: calls.upgrade ? "1.3.3" : "1.3.1", broken: [] }),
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
    inspectTask: async () => ({ exists: true, state: "Ready", enabled: true, root: "C:\\Hindsight" }),
    startTask: async () => { calls.start++; },
    listProcesses: async () => overrides.checkApiLock && !calls.stop ? runningSnapshot() : { named: [], listeners: [] },
    stopProcesses: async () => { calls.stop++; },
    pollHealth: async () => {
      calls.health++;
      return { ready: true, version: "1.3.3", status: "healthy", database: "connected" };
    }
  };
  const deps = { ...base, ...overrides };
  const install = deps.upgradeApi;
  deps.upgradeApi = async (py, run, dry, progress, distribution, beforeInstall) =>
    await beforeInstall() || install(py, run, dry, progress, distribution);
  return { deps, lines, calls, triggerSigint: () => sigintHandler?.() };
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
    inspectTask: async () => ({ exists: true, state: "Ready", enabled: true, root: "C:\\H" }),
    listProcesses: async () => (lockChecks <= 1
      ? runningSnapshot("C:\\H")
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
    assert.equal((await runMaintain(t.deps, { lockTimeoutMs: 500, lockIntervalMs: 50 })).exitCode, 1);
    assert.equal(t.calls.stop, 0);
    assert.equal(t.calls.upgrade, 0);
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
    listProcesses: async () => runningSnapshot()
  });
  assert.equal((await runMaintain(stuck.deps, { lockTimeoutMs: 200, lockIntervalMs: 50 })).exitCode, 1);
  assert.equal(stuck.calls.stop, 1);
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

test("unknown python listeners, other virtual environments, hidden owners and mismatched tasks are never stopped", async () => {
  for (const snapshot of [
    runningSnapshot("C:\\Hindsight2"),
    { named: [], listeners: [{ pid: 123, name: "python", path: "C:\\Hindsight\\.venv\\Scripts\\python.exe" }] },
    { named: [], listeners: [{ pid: 123, name: "", path: "" }] },
    { named: [], listeners: [{ pid: 123, name: "hindsight-api", path: "C:\\Hindsight\\.venv-other\\Scripts\\hindsight-api.exe" }] },
    { named: [], listeners: [] }
  ]) {
    const t = makeMaintainDeps({ checkApiLock: async () => "locked", listProcesses: async () => snapshot });
    assert.equal((await runMaintain(t.deps)).exitCode, 1);
    assert.equal(t.calls.stop + t.calls.start + t.calls.upgrade, 0);
  }
  const t = makeMaintainDeps({
    listProcesses: async () => runningSnapshot(),
    inspectTask: async () => ({ exists: true, enabled: true, state: "Ready", root: "C:\\other" })
  });
  assert.equal((await runMaintain(t.deps)).exitCode, 1);
  assert.equal(t.calls.stop + t.calls.start + t.calls.upgrade, 0);
});

test("maintenance checks the actual pip plan before any interruption, including pure GPU meta-packages", async () => {
  for (const dep of ["azure-core", "nvidia-cuda-runtime-cu12", "torch", "onnxruntime_gpu", "cuda-python"]) {
    const fixture = pipFixture(dep, ["azure-core"]);
    const t = makeMaintainDeps({
      checkApiLock: async () => "locked",
      execute: fixture.run
    });
    t.deps.upgradeApi = upgradeApi;
    assert.equal((await runMaintain(t.deps)).exitCode, 1);
    assert.equal(t.calls.stop + t.calls.start, 0);
    assert.equal(fixture.calls.length, 2);
    assert.ok(t.lines.some(line => line.includes("dependency-change")));
  }
});

test("the validated plan stops only its listener and rejects a healthy but stale running version", async () => {
  const order = [];
  const fixture = pipFixture("azure-core", []);
  const snapshot = runningSnapshot();
  snapshot.named.push({ pid: 11, path: "C:\\other\\.venv\\Scripts\\hindsight-api.exe" });
  let stopped = false;
  const t = makeMaintainDeps({
    checkApiLock: async () => stopped ? "" : "locked",
    listProcesses: async () => stopped ? { named: [], listeners: [] } : snapshot,
    apiInstallation: async () => ({ root: "C:\\Hindsight", python: "fake", version: stopped ? "1.3.3" : "1.3.1" }),
    execute: async (python, args) => {
      order.push(args.includes("--dry-run") ? "plan" : args.includes("--no-deps") ? "install" : args.at(-1));
      return fixture.run(python, args);
    },
    stopProcesses: async pids => { order.push(pids); stopped = true; },
    startTask: async () => order.push("restart"),
    pollHealth: async () => ({ ready: true, version: "1.3.1", status: "healthy", database: "connected" })
  });
  t.deps.upgradeApi = upgradeApi;
  const result = await runMaintain(t.deps, { healthTimeoutMs: 150, healthIntervalMs: 50 });
  assert.equal(result.exitCode, 1);
  assert.match(result.health, /运行版本不符/);
  assert.deepEqual(order, ["plan", "--format=json", [42], "install", "check", "restart"]);
});

test("workbench checks the listener again between pip planning and installation", async () => {
  const fixture = pipFixture("azure-core", []);
  let checks = 0;
  const result = await update(undefined, {
    apiInstallation: async () => ({ root: "C:\\Hindsight", python: "fake", broken: [] }),
    checkApiLock: async () => "",
    listProcesses: async () => checks++ ? runningSnapshot("C:\\other") : { named: [], listeners: [] },
    execute: fixture.run
  });
  assert.equal(result.error, "api-unverified");
  assert.equal(fixture.calls.length, 2);
});

test("empty pip plans distinguish confirmed currency from offline and incompatible environments", async () => {
  for (const [version, error] of [
    ["1.4.1", "api-incompatible"], ["", "api-version-unknown"], ["1.3.3", undefined], ["1.3.2", undefined]
  ]) {
    const { deps, calls } = makeMaintainDeps({
      apiInstallation: async () => ({ root: "C:\\Hindsight", python: "fake", version: "1.3.3", broken: [] }),
      latestVersions: async () => ({ api: version, web: "1.4.1" }),
      execute: async (_cmd, args) => {
        assert.ok(args.includes("--dry-run"));
        return { stdout: '{"install":[]}' };
      },
      upgradeApi: async () => ({ changed: false })
    });
    const result = await update(undefined, deps);
    assert.equal(result.error, error);
    assert.equal(result.apiVersion, "1.3.3");
    assert.equal(calls.installWeb, error ? 0 : 1);
    if (!error) assert.equal(result.changed, false);
    if (error) {
      const cli = await runMaintain(deps);
      assert.equal(cli.exitCode, 1);
      assert.ok(cli.status.includes(error));
      assert.equal(calls.installWeb, 0);
    }
  }
});

test("workbench checks the actual API install before staging Web, including slim-only 1.4.1", async () => {
  for (const [distribution, after, valid] of [
    ["hindsight-api", { version: "1.3.3" }, false],
    ["hindsight-api", { version: "1.4.0" }, false],
    ["hindsight-api", { version: "1.4.1", ambiguous: true }, false],
    ["hindsight-api", { version: "1.4.1", broken: ["~indsight"] }, false],
    ["hindsight-api", { version: "1.4.1", distribution: "hindsight-api-slim" }, false],
    ["hindsight-api", null, false],
    ["hindsight-api", { version: "1.4.1" }, true],
    ["hindsight-api-slim", { version: "1.4.1" }, true]
  ]) {
    const reads = [];
    const root = "C:\\Hindsight";
    const api = { root, python: "fake", version: "1.3.3", broken: [], distribution };
    const { calls, deps } = makeMaintainDeps({
      apiInstallation: async knownRoot => {
        reads.push(knownRoot);
        return reads.length === 1 ? api : after && { ...api, ...after };
      },
      latestVersions: async () => ({ api: "1.4.1", web: "1.4.1" }),
      execute: async (_cmd, args) => {
        if (args.includes("--dry-run")) return { stdout: JSON.stringify({ install: [
          { metadata: { name: distribution, version: "1.4.1" } }
        ] }) };
        if (args.includes("list")) return { stdout: "[]" };
        return { stdout: "" };
      }
    });
    const result = await update(undefined, deps);
    assert.deepEqual(reads, [undefined, root]);
    assert.equal(calls.installWeb, valid ? 1 : 0);
    if (valid) {
      assert.equal(result.changed, true);
      assert.equal(result.apiVersion, "1.4.1");
    } else {
      assert.equal(result.error, "api-unverified");
      assert.equal(result.changed, undefined);
    }
  }
});

test("a newer local version cannot trigger an automatic downgrade", async () => {
  const t = makeMaintainDeps({
    latestVersions: async () => ({ api: "1.2.9", web: "1.3.2" }),
    checkApiLock: async () => "locked"
  });
  assert.equal((await runMaintain(t.deps)).exitCode, 0);
  assert.equal(t.calls.stop + t.calls.start + t.calls.upgrade + t.calls.installWeb, 0);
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
      runner: async (_cmd, args, options) => {
        assert.ok(options.env && !Object.keys(options.env).some(key => key.toUpperCase() === "MAGPIE_HINDSIGHT_API_KEY"));
        const prefixIdx = args.indexOf("--prefix");
        const { mkdir } = await import("node:fs/promises");
        await mkdir(args[prefixIdx + 1], { recursive: true });
        throw Error("npm-failed");
      }
    }), /npm-failed/);
    assert.equal(events[0].step, 1);
    assert.equal(events[0].total, 2);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("web actions bind to the observed instance and cannot stop a replacement, use a path or call internal recovery", async () => {
  const first = "11111111-2222-3333-4444-555555555555.json";
  const second = "66666666-7777-8888-9999-000000000000.json";
  let current = first;
  const actions = [];
  const manage = createManagement(async (action, progress, instance) => {
    if (action === "web") return { online: true, managed: true, port: 9999, instance: current };
    actions.push([action, instance]);
    return {};
  }, "win32");
  const original = await manage({ action: "web" });
  for (const action of ["stop", "start", "open"])
    assert.equal((await manage({ action })).error, "instance-changed");
  current = second;
  await manage({ action: "web" });
  assert.equal((await manage({ action: "stop", instance: original.instance })).error, "instance-changed");
  for (const input of [{ action: "stop", instance: "../" + first }, { action: "stop", instance: "" },
    { action: "open", instance: "external-22" }, { action: "resume" }, { action: "update", instance: second }])
    assert.equal((await manage(input)).error, "invalid-action");
  assert.deepEqual(actions, []);
  assert.equal((await manage({ action: "stop", instance: second })).job.running, true);
  assert.deepEqual(actions, [["stop", second]]);
});
