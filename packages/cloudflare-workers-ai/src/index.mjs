// Cloudflare Workers AI provider plugin for magpie / OpenCode.
//
// Hardened fork of @magpie-community/opencode-cloudflare-workers-ai-auth.
// Same channel and provider id (`cloudflare-workers-ai`); the differences are
// documented in README.md. Static API tokens have no refresh endpoint, so this
// plugin deliberately does not declare auth.refresh.

import { createHash } from "node:crypto";
import { STATIC_MODEL_DEFS } from "./static-catalog.mjs";

const PROVIDER = "cloudflare-workers-ai";
const PROVIDER_NAME = "Cloudflare Workers AI";
const MODELS_DEV_URL = "https://models.dev/api.json";
const CF_API_BASE_TEMPLATE = "https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/ai/v1";
const CF_TOKEN_VERIFY_URL = "https://api.cloudflare.com/client/v4/user/tokens/verify";
const CF_GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
const CHAT_SDK = "@ai-sdk/openai-compatible";

const DEFAULT_DISCOVERY_TTL_MS = 10 * 60 * 1000;
const DISCOVERY_FAIL_TTL_MS = 30 * 1000;
const USAGE_TTL_MS = 60 * 1000;
const USAGE_FAIL_TTL_MS = 5 * 1000;
const UPSTREAM_TIMEOUT_MS = 60 * 1000;
const SSE_IDLE_TIMEOUT_MS = 120 * 1000;
const ERROR_BODY_MAX_BYTES = 64 * 1024;
const ERROR_BODY_TIMEOUT_MS = 5 * 1000;

const FREE_ALLOCATION_NEURONS = 10000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_S = 86400;
const SPENT_ALLOCATION_CODE = 3036;
const CAPACITY_CODE = 3040;
const PAID_PLAN_CODE = 5035;
const DEPRECATED_CODE = 5028;

const TEXT_ONLY = { text: true, image: false, audio: false, video: false, pdf: false };
const MODALITIES = ["text", "image", "audio", "video", "pdf"];

function nextUtcMidnight(now = Date.now()) {
  return new Date((Math.floor(now / DAY_MS) + 1) * DAY_MS);
}

function checkedURL(value) {
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Expected a plain HTTP(S) base URL");
  }
  return url.href.replace(/\/+$/, "");
}

function interpolateTemplate(template, vars) {
  return template.replace(/\$\{(\w+)\}/g, (_, key) => vars[key] ?? `\${${key}}`);
}

function isValidAccountId(value) {
  return typeof value === "string" && /^[0-9a-f]{32}$/i.test(value.trim());
}

function tokenOf(auth) {
  if (!auth || typeof auth !== "object") return "";
  const key = auth.key ?? auth.access ?? auth.methods?.[0]?.key ?? "";
  return typeof key === "string" ? key.trim() : "";
}

function accountIdOf(auth, fallback = "") {
  const fromMetadata = auth?.metadata?.accountId;
  const fromLegacy = auth?.methods?.[1]?.key;
  const value = fromMetadata || fromLegacy || fallback || "";
  return typeof value === "string" ? value.trim() : "";
}

function numOrNull(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function anySignal(signals) {
  const list = signals.filter(Boolean);
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  if (typeof AbortSignal.any === "function") return AbortSignal.any(list);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  for (const signal of list) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener?.("abort", onAbort, { once: true });
  }
  return controller.signal;
}

function timeoutSignal(ms, signal) {
  const timeout = ms > 0 ? AbortSignal.timeout(ms) : undefined;
  return anySignal([signal, timeout]);
}

function errorResponse(status, code, message, { retryAfter, signIn, headers = {} } = {}) {
  const out = new Headers({ "content-type": "application/json", ...headers });
  if (retryAfter !== undefined && retryAfter !== null) out.set("retry-after", String(retryAfter));
  if (signIn) out.set("x-magpie-sign-in", signIn);
  return new Response(JSON.stringify({ error: { message, type: code, code } }), { status, headers: out });
}

function stripBodyHeaders(headers) {
  const out = new Headers(headers);
  out.delete("content-encoding");
  out.delete("content-length");
  out.delete("transfer-encoding");
  return out;
}

async function readBodyLimited(resp, { maxBytes = ERROR_BODY_MAX_BYTES, timeoutMs = ERROR_BODY_TIMEOUT_MS } = {}) {
  if (!resp.body) return "";
  const reader = resp.body.getReader();
  const chunks = [];
  let total = 0;
  let timer;
  const timeout = new Promise((_, reject) => {
    if (timeoutMs > 0) timer = setTimeout(() => reject(new Error("body_read_timeout")), timeoutMs);
  });
  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          chunks.push(value.slice(0, Math.max(0, value.byteLength - (total - maxBytes))));
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(value);
      }
    }
  } catch {
    await reader.cancel().catch(() => {});
  } finally {
    if (timer) clearTimeout(timer);
  }
  const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function cloudflareErrorOf(text) {
  try {
    const payload = JSON.parse(text);
    if (payload?.error && typeof payload.error === "object") {
      return { code: payload.error.code ?? payload.error.type ?? "", message: payload.error.message ?? "" };
    }
    const first = Array.isArray(payload?.errors) ? payload.errors[0] : null;
    if (first) return { code: first.code ?? "", message: first.message ?? "" };
    if (payload?.success === false) {
      return { code: payload?.errors?.[0]?.code ?? "upstream_error", message: payload?.errors?.[0]?.message ?? "Cloudflare returned an error" };
    }
  } catch {
    /* non-JSON body */
  }
  return { code: "", message: "" };
}

function retryAfterSeconds(resp, code) {
  const header = resp.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(1, Math.ceil((date - Date.now()) / 1000));
  }
  if (code === SPENT_ALLOCATION_CODE) {
    return Math.max(1, Math.ceil((nextUtcMidnight().getTime() - Date.now()) / 1000));
  }
  return 30;
}

async function normalizeErrorResponse(resp, { status = resp.status, signIn = "kept", code, message, retryAfter } = {}) {
  const text = await readBodyLimited(resp);
  const parsed = cloudflareErrorOf(text);
  const finalCode = code ?? parsed.code ?? "upstream_error";
  const finalMessage = message || parsed.message || text || `Cloudflare returned HTTP ${resp.status}`;
  const headers = stripBodyHeaders(resp.headers);
  headers.set("content-type", "application/json");
  if (signIn) headers.set("x-magpie-sign-in", signIn);
  const rest = retryAfter ?? (status === 429 ? retryAfterSeconds(resp, parsed.code) : undefined);
  if (rest !== undefined) headers.set("retry-after", String(rest));
  return new Response(JSON.stringify({ error: { message: finalMessage, type: finalCode, code: finalCode } }), {
    status,
    statusText: resp.statusText,
    headers,
  });
}

function isSse(resp) {
  return /text\/event-stream/i.test(resp.headers.get("content-type") ?? "");
}

function isJsonish(resp) {
  const type = resp.headers.get("content-type") ?? "";
  return /application\/json|text\/plain/i.test(type);
}

function wrapSseIdle(resp, idleMs, signal) {
  if (!resp.body || idleMs <= 0) return resp;
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let timer;
  let activeController;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const arm = () => {
    clear();
    if (idleMs > 0) {
      timer = setTimeout(() => {
        reader.cancel().catch(() => {});
        activeController?.error(new Error("upstream_idle_timeout"));
      }, idleMs);
    }
  };
  const onAbort = () => {
    clear();
    reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener?.("abort", onAbort, { once: true });
  }
  const stream = new ReadableStream({
    async pull(controller) {
      activeController = controller;
      arm();
      try {
        const { done, value } = await reader.read();
        clear();
        if (done) {
          controller.close();
          return;
        }
        if (value) {
          const text = decoder.decode(value, { stream: true });
          if (/data:/.test(text)) arm();
          controller.enqueue(value);
        }
      } catch (error) {
        clear();
        controller.error(error);
      }
    },
    async cancel(reason) {
      clear();
      await reader.cancel(reason).catch(() => {});
    },
  });
  const headers = new Headers(resp.headers);
  return new Response(stream, { status: resp.status, statusText: resp.statusText, headers });
}

async function fetchWithDeadline(fetchImpl, url, init, { timeoutMs = UPSTREAM_TIMEOUT_MS, signal } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  let timer;
  let onAbort;
  const timeoutPromise = timeoutMs > 0
    ? new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(Object.assign(new Error("upstream_timeout"), { timedOut: true }));
        }, timeoutMs);
      })
    : null;
  const abortPromise = signal
    ? new Promise((_, reject) => {
        onAbort = () => {
          controller.abort();
          reject(Object.assign(new Error("request_aborted"), { aborted: true }));
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener?.("abort", onAbort, { once: true });
      })
    : null;
  const races = [fetchImpl(url, { ...init, signal: controller.signal })];
  if (timeoutPromise) races.push(timeoutPromise);
  if (abortPromise) races.push(abortPromise);
  try {
    const resp = await Promise.race(races);
    if (timer) clearTimeout(timer);
    return { resp, timedOut };
  } catch (error) {
    if (timer) clearTimeout(timer);
    throw Object.assign(error, { timedOut: timedOut || error?.timedOut === true });
  } finally {
    if (signal && onAbort) signal.removeEventListener?.("abort", onAbort);
  }
}

function modalitiesFrom(input = [], output = []) {
  const inputSet = new Set(input);
  const outputSet = new Set(output);
  return {
    input: Object.fromEntries(MODALITIES.map((m) => [m, inputSet.has(m)])),
    output: Object.fromEntries(MODALITIES.map((m) => [m, outputSet.has(m)])),
  };
}

function modelEntry(id, meta, baseURL) {
  const input = meta.modalities?.input ?? (meta.vision ? ["text", "image"] : ["text"]);
  const output = meta.modalities?.output ?? ["text"];
  const modalities = modalitiesFrom(input, output);
  const limit = { context: numOrNull(meta.limit?.context ?? meta.context) ?? 32768 };
  const outputLimit = numOrNull(meta.limit?.output ?? meta.output);
  if (outputLimit !== null) limit.output = outputLimit;
  const cost = {};
  for (const key of ["input", "output"]) {
    const value = numOrNull(meta.cost?.[key]);
    if (value !== null) cost[key] = value;
  }
  const cacheRead = numOrNull(meta.cost?.cache_read ?? meta.cost?.cache?.read);
  const cacheWrite = numOrNull(meta.cost?.cache_write ?? meta.cost?.cache?.write);
  if (cacheRead !== null || cacheWrite !== null) {
    cost.cache = {};
    if (cacheRead !== null) cost.cache.read = cacheRead;
    if (cacheWrite !== null) cost.cache.write = cacheWrite;
  }
  const efforts = meta.reasoning_options
    ? meta.reasoning_options.filter((o) => o.type === "effort").flatMap((o) => o.values ?? [])
    : meta.reasoning_efforts ?? [];
  const variants = Object.fromEntries([...new Set(efforts)].map((effort) => [effort, { reasoningEffort: effort }]));
  const reasoning = !!meta.reasoning;
  const toolcall = !!meta.tool_call;
  return {
    id,
    providerID: PROVIDER,
    name: meta.name ?? id,
    api: { id, url: baseURL, npm: CHAT_SDK },
    limit,
    toolcall,
    capabilities: {
      temperature: true,
      reasoning,
      attachment: modalities.input.image || modalities.input.audio || modalities.input.video || modalities.input.pdf,
      toolcall,
      input: modalities.input,
      output: modalities.output,
      interleaved: meta.interleaved?.field === "reasoning_content" || false,
    },
    ...(Object.keys(cost).length ? { cost } : {}),
    variants,
    status: "active",
    release_date: meta.release_date ?? "",
  };
}

function staticModels(baseURL) {
  const out = {};
  for (const [id, def] of Object.entries(STATIC_MODEL_DEFS)) {
    out[id] = modelEntry(id, def, baseURL);
  }
  return out;
}

function buildModels(catalog, baseURL) {
  const cfSection = catalog?.["cloudflare-workers-ai"]?.models;
  if (!cfSection || typeof cfSection !== "object") {
    throw new Error("cloudflare-workers-ai section not found in models.dev catalog");
  }
  const out = staticModels(baseURL);
  for (const [id, meta] of Object.entries(cfSection)) {
    out[id] = modelEntry(id, meta, baseURL);
  }
  return out;
}

function withBaseURL(models, baseURL) {
  const out = {};
  for (const [id, model] of Object.entries(models)) {
    out[id] = { ...model, api: { ...model.api, url: baseURL } };
  }
  if (models[Symbol.for("magpie.fellBack")] === true) out[Symbol.for("magpie.fellBack")] = true;
  return out;
}

function paidName(id, name, paidSet) {
  return paidSet.has(id) ? `${name} (Paid)` : name;
}

function createDiscovery({ load, initial, ttlMs, failTtlMs = DISCOVERY_FAIL_TTL_MS, now = Date.now }) {
  let current = initial;
  let verifiedAt;
  let failedAt;
  let pending;

  async function refresh(force = false) {
    const ts = now();
    if (!force && verifiedAt !== undefined && ts - verifiedAt < ttlMs) return current;
    if (!force && failedAt !== undefined && ts - failedAt < failTtlMs) {
      const fallback = { ...current };
      fallback[Symbol.for("magpie.fellBack")] = true;
      return fallback;
    }
    if (pending) return pending;
    pending = (async () => {
      try {
        const next = await load();
        if (!next || typeof next !== "object" || Array.isArray(next)) throw new Error("Invalid live model catalog");
        current = next;
        verifiedAt = now();
        failedAt = undefined;
        return current;
      } catch (error) {
        failedAt = now();
        throw error;
      }
    })();
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  }

  return {
    get current() { return current; },
    refresh,
    async forDisplay() {
      try {
        return await refresh();
      } catch {
        const fallback = { ...current };
        fallback[Symbol.for("magpie.fellBack")] = true;
        return fallback;
      }
    },
  };
}

function usageKey(accountId, token) {
  return `${accountId}:${createHash("sha256").update(token).digest("hex").slice(0, 16)}`;
}

const USAGE_SHARED = globalThis[Symbol.for("magpie-cloudflare-workers-ai.usage.v1")] ??= { cache: new Map(), inflight: new Map() };

async function readUsage({ fetchImpl, accountId, token, signal }) {
  let plan = "Workers Free / Paid (confirm in the dashboard)";
  let planIsFree = false;
  try {
    const res = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${accountId}`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: timeoutSignal(15_000, signal),
    });
    if (res.ok) {
      const info = await res.json();
      const planName = info?.result?.plan?.name ?? info?.result?.plan ?? "";
      if (/free/i.test(String(planName))) {
        plan = "Workers Free";
        planIsFree = true;
      } else if (String(planName)) {
        plan = String(planName);
      }
    }
  } catch {
    /* token scope not enough or network issue — keep unknown */
  }
  const nextMidnight = nextUtcMidnight();
  let used = null;
  try {
    const res = await fetchImpl(CF_GRAPHQL_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        query:
          'query { viewer { accounts(filter: {accountTag: "' + accountId +
          '"}) { aiInferenceAdaptiveGroups(limit: 100, filter: {datetimeHour_geq: "' +
          new Date(nextMidnight.getTime() - DAY_MS).toISOString() + '", datetimeHour_lt: "' + nextMidnight.toISOString() +
          '"}) { sum { totalNeurons } } } } }',
      }),
      redirect: "error",
      signal: timeoutSignal(15_000, signal),
    });
    if (res.ok) {
      const info = await res.json();
      const rows = info?.data?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups;
      if (Array.isArray(rows) && !info.errors?.length) {
        if (rows.length === 0) {
          used = 0;
        } else {
          const values = rows.map((r) => numOrNull(r?.sum?.totalNeurons)).filter((v) => v !== null);
          used = values.length ? values.reduce((sum, v) => sum + v, 0) : null;
        }
      }
    }
  } catch {
    /* no Analytics scope, rate limit or network issue — keep unknown */
  }
  return {
    plan,
    windows: [
      {
        name: "Neurons/day (free allowance)",
        span: DAY_S,
        resetsAt: nextMidnight.toISOString(),
        amount: used,
        limit: FREE_ALLOCATION_NEURONS,
        unit: "neurons",
        free: planIsFree,
        ...(used !== null
          ? { used: Math.min(100, (100 * used) / FREE_ALLOCATION_NEURONS), aside: !planIsFree }
          : { display: "≤10,000 Neurons/day; exact usage is on the Cloudflare dashboard (grant Account Analytics → Read to see it here)" }),
      },
    ],
  };
}

async function cachedUsage(args) {
  const key = usageKey(args.accountId, args.token);
  const now = Date.now();
  const hit = USAGE_SHARED.cache.get(key);
  if (hit && now - hit.at < (hit.ok ? USAGE_TTL_MS : USAGE_FAIL_TTL_MS)) return hit.value;
  const existing = USAGE_SHARED.inflight.get(key);
  if (existing) return existing;
  const task = (async () => {
    try {
      const value = await readUsage(args);
      USAGE_SHARED.cache.set(key, { at: Date.now(), ok: true, value });
      return value;
    } catch (error) {
      const value = { plan: "Workers Free / Paid (confirm in the dashboard)", windows: [] };
      USAGE_SHARED.cache.set(key, { at: Date.now(), ok: false, value });
      return value;
    } finally {
      USAGE_SHARED.inflight.delete(key);
    }
  })();
  USAGE_SHARED.inflight.set(key, task);
  return task;
}

export async function CloudflareWorkersAIPlugin(_input, options = {}) {
  const accountId = typeof options.accountId === "string" ? options.accountId.trim() : "";
  const apiKey = typeof options.apiKey === "string" ? options.apiKey.trim() : "";
  const baseTemplate = options.baseTemplate ?? CF_API_BASE_TEMPLATE;
  const fetchImpl = typeof options.fetchImpl === "function" ? options.fetchImpl : (typeof options.fetch === "function" ? options.fetch : globalThis.fetch);
  const discoveryTTL = numOrNull(options.discoveryTTLMs) ?? DEFAULT_DISCOVERY_TTL_MS;
  const upstreamTimeoutMs = numOrNull(options.timeoutMs) ?? UPSTREAM_TIMEOUT_MS;
  const sseIdleTimeoutMs = numOrNull(options.idleTimeoutMs) ?? SSE_IDLE_TIMEOUT_MS;
  const allowUnknownModels = options.allowUnknownModels === true;
  const includeUsage = options.includeUsage !== false;
  const verifyToken = options.verifyToken !== false;

  const baseURL = accountId ? interpolateTemplate(baseTemplate, { CLOUDFLARE_ACCOUNT_ID: accountId }) : baseTemplate;
  checkedURL(baseURL);

  const paidSet = new Set(Object.entries(STATIC_MODEL_DEFS).filter(([, def]) => def.paid).map(([id]) => id));
  const initialModels = staticModels(baseURL);
  const discovery = createDiscovery({
    initial: initialModels,
    ttlMs: discoveryTTL,
    load: async () => {
      const resp = await fetchImpl(MODELS_DEV_URL, { signal: AbortSignal.timeout(15_000), redirect: "error" });
      if (!resp.ok) throw new Error(`models.dev returned HTTP ${resp.status}`);
      return buildModels(await resp.json(), baseURL);
    },
  });

  const unauthenticatedFetch = (status, code, message) => async () => errorResponse(status, code, message, { signIn: status === 401 ? "expired" : "kept" });

  return {
    async config(cfg) {
      cfg.provider ??= {};
      const models = staticModels(baseURL);
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: CHAT_SDK,
        api: baseURL,
        models: Object.fromEntries(
          Object.entries(models).map(([id, m]) => [id, {
            id,
            name: paidName(id, m.name, paidSet),
            api: { id, url: m.api.url, npm: CHAT_SDK },
            free: false,
            limit: m.limit,
            reasoning: m.capabilities.reasoning,
            tool_call: m.capabilities.toolcall,
            toolcall: m.capabilities.toolcall,
            attachment: m.capabilities.attachment,
            capabilities: m.capabilities,
            modalities: {
              input: MODALITIES.filter((k) => m.capabilities.input[k]),
              output: MODALITIES.filter((k) => m.capabilities.output[k]),
            },
            ...(m.cost ? { cost: { input: m.cost.input, output: m.cost.output } } : {}),
            variants: m.variants,
            interleaved: m.capabilities.interleaved,
          }]),
        ),
      };
    },
    auth: {
      provider: PROVIDER,
      maxConcurrency: 8,
      methods: [
        {
          type: "api",
          label: "Cloudflare API Token (requires Workers AI:Edit permission)",
          prompts: [
            {
              type: "password",
              key: "token",
              message: "API Token",
              placeholder: "Cloudflare API token with Workers AI:Edit permission",
              validate: (v) => (v && v.trim() ? undefined : "API Token required"),
            },
            {
              type: "text",
              key: "accountId",
              message: "Account ID (optional if the plugin's accountId option is set)",
              placeholder: "32 hex characters",
              validate: (v) => (!v || isValidAccountId(v) ? undefined : "Account ID must be 32 hex characters"),
            },
          ],
          async authorize(input, inputs) {
            const obj = input && typeof input === "object" && !Array.isArray(input)
              ? input
              : inputs && typeof inputs === "object" && !Array.isArray(inputs)
                ? inputs
                : {};
            const token = ((typeof input === "string" && input.trim()) || obj.token || obj.key || obj.apiKey || "").trim();
            if (!token) return { type: "failed", error: "API Token required" };
            const accountIdInput = typeof obj.accountId === "string" ? obj.accountId.trim() : "";
            if (accountIdInput && !isValidAccountId(accountIdInput)) {
              return { type: "failed", error: "Account ID must be 32 hex characters" };
            }
            const effectiveAccountId = accountIdInput || accountId;
            if (!isValidAccountId(effectiveAccountId)) {
              return { type: "failed", error: "Account ID required: provide the 32-hex Account ID here or set the plugin's accountId option" };
            }
            const signal = inputs && typeof inputs === "object" ? inputs.signal : undefined;
            if (verifyToken) {
              try {
                const res = await fetchImpl(CF_TOKEN_VERIFY_URL, {
                  headers: { authorization: `Bearer ${token}` },
                  redirect: "error",
                  signal: timeoutSignal(10_000, signal),
                });
                if (res.status === 401 || res.status === 403) {
                  return { type: "failed", error: "Cloudflare rejected this API Token (check Workers AI:Edit permission)" };
                }
                if (res.ok) {
                  const payload = await res.json().catch(() => null);
                  if (payload?.success === false || (payload?.result?.status && payload.result.status !== "active")) {
                    return { type: "failed", error: "Cloudflare rejected this API Token (token is not active)" };
                  }
                }
              } catch {
                /* Network trouble must not block sign-in; the first request will surface auth errors. */
              }
            }
            return {
              key: token,
              accountId: `${PROVIDER_NAME} · ${effectiveAccountId.slice(0, 8)}`,
              uid: effectiveAccountId,
              metadata: { accountId: effectiveAccountId },
              type: "success",
            };
          },
        },
      ],
      async loader(getAuth) {
        let auth = null;
        try {
          auth = await getAuth();
        } catch {
          auth = null;
        }
        const token = tokenOf(auth) || apiKey;
        const effectiveAccountId = accountIdOf(auth, accountId);
        if (!token) {
          return { baseURL, apiKey: "", fetch: unauthenticatedFetch(401, "sign_in_required", "Cloudflare Workers AI is not signed in") };
        }
        if (!isValidAccountId(effectiveAccountId)) {
          return { baseURL, apiKey: token, fetch: unauthenticatedFetch(400, "invalid_account_id", "Cloudflare Workers AI needs a 32-char hex Account ID — provide it in the sign-in prompt or the plugin's accountId option") };
        }
        const effectiveBaseURL = interpolateTemplate(baseTemplate, { CLOUDFLARE_ACCOUNT_ID: effectiveAccountId });

        return {
          baseURL: effectiveBaseURL,
          apiKey: token,
          async fetch(input, init) {
            let req;
            try {
              req = new Request(input, init);
            } catch {
              return errorResponse(400, "invalid_request", "Request could not be constructed");
            }
            if (req.signal?.aborted) return errorResponse(499, "request_cancelled", "Request was cancelled");

            const parsed = new URL(req.url);
            let targetURL;
            const m = parsed.pathname.match(/\/accounts\/[^/]*\/ai\/v1(\/.*)?$/);
            if (m) {
              const suffix = m[1] && m[1] !== "/" ? m[1] : "";
              targetURL = effectiveBaseURL.replace(/\/+$/, "") + suffix;
            } else {
              targetURL = effectiveBaseURL.replace(/\/+$/, "") + "/" + parsed.pathname.replace(/^\/+/, "");
            }
            if (parsed.search) targetURL += parsed.search;

            const headers = new Headers(req.headers);
            headers.delete("host");
            headers.delete("connection");
            headers.delete("content-length");
            headers.delete("transfer-encoding");
            headers.delete("authorization");
            headers.set("authorization", `Bearer ${token}`);

            const method = req.method;
            const contentType = headers.get("content-type") ?? "";
            const jsonish = /application\/json|text\/plain/i.test(contentType) || (!contentType && method === "POST");
            let body;
            if (method !== "GET" && method !== "HEAD") {
              if (jsonish) {
                body = await req.text();
                headers.delete("content-encoding");
              } else {
                body = init?.body ?? req.body;
              }
            }

            let parsedBody = null;
            if (body && typeof body === "string") {
              try {
                parsedBody = JSON.parse(body);
              } catch {
                /* non-JSON body: forward as-is */
              }
            }

            const chatPath = /\/chat\/completions\/?$/.test(parsed.pathname);
            if (chatPath && parsedBody && typeof parsedBody === "object" && parsedBody.model) {
              if (!allowUnknownModels) {
                const known = discovery.current;
                if (known && Object.keys(known).length && !Object.hasOwn(known, parsedBody.model)) {
                  return errorResponse(404, "model_unavailable", `Model ${JSON.stringify(parsedBody.model)} is absent from the last known Workers AI catalog`, { signIn: "kept" });
                }
              }
              if (includeUsage && parsedBody.stream === true && parsedBody.stream_options?.include_usage !== true) {
                parsedBody.stream_options = { ...(parsedBody.stream_options ?? {}), include_usage: true };
                body = JSON.stringify(parsedBody);
                if (!headers.get("content-type")) headers.set("content-type", "application/json");
              }
            }

            const embeddingGemma2 =
              effectiveBaseURL.endsWith("/ai/v1") &&
              /\/embeddings\/?$/.test(parsed.pathname) &&
              parsedBody?.model === "@cf/google/embeddinggemma-2";
            if (embeddingGemma2) {
              targetURL = effectiveBaseURL.replace(/\/v1$/, "") + "/run/" + parsedBody.model + parsed.search;
            }

            let resp;
            let timedOut = false;
            try {
              const result = await fetchWithDeadline(fetchImpl, targetURL, {
                method,
                headers,
                body,
                ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
                redirect: "error",
              }, { timeoutMs: upstreamTimeoutMs, signal: req.signal });
              resp = result.resp;
              timedOut = result.timedOut;
            } catch (error) {
              if (error?.timedOut || timedOut) return errorResponse(504, "upstream_timeout", "Cloudflare Workers AI request timed out", { signIn: "kept" });
              if (req.signal?.aborted || error?.name === "AbortError" || error?.code === "ABORT_ERR") {
                return errorResponse(499, "request_cancelled", "Request was cancelled");
              }
              return errorResponse(503, "upstream_unavailable", `Cloudflare Workers AI is unreachable: ${error?.message ?? error}`, { signIn: "kept", retryAfter: 5 });
            }

            if (embeddingGemma2 && resp.ok && isJsonish(resp)) {
              const text = await readBodyLimited(resp, { maxBytes: 10 * 1024 * 1024, timeoutMs: 30_000 });
              let payload = null;
              try {
                payload = JSON.parse(text);
              } catch {
                /* keep original text */
              }
              if (payload?.result !== undefined && payload?.success !== false) {
                return new Response(JSON.stringify(payload.result), { status: resp.status, statusText: resp.statusText, headers: stripBodyHeaders(resp.headers) });
              }
              if (payload?.success === false || payload?.error || (Array.isArray(payload?.errors) && payload.errors.length)) {
                return normalizeErrorResponse(new Response(text, { status: 502, headers: resp.headers }), { status: 502, signIn: "kept" });
              }
              return new Response(text, { status: resp.status, statusText: resp.statusText, headers: stripBodyHeaders(resp.headers) });
            }

            if (resp.status === 429) {
              return normalizeErrorResponse(resp, { status: 429, signIn: "kept" });
            }
            if (resp.status === 401) {
              return normalizeErrorResponse(resp, { status: 401, signIn: "expired", code: "authentication_error" });
            }
            if (resp.status === 403) {
              const text = await readBodyLimited(resp);
              const parsedError = cloudflareErrorOf(text);
              if (parsedError.code === PAID_PLAN_CODE) {
                return normalizeErrorResponse(new Response(text, { status: 404, headers: resp.headers }), { status: 404, signIn: "kept", code: "model_unavailable", message: parsedError.message || "This model requires Workers Paid or prepaid AI Gateway credits" });
              }
              return normalizeErrorResponse(new Response(text, { status: 403, headers: resp.headers }), { status: 403, signIn: "kept" });
            }
            if (resp.status === 410) {
              return normalizeErrorResponse(resp, { status: 404, signIn: "kept", code: "model_deprecated" });
            }
            if (resp.status === 404) {
              return normalizeErrorResponse(resp, { status: 404, signIn: "kept" });
            }
            if (resp.status >= 500) {
              return normalizeErrorResponse(resp, { status: resp.status, signIn: "kept", retryAfter: resp.status === 503 ? 5 : undefined });
            }
            if (resp.status >= 400) {
              return normalizeErrorResponse(resp, { status: resp.status, signIn: "kept" });
            }

            if (isSse(resp)) {
              return wrapSseIdle(resp, sseIdleTimeoutMs, req.signal);
            }
            if (isJsonish(resp)) {
              const text = await readBodyLimited(resp, { maxBytes: 10 * 1024 * 1024, timeoutMs: 30_000 });
              let payload = null;
              try {
                payload = JSON.parse(text);
              } catch {
                /* non-JSON: pass through */
              }
              if (payload?.success === false || payload?.error || (Array.isArray(payload?.errors) && payload.errors.length)) {
                const parsedError = cloudflareErrorOf(text);
                const status = parsedError.code === SPENT_ALLOCATION_CODE || parsedError.code === CAPACITY_CODE ? 429 : 502;
                return normalizeErrorResponse(new Response(text, { status, headers: resp.headers }), { status, signIn: "kept" });
              }
              return new Response(text, { status: resp.status, statusText: resp.statusText, headers: stripBodyHeaders(resp.headers) });
            }
            return resp;
          },
        };
      },
      async usage(getAuth, _provider, { signal } = {}) {
        let auth = null;
        try {
          auth = await getAuth?.();
        } catch {
          auth = null;
        }
        const token = tokenOf(auth) || apiKey;
        const acct = accountIdOf(auth, accountId);
        if (!token || !isValidAccountId(acct)) {
          return { plan: "Workers Free / Paid (confirm in the dashboard)", windows: [] };
        }
        return cachedUsage({ fetchImpl, accountId: acct, token, signal });
      },
    },
    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        if (!auth) return provider.models;
        const models = await discovery.forDisplay();
        const effectiveAccountId = accountIdOf(auth, accountId);
        const effectiveBaseURL = isValidAccountId(effectiveAccountId)
          ? interpolateTemplate(baseTemplate, { CLOUDFLARE_ACCOUNT_ID: effectiveAccountId })
          : baseURL;
        const out = withBaseURL(models, effectiveBaseURL);
        for (const [id, model] of Object.entries(out)) {
          if (paidSet.has(id)) out[id] = { ...model, name: paidName(id, model.name, paidSet) };
        }
        if (models[Symbol.for("magpie.fellBack")] === true) out[Symbol.for("magpie.fellBack")] = true;
        return out;
      },
    },
  };
}
