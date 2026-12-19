import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createWorkbenchPlugin } from "../page/service.mjs";
import { createManagement } from "../page/management.mjs";
import { probe, upgradeApi, latestVersions } from "../page/local.mjs";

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
  assert.deepEqual(calls, ["start", "version", "latest", "status"]);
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
