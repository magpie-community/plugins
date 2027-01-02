import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Script } from "node:vm";
import { createService, createWorkbenchPlugin } from "./service.mjs";
import { testConnection } from "./probe.mjs";

const load = file => readFile(new URL(file, import.meta.url), "utf8");
const fixturePort = 3482;
const base = "http://127.0.0.1:" + fixturePort;

function server(call) {
  const used = [];
  const factory = createService({
    manage: async input => ({ online: true, connected: true, managed: true, port: 19999, localApi: true, apiVersion: "1.3.1", action: input.action }),
    fetcher: async (url, init) => {
      used.push({ url, init });
      return await call?.(url, init) ?? backend(url);
    },
    readInventory: async () => ({
      agents: [{ id: "dsh", name: "DeepSeek Harness", installed: true, native: { recall: "active", capture: "inactive" } }],
      native: {}, checkedAt: 1
    }),
    stats: { summary: async () => ({ rows: [], recent: [] }), poll: async () => {} }
  });
  const handle = (path, args = {}) => factory.handle(new Request(base + path, {
    ...args, headers: { host: "127.0.0.1:" + fixturePort, ...args.headers }
  }), { port: fixturePort });
  return { ...factory, handle, used };
}

function backend(url) {
  if (url.endsWith("/health")) return Response.json({ status: "healthy", database: "connected" });
  if (url.includes("/banks?q=")) return Response.json({ banks: [{ bank_id: "hermes" }], total: 1 });
  if (url.endsWith("/banks/hermes/stats")) return Response.json({ bank_id: "hermes", total_documents: 4, total_nodes: 5, content: "private" });
  if (url.includes("/banks?limit=")) return Response.json({ banks: [{ bank_id: "hermes" }, { bank_id: "fixture-existing" }], total: 2 });
  return new Response("no", { status: 404 });
}

async function tokenFor(handle) {
  const response = await handle("/workbench");
  const html = await response.text();
  return html.match(/name="hindsight-token" content="([a-f0-9]+)"/)?.[1];
}

const proxy = "https://magpie.example/api/plugin-page/service/ref";
for (const [entry, target] of [[base, "http://127.0.0.1:4382"], [proxy, proxy]]) {
test("settings launcher preserves the Magpie service route after port recovery at " + entry, async () => {
  const html = await load("settings.html");
  assert.match(html, /_magpie\/bridge\.js/);
  const script = await load("settings.js");
  const fields = new Map();
  const field = id => {
    if (!fields.has(id)) fields.set(id, { dataset: {}, events: {}, addEventListener(name, callback) { this.events[name] = callback; } });
    return fields.get(id);
  };
  const opened = [];
  let options = { bank: "hermes", agents: ["claude"], unrelated: true };
  const magpie = { ready: Promise.resolve(), service: entry, options: { get: async () => options, set: async next => { options = next; } } };
  new Script(script).runInNewContext({
    document: { getElementById: field }, window: { magpie }, magpie, AbortSignal, setTimeout, clearTimeout,
    fetch: async url => {
      assert.equal(url, target + "/ready");
      return server().handle("/ready", { headers: { origin: "null" } });
    },
    URL, URLSearchParams, location: { search: "?recovery=1", assign: url => opened.push(url) }
  });
  await new Promise(resolve => setImmediate(resolve));
  field("port").valueAsNumber = 4382;
  await field("save-port").events.click();
  assert.deepEqual(opened, [target + "/workbench"]);
  assert.equal(options.port, 4382);
  assert.equal(options.unrelated, true);
});
}

test("port recovery never persists a legacy key or silently switches to anonymous", async () => {
  const fields = {};
  const field = id => fields[id] ??= { addEventListener(name, fn) { this[name] = fn; } };
  const writes = [];
  const magpie = { ready: Promise.resolve(), service: proxy, options: {
    get: async () => ({ bank: "demo", port: 3482, api_key: "old-fixture" }),
    set: async options => writes.push(options)
  } };
  new Script(await load("settings.js")).runInNewContext({
    document: { getElementById: field }, window: { magpie }, magpie, AbortSignal, setTimeout, clearTimeout, URL, URLSearchParams,
    fetch: () => server().handle("/ready"), location: { search: "?recovery=1", assign() {} }
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(field("legacy-auth").hidden, false);
  field("port").valueAsNumber = 4382;
  await field("save-port").click();
  assert.equal(writes.length, 0);
  field("migrate-auth").checked = true;
  await field("save-port").click();
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [
    { bank: "demo", port: 4382, api_key_env: "MAGPIE_HINDSIGHT_API_KEY" }
  ]);
});

test("launcher only offers manual navigation on a blocked declared route, never on an unverified 204", async () => {
  const source = new Script(await load("settings.js"));
  for (const mode of ["blocked", "missing-service", "wrong-service", "slow", "no-bridge", "stuck-bridge"]) {
    const opened = [], events = {}, fields = {};
    const find = id => fields[id] ??= { hidden: true, addEventListener(name, fn) { this[name] = fn; } };
    const magpie = { ready: mode === "stuck-bridge" ? new Promise(() => {}) : Promise.resolve(),
      service: mode === "missing-service" ? "" : base, options: { get: async () => ({}) } };
    let attempts = 0, clock = 0, expiry;
    const window = { magpie: mode === "no-bridge" ? undefined : magpie, addEventListener(name, fn) { events[name] = fn; } };
    source.runInNewContext({
      document: { getElementById: find }, window, AbortSignal, URLSearchParams,
      setTimeout(fn, ms) {
        if (ms === 12000) expiry = fn;
        else { clock += ms; fn(); }
        return ms;
      }, clearTimeout() { expiry = null; },
      location: { search: "", assign: url => opened.push(url) },
      fetch: async () => {
        attempts++;
        if (mode === "wrong-service") return new Response(null, { status: 204 });
        if (mode === "slow") {
          if (clock < 17000) throw new TypeError("reloading");
          return server().handle("/ready");
        }
        events.securitypolicyviolation({ effectiveDirective: "connect-src" });
        throw new TypeError("blocked");
      }
    });
    const tick = () => new Promise(resolve => setImmediate(resolve));
    await tick();
    if (mode === "stuck-bridge") { expiry(); await tick(); }
    if (mode === "slow") {
      assert.ok(clock >= 17000);
      assert.deepEqual(opened, [base + "/workbench"]);
      continue;
    }
    assert.deepEqual(opened, []);
    assert.equal(find("open").disabled, false);
    if (mode.endsWith("bridge")) {
      assert.equal(find("save-port").disabled, true);
      assert.equal(attempts, 0);
      assert.match(find("status").textContent, /Magpie/);
      window.magpie = { ...magpie, ready: Promise.resolve() };
      await find("open").click();
      assert.equal(find("save-port").disabled, false);
    }
    assert.equal(attempts, 1);
    const canOpen = !["wrong-service", "missing-service"].includes(mode);
    assert.equal(find("direct").hidden, !canOpen);
    find("direct").click();
    assert.deepEqual(opened, canOpen ? [base + "/workbench"] : []);
    if (mode === "wrong-service") assert.match(find("status").textContent, /其他服务/);
  }
});

test("workbench response has scoped CSP, a nonce and no unresolved assets", async () => {
  const { handle } = server();
  const response = await handle("/workbench");
  assert.equal(response.status, 200);
  const csp = response.headers.get("content-security-policy");
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.ok(csp.endsWith(`frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`), csp);
  const html = await response.text();
  assert.doesNotMatch(html, /%%/);
  for (const id of ["bank-state", "agent-rows", "unsupported-rows", "activity-totals", "activity-chart", "agent-breakdown", "sim-form", "sim-panel", "check-draft", "mode-help", "save", "web-toggle", "web-open", "update", "confirm-update", "local-maint-cmd", "local-copy-status", "dialog-maint-box", "dialog-maint-cmd", "dialog-copy-maint", "dialog-copy-status", "mem-tag", "mem-budget", "mem-profile", "mem-filter-chips", "memory-dialog", "refresh-activity", "event-summary", "recall_budget", "recall_tags_match", "retain_observation_scopes"]) {
    assert.ok(html.includes('id="' + id + '"'), "missing id " + id);
  }
  assert.doesNotMatch(html, /window\.prompt\s*\(/);
  assert.doesNotThrow(() => new Script(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1]));
});

for (const scenario of ["direct", "proxy", "slow-restart", "offline", "old-revision", "other-service",
                        "lost-ack", "late-write", "rejected", "readback-offline", "restricted-retry", "dirty-restart", "clean-restart", "foreign-403"]) {
test("workbench saves only the verified snapshot and checks restart: " + scenario, async () => {
  const entry = ["proxy", "other-service"].includes(scenario) ? proxy : base;
  const target = entry === proxy ? proxy : "http://127.0.0.1:4382";
  let now = 0, writes = 0, restartAt, allowRetry = false, delayedWrite;
  const timers = new Map();
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const listing = Response.json({ banks: ["hermes", "fixture-existing", "fixture-shared"].map(bank_id => ({ bank_id })), total: 3 });
  let release;
  let verifying = false;
  let validations = 0;
  const workbench = server((url) => {
    if (scenario === "restricted-retry") {
      if (url.includes("/hermes/tags?")) return Response.json({ items: [{ tag: "only-in-first", count: 1 }] });
      if (url.endsWith("/hermes/config")) return Response.json({ config: { reflect_mission: "first-bank" } });
      if (url.includes("/fixture-existing/")) return new Response(null, { status: 403 });
    }
    if (verifying && url.includes("/banks?limit=")) {
      validations++;
      if (scenario === "restricted-retry" && validations === 1) return new Response(null, { status: 403 });
      return new Promise(resolve => { release = () => resolve(listing); });
    }
  });
  let options = { capture: true, agent_mode: "manual", agent_policies: {
    "Claude Code": { recall: "gateway", capture: "gateway", bank: "fixture-existing" }
  } };
  workbench.options(options);
  const html = await (await workbench.handle("/workbench")).text();
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  const token = html.match(/name="hindsight-token" content="([a-f0-9]+)"/)[1];
  const elements = new Map();
  function element(tag) {
    return {
      tag, dataset: {}, children: [], events: {}, value: "", valueAsNumber: 0,
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      querySelectorAll(name) { return this.children.flatMap(child => child.tag === name ? [child] : child.querySelectorAll?.(name) ?? []); },
      add(child) { this.append(child); },
      setAttribute() {}, removeAttribute() {}, focus() {},
      addEventListener(name, callback) { this.events[name] = callback; }
    };
  }
  function field(id) {
    if (!elements.has(id)) {
      const input = element(id);
      Object.defineProperty(input, "valueAsNumber", { get() { return Number(input.value); } });
      elements.set(id, input);
    }
    return elements.get(id);
  }
  field("filter-policy").value = "all";
  const opened = [];
  const fetched = [], localActions = [];
  const panels = ["agents", "service", "memories"].map(id => {
    const button = element("button");
    button.dataset.panel = id;
    return button;
  });
  const window = element("window");
  const origin = "http://host.example";
  const parent = { postMessage({ id, method, params }) {
    const respond = result => window.events.message({ source: parent, origin, data: { magpie: 1, id, result } });
    if (method === "hello") respond({ service: base });
    else if (method === "options.get") {
      if (writes && scenario === "readback-offline" && !allowRetry)
        window.events.message({ source: parent, origin, data: { magpie: 1, id, error: "offline" } });
      else respond(options);
    }
    else if (method === "options.set") {
      writes++;
      if (scenario === "rejected")
        return window.events.message({ source: parent, origin, data: { magpie: 1, id, error: "rejected" } });
      delayedWrite = () => {
        options = JSON.parse(JSON.stringify(params.options));
        workbench.options(options);
      };
      if (scenario !== "late-write") delayedWrite();
      if (["lost-ack", "late-write", "readback-offline", "other-service"].includes(scenario)) {
        assert.equal(timers.has(30000), true);
        return queueMicrotask(timers.get(30000));
      }
      respond(options);
    } else respond({});
  } };
  new Script(script).runInNewContext({
    window, parent, URL, URLSearchParams, AbortSignal, structuredClone,
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, ms) {
      if (restartAt !== undefined && ms >= 250 && ms <= 1200) {
        now += ms;
        queueMicrotask(fn);
      } else timers.set(ms, fn);
      return ms;
    },
    clearTimeout(ms) { timers.delete(ms); }, setInterval() {},
    Option: class { constructor(label, value) { Object.assign(this, { label, value }); } },
    document: { getElementById: field, createElement: element, querySelectorAll: name => name === "[data-panel]" ? panels : [], querySelector: () => ({ content: token }) },
    location: { href: entry + "/workbench", search: "", replace: url => opened.push(url), reload: () => opened.push("reload") },
    fetch: async (url, init) => {
      fetched.push(url.href);
      if (url.pathname.endsWith("/api/local")) localActions.push(JSON.parse(init.body).action);
      if (verifying && url.pathname.endsWith("/api/local") && ["dirty-restart", "clean-restart", "foreign-403"].includes(scenario)) {
        if (scenario === "foreign-403") return new Response(null, { status: 403 });
        return server().handle("/api/local", init);
      }
      if (url.pathname.endsWith("/ready") && !allowRetry) {
        restartAt ??= now;
        if (scenario === "offline") throw new TypeError("offline");
        // A proxy can serve the previous revision, then an unrelated listener.
        if (scenario === "other-service" && now - restartAt >= 17000) return new Response(null, { status: 204 });
        if (["old-revision", "other-service"].includes(scenario) || (scenario === "slow-restart" && now - restartAt < 17000))
          return new Response(null, { status: 425, headers: { "X-Hindsight-Workbench": "ready" } });
      }
      return workbench.handle(url.pathname.slice(new URL(entry + "/").pathname.length - 1) + url.search, init);
    }
  });
  await tick();
  assert.deepEqual(localActions, ["web"]);
  assert.equal(field("web-toggle").textContent, "停止 Web");
  assert.equal(field("web-open").disabled, false);
  if (scenario === "restricted-retry") {
    field("mem-mode").value = "sessions";
    const bankMenu = field("mem-bank");
    const replace = bankMenu.replaceChildren.bind(bankMenu);
    let rebuilds = 0;
    bankMenu.replaceChildren = (...children) => { rebuilds++; replace(...children); };
    const reads = () => fetched.filter(url => url.endsWith("/api/memories")).length;
    panels[2].events.click();
    await tick();
    assert.match(field("mem-status").textContent, /未提供会话列表/);
    assert.equal(workbench.used.filter(req => req.url.includes("/sessions?")).length, 1);
    assert.deepEqual([reads(), rebuilds], [4, 1]);
    panels[2].events.click();
    await tick();
    assert.deepEqual([reads(), rebuilds], [4, 1]);
    assert.equal(field("mem-tag-options").children.length, 1);
    assert.match(field("mem-profile").textContent, /first-bank/);
    bankMenu.value = "fixture-existing";
    bankMenu.events.change();
    assert.equal(field("mem-profile").hidden, true);
    await tick();
    assert.equal(field("mem-tag-options").children.length, 0);
    assert.equal(field("mem-profile").textContent, "");
    assert.equal(field("mem-query").value, "");
  }
  panels[1].events.click();
  await tick();
  assert.deepEqual(localActions, ["web", "status"]);
  assert.equal(field("web-toggle").textContent, "停止 Web");
  assert.equal(field("web-open").disabled, false);
  assert.equal(field("update").disabled, false);
  panels[0].events.click();
  const control = action => field("agent-rows").querySelectorAll("select").find(menu => menu.dataset.agent === "claude" && menu.dataset.action === action);
  assert.equal(control("recall").value, "gateway");
  assert.equal(control("bank").value, "fixture-existing");
  if (scenario === "clean-restart" || scenario === "foreign-403") {
    verifying = true;
    field("web-refresh").events.click();
    await tick();
    assert.deepEqual(opened, scenario === "clean-restart" ? ["reload"] : []);
    if (scenario === "foreign-403") assert.equal(field("web-state").textContent, "状态待确认");
    return;
  }
  control("recall").value = "native";
  control("recall").events.change();
  field("bank").value = "fixture-shared";
  field("port").value = "4382";
  verifying = true;
  if (scenario === "dirty-restart") {
    field("web-refresh").events.click();
    await tick();
    assert.equal(field("web-state").textContent, "工作台已重载");
    assert.equal(field("web-toggle").hidden, true);
    assert.equal(field("web-open").hidden, true);
    assert.equal(field("save").disabled, true);
    assert.equal(field("port").value, "4382");
    assert.equal(control("recall").value, "native");
    assert.match(field("status").textContent, /草稿/);
    assert.deepEqual(opened, []);
    await field("discard").events.click();
    assert.deepEqual(opened, ["reload"]);
    assert.equal(writes, 0);
    return;
  }
  field("save").events.click();
  await tick();
  if (scenario === "restricted-retry") {
    assert.equal(writes, 0);
    assert.match(field("status").textContent, /无权/);
    assert.equal(field("save").disabled, false);
    assert.equal(field("port").value, "4382");
    field("save").events.click();
    await tick();
  }
  const bank = control("bank");
  assert.equal(bank.disabled, true);
  bank.value = "";
  bank.events.change();
  assert.equal(typeof release, "function");
  release();
  await tick();
  assert.equal(writes, 1);
  if (scenario === "rejected") {
    assert.match(field("status").textContent, /未保存/);
    assert.equal(field("save").disabled, false);
    assert.equal(field("port").value, "4382");
    assert.equal(opened.length, 0);
    return;
  }
  if (scenario === "slow-restart") assert.ok(now >= 17000 && now < 35000);
  if (["offline", "old-revision", "other-service", "late-write", "readback-offline"].includes(scenario)) {
    assert.equal(opened.length, 0);
    assert.equal(field("reconnect").hidden, false);
    assert.equal(field("save").disabled, true);
    assert.equal(field("port").disabled, true);
    if (["late-write", "readback-offline"].includes(scenario)) {
      assert.match(field("status").textContent, /确认是否保存/);
      assert.equal(field("port").value, "4382");
      delayedWrite();
    } else {
      assert.ok(now >= 35000 && now < 37000);
      assert.match(field("status").textContent, scenario === "other-service" ? /端口/ : /配置已保存/);
    }
    field("save").events.click();
    allowRetry = true;
    field("reconnect").events.click();
    field("reconnect").events.click();
    await tick();
    assert.equal(writes, 1);
  }
  assert.deepEqual(options.agent_policies, { claude: { recall: "native", capture: "gateway", bank: "fixture-existing" } });
  assert.equal(validations, scenario === "restricted-retry" ? 2 : 1);
  assert.equal(opened.length, 1);
  const firstProbe = fetched.findIndex(url => url.includes("/ready?"));
  assert.ok(firstProbe >= 0 && fetched[firstProbe].startsWith(target + "/ready?revision="));
  assert.ok(fetched.slice(firstProbe).every(url => url === fetched[firstProbe]), "only poll the saved revision during restart");
  assert.equal(opened[0], target + "/workbench?saved=1&panel=" + (scenario === "restricted-retry" ? "connection" : "agents"));
});
}

test("draft probe distinguishes API, database and the exact existing bank without a recall", async () => {
  const calls = [];
  const result = await testConnection({ bank: "hermes" }, async (url, init) => {
    calls.push({ url, method: init.method, body: init.body, redirect: init.redirect });
    return backend(url);
  });
  assert.equal(result.api, "connected");
  assert.equal(result.database, "connected");
  assert.equal(result.bankStatus, "accessible");
  assert.equal(result.stats.documents, 4);
  assert.ok(!JSON.stringify(result).includes("private"));
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.method === "GET" && call.body === undefined && call.redirect === "error"));
  const missing = await testConnection({ bank: "other" }, backend);
  assert.equal(missing.api, "connected");
  assert.equal(missing.bankStatus, "not-listed");
  assert.equal((await testConnection({}, () => Response.json({}, { status: 403 }))).api, "unauthorized");
});

test("status and preview share effective policy, while draft checks do not replace saved status", async () => {
  const { options, handle, used } = server();
  options({ bank: "hermes", agents: ["claude"] });
  const token = await tokenFor(handle);
  const post = (path, input = {}) => handle(path, {
    method: "POST", headers: { "x-hindsight-token": token, origin: "null" }, body: JSON.stringify(input)
  }).then(response => response.json());
  const saved = await post("/api/status", { hints: ["Codex"] });
  assert.equal(saved.mode, "legacy");
  assert.equal(saved.agents.find(agent => agent.id === "dsh").policy.recall.owner, "off");
  assert.ok(saved.agents.some(agent => agent.id === "codex"));
  const draft = await post("/api/preview", { options: { capture: true, agent_mode: "auto" }, hints: ["custom-agent", "unknown"] });
  const dsh = draft.agents.find(agent => agent.id === "dsh");
  assert.equal(dsh.policy.recall.owner, "native");
  assert.equal(dsh.policy.capture.owner, "gateway");
  assert.equal(draft.agents.find(agent => agent.id === "custom-agent").policy.recall.reason, "native-unsupported");
  assert.equal(draft.agents.find(agent => agent.id === "unknown").policy.recall.reason, "native-unknown");
  assert.equal((await post("/api/check", { options: { bank: "other" } })).bankStatus, "not-listed");
  assert.equal((await post("/api/status")).connection, null);
  assert.equal(used.filter(call => call.url.endsWith("/health")).length, 1);
});

test("the bank selector lists existing IDs and rejects a nonexistent bank on save validation", async () => {
  const { options, handle } = server();
  options({ bank: "hermes", agents: ["claude"] });
  const token = await tokenFor(handle);
  const post = (path, input = {}) => handle(path, {
    method: "POST", headers: { "x-hindsight-token": token }, body: JSON.stringify(input)
  }).then(response => response.json());
  const policy = bank => ({ agent_mode: "manual", agent_policies: { dsh: { recall: "gateway", bank } } });
  const listing = await post("/api/banks");
  assert.deepEqual(listing.banks.map(bank => bank.id), ["hermes", "fixture-existing"]);
  const valid = await post("/api/preview", { options: policy("fixture-existing"), verifyBanks: true });
  assert.equal(valid.defaultBank, "hermes");
  assert.equal(valid.agents.find(agent => agent.id === "dsh").gatewayBank, "fixture-existing");
  const invalid = await post("/api/preview", { options: policy("absent-bank"), verifyBanks: true });
  assert.equal(invalid.error, "bank-unverified");
  assert.deepEqual(invalid.missing, ["absent-bank"]);
});

test("sandboxed pages can wait for the saved revision without reusing a service token", async () => {
  const initial = server();
  initial.options({ bank: "hermes", agents: ["claude"] });
  const token = await tokenFor(initial.handle);
  const next = { bank: "hermes", agents: ["claude"], agent_mode: "auto",
    agent_policies: { zed: { recall: "gateway" }, claude: { capture: "off" } } };
  const preview = await initial.handle("/api/preview", {
    method: "POST", headers: { "x-hindsight-token": token, origin: "null" },
    body: JSON.stringify({ options: next })
  }).then(response => response.json());
  const path = "/ready?revision=" + preview.revision;
  const sandbox = { headers: { origin: "null" } };
  assert.equal((await initial.handle(path, sandbox)).status, 425);
  const replacement = server();
  replacement.options({ ...next, agent_policies: Object.fromEntries(Object.entries(next.agent_policies).reverse()) });
  const ready = await replacement.handle(path, sandbox);
  assert.equal(ready.status, 204);
  assert.equal(ready.headers.get("x-hindsight-workbench"), "ready");
  assert.match(ready.headers.get("access-control-expose-headers"), /X-Hindsight-Workbench/i);
  assert.equal(ready.headers.get("access-control-allow-origin"), "null");
  assert.equal(await ready.text(), "");
  assert.equal((await replacement.handle(path, { headers: { origin: "https://foreign.example" } })).status, 403);
  const stale = await replacement.handle("/api/status", { method: "POST", headers: { "x-hindsight-token": token } });
  assert.equal(stale.status, 403);
});

test("Magpie's Wails page can probe the loopback workbench without opening CORS to foreign sites", async () => {
  const { handle } = server();
  const origin = process.platform === "win32" ? "http://wails.localhost" : "wails://localhost";
  const ready = await handle("/ready", { headers: { origin } });
  assert.equal(ready.status, 204);
  assert.equal(ready.headers.get("access-control-allow-origin"), origin);
  const page = await handle("/workbench", { headers: { origin } });
  assert.equal(page.status, 200);
  assert.equal((await handle("/ready", { headers: { origin: "https://wails.localhost.evil.example" } })).status, 403);
});

test("loopback bridge denies foreign sites, stale tokens and arbitrary URLs", async () => {
  const { handle, used } = server();
  const token = await tokenFor(handle);
  for (const headers of [{}, { origin: "https://foreign.example", "x-hindsight-token": token }]) {
    const denied = await handle("/api/local", { method: "POST", headers, body: '{"action":"update"}' });
    assert.equal(denied.status, 403);
  }
  const post = (headers, input) => handle("/api/check", { method: "POST", headers, body: JSON.stringify(input ?? {}) });
  assert.equal((await post({ origin: "https://foreign.example", "x-hindsight-token": token })).status, 403);
  assert.equal((await post({ origin: "null", "x-hindsight-token": "invalid" })).status, 403);
  assert.equal((await post({ host: "elsewhere.example", "x-hindsight-token": token })).status, 403);
  const invalid = await post({ origin: "null", "x-hindsight-token": token }, { options: { hindsight_api: "https://unexpected.example" } });
  assert.equal((await invalid.json()).api, "invalid-options");
  assert.equal(used.length, 0);
  const options = await handle("/api/check", { method: "OPTIONS", headers: { origin: "null" } });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("access-control-allow-origin"), "null");
});

test("service startup binds loopback and can recover from an unavailable port", async t => {
  let failure = true;
  let stopCalls = 0;
  t.mock.method(console, "warn", () => {});
  const service = createWorkbenchPlugin(options => {
    assert.equal(options.hostname, "127.0.0.1");
    if (failure) throw new Error("test port busy");
    return { port: options.port, stop: () => stopCalls++ };
  });
  assert.deepEqual(await service.server({}, { port: 3482 }), {});
  failure = false;
  const run = await service.server({}, { port: 4382 });
  assert.equal(typeof run.close, "function");
  run.close();
  assert.equal(stopCalls, 1);
});

test("workbench UI removes window.prompt, uses multi-tier copy fallback, inline command boxes and modal CSS", async () => {
  const html = await load("workbench.html");
  const css = await load("style.css");
  const js = await load("workbench.js");
  assert.doesNotMatch(js, /window\.prompt/);
  assert.match(js, /navigator\?\.clipboard\?\.writeText/);
  assert.match(js, /document\.execCommand\?\.\("copy"\)/);
  assert.match(js, /serverCopyAction:\s*"copy-maintenance"/);
  assert.match(js, /自动复制受限，已选中命令，请按 Ctrl\+C 复制。/);
  assert.match(js, /已复制 ✓/);
  assert.match(js, /beforeunload/);
  assert.match(html, /<textarea id="local-maint-cmd" class="command-text" readonly rows="1"/);
  assert.match(html, /<textarea id="dialog-maint-cmd" class="command-text" readonly rows="1"/);
  assert.match(css, /min-height:\s*40px/);
  assert.match(js, /仅更新 Web 时不会停止 API/);
  assert.match(css, /width:\s*min\(560px,\s*calc\(100vw - 24px\)\)/);
  assert.match(css, /max-height:\s*calc\(100dvh - 32px\)/);
  assert.match(css, /overflow-y:\s*auto/);
  assert.match(css, /dialog\[open\]\s*\{\s*display:\s*grid;\s*gap:\s*12px;/);
  assert.match(css, /justify-content:\s*flex-end/);
});

test("workbench copyText falls back to server copy-maintenance and manual Ctrl+C warning without failing", async () => {
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const localCalls = [];
  const workbench = createService({
    manage: async input => {
      localCalls.push(input);
      if (input.action === "copy-maintenance") return { copied: true };
      return {
        online: false, connected: false, managed: false, localApi: true,
        apiVersion: "1.3.3", apiLocked: true, apiBroken: [],
        maintenanceCommand: "& 'E:\\nodejs\\node.exe' 'F:\\magpie-hindsight\\page\\local.mjs' maintain",
        latest: { api: "1.3.3", web: "1.3.3" }
      };
    },
    fetcher: async url => backend(url),
    readInventory: async () => ({ agents: [], native: {}, checkedAt: 1, nativeLogs: false }),
    stats: { summary: async () => ({ rows: [], recent: [], updatedAt: Date.now() }), poll: async () => {} }
  });
  const handle = (path, args = {}) => workbench.handle(new Request(base + path, {
    ...args, headers: { host: "127.0.0.1:" + fixturePort, ...args.headers }
  }), { port: fixturePort });
  const html = await (await handle("/workbench?panel=memories")).text();
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  const token = html.match(/name="hindsight-token" content="([a-f0-9]+)"/)[1];
  const elements = new Map();
  function element(tag) {
    return {
      tag, dataset: {}, style: {}, children: [], events: {}, value: "", textContent: "",
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      querySelectorAll() { return []; },
      add(child) { this.append(child); },
      focus() {}, select() {}, setSelectionRange() {}, remove() {},
      setAttribute() {}, removeAttribute() {}, showModal() { this.open = true; }, close() { this.open = false; },
      addEventListener(name, callback) { this.events[name] = callback; }
    };
  }
  const field = id => {
    if (!elements.has(id)) {
      const el = element(id);
      Object.defineProperty(el, "valueAsNumber", { get() { return Number(el.value); } });
      elements.set(id, el);
    }
    return elements.get(id);
  };
  field("filter-policy").value = "all";
  field("mem-mode").value = "list";
  const window = element("window");
  new Script(script).runInNewContext({
    window, parent: window, URL, URLSearchParams, AbortSignal, structuredClone,
    navigator: { clipboard: { writeText: async () => { throw Error("blocked"); } } },
    setTimeout() {}, clearTimeout() {}, setInterval() {},
    Option: class { constructor(label, value) { Object.assign(this, { label, value }); } },
    document: {
      body: element("body"), execCommand: () => false,
      getElementById: field, createElement: element, querySelectorAll: () => [],
      querySelector: () => ({ content: token })
    },
    location: { href: base + "/workbench?panel=service", search: "?panel=service", replace() {} },
    fetch: async (url, init) => handle(url.pathname + url.search, init)
  });
  await tick();
  assert.equal(field("local-maint-box").hidden, true);
  assert.equal(field("local-maint-cmd").value, "");
  await field("update").events.click();
  await tick();
  assert.match(field("update-warning").textContent, /仅更新 Web 时不会停止 API/);
  assert.equal(field("dialog-maint-box").hidden, false);
  assert.equal(field("dialog-maint-cmd").value, "& 'E:\\nodejs\\node.exe' 'F:\\magpie-hindsight\\page\\local.mjs' maintain");
  await field("dialog-copy-maint").events.click();
  await tick();
  assert.ok(localCalls.some(c => c.action === "copy-maintenance"));
  assert.equal(field("dialog-copy-maint").textContent, "已复制 ✓");
  assert.equal(field("dialog-copy-status").dataset.tone, "good");
});

test("gateway simulator respects policy, supports forceGateway preview, and check coalesces concurrent saved probes", async () => {
  let healthCalls = 0;
  let releaseHealth;
  const { options, handle } = server((url, init) => {
    if (url.endsWith("/memories/recall")) {
      return Response.json({ results: [{ text: "simulated-memory-hit" }] });
    }
    if (url.endsWith("/health")) {
      healthCalls++;
      return new Promise(resolve => {
        releaseHealth = () => resolve(Response.json({ status: "healthy", database: "connected" }));
      });
    }
  });
  options({
    bank: "hermes",
    agent_mode: "manual",
    agent_policies: {
      claude: { recall: "gateway", capture: "off" },
      dsh: { recall: "native", capture: "native" }
    }
  });
  const token = await tokenFor(handle);
  const post = (path, input = {}) => handle(path, {
    method: "POST",
    headers: { "x-hindsight-token": token, origin: "null" },
    body: JSON.stringify(input)
  }).then(r => r.json());

  const gw = await post("/api/simulate", { agent: "claude", query: "test question" });
  assert.equal(gw.executed, true);
  assert.equal(gw.forced, false);
  assert.equal(gw.count, 1);
  assert.match(gw.block, /simulated-memory-hit/);

  const skipped = await post("/api/simulate", { agent: "dsh", query: "test question" });
  assert.equal(skipped.executed, false);
  assert.equal(skipped.policy.recall.owner, "native");

  const forced = await post("/api/simulate", { agent: "dsh", query: "test question", forceGateway: true });
  assert.equal(forced.executed, true);
  assert.equal(forced.forced, true);
  assert.equal(forced.count, 1);

  const p1 = post("/api/check");
  const p2 = post("/api/check");
  await new Promise(r => setImmediate(r));
  releaseHealth();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(healthCalls, 1);
  assert.equal(r1.api, "connected");
  assert.equal(r2.api, "connected");
});

test("legacy allowlists preview and simulate the original IDs; known display names never change routing", async () => {
  const { options, handle } = server();
  const aliases = { "claude-code": "claude", "Hermes Agent": "hermes", "deepseek-harness": "dsh", "open-code": "opencode" };
  const saved = { bank: "hermes", agents: Object.keys(aliases) };
  options(saved);
  const token = await tokenFor(handle);
  const post = async (name, body) => (await handle("/api/" + name, { method: "POST",
    headers: { "x-hindsight-token": token }, body: JSON.stringify(body) })).json();
  const hints = [...Object.values(aliases), "vscode", "claude#lab", "Hindsight", "loopback", "Python-urllib"];
  const { agents } = await post("status", { hints });
  const row = id => agents.find(a => a.id === id);
  assert.equal(row("vscode").name, "VS Code");
  assert.equal(row("claude#lab").name, "Claude Code · lab");
  assert.equal(row("hindsight").name, "Hindsight 服务");
  assert.equal(row("hindsight").policy.recall.reason, "service-agent");
  assert.equal(row("loopback").name, "本机回环请求");
  assert.equal(row("python-urllib").name, "Python urllib 客户端");
  for (const [agent, canonical] of Object.entries(aliases)) {
    const id = agent.toLowerCase();
    assert.equal(row(id).name, row(canonical).name);
    assert.equal(row(id).policy.recall.owner, "gateway");
    assert.equal(row(id).fromUsage, false);
    assert.equal(row(canonical).policy.recall.owner, "off");
    const simulation = await post("simulate", { agent, query: "test" });
    assert.equal(simulation.agent, id);
    assert.equal(simulation.policy.recall.owner, "gateway");
    assert.equal((await post("simulate", { agent: canonical, query: "test" })).executed, false);
  }
  const auto = await post("preview", { options: { ...saved, agent_mode: "auto" }, hints });
  assert.equal(auto.agents.some(a => Object.hasOwn(aliases, a.id)), false);
  assert.equal(auto.agents.filter(a => a.id === "hermes").length, 1);
});
