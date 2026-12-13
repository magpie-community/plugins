import assert from "node:assert/strict";
import test from "node:test";
import http, { createServer } from "node:http";
import { connect } from "node:net";
import { fork } from "node:child_process";
import { promises as filesystem } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loopbackFetch as fetch } from "../lib/loopback.mjs";
import { startServer } from "../lib/server.mjs";
import { DEFAULT_MONITOR_CONFIG } from "../lib/monitor.mjs";
import { identityOf, requestHandover, activate, waitForRetry } from "../lib/lifecycle.mjs";

const models = [{ id: "mock/a", name: "A", provider: "Mock" }];
const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="8"/></svg>';
const gateway = { listModels: async () => models, generate: async () => ({ text: svg }) };
const config = { ...DEFAULT_MONITOR_CONFIG, enabled: true, intervalMs: 10_800_000, models: [models[0].id] };
async function temporary(t) {
  const path = await mkdtemp(join(tmpdir(), "pelican-lifecycle-"));
  t.after(async () => {
    assert.equal(dirname(resolve(path)), resolve(tmpdir()));
    assert.ok(basename(path).startsWith("pelican-lifecycle-"));
    await rm(path, { recursive: true, force: true });
  });
  return path;
}
async function client(port) {
  const base = `http://127.0.0.1:${port}`;
  const page = await fetch(base);
  const html = await page.text();
  const token = html.match(/name="pelican-token" content="([a-f0-9]{64})"/)?.[1];
  const diagnostic = html.slice(0, 240).replace(/[a-f0-9]{64}/g, "[redacted]");
  const context = `port=${port}; status=${page.status}; connection=${page.headers.get("connection")}; body=${diagnostic}`;
  assert.equal(page.status, 200, `loopback page ${context}`);
  assert.ok(token, `loopback page missing token; ${context}`);
  return async (path, data) => fetch(`${base}/api/${path}`, { headers: { "x-pelican-token": token,
    ...(data === undefined ? {} : { "content-type": "application/json" }) },
    ...(data === undefined ? {} : { method: "POST", body: JSON.stringify(data) }) });
}

test("an awaited startup retry keeps its own event-loop work alive and remains cancellable", async () => {
  await waitForRetry(new AbortController().signal, 1);
  const controller = new AbortController();
  const reason = new Error("cancel retry");
  const waiting = waitForRetry(controller.signal, 60_000);
  controller.abort(reason);
  await assert.rejects(waiting, (error) => error === reason);
});

test("cooperative handover preserves saved settings and artwork and cancels old scheduled work before restore", async (t) => {
  const dataDir = await temporary(t);
  const clock = { time: Date.now(), timers: new Map(), now() { return this.time; },
    setTimeout(fn, delay) { const timer = { unref() {} }; this.timers.set(timer, { fn, delay }); return timer; },
    clearTimeout(timer) { this.timers.delete(timer); } };
  let phase = "good";
  let aborted = false;
  let started;
  const began = new Promise((resolve) => { started = resolve; });
  const ownerIdentity = identityOf();
  const old = await startServer({ port: 0, dataDir, monitorClock: clock, identity: ownerIdentity, gateway: {
    listModels: gateway.listModels,
    generate: ({ signal }) => phase === "good" ? Promise.resolve({ text: svg }) : new Promise((_resolve, reject) => {
      started(); signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true });
    }),
  } });
  t.after(() => old.close());
  const api = await client(old.port);
  assert.equal((await api("monitor", config)).status, 200);
  const fire = () => {
    const [timer, { fn, delay }] = [...clock.timers][0]; clock.timers.delete(timer); clock.time += delay; return fn();
  };
  await fire();
  phase = "blocked";
  const running = fire();
  await began;
  const candidate = { ...identityOf(), generation: { at: ownerIdentity.generation.at + 1, nonce: "f".repeat(32) } };
  const nextClock = { ...clock, timers: new Map() };
  let newCalls = 0;
  const next = await startServer({ port: old.port, dataDir, bindTries: 3, identity: candidate, monitorClock: nextClock,
    gateway: { ...gateway, generate: async () => { newCalls++; return { text: svg }; } } });
  t.after(() => next.close());
  await running;
  assert.equal(aborted, true);
  assert.equal(clock.timers.size, 0);
  assert.equal(nextClock.timers.size, 1);
  assert.equal(newCalls, 0);
  const nextApi = await client(next.port);
  const snapshot = await (await nextApi("monitor")).json();
  assert.deepEqual(snapshot.config, config);
  assert.equal(snapshot.history.length, 2);
  assert.equal(snapshot.history[0].results[0].status, "cancelled");
  assert.equal(snapshot.health[0].lastArtwork.kind, "svg");
  assert.equal((await (await nextApi("monitor/artwork?model=mock%2Fa")).json()).artwork.code, svg);
  const disk = JSON.parse(await readFile(join(dataDir, "monitor.json"), "utf8"));
  assert.equal(disk.history.length, 2);
  const ownerText = await readFile(join(dataDir, "service-owner.json"), "utf8");
  assert.equal(JSON.parse(ownerText).instanceId, candidate.instanceId);
  assert.equal((await stat(join(dataDir, "service-owner.json"))).mode & 0o777, 0o600);
  const html = await (await fetch(`http://127.0.0.1:${next.port}`)).text();
  assert.ok(!html.includes(candidate.controlToken));
  assert.equal(next.close(), next.close(), "server close is idempotent");
});

test("handover cannot be authorized by page tokens, browser origins, stale receivers or older candidates", async (t) => {
  const dataDir = await temporary(t);
  const identity = identityOf();
  const info = await startServer({ port: 0, dataDir, gateway, identity });
  t.after(() => info.close());
  const api = await client(info.port);
  const candidate = { ...identityOf(), receiver: identity.instanceId,
    generation: { at: identity.generation.at + 10, nonce: "f".repeat(32) } };
  const post = (body, headers = {}) => fetch(`http://127.0.0.1:${info.port}/internal/handover`, { method: "POST",
    headers: { "content-type": "application/json", "x-pelican-control": identity.controlToken, ...headers }, body: JSON.stringify(body) });
  assert.equal((await post(candidate, { "x-pelican-control": "0".repeat(64) })).status, 403);
  assert.equal((await post(candidate, { origin: "null" })).status, 403);
  assert.equal((await post({ ...candidate, receiver: "a".repeat(32) })).status, 400);
  assert.equal((await post({ ...candidate, parentPid: identity.parentPid + 1 })).status, 400);
  assert.equal((await post({ ...candidate, generation: identity.generation })).status, 409);
  assert.equal((await api("monitor")).status, 200);
  await assert.rejects(startServer({ port: info.port, dataDir, gateway, bindTries: 1,
    identity: { ...identityOf(), generation: { at: identity.generation.at - 1, nonce: "0".repeat(32) } } }),
  (error) => error.code === "SERVICE_SUPERSEDED");
  assert.equal((await api("monitor")).status, 200);
});

test("foreign listeners and symlink owner records are never retired; occupied startup is cancellable", async (t) => {
  const dataDir = await temporary(t);
  let requests = 0;
  const blocker = createServer((_req, res) => { requests++; res.end("foreign"); });
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const port = blocker.address().port;
  const identity = identityOf();
  const target = join(dataDir, "unrelated.json");
  await writeFile(target, JSON.stringify({ ...identityOf(), port }), { mode: 0o600 });
  await symlink(target, join(dataDir, "service-owner.json"));
  await requestHandover({ dataDir, port, identity });
  assert.equal(requests, 0);
  const abort = new AbortController();
  const pending = startServer({ port, dataDir, gateway, bindTries: 30, signal: abort.signal });
  abort.abort();
  await assert.rejects(pending, (error) => error.name === "AbortError");
  assert.equal(requests, 0);
  assert.equal((await fetch(`http://127.0.0.1:${port}`)).status, 200);
});

test("EOF during ownership initialization cannot publish a late stale owner or start a scheduler", async (t) => {
  const dataDir = await temporary(t);
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const port = blocker.address().port;
  await new Promise((resolve) => blocker.close(resolve));
  const realOpen = filesystem.open;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let entered;
  const opening = new Promise((resolve) => { entered = resolve; });
  let delayed = false;
  let listener;
  const realCreate = http.createServer;
  t.mock.method(http, "createServer", (...args) => { listener = realCreate(...args); return listener; });
  t.mock.method(filesystem, "open", async (path, ...args) => {
    if (!delayed && String(path).includes("service-owner.json.")) {
      delayed = true; entered(); await gate;
    }
    return realOpen(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { release(); t.mock.restoreAll(); syncBuiltinESMExports(); });
  const abort = new AbortController();
  const old = startServer({ port, dataDir, gateway, signal: abort.signal });
  // Attach the rejection handler now; EOF is allowed to reject before successor.
  const cancelled = assert.rejects(old, (error) => error.name === "AbortError");
  await opening;
  // Preserve the 503 assertion on an already accepted socket. A new socket
  // delivered after retirement is now deliberately destroyed immediately.
  const accepted = new Promise((resolve) => listener.once("connection", resolve));
  const socket = connect(port, "127.0.0.1");
  t.after(() => socket.destroy());
  await accepted;
  let raw = "";
  const response = new Promise((resolve, reject) => {
    socket.on("data", (chunk) => { raw += chunk; });
    socket.once("end", () => resolve(Number(raw.match(/^HTTP\/1\.1 (\d{3})/)?.[1])));
    socket.once("error", reject);
  });
  abort.abort();
  socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
  assert.equal(await response, 503);
  const nextIdentity = identityOf();
  const next = startServer({ port, dataDir, gateway, bindTries: 3, identity: nextIdentity });
  release();
  await cancelled;
  const info = await next;
  t.after(() => info.close());
  assert.equal(JSON.parse(await readFile(join(dataDir, "service-owner.json"), "utf8")).instanceId, nextIdentity.instanceId);
  assert.equal((await (await (await client(port))("monitor")).json()).config.enabled, false);
});

test("abort during a pending bind cannot reject startup before the eventual listener is fully closed", async (t) => {
  const dataDir = await temporary(t);
  const realCreate = http.createServer;
  let beganBind;
  const binding = new Promise((resolve) => { beganBind = resolve; });
  let beganClose;
  const closing = new Promise((resolve) => { beganClose = resolve; });
  let releaseBind;
  let releaseClose;
  let port;
  const mock = t.mock.method(http, "createServer", (...args) => {
    const server = realCreate(...args);
    const realListen = server.listen;
    const realClose = server.close;
    server.listen = (...listenArgs) => {
      let released = false;
      releaseBind = () => { if (!released) { released = true; realListen.apply(server, listenArgs); } };
      beganBind();
      return server;
    };
    server.close = (callback) => {
      port = server.address()?.port;
      let released = false;
      releaseClose = () => { if (!released) { released = true; realClose.call(server, callback); } };
      beganClose();
      return server;
    };
    return server;
  });
  syncBuiltinESMExports();
  const abort = new AbortController();
  let result;
  const pending = startServer({ port: 0, dataDir, gateway, signal: abort.signal });
  const finished = pending.then((value) => { result = value; }, (error) => { result = error; });
  t.after(async () => {
    abort.abort();
    if (releaseBind) { releaseBind(); await closing; releaseClose(); }
    await finished;
    mock.mock.restore(); syncBuiltinESMExports();
  });
  assert.equal(mock.mock.callCount(), 1, "the delayed-bind probe must intercept the actual HTTP listener factory");
  await binding;
  abort.abort();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(result, undefined, "retirement must include the still-pending bind");
  releaseBind();
  await closing;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(result, undefined, "startup must not reject before the late listener is fully closed");
  releaseClose();
  await finished;
  assert.equal(result.name, "AbortError");
  mock.mock.restore(); syncBuiltinESMExports();
  const next = await startServer({ port, dataDir, gateway });
  t.after(() => next.close());
  assert.equal(next.port, port);
  assert.equal((await (await client(next.port))("monitor")).status, 200);
});

test("racing three generations converge to the newest owner without an older waiter stealing it back", async (t) => {
  const dataDir = await temporary(t);
  const identity = identityOf();
  const first = await startServer({ port: 0, dataDir, gateway, identity });
  t.after(() => first.close());
  const second = { ...identityOf(), generation: { at: identity.generation.at + 1, nonce: "1".repeat(32) } };
  const third = { ...identityOf(), generation: { at: identity.generation.at + 2, nonce: "2".repeat(32) } };
  const results = await Promise.allSettled([
    startServer({ port: first.port, dataDir, gateway, bindTries: 5, identity: second }),
    startServer({ port: first.port, dataDir, gateway, bindTries: 5, identity: third }),
  ]);
  for (const result of results) if (result.status === "fulfilled") t.after(() => result.value.close());
  assert.equal(results[1].status, "fulfilled");
  if (results[0].status === "rejected") assert.equal(results[0].reason.code, "SERVICE_SUPERSEDED");
  const current = JSON.parse(await readFile(join(dataDir, "service-owner.json"), "utf8"));
  assert.equal(current.instanceId, third.instanceId);
  assert.equal((await (await client(first.port))("monitor")).status, 200);
});

test("shutdown retries a dirty monitor save and releases the port even if storage is still broken", async (t) => {
  for (const persistent of [false, true]) await t.test(String(persistent), async (t) => {
    const dataDir = await temporary(t);
    const clock = { time: Date.now(), timer: null, now() { return this.time; },
      setTimeout(fn, delay) { this.timer = fn; return { unref() {} }; }, clearTimeout() {} };
    let calls = 0;
    const info = await startServer({ port: 0, dataDir, monitorClock: clock, gateway: { ...gateway,
      generate: async () => { calls++; return { text: svg }; } } });
    t.after(() => info.close());
    const api = await client(info.port);
    assert.equal((await api("monitor", config)).status, 200);
    const realOpen = filesystem.open;
    let failures = 0;
    const mock = t.mock.method(filesystem, "open", async (path, ...args) => {
      if (String(path).includes("monitor.json.") && (persistent || failures === 0)) {
        failures++; throw Object.assign(new Error("simulated disk full"), { code: "ENOSPC" });
      }
      return realOpen(path, ...args);
    });
    syncBuiltinESMExports();
    await clock.timer();
    await info.close();
    mock.mock.restore(); syncBuiltinESMExports();
    const disk = JSON.parse(await readFile(join(dataDir, "monitor.json"), "utf8"));
    assert.equal(disk.history.length, persistent ? 0 : 1, `persistentlyBroken=${persistent}; failures=${failures}`);
    assert.equal(failures, persistent ? 2 : 1, `persistentlyBroken=${persistent}; history=${disk.history.length}`);
    assert.equal(calls, 1);
    // It must never permanently keep a 503 listener because of one I/O error.
    const next = await startServer({ port: info.port, dataDir, gateway });
    t.after(() => next.close());
    assert.equal(next.port, info.port);
  });
});

test("shutdown waits for a delayed failed progress write, retries it and only then permits restoration", async (t) => {
  const dataDir = await temporary(t);
  const clock = { now: () => Date.now(), timer: null,
    setTimeout(fn) { this.timer = fn; return { unref() {} }; }, clearTimeout() {} };
  const info = await startServer({ port: 0, dataDir, gateway, monitorClock: clock });
  t.after(() => info.close());
  assert.equal((await (await client(info.port))("monitor", config)).status, 200);
  const realOpen = filesystem.open;
  let entered;
  const began = new Promise((resolve) => { entered = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let writes = 0;
  const mock = t.mock.method(filesystem, "open", async (path, ...args) => {
    if (String(path).includes("monitor.json.")) {
      writes++;
      if (writes === 1) { entered(); await gate; throw Object.assign(new Error("delayed disk full"), { code: "ENOSPC" }); }
    }
    return realOpen(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { release(); mock.mock.restore(); syncBuiltinESMExports(); });
  const round = clock.timer();
  await began;
  let closed = false;
  const closing = info.close().then(() => { closed = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, false, "a pending disk write is a shutdown barrier, not a best-effort task");
  release();
  await Promise.all([round, closing]);
  assert.equal(writes, 2);
  mock.mock.restore(); syncBuiltinESMExports();
  const next = await startServer({ port: info.port, dataDir, gateway });
  t.after(() => next.close());
  const snapshot = await (await (await client(next.port))("monitor")).json();
  assert.deepEqual(snapshot.config, config);
  assert.equal(snapshot.history.length, 1);
  assert.equal(snapshot.history[0].results[0].status, "completed");
  assert.equal(snapshot.health[0].lastArtwork.kind, "svg");
});

test("shutdown drains only this listener's accepted sockets and no old page capability remains reusable", async (t) => {
  const dataDir = await temporary(t);
  const first = await startServer({ port: 0, dataDir, gateway });
  t.after(() => first.close());
  const oldPage = await fetch(`http://127.0.0.1:${first.port}`);
  assert.equal(oldPage.headers.get("connection"), "close");
  const oldToken = (await oldPage.text()).match(/name="pelican-token" content="([a-f0-9]{64})"/)[1];
  const accepted = new Promise((resolve) => first.server.once("connection", resolve));
  const socket = connect(first.port, "127.0.0.1");
  t.after(() => socket.destroy());
  await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
  const oldSocket = await accepted;
  socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${first.port}\r\n`); // Deliberately incomplete headers.
  await first.close();
  assert.equal(oldSocket.destroyed, true);
  const next = await startServer({ port: first.port, dataDir, gateway });
  t.after(() => next.close());
  const stale = await fetch(`http://127.0.0.1:${next.port}/api/monitor`, { headers: { "x-pelican-token": oldToken } });
  assert.equal(stale.status, 403);
  assert.equal((await (await client(next.port))("monitor")).status, 200);
});

test("a stuck catalog read cannot keep the retiring service or monitor mutation alive", async (t) => {
  const dataDir = await temporary(t);
  let entered;
  const began = new Promise((resolve) => { entered = resolve; });
  const info = await startServer({ port: 0, dataDir, gateway: {
    generate: gateway.generate, listModels: () => { entered(); return new Promise(() => {}); },
  } });
  t.after(() => info.close());
  const api = await client(info.port);
  const saving = api("monitor", config).catch(() => null);
  await began;
  await info.close();
  await saving;
  const next = await startServer({ port: info.port, dataDir, gateway });
  t.after(() => next.close());
  assert.equal((await (await client(next.port))("monitor")).status, 200);
});

async function fakeHost(t, port, dataDir) {
  const child = fork(fileURLToPath(new URL("./fixtures/lifecycle-host.mjs", import.meta.url)), [String(port), dataDir],
    { stdio: ["pipe", "pipe", "pipe", "ipc"] });
  let errors = "";
  child.stderr.on("data", (text) => { errors += text; });
  const waitMessage = (key) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { cleanup(); reject(new Error(`mock child ${key} timed out: ${errors}`)); }, 10_000);
    function cleanup() { clearTimeout(timeout); child.off("message", got); child.off("exit", exited); }
    function got(message) { if (message.error) { cleanup(); reject(new Error(message.error)); }
      else if (message[key]) { cleanup(); resolve(message); } }
    function exited(code) { cleanup(); reject(new Error(`mock host exited ${code}: ${errors}`)); }
    child.on("message", got); child.on("exit", exited);
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.send("stop");
    await exited;
  });
  return { child, waitMessage, ready: await waitMessage("ready") };
}

test("two independent mock hosts hand over without terminating the old shared process; stdin EOF releases the successor", async (t) => {
  const dataDir = await temporary(t);
  const old = await fakeHost(t, 0, dataDir);
  const api = await client(old.ready.port);
  await api("monitor", config);
  const next = await fakeHost(t, old.ready.port, dataDir);
  const nextApi = await client(next.ready.port);
  assert.deepEqual((await (await nextApi("monitor")).json()).config, config);
  const alive = old.waitMessage("alive"); old.child.send("ping"); await alive;
  // Mimic Magpie retiring stdin while an unrelated RPC remains pending.
  next.child.stdin.end();
  const nextAlive = next.waitMessage("alive"); next.child.send("ping"); await nextAlive;
  const owner = JSON.parse(await readFile(join(dataDir, "service-owner.json"), "utf8"));
  const info = await startServer({ port: next.ready.port, dataDir, gateway, bindTries: 3,
    identity: { ...identityOf(), generation: { at: owner.generation.at + 1, nonce: "f".repeat(32) } } });
  t.after(() => info.close());
  assert.equal(info.port, next.ready.port);
});

test("same-process module replacement closes the previous instance before another start", async () => {
  const dataDir = `mock-singleton-${Date.now()}`;
  const originalEnd = process.stdin.listenerCount("end");
  const originalClose = process.stdin.listenerCount("close");
  const events = [];
  const start = async () => { events.push("start"); return { port: 0, close: async () => events.push("close") }; };
  const first = Symbol();
  activate({ revision: first, startServer: start, options: { port: 0, dataDir } });
  activate({ revision: first, startServer: start, options: { port: 0, dataDir } });
  for (let n = 0; n < 20; n++) await Promise.resolve();
  assert.deepEqual(events, ["start"]);
  const second = Symbol();
  activate({ revision: second, startServer: start, options: { port: 0, dataDir } });
  for (let n = 0; n < 20; n++) await Promise.resolve();
  assert.deepEqual(events, ["start", "close", "start"]);
  const registry = globalThis[Symbol.for("magpie-pelican-bench.service-lifecycle.v1")];
  await registry.get(dataDir).bootstrap.stop();
  registry.delete(dataDir);
  assert.equal(process.stdin.listenerCount("end"), originalEnd);
  assert.equal(process.stdin.listenerCount("close"), originalClose);
});
