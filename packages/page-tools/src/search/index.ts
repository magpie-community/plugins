import fs from "node:fs";
import {
  loadRuntimeEnv,
  loadSettings,
  resolveRemoteGateway,
  scrubSecrets,
  type SearchTierId,
  type ToolsConfig,
} from "../config.ts";
import type { McpServerDef, McpContent } from "../mcp-http.ts";
import { searchCodex } from "./tier1-codex.ts";
import {
  AgyCircuitOpenError,
  AgyRateLimitError,
  checkAgyRateLimits,
  getAgyCircuitState,
  getAgyStatus,
  agyBinaryPath,
  searchAgy,
} from "./tier2-agy.ts";
import { buildPerplexityPayload, formatPerplexityResults, searchPerplexity } from "./tier3-perplexity.ts";
import { callMagpieWebSearch } from "./tier4-magpie.ts";

function text(content: string): McpContent[] {
  return [{ type: "text", text: content }];
}

interface TierOutcome {
  tier: SearchTierId;
  answer: string;
  sources: Array<{ title?: string; url: string }>;
  elapsedMs: number;
  extra?: string;
}

function codexReady(cfg: ToolsConfig, modelKeysBase: string, modelKeysKey: string): boolean {
  return Boolean((cfg.search.codex.baseUrl || modelKeysBase) && (cfg.search.codex.apiKey || modelKeysKey));
}

export interface SearchFilterOptions {
  model?: string;
  allowed_domains?: string[];
  blocked_domains?: string[];
  recency_days?: number;
  language?: string;
  country?: string;
  context_size?: "low" | "medium" | "high";
}

export async function runTier(
  tier: SearchTierId,
  query: string,
  count: number,
  cfg: ToolsConfig,
  dataDir: string,
  opts: SearchFilterOptions = {},
): Promise<TierOutcome> {
  const env = loadRuntimeEnv();
  const remoteCodex = resolveRemoteGateway(
    cfg.search.codex.baseUrl || undefined,
    cfg.search.codex.apiKey || undefined,
    env.modelKeysFile,
    env.modelDevice,
  );
  const remoteDefault = resolveRemoteGateway(undefined, undefined, env.modelKeysFile, env.modelDevice);

  if (tier === "codex") {
    const base = remoteCodex.base;
    const key = remoteCodex.key;
    if (!base || !key) throw new Error("codex tier not configured (no gateway base/key)");
    const r = await searchCodex(query, {
      baseUrl: base,
      apiKey: key,
      model: opts.model || cfg.search.codex.model,
      idleTimeoutMs: cfg.search.codex.idleTimeoutMs,
      totalTimeoutMs: cfg.search.codex.totalTimeoutMs,
    });
    return {
      tier,
      answer: r.answer,
      sources: r.citations.map((c) => ({ title: c.title, url: c.url })),
      elapsedMs: r.elapsedMs,
      extra: `model=${r.model} searchCalls=${r.searchCalls}`,
    };
  }

  if (tier === "agy") {
    const r = await searchAgy(query, count, cfg.search.agy, dataDir);
    return { tier, answer: r.answer, sources: r.sources, elapsedMs: r.elapsedMs };
  }

  if (tier === "perplexity") {
    const key = cfg.search.perplexity.apiKey || process.env.PERPLEXITY_API_KEY || "";
    if (!key) throw new Error("perplexity tier not configured (no API key)");
    const domainFilter = [
      ...(opts.allowed_domains || []),
      ...(opts.blocked_domains || []).map((d) => (d.startsWith("-") ? d : `-${d}`)),
    ];
    const r = await searchPerplexity(
      {
        query,
        maxResults: count || cfg.search.perplexity.defaultMaxResults,
        contextSize: opts.context_size || cfg.search.perplexity.defaultContextSize,
        ...(opts.allowed_domains?.length && !opts.blocked_domains?.length ? { domainFilter: opts.allowed_domains } : {}),
        ...(opts.blocked_domains?.length && !opts.allowed_domains?.length ? { domainFilter: domainFilter } : {}),
        ...(opts.language ? { languageFilter: [opts.language] } : {}),
        ...(opts.country ? { country: opts.country } : {}),
      },
      { apiKey: key, baseUrl: cfg.search.perplexity.baseUrl, timeoutMs: cfg.search.perplexity.timeoutMs },
    );
    return {
      tier,
      answer: formatPerplexityResults(r.results),
      sources: r.results.map((x) => ({ title: x.title, url: x.url })),
      elapsedMs: r.elapsedMs,
    };
  }

  const magpieArgs: Record<string, unknown> = { query, count };
  if (opts.allowed_domains?.length) magpieArgs.allowed_domains = opts.allowed_domains;
  if (opts.blocked_domains?.length) magpieArgs.blocked_domains = opts.blocked_domains;
  if (typeof opts.recency_days === "number") magpieArgs.recency_days = Math.floor(opts.recency_days);
  const r = await callMagpieWebSearch(
    "web_search",
    magpieArgs,
    cfg.search.magpie,
    { localUrl: env.magpieLocalUrl, remoteBase: remoteDefault.base, remoteKey: remoteDefault.key },
  );
  return { tier, answer: r.text, sources: [], elapsedMs: r.elapsedMs, extra: `via=${r.via}` };
}

export interface FallbackTraceEntry {
  tier: SearchTierId;
  skipped: boolean;
  reason?: string;
  elapsedMs?: number;
}

export async function unifiedWebSearch(
  query: string,
  backend: "auto" | SearchTierId,
  count: number,
  cfg: ToolsConfig,
  dataDir: string,
  opts: SearchFilterOptions = {},
): Promise<{ outcome: TierOutcome; trace: FallbackTraceEntry[] }> {
  const trace: FallbackTraceEntry[] = [];
  const env = loadRuntimeEnv();
  const remote = resolveRemoteGateway(
    cfg.search.codex.baseUrl || undefined,
    cfg.search.codex.apiKey || undefined,
    env.modelKeysFile,
    env.modelDevice,
  );

  const tierEnabled = (tier: SearchTierId): { ok: boolean; reason?: string } => {
    const s = cfg.search;
    if (tier === "codex") {
      if (!s.codex.enabled) return { ok: false, reason: "disabled" };
      if (!codexReady(cfg, remote.base, remote.key)) return { ok: false, reason: "not configured" };
      return { ok: true };
    }
    if (tier === "agy") {
      if (!s.agy.enabled) return { ok: false, reason: "disabled" };
      if (!agyBinaryPath(dataDir)) return { ok: false, reason: "binary not installed" };
      try {
        if (!fs.existsSync(`${dataDir}/home/.gemini/antigravity-cli/antigravity-oauth-token`)) {
          return { ok: false, reason: "not logged in" };
        }
      } catch {
        return { ok: false, reason: "not logged in" };
      }
      const circuit = getAgyCircuitState();
      if (circuit.circuitOpen) return { ok: false, reason: "circuit breaker open" };
      if (circuit.cooldownUntil > Date.now()) return { ok: false, reason: "cooling down (429)" };
      try {
        checkAgyRateLimits(s.agy);
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message.slice(0, 120) : "rate limited" };
      }
      return { ok: true };
    }
    if (tier === "perplexity") {
      if (!s.perplexity.enabled) return { ok: false, reason: "disabled" };
      if (!s.perplexity.apiKey && !process.env.PERPLEXITY_API_KEY) return { ok: false, reason: "not configured" };
      return { ok: true };
    }
    if (!s.magpie.enabled) return { ok: false, reason: "disabled" };
    return { ok: true };
  };

  const order: SearchTierId[] = backend === "auto" ? cfg.search.order : [backend];

  let lastError: Error | null = null;
  for (const tier of order) {
    const gate = backend === "auto" ? tierEnabled(tier) : { ok: true };
    if (!gate.ok) {
      trace.push({ tier, skipped: true, reason: gate.reason });
      continue;
    }
    try {
      const outcome = await runTier(tier, query, count, cfg, dataDir, opts);
      trace.push({ tier, skipped: false, elapsedMs: outcome.elapsedMs });
      return { outcome, trace };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const skippable =
        backend === "auto" ||
        err instanceof AgyRateLimitError ||
        err instanceof AgyCircuitOpenError;
      trace.push({
        tier,
        skipped: false,
        reason: scrubSecrets(lastError.message).slice(0, 200),
      });
      if (!skippable) break;
    }
  }

  throw lastError || new Error("all search tiers unavailable");
}

function formatSearchAnswer(outcome: TierOutcome, trace: FallbackTraceEntry[]): string {
  const parts: string[] = [outcome.answer];
  if (outcome.sources.length > 0 && outcome.tier !== "perplexity") {
    const lines = outcome.sources.slice(0, 12).map((s, i) => `${i + 1}. ${s.title ? `${s.title} — ` : ""}${s.url}`);
    parts.push(`\nSources:\n${lines.join("\n")}`);
  }
  const fallbacks = trace.filter((t) => t.skipped || (t.reason && t.tier !== outcome.tier));
  const footerBits = [`answered by tier=${outcome.tier}`, `${outcome.elapsedMs}ms`];
  if (outcome.extra) footerBits.push(outcome.extra);
  if (fallbacks.length > 0) {
    footerBits.push(
      `fallbacks: ${fallbacks.map((f) => `${f.tier}(${f.reason || "skipped"})`).join(", ")}`,
    );
  }
  parts.push(`\n---\n${footerBits.join(" | ")}`);
  return parts.join("\n");
}

export function createSearchServerDef(dataDir: string): McpServerDef {
  return {
    serverName: "web-search",
    tools: [
      {
        name: "web_search",
        description:
          "Unified 4-tier priority web search (codex → agy → perplexity → magpie). Use backend=auto to follow the configured priority order with automatic fallback.",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Search query" },
            backend: {
              type: "string",
              enum: ["auto", "codex", "agy", "perplexity", "magpie"],
              description: "Which tier to use; auto follows the configured priority order",
              default: "auto",
            },
            count: { type: "number", description: "Max number of sources/results (1-20)", default: 8 },
            model: { type: "string", description: "Override codex model" },
            allowed_domains: { type: "array", items: { type: "string" } },
            blocked_domains: { type: "array", items: { type: "string" } },
            recency_days: { type: "number" },
            language: { type: "string" },
            country: { type: "string" },
            context_size: { type: "string", enum: ["low", "medium", "high"] },
          },
          required: ["query"],
        },
      },
      {
        name: "perplexity_search",
        description:
          "Structured Perplexity /search API: single query or batch (up to 5), domain/language/country filters, context size or token budget.",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string" },
            queries: { type: "array", items: { type: "string" }, maxItems: 5 },
            max_results: { type: "number", minimum: 1, maximum: 20 },
            search_domain_filter: { type: "array", items: { type: "string" } },
            search_language_filter: { type: "array", items: { type: "string" }, maxItems: 10 },
            country: { type: "string" },
            search_context_size: { type: "string", enum: ["low", "medium", "high"] },
            max_tokens: { type: "number" },
            max_tokens_per_page: { type: "number" },
          },
        },
      },
      {
        name: "web_fetch",
        description: "Fetch a web page and extract Markdown content (keyless, via Magpie web_fetch).",
        inputSchema: {
          type: "object",
          properties: {
            url: { type: "string" },
            max_chars: { type: "number" },
            offset: { type: "number" },
          },
          required: ["url"],
        },
      },
      {
        name: "search_status",
        description: "Show priority order and per-tier readiness/cooldown/circuit status.",
        inputSchema: { type: "object", properties: {} },
      },
    ],
    handlers: {
      async web_search(args) {
        const cfg = loadSettings(dataDir);
        const query = String(args.query || "").trim();
        if (!query) throw new Error("query is required");
        const backend = (typeof args.backend === "string" ? args.backend : "auto") as "auto" | SearchTierId;
        if (!["auto", "codex", "agy", "perplexity", "magpie"].includes(backend)) {
          throw new Error("backend must be auto, codex, agy, perplexity, or magpie");
        }
        const count = Math.min(20, Math.max(1, Math.floor(Number(args.count) || 8)));
        const opts: SearchFilterOptions = {};
        if (typeof args.model === "string" && args.model.trim()) opts.model = args.model.trim();
        if (Array.isArray(args.allowed_domains)) opts.allowed_domains = args.allowed_domains.map((d) => String(d)).filter(Boolean);
        if (Array.isArray(args.blocked_domains)) opts.blocked_domains = args.blocked_domains.map((d) => String(d)).filter(Boolean);
        if (typeof args.recency_days === "number" && Number.isFinite(args.recency_days)) opts.recency_days = Math.floor(args.recency_days);
        if (typeof args.language === "string" && args.language.trim()) opts.language = args.language.trim();
        if (typeof args.country === "string" && args.country.trim()) opts.country = args.country.trim();
        if (typeof args.context_size === "string" && ["low", "medium", "high"].includes(args.context_size)) {
          opts.context_size = args.context_size as "low" | "medium" | "high";
        }
        const { outcome, trace } = await unifiedWebSearch(query, backend, count, cfg, dataDir, opts);
        return { content: text(formatSearchAnswer(outcome, trace)) };
      },

      async perplexity_search(args) {
        const cfg = loadSettings(dataDir);
        const key = cfg.search.perplexity.apiKey || process.env.PERPLEXITY_API_KEY || "";
        if (!key) throw new Error("Perplexity API key not configured");
        const input = {
          query: typeof args.query === "string" ? args.query : undefined,
          queries: Array.isArray(args.queries) ? (args.queries as string[]) : undefined,
          maxResults: typeof args.max_results === "number" ? args.max_results : cfg.search.perplexity.defaultMaxResults,
          domainFilter: Array.isArray(args.search_domain_filter) ? (args.search_domain_filter as string[]) : undefined,
          languageFilter: Array.isArray(args.search_language_filter) ? (args.search_language_filter as string[]) : undefined,
          country: typeof args.country === "string" ? args.country : undefined,
          contextSize: typeof args.search_context_size === "string"
            ? (args.search_context_size as "low" | "medium" | "high")
            : undefined,
          maxTokens: typeof args.max_tokens === "number" ? args.max_tokens : undefined,
          maxTokensPerPage: typeof args.max_tokens_per_page === "number" ? args.max_tokens_per_page : undefined,
        };
        buildPerplexityPayload(input);
        const r = await searchPerplexity(
          input,
          { apiKey: key, baseUrl: cfg.search.perplexity.baseUrl, timeoutMs: cfg.search.perplexity.timeoutMs },
        );
        const structured = JSON.stringify({ results: r.results, elapsedMs: r.elapsedMs }, null, 2);
        return {
          content: text(`${formatPerplexityResults(r.results)}\n\n---\n${structured}`),
        };
      },

      async web_fetch(args) {
        const cfg = loadSettings(dataDir);
        const env = loadRuntimeEnv();
        const url = String(args.url || "").trim();
        if (!/^https?:\/\//i.test(url)) throw new Error("url must be http(s)");
        const remote = resolveRemoteGateway(
          cfg.search.codex.baseUrl || undefined,
          cfg.search.codex.apiKey || undefined,
          env.modelKeysFile,
          env.modelDevice,
        );
        const fetchArgs: Record<string, unknown> = { url };
        if (typeof args.max_chars === "number") fetchArgs.max_chars = Math.floor(args.max_chars);
        if (typeof args.offset === "number") fetchArgs.offset = Math.floor(args.offset);
        const r = await callMagpieWebSearch("web_fetch", fetchArgs, cfg.search.magpie, {
          localUrl: env.magpieLocalUrl,
          remoteBase: remote.base,
          remoteKey: remote.key,
        });
        return { content: text(`${r.text}\n\n---\nvia=${r.via} ${r.elapsedMs}ms`) };
      },

      async search_status() {
        const cfg = loadSettings(dataDir);
        const env = loadRuntimeEnv();
        const remote = resolveRemoteGateway(
          cfg.search.codex.baseUrl || undefined,
          cfg.search.codex.apiKey || undefined,
          env.modelKeysFile,
          env.modelDevice,
        );
        const agy = getAgyStatus(dataDir);
        const status = {
          order: cfg.search.order,
          tiers: {
            codex: {
              enabled: cfg.search.codex.enabled,
              configured: Boolean((cfg.search.codex.baseUrl || remote.base) && (cfg.search.codex.apiKey || remote.key)),
              model: cfg.search.codex.model,
            },
            agy: {
              enabled: cfg.search.agy.enabled,
              binaryInstalled: agy.binaryInstalled,
              loggedIn: agy.loggedIn,
              email: agy.email,
              circuitOpen: agy.circuit.circuitOpen,
              circuitReason: agy.circuit.circuitReason || undefined,
              cooldownUntil: agy.circuit.cooldownUntil > Date.now()
                ? new Date(agy.circuit.cooldownUntil).toISOString()
                : undefined,
              callsThisHour: agy.circuit.callsThisHour.filter((ts) => Date.now() - ts < 3600_000).length,
              maxPerHour: cfg.search.agy.maxPerHour,
            },
            perplexity: {
              enabled: cfg.search.perplexity.enabled,
              configured: Boolean(cfg.search.perplexity.apiKey || process.env.PERPLEXITY_API_KEY),
            },
            magpie: {
              enabled: cfg.search.magpie.enabled,
              useLocal: cfg.search.magpie.useLocal,
              useRemoteFallback: cfg.search.magpie.useRemoteFallback,
              remoteConfigured: Boolean(remote.base && remote.key),
            },
          },
        };
        return { content: text(JSON.stringify(status, null, 2)) };
      },
    },
    backendForTool(name, args) {
      if (name === "web_search") {
        return typeof args.backend === "string" && args.backend !== "auto" ? args.backend : "auto";
      }
      if (name === "perplexity_search") return "perplexity";
      if (name === "web_fetch") return "magpie";
      return "web-search";
    },
  };
}
