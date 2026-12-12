import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const code = (await readFile(new URL("../index.mjs", import.meta.url), "utf8"))
  .replace(/^import .*;\n/gm, "")
  .replace("export default {", "globalThis.plugin = {");
const flush = async () => { for (let index = 0; index < 8; index++) await Promise.resolve(); };

test("native bootstrap keeps waiting for port handover and deduplicates host hooks", async () => {
  const calls = [];
  let ready;
  const context = vm.createContext({
    startServer: (options) => { calls.push(options); return new Promise((resolve) => { ready = resolve; }); },
    homedir: () => "/mock-home", join: (...parts) => parts.join("/"), process: { env: {} },
    console: { log() {}, error() {} },
    setTimeout() { throw new Error("No restart timer is needed while waiting for the occupied port"); },
  });
  vm.runInContext(code, context);
  await context.plugin.server({}, { port: 3490 });
  await context.plugin.server({}, { port: 3490 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bindTries, Infinity);
  assert.equal(calls[0].dataDir, "/mock-home/.config/magpie/pelican-bench");
  ready({ port: 3490 });
  await flush();
  await context.plugin.server({}, { port: 3490 });
  assert.equal(calls.length, 1);
});

test("a failed bootstrap automatically retries without another Magpie hook or manual restart", async () => {
  const timers = [];
  const calls = [];
  const context = vm.createContext({
    startServer: (options) => {
      calls.push(options);
      return calls.length === 1 ? Promise.reject(new Error("transient startup failure")) : Promise.resolve({ port: options.port });
    },
    homedir: () => "/mock-home", join: (...parts) => parts.join("/"), process: { env: { MAGPIE_CONFIG_DIR: "/mock-magpie" } },
    console: { log() {}, error() {} },
    setTimeout(callback, delay) { const timer = { callback, delay, unref() {} }; timers.push(timer); return timer; },
  });
  vm.runInContext(code, context);
  await context.plugin.server({}, { port: 3499 });
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 5000);
  timers[0].callback();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].port, 3499);
  assert.equal(calls[1].dataDir, "/mock-magpie/pelican-bench");
  assert.equal(timers.length, 1);
});
