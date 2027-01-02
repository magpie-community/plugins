import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { activity } from "../lib/activity.mjs";
import { agentName, discoveredNative, inventory } from "../lib/agents.mjs";
import { listBanks } from "../lib/banks.mjs";
import { browseMemories } from "../lib/memories.mjs";
import { agentId, agentPolicy, configuration, DEFAULTS, gatewayBank, gatewayBanks, policyId } from "../lib/config.mjs";
import { ApiError, Hindsight, recallTimeout } from "../lib/hindsight.mjs";
import { memoryBlock, utf8Prefix } from "../lib/protocol.mjs";
import { hash } from "../lib/turns.mjs";
import { testConnection, testModels } from "./probe.mjs";
import { createManagement } from "./management.mjs";

const TOKEN_HEADER = "x-hindsight-token";
const MAX_BODY = 131072;
const UI = ["workbench.html", "style.css", "workbench.js"];
const PERIODS = new Set([24, 168, 720]);

// Magpie embeds plugin pages in its Wails WebView. Keep this an exact-origin
// exception. Loopback and token checks remain in force for all other access.
const EMBEDDED_ORIGIN = process.platform === "win32"
  ? "http:" + "//wails.localhost"
  : "wails:" + "//localhost";
const EMBEDDED_ORIGINS = new Set([EMBEDDED_ORIGIN]);

async function readBody(req) {
  const contentLength = Number(req.headers.get("content-length"));
  if (contentLength > MAX_BODY) return undefined;
  const chunks = [];
  let size = 0;
  for await (const chunk of req.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY) return undefined;
    chunks.push(Buffer.from(chunk));
  }
  try { return size ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}; }
  catch { return undefined; }
}

function authorized(req, token) {
  const value = req.headers.get(TOKEN_HEADER) || "";
  return value.length === token.length && Buffer.byteLength(value) === token.length &&
    timingSafeEqual(Buffer.from(value), Buffer.from(token));
}

function configView(options, snapshot, rows, hints) {
  const config = configuration(options);
  const agents = new Map(snapshot.agents.map(agent => [agent.id, agent]));
  const used = new Set(hints.map(name => policyId(config, name)).filter(Boolean));
  for (const name of [...config.agents, ...Object.keys(config.agent_policies), ...used, ...rows.map(row => row.agent)]) {
    const id = policyId(config, name);
    if (id && agents.size < 192 && !agents.has(id))
      agents.set(id, { id, name: agentName(id) });
  }
  const data = [...agents.values()].map(agent => {
    const id = agent.id === "unknown" ? "" : agent.id;
    const native = agent.native ?? discoveredNative(snapshot, agentId(id));
    return { ...agent, native,
      fromUsage: used.has(agent.id),
      gatewayBank: gatewayBank(config, agent.id),
      bankOverride: config.agent_mode === "legacy" ? "" : config.agent_policies[agent.id]?.bank ?? "",
      policy: agentPolicy(config, id, native)
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { agents: data, defaultBank: config.bank, mode: config.agent_mode, revision: hash(config).slice(0, 12) };
}

export function createService({ fetcher = fetch, readInventory = inventory, stats = activity, manage = createManagement() } = {}) {
  const token = randomBytes(32).toString("hex");
  const nonce = randomBytes(24).toString("base64");
  let templates;
  let options = {};
  let checked;
  let probe;
  let lastProbeAt = 0;
  let polling;
  let modelProbe;

  // Bind status to the resolved identity. The host can reapply the same
  // options after a credential change without replacing this service.
  function connectionId(config) {
    return hash([config.hindsight_api, config.bank, config.api_key]);
  }
  function savedConnectionId() {
    try { return connectionId(configuration(options)); } catch { return null; }
  }

  function draft(input) {
    if (input.useSavedKey === true) throw new Error("invalid plugin option: api_key");
    return input.options ?? options;
  }

  async function validateBanks(candidate) {
    let baseline;
    try { baseline = configuration(options); } catch { /* Recovering from invalid settings. */ }
    // Never assume that an environment variable still grants access. Only
    // explicit saves reach this branch, typing a draft does not hit the API.
    const known = baseline?.hindsight_api === candidate.hindsight_api &&
      !baseline.api_key && !candidate.api_key ? gatewayBanks(baseline) : [];
    const targets = gatewayBanks(candidate).filter(bank => !known.includes(bank));
    if (!targets.length) return [];
    const listing = await listBanks(candidate, { fetcher });
    const listed = new Set(listing.banks.map(bank => bank.id));
    const missing = targets.filter(bank => !listed.has(bank));
    if (!listing.partial || !missing.length) return missing;
    const unverified = [];
    for (const bank of missing) {
      const result = await listBanks(candidate, { query: bank, fetcher, maxPages: 1 });
      if (!result.banks.some(entry => entry.id === bank)) unverified.push(bank);
    }
    return unverified;
  }

  function pollBanks(config) {
    if (polling) return polling;
    polling = (async () => {
      for (const bank of gatewayBanks(config)) await stats.poll({ ...config, bank });
    })().finally(() => { polling = undefined; });
    return polling;
  }

  async function page() {
    templates ??= Promise.all(UI.map(name => readFile(new URL(name, import.meta.url), "utf8")));
    const [html, css, script] = await templates;
    const body = html.replaceAll("%%NONCE%%", nonce).replace("%%TOKEN%%", token)
      .replace("/* %%STYLE%% */", () => css)
      .replace("/* %%SCRIPT%% */", () => `const agentId = ${agentId.toString()};\n${script}`);
    return new Response(body, { headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; base-uri 'none'; form-action 'none'; " +
        "script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'; connect-src 'self' http://127.0.0.1:* http://localhost:*; " +
        // only magpie's window: any website could lay the page, token and all, over its own otherwise
        `frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`
    } });
  }

  async function handle(req, server) {
    const hosts = ["127.0.0.1:" + server.port, "localhost:" + server.port];
    const headerHost = req.headers.get("host")?.toLowerCase();
    if (!hosts.includes(headerHost)) return new Response("Forbidden", { status: 403 });
    const url = new URL(req.url);
    const path = url.pathname;
    if (req.method === "GET" && ["/", "/workbench", "/test"].includes(path)) return page();
    if (!["/ready", "/api/local", "/api/status", "/api/preview", "/api/check", "/api/models", "/api/banks", "/api/memories", "/api/simulate", "/test"].includes(path)) return new Response("Not found", { status: 404 });
    const origin = req.headers.get("origin");
    const embedded = EMBEDDED_ORIGINS.has(origin);
    if (origin !== null && origin !== "null" && !embedded && !hosts.some(host => origin === "http://" + host))
      return new Response("Forbidden", { status: 403 });
    const headers = { "Cache-Control": "no-store" };
    if (origin === "null" || embedded) {
      headers["Access-Control-Allow-Origin"] = origin;
      headers["Access-Control-Allow-Headers"] = TOKEN_HEADER + ", content-type";
      headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
      headers.Vary = "Origin";
    }
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (path === "/ready" && req.method === "GET") {
      headers["X-Hindsight-Workbench"] = "ready";
      headers["Access-Control-Expose-Headers"] = "X-Hindsight-Workbench";
      if (!url.searchParams.has("revision")) {
        return new Response(null, { status: 204, headers });
      }
      // A sandboxed page can wait for the replacement service without using
      // its expired token. The probe discloses no configuration or stats.
      let ready = false;
      const revision = url.searchParams.get("revision");
      if (/^[a-f0-9]{12}$/.test(revision ?? "")) {
        try { ready = hash(configuration(options)).slice(0, 12) === revision; } catch { /* Wait for valid options. */ }
      }
      return new Response(null, { status: ready ? 204 : 425, headers });
    }
    if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers });
    if (!authorized(req, token)) {
      headers["X-Hindsight-Workbench"] = "expired";
      headers["Access-Control-Expose-Headers"] = "X-Hindsight-Workbench";
      return Response.json({ error: "forbidden" }, { status: 403, headers });
    }
    const input = await readBody(req);
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return Response.json({ error: "invalid-input" }, { status: 400, headers });
    }
    const reply = data => Response.json(data, { headers });
    try {
      if (path === "/api/local") return reply(await manage(input, options));
      if (path === "/api/models") {
        if (input.confirm !== true) return reply({ error: "confirmation-required" });
        if (modelProbe) return reply({ error: "check-busy" });
        modelProbe = testModels(configuration(options), fetcher);
        try { return reply(await modelProbe); }
        finally { modelProbe = undefined; }
      }
      if (path === "/api/banks") {
        return reply(await listBanks(configuration(draft(input)), { fetcher }));
      }
      if (path === "/api/memories") {
        try {
          return reply(await browseMemories(configuration(options), input, { fetcher }));
        } catch (error) {
          return reply({ error: error.code || "unavailable" });
        }
      }
      if (path === "/api/simulate") {
        const candidate = configuration(draft(input));
        const query = utf8Prefix(typeof input.query === "string" ? input.query.trim() : "", 8192);
        if (!query) return reply({ error: "empty-query" });
        const agent = policyId(candidate, input.agent) || "claude";
        const native = await readInventory(false);
        const policy = agentPolicy(candidate, agent, discoveredNative(native, agentId(agent)));
        const bank = gatewayBank(candidate, agent);
        const bankConfig = { ...candidate, bank };
        const shouldRecall = policy.recall.owner === "gateway";
        const forceGateway = input.forceGateway === true;
        if (!shouldRecall && !forceGateway) {
          return reply({
            agent, bank, policy, executed: false, forced: false,
            ms: 0, count: 0, bytes: 0, block: "", memories: []
          });
        }
        const budgetMs = recallTimeout(bankConfig.gatewayTimeoutMs);
        if (!budgetMs) return reply({ agent, bank, policy, executed: false, error: "budget" });
        const started = Date.now();
        try {
          const client = new Hindsight(bankConfig, fetcher);
          const memories = await client.recall(query, budgetMs);
          const block = memoryBlock(memories, bankConfig.recall_max_tokens, bankConfig.injection_max_bytes - 2);
          return reply({
            agent, bank, policy, executed: true, forced: !shouldRecall && forceGateway,
            ms: Date.now() - started,
            count: memories.length,
            bytes: Buffer.byteLength(block),
            block,
            memories: memories.slice(0, 12).map(m => String(m).slice(0, 600))
          });
        } catch (error) {
          return reply({
            agent, bank, policy, executed: true, forced: !shouldRecall && forceGateway,
            ms: Date.now() - started,
            error: error instanceof ApiError ? error.code : "unavailable"
          });
        }
      }
      if (path === "/api/check" || path === "/test") {
        const candidate = draft(input);
        const saved = input.options === undefined;
        const identity = saved && savedConnectionId();
        if (probe && identity && identity === probe.identity) {
          return reply(await probe.promise);
        }
        if (probe || Date.now() - lastProbeAt < 1000) return reply({ error: "check-busy" });
        lastProbeAt = Date.now();
        const promise = testConnection(candidate, fetcher);
        probe = { identity, promise };
        try {
          const result = await promise;
          if (identity && identity !== savedConnectionId()) return reply({ error: "check-busy" });
          if (identity) checked = { identity, result };
          return reply(result);
        } finally { probe = undefined; }
      }
      const hours = PERIODS.has(input.hours) ? input.hours : 24;
      const hints = Array.isArray(input.hints) ? input.hints.slice(0, 40).filter(name => agentId(name)) : [];
      const [native, events] = await Promise.all([readInventory(input.refresh === true), stats.summary(hours)]);
      if (path === "/api/preview") {
        const candidate = draft(input);
        const config = configuration(candidate);
        if (input.verifyBanks === true) {
          try {
            const missing = await validateBanks(config);
            if (missing.length) return reply({ error: "bank-unverified", missing });
          } catch (error) { return reply({ error: "bank-directory-unavailable", reason: error instanceof ApiError ? error.code : "unavailable" }); }
        }
        return reply(configView(candidate, native, events.rows, hints));
      }
      let config;
      try { config = configuration(options); } catch { /* The settings page can recover invalid saved options. */ }
      if (config) void pollBanks(config).catch(() => {});
      return reply({
        ...(config ? configView(options, native, events.rows, hints) : { agents: native.agents, invalid: true }),
        activity: events,
        connection: config && checked?.identity === connectionId(config) ? checked.result : null,
        nativeLogs: native.nativeLogs,
        discoveredAt: native.checkedAt
      });
    } catch (error) {
      const invalid = error.message?.startsWith("invalid plugin option:");
      if (error instanceof ApiError) return reply({ error: error.code });
      return reply(invalid ? { error: "invalid-options", field: error.message.split(": ").at(-1) } : { error: "service-unavailable" });
    }
  }

  return {
    handle,
    options(next) {
      options = next ?? {};
      if (checked && checked.identity !== savedConnectionId()) checked = undefined;
    },
    scheduleRecovery() { return manage.scheduleRecovery?.(() => options); },
    poll() {
      let config;
      try { config = configuration(options); } catch { return; }
      void pollBanks(config).catch(() => {});
    }
  };
}

export function createWorkbenchPlugin(serve = options => Bun.serve(options), retryMs = 350) {
  const service = createService();
  let running;
  return {
    id: "magpie-hindsight",
    async server(_input, options) {
      const port = options?.port ?? DEFAULTS.port;
      if (!Number.isInteger(port) || port < 1024 || port > 65535) return {};
      if (running?.port === port) {
        service.options(options);
        return {};
      }
      // Host replacement can wait for server() to return before releasing
      // the previous process. Never block that handoff on the old listener.
      running?.close();
      service.options(options);
      let server, timer, retry, cancelRecovery, attempts = 0;
      const instance = { port, close() {
        if (running !== instance) return;
        running = undefined;
        clearTimeout(retry);
        cancelRecovery?.();
        clearInterval(timer);
        server?.stop(true);
      } };
      running = instance;
      function listen() {
        if (running !== instance) return;
        try {
          server = serve({ hostname: "127.0.0.1", port, fetch: service.handle });
          cancelRecovery = service.scheduleRecovery();
          timer = setInterval(service.poll, 15000);
          timer.unref?.();
        } catch (error) {
          if (error.code === "EADDRINUSE") {
            retry = setTimeout(listen, ++attempts < 30 ? retryMs : 10000);
            retry.unref?.();
            if (attempts === 30) console.warn(`[magpie-hindsight] Port ${port} still busy, retrying in background.`);
            return;
          }
          console.warn(`[magpie-hindsight] Workbench could not listen on 127.0.0.1:${port} (${error.code ?? "unknown"}).`);
          instance.close();
        }
      }
      listen();
      return running ? { close: instance.close } : {};
    }
  };
}

export default createWorkbenchPlugin();
