// Requests, models and usage, against a Stencil Cloud faked in-process.
// Shapes follow oh-my-pi 19.8.2 (wire/stencil-cloud.ts,
// provider-models/stencil.ts, usage/stencil.ts); every token is synthetic.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"

let mod
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  mod = await import("./index.mjs")
})
const real = globalThis.fetch
const offline = async () => { throw new Error("no network in tests") }
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => (globalThis.fetch = offline))

const NOW = 1800000000000
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })
const oauth = (extra = {}) => ({ type: "oauth", access: "acc-1", refresh: "ref-1", expires: NOW + 3600e3, email: "me@example.com", accountId: "me@example.com", ...extra })
const apiKey = { type: "api", key: "sk-omp-synthetic" }

function store(initial) {
  let value = structuredClone(initial)
  const writes = []
  return {
    client: { auth: { set: async ({ body }) => { writes.push(structuredClone(body)); value = structuredClone(body); return {} } } },
    writes, get: async () => structuredClone(value),
  }
}

// cloud is Stencil Cloud: it notes each request, answers by handler
function cloud(handler) {
  const seen = []
  const request = async (input, init = {}) => {
    const url = String(input)
    const headers = new Headers(init.headers)
    const body = init.body ? new TextDecoder().decode(init.body instanceof ArrayBuffer ? init.body : new TextEncoder().encode(String(init.body))) : ""
    const r = { url, method: init.method ?? "GET", headers, body, redirect: init.redirect }
    seen.push(r)
    return handler(r)
  }
  return { seen, request }
}

async function plugin(saved, handler) {
  const s = store(saved)
  const c = cloud(handler)
  const p = await mod.createPlugin({ client: s.client }, { now: () => NOW, request: c.request })
  return { p, s, c, loaded: await p.auth.loader(s.get) }
}

const MODELS = [
  { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 1048576, capabilities: ["streaming", "tools", "reasoning"], listPrice: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 } },
  { id: "anthropic/claude-sonnet-5-5", name: "Claude Sonnet 5.5", contextWindow: 1000000, capabilities: ["streaming", "tools", "reasoning", "vision"], listPrice: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } },
  { id: "openai/gpt-6.3-astra", name: "GPT-6.3 Astra", contextWindow: 1050000, capabilities: ["streaming", "tools", "reasoning", "vision", "audio"] },
  { id: "google/gemini-4-neon", contextWindow: 1048576, capabilities: ["streaming", "vision"] },
  { id: "x/new-model", name: "New", contextWindow: 200000, capabilities: ["streaming"] },
  { id: "jev/ranker", name: "Ranker", capabilities: ["rerank"] },
  { id: "openai/gone", name: "Gone", capabilities: ["streaming"], available: false },
]

test("each family goes on the protocol omp routes it on", () => {
  expect(mod.npmOf("openai/gpt-6-luna")).toBe(mod.RESPONSES)
  expect(mod.npmOf("anthropic/claude-opus-5-5")).toBe(mod.MESSAGES)
  expect(mod.npmOf("google/gemini-4-neon")).toBe(mod.CHAT)
  expect(mod.npmOf("deepseek/deepseek-v4.1-flash")).toBe(mod.CHAT)
  // omp's prefixes are case-sensitive
  expect(mod.npmOf("OpenAI/x")).toBe(mod.CHAT)
})

test("the config seeds omp's models, each on its protocol, and keeps the user's own", async () => {
  const { p } = await plugin(undefined, offline)
  const config = { provider: { "omp-pass": { models: { "mine/x": { name: "Mine" } } } } }
  await p.config(config)
  const c = config.provider["omp-pass"]
  expect(c.npm).toBe(mod.CHAT)
  expect(c.api).toBe("https://cloud.stencil.so/v1")
  expect(c.models["mine/x"]).toEqual({ name: "Mine" })
  expect(c.models["anthropic/claude-opus-5-5"].provider).toEqual({ npm: mod.MESSAGES, api: "https://cloud.stencil.so/v1" })
  expect(c.models["openai/gpt-6-luna"].provider).toEqual({ npm: mod.RESPONSES, api: "https://cloud.stencil.so/v1" })
  expect(c.models["google/gemini-4-neon"].provider).toBeUndefined()
  expect(c.models["anthropic/claude-opus-5-5"].also).toEqual([mod.RESPONSES, mod.CHAT])
  expect(c.models["openai/gpt-6-luna"].also).toEqual([mod.MESSAGES, mod.CHAT])
  expect(c.models["google/gemini-4-neon"].also).toEqual([mod.RESPONSES, mod.MESSAGES])
  expect(c.models["deepseek/deepseek-v4.1-flash"].also).toEqual([mod.RESPONSES, mod.MESSAGES])
  expect(c.models["deepseek/deepseek-v4.1-flash"]).toMatchObject({ limit: { context: 1048576, output: 384000 }, cost: { input: 0.15, output: 0.6, cache_read: 0.003, cache_write: 0 } })
  expect(c.models["openai/gpt-6.3-astra"].modalities.input).toContain("audio")
  expect(Object.keys(c.models).filter((k) => k !== "mine/x")).toHaveLength(14)
})

test("models come from /v1/models: streamed and available only, each on its protocol", async () => {
  const { p, c } = await plugin(oauth(), (r) => json({ data: MODELS }))
  const got = await p.provider.models({ id: "omp-pass", models: { seed: {} } }, { auth: oauth() })
  expect(Object.keys(got).sort()).toEqual(["anthropic/claude-sonnet-5-5", "deepseek/deepseek-v4.1-flash", "google/gemini-4-neon", "openai/gpt-6.3-astra", "x/new-model"])
  expect(c.seen[0].url).toBe("https://cloud.stencil.so/v1/models")
  expect(c.seen[0].headers.get("authorization")).toBe("Bearer acc-1")
  expect(c.seen[0].headers.get("x-stencil-client")).toBe(mod.CLIENT)
  expect(c.seen[0].redirect).toBe("error")
  expect(got["anthropic/claude-sonnet-5-5"].api).toEqual({ id: "anthropic/claude-sonnet-5-5", url: "https://cloud.stencil.so/v1", npm: mod.MESSAGES })
  expect(got["openai/gpt-6.3-astra"].api.npm).toBe(mod.RESPONSES)
  expect(got["deepseek/deepseek-v4.1-flash"].api.npm).toBe(mod.CHAT)
  expect(got["anthropic/claude-sonnet-5-5"].also).toEqual([mod.RESPONSES, mod.CHAT])
  expect(got["openai/gpt-6.3-astra"].also).toEqual([mod.MESSAGES, mod.CHAT])
  expect(got["deepseek/deepseek-v4.1-flash"].also).toEqual([mod.RESPONSES, mod.MESSAGES])
  expect(got["google/gemini-4-neon"].also).toEqual([mod.RESPONSES, mod.MESSAGES])
  expect(got["x/new-model"].also).toEqual([mod.RESPONSES, mod.MESSAGES])
  expect(got["anthropic/claude-sonnet-5-5"].capabilities).toMatchObject({ reasoning: true, toolcall: true, attachment: true, input: { image: true, audio: false } })
  expect(got["openai/gpt-6.3-astra"].capabilities.input.audio).toBe(true)
  expect(got["google/gemini-4-neon"].capabilities).toMatchObject({ reasoning: false, toolcall: false })
  // a known model keeps omp's output budget; an unknown one leaves it to Cloud
  expect(got["deepseek/deepseek-v4.1-flash"].limit).toEqual({ context: 1048576, output: 384000 })
  expect(got["x/new-model"].limit).toEqual({ context: 200000, output: 0 })
  // Cloud's list price, else omp's seed price
  expect(got["anthropic/claude-sonnet-5-5"].cost).toEqual({ input: 2, output: 10, cache: { read: 0.1, write: 2.5 } })
  expect(got["openai/gpt-6.3-astra"].cost).toEqual({ input: 8, output: 40, cache: { read: 0.4, write: 10 } })
  expect(got["google/gemini-4-neon"].name).toBe("Gemini 4 Neon")
})

test("an API key lists models with the key; no sign-in leaves the seed", async () => {
  const { p, c } = await plugin(apiKey, () => json({ data: MODELS.slice(0, 1) }))
  await p.provider.models({ id: "omp-pass", models: {} }, { auth: apiKey })
  const list = c.seen.find((r) => r.url.endsWith("/v1/models"))
  expect(list.headers.get("authorization")).toBe("Bearer sk-omp-synthetic")
  expect(list.headers.get("x-stencil-client")).toBe(mod.CLIENT)
  const seed = { a: {} }
  expect(await p.provider.models({ id: "omp-pass", models: seed }, {})).toBe(seed)
})

test("a failed or malformed list is an error, never an empty list", async () => {
  const bad = await plugin(oauth(), () => json({ error: "nope" }, 503))
  await expect(bad.p.provider.models({ id: "omp-pass" }, { auth: oauth() })).rejects.toThrow(/models_unavailable \(HTTP 503\)/)
  const odd = await plugin(oauth(), () => json({ models: [] }))
  await expect(odd.p.provider.models({ id: "omp-pass" }, { auth: oauth() })).rejects.toThrow(/invalid_models_response/)
})

test("a request carries the bearer, omp's client header and the session, and nothing of the caller's", async () => {
  const { loaded, c } = await plugin(oauth(), () => json({ ok: true }, 200, { "content-encoding": "gzip", "content-length": "9" }))
  expect(loaded.baseURL).toBe("https://cloud.stencil.so/v1")
  const res = await loaded.fetch("https://cloud.stencil.so/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "deepseek/deepseek-v4.1-flash" }),
    headers: { authorization: "Bearer omp-pass", "x-api-key": "leak", cookie: "c=1", "x-magpie-session": "sess-42", "x-magpie-account": "a", "content-type": "application/json" },
  })
  expect(res.status).toBe(200)
  expect(res.headers.get("content-encoding")).toBeNull()
  expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
  const h = c.seen[0].headers
  expect(h.get("authorization")).toBe("Bearer acc-1")
  expect(h.get("x-stencil-client")).toMatch(/^omp\/19\.8\.2 \((darwin|linux|windows|[a-z0-9]+)-[a-z0-9]+\)$/)
  expect(h.get("x-session-id")).toBe("sess-42")
  expect(h.get("x-claude-code-session-id")).toBeNull()
  expect(h.get("x-api-key")).toBeNull()
  expect(h.get("cookie")).toBeNull()
  expect(h.get("x-magpie-session")).toBeNull()
  expect(h.get("x-magpie-account")).toBeNull()
  expect(c.seen[0].body).toBe(JSON.stringify({ model: "deepseek/deepseek-v4.1-flash" }))
  expect(c.seen[0].redirect).toBe("error")
})

test("Messages also names the session as Claude Code does; no session, no header", async () => {
  const { loaded, c } = await plugin(apiKey, () => json({}))
  await loaded.fetch("https://cloud.stencil.so/v1/messages", { method: "POST", body: "{}", headers: { "x-session-id": "s-1", "x-api-key": "sk-omp-synthetic" } })
  expect(c.seen[0].headers.get("authorization")).toBe("Bearer sk-omp-synthetic")
  expect(c.seen[0].headers.get("x-api-key")).toBeNull()
  expect(c.seen[0].headers.get("x-session-id")).toBe("s-1")
  expect(c.seen[0].headers.get("x-claude-code-session-id")).toBe("s-1")
  await loaded.fetch("https://cloud.stencil.so/v1/responses", { method: "POST", body: "{}" })
  expect(c.seen[1].headers.get("x-session-id")).toBeNull()
  expect(c.seen[1].headers.get("x-claude-code-session-id")).toBeNull()
})

test("the bearer goes nowhere but Cloud's inference and list routes", async () => {
  const { loaded, c } = await plugin(oauth(), () => json({}))
  for (const u of ["https://evil.example/v1/chat/completions", "https://cloud.stencil.so/v1/usage/../../admin", "https://cloud.stencil.so/v2/chat/completions",
    "http://cloud.stencil.so/v1/chat/completions", "https://user:pw@cloud.stencil.so/v1/messages", "https://cloud.stencil.so.evil.example/v1/messages"]) {
    await expect(loaded.fetch(u, { method: "POST", body: "{}" })).rejects.toThrow(/refusing_destination/)
  }
  expect(c.seen).toHaveLength(0)
})

// gatewayModelRefusal is magpie's own reading of a refusal
// (internal/gateway/fallback.go unservedWords and quotaWords, routing.go
// creditWords and usedUpWords): a model refusal rests the model, any
// quota or credit word would rest the account.
const unservedWords = /model.{0,80}(not (supported|accessible|available|found|enabled|allowed)|unsupported|does ?n[o']t exist|unknown|invalid)|(no such|unknown|invalid|unsupported) model|model_not_found/i
const quotaWords = /quota|insufficient|balance|credit|billing|out of budget|budget (exceeded|exhausted)|exceeded|rate.?limit|usage.?limit|limit.?reached|hit your .*limit|limit.{0,24}resets|too many requests|overloaded/i
const creditWords = /insufficient.?(balance|credit|fund)|balance|credit|billing|payment|arrear|overdue|suspended/i
const usedUpWords = /quota|usage.?limit|out of budget|budget (exceeded|exhausted)|limit.?reached|hit your .*limit|limit.{0,24}resets|exceeded.*(plan|limit)/i
const refusedWords = /unapproved channel|illegal api invocation/i

test("403 grant_client_restricted reads as the model refused, never the account", async () => {
  // Cloud's answer for a model an sk-omp- key can't reach under the launch
  // grant; its own words name the plan's limits
  const vendor = { error: { code: "grant_client_restricted", message: "This model is limited to the included pool under your plan's launch grant quota for this client." } }
  const { loaded } = await plugin(apiKey, () => json(vendor, 403))
  const res = await loaded.fetch("https://cloud.stencil.so/v1/messages", { method: "POST", body: "{}" })
  expect(res.status).toBe(403)
  const raw = await res.text()
  expect(JSON.parse(raw).error.code).toBe("grant_client_restricted")
  expect(raw).toMatch(unservedWords)
  for (const w of [quotaWords, creditWords, usedUpWords, refusedWords]) expect(raw).not.toMatch(w)
})

test("any other 403 goes through as Cloud sent it", async () => {
  const body = JSON.stringify({ error: { code: "forbidden", message: "account suspended" } })
  const { loaded } = await plugin(apiKey, () => new Response(body, { status: 403, headers: { "content-type": "application/json" } }))
  const res = await loaded.fetch("https://cloud.stencil.so/v1/chat/completions", { method: "POST", body: "{}" })
  expect(res.status).toBe(403)
  expect(await res.text()).toBe(body)
})

test("a 401 renews once and sends again with the new token", async () => {
  const replies = { token: 0 }
  const { loaded, c, s } = await plugin(oauth(), (r) => {
    if (r.url === "https://auth.stencil.so/oauth/token") { replies.token++; return json({ access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 }) }
    return r.headers.get("authorization") === "Bearer acc-1" ? json({ error: "expired" }, 401) : json({ ok: 1 })
  })
  const res = await loaded.fetch("https://cloud.stencil.so/v1/chat/completions", { method: "POST", body: "{\"a\":1}" })
  expect(res.status).toBe(200)
  expect(res.headers.get("x-magpie-sign-in")).toBe("renewed")
  expect(replies.token).toBe(1)
  const sends = c.seen.filter((r) => r.url.endsWith("/chat/completions"))
  expect(sends.map((r) => r.headers.get("authorization"))).toEqual(["Bearer acc-1", "Bearer acc-2"])
  expect(sends[1].body).toBe("{\"a\":1}")
  expect(s.writes.at(-1)).toMatchObject({ type: "oauth", access: "acc-2", refresh: "ref-2", expires: NOW + 3600e3, email: "me@example.com" })
})

const USAGE = {
  plan: { name: "OMP Pass Pro", status: "active", exempt: false },
  windows: {
    rolling5h: { usedFraction: 0.25, resetsAt: 1800003600, state: "ok" },
    weekly7d: { usedFraction: 0.97, resetsAt: 1800300000000, state: "exhausted" },
  },
  resets: { available: 2, redeemable: true, credits: [{ id: "c1", grantedAt: 1799000000, expiresAt: 1801000000, clears: "rolling5h" }, { id: "c2", expiresAt: 1802000000000 }] },
  pollAfter: 60, workspaceId: "ws-1",
}

test("the usage card shows the plan, both windows and the banked resets", async () => {
  const { p, c, s } = await plugin(oauth(), () => json(USAGE))
  const u = await p.auth.usage(s.get, {})
  expect(c.seen[0].url).toBe("https://cloud.stencil.so/v1/usage")
  expect(c.seen[0].headers.get("x-stencil-client")).toBe(mod.CLIENT)
  expect(c.seen[0].headers.get("authorization")).toBe("Bearer acc-1")
  expect(u.plan).toBe("OMP Pass Pro")
  expect(u.user).toBe("me@example.com")
  expect(u.windows).toEqual([
    { name: "5 Hour", used: 25, span: 18000, resetsAt: 1800003600000 },
    { name: "Weekly", used: 100, span: 604800, resetsAt: 1800300000000 },
  ])
  expect(u.resets).toEqual({ count: 2, each: [{ until: 1801000000000 }, { until: 1802000000000 }] })
  expect(u.error).toBeUndefined()
})

test("no plan, or an exempt one, says so", async () => {
  const none = await plugin(apiKey, () => json({ plan: { name: "x", status: "none" }, windows: {}, resets: { available: 0, credits: [], reason: "plan_inactive" } }))
  const u = await none.p.auth.usage(none.s.get, {})
  expect(u.plan).toBe("No plan")
  expect(u.windows).toEqual([])
  expect(u.resets).toBeUndefined()
  const ex = await plugin(apiKey, () => json({ ...USAGE, plan: { name: "Staff", status: "active", exempt: true } }))
  const e = await ex.p.auth.usage(ex.s.get, {})
  expect(e.balance).toBe("Not metered")
  expect(e.windows.every((w) => w.aside)).toBe(true)
})

test("the launch allowance shows beside the windows; a plan past due says so", async () => {
  const { p, s } = await plugin(apiKey, () => json({ ...USAGE, plan: { name: "OMP Pass", status: "past_due", launchGrantActive: true } }))
  const u = await p.auth.usage(s.get, {})
  expect(u.plan).toBe("OMP Pass (past due)")
  expect(u.windows.at(-1)).toEqual({ name: "Launch allowance", used: 0, display: "Active", aside: true })
})

test("a key under the launch allowance lists the included pool only; a browser sign-in lists all", async () => {
  const rows = [{ ...MODELS[0], poolTier: "included" }, { ...MODELS[1], poolTier: "premium" }]
  const handler = (r) => (r.url.endsWith("/v1/usage") ? json({ ...USAGE, plan: { name: "OMP Pass", status: "active", launchGrantActive: true } }) : json({ data: rows }))
  const key = await plugin(apiKey, handler)
  expect(Object.keys(await key.p.provider.models({ id: "omp-pass" }, { auth: apiKey }))).toEqual(["deepseek/deepseek-v4.1-flash"])
  const web = await plugin(oauth(), handler)
  expect(Object.keys(await web.p.provider.models({ id: "omp-pass" }, { auth: oauth() })).sort()).toEqual(["anthropic/claude-sonnet-5-5", "deepseek/deepseek-v4.1-flash"])
  expect(web.c.seen.some((r) => r.url.endsWith("/v1/usage"))).toBe(false)
  // usage unreadable: nothing is held back
  const down = await plugin(apiKey, (r) => (r.url.endsWith("/v1/usage") ? json({}, 500) : json({ data: rows })))
  expect(Object.keys(await down.p.provider.models({ id: "omp-pass" }, { auth: apiKey }))).toHaveLength(2)
})

test("usage asks with the last ETag, and a 304 keeps the last card", async () => {
  let n = 0
  const { p, c, s } = await plugin(apiKey, (r) => (n++ === 0 ? json(USAGE, 200, { etag: "\"v1\"" }) : new Response(null, { status: 304 })))
  const first = await p.auth.usage(s.get, {})
  const second = await p.auth.usage(s.get, {})
  expect(c.seen[0].headers.get("if-none-match")).toBeNull()
  expect(c.seen[1].headers.get("if-none-match")).toBe("\"v1\"")
  expect(second).toEqual(first)
})

test("usage that fails says why, and only a refused sign-in is marked", async () => {
  const down = await plugin(apiKey, () => json({}, 502))
  expect(await down.p.auth.usage(down.s.get, {})).toEqual({ error: "OMP Pass: usage unavailable (HTTP 502).", windows: [] })
  const key = await plugin(apiKey, () => json({}, 401))
  const k = await key.p.auth.usage(key.s.get, {})
  expect(k.signIn).toBeUndefined()
  expect(k.error).toMatch(/API key was refused/)
  // an OAuth 401 renews once; refused again, the sign-in is marked
  const gone = await plugin(oauth(), (r) => (r.url.endsWith("/oauth/token") ? json({ access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 }) : json({}, 401)))
  const g = await gone.p.auth.usage(gone.s.get, {})
  expect(g.signIn).toBe("expired")
  expect(gone.c.seen.filter((r) => r.url.endsWith("/v1/usage")).map((r) => r.headers.get("authorization"))).toEqual(["Bearer acc-1", "Bearer acc-2"])
})

test("the loader offers nothing without a sign-in, and both sign-ins are offered", async () => {
  const { p } = await plugin(undefined, offline)
  expect(await p.auth.loader(async () => undefined)).toEqual({})
  expect(p.auth.methods.map((m) => m.type)).toEqual(["oauth", "api"])
  expect(p.auth.methods[1].placeholder).toBe("sk-omp-…")
  expect(p.auth.provider).toBe("omp-pass")
  expect(p.provider.id).toBe("omp-pass")
})

const hang = (seen) => (input, init = {}) => {
  seen.push({ url: String(input), signal: init.signal })
  return new Promise((resolve, reject) => {
    if (init.signal?.aborted) return reject(init.signal.reason)
    init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true })
  })
}

test("host abort stops in-flight model list and usage requests", async () => {
  const modelSeen = []
  const modelStore = store(apiKey)
  const modelPlugin = await mod.createPlugin({ client: modelStore.client }, { now: () => NOW, request: hang(modelSeen) })
  const modelCtl = new AbortController()
  const listing = modelPlugin.provider.models({ id: "omp-pass" }, { auth: apiKey, signal: modelCtl.signal })
  expect(modelSeen.filter((r) => r.url.endsWith("/v1/models"))).toHaveLength(1)
  expect(modelSeen.filter((r) => r.url.endsWith("/v1/usage"))).toHaveLength(1)
  modelCtl.abort(new Error("host cancelled"))
  await expect(listing).rejects.toThrow("host cancelled")
  expect(modelSeen.every((r) => r.signal?.aborted)).toBe(true)

  const usageSeen = []
  const usageStore = store(apiKey)
  const usagePlugin = await mod.createPlugin({ client: usageStore.client }, { now: () => NOW, request: hang(usageSeen) })
  const usageCtl = new AbortController()
  const card = usagePlugin.auth.usage(usageStore.get, {}, { signal: usageCtl.signal })
  while (!usageSeen.some((r) => r.url.endsWith("/v1/usage"))) await new Promise((r) => setTimeout(r, 0))
  usageCtl.abort(new Error("host cancelled"))
  expect(await card).toEqual({ error: "OMP Pass: usage unavailable.", windows: [] })
  expect(usageSeen.every((r) => r.signal?.aborted)).toBe(true)
})

test("host abort while waiting on the launch grant doesn't return the model list", async () => {
  const seen = []
  const request = (input, init = {}) => {
    seen.push({ url: String(input), signal: init.signal })
    if (String(input).endsWith("/v1/models")) return Promise.resolve(json({ data: MODELS.slice(0, 1) }))
    return new Promise((resolve, reject) => {
      if (init.signal?.aborted) return reject(init.signal.reason)
      init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true })
    })
  }
  const s = store(apiKey)
  const p = await mod.createPlugin({ client: s.client }, { now: () => NOW, request })
  const ctl = new AbortController()
  const listing = p.provider.models({ id: "omp-pass" }, { auth: apiKey, signal: ctl.signal })
  await new Promise((r) => setTimeout(r, 0))
  ctl.abort(new Error("host cancelled"))
  await expect(listing).rejects.toThrow("host cancelled")
})

test("usage stops waiting when host aborts during renewal", async () => {
  const s = store(oauth({ expires: NOW + 60_000 }))
  let release
  const request = (input) => {
    if (String(input).endsWith("/oauth/token"))
      return new Promise((resolve) => { release = () => resolve(json({ access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 })) })
    return Promise.resolve(json(USAGE))
  }
  const p = await mod.createPlugin({ client: s.client }, { now: () => NOW, request })
  const ctl = new AbortController()
  const card = p.auth.usage(s.get, {}, { signal: ctl.signal })
  while (!release) await Promise.resolve()
  ctl.abort(new Error("host cancelled"))
  expect(await card).toEqual({ error: "OMP Pass: usage unavailable.", windows: [] })
  release()
  await new Promise((r) => setTimeout(r, 0))
})

test("usage returns its generic error whatever the host abort reason", async () => {
  const { p, s } = await plugin(apiKey, () => json(USAGE))
  for (const signal of [AbortSignal.abort(null), AbortSignal.abort(Object.assign(new Error("expired"), { signIn: "expired" }))])
    expect(await p.auth.usage(s.get, {}, { signal })).toEqual({ error: "OMP Pass: usage unavailable.", windows: [] })
})

test("the package's entry points export the plugin only", async () => {
  const oc = await import("./opencode.mjs")
  expect(Object.keys(oc)).toEqual(["OmpPassAuthPlugin"])
  expect(typeof oc.OmpPassAuthPlugin).toBe("function")
})

// plugins#2778: right after the 5-hour window rolls over, Cloud answered
// the weekly window as 0% with no reset until the next request, while it
// still had 49% used and six days to go
test("a window Cloud reads as unused before its own reset keeps its last reading", async () => {
  const weekEnds = NOW + 6 * 86400e3
  const before = { ...USAGE, resets: { available: 2, credits: [] }, windows: {
    rolling5h: { usedFraction: 0.3, resetsAt: NOW - 60e3, state: "ok" },
    weekly7d: { usedFraction: 0.49, resetsAt: weekEnds, state: "ok" } } }
  const rolled = { ...before, windows: { rolling5h: { usedFraction: 0, state: "ok" }, weekly7d: { usedFraction: 0, state: "ok" } } }
  const answers = [before, rolled, rolled]
  const { p, s } = await plugin(oauth(), (r) => (r.url.endsWith("/oauth/token")
    ? json({ access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 }) : json(answers.shift())))
  await p.auth.usage(s.get, {})
  const u = await p.auth.usage(s.get, {})
  // the 5-hour window's time passed: it reset; the weekly one's didn't
  expect(u.windows).toEqual([
    { name: "5 Hour", used: 0, span: 18000 },
    { name: "Weekly", used: 49, span: 604800, resetsAt: weekEnds },
  ])
  // held again on the next poll, and not by the token: a renewed one is the same account
  const again = await p.auth.usage(async () => oauth({ access: "acc-9" }), {})
  expect(again.windows[1]).toEqual({ name: "Weekly", used: 49, span: 604800, resetsAt: weekEnds })
})

test("a spent reset, another plan or a passed reset time takes Cloud's 0% as it is", () => {
  const last = { plan: "OMP Pass Pro", resets: { count: 2, each: [] }, windows: [{ name: "Weekly", used: 49, span: 604800, resetsAt: NOW + 3600e3 }] }
  const zero = { plan: "OMP Pass Pro", resets: { count: 2, each: [] }, windows: [{ name: "Weekly", used: 0, span: 604800 }] }
  expect(mod.held(zero, last, NOW).windows[0].used).toBe(49)
  expect(mod.held({ ...zero, resets: { count: 1, each: [] } }, last, NOW)).toEqual({ ...zero, resets: { count: 1, each: [] } })
  const { resets, ...noResets } = zero
  expect(mod.held(noResets, last, NOW)).toEqual(noResets)
  expect(mod.held({ ...zero, plan: "OMP Pass" }, last, NOW).windows[0].used).toBe(0)
  expect(mod.held(zero, last, NOW + 3600e3)).toEqual(zero)
  // a reading with a reset time, or above 0, is Cloud's own
  const dated = { ...zero, windows: [{ name: "Weekly", used: 0, span: 604800, resetsAt: NOW + 7 * 86400e3 }] }
  expect(mod.held(dated, last, NOW)).toEqual(dated)
  const some = { ...zero, windows: [{ name: "Weekly", used: 3, span: 604800 }] }
  expect(mod.held(some, last, NOW)).toEqual(some)
  expect(mod.held(zero, undefined, NOW)).toEqual(zero)
})

test("usage offers use-reset only when magpie supports card actions and a credit is redeemable", async () => {
  const withNext = { ...USAGE, resets: { available: 2, redeemable: 1, nextCreditId: "c2", credits: [{ id: "c1" }, { id: "c2" }] } }
  const { p: plain, s: s1 } = await plugin(oauth(), () => json(withNext))
  expect((await plain.auth.usage(s1.get, {})).actions).toBeUndefined()

  const sc = store(oauth())
  const cc = cloud(() => json(withNext))
  const withActions = await mod.createPlugin({ client: sc.client, magpie: { cardActions: true } }, { now: () => NOW, request: cc.request })
  const u = await withActions.auth.usage(sc.get, {})
  expect(u.actions).toEqual([
    { id: "use-reset", label: "Use a banked reset", confirm: "Uses one of your banked resets now, clearing the 5-hour and weekly windows." },
  ])

  // no redeemable credits -> no action button
  const sc2 = store(oauth())
  const cc2 = cloud(() => json({ ...USAGE, resets: { available: 2, redeemable: 0, credits: [{ id: "c1" }] } }))
  const noRedeem = await mod.createPlugin({ client: sc2.client, magpie: { cardActions: true } }, { now: () => NOW, request: cc2.request })
  expect((await noRedeem.auth.usage(sc2.get, {})).actions).toBeUndefined()
})

test("auth.action consumes the next banked reset with an idempotency key and clears cached usage", async () => {
  let step = 0
  const sc = store(oauth())
  const cc = cloud((r) => {
    if (r.url.endsWith("/v1/usage")) {
      step++
      if (step <= 2) return json({ ...USAGE, resets: { available: 2, redeemable: 1, nextCreditId: "c2", credits: [{ id: "c1" }, { id: "c2" }] } }, 200, { etag: '"e1"' })
      return json({ ...USAGE, windows: { rolling5h: { usedFraction: 0, resetsAt: NOW + 18000e3, state: "ok" }, weekly7d: { usedFraction: 0, resetsAt: NOW + 604800e3, state: "ok" } }, resets: { available: 1, redeemable: 0, credits: [{ id: "c1" }] } })
    }
    if (r.url.endsWith("/v1/usage/resets/consume")) return json({ code: "reset" })
    throw new Error("unexpected " + r.url)
  })
  const p = await mod.createPlugin({ client: sc.client, magpie: { cardActions: true } }, { now: () => NOW, request: cc.request })
  await p.auth.usage(sc.get, {})
  const out = await p.auth.action(sc.get, {}, { id: "use-reset" })
  expect(out.message).toContain("Reset used")

  const consume = cc.seen.find((r) => r.url.endsWith("/v1/usage/resets/consume"))
  expect(consume.method).toBe("POST")
  expect(consume.redirect).toBe("error")
  const payload = JSON.parse(consume.body)
  expect(payload.creditId).toBe("c2")
  expect(payload.redeemRequestId).toMatch(/^[0-9a-f]{32}$/)

  // cache and etag were cleared so the next usage call hits Cloud fresh without If-None-Match
  const after = await p.auth.usage(sc.get, {})
  expect(after.resets).toEqual({ count: 1, each: [{}] })
  expect(cc.seen.at(-1).headers.get("if-none-match")).toBeNull()
})

test("auth.action rejects unknown actions, missing credits, and Cloud refusals cleanly", async () => {
  const { p, s } = await plugin(oauth(), (r) => {
    if (r.url.endsWith("/v1/usage")) return json({ ...USAGE, resets: { available: 1, redeemable: 1, credits: [{ id: "c1" }] } })
    return json({ error: { code: "nothing_to_reset" } }, 409)
  })
  await expect(p.auth.action(s.get, {}, { id: "other" })).rejects.toThrow(/no action/)
  await expect(p.auth.action(s.get, {}, { id: "use-reset" })).rejects.toThrow(/no usage to reset/)

  const { p: empty, s: s2 } = await plugin(oauth(), () => json({ ...USAGE, resets: { available: 1, redeemable: 0, credits: [{ id: "c1" }] } }))
  await expect(empty.auth.action(s2.get, {}, { id: "use-reset" })).rejects.toThrow(/no banked reset/)
})

test("a reset whose answer was lost is sent again under the same key, and a settled one isn't", async () => {
  const answers = [
    () => { throw new TypeError("socket hang up") },
    () => json({ error: { code: "billing_unavailable" } }, 503),
    () => json({ error: "slow down" }, 429),
    () => json({ error: "unauthenticated" }, 401), // the token, then its renewal: the press before stays unsettled
    () => new Response("<html>", { status: 200 }),
    () => json({ code: "reset", cleared: ["5h", "7d"] }),
    () => json({ code: "reset" }),
  ]
  let credit = 0
  const { p, s, c } = await plugin(oauth(), (r) => {
    if (r.url.endsWith("/v1/usage")) return json({ ...USAGE, resets: { available: 9, redeemable: 1, nextCreditId: "c" + credit, credits: [{ id: "c" + credit++ }] } })
    if (r.url.endsWith("/v1/usage/resets/consume")) return answers.shift()()
    throw new Error("unexpected " + r.url)
  })
  const press = () => p.auth.action(s.get, {}, { id: "use-reset" })
  await expect(press()).rejects.toThrow(/couldn't confirm whether the reset was used/)
  await expect(press()).rejects.toThrow(/billing is unavailable/)
  await expect(press()).rejects.toThrow(/HTTP 429/)
  await expect(press()).rejects.toThrow(/OMP Pass/)
  await expect(press()).rejects.toThrow(/couldn't confirm/)
  expect((await press()).message).toContain("Reset used")
  const sent = () => c.seen.filter((r) => r.url.endsWith("/consume")).map((r) => JSON.parse(r.body))
  expect(sent()).toHaveLength(6)
  expect(new Set(sent().map((b) => b.creditId + " " + b.redeemRequestId)).size).toBe(1)
  // answered: the next press picks afresh, under a key of its own
  await press()
  expect(sent().at(-1).creditId).toBe("c1")
  expect(sent().at(-1).redeemRequestId).not.toBe(sent()[0].redeemRequestId)
})

test("an API key, which can't spend a reset, gets no button and sends nothing", async () => {
  const sc = store({ type: "api", key: "sk-omp-synthetic" })
  const cc = cloud(() => json({ ...USAGE, resets: { available: 1, redeemable: 1, credits: [{ id: "c1" }] } }))
  const p = await mod.createPlugin({ client: sc.client, magpie: { cardActions: true } }, { now: () => NOW, request: cc.request })
  const u = await p.auth.usage(sc.get, {})
  expect(u.resets.count).toBe(1)
  expect(u.actions).toBeUndefined()
  const before = cc.seen.length
  await expect(p.auth.action(sc.get, {}, { id: "use-reset" })).rejects.toThrow(/needs the browser sign-in/)
  expect(cc.seen).toHaveLength(before)
})

test("inference Stencil-Limit-* headers refresh cached usage windows without inventing an unread card", async () => {
  const { p, s, loaded } = await plugin(oauth(), (r) => {
    if (r.url.endsWith("/v1/usage")) return json(USAGE, 200, { etag: '"u1"' })
    if (r.url.endsWith("/v1/chat/completions")) {
      return json({ id: "1" }, 200, {
        "stencil-limit-5h-used": "0.625",
        "stencil-limit-5h-reset": String(Math.floor((NOW + 9000e3) / 1000)),
        "stencil-limit-7d-used": "0.5",
      })
    }
    throw new Error("unexpected " + r.url)
  })
  // before first usage read, inference headers do not invent a card
  await loaded.fetch("https://cloud.stencil.so/v1/chat/completions", { method: "POST", body: "{}" })
  // first usage read populates card & etag
  const initial = await p.auth.usage(s.get, {})
  expect(initial.windows[0].used).toBe(25)
  // inference updates cached windows
  await loaded.fetch("https://cloud.stencil.so/v1/chat/completions", { method: "POST", body: "{}" })
  // 304 on next poll keeps the header-updated windows
  const { p: p2, s: s2, loaded: loaded2 } = await plugin(oauth(), (r) => {
    if (r.url.endsWith("/v1/usage")) {
      return r.headers.get("if-none-match") === '"u1"'
        ? new Response(null, { status: 304 })
        : json(USAGE, 200, { etag: '"u1"' })
    }
    return json({ id: "1" }, 200, {
      "stencil-limit-5h-used": "0.625",
      "stencil-limit-5h-reset": String(Math.floor((NOW + 9000e3) / 1000)),
    })
  })
  await p2.auth.usage(s2.get, {})
  await loaded2.fetch("https://cloud.stencil.so/v1/chat/completions", { method: "POST", body: "{}" })
  const polled = await p2.auth.usage(s2.get, {})
  expect(polled.windows[0]).toEqual({ name: "5 Hour", used: 62.5, span: 18000, resetsAt: NOW + 9000e3 })
  expect(polled.windows[1].used).toBe(100)
})
