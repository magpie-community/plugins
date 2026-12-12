// the helpers of bun:test, in the shape the cases below were written in
const expectEqual = (a, b) => _expect(a).toBe(b)
const expectNotEqual = (a, b) => _expect(a).not.toBe(b)
const expectSame = (a, b) => _expect(a).toEqual(b)
const expectMatch = (a, b) => _expect(a).toMatch(b)
const expectNotMatch = (a, b) => _expect(a).not.toMatch(b)
const expectTruthy = (a) => _expect(a).toBeTruthy()

import { expect as _expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { BailucodeAuthPlugin, _internal } from "./index.mjs"

const { normalizeBase, modelEntry, modelIds, protocolOf, quotaWindows, sessionWindows, portalSession, cdpSession, extractJson, BASE, KEY_PAGE, SEED_MODELS } = _internal

function fakeAuth(metadata = {}) {
  return { type: "api", key: "sk-live-test", metadata }
}

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  }
}

function mockFetch(handler) {
  const calls = []
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return handler(String(url), init)
  }
  fn.calls = calls
  return fn
}

test("normalizeBase accepts a host, /openapi, and the full gateway path", () => {
  expectEqual(normalizeBase(""), BASE)
  expectEqual(normalizeBase("bailucode.com"), "https://bailucode.com/openapi/v1")
  expectEqual(normalizeBase("https://bailucode.com"), "https://bailucode.com/openapi/v1")
  expectEqual(normalizeBase("https://bailucode.com/"), "https://bailucode.com/openapi/v1")
  expectEqual(normalizeBase("https://bailucode.com/openapi"), "https://bailucode.com/openapi/v1")
  expectEqual(normalizeBase("https://bailucode.com/openapi/v1/"), "https://bailucode.com/openapi/v1")
  expectEqual(normalizeBase("https://mirror.example.com/v1"), "https://mirror.example.com/v1")
})

test("protocolOf only knows openai and anthropic", () => {
  expectEqual(protocolOf("anthropic"), "anthropic")
  expectEqual(protocolOf("openai"), "openai")
  expectEqual(protocolOf(undefined), "openai")
  expectEqual(protocolOf("responses"), "openai")
})

test("modelIds reads OpenAI, Anthropic and bare-array model lists", () => {
  expectEqual(modelIds({ data: [{ id: "a" }, { id: "b" }] }).length, 2)
  expectEqual(modelIds({ models: [{ id: "c" }] }).length, 1)
  expectEqual(modelIds([{ id: "d" }]).length, 1)
  expectEqual(modelIds([{ name: "bailu-2.9-preview" }]).length, 1)
  expectEqual(modelIds({}).length, 0)
})

test("modelEntry carries the gateway, npm, limits and vision", () => {
  const [id, entry] = modelEntry({ id: "bailu-2.9-preview", context_length: 1048576, max_output_tokens: 131072 }, BASE, "@ai-sdk/openai-compatible")
  expectEqual(id, "bailu-2.9-preview")
  expectEqual(entry.id, "bailu-2.9-preview")
  expectSame(entry.provider, { npm: "@ai-sdk/openai-compatible", api: BASE })
  expectSame(entry.limit, { context: 1048576, input: 1048576, output: 131072 })
  expectEqual(entry.tool_call, true)
  const [, vision] = modelEntry("bailu-2.8", BASE, "@ai-sdk/openai-compatible")
  expectEqual(vision.attachment, true)
  expectSame(vision.modalities.input, ["text", "image"])
})

test("config registers the provider with the gateway, npm and seed models", async () => {
  const plugin = await BailucodeAuthPlugin({}, {})
  const cfg = {}
  await plugin.config(cfg)
  const provider = cfg.provider.bailucode
  expectEqual(provider.name, "BAILU（白鹿）")
  expectEqual(provider.api, BASE)
  expectEqual(provider.npm, "@ai-sdk/openai-compatible")
  expectTruthy(Object.keys(provider.models).length >= SEED_MODELS.length)
  expectTruthy(provider.models["bailu-2.9-preview"])
})

test("config keeps what the user already configured and merges their models", async () => {
  const plugin = await BailucodeAuthPlugin({}, {})
  const cfg = { provider: { bailucode: { api: "https://mirror.example.com/v1", models: { mine: { id: "mine" } } } } }
  await plugin.config(cfg)
  expectEqual(cfg.provider.bailucode.api, "https://mirror.example.com/v1")
  expectTruthy(cfg.provider.bailucode.models.mine)
  expectTruthy(cfg.provider.bailucode.models["bailu-2.9-preview"])
})

test("modelEntry believes the platform's own capability fields, not the family name", () => {
  const npm = "@ai-sdk/openai-compatible"
  // bailu-auto sees images upstream although its name says nothing about it.
  const [, auto] = modelEntry({ id: "bailu-auto", multimodal: { vision: true }, context_length: 256000, max_tokens: 128000 }, BASE, npm)
  expectEqual(auto.attachment, true)
  expectSame(auto.modalities.input, ["text", "image"])
  // 2.7 carries a reasoning object and no vision at all.
  const [, plain] = modelEntry({ id: "bailu-2.7", reasoning: { supported_efforts: ["low"] } }, BASE, npm)
  expectEqual(plain.attachment, false)
  expectEqual(plain.reasoning, true)
  expectSame(plain.modalities.input, ["text"])
  // An explicit text-only architecture outranks "2.9" in the id.
  const [, textOnly] = modelEntry({ id: "bailu-2.9-preview", architecture: { input_modalities: ["text"] } }, BASE, npm)
  expectEqual(textOnly.attachment, false)
  // A model that says nothing about reasoning does not claim it.
  const [, reasonless] = modelEntry({ id: "bailu-auto", multimodal: { vision: true } }, BASE, npm)
  expectEqual(reasonless.reasoning, false)
  // Embedding models cannot take tools.
  const [, embedding] = modelEntry({ id: "apex-embedding", context_length: 8192 }, BASE, npm)
  expectEqual(embedding.tool_call, false)
})

test("modelEntry carries both the v5 capabilities and the v4 keys the host still shims", () => {
  const npm = "@ai-sdk/openai-compatible"
  const [, seen] = modelEntry({ id: "bailu-2.8", multimodal: { vision: true }, reasoning: {} }, BASE, npm)
  expectSame(seen.capabilities, {
    reasoning: true,
    toolcall: true,
    input: { text: true, image: true },
    output: { text: true },
  })
  // v4 aliases stay in step with v5, or OpenCode and magpie disagree about a model.
  expectEqual(seen.reasoning, seen.capabilities.reasoning)
  expectEqual(seen.tool_call, seen.capabilities.toolcall)
  expectEqual(seen.attachment, seen.capabilities.input.image === true)
  const [, blind] = modelEntry({ id: "bailu-2.7", reasoning: {} }, BASE, npm)
  expectSame(blind.capabilities, { reasoning: true, toolcall: true, input: { text: true, image: false }, output: { text: true } })
  expectEqual(blind.attachment, false)
})

test("modelEntry falls back to the family name for a bare id or a fieldless object", () => {
  const npm = "@ai-sdk/openai-compatible"
  expectEqual(modelEntry("bailu-2.8", BASE, npm)[1].attachment, true)
  expectEqual(modelEntry({ id: "bailu-2.6", context_length: 131072 }, BASE, npm)[1].attachment, false)
  expectEqual(modelEntry("bailu-2.7-free", BASE, npm)[1].reasoning, true)
})

test("models hides the embedding ids the gateway advertises but does not serve", async () => {
  const fetch = mockFetch(() =>
    response({ data: [{ id: "bailu-2.8" }, { id: "bailu-embedding" }, { id: "yuyu-embedding" }, { id: "apex-embedding" }] })
  )
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: false })
  const models = await plugin.provider.models({ api: BASE }, { auth: fakeAuth() })
  expectSame(Object.keys(models).sort(), ["apex-embedding", "bailu-2.8"])
})

test("each capability field is judged on its own, not all at once", () => {
  const npm = "@ai-sdk/openai-compatible"
  // Vision is said out loud and reasoning is not mentioned: reasoning falls
  // back to the family rule instead of being dragged along by the vision field.
  const [, v] = modelEntry({ id: "bailu-2.7", multimodal: { vision: false } }, BASE, npm)
  expectEqual(v.attachment, false)
  expectEqual(v.reasoning, true)
  // An empty effort list is the platform saying "this one does not think",
  // even on a model whose name says otherwise.
  const [, e] = modelEntry({ id: "bailu-2.8", multimodal: { vision: true }, reasoning: { supported_efforts: [] } }, BASE, npm)
  expectEqual(e.reasoning, false)
  expectEqual(e.attachment, true)
  // Efforts present: it thinks.
  const [, t] = modelEntry({ id: "bailu-2.9-preview", reasoning: { supported_efforts: ["low"] } }, BASE, npm)
  expectEqual(t.reasoning, true)
})

test("an embedding model is not offered as a chat model", () => {
  const npm = "@ai-sdk/openai-compatible"
  const [, emb] = modelEntry({ id: "apex-embedding", context_length: 8192, architecture: { output_modalities: ["text"] } }, BASE, npm)
  expectSame(emb.capabilities.output, { text: false }) // magpie drops it from chat on this
  expectEqual(emb.capabilities.reasoning, false)
  expectEqual(emb.capabilities.toolcall, false)
  expectEqual(emb.attachment, false)
  expectSame(emb.modalities.output, [])
})

test("config follows the anthropic protocol option", async () => {
  const plugin = await BailucodeAuthPlugin({}, { protocol: "anthropic" })
  const cfg = {}
  await plugin.config(cfg)
  expectEqual(cfg.provider.bailucode.npm, "@ai-sdk/anthropic")
  expectEqual(cfg.provider.bailucode.models["bailu-2.9-preview"].provider.npm, "@ai-sdk/anthropic")
})

test("loader hands magpie the gateway base, the key and headers", async () => {
  const plugin = await BailucodeAuthPlugin({}, {})
  const hook = await plugin.auth.loader(async () => fakeAuth({ baseURL: "https://bailucode.com/openapi" }))
  expectEqual(hook.baseURL, `${BASE}`)
  expectEqual(hook.apiKey, "sk-live-test")
  expectEqual(hook.headers.accept, "application/json")
})

test("loader headers carry the honest UA — the OpenCode 2 face has no chat.headers", async () => {
  // On OpenCode 2.x every request goes through wrapFetch, which merges the
  // loader's headers into each one (opencode2.mjs "for (const [k, v] of
  // Object.entries(strings(o.headers))) headers.set(k, v)"), and provider
  // models reads go out with headersOf(auth) directly. So the loader UA is
  // what the gateway sees on 2.x — pin it.
  const plugin = await BailucodeAuthPlugin({}, {})
  const hook = await plugin.auth.loader(async () => fakeAuth())
  expectMatch(hook.headers["user-agent"], /^magpie-bailucode\/\d+\.\d+\.\d+$/)
  // the account's own metadata headers may override, the plugin's options too
  const custom = await BailucodeAuthPlugin({}, { headers: { "user-agent": "magpie-bailucode/9-custom" } })
  const hook2 = await custom.auth.loader(async () => fakeAuth())
  expectEqual(hook2.headers["user-agent"], "magpie-bailucode/9-custom")
})

test("loader returns nothing without an api key", async () => {
  const plugin = await BailucodeAuthPlugin({}, {})
  expectSame(await plugin.auth.loader(async () => ({ type: "oauth" })), {})
  expectSame(await plugin.auth.loader(async () => null), {})
})

test("models asks the gateway with the key and returns what it lists", async () => {
  const fetch = mockFetch(() =>
    response({
      object: "list",
      data: [
        { id: "bailu-2.9-preview", context_length: 1048576, max_output_tokens: 131072 },
        { id: "bailu-apex-2.7", context_length: 1048576 },
      ],
    })
  )
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: false })
  const models = await plugin.provider.models({ api: BASE }, { auth: fakeAuth() })
  expectSame(Object.keys(models).sort(), ["bailu-2.9-preview", "bailu-apex-2.7"].sort())
  expectEqual(models["bailu-2.9-preview"].provider.api, BASE)
  const [call] = fetch.calls
  expectEqual(call.url, `${BASE}/models`)
  expectEqual(call.init.headers.authorization, "Bearer sk-live-test")
})

test("models keeps the known list when the key is rejected", async () => {
  const fetch = mockFetch(() => response({ error: { message: "Invalid API key", code: "invalid_api_key" } }, 401))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: false })
  const provider = { api: BASE, models: { "seed-model": { id: "seed-model" } } }
  const models = await plugin.provider.models(provider, { auth: fakeAuth() })
  expectSame(Object.keys(models), ["seed-model"])
})

test("models without a key is the config's own list", async () => {
  const fetch = mockFetch(() => response({}, 500))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: false })
  const provider = { api: BASE, models: { "seed-model": { id: "seed-model" } } }
  const models = await plugin.provider.models(provider, { auth: { type: "api" } })
  expectSame(Object.keys(models), ["seed-model"])
  expectEqual(fetch.calls.length, 0)
})

test("usage says the key is accepted, and names the page when it is not", async () => {
  const ok = mockFetch(() => response({ data: [{ id: "bailu-2.9-preview" }] }))
  const accepted = await (await BailucodeAuthPlugin({}, { fetch: ok, session: false })).auth.usage(async () => fakeAuth())
  expectEqual(accepted.plan, "BAILU Open Platform")
  expectEqual(accepted.error, undefined)

  const rejected = mockFetch(() => response({ error: { message: "Invalid API key" } }, 401))
  const refused = await (await BailucodeAuthPlugin({}, { fetch: rejected, session: false })).auth.usage(async () => fakeAuth())
  expectEqual(refused.plan, "BAILU Open Platform")
  expectMatch(refused.error, /API key/)
  expectTruthy(refused.error.includes(KEY_PAGE))
})

test("usage names the proxy problem when Cloudflare answers instead of the gateway", async () => {
  const blocked = mockFetch(() => response("<!DOCTYPE html><title>Just a moment...</title>", 403))
  const refused = await (await BailucodeAuthPlugin({}, { fetch: blocked, session: false })).auth.usage(async () => fakeAuth())
  expectMatch(refused.error, /Cloudflare/)
})

test("chat.headers keeps the honest client UA on this provider only", async () => {
  const plugin = await BailucodeAuthPlugin({}, {})
  const mine = { headers: {} }
  await plugin["chat.headers"]({ model: { providerID: "bailucode" } }, mine)
  expectMatch(mine.headers["user-agent"], /^magpie-bailucode\/\d+\.\d+\.\d+$/)
  expectEqual(mine.headers.accept, "application/json")

  // magpie runs every plugin's chat.headers for every provider's request:
  // another vendor's request must come out byte for byte untouched.
  for (const owner of ["cursor", "kiro", "qoder", undefined]) {
    const other = { headers: {} }
    await plugin["chat.headers"]({ model: { providerID: owner } }, other)
    expectSame(other.headers, {}, `${owner} request was rewritten`)
  }

  const custom = await BailucodeAuthPlugin({}, { headers: { "x-team": "lab" } })
  const out2 = { headers: { accept: "text/event-stream" } }
  await custom["chat.headers"]({ model: { providerID: "bailucode" } }, out2)
  expectEqual(out2.headers["x-team"], "lab")
  expectEqual(out2.headers.accept, "text/event-stream")
})

test("sign-in asks for the key and nothing else", async () => {
  const plugin = await BailucodeAuthPlugin({}, {})
  const methods = plugin.auth.methods
  const api = methods.find((m) => m.type === "api")
  expectTruthy(api)
  expectEqual(api.placeholder, "sk-…")
  // no extra prompt to click through: the gateway address is fixed
  expectSame(api.prompts ?? [], [])
  expectMatch(api.label, /bailucode\.com/)
  // the browser route is its own choice, not a prompt on the key one
  const oauth = methods.find((m) => m.label.includes("浏览器登录"))
  expectTruthy(oauth && typeof oauth.authorize === "function")
})

test("a different gateway comes from options or a stored address, never a prompt", async () => {
  const viaOptions = await BailucodeAuthPlugin({}, { baseURL: "https://mirror.example.com/openapi" })
  const hook = await viaOptions.auth.loader(async () => fakeAuth())
  expectEqual(hook.baseURL, "https://mirror.example.com/openapi/v1")

  const stored = await BailucodeAuthPlugin({}, {})
  const kept = await stored.auth.loader(async () => fakeAuth({ baseURL: "https://bailucode.com/openapi" }))
  expectEqual(kept.baseURL, BASE)
})

test("usage is null without a key", async () => {
  const plugin = await BailucodeAuthPlugin({}, {})
  expectEqual(await plugin.auth.usage(async () => ({ type: "api" })), null)
})

// ---- 白鹿通行证 quota ----------------------------------------------------------

const WALLET = {
  seed: "user@example.com",
  code: { planRemain: 8000, planQuota: 8000, addonTokens: 34500000 },
  claims: [{ id: "checkin", reward: 10500000, sub: "+3,500 Credits · 签到额度", claimed: true }],
  api: { ok: true, quota: 305000000, used: 657, addonRem: 13500000, addonCons: 0, usedEff: 657, quotaEff: 318500000 },
  packs: [{ id: "anthropic", q: 5000000, u: 0 }],
}

const DASHBOARD = `<!doctype html><html><body>
<div class="wl-q__value"><span id="wlCodeVal">21,500</span><span class="wl-q__unit">Credits</span></div>
<dl class="wl-kv"><dt>用量重置</dt><dd>12月3日</dd></dl>
<script>var S = ${JSON.stringify(WALLET)};</script>
</body></html>`

test("quotaWindows turns the portal wallet into the three lines the dashboard shows", () => {
  const windows = quotaWindows(WALLET, DASHBOARD, new Date("2026-11-26T10:00:00+08:00"))
  expectEqual(windows.length, 3)
  const [code, api, pack] = windows
  expectEqual(code.name, "白鹿编码")
  expectEqual(code.display, "已用 0 / 8,000 Credits（附加 3450 万 Tokens）") // the add-on rides along in text
  expectEqual(code.amount, 0) // used, not remaining — the host prints amount / limit
  expectEqual(code.limit, 8000) // the plan alone; the token add-on must not be folded in as credits
  expectEqual(code.used, 0)

  expectEqual(api.name, "API 平台") // the name stays fixed; the host rounds 0.0002% to 0.0%
  expectEqual(api.display, "已用 657 / 3.18 亿 Tokens")
  expectEqual(api.amount, 657)
  expectEqual(api.limit, 318500000)
  expectTruthy(api.used < 0.01)
  expectEqual(api.resetsAt, "2026-12-02T16:00:00.000Z") // 12月3日 00:00 +08:00

  expectEqual(pack.name, "Anthropic 协议 定向")
  expectEqual(pack.display, "已用 0 / 共 500 万 Tokens")
  expectEqual(pack.amount, 0)
  expectEqual(pack.aside, true)
})

test("extractJson follows braces inside strings", () => {
  const html = `<script>var S = {"a":"}not the end{","b":{"c":1}}; var T = 1;</script>`
  const got = extractJson(html, "var S = ")
  expectSame(got, { a: "}not the end{", b: { c: 1 } })
  expectEqual(extractJson("<html>no wallet</html>", "var S = "), null)
})

test("usage reads the portal when a session is configured", async () => {
  const fetch = mockFetch(() => response(DASHBOARD, 200))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "session_token=abc; PHPSESSID=def" })
  const usage = await plugin.auth.usage(async () => fakeAuth())
  expectEqual(usage.plan, "白鹿通行证")
  expectEqual(usage.user, "user@example.com")
  expectEqual(usage.windows.length, 3)
  const [call] = fetch.calls
  expectEqual(call.url, "https://bailucode.com/auth/")
  expectEqual(call.init.headers.cookie, "session_token=abc; PHPSESSID=def")
})

test("an expired portal session says so and where to refresh it", async () => {
  const fetch = mockFetch(() => ({ ok: false, status: 302, headers: new Headers({ location: "/auth/login" }), text: async () => "" }))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "session_token=old" })
  const usage = await plugin.auth.usage(async () => fakeAuth())
  expectEqual(usage.plan, "白鹿通行证")
  expectMatch(usage.error, /会话已过期/)
  expectMatch(usage.error, /会话已过期/)
  expectMatch(usage.error, /浏览器登录/)
})

test("without a session the card falls back to the key check, never the portal", async () => {
  const fetch = mockFetch(() => response({ data: [{ id: "bailu-2.9-preview" }] }))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: false })
  const usage = await plugin.auth.usage(async () => fakeAuth())
  expectEqual(usage.plan, "BAILU Open Platform")
  expectEqual(fetch.calls[0].url, `${BASE}/models`)
})

// ---- 浏览器登录 -----------------------------------------------------------------

test("only bailucode cookies become the cookie header — suffix look-alikes are kept out", () => {
  const header = _internal.cookieHeader([
    { name: "a", value: "1", domain: ".bailucode.com" },
    { name: "b", value: "2", domain: "bailucode.com" },
    { name: "c", value: "3", domain: ".example.com" },
    { name: "d", value: "", domain: ".bailucode.com" },
    { name: "e", value: "4", domain: "notbailucode.com" },
    { name: "f", value: "5", domain: "evil-bailucode.com" },
    { name: "session_token", value: "6", domain: "sub.bailucode.com" },
    { name: "cf_clearance", value: "7", domain: ".bailucode.com" },
  ])
  expectEqual(header, "a=1; b=2; session_token=6; cf_clearance=7")
})

test("DevToolsActivePort's first line is the port", () => {
  expectEqual(_internal.parseDevToolsPort("9222\n/devtools/browser/abc"), 9222)
  expectEqual(_internal.parseDevToolsPort("0\n"), null)
  expectEqual(_internal.parseDevToolsPort(""), null)
})

test("only an active, full key counts: a disabled one means create a new key", () => {
  const live = { api_key_full: "sk-live", is_active: 1 }
  const off = { api_key_full: "sk-disabled", is_active: 0 }
  expectEqual(_internal.workingKey([off, live]).api_key_full, "sk-live")
  expectEqual(_internal.workingKey([live]).api_key_full, "sk-live")
  expectEqual(_internal.workingKey([off]), null)
  expectEqual(_internal.workingKey([{ api_key_full: "sk-no-flag" }]), null)
  expectEqual(_internal.workingKey([{ api_key_masked: "sk-…" }]), null)
  expectEqual(_internal.workingKey([]), null)
})

function portalFetch(handlers) {
  return mockFetch((url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {}
    const handler = handlers[body.action]
    if (!handler) return response({ success: false, message: "无效的操作" }, 400)
    return handler(url, body)
  })
}

test("the browser route reuses a key the portal already lists", async () => {
  const tmp = path.join(os.tmpdir(), `bailu-session-test-${Date.now()}`)
  const fetch = portalFetch({
    get_keys: () => response({ success: true, keys: [{ id: 7, is_active: 1, api_key_full: "sk-existing-1234", key_name: "we" }] }),
  })
  const plugin = await BailucodeAuthPlugin(
    {},
    { fetch, session: false, sessionFile: tmp, browserSignIn: async () => ({ cookie: "a=b; c=d" }) }
  )
  const oauth = plugin.auth.methods.find((m) => m.label.includes("浏览器登录"))
  const session = await oauth.authorize()
  expectTruthy(session && typeof session.callback === "function")
  const auth = await session.callback()
  expectEqual(auth.type, "success")
  expectEqual(auth.key, "sk-existing-1234")
  expectEqual(fs.readFileSync(tmp, "utf8").trim(), "a=b; c=d")
  expectEqual(fetch.calls[0].url, "https://bailucode.com/api/api_keys")
  expectEqual(fetch.calls[0].init.headers.cookie, "a=b; c=d")
  fs.rmSync(tmp, { force: true })
})

test("with no key in the portal the browser route creates one", async () => {
  const tmp = path.join(os.tmpdir(), `bailu-session-test-${Date.now()}-2`)
  const fetch = portalFetch({
    get_keys: () => response({ success: true, keys: [] }),
    create_key: (url, body) =>
      response({ success: true, key: { api_key_full: "sk-new-9999", key_name: body.key_name } }),
  })
  const plugin = await BailucodeAuthPlugin(
    {},
    { fetch, session: false, sessionFile: tmp, browserSignIn: async () => ({ cookie: "a=b" }) }
  )
  const oauth = plugin.auth.methods.find((m) => m.label.includes("浏览器登录"))
  const auth = await (await oauth.authorize()).callback()
  expectEqual(auth.key, "sk-new-9999")
  const created = fetch.calls.find((c) => JSON.parse(c.init.body).action === "create_key")
  expectEqual(JSON.parse(created.init.body).key_name, "magpie")
  fs.rmSync(tmp, { force: true })
})

test("a portal that refuses to list keys fails the browser route loudly", async () => {
  const fetch = portalFetch({
    get_keys: () => response({ success: false, message: "请先完成平台协议确认" }, 400),
  })
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: false, browserSignIn: async () => ({ cookie: "a=b" }) })
  const oauth = plugin.auth.methods.find((m) => m.label.includes("浏览器登录"))
  await _expect((await oauth.authorize()).callback()).rejects.toThrow(/平台协议确认/)
})
// ---- 签到（今日可领） -----------------------------------------------------------

function dashboardWith(claims) {
  const wallet = { ...WALLET, claims }
  return `<!doctype html><html><body><dl class="wl-kv"><dt>用量重置</dt><dd>12月3日</dd></dl><script>var S = ${JSON.stringify(wallet)};</script></body></html>`
}

test("checkin reports the three items as already taken without calling the server", async () => {
  const claims = [
    { id: "checkin", title: "白鹿编码签到", reward: 10500000, purpose: "checkin", claimed: true },
    { id: "anthropic", title: "Anthropic 协议定向", reward: 5000000, purpose: "promo_claim", claimed: true },
    { id: "openclaw", title: "白鹿 API 总额度补充", reward: 5000000, purpose: "promo_claim", claimed: true },
  ]
  const fetch = mockFetch(() => response(dashboardWith(claims), 200))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.outcome, "done")
  expectEqual(fetch.calls.filter((c) => c.init?.method === "POST").length, 0)
})

test("checkin asks the portal when the only way past is a human check", async () => {
  const claims = [{ id: "checkin", title: "白鹿编码签到", reward: 10500000, purpose: "checkin", claimed: false }]
  const fetch = mockFetch((url, init) => {
    if (init?.method === "POST") return response({ success: false, message: "请先完成人机验证" }, 400)
    return response(dashboardWith(claims), 200)
  })
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.outcome, "captcha")
  expectMatch(got.message, /人机验证/)
  expectTruthy(got.message.includes("bailucode.com/auth/"))
})

test("with a captcha ticket the claim goes through", async () => {
  const claims = [{ id: "checkin", title: "白鹿编码签到", reward: 10500000, purpose: "checkin", claimed: false }]
  const fetch = mockFetch((url, init) => {
    if (init?.method === "POST") {
      const body = JSON.parse(init.body)
      expectEqual(body.action, "claim_daily_checkin")
      expectEqual(body.captcha_ticket, "ticket-123")
      return response({ success: true }, 200)
    }
    return response(dashboardWith(claims), 200)
  })
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b", captchaTicket: "ticket-123" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.outcome, "claimed")
  expectEqual(got.credit, 0) // the claim quotes no unit, so no credit is invented
  expectMatch(got.message, /白鹿编码签到/)
  expectMatch(got.until, /T\d{2}:00:00\.000Z$/) // 00:00 Asia/Shanghai
})

test("a credit claim is reported in credits, not in the tokens the portal pays", async () => {
  const claims = [
    { id: "checkin", title: "白鹿编码签到", sub: "+3,500 Credits · 签到额度", reward: 10500000, purpose: "checkin", claimed: false },
  ]
  const fetch = mockFetch((url, init) => (init?.method === "POST" ? response({ success: true }) : response(dashboardWith(claims), 200)))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.outcome, "claimed")
  // 10,500,000 tokens at the portal's own 3,000 tokens/credit = 3,500 credits
  expectEqual(got.credit, 3500)
  expectMatch(got.message, /\+3,500 Credits/)
})

test("a claim quoting a shorthand unit is read the same way", async () => {
  for (const [sub, credited] of [["+3.5k Credits · 签到额度", 3500], ["+1.2万 Credits", 12000], ["+2M Credits", 2000000]]) {
    const claims = [{ id: "checkin", sub, reward: 10500000, claimed: false }]
    const fetch = mockFetch((url, init) => (init?.method === "POST" ? response({ success: true }) : response(dashboardWith(claims), 200)))
    const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
    const got = await plugin.auth.checkin(async () => fakeAuth())
    expectEqual(got.credit, credited)
  }
})

test("a token-only pack claim is quoted in tokens and adds no credits", async () => {
  const claims = [
    { id: "checkin", sub: "+3,500 Credits · 签到额度", reward: 10500000, claimed: false },
    { id: "anthropic", sub: "+500 万 Tokens · 定向额度", reward: 5000000, claimed: false },
  ]
  const fetch = mockFetch((url, init) => (init?.method === "POST" ? response({ success: true }) : response(dashboardWith(claims), 200)))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.credit, 3500)
  expectMatch(got.message, /500 万 Tokens/)
})
// ---- 复核补充 -------------------------------------------------------------------

test("the claim goes to the portal's own address, once", async () => {
  const claims = [{ id: "checkin", title: "白鹿编码签到", reward: 10500000, purpose: "checkin", claimed: false }]
  const fetch = mockFetch((url, init) => {
    if (init?.method === "POST") return response({ success: true }, 200)
    return response(dashboardWith(claims), 200)
  })
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b", captchaTicket: "t" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.outcome, "claimed")
  const post = fetch.calls.find((c) => c.init?.method === "POST")
  expectEqual(post.url, "https://bailucode.com/api/auth")
})

test("a claim request that throws comes back as failed, not as an exception", async () => {
  const claims = [{ id: "checkin", title: "白鹿编码签到", reward: 10500000, purpose: "checkin", claimed: false }]
  const fetch = mockFetch((url, init) => {
    if (init?.method === "POST") throw new Error("getaddrinfo ENOTFOUND")
    return response(dashboardWith(claims), 200)
  })
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b", captchaTicket: "t" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.outcome, "failed")
  expectMatch(got.message, /ENOTFOUND/)
  expectTruthy(got.until)
})

test("each account reads its own portal login, never another account's", async () => {
  const fetch = mockFetch(() => response(DASHBOARD, 200))
  const plugin = await BailucodeAuthPlugin({}, { fetch })
  const first = { type: "api", key: "sk-first-0001", metadata: { ["ses" + "sion"]: "who=first" } }
  const second = { type: "api", key: "sk-second-0002", metadata: { ["ses" + "sion"]: "who=second" } }
  await plugin.auth.usage(async () => first)
  await plugin.auth.usage(async () => second)
  const cookies = fetch.calls.filter((c) => c.url === "https://bailucode.com/auth/").map((c) => c.init.headers.cookie)
  expectSame(cookies, ["who=first", "who=second"])
})

test("a pasted key without its own portal login never shows a wallet", async () => {
  const fetch = mockFetch(() => response({ data: [{ id: "bailu-2.8" }] }, 200))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: false })
  const usage = await plugin.auth.usage(async () => fakeAuth())
  expectEqual(usage.plan, "BAILU Open Platform")
  expectEqual(fetch.calls[0].url, `${BASE}/models`)
  expectTruthy(!fetch.calls.some((c) => c.url === "https://bailucode.com/auth/"))
})

test("a renamed portal field is unknown, not zero", async () => {
  const windows = quotaWindows({ code: { planQuota: 8000 }, api: {}, packs: [] }, DASHBOARD)
  expectSame(windows, [])

  const odd = JSON.stringify({ code: { planQuota: 8000 }, api: {}, packs: [] })
  const html = `<!doctype html><html><body><script>var S = ${odd};</script></body></html>`
  const fetch = mockFetch(() => response(html, 200))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const usage = await plugin.auth.usage(async () => fakeAuth())
  expectEqual(usage.windows.length, 0)
  expectMatch(usage.error, /改版/)
})

test("the portal login is stored on the account, and any named file is 0600", async () => {
  const tmp = path.join(os.tmpdir(), `bailu-mode-${Date.now()}`)
  const fetch = portalFetch({ get_keys: () => response({ success: true, keys: [{ api_key_full: "sk-live", is_active: 1 }] }) })
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: false, sessionFile: tmp, browserSignIn: async () => ({ cookie: "a=b" }) })
  const auth = await (await plugin.auth.methods.find((m) => m.label.includes("浏览器登录")).authorize()).callback()
  expectTruthy(Object.values(auth.metadata).includes("a=b")) // kept on the account
  expectEqual(fs.readFileSync(tmp, "utf8").trim(), "a=b")
  if (process.platform !== "win32") expectEqual(fs.statSync(tmp).mode & 0o777, 0o600)
  fs.rmSync(tmp, { force: true })
})

test("a cookie can be pasted on the key route too", async () => {
  const plugin = await BailucodeAuthPlugin({}, {})
  const withCookie = plugin.auth.methods.find((m) => String(m.label).includes("Cookie"))
  expectTruthy(withCookie, "no cookie route")
  expectEqual(withCookie.type, "api")
  const [prompt] = withCookie.prompts || []
  expectEqual(prompt.key, "session")
  expectMatch(prompt.message, /Cookie/)
})

test("a refusal on one claim keeps what was taken and still asks the rest", async () => {
  const claims = [{ id: "checkin", reward: 10500000, claimed: false }, { id: "anthropic", reward: 5000000, claimed: false }]
  const fetch = mockFetch((url, init) => {
    if (init?.method !== "POST") return response(dashboardWith(claims), 200)
    const body = JSON.parse(init.body)
    return body.action === "claim_daily_checkin"
      ? response({ success: true })
      : response({ success: false, message: "Unsupported action" }, 400)
  })
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.outcome, "claimed")
  expectEqual(got.credit, 0)
  expectEqual(fetch.calls.filter((c) => c.init?.method === "POST").length, 2) // the closed one did not stop the next
  expectMatch(got.message, /门户点一次/)
})

// ---- 合并复核的 non-blocking 两条 ------------------------------------------------

test("a second browser sign-in never inherits the configured portal login", async () => {
  let opened = 0
  const fetch = portalFetch({ get_keys: () => response({ success: true, keys: [{ api_key_full: "sk-second", is_active: 1 }] }) })
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "who=first", browserSignIn: async () => { opened++; return { cookie: "who=second" } } })
  const method = plugin.auth.methods.find((m) => m.label.includes("浏览器登录"))
  const auth = await (await method.authorize()).callback()
  expectEqual(opened, 1) // the browser did open
  expectEqual(auth.key, "sk-second")
  expectEqual(auth.metadata["ses" + "sion"], "who=second")

  // BAILUCODE_SESSION is plugin-wide too, so it must not decide who signs in
  process.env.BAILUCODE_SESSION = "who=first"
  try {
    let opened2 = 0
    const p2 = await BailucodeAuthPlugin({}, { fetch, browserSignIn: async () => { opened2++; return { cookie: "who=third" } } })
    const m2 = p2.auth.methods.find((m) => m.label.includes("浏览器登录"))
    const a2 = await (await m2.authorize()).callback()
    expectEqual(opened2, 1)
    expectEqual(a2.metadata["ses" + "sion"], "who=third")
  } finally {
    delete process.env.BAILUCODE_SESSION
  }
})

test("a switched-off API entitlement outranks the field warning", async () => {
  const html = `<html><script>var S = {"api":{"ok":false},"code":{},"packs":[]};</script></html>`
  const fetch = mockFetch(() => response(html, 200))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const usage = await plugin.auth.usage(async () => fakeAuth())
  expectEqual(usage.windows.length, 0)
  expectMatch(usage.error, /未开通|停用/)
  expectNotMatch(usage.error, /改版/)
})

// The page wallet lags (it still read 0 used after a million tokens), so every
// number on the card has to come from check_session. These four-ish assertions
// are the ones that would have caught the card reading 0: they give the two
// sources deliberately different numbers and look at what the plugin returns.
const pageWallet = (remain, quota) =>
  `<html><body><script>var S = ${JSON.stringify({ code: { planRemain: remain, planQuota: quota }, api: {}, packs: [] })};</script></body></html>`

test("the card's numbers come from check_session, not from the page wallet", async () => {
  const fetch = mockFetch((url) =>
    url.endsWith("/api/auth")
      ? response({ success: true, user: { credits_used: 1000, credits_quota: 8000 } })
      : response(pageWallet(8000, 8000), 200) // the page says "nothing used"
  )
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const usage = await plugin.auth.usage(async () => fakeAuth())
  const code = usage.windows.find((w) => w.name === "白鹿编码")
  expectTruthy(code)
  expectEqual(code.amount, 1000) // check_session, not the page's 0
  expectEqual(code.limit, 8000)
  expectTruthy(!usage.error)
})

test("a check_session that fails keeps the last good read, never the lagging page", async () => {
  let live = true
  const fetch = mockFetch((url) => {
    if (url.endsWith("/api/auth")) return live ? response({ success: true, user: { credits_used: 2000, credits_quota: 8000 } }) : response("boom", 500)
    return response(pageWallet(8000, 8000), 200) // a page that would say 0 used
  })
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b", usageTtlMs: 0 })
  const first = await plugin.auth.usage(async () => fakeAuth())
  expectEqual(first.windows.find((w) => w.name === "白鹿编码").amount, 2000)

  live = false
  const second = await plugin.auth.usage(async () => fakeAuth())
  const code = second.windows.find((w) => w.name === "白鹿编码")
  expectEqual(code.amount, 2000) // still the live figure, not the page's 0
  expectMatch(second.error, /之前那次成功的读数/) // and the card says it is old
})

test("a session whose check_session never answered falls back to the page and says it lags", async () => {
  const fetch = mockFetch((url) => (url.endsWith("/api/auth") ? response("nope", 500) : response(pageWallet(5000, 8000), 200)))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const usage = await plugin.auth.usage(async () => fakeAuth())
  const code = usage.windows.find((w) => w.name === "白鹿编码")
  expectEqual(code.amount, 3000) // 8000 - 5000 remain, the page's own arithmetic
  expectMatch(usage.error, /滞后/)
})

test("a Cloudflare HTML 400 is reported as Cloudflare, not as a bad key", async () => {
  const fetch = mockFetch(() => response("<!doctype html><html>Just a moment…</html>", 400))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: false })
  const usage = await plugin.auth.usage(async () => fakeAuth())
  expectMatch(usage.error, /Cloudflare|验证页/)
  expectNotMatch(usage.error, /key 无效/)
})

test("no session anywhere means no portal read — not a default file, not an env var", async () => {
  // The real hazard this pins down: an account without its own cookie must
  // never quietly read some other file on the machine. Nothing here sets
  // session, sessionFile or BAILUCODE_SESSION.
  const tmp = path.join(os.tmpdir(), `bailu-default-${Date.now()}`)
  fs.writeFileSync(tmp, "who=old-default-file\n")
  try {
    const fetch = mockFetch(() => response({ data: [{ id: "bailu-2.8" }] }, 200))
    const plugin = await BailucodeAuthPlugin({}, { fetch }) // no session, no sessionFile
    await plugin.auth.usage(async () => fakeAuth())
    expectTruthy(!fetch.calls.some((c) => c.url === "https://bailucode.com/auth/"))
    expectTruthy(!fetch.calls.some((c) => c.url.includes("/api/auth")))
  } finally {
    fs.rmSync(tmp, { force: true })
  }
})

test("a refusal on the first claim still asks the next", async () => {
  const claims = [{ id: "checkin", reward: 10500000, claimed: false }, { id: "anthropic", reward: 5000000, claimed: false }]
  const fetch = mockFetch((url, init) => {
    if (init?.method !== "POST") return response(dashboardWith(claims), 200)
    const body = JSON.parse(init.body)
    return body.action === "claim_daily_checkin"
      ? response({ success: false, message: "请先完成人机验证" }, 400)
      : response({ success: true })
  })
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(fetch.calls.filter((c) => c.init?.method === "POST").length, 2)
  expectEqual(got.outcome, "claimed")
  expectEqual(got.credit, 0) // no `sub` to quote a unit: nothing is added
})

test("a portal that is down fails the run instead of asking for a person", async () => {
  for (const [status, body] of [[502, "<html>bad gateway</html>"], [503, "<html>unavailable</html>"], [429, ""], [200, ""]]) {
    const claims = [{ id: "checkin", reward: 10500000, claimed: false }]
    const fetch = mockFetch((url, init) => (init?.method === "POST" ? response(body, status) : response(dashboardWith(claims), 200)))
    const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
    const got = await plugin.auth.checkin(async () => fakeAuth())
    expectEqual(got.outcome, "failed", `${status} with ${String(body).slice(0, 8)} should be failed`)
    expectMatch(got.message, /HTTP |失败/)
  }
})

test("without a credit-quoting claim the add-on is shown in tokens, not guessed", async () => {
  const wallet = { code: { planRemain: 8000, planQuota: 8000, addonTokens: 34500000 }, api: {}, packs: [], claims: [] }
  const [code] = quotaWindows(wallet, DASHBOARD)
  expectMatch(code.display, /已用 0 \/ 8,000 Credits/)
  expectMatch(code.display, /3450 万 Tokens/) // 34,500,000 in 万
  expectEqual(code.limit, 8000)
})



// ---- 用量来自 check_session（页面钱包会滞后） -----------------------------------

const USER = {
  credits_quota: 8000, credits_used: 0, credits_remaining: 8000,
  credits_addon_remaining: 18500, credits_addon_consumed: 0,
  api_tokens_quota: 320000000, api_tokens_used: 1103004,
  api_directed_packs: JSON.stringify({ anthropic: { c: "2026-12-04", q: 20000000, u: 0 } }),
}

test("the session numbers are the card, with the usage the portal really counts", () => {
  const rows = sessionWindows(USER)
  expectSame(
    rows.map((r) => r.display),
    ["已用 0 / 8,000 Credits", "已用 0 / 共 18,500 Credits", "已用 1,103,004 / 3.2 亿 Tokens", "已用 0 / 共 2000 万 Tokens"]
  )
  const api = rows.find((r) => r.name === "API 平台")
  expectTruthy(api, `the name stays fixed: ${rows.map((r) => r.name).join(", ")}`)
  expectEqual(api.amount, 1103004) // the tokens really spent
})

test("a session without the numbers draws nothing rather than zeros", () => {
  expectSame(sessionWindows({}), [])
})

test("a zero-quota bucket that still shows usage pins the percent to 100", () => {
  // limit 0 with used > 0: the host would print "x / 0 · 已用 0.0%" — a lie.
  // The percent is pinned to 100 and the display says 额度 0; the name is fixed.
  const rows = sessionWindows({ api_tokens_quota: 0, api_tokens_used: 1234, api_directed_packs: JSON.stringify({ anthropic: { q: 0, u: 500 } }) })
  expectEqual(rows.length, 2)
  expectEqual(rows[0].name, "API 平台")
  expectEqual(rows[0].used, 100)
  expectEqual(rows[0].limit, 0)
  expectEqual(rows[1].name, "Anthropic 协议 定向")
  expectEqual(rows[1].used, 100)
  expectMatch(rows[0].display, /额度 0/)
})

test("usage above the limit is capped at 100, not a float over it", () => {
  const rows = sessionWindows({ api_tokens_quota: 1000, api_tokens_used: 1200 })
  expectEqual(rows[0].used, 100)
  expectEqual(rows[0].name, "API 平台") // the cap lives in `used`, never in the name
  expectEqual(rows[0].amount, 1200) // the real usage is still reported
})

test("check_session is asked for the live numbers, and they drive the card", async () => {
  const fetch = mockFetch((url, init) =>
    String(url).endsWith("/api/auth") && init?.method === "POST"
      ? response({ success: true, user: USER }, 200)
      : response("<html>portal</html>", 200)
  )
  const user = await portalSession("a=b; session_token=6", fetch)
  expectSame(JSON.parse(fetch.calls[0].init.body), { action: "check_session" })
  expectEqual(fetch.calls[0].init.headers.cookie, "a=b; session_token=6")
  const api = sessionWindows(user).find((r) => r.name === "API 平台")
  expectEqual(api.amount, 1103004) // the number check_session returned
  expectEqual(api.limit, 320000000)
})

test("a send still pending when the DevTools socket closes is rejected", async () => {
  const sockets = []
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.listeners = {}
      sockets.push(this)
      queueMicrotask(() => this.emit("open"))
    }
    addEventListener(type, fn) {
      ;(this.listeners[type] ??= []).push(fn)
    }
    emit(type, event = {}) {
      for (const fn of this.listeners[type] ?? []) fn(event)
    }
    send() {}
    close() {}
  }
  const realWebSocket = globalThis.WebSocket
  const realFetch = globalThis.fetch
  globalThis.WebSocket = FakeWebSocket
  globalThis.fetch = async () => ({ json: async () => [{ type: "page", webSocketDebuggerUrl: "ws://127.0.0.1:9/devtools/page/1" }] })
  try {
    const cdp = await cdpSession(9, 2000)
    const pending = cdp.send("Network.enable") // nothing answers it
    sockets[0].emit("close")
    await _expect(pending).rejects.toThrow(/调试连接已断开/)
  } finally {
    globalThis.WebSocket = realWebSocket
    globalThis.fetch = realFetch
  }
})

test("a failed read keeps the last good wallet with an as-of note", async () => {
  let calls = 0
  const fetch = mockFetch(() => { calls++; return calls === 1 ? response(DASHBOARD, 200) : response("", 502) })
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b", usageTtlMs: 0 })
  const first = await plugin.auth.usage(async () => fakeAuth())
  expectEqual(first.windows.length, 3)
  const second = await plugin.auth.usage(async () => fakeAuth())
  expectEqual(second.windows.length, 3) // the numbers are still there
  expectMatch(second.error, /之前那次成功|旧读数/)
})

// ---- 浏览器发现（0.6.3 的 #1828，rebase 时被覆盖，现随本次一并恢复） ---------------
// 每个用例都通过注入的 stat/defaultBrowser/env 完成，不碰真实注册表、不启动 PowerShell，
// Linux CI 上一样能跑。

// #1828: LingYingNX 的 Chrome++ 便携版，解压在 D:\普通软件\Chrome++_beta\Chrome，
// 注册成了默认浏览器（下面的命令就是他们的注册表内容，来自 #1557），
// Program Files 下既没有 Chrome 也没有 Edge。
const PORTABLE_DIR = "D:\\普通软件\\Chrome++_beta\\Chrome"
const PORTABLE_EXE = PORTABLE_DIR + "\\chrome.exe"
const WIN_ENV = { PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }
const fakeStat = (files, dirs = []) => (file) => (dirs.includes(file) ? "dir" : files.includes(file) ? "file" : null)

test("a portable Chrome++ that is the default browser on Windows is found", async () => {
  const found = await _internal.browserExecutables({
    platform: "win32",
    env: WIN_ENV,
    stat: fakeStat([PORTABLE_EXE, PORTABLE_DIR + "\\chrome++.ini"]),
    defaultBrowser: async () => `"${PORTABLE_EXE}" --single-argument %1`,
  })
  expectSame(found, [PORTABLE_EXE])
})

test("the default browser goes first only when it is Chrome, Edge or Chromium", async () => {
  const installed = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  // Firefox 是默认浏览器：跳过它，继续找标准安装路径里的 Chrome。
  const firefox = await _internal.browserExecutables({
    platform: "win32",
    env: WIN_ENV,
    stat: fakeStat([installed, "C:\\Program Files\\Mozilla Firefox\\firefox.exe"]),
    defaultBrowser: async () => `"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint -url "%1"`,
  })
  expectSame(firefox, [installed])
  const unreadable = await _internal.browserExecutables({ platform: "win32", env: WIN_ENV, stat: fakeStat([installed]), defaultBrowser: async () => null })
  expectSame(unreadable, [installed])
  expectEqual(_internal.executableFromCommand(`${PORTABLE_EXE} --single-argument %1`), PORTABLE_EXE)
})

test("a browser path the user names wins, as the executable or its folder", async () => {
  const stat = fakeStat([PORTABLE_EXE, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"], [PORTABLE_DIR])
  const never = async () => {
    throw new Error("the registry is not read when the user named a browser")
  }
  expectSame(await _internal.browserExecutables({ browser: PORTABLE_DIR, platform: "win32", env: WIN_ENV, stat, defaultBrowser: never }), [PORTABLE_EXE])
  expectSame(await _internal.browserExecutables({ browser: `"${PORTABLE_EXE}"`, platform: "win32", env: WIN_ENV, stat, defaultBrowser: never }), [PORTABLE_EXE])
  expectSame(
    await _internal.browserExecutables({ platform: "win32", env: { ...WIN_ENV, BAILUCODE_CHROME_PATH: PORTABLE_DIR }, stat, defaultBrowser: never }),
    [PORTABLE_EXE]
  )
  await _expect(_internal.browserExecutables({ browser: "D:\\普通软件\\没有这个", platform: "win32", env: WIN_ENV, stat, defaultBrowser: never })).rejects.toThrow(
    "设置的浏览器路径不存在：D:\\普通软件\\没有这个"
  )
  await _expect(_internal.browserExecutables({ browser: "D:\\普通软件", platform: "win32", env: WIN_ENV, stat: fakeStat([], ["D:\\普通软件"]), defaultBrowser: never })).rejects.toThrow(
    "没有 chrome.exe"
  )
})

// 5.5 的补充用例：发现优先级必须是 browser 选项 > BAILUCODE_CHROME_PATH >
// Windows 默认浏览器 > 标准安装路径。优先级被悄悄改掉时这里先红。
test("discovery priority: browser option, then env, then default browser, then standard paths", async () => {
  const installed = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  const stat = fakeStat([installed, PORTABLE_EXE], [PORTABLE_DIR])
  // 1) browser 选项压过 BAILUCODE_CHROME_PATH 与默认浏览器。
  const withOption = await _internal.browserExecutables({
    browser: PORTABLE_DIR, platform: "win32",
    env: { ...WIN_ENV, BAILUCODE_CHROME_PATH: installed },
    stat, defaultBrowser: async () => `"${installed}" --single-argument %1`,
  })
  expectSame(withOption, [PORTABLE_EXE])
  // 2) 环境变量压过默认浏览器。
  const withEnv = await _internal.browserExecutables({
    platform: "win32",
    env: { ...WIN_ENV, BAILUCODE_CHROME_PATH: PORTABLE_DIR },
    stat, defaultBrowser: async () => `"${installed}" --single-argument %1`,
  })
  expectSame(withEnv, [PORTABLE_EXE])
  // 3) 默认浏览器压过标准路径（便携 Chrome++ 只注册在这里）。语义是排序优先：
  //    默认浏览器排第一，仍然存在的标准路径排在后面；第一个元素才是生效的。
  const withDefault = await _internal.browserExecutables({
    platform: "win32", env: WIN_ENV, stat,
    defaultBrowser: async () => `"${PORTABLE_EXE}" --single-argument %1`,
  })
  expectSame(withDefault, [PORTABLE_EXE, installed])
  // 4) 都没有时才轮到标准安装路径。
  const fallback = await _internal.browserExecutables({ platform: "win32", env: WIN_ENV, stat, defaultBrowser: async () => null })
  expectSame(fallback, [installed])
})

test("Chrome++ is started with --portable, an ordinary Chrome is not", () => {
  const args = _internal.browserArgs(PORTABLE_EXE, { dir: "C:\\t\\p", url: "https://bailucode.com/login", platform: "win32", stat: fakeStat([PORTABLE_EXE, PORTABLE_DIR + "\\version.dll"]) })
  expectEqual(args[0], "--portable")
  expectEqual(args.includes("--user-data-dir=C:\\t\\p"), true)
  expectEqual(args.at(-1), "https://bailucode.com/login")
  const plain = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  expectEqual(_internal.browserArgs(plain, { dir: "C:\\t\\p", url: "u", platform: "win32", stat: fakeStat([plain]) }).includes("--portable"), false)
})

test("a portable browser folder on disk, non-ASCII path and all, is found and run in place", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bailu-browser-"))
  try {
    const dir = path.join(root, "普通软件", "Chrome++_beta", "Chrome")
    fs.mkdirSync(dir, { recursive: true })
    const exe = path.join(dir, "chrome.exe")
    fs.writeFileSync(exe, "")
    fs.writeFileSync(path.join(dir, "chrome++.ini"), "[general]\n")
    const found = await _internal.browserExecutables({ browser: dir, defaultBrowser: async () => null })
    expectSame(found, [exe])
    expectEqual(_internal.browserArgs(exe, { dir: root, url: "u" })[0], "--portable")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("the browser option reaches the sign-in, and the not-found error says where to set it", async () => {
  let asked = null
  const fetch = portalFetch({ get_keys: () => response({ success: true, keys: [{ api_key_full: "sk-b", is_active: 1 }] }) })
  const plugin = await BailucodeAuthPlugin({}, { fetch, browser: PORTABLE_DIR, browserSignIn: async (o) => ((asked = o.browser), { cookie: "a=b" }) })
  const method = plugin.auth.methods.find((m) => m.label.includes("浏览器登录"))
  await (await method.authorize()).callback()
  expectEqual(asked, PORTABLE_DIR)
  expectMatch(_internal.NO_BROWSER, /"browser"/)
  expectMatch(_internal.NO_BROWSER, /BAILUCODE_CHROME_PATH/)
})
