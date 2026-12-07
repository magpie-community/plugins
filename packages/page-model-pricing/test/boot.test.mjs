import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../page/boot.js", import.meta.url), "utf8");
async function runBoot(magpie, controlledTimers = false) {
  const element = { hidden: false, textContent: "", onclick: null, setAttribute() {} };
  const timers = [];
  let destination;
  const context = {
    URL,
    URLSearchParams,
    console,
    queueMicrotask,
    document: {
      getElementById: () => element,
      querySelector: () => null,
    },
    location: {
      href: "http://127.0.0.1:8793/page/index.html?theme=dark",
      search: "?theme=dark",
      replace(value) { destination = value; },
    },
    window: { magpie },
    setTimeout(callback, ms) {
      if (controlledTimers) timers.push({ callback, ms });
      else queueMicrotask(callback);
      return controlledTimers ? timers.length : 0;
    },
    Promise,
  };
  const executable = source.replace("boot().catch", "globalThis.__bootDone = boot().catch");
  vm.runInNewContext(executable, context, { filename: "boot.js" });
  return { get destination() { return destination; }, element, timers, done: context.__bootDone };
}

test("boot navigates to the non-default port returned by the Magpie options bridge", async () => {
  let requested = false;
  const result = await runBoot({
    options: {
      async get() {
        requested = true;
        return { port: 49152 };
      },
    },
  });
  await result.done;
  assert.equal(requested, true);
  assert.equal(result.destination, "http://127.0.0.1:49152/app.html?theme=dark");
});

test("boot uses the default port when the options bridge rejects", async () => {
  const result = await runBoot({
    options: { async get() { throw new Error("unavailable"); } },
  });
  await result.done;
  assert.equal(result.destination, "http://127.0.0.1:8793/app.html?theme=dark");
});

test("boot deadlines the options read and uses the default port", async () => {
  const first = await runBoot({ options: { get: () => new Promise(() => {}) } }, true);
  assert.equal(first.destination, undefined);
  const done = first.done;
  assert.equal(first.timers[0].ms, 1500);
  first.timers[0].callback();
  await done;
  assert.equal(first.destination, "http://127.0.0.1:8793/app.html?theme=dark");
});
