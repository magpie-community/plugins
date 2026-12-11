import { test } from "bun:test"
import assert from "node:assert/strict"
import {
  normalizeKey, maskKey, visibleAffixes, maskMatches, readBody, scrub, vendorMessage,
} from "./util.mjs"

// Neutral fixtures: the affixes are synthetic and match only the neutral mask.
const KEY = "sk-AAAAabcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZzzzz"
const MASK = "sk-AAAA****************zzzz"
const MGMT = "sk-mgmt-secret-abcdef"
const NAME = "demo-key"
const EXPIRES = 1900000000

test("normalizeKey trims and strips a Bearer prefix", () => {
  assert.equal(normalizeKey("  Bearer sk-abc  "), "sk-abc")
  assert.equal(normalizeKey("tr-abc"), "tr-abc")
  assert.equal(normalizeKey(undefined), "")
})

test("maskMatches splits on the vendor's stars, not assumed lengths", () => {
  assert.equal(maskMatches(KEY, MASK), true)
  assert.equal(maskMatches(KEY, "sk-abcd**********wxyz"), false)
  assert.deepEqual(visibleAffixes(MASK), { prefix: "sk-AAAA", suffix: "zzzz" })
})

test("maskMatches rejects one-sided and whole-key masks", () => {
  // One visible side alone would match almost any key of that shape.
  assert.equal(maskMatches(KEY, "sk-AAAA*"), false)
  assert.equal(maskMatches(KEY, "*zzzz"), false)
  assert.equal(maskMatches(KEY, "*"), false)
  // Visible affixes that cover the whole key prove nothing.
  assert.equal(maskMatches("sk-abc", "sk-*abc"), false)
  // An unmasked row is still an exact match.
  assert.equal(maskMatches(KEY, KEY), true)
})

test("maskKey hides a short key whole", () => {
  assert.equal(maskKey(""), "")
  assert.equal(maskKey("sk-short01"), "…")
  assert.equal(maskKey(KEY), "sk-AAA…zzz")
})

test("readBody reads JSON, parses text, and returns null when there is nothing", async () => {
  assert.equal(await readBody(null), null)
  assert.equal(await readBody(new Response(null, { status: 204 })), null)
  assert.deepEqual(await readBody(new Response('{"a":1}')), { a: 1 })
  assert.equal(await readBody(new Response("not json")), null)
})

test("scrub removes both secrets and caps the message", () => {
  const api = "sk-api-secret-123456"
  const mgmt = "sk-mgmt-secret-abcdef"
  const out = scrub(`bad ${api} and ${mgmt} ${"x".repeat(400)}`, [api, mgmt])
  assert.ok(!out.includes(api))
  assert.ok(!out.includes(mgmt))
  assert.ok(out.length <= 300)
})

test("vendorMessage reads the vendor's error shapes", () => {
  assert.equal(vendorMessage({ error: { message: "no" } }), "no")
  assert.equal(vendorMessage({ message: "bad" }), "bad")
  assert.equal(vendorMessage(null, "fallback"), "fallback")
})

import { costOf, modelsFrom, wireOf } from "./pricing.mjs"

test("costOf uses model_ratio * 2 and completion_ratio", () => {
  const c = costOf({ model_name: "m", model_ratio: 0.3, completion_ratio: 5, cache_ratio: 0.1 }, null)
  assert.equal(c.input, 0.6)
  assert.equal(c.output, 3)
  assert.equal(c.cache.read, 0.06)
})

test("costOf prefers tiered pricing, tolerating a leading quote in the key", () => {
  const pricing = { tiered_pricing: { '"m': {
    input: [{ pricePerUnit: 1 }], output: [{ pricePerUnit: 5 }],
    cache_read: [{ pricePerUnit: 0.05 }], cache_write: [{ pricePerUnit: 1.25 }],
  } } }
  const c = costOf({ model_name: "m" }, pricing)
  assert.deepEqual(c, { input: 1, output: 5, cache: { read: 0.05, write: 1.25 } })
})

test("modelsFrom maps packages, bases and modalities", () => {
  const catalog = { data: [
    { id: "anthropic/claude-x", supported_endpoint_types: ["anthropic"], tags: "Text" },
    { id: "google/gemini-x", supported_endpoint_types: ["gemini"], tags: "Text" },
    { id: "openai/gpt-x", supported_endpoint_types: ["openai-response"], tags: "Text" },
    { id: "deepseek/foo", supported_endpoint_types: ["openai", "openai-response"], tags: "Text" },
    { id: "image/x", supported_endpoint_types: ["image-edit"], tags: "Image" },
    { id: "video/x", supported_endpoint_types: ["video-generation"], tags: "Video" },
    { id: "embed/x", supported_endpoint_types: ["embeddings"], tags: "Embedding" },
    { id: "embed-chat/x", supported_endpoint_types: ["embeddings", "openai"], tags: "Embedding" },
  ] }
  const pricing = { data: [
    { model_name: "anthropic/claude-x", model_ratio: 1, completion_ratio: 1 },
    { model_name: "deepseek/foo", model_ratio: 0, model_price: 0 },
  ] }
  const m = modelsFrom(catalog, pricing)
  assert.equal(m["anthropic/claude-x"].api.npm, "@ai-sdk/anthropic")
  assert.equal(m["anthropic/claude-x"].api.url, "https://api.tokenrouter.com/v1")
  assert.equal(m["google/gemini-x"].api.npm, "@ai-sdk/google")
  assert.equal(m["google/gemini-x"].api.url, "https://api.tokenrouter.com/v1beta")
  assert.equal(m["openai/gpt-x"].api.npm, "@ai-sdk/openai")
  assert.equal(m["deepseek/foo"].api.npm, "@ai-sdk/openai-compatible")
  assert.ok(m["deepseek/foo"].also.includes("@ai-sdk/openai"))
  assert.equal(m["deepseek/foo"].free, true)
  assert.deepEqual(m["image/x"].modalities, { input: ["text", "image"], output: ["image"] })
  assert.equal(m["image/x"].tool_call, false)
  assert.deepEqual(m["video/x"].modalities.output, ["video"])
  assert.deepEqual(m["embed/x"].modalities.output, [])
  // A chat-capable endpoint wins over the embeddings classification.
  assert.deepEqual(m["embed-chat/x"].modalities.output, ["text"])
  assert.equal(m["embed-chat/x"].tool_call, true)
})

test("modelsFrom keeps a __proto__ id as an ordinary model", () => {
  const m = modelsFrom({ data: [{ id: "__proto__", supported_endpoint_types: ["openai"] }] }, null)
  assert.equal(Object.getPrototypeOf(m), null)
  assert.deepEqual(Object.keys(m), ["__proto__"])
  assert.equal(m.__proto__.id, "__proto__")
})

import { walletFrom, walletWindows, fallbackWindows, findKey, UNLIMITED_LIMIT } from "./billing.mjs"

test("walletFrom sums top-up and voucher balances", () => {
  const w = walletFrom({ data: { topUpBalance: 1.5, voucherEfficientAmount: 5, toppedUpSpent: 0.01, voucherSpent: 0 } })
  assert.equal(w.total, 6.5)
  assert.equal(w.topUp, 1.5)
  assert.equal(w.voucher, 5)
})

test("walletWindows marks an unlimited key without inventing a balance", () => {
  const w = walletFrom({ data: { topUpBalance: 20, voucherEfficientAmount: 5 } })
  const wins = walletWindows(w, { unlimited_quota: true })
  assert.equal(wins[0].name, "钱包余额")
  assert.equal(wins[0].balance, 25)
  assert.equal(wins[1].display, "不限额")
  assert.equal(wins[1].aside, true)
})

test("walletWindows shows a limited key's share", () => {
  const w = walletFrom({ data: { topUpBalance: 1 } })
  const wins = walletWindows(w, { unlimited_quota: false, used_quota: 2.5, remain_quota: 7.5 })
  assert.equal(wins[1].name, "当前 Key 额度")
  assert.equal(wins[1].used, 25)
  assert.equal(wins[1].limit, 10)
})

test("fallbackWindows treats 100000000 as unlimited", () => {
  const out = fallbackWindows({ hard_limit_usd: UNLIMITED_LIMIT }, { total_usage: 0 })
  assert.equal(out.windows[0].display, "不限额")
  assert.equal(out.windows[0].balance, undefined)
})

test("fallbackWindows converts usage cents and shows remaining", () => {
  const out = fallbackWindows({ hard_limit_usd: 10, access_until: EXPIRES }, { total_usage: 250 })
  assert.equal(out.windows[0].amount, 2.5)
  assert.equal(out.windows[0].limit, 10)
  assert.equal(out.windows[0].display, "剩余 $7.50")
})

test("findKey matches the masked shapes the vendor returns", () => {
  assert.equal(findKey([{ key: MASK, name: NAME }], KEY).name, NAME)
  // The docs' shorter mask still matches its own key…
  assert.equal(findKey([{ key: "sk-abcd**********wxyz", name: "docs" }], "sk-abcd0123456789wxyz").name, "docs")
  // …but never the synthetic key, whose visible affixes differ.
  assert.equal(findKey([{ key: "sk-abcd**********wxyz" }], KEY), null)
})

import { createPlugin, signedFetch } from "./index.mjs"

function mockFetch(routes) {
  const calls = []
  const fetchImpl = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url
    const parsed = new URL(url)
    const method = init.method ?? (input instanceof Request ? input.method : "GET")
    calls.push({ url, method, headers: new Headers(init.headers ?? input.headers) })
    const hit = routes[method + " " + parsed.pathname + parsed.search]
      ?? routes[method + " " + parsed.pathname]
      ?? routes[parsed.pathname]
      ?? routes["*"]
    if (typeof hit === "function") return hit({ parsed, init })
    return new Response(JSON.stringify(hit?.body ?? {}), {
      status: hit?.status ?? 200,
      headers: { "content-type": "application/json" },
    })
  }
  return { fetchImpl, calls }
}

const CATALOG = { data: [
  { id: "deepseek/foo", supported_endpoint_types: ["openai", "openai-response"], tags: "Text" },
] }
const PRICING = { data: [{ model_name: "deepseek/foo", model_ratio: 0.3, completion_ratio: 5 }] }
// A full page of keys that never match KEY, for the pagination tests.
const FILLER = Array.from({ length: 100 }, (_, i) => ({ key: `sk-filler****************${String(i).padStart(4, "0")}` }))

test("authorize requires an API key and never uses the management key for /v1", async () => {
  const { fetchImpl, calls } = mockFetch({ "GET /v1/models": { body: CATALOG } })
  const hooks = await createPlugin({ fetchImpl })({ magpie: { cardActions: true } })
  const bad = await hooks.auth.methods[0].authorize({ managementKey: MGMT }, {})
  assert.equal(bad.type, "failed")
  const ok = await hooks.auth.methods[0].authorize({ apiKey: KEY }, {})
  assert.equal(ok.type, "success")
  assert.equal(ok.key, KEY)
  assert.ok(calls.every((c) => c.headers.get("authorization") === "Bearer " + KEY))
})

test("authorize accepts a management key, matches the key and stores its name", async () => {
  const { fetchImpl } = mockFetch({
    "GET /v1/models": { body: CATALOG },
    "GET /api/management/self/wallet": { body: { success: true, data: { topUpBalance: 20, voucherEfficientAmount: 5 } } },
    "GET /api/management/api-keys": { body: { success: true, data: { page: 1, total: 1, items: [{ name: NAME, key: MASK, unlimited_quota: true, used_quota: 0.01, remain_quota: 9.99, expired_time: EXPIRES }] } } },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  const r = await hooks.auth.methods[0].authorize({ apiKey: KEY, managementKey: MGMT }, {})
  assert.equal(r.type, "success")
  assert.equal(r.metadata.managementKey, MGMT)
  assert.equal(r.metadata.email, NAME)
  assert.equal(r.metadata.keyExpiresAt, EXPIRES)
})

test("authorize rejects a management key that cannot see the API key", async () => {
  const { fetchImpl } = mockFetch({
    "GET /v1/models": { body: CATALOG },
    "GET /api/management/self/wallet": { body: { success: true, data: {} } },
    "GET /api/management/api-keys": { body: { success: true, data: { page: 1, total: 1, items: [{ name: "other", key: "sk-other**********0000" }] } } },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  const r = await hooks.auth.methods[0].authorize({ apiKey: KEY, managementKey: MGMT }, {})
  assert.equal(r.type, "failed")
  assert.match(r.error, /不属于同一账号|无权查看/)
})

test("authorize paginates the key list and finds a key on page 2", async () => {
  const { fetchImpl, calls } = mockFetch({
    "GET /v1/models": { body: CATALOG },
    "GET /api/management/self/wallet": { body: { success: true, data: { topUpBalance: 20 } } },
    "GET /api/management/api-keys?page=1&page_size=100": { body: { success: true, data: { page: 1, total: 101, items: FILLER } } },
    "GET /api/management/api-keys?page=2&page_size=100": { body: { success: true, data: { page: 2, total: 101, items: [{ name: "page-two", key: MASK, unlimited_quota: true }] } } },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  const r = await hooks.auth.methods[0].authorize({ apiKey: KEY, managementKey: MGMT }, {})
  assert.equal(r.type, "success")
  assert.equal(r.metadata.keyName, "page-two")
  const pages = calls.filter((c) => c.url.includes("/api/management/api-keys")).map((c) => c.url)
  assert.equal(pages.length, 2)
  assert.match(pages[1], /page=2/)
})

test("authorize reports an incomplete key list instead of an account mismatch", async () => {
  const { fetchImpl, calls } = mockFetch({
    "GET /v1/models": { body: CATALOG },
    "GET /api/management/self/wallet": { body: { success: true, data: { topUpBalance: 20 } } },
    "GET /api/management/api-keys": { body: { success: true, data: { page: 1, total: 100000, items: FILLER } } },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  const r = await hooks.auth.methods[0].authorize({ apiKey: KEY, managementKey: MGMT }, {})
  assert.equal(r.type, "failed")
  assert.equal(r.error, "未能读完密钥列表（已检查前 1000 个 Key）")
  assert.equal(calls.filter((c) => c.url.includes("/api/management/api-keys")).length, 10)
})

test("authorize fails on a definitive management 401 but not on a transient 500", async () => {
  const denied = mockFetch({
    "GET /v1/models": { body: CATALOG },
    "GET /api/management/self/wallet": { status: 401, body: { message: "management key is invalid" } },
  })
  const hooksDenied = await createPlugin({ fetchImpl: denied.fetchImpl })({})
  const r1 = await hooksDenied.auth.methods[0].authorize({ apiKey: KEY, managementKey: MGMT }, {})
  assert.equal(r1.type, "failed")

  const flaky = mockFetch({
    "GET /v1/models": { body: CATALOG },
    "GET /api/management/self/wallet": { status: 500, body: {} },
    "GET /api/management/api-keys": { body: { success: true, data: { page: 1, total: 1, items: [{ name: NAME, key: MASK, unlimited_quota: true }] } } },
  })
  const hooksFlaky = await createPlugin({ fetchImpl: flaky.fetchImpl })({})
  const r2 = await hooksFlaky.auth.methods[0].authorize({ apiKey: KEY, managementKey: MGMT }, {})
  assert.equal(r2.type, "success")
  assert.equal(r2.metadata.managementKey, MGMT)
})

test("provider.models uses the API key, maps models, and marks a 401 as expired", async () => {
  const { fetchImpl, calls } = mockFetch({
    "GET /v1/models": { body: CATALOG },
    "GET /api/pricing": { body: PRICING },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  const list = await hooks.provider.models({ models: {} }, { auth: { key: KEY } })
  assert.equal(list["deepseek/foo"].cost.input, 0.6)
  assert.equal(calls.find((c) => c.url.endsWith("/v1/models")).headers.get("authorization"), "Bearer " + KEY)

  const denied = mockFetch({ "GET /v1/models": { status: 401, body: { error: { message: "Unauthorized" } } } })
  const hooksDenied = await createPlugin({ fetchImpl: denied.fetchImpl })({})
  await assert.rejects(
    () => hooksDenied.provider.models({ models: {} }, { auth: { key: KEY } }),
    (e) => e.signIn === "expired",
  )
})

test("provider.models rejects a catalog without a data array", async () => {
  const { fetchImpl } = mockFetch({
    "GET /v1/models": { body: { object: "list" } },
    "GET /api/pricing": { body: PRICING },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  await assert.rejects(
    () => hooks.provider.models({ models: {} }, { auth: { key: KEY } }),
    /模型列表格式异常/,
  )
})

test("provider.models returns the given models when there is no API key", async () => {
  const { fetchImpl, calls } = mockFetch({ "*": { body: {} } })
  const hooks = await createPlugin({ fetchImpl })({})
  const given = { "x/y": { id: "x/y" } }
  assert.equal(await hooks.provider.models({ models: given }, { auth: {} }), given)
  assert.deepEqual(await hooks.provider.models(undefined, {}), {})
  assert.equal(calls.length, 0)
})

test("loader signs every request with Authorization and keeps the SDK headers", async () => {
  const { fetchImpl, calls } = mockFetch({ "*": { body: {} } })
  const hooks = await createPlugin({ fetchImpl })({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: KEY }))
  await loader.fetch("https://api.tokenrouter.com/v1/messages", { method: "POST", headers: { "x-api-key": KEY } })
  const sent = calls[0].headers
  assert.equal(sent.get("authorization"), "Bearer " + KEY)
  assert.equal(sent.get("x-api-key"), KEY)
})

test("signedFetch handles a Request input and keeps a Gemini key header", async () => {
  const { fetchImpl, calls } = mockFetch({ "*": { body: {} } })
  const signed = signedFetch(KEY, fetchImpl)
  const request = new Request("https://api.tokenrouter.com/v1beta/models/x:generateContent", {
    method: "POST",
    headers: { "x-goog-api-key": "gemini-key", "content-type": "application/json" },
    body: "{}",
  })
  await signed(request, { method: "POST" })
  const sent = calls[0]
  assert.equal(sent.method, "POST")
  assert.equal(sent.headers.get("authorization"), "Bearer " + KEY)
  assert.equal(sent.headers.get("x-goog-api-key"), "gemini-key")
})

test("config sets the provider and drops a hand-configured plain key", async () => {
  const { fetchImpl } = mockFetch({})
  const hooks = await createPlugin({ fetchImpl })({})
  const cfg = { provider: { tokenrouter: { key: "sk-old", chat: "https://old" } } }
  await hooks.config(cfg)
  assert.equal(cfg.provider.tokenrouter.name, "TokenRouter")
  assert.equal(cfg.provider.tokenrouter.api, "https://api.tokenrouter.com/v1")
  assert.equal(cfg.provider.tokenrouter.npm, "@ai-sdk/openai-compatible")
  assert.equal(cfg.provider.tokenrouter.website, "https://www.tokenrouter.com")
  assert.equal(cfg.provider.tokenrouter.key, undefined)
})

test("authorize drops an unverified management key when the key list is unavailable", async () => {
  const { fetchImpl } = mockFetch({
    "GET /v1/models": { body: CATALOG },
    "GET /api/management/self/wallet": { body: { success: true, data: { topUpBalance: 20 } } },
    "GET /api/management/api-keys": { status: 500, body: {} },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  const r = await hooks.auth.methods[0].authorize({ apiKey: KEY, managementKey: MGMT }, {})
  assert.equal(r.type, "success")
  assert.equal(r.metadata.managementKey, undefined)
  assert.ok(r.metadata.maskedKey.length > 0)
})

test("usage without a management key falls back to the key card and shows unlimited", async () => {
  const { fetchImpl, calls } = mockFetch({
    "GET /v1/dashboard/billing/subscription": { body: { hard_limit_usd: 100000000, access_until: EXPIRES } },
    "GET /v1/dashboard/billing/usage": { body: { total_usage: 0 } },
  })
  const hooks = await createPlugin({ fetchImpl })({ magpie: { cardActions: true } })
  const out = await hooks.auth.usage(async () => ({ type: "api", key: KEY, metadata: { email: NAME } }))
  assert.equal(out.plan, "TokenRouter Key")
  assert.equal(out.user, NAME)
  assert.equal(out.windows[0].display, "不限额")
  assert.equal(out.until, EXPIRES)
  assert.equal(out.actions[0].id, "console")
  assert.ok(calls.every((c) => c.headers.get("authorization") === "Bearer " + KEY))
})

test("usage without a management key shows a limited key's share", async () => {
  const { fetchImpl } = mockFetch({
    "GET /v1/dashboard/billing/subscription": { body: { hard_limit_usd: 10 } },
    "GET /v1/dashboard/billing/usage": { body: { total_usage: 250 } },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  const out = await hooks.auth.usage(async () => ({ type: "api", key: KEY }))
  assert.equal(out.windows[0].amount, 2.5)
  assert.equal(out.windows[0].limit, 10)
  assert.equal(out.windows[0].display, "剩余 $7.50")
})

test("usage marks a 401 from the fallback billing endpoints as expired", async () => {
  const subscription = mockFetch({
    "GET /v1/dashboard/billing/subscription": { status: 401, body: { message: "invalid key" } },
    "GET /v1/dashboard/billing/usage": { body: { total_usage: 0 } },
  })
  const hooks = await createPlugin({ fetchImpl: subscription.fetchImpl })({})
  const out = await hooks.auth.usage(async () => ({ type: "api", key: KEY }))
  assert.equal(out.signIn, "expired")
  assert.match(out.error, /invalid key/)
  assert.deepEqual(out.windows, [])

  const usage = mockFetch({
    "GET /v1/dashboard/billing/subscription": { body: { hard_limit_usd: 10 } },
    "GET /v1/dashboard/billing/usage": { status: 403, body: {} },
  })
  const hooksUsage = await createPlugin({ fetchImpl: usage.fetchImpl })({})
  const out2 = await hooksUsage.auth.usage(async () => ({ type: "api", key: KEY }))
  assert.equal(out2.signIn, "expired")
  assert.match(out2.error, /403/)
})

test("usage with a management key shows the wallet and key windows", async () => {
  const { fetchImpl } = mockFetch({
    "GET /api/management/self/wallet": { body: { success: true, data: { topUpBalance: 20, voucherEfficientAmount: 5 } } },
    "GET /api/management/api-keys": { body: { success: true, data: { page: 1, total: 1, items: [{ name: NAME, key: MASK, unlimited_quota: true, expired_time: EXPIRES }] } } },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  const out = await hooks.auth.usage(async () => ({ type: "api", key: KEY, metadata: { managementKey: MGMT, email: NAME } }))
  assert.equal(out.plan, "TokenRouter")
  assert.equal(out.windows[0].name, "钱包余额")
  assert.equal(out.windows[0].balance, 25)
  assert.equal(out.windows[1].display, "不限额")
  assert.equal(out.until, EXPIRES)
})

test("usage reports a failed wallet body instead of a zero balance", async () => {
  const { fetchImpl } = mockFetch({
    "GET /api/management/self/wallet": { body: { success: false, message: "wallet is locked" } },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  const out = await hooks.auth.usage(async () => ({ type: "api", key: KEY, metadata: { managementKey: MGMT } }))
  assert.equal(out.plan, "TokenRouter")
  assert.match(out.error, /wallet is locked/)
  assert.deepEqual(out.windows, [])
  assert.equal(out.signIn, "kept")
})

test("usage keeps the sign-in when the management key is refused", async () => {
  const { fetchImpl } = mockFetch({
    "GET /api/management/self/wallet": { status: 401, body: { message: "management key is invalid" } },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  const out = await hooks.auth.usage(async () => ({ type: "api", key: KEY, metadata: { managementKey: MGMT } }))
  assert.equal(out.signIn, "kept")
  assert.match(out.error, /管理密钥/)
  assert.deepEqual(out.windows, [])
})

test("usage without a key labels the card with the key plan", async () => {
  const { fetchImpl, calls } = mockFetch({})
  const hooks = await createPlugin({ fetchImpl })({})
  const out = await hooks.auth.usage(async () => null)
  assert.equal(out.plan, "TokenRouter Key")
  assert.deepEqual(out.windows, [])
  assert.match(out.error, /未登录/)
  assert.equal(calls.length, 0)
})

test("cardActions false adds no actions", async () => {
  const { fetchImpl } = mockFetch({
    "GET /api/management/self/wallet": { body: { success: true, data: { topUpBalance: 20 } } },
    "GET /api/management/api-keys": { body: { success: true, data: { page: 1, total: 1, items: [] } } },
  })
  const hooks = await createPlugin({ fetchImpl })({})
  const out = await hooks.auth.usage(async () => ({ type: "api", key: KEY, metadata: { managementKey: MGMT } }))
  assert.equal(out.plan, "TokenRouter")
  assert.equal(out.windows[0].balance, 20)
  assert.equal(out.actions, undefined)
})

test("action opens the console without a network request", async () => {
  const { fetchImpl, calls } = mockFetch({})
  const hooks = await createPlugin({ fetchImpl })({})
  const out = await hooks.auth.action(async () => ({ type: "api", key: KEY }), { id: "tokenrouter" }, { id: "console" })
  assert.equal(out.url, "https://www.tokenrouter.com/console")
  assert.equal(calls.length, 0)
})

test("action rejects an unknown id", async () => {
  const { fetchImpl, calls } = mockFetch({})
  const hooks = await createPlugin({ fetchImpl })({})
  await assert.rejects(
    () => hooks.auth.action(async () => ({ type: "api", key: KEY }), { id: "tokenrouter" }, { id: "other" }),
    /不支持的操作/,
  )
  assert.equal(calls.length, 0)
})
