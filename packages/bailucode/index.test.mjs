// the helpers of bun:test, in the shape the cases below were written in
const expectEqual = (a, b) => _expect(a).toBe(b)
const expectNotEqual = (a, b) => _expect(a).not.toBe(b)
const expectSame = (a, b) => _expect(a).toEqual(b)
const expectMatch = (a, b) => _expect(a).toMatch(b)
const expectNotMatch = (a, b) => _expect(a).not.toMatch(b)
const expectTruthy = (a) => _expect(a).toBeTruthy()

import { expect as _expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { browserArgs, windowsBrowserPath } from "./browser-runtime.mjs"
import { BailucodeAuthPlugin, _internal } from "./index.mjs"

const { normalizeBase, modelEntry, modelIds, protocolOf, quotaWindows, extractJson, BASE, KEY_PAGE, SEED_MODELS } = _internal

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
  expectSame(entry.limit, { context: 1048576, output: 131072 })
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
  code: { planRemain: 8000, planQuota: 8000, addonTokens: 13500000 },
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
  expectEqual(code.display, "21,500 Credits") // 8,000 plan + 13,500 add-on
  expectEqual(code.limit, 21500)
  expectEqual(code.used, 0)

  expectEqual(api.name, "API 平台")
  expectEqual(api.display, "657 / 3.18 亿 Tokens")
  expectEqual(api.limit, 318500000)
  expectTruthy(api.used < 0.01)
  expectEqual(api.resetsAt, "2026-12-02T16:00:00.000Z") // 12月3日 00:00 +08:00

  expectEqual(pack.name, "Anthropic 协议 定向")
  expectEqual(pack.display, "剩 500 万 / 共 500 万 Tokens")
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

test("only bailucode cookies become the cookie header", () => {
  const header = _internal.cookieHeader([
    { name: "a", value: "1", domain: ".bailucode.com" },
    { name: "b", value: "2", domain: "bailucode.com" },
    { name: "c", value: "3", domain: ".example.com" },
    { name: "d", value: "", domain: ".bailucode.com" },
    { name: "e", value: "3", domain: "notbailucode.com" },
  ])
  expectEqual(header, "a=1; b=2")
})

test.skipIf(!process.env.BROWSER_TEST)("a second login cannot take over the active browser's portal session", async () => {
  const { browserCandidates, openBrowser } = await import("./browser-runtime.mjs")
  const browser = process.env.BROWSER_TEST === "1" ? browserCandidates()[0] : process.env.BROWSER_TEST
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "bailu-login-"))
  const handle = await openBrowser({ browser, profile, headless: true, args: process.platform === "darwin" ? ["--use-mock-keychain"] : [] })
  try {
    await handle.send("Storage.setCookies", { cookies: [
      { url: "https://bailucode.com/", name: "session", value: "portal", httpOnly: true },
      { url: "https://notbailucode.com/", name: "session", value: "unrelated", httpOnly: true },
    ] })
    await _expect(_internal.browserSignIn({ log: () => {}, profileDir: profile, browser, url: "about:blank" })).rejects.toMatchObject({ code: "profile_busy" })
    expectEqual(_internal.cookieHeader(await handle.cookies()), "session=portal")
  } finally {
    await handle.close()
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}, 30000)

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

test("checkin calls a portal that offers nothing today done, not failed", async () => {
  // The portal answered with a claims list of zero: nothing to claim today.
  // That is a healthy account with no promo, so it must not read as a
  // failure the host keeps retrying.
  const fetch = mockFetch(() => response(dashboardWith([]), 200))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.outcome, "done")
  expectMatch(got.message, /没有可领取/)
  expectMatch(got.until, /T\d{2}:00:00\.000Z$/) // 00:00 Asia/Shanghai
  expectEqual(fetch.calls.filter((c) => c.init?.method === "POST").length, 0)
})

test("checkin still fails when the wallet's claims is no list", async () => {
  // A wallet whose claims is missing or null means the page changed shape,
  // which is worth a look: not the same as the portal offering nothing.
  for (const claims of [undefined, null]) {
    const html = `<!doctype html><html><body><script>var S = ${JSON.stringify({ ...WALLET, claims })};</script></body></html>`
    const fetch = mockFetch(() => response(html, 200))
    const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
    const got = await plugin.auth.checkin(async () => fakeAuth())
    expectEqual(got.outcome, "failed")
  }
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
  expectEqual(got.credit, 10500000)
  expectMatch(got.message, /白鹿编码签到/)
  expectMatch(got.until, /T\d{2}:00:00\.000Z$/) // 00:00 Asia/Shanghai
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
  expectEqual(got.credit, 10500000)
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

test("a file in the old default locations is not read on its own", async () => {
  const tmp = path.join(os.tmpdir(), `bailu-default-${Date.now()}`)
  fs.writeFileSync(tmp, "who=old-default-file\n")
  const candidates = _internal.SESSION_CANDIDATES
  candidates.unshift(tmp)
  try {
    const fetch = mockFetch(() => response({ data: [{ id: "bailu-2.8" }] }, 200))
    const plugin = await BailucodeAuthPlugin({}, { fetch }) // no explicit session, no sessionFile
    await plugin.auth.usage(async () => fakeAuth())
    expectTruthy(!fetch.calls.some((c) => c.url === "https://bailucode.com/auth/"))
  } finally {
    candidates.shift()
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
  expectEqual(got.credit, 5000000)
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

// plugins#2342: 失败时正文说了什么要上卡，不是只剩 HTTP 状态；页面标签不进
// 消息，Bearer 值打码。
test("a failed claim says the portal's own words, not just the status", async () => {
  const claims = [{ id: "checkin", reward: 10500000, claimed: false }]
  const fetch = mockFetch((url, init) => init?.method === "POST"
    ? response("<html><body><h1>502 Bad Gateway</h1><p>上游网关不可用 Bearer plainvalue</p></body></html>", 502)
    : response(dashboardWith(claims), 200))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.outcome, "failed")
  expectMatch(got.message, /HTTP 502/)
  expectMatch(got.message, /上游网关不可用/)
  expectMatch(got.message, /Bearer …/)
  expectNotMatch(got.message, /plainvalue/)
  expectNotMatch(got.message, /<[a-z\/]/)
})

test("a portal error page says what it said, not just the status", async () => {
  const fetch = mockFetch(() => response("<html><head><title>502 Bad Gateway</title></head><body><h1>上游网关不可用</h1></body></html>", 502))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "a=b" })
  const value = await plugin.auth.usage(async () => fakeAuth())
  expectEqual(value.plan, "白鹿通行证")
  expectMatch(value.error, /门户返回 HTTP 502/)
  expectMatch(value.error, /上游网关不可用/)
})

// plugins#2342: JSON 正文取它的 message；会话自己的 cookie 值、回复里不是会话值
// 的 JWT 都打码；不是 JSON 的长正文在 200 字处截断。
test("a failed claim keeps a JSON message with the session's values and a JWT masked", async () => {
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJhYmMifQ", "c2lnbmF0dXJl"].join(".")
  const claims = [{ id: "checkin", reward: 10500000, claimed: false }]
  const fetch = mockFetch((url, init) => init?.method === "POST"
    ? response(JSON.stringify({ message: `限流 sid=abcdefgh12345 csrf=zzzzzzzz9999 ${jwt}` }), 429)
    : response(dashboardWith(claims), 200))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "sid=abcdefgh12345; csrf=zzzzzzzz9999" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.outcome, "failed")
  expectMatch(got.message, /HTTP 429/)
  expectMatch(got.message, /sid=… csrf=… …/)
  expectNotMatch(got.message, /abcdefgh12345/)
  expectNotMatch(got.message, /zzzzzzzz9999/)
  expectNotMatch(got.message, /eyJzdWIiOiJhYmMifQ/)
})

test("a long reply is cut at 200 characters", async () => {
  const claims = [{ id: "checkin", reward: 10500000, claimed: false }]
  const fetch = mockFetch((url, init) => init?.method === "POST"
    ? response("y".repeat(500), 503)
    : response(dashboardWith(claims), 200))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "sid=abcdefgh12345" })
  const got = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(got.outcome, "failed")
  expectMatch(got.message, /HTTP 503：y{200}…/)
  expectNotMatch(got.message, /y{201}/)
})

// #1828: LingYingNX's Chrome++ portable, unpacked at D:\普通软件\Chrome++_beta\Chrome
// and registered as the default browser (the command below is their registry's,
// from #1557), with no Chrome or Edge under Program Files.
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
  const firefox = await _internal.browserExecutables({
    platform: "win32",
    env: WIN_ENV,
    stat: fakeStat([installed, "C:\\Program Files\\Mozilla Firefox\\firefox.exe"]),
    defaultBrowser: async () => `"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint -url "%1"`,
  })
  expectSame(firefox, [installed])
  const unreadable = await _internal.browserExecutables({ platform: "win32", env: WIN_ENV, stat: fakeStat([installed]), defaultBrowser: async () => null })
  expectSame(unreadable, [installed])
  expectEqual(windowsBrowserPath(`${PORTABLE_EXE} --single-argument %1`), PORTABLE_EXE)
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
    expectEqual(browserArgs({ browser: exe, profile: root, url: "u" })[0], "--portable")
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


// ---- plugins#2529: wl-boot-data + tokensPerCredit + transport: "none" ----------

const BOOT_DASHBOARD = `<!doctype html><html><body>
  <script id="wl-boot-data" type="application/json">
    {
      "version": "202612140002",
      "tokensPerCredit": 3000,
      "state": {
        "seed": "seed-not-email",
        "code": { "planRemain": 0, "planQuota": 0, "addonTokens": 42000000 },
        "api": { "ok": true, "quota": 155000000, "used": 0, "addonRem": 42000000, "addonCons": 0, "usedEff": 0, "quotaEff": 197000000 },
        "packs": [{ "id": "anthropic", "q": 5000000, "u": 0 }],
        "claims": [
          { "id": "checkin", "title": "白鹿编码签到", "sub": "+3,500 Credits · 签到额度", "reward": 10500000, "purpose": "checkin", "claimed": true, "pack": null }
        ],
        "pw": { "email": "", "captcha": false },
        "profile": { "name": "Test", "email": "member@example.com" }
      }
    }
  </script>
  <script src="/auth/assets/welcome.js?v=202612140002"></script>
</body></html>`

test("extractBoot and usage read wl-boot-data with tokensPerCredit 3000 (plugins#2529)", async () => {
  const boot = _internal.extractBoot(BOOT_DASHBOARD)
  expectTruthy(boot)
  expectEqual(boot.tokensPerCredit, 3000)
  expectEqual(boot.wallet.code.addonTokens, 42000000)

  const fetch = mockFetch(() => response(BOOT_DASHBOARD, 200))
  const plugin = await BailucodeAuthPlugin({}, { fetch, session: "session_token=abc; PHPSESSID=def" })
  const usage = await plugin.auth.usage(async () => fakeAuth())
  expectEqual(usage.plan, "白鹿通行证")
  expectEqual(usage.user, "member@example.com")
  expectEqual(usage.windows.length, 3)

  const [code, api, pack] = usage.windows
  expectEqual(code.name, "白鹿编码")
  expectEqual(code.amount, 14000)
  expectEqual(code.limit, 14000)
  expectEqual(code.display, "14,000 Credits")

  expectEqual(api.name, "API 平台")
  expectEqual(api.limit, 197000000)
  expectEqual(api.display, "0 / 1.97 亿 Tokens")

  expectEqual(pack.name, "Anthropic 协议 定向")
  expectEqual(pack.display, "剩 500 万 / 共 500 万 Tokens")

  const checkin = await plugin.auth.checkin(async () => fakeAuth())
  expectEqual(checkin.outcome, "done")
})

test("quotaWindows formats fractional credits and computes quotaEff when omitted", () => {
  const windows = quotaWindows(
    { code: { planRemain: 0, planQuota: 0, addonTokens: 1000 }, api: { quota: 155000000, used: 0, addonRem: 42000000 } },
    "",
    new Date(),
    3000,
  )
  expectEqual(windows[0].display, "0.3 Credits")
  expectEqual(windows[1].limit, 197000000)
  expectEqual(windows[1].display, "0 / 1.97 亿 Tokens")
})

test("profileHasSessionCookie detects unexpired bailucode session_token only", async () => {
  const { Database } = await import("bun:sqlite")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bailu-probe-"))
  try {
    const defDir = path.join(dir, "Default")
    fs.mkdirSync(defDir, { recursive: true })
    const dbPath = path.join(defDir, "Cookies")
    const db = new Database(dbPath)
    db.run("CREATE TABLE cookies (host_key TEXT, name TEXT, expires_utc INTEGER)")
    // Pre-login PHPSESSID and unrelated domain must not trigger completion.
    db.run("INSERT INTO cookies VALUES ('bailucode.com', 'PHPSESSID', 0)")
    db.run("INSERT INTO cookies VALUES ('other.example', 'session_token', 0)")
    // Expired session_token must not trigger completion.
    db.run("INSERT INTO cookies VALUES ('.bailucode.com', 'session_token', 1)")
    db.close()
    expectEqual(_internal.profileHasSessionCookie(dir), false)

    const db2 = new Database(dbPath)
    const futureUs = (Date.now() + 3600_000 + 11644473600000) * 1000
    db2.run("INSERT INTO cookies VALUES ('bailucode.com', '__Host-session_token', ?)", [futureUs])
    db2.close()
    expectEqual(_internal.profileHasSessionCookie(dir), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test.skipIf(!process.env.BROWSER_TEST)("browserSignIn uses transport none and harvests wl-boot-data cookies via headless pass (plugins#2529)", async () => {
  const { execFileSync } = await import("node:child_process")
  const { browserCandidates } = await import("./browser-runtime.mjs")
  const browser = process.env.BROWSER_TEST === "1" ? browserCandidates()[0] : process.env.BROWSER_TEST
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bailu-none-signin-"))
  let site
  try {
    const key = path.join(root, "key.pem"), cert = path.join(root, "cert.pem")
    const gitSsl = "C:\\Program Files\\Git\\usr\\bin\\openssl.exe"
  const openssl = process.env.OPENSSL || (process.platform === "win32" && fs.existsSync(gitSsl) ? gitSsl : "openssl")
  execFileSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=bailucode.com",
      "-addext", "subjectAltName=DNS:bailucode.com,IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" })
    const ca = fs.readFileSync(cert)
    let sawLogin = false
    site = Bun.serve({
      hostname: "127.0.0.1", port: 0, tls: { key: fs.readFileSync(key), cert: ca },
      fetch(req) {
        const pathname = new URL(req.url).pathname
        if (pathname === "/auth/login") {
          sawLogin = true
          return new Response("ok", {
            headers: { "Set-Cookie": "__Host-session_token=live-token-2529; Path=/; Max-Age=3600; Secure; HttpOnly" },
          })
        }
        if (pathname === "/auth/") {
          if (!(req.headers.get("cookie") || "").includes("__Host-session_token=live-token-2529")) {
            return new Response(null, { status: 302, headers: { location: "/auth/login" } })
          }
          return new Response(BOOT_DASHBOARD, { headers: { "content-type": "text/html; charset=utf-8" } })
        }
        return new Response(null, { status: 404 })
      },
    })
    const profile = path.join(root, "profile")
    const mockKeychain = process.platform === "darwin" ? ["--use-mock-keychain"] : []
    let sawDevToolsPort = false
    const res = await _internal.browserSignIn({
      log: () => {},
      profileDir: profile,
      browser,
      url: "https://bailucode.com/auth/login",
      timeoutMs: 15_000,
      pollMs: 100,
      settleMs: 500,
      launchArgs: ["--headless=new", ...mockKeychain, "--no-proxy-server", "--ignore-certificate-errors",
        `--host-resolver-rules=MAP bailucode.com 127.0.0.1:${site.port}, MAP * ~NOTFOUND`],
      headlessArgs: mockKeychain,
      cookieProbe: (dir) => {
        if (fs.existsSync(path.join(dir, "DevToolsActivePort"))) sawDevToolsPort = true
        return sawLogin
      },
      fetchImpl: (url, init) => fetch(new URL(new URL(url).pathname, site.url), { ...init, tls: { ca } }),
    })
    expectEqual(sawDevToolsPort, false)
    expectMatch(res.cookie, /__Host-session_token=live-token-2529/)
    expectEqual(res.tokensPerCredit, 3000)
    expectEqual(res.wallet.code.addonTokens, 42000000)
  } finally {
    site?.stop(true)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 30000)

// Chrome's History schema, as far as the probe reads it, kept open in WAL mode
// and never checkpointed, as Chrome does: the rows live in History-wal only.
function historyDb(dir) {
  fs.mkdirSync(path.join(dir, "Default"), { recursive: true })
  const db = new Database(path.join(dir, "Default", "History"))
  db.run("PRAGMA journal_mode=WAL")
  db.run("PRAGMA wal_autocheckpoint=0")
  db.run("CREATE TABLE IF NOT EXISTS urls (id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR)")
  db.run("CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY, url INTEGER NOT NULL, transition INTEGER DEFAULT 0 NOT NULL)")
  return {
    visit(url, title, transition) {
      const { id } = db.query("INSERT INTO urls (url, title) VALUES (?, ?) RETURNING id").get(url, title)
      db.run("INSERT INTO visits (url, transition) VALUES (?, ?)", [id, transition])
    },
    close: () => db.close(),
  }
}

// ui::PageTransition values Chrome writes: LINK/TYPED plus chain qualifiers.
const CHAIN_START = 0x10000000, CHAIN_END = 0x20000000, SERVER_REDIRECT = 0x80000000 | 0

test("profileShowsPortal sees the account page in History, the one signal Windows lets us read (plugins#2529)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bailu-history-"))
  try {
    expectEqual(_internal.profileShowsPortal(dir), false)
    const h = historyDb(dir)
    // Signed out: the login page, and /auth/ only as the start of a 302 to it.
    h.visit("https://bailucode.com/auth/login?return_url=%2Fauth%2F", "登录 - 白鹿通行证", 1 | CHAIN_START | CHAIN_END)
    h.visit("https://bailucode.com/auth/", "", 0 | CHAIN_START)
    h.visit("https://bailucode.com/auth/login?return_url=%2Fauth%2F", "登录 - 白鹿通行证", 0 | SERVER_REDIRECT | CHAIN_END)
    // A Cloudflare challenge served at /auth/ is not the account page yet.
    h.visit("https://bailucode.com/auth/", "Just a moment...", 0 | CHAIN_START | CHAIN_END)
    // Another site's /auth/ is not bailucode's.
    h.visit("https://example.com/auth/", "Account", 1 | CHAIN_START | CHAIN_END)
    expectEqual(_internal.profileShowsPortal(dir), false)
    // Signed in: the login page's script sends the window to /auth/, which now answers 200.
    h.visit("https://bailucode.com/auth/", "白鹿通行证", 0 | 0x40000000 | CHAIN_END)
    expectEqual(fs.statSync(path.join(dir, "Default", "History-wal")).size > 0, true)
    expectEqual(_internal.profileShowsPortal(dir), true)
    // The probe reads a copy; the live files are left as they were.
    expectSame(fs.readdirSync(path.join(dir, "Default")).sort(), ["History", "History-shm", "History-wal"])
    h.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("profileShowsPortal follows the portal it is given, by host and path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bailu-history-"))
  try {
    const h = historyDb(dir)
    h.visit("http://bailucode.com:4567/auth/?from=login", "白鹿通行证", CHAIN_START | CHAIN_END)
    h.close()
    expectEqual(_internal.profileShowsPortal(dir), false)
    expectEqual(_internal.profileShowsPortal(dir, { portal: "http://bailucode.com:4567/auth/" }), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a History file that is not a database, or is half-written, reads as not signed in", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bailu-history-"))
  try {
    fs.mkdirSync(path.join(dir, "Default"), { recursive: true })
    fs.writeFileSync(path.join(dir, "Default", "History"), "SQLite format 3\0" + "x".repeat(100))
    expectEqual(_internal.profileShowsPortal(dir), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Processes whose command line names the profile: what the sign-in started.
function processesWith(dir) {
  if (process.platform === "win32") {
    const needle = dir.replace(/'/g, "''")
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${needle}') }).Count`],
    { encoding: "utf8", windowsHide: true })
    return Number(out.trim()) || 0
  }
  return execFileSync("ps", ["-axww", "-o", "command="], { encoding: "utf8" }).split("\n").filter((l) => l.includes(dir)).length
}

// A self-signed bailucode.com for the browser tests (Chrome never reaches the network).
function fakeTls(root) {
  const key = path.join(root, "key.pem"), cert = path.join(root, "cert.pem")
  const gitSsl = "C:\\Program Files\\Git\\usr\\bin\\openssl.exe"
  const openssl = process.env.OPENSSL || (process.platform === "win32" && fs.existsSync(gitSsl) ? gitSsl : "openssl")
  execFileSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=bailucode.com",
    "-addext", "subjectAltName=DNS:bailucode.com,IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" })
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) }
}

// A fake portal whose login page signs itself in: it asks for a session cookie
// and then sends the window to /auth/, as the real one does after Cap.
function fakePortal(tls) {
  return Bun.serve({
    hostname: "127.0.0.1", port: 0, tls,
    fetch(req) {
      const pathname = new URL(req.url).pathname
      const signedIn = (req.headers.get("cookie") || "").includes("session_token=live-token-2529")
      if (pathname === "/auth/login") {
        return new Response(`<!doctype html><title>登录 - 白鹿通行证</title><script>
          setTimeout(async () => { await fetch("/auth/api/login.php", { method: "POST" }); location.href = "/auth/" }, 300)
        </script>`, { headers: { "content-type": "text/html; charset=utf-8" } })
      }
      if (pathname === "/auth/api/login.php") {
        return new Response("{}", { headers: { "Set-Cookie": "session_token=live-token-2529; Path=/; Max-Age=3600; Secure; HttpOnly" } })
      }
      if (pathname === "/auth/") {
        if (!signedIn) return new Response(null, { status: 302, headers: { location: "/auth/login" } })
        return new Response(BOOT_DASHBOARD, { headers: { "content-type": "text/html; charset=utf-8" } })
      }
      return new Response(null, { status: 404 })
    },
  })
}

const browserUnderTest = async () => {
  const { browserCandidates } = await import("./browser-runtime.mjs")
  return process.env.BROWSER_TEST === "1" ? browserCandidates()[0] : process.env.BROWSER_TEST
}
const loginArgs = (port) => [
  ...(process.env.BROWSER_TEST_HEADED ? [] : ["--headless=new"]),
  ...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
  "--no-proxy-server", "--ignore-certificate-errors",
  `--host-resolver-rules=MAP bailucode.com 127.0.0.1:${port}, MAP * ~NOTFOUND`,
]

// plugins#2529: nobody closes the window here, so on Windows (where the Cookies
// file can't be read while Chrome runs) the old sign-in waited out its timeout.
test.skipIf(!process.env.BROWSER_TEST)("browserSignIn closes its own window once the account page shows, and leaves no process behind (plugins#2529)", async () => {
  const browser = await browserUnderTest()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bailu-autoclose-"))
  const tls = fakeTls(root)
  const site = fakePortal(tls)
  try {
    const profile = path.join(root, "profile")
    const lines = []
    const started = Date.now()
    const res = await _internal.browserSignIn({
      log: (line) => lines.push(line),
      profileDir: profile,
      browser,
      timeoutMs: 90_000,
      pollMs: 250,
      settleMs: 500,
      launchArgs: loginArgs(site.port),
      headlessArgs: process.platform === "darwin" ? ["--use-mock-keychain"] : [],
      fetchImpl: (url, init) => fetch(new URL(new URL(url).pathname, site.url), { ...init, tls: { ca: tls.cert } }),
    })
    console.log(`signed in and closed after ${Date.now() - started}ms`)
    expectTruthy(lines.some((line) => line.includes("检测到已登录白鹿通行证")))
    expectMatch(res.cookie, /session_token=live-token-2529/)
    expectEqual(res.wallet.code.addonTokens, 42000000)
    expectEqual(processesWith(profile), 0)
  } finally {
    site.stop(true)
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }) } catch {}
  }
}, 120_000)

test.skipIf(!process.env.BROWSER_TEST)("a cancelled browser sign-in closes the window it opened (plugins#2529)", async () => {
  const browser = await browserUnderTest()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bailu-cancel-"))
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, tls: fakeTls(root), fetch: () => new Response("<title>登录 - 白鹿通行证</title>", { headers: { "content-type": "text/html" } }) })
  try {
    const profile = path.join(root, "profile")
    const abort = new AbortController()
    const pending = _internal.browserSignIn({
      log: () => {}, profileDir: profile, browser, signal: abort.signal,
      timeoutMs: 60_000, pollMs: 100, launchArgs: loginArgs(site.port),
    })
    // Cancel once the window is up.
    const until = Date.now() + 30_000
    while (Date.now() < until && processesWith(profile) === 0) await new Promise((r) => setTimeout(r, 200))
    expectTruthy(processesWith(profile) > 0)
    abort.abort()
    await _expect(pending).rejects.toThrow("登录已取消")
    expectEqual(processesWith(profile), 0)
  } finally {
    site.stop(true)
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }) } catch {}
  }
}, 90_000)
