import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createBootstrap } from "../lib/lifecycle.mjs";
import { normalizeRequestMode } from "../lib/gateway.mjs";

const flush = async () => { for (let index = 0; index < 16; index++) await Promise.resolve(); };
function fixture(startServer, input = new EventEmitter()) {
  const timers = [];
  const runtime = { pid: 10, ppid: 5, stdin: input };
  const bootstrap = createBootstrap({ startServer, options: { port: 3490, dataDir: "/mock-magpie/pelican-bench" }, runtime,
    logger: { log() {}, error() {} }, timers: {
      setTimeout(fn, delay) { const timer = { fn, delay, unref() {} }; timers.push(timer); return timer; },
      clearTimeout(timer) { timer.cleared = true; },
    } });
  return { ...bootstrap, input, timers };
}

test("native bootstrap uses bounded cooperative handover and closes once on stdin EOF", async () => {
  const calls = [];
  let closes = 0;
  const bootstrap = fixture(async (options) => { calls.push(options); return { port: 3490, close: async () => { closes++; } }; });
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bindTries, 30);
  assert.equal(calls[0].dataDir, "/mock-magpie/pelican-bench");
  assert.equal(calls[0].signal.aborted, false);
  bootstrap.input.emit("end");
  bootstrap.input.emit("close");
  await bootstrap.stop();
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(closes, 1);
  assert.equal(bootstrap.input.listenerCount("end"), 0);
  assert.equal(bootstrap.input.listenerCount("close"), 0);
  assert.equal(bootstrap.timers.length, 0);
});

test("failed bootstrap retries with the same generation and cancels retries at retirement", async () => {
  const calls = [];
  const bootstrap = fixture(async (options) => {
    calls.push(options);
    if (calls.length === 1) throw new Error("transient startup failure");
    return { port: 3490, close: async () => {} };
  });
  await flush();
  assert.equal(bootstrap.timers[0].delay, 5000);
  bootstrap.timers[0].fn();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].identity, calls[1].identity);
  await bootstrap.stop();
  assert.equal(bootstrap.timers.length, 1);
  const waiting = fixture(async () => { throw new Error("still occupied"); });
  await flush();
  await waiting.stop();
  assert.equal(waiting.timers[0].cleared, true);
  waiting.timers[0].fn();
  await flush();
  assert.equal(waiting.timers.length, 1, "a stale retry callback cannot resurrect a retiree");
});

test("EOF during bind aborts startup without restarting and already-ended input never starts", async () => {
  let options;
  const bootstrap = fixture((value) => {
    options = value;
    return new Promise((_resolve, reject) => value.signal.addEventListener("abort", () => reject(value.signal.reason), { once: true }));
  });
  await flush();
  bootstrap.input.emit("close");
  await bootstrap.stop();
  assert.equal(options.signal.aborted, true);
  assert.equal(bootstrap.timers.length, 0);
  const input = Object.assign(new EventEmitter(), { readableEnded: true });
  let calls = 0;
  const ended = fixture(async () => { calls++; }, input);
  await ended.stop();
  assert.equal(calls, 0);
});

test("module activation is side-effect free on import and deduplicates same-revision hooks", async () => {
  const code = (await readFile(new URL("../index.mjs", import.meta.url), "utf8"))
    .replace(/^import .*;\n/gm, "").replace("export default {", "globalThis.plugin = {");
  const calls = [];
  const gateways = [];
  const context = vm.createContext({ activate: (value) => calls.push(value), startServer() {}, normalizeRequestMode,
    createGateway: (options) => { const gateway = { options }; gateways.push(gateway); return gateway; },
    homedir: () => "/mock-home", join: (...parts) => parts.join("/"), process: { env: {} } });
  vm.runInContext(code, context);
  assert.equal(calls.length, 0);
  await context.plugin.server({}, { port: 3490 });
  await context.plugin.server({}, { port: 3490 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].revision, calls[1].revision);
  assert.equal(calls[0].options.dataDir, "/mock-home/.config/magpie/pelican-bench");
  assert.equal(gateways[0].options.requestMode, "chat");
  assert.equal(calls[0].options.gateway, gateways[0]);
  await context.plugin.server({}, { port: 3490, requestMode: "chat", codexUserAgent: "test-UA" });
  assert.equal(gateways[2].options.requestMode, "chat");
  assert.equal(gateways[2].options.codexUserAgent, undefined, "legacy User-Agent overrides are discarded at plugin entry");
  await context.plugin.server({}, { port: 3490, requestMode: "codex", codexUserAgent: "legacy-UA", gatewayKeyName: "first" });
  assert.equal(gateways[3].options.requestMode, "responses", "the old mode is normalized to neutral Responses");
  assert.equal(gateways[3].options.codexUserAgent, undefined);
  assert.equal(gateways[3].options.gatewayKeyName, "first");
});
