import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { DEFAULT_PORT } from "../lib/config.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BOOT_SRC = readFileSync(path.join(ROOT, "page", "boot.js"), "utf8");
const INDEX_HTML = readFileSync(path.join(ROOT, "page", "index.html"), "utf8");
const PKG = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));

function runBoot({ magpie, href = "https://magpie.local/_magpie/plugin/abc/page/index.html", language = "en-US", fastTimers = false } = {}) {
  const bar = { style: { width: "" }, parentElement: { classList: { toggle() {} } } };
  const msg = { textContent: "", classList: { toggle() {} } };
  const hint = { textContent: "", hidden: true };
  const titleEl = { textContent: "" };
  const metas = [];
  const replaced = [];
  const timers = [];

  const scheduleTimeout = (fn, ms) => {
    const entry = { fn, ms, cleared: false, ran: false };
    timers.push(entry);
    if (fastTimers) {
      // Scale long timeouts down so timeout tests complete in a few ms
      const scaled = ms >= 1000 ? 15 : Math.min(ms, 5);
      entry.handle = setTimeout(() => {
        if (!entry.cleared) {
          entry.ran = true;
          fn();
        }
      }, scaled);
    }
    return entry;
  };
  const cancelTimeout = (entry) => {
    if (!entry) return;
    entry.cleared = true;
    if (entry.handle) clearTimeout(entry.handle);
  };
  const intervals = [];
  const scheduleInterval = (fn, ms) => {
    const entry = { fn, ms, cleared: false };
    intervals.push(entry);
    return entry;
  };
  const cancelInterval = (entry) => {
    if (entry) entry.cleared = true;
  };

  const sandbox = {
    URL,
    Promise,
    Symbol,
    Number,
    String,
    Boolean,
    Math,
    parseFloat,
    setTimeout: scheduleTimeout,
    clearTimeout: cancelTimeout,
    setInterval: scheduleInterval,
    clearInterval: cancelInterval,
    navigator: { language },
    location: {
      href,
      replace(url) {
        replaced.push(url);
      },
    },
    document: {
      documentElement: { lang: "en" },
      title: "",
      head: {
        appendChild(el) {
          metas.push(el);
        },
      },
      createElement(tag) {
        return { tagName: tag.toUpperCase(), httpEquiv: "", content: "" };
      },
      getElementById(id) {
        if (id === "bar") return bar;
        if (id === "msg") return msg;
        if (id === "hint") return hint;
        return null;
      },
      querySelector(sel) {
        return sel === ".box b" ? titleEl : null;
      },
    },
    window: {},
  };
  sandbox.window = sandbox;
  if (magpie !== undefined) sandbox.window.magpie = magpie;

  vm.runInNewContext(BOOT_SRC, sandbox, { filename: "page/boot.js" });

  return {
    bar,
    msg,
    hint,
    titleEl,
    metas,
    replaced,
    timers,
    intervals,
    flushNavigation: async () => {
      // Yield a macrotask turn so cross-realm vm microtasks (Promise.race + finally) all settle
      await new Promise((r) => setTimeout(r, 10));
      for (const t of timers) {
        if (!t.cleared && !t.ran && t.ms <= 500) {
          t.ran = true;
          t.fn();
        }
      }
      // Clean up any pending real handles
      for (const t of timers) cancelTimeout(t);
    },
  };
}

test("manifest and page entry satisfy Magpie page sandbox & port consistency rules", () => {
  assert.equal(PKG.magpie?.page?.service?.port, DEFAULT_PORT);
  assert.equal(PKG.magpie?.options?.port, DEFAULT_PORT);
  const bootPortMatch = BOOT_SRC.match(/\bDEFAULT_PORT\s*=\s*(\d+)/);
  assert.ok(bootPortMatch, "page/boot.js must declare DEFAULT_PORT");
  assert.equal(Number(bootPortMatch[1]), DEFAULT_PORT);

  // Sandbox compliance: page/index.html must not contain inline executable JS and must load bridge + boot
  assert.ok(INDEX_HTML.includes('<script src="_magpie/bridge.js"></script>'));
  assert.ok(INDEX_HTML.includes('<script src="boot.js"></script>'));
  const scriptTags = [...INDEX_HTML.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  for (const [, attrs, body] of scriptTags) {
    assert.ok(/\bsrc\s*=/.test(attrs), "every <script> in page/index.html must use src=");
    assert.equal(body.trim(), "", "inline script bodies are forbidden by Magpie CSP");
  }
  assert.ok(!/gradient\s*\(/i.test(INDEX_HTML), "page/index.html stays flat without CSS gradients");

  // Permissions check: empty permissions means boot.js must never call magpie.read()
  assert.deepEqual(PKG.magpie?.permissions || [], []);
  assert.ok(!/\bmagpie\s*\??\.\s*read\s*\(/.test(BOOT_SRC));
});

test("boot.js opens default port when no host bridge is present", async () => {
  const ctx = runBoot({ language: "en-US" });
  await ctx.flushNavigation();
  assert.equal(ctx.replaced.length, 1);
  assert.equal(ctx.replaced[0], `http://127.0.0.1:${DEFAULT_PORT}/?lang=en`);
  assert.equal(ctx.intervals.every((i) => i.cleared), true);
});

test("boot.js honors custom configured options.port, lang, and dark theme", async () => {
  const ctx = runBoot({
    magpie: {
      ready: Promise.resolve({ lang: "zh-CN", dark: true }),
      options: { get: async () => ({ port: 4123 }) },
    },
  });
  await ctx.flushNavigation();
  assert.equal(ctx.replaced.length, 1);
  assert.equal(ctx.replaced[0], "http://127.0.0.1:4123/?lang=zh&theme=dark");
});

test("boot.js prefers window.magpie.service reverse-proxy URL over loopback port", async () => {
  const ctx = runBoot({
    href: "https://remote.example/_magpie/plugin/abc/page/index.html",
    magpie: {
      ready: Promise.resolve({ lang: "en", dark: false }),
      options: { get: async () => ({ port: 4123 }) },
      service: "/_magpie/plugin/abc/_magpie/service/",
    },
  });
  await ctx.flushNavigation();
  assert.equal(ctx.replaced.length, 1);
  assert.equal(
    ctx.replaced[0],
    "https://remote.example/_magpie/plugin/abc/_magpie/service/?lang=en&theme=light",
  );
});

test("boot.js rejects non-http(s) magpie.service URLs and falls back safely", async () => {
  for (const bad of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>"]) {
    const ctx = runBoot({
      magpie: {
        ready: Promise.resolve({ lang: "en", dark: false }),
        options: { get: async () => ({ port: DEFAULT_PORT }) },
        service: bad,
      },
    });
    await ctx.flushNavigation();
    assert.equal(ctx.replaced[0], `http://127.0.0.1:${DEFAULT_PORT}/?lang=en&theme=light`);
  }
});

test("boot.js falls back cleanly when bridge ready rejects or hangs past deadline", async () => {
  const rejCtx = runBoot({
    magpie: {
      ready: Promise.reject(new Error("bridge closed")),
      options: { get: async () => { throw new Error("unavailable"); } },
    },
  });
  await rejCtx.flushNavigation();
  assert.equal(rejCtx.replaced[0], `http://127.0.0.1:${DEFAULT_PORT}/?lang=en`);

  // Hanging ready + hanging options.get must time out rather than stalling navigation
  const hangCtx = runBoot({
    fastTimers: true,
    magpie: {
      ready: new Promise(() => {}),
      options: { get: () => new Promise(() => {}) },
    },
  });
  await new Promise((r) => setTimeout(r, 80));
  await hangCtx.flushNavigation();
  assert.equal(hangCtx.replaced[0], `http://127.0.0.1:${DEFAULT_PORT}/?lang=en`);
  assert.equal(hangCtx.intervals.every((i) => i.cleared), true);
});
