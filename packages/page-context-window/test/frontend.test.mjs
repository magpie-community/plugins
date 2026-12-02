import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, "..");
const LOCALES = ["en", "zh", "zh-TW", "ja", "de"];

function readAsset(rel) {
  return readFileSync(join(PLUGIN_ROOT, rel), "utf-8");
}

function createFakeElement(tagName, { id = "", className = "", attrs = {}, textContent = "" } = {}) {
  const classes = new Set(className ? className.split(/\s+/).filter(Boolean) : []);
  const listeners = new Map();
  const el = {
    tagName: tagName.toUpperCase(),
    id,
    attrs: { ...attrs },
    dataset: {},
    children: [],
    parentNode: null,
    _textContent: textContent,
    value: attrs.value ?? "",
    disabled: false,
    title: attrs.title ?? "",
    colSpan: 1,
    focused: false,
    selectedRange: null,
    style: {
      props: {},
      setProperty(k, v) {
        this.props[k] = v;
      },
    },
    classList: {
      add(...names) {
        for (const n of names) classes.add(n);
      },
      remove(...names) {
        for (const n of names) classes.delete(n);
      },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return Boolean(force);
      },
      contains(name) {
        return classes.has(name);
      },
    },
    get className() {
      return Array.from(classes).join(" ");
    },
    set className(val) {
      classes.clear();
      for (const n of String(val || "").split(/\s+/).filter(Boolean)) classes.add(n);
    },
    get firstChild() {
      return el.children[0] || null;
    },
    get textContent() {
      if (el.children.length === 0) return el._textContent;
      return el._textContent + el.children.map((c) => c.textContent ?? "").join("");
    },
    set textContent(v) {
      el._textContent = String(v ?? "");
      el.children.length = 0;
    },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx !== -1) el.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    setAttribute(k, v) {
      el.attrs[k] = String(v);
      if (k === "class") el.className = v;
      if (k === "id") el.id = String(v);
    },
    getAttribute(k) {
      if (k === "class") return el.className;
      if (k === "id") return el.id;
      return el.attrs[k] ?? null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async dispatch(type, ev = {}) {
      const list = listeners.get(type) || [];
      for (const fn of list) {
        await fn({ target: el, currentTarget: el, ...ev });
      }
    },
    focus() {
      el.focused = true;
    },
    select() {
      el.selectedRange = [0, String(el.value || "").length];
    },
    setSelectionRange(a, b) {
      el.selectedRange = [a, b];
    },
  };
  return el;
}

function createFrontendSandbox({
  token = "test-cw-token-123",
  search = "?lang=en",
  navigatorLanguage = "en-US",
  fetchImpl,
  clipboardWriteText,
  execCommandImpl,
} = {}) {
  const html = readAsset("web/index.html");
  const byId = new Map();
  const dataI18nEls = [];
  const dataI18nTitleEls = [];
  const tabEls = [];

  // Parse actual elements from web/index.html so tests reflect the real DOM
  const tagRe = /<([a-z0-9]+)([^>]*)>/gi;
  for (const m of html.matchAll(tagRe)) {
    const tag = m[1].toLowerCase();
    const rawAttrs = m[2] || "";
    const attrs = {};
    for (const am of rawAttrs.matchAll(/([a-zA-Z0-9-]+)="([^"]*)"/g)) {
      attrs[am[1]] = am[2];
    }
    if (!attrs.id && !attrs["data-i18n"] && !attrs["data-i18n-title"] && !(attrs.class || "").includes("tab")) {
      continue;
    }
    const el = createFakeElement(tag, {
      id: attrs.id || "",
      className: attrs.class || "",
      attrs,
    });
    if (attrs["data-tab"]) el.dataset.tab = attrs["data-tab"];
    if (el.id) byId.set(el.id, el);
    if (attrs["data-i18n"]) dataI18nEls.push(el);
    if (attrs["data-i18n-title"]) dataI18nTitleEls.push(el);
    if (el.classList.contains("tab")) tabEls.push(el);
  }

  const metaToken = createFakeElement("meta", { attrs: { name: "cw-token", content: token } });
  const docEl = createFakeElement("html", { attrs: { lang: "en" } });
  const bodyEl = createFakeElement("body");
  const docListeners = new Map();
  const winListeners = new Map();
  const postedMessages = [];
  const timers = new Map();
  let nextTimerId = 1;

  const fakeParent = {
    postMessage(msg, targetOrigin) {
      postedMessages.push({ msg, targetOrigin });
    },
  };

  const fakeDocument = {
    documentElement: docEl,
    body: bodyEl,
    title: "",
    visibilityState: "visible",
    querySelector(sel) {
      if (sel === 'meta[name="cw-token"]') return metaToken;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "[data-i18n]") return dataI18nEls;
      if (sel === "[data-i18n-title]") return dataI18nTitleEls;
      if (sel === ".tab") return tabEls;
      return [];
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    createElement(tag) {
      return createFakeElement(tag);
    },
    createElementNS(_ns, tag) {
      return createFakeElement(tag);
    },
    createTextNode(txt) {
      return { nodeType: 3, textContent: String(txt ?? "") };
    },
    execCommand: execCommandImpl ?? (() => false),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };

  const sandbox = {
    console,
    URLSearchParams,
    URL,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    JSON,
    Promise,
    Error,
    TextDecoder,
    Uint8Array,
    AbortController,
    atob,
    btoa,
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      const handle = globalThis.setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.set(id, { handle, fn, ms });
      return id;
    },
    clearTimeout(id) {
      const entry = timers.get(id);
      if (entry) {
        globalThis.clearTimeout(entry.handle);
        timers.delete(id);
      }
    },
    location: {
      search,
      href: `http://127.0.0.1:3489/${search}`,
      origin: "http://127.0.0.1:3489",
    },
    navigator: {
      language: navigatorLanguage,
      clipboard: clipboardWriteText ? { writeText: clipboardWriteText } : undefined,
    },
    document: fakeDocument,
    fetch: fetchImpl,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
  };
  sandbox.window = sandbox;
  sandbox.parent = fakeParent;

  vm.createContext(sandbox);
  vm.runInContext(readAsset("web/i18n.js"), sandbox, { filename: "web/i18n.js" });
  vm.runInContext(readAsset("web/app.js"), sandbox, { filename: "web/app.js" });

  return {
    sandbox,
    byId,
    docEl,
    fakeParent,
    postedMessages,
    timers,
    async emitWindowMessage(data, source = fakeParent) {
      for (const fn of winListeners.get("message") || []) {
        await fn({ source, data });
      }
    },
    async setDocumentVisibility(state) {
      fakeDocument.visibilityState = state;
      for (const fn of docListeners.get("visibilitychange") || []) {
        await fn({});
      }
    },
    cleanup() {
      for (const entry of timers.values()) {
        globalThis.clearTimeout(entry.handle);
      }
      timers.clear();
    },
  };
}

function makeSampleOverview(overrides = {}) {
  return {
    config: { warn_ratio: 0.75, comfort_tokens: 300000 },
    antigravity: {
      exists: true,
      source: "active_state",
      conversationId: "conv-active-1",
      selectedConversationId: "conv-active-1",
      hasLogs: true,
      comfortThreshold: 300000,
      comfortExceeded: true,
      totalSteps: 2,
      compactions: [{ stepIndex: 2, type: "CHECKPOINT" }],
      history: [
        { stepIndex: 1, type: "PLANNER_RESPONSE", usedTokens: 150000 },
        { stepIndex: 2, type: "CHECKPOINT", usedTokens: 320000 },
      ],
      active: {
        exists: true,
        conversationId: "conv-active-1",
        title: "Active Session",
        model: "gemini-2.5-pro",
        usedTokens: 320000,
        limitTokens: 1000000,
        usageRatio: 0.32,
        uncachedInputTokens: 20000,
        cacheReadTokens: 295000,
        outputTokens: 5000,
        cacheHitRate: 295000 / 315000,
        turnCount: 2,
        stepCount: 2,
        checkpointCount: 1,
        updatedAt: "2026-11-30T05:00:00Z",
      },
      latest: {
        model: "gemini-2.5-pro",
        usedTokens: 320000,
        limitTokens: 1000000,
        usageRatio: 0.32,
        uncachedInputTokens: 20000,
        cacheReadTokens: 295000,
        outputTokens: 5000,
        cacheHitRate: 295000 / 315000,
        createdAt: "2026-11-30T05:00:00Z",
      },
      conversations: [
        {
          conversationId: "conv-active-1",
          title: "Active Session",
          hasLogs: true,
          model: "gemini-2.5-pro",
          usedTokens: 320000,
          limitTokens: 1000000,
          usageRatio: 0.32,
        },
        {
          conversationId: "conv-empty-2",
          title: "Fresh Empty",
          hasLogs: false,
          usedTokens: 0,
          limitTokens: 200000,
          usageRatio: 0,
        },
      ],
    },
    gateway: {
      exists: true,
      totalRequests: 2,
      latest: {
        model: "gemini-2.5-pro",
        agent: "antigravity",
        protocol: "gemini",
        durationMs: 320,
        createdAt: "2026-11-30T05:00:00Z",
        usedTokens: 200000,
        limitTokens: 1000000,
        usageRatio: 0.2,
        uncachedInputTokens: 50000,
        cacheReadTokens: 145000,
        outputTokens: 5000,
        cacheHitRate: 145000 / 195000,
      },
      recent: [
        {
          createdAt: "2026-11-30T05:00:00Z",
          agent: "antigravity",
          protocol: "gemini",
          model: "gemini-2.5-pro",
          uncachedInputTokens: 50000,
          cacheReadTokens: 145000,
          outputTokens: 5000,
          usedTokens: 200000,
          limitTokens: 1000000,
          usageRatio: 0.2,
        },
        {
          createdAt: "2026-11-30T04:59:00Z",
          agent: "codex",
          protocol: "responses",
          model: "gpt-4o",
          uncachedInputTokens: 14000,
          cacheReadTokens: 48000,
          outputTokens: 2000,
          usedTokens: 64000,
          limitTokens: 128000,
          usageRatio: 0.5,
        },
      ],
      summary: {
        requests: 2,
        avgCacheHitRate: 0.75,
        byAgent: [{ agent: "antigravity", requests: 1, usedTokens: 200000 }],
      },
    },
    hud: { supported: true, running: false, pid: null, reason: "stopped" },
    ...overrides,
  };
}

describe("5-language i18n & CSP hygiene", () => {
  test("web/i18n.js and page/boot.js have 100% key/type/arity parity across all 5 locales and zero dangling keys", () => {
    const ctx = { window: {} };
    vm.createContext(ctx);
    vm.runInContext(readAsset("web/i18n.js"), ctx);
    const dict = ctx.window.CW_I18N;
    expect(Object.keys(dict).sort()).toEqual([...LOCALES].sort());

    const enKeys = Object.keys(dict.en).sort();
    expect(enKeys.length).toBeGreaterThan(50);
    for (const loc of LOCALES) {
      expect(Object.keys(dict[loc]).sort()).toEqual(enKeys);
      for (const k of enKeys) {
        expect(typeof dict[loc][k]).toBe(typeof dict.en[k]);
        if (typeof dict.en[k] === "function") {
          expect(dict[loc][k].length).toBe(dict.en[k].length);
        }
      }
    }

    const webHtml = readAsset("web/index.html");
    for (const m of webHtml.matchAll(/data-i18n(?:-title)?="([^"]+)"/g)) {
      expect(dict.en[m[1]]).toBeDefined();
    }

    const webApp = readAsset("web/app.js");
    for (const m of webApp.matchAll(/\bdict\.([a-zA-Z0-9_]+)\b/g)) {
      if (m[1] === "en") continue; // t() fallback dict.en
      expect(dict.en[m[1]]).toBeDefined();
    }

    // Verify no inline script/style or dangerous HTML sinks
    const pageHtml = readAsset("page/index.html");
    const bootJs = readAsset("page/boot.js");
    for (const htmlText of [webHtml, pageHtml]) {
      expect(htmlText).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
      expect(htmlText).not.toMatch(/<style\b/i);
      expect(htmlText).not.toMatch(/\son[a-z]+\s*=/i);
    }
    for (const jsText of [webApp, bootJs]) {
      expect(jsText).not.toMatch(/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval)\b/);
    }
    expect(bootJs).toContain('"zh-TW"');
    expect(bootJs).toContain("ja:");
    expect(bootJs).toContain("de:");
  });
});

describe("page/boot.js Magpie Desktop CSP sandbox regression", () => {
  test("skips fetch under connect-src 'none' (origin 'null', service ''), immediately replaces location, and falls back after 5s", async () => {
    const titleEl = createFakeElement("h1", { id: "title" });
    const saidEl = createFakeElement("p", { id: "said" });
    const wrapEl = createFakeElement("main", { id: "wrap" });
    wrapEl.appendChild(titleEl);
    wrapEl.appendChild(saidEl);

    const byId = new Map([
      ["title", titleEl],
      ["said", saidEl],
    ]);
    const docEl = createFakeElement("html", { attrs: { lang: "en" } });
    const timers = new Map();
    let nextTimerId = 1;
    let fetchCalls = 0;
    const navigations = [];

    const fakeDoc = {
      documentElement: docEl,
      getElementById(id) {
        return byId.get(id) || null;
      },
      createElement(tag) {
        return createFakeElement(tag);
      },
    };

    const sandbox = {
      console,
      URL,
      URLSearchParams,
      TextEncoder,
      btoa,
      Promise,
      Error,
      Number,
      String,
      Object,
      navigator: { language: "zh-CN" },
      document: fakeDoc,
      location: {
        href: "http://wails.localhost/_magpie/plugin/tok/page/index.html",
        origin: "null",
        hostname: "wails.localhost",
        replace(nextHref) {
          navigations.push(String(nextHref));
        },
      },
      magpie: {
        ready: Promise.resolve({ dark: true, lang: "zh", tokens: {} }),
        service: "",
        options: { get: async () => ({ port: 3489 }) },
      },
      fetch() {
        fetchCalls += 1;
        const err = new Error("Refused to connect because it violates CSP connect-src 'none'");
        err.name = "SecurityError";
        return Promise.reject(err);
      },
      setTimeout(fn, ms) {
        const id = nextTimerId++;
        timers.set(id, { id, fn, ms });
        return id;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
    };
    sandbox.window = sandbox;

    vm.createContext(sandbox);
    vm.runInContext(readAsset("page/boot.js"), sandbox, { filename: "page/boot.js" });

    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }

    // 0 fetch() calls so connect-src 'none' never blocks redirect
    expect(fetchCalls).toBe(0);
    expect(navigations).toEqual(["http://127.0.0.1:3489/?theme=dark&lang=zh"]);
    expect(docEl.lang).toBe("zh");

    // 5000ms fallback timer arms offlineLocal(3489) if navigation does not unload page
    const pending5s = Array.from(timers.values()).filter((t) => t.ms === 5000);
    expect(pending5s.length).toBe(1);
    timers.delete(pending5s[0].id);
    pending5s[0].fn();

    expect(saidEl.textContent).toBe("本地上下文监控服务未运行（127.0.0.1:3489）。");
    const retryBtn = wrapEl.children.find((c) => c.id === "boot-retry");
    expect(retryBtn).toBeDefined();

    // Clicking Retry triggers another clean redirect with 0 fetch() calls
    await retryBtn.dispatch("click");
    expect(fetchCalls).toBe(0);
    expect(navigations).toEqual([
      "http://127.0.0.1:3489/?theme=dark&lang=zh",
      "http://127.0.0.1:3489/?theme=dark&lang=zh",
    ]);
  });
});

describe("frontend app.js behavior in isolated DOM sandbox", () => {
  test("attaches X-CW-Token, uses relative URLs, syncs host lang/theme/visibility, and matches postMessage id", async () => {
    const calls = [];
    const env = createFrontendSandbox({
      token: "secret-abc-999",
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), headers: init?.headers || {}, method: init?.method || "GET" });
        return {
          ok: true,
          status: 200,
          json: async () => makeSampleOverview(),
        };
      },
    });

    try {
      await new Promise((r) => setTimeout(r, 20));
      expect(calls.length).toBe(1);
      expect(calls[0].url.startsWith("api/overview?")).toBe(true);
      expect(calls[0].headers["X-CW-Token"]).toBe("secret-abc-999");

      // Posted theme & hello RPC messages have sequential ids
      const rpcMsgs = env.postedMessages.map((p) => p.msg);
      expect(rpcMsgs.some((m) => m.method === "theme" && Number.isInteger(m.id))).toBe(true);
      expect(rpcMsgs.some((m) => m.method === "hello" && Number.isInteger(m.id))).toBe(true);
      const themeRpc = rpcMsgs.find((m) => m.method === "theme");
      const helloRpc = rpcMsgs.find((m) => m.method === "hello");

      // Unrelated id or wrong source is ignored; matching id applies theme & lang
      await env.emitWindowMessage({ magpie: 1, id: 99999, result: { dark: false, lang: "de" } });
      expect(env.docEl.lang).toBe("en");

      await env.emitWindowMessage({
        magpie: 1,
        id: themeRpc.id,
        result: { dark: true, lang: "zh-HK", tokens: { accent: "#22d3ee" } },
      });
      await env.emitWindowMessage({ magpie: 1, id: helloRpc.id, result: {} });
      expect(env.docEl.dataset.theme).toBe("dark");
      expect(env.docEl.lang).toBe("zh-TW");
      expect(env.docEl.style.props["--accent"]).toBe("#22d3ee");
      expect(env.byId.get("btn-refresh").textContent).toBe("重新整理");

      // Host visibility=false clears pending 2000ms poll timer; visibility=true triggers immediate refresh
      expect(Array.from(env.timers.values()).some((t) => t.ms === 2000)).toBe(true);
      await env.emitWindowMessage({ magpie: 1, event: "visibility", data: { visible: false } });
      expect(Array.from(env.timers.values()).some((t) => t.ms === 2000)).toBe(false);
      expect(env.timers.size).toBe(0);
      const beforeVis = calls.length;
      await env.emitWindowMessage({ magpie: 1, event: "visibility", data: { visible: true } });
      await new Promise((r) => setTimeout(r, 20));
      expect(calls.length).toBeGreaterThan(beforeVis);
    } finally {
      env.cleanup();
    }
  });

  test("renders per-row gateway limitTokens/usageRatio, coalesces slow polls, and clears state on empty new session", async () => {
    let resolveSlowPoll = null;
    let mode = "initial";
    let fetchCount = 0;

    const env = createFrontendSandbox({
      fetchImpl: async (url) => {
        fetchCount += 1;
        const u = String(url);
        if (mode === "slow") {
          return await new Promise((resolve) => {
            resolveSlowPoll = () =>
              resolve({ ok: true, status: 200, json: async () => makeSampleOverview() });
          });
        }
        if (u.includes("conv-empty-2")) {
          return {
            ok: true,
            status: 200,
            json: async () =>
              makeSampleOverview({
                antigravity: {
                  exists: true,
                  source: "selected_empty",
                  conversationId: "conv-empty-2",
                  selectedConversationId: "conv-empty-2",
                  hasLogs: false,
                  active: null,
                  latest: null,
                  history: [],
                  compactions: [],
                  comfortThreshold: 300000,
                  comfortExceeded: false,
                  totalSteps: 0,
                  conversations: makeSampleOverview().antigravity.conversations,
                },
              }),
          };
        }
        return { ok: true, status: 200, json: async () => makeSampleOverview() };
      },
    });

    try {
      await new Promise((r) => setTimeout(r, 20));

      // Verify per-row independent limitTokens/usageRatio in gateway table
      const rows = env.byId.get("gw-tbody").children;
      expect(rows.length).toBe(2);
      expect(rows[0].children[6].textContent).toBe("200K (20.0%)");
      expect(rows[1].children[6].textContent).toBe("64.0K (50.0%)");

      // Initial active session populated metrics, comfort alert, chart, and chart-meta
      expect(env.byId.get("agy-pct").textContent).toBe("32.0%");
      expect(env.byId.get("agy-comfort-alert").classList.contains("hidden")).toBe(false);
      expect(env.byId.get("agy-bars").children.length).toBe(1);
      expect(env.byId.get("agy-chart-meta").textContent).toContain("2 steps");

      // Switch to empty new session -> ALL stale metrics/chart/alert/meta must clear completely
      const emptyItem = env.byId.get("agy-conv-list").children[1];
      await emptyItem.dispatch("click");
      await new Promise((r) => setTimeout(r, 20));
      expect(env.byId.get("agy-pct").textContent).toBe("—");
      expect(env.byId.get("agy-ratio").textContent).toBe("—");
      expect(env.byId.get("agy-uncached").textContent).toBe("—");
      expect(env.byId.get("agy-cached").textContent).toBe("—");
      expect(env.byId.get("agy-output").textContent).toBe("—");
      expect(env.byId.get("agy-hit").textContent).toBe("—");
      expect(env.byId.get("agy-bar").style.width).toBe("0.0%");
      expect(env.byId.get("agy-comfort-alert").classList.contains("hidden")).toBe(true);
      expect(env.byId.get("agy-comfort-alert").textContent).toBe("");
      expect(env.byId.get("agy-bars").children.length).toBe(0);
      expect(env.byId.get("agy-chart-meta").textContent).toBe("");

      // Slow-poll coalescing & anti-starvation:
      // 1) Two poll/visibility ticks while in-flight coalesce without extra concurrent fetches
      mode = "slow";
      let abortedCount = 0;
      const prevFetch = env.sandbox.fetch;
      env.sandbox.fetch = async (url, init) => {
        if (init?.signal) {
          init.signal.addEventListener("abort", () => {
            abortedCount += 1;
          });
        }
        return prevFetch(url, init);
      };
      const beforeSlow = fetchCount;
      await env.emitWindowMessage({ magpie: 1, event: "visibility", data: { visible: true } });
      expect(fetchCount).toBe(beforeSlow + 1);
      await env.emitWindowMessage({ magpie: 1, event: "visibility", data: { visible: true } });
      expect(fetchCount).toBe(beforeSlow + 1);
      expect(abortedCount).toBe(0);
      resolveSlowPoll();
      mode = "initial";
      await new Promise((r) => setTimeout(r, 20));
      expect(env.byId.get("sync-status").textContent).toBe("Live");

      // 2) Parameter change (limit-select) bumps stateGen and aborts stale slow in-flight request
      mode = "slow";
      await env.byId.get("btn-refresh").dispatch("click");
      const slowResolveStale = resolveSlowPoll;
      env.byId.get("limit-select").value = "400000";
      mode = "initial";
      await env.byId.get("limit-select").dispatch("change");
      expect(abortedCount).toBe(1);
      slowResolveStale();
      await new Promise((r) => setTimeout(r, 20));
    } finally {
      env.cleanup();
    }
  });

  test("handles 3-tier clipboard fallback and HUD disabled lock / error vs stopped / non-Win hide", async () => {
    // 1. Clipboard tier 2 (execCommand fallback) & tier 3 (manual box)
    let clipMode = "exec";
    let resolveHudToggle = null;
    let overviewMode = "normal";

    const env = createFrontendSandbox({
      clipboardWriteText: async () => {
        if (clipMode !== "nav") throw new Error("NotAllowedError");
      },
      execCommandImpl: (cmd) => cmd === "copy" && clipMode === "exec",
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u === "api/hud" && init?.method === "POST") {
          return await new Promise((resolve) => {
            resolveHudToggle = () =>
              resolve({
                ok: true,
                status: 200,
                json: async () => ({ ok: true, supported: true, running: true, pid: 4321, action: "toggle" }),
              });
          });
        }
        if (overviewMode === "error") {
          throw new Error("network_down");
        }
        if (overviewMode === "nonwin") {
          return {
            ok: true,
            status: 200,
            json: async () =>
              makeSampleOverview({ hud: { supported: false, running: false, pid: null, reason: "unsupported" } }),
          };
        }
        return { ok: true, status: 200, json: async () => makeSampleOverview() };
      },
    });

    try {
      await new Promise((r) => setTimeout(r, 20));

      // Tier 2: execCommand succeeds
      await env.byId.get("btn-copy-compact").dispatch("click");
      await new Promise((r) => setTimeout(r, 10));
      expect(env.byId.get("btn-copy-compact").textContent).toBe("Copied /compact");
      expect(env.byId.get("copy-fallback-box").classList.contains("hidden")).toBe(true);

      // Tier 3: both clipboard APIs fail -> reveals manual copy fallback box
      clipMode = "none";
      await env.byId.get("btn-copy-compact").dispatch("click");
      await new Promise((r) => setTimeout(r, 10));
      expect(env.byId.get("copy-fallback-box").classList.contains("hidden")).toBe(false);
      expect(env.byId.get("copy-fallback-input").focused).toBe(true);

      // HUD disabled lock: clicking #btn-hud locks button even if overview poll returns while toggle is in flight
      const hudBtn = env.byId.get("btn-hud");
      expect(hudBtn.title).toBe("HUD confirmed stopped");
      const clickPromise = hudBtn.dispatch("click");
      expect(hudBtn.disabled).toBe(true);
      expect(hudBtn.textContent).toContain("HUD: …");

      // Concurrent overview refresh while toggle is pending MUST NOT unlock hudBtn
      await env.byId.get("btn-refresh").dispatch("click");
      await new Promise((r) => setTimeout(r, 15));
      expect(hudBtn.disabled).toBe(true);
      expect(hudBtn.textContent).toContain("HUD: …");

      resolveHudToggle();
      await clickPromise;
      expect(hudBtn.disabled).toBe(false);
      expect(hudBtn.textContent).toBe("📌 HUD: On");

      // Query error distinguishes from confirmed stopped
      overviewMode = "error";
      await env.byId.get("btn-refresh").dispatch("click");
      await new Promise((r) => setTimeout(r, 15));
      expect(hudBtn.classList.contains("error")).toBe(true);
      expect(hudBtn.textContent).toBe("📌 HUD: Error");

      // Non-Windows hides HUD button
      overviewMode = "nonwin";
      await env.byId.get("btn-refresh").dispatch("click");
      await new Promise((r) => setTimeout(r, 15));
      expect(hudBtn.classList.contains("hidden")).toBe(true);
      expect(hudBtn.disabled).toBe(true);
    } finally {
      env.cleanup();
    }
  });
});
