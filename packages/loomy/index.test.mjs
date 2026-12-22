import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, setSystemTime } from "bun:test"
import { LoomyAuthPlugin, _internal } from "./index.mjs"
import { fakeLoomy } from "./fake.mjs"

// every test runs against the fake upstream in fake.mjs: no network, no real
// token ever leaves this process

let fake
let plugin
let saved = {}
const client = { auth: { set: async ({ body }) => (saved = body) } }
const getAuth = async () => saved

beforeAll(async () => {
  fake = fakeLoomy()
  process.env.LOOMY_POINTS_BASE_URL = fake.gatewayUrl
  process.env.LOOMY_XFYUN_BASE_URL = fake.accountUrl
  process.env.LOOMY_WEB_BASE_URL = fake.webUrl
  process.env.LOOMY_WECHAT_OPEN_BASE_URL = fake.wechatUrl
  process.env.LOOMY_WECHAT_LONG_POLL_BASE_URL = fake.wechatUrl
})

afterAll(() => {
  fake.account.stop(true)
  fake.gateway.stop(true)
  fake.web.stop(true)
  fake.wechat.stop(true)
})

beforeEach(async () => {
  fake.state.reset()
  saved = { type: "oauth", access: fake.state.session, expires: 0, accountId: "138****8000", name: "138****8000", source: "manual" }
  plugin = await LoomyAuthPlugin({ client })
})

describe("sign-in methods", () => {
  test("WeChat QR: scans, confirms, and binds an already-bound account via bind/skip", async () => {
    const method = plugin.auth.methods.find((m) => m.label.includes("WeChat QR"))
    expect(method).toBeTruthy()
    fake.state.wechatPollQueue = [
      { errcode: "408", code: "" },
      { errcode: "404", code: "" },
      { errcode: "405", code: "wx-code-1" },
    ]
    const flow = await method.authorize({})
    expect(flow.method).toBe("auto")
    expect(flow.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/login\?k=/)
    const key = new URL(flow.url).searchParams.get("k")
    const base = new URL(flow.url).origin
    const page = await (await fetch(flow.url)).text()
    expect(page).toContain("data:image/jpeg;base64,")
    expect((await fetch(`${base}/poll?k=wrong`)).status).toBe(403)
    const callback = flow.callback()
    const poll = async () => (await fetch(`${base}/poll?k=${key}`)).json()
    expect((await poll()).status).toBe("waiting")
    expect((await poll()).status).toBe("scanned")
    expect((await poll()).status).toBe("done")
    const result = await callback
    expect(result.type).toBe("success")
    expect(result.access).toBe("sess-1")
    expect(result.source).toBe("wechat")
    expect(result.accountId).toBe("微信 · 微信测试用户")
    expect(result.uid).toBe("261014155255771375")
    expect(result.expires).toBeGreaterThan(Date.now() + 13 * 86400e3)
    expect(fake.state.wechatBindCalls.some((c) => c.path === "/login/thirdAccount/bind/skip")).toBe(true)
  })

  test("WeChat QR: an unbound account binds a phone by SMS and then signs in", async () => {
    fake.state.wechatBind = 0
    fake.state.wechatPollQueue = [{ errcode: "405", code: "wx-code-1" }]
    const method = plugin.auth.methods.find((m) => m.label.includes("WeChat QR"))
    const flow = await method.authorize({})
    const key = new URL(flow.url).searchParams.get("k")
    const base = new URL(flow.url).origin
    const callback = flow.callback()
    const poll = async () => (await fetch(`${base}/poll?k=${key}`)).json()
    expect((await poll()).status).toBe("need_phone")
    expect((await poll()).status).toBe("need_phone")
    const phone = fake.state.phone
    const send = await (await fetch(`${base}/bind/send?k=${key}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phone }),
    })).json()
    expect(send.ok).toBe(true)
    const verify = await (await fetch(`${base}/bind/verify?k=${key}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phone, code: "123456" }),
    })).json()
    expect(verify).toEqual({ ok: true, done: true })
    const result = await callback
    expect(result.type).toBe("success")
    expect(result.access).toBe("sess-1")
    expect(result.accountId).toBe("138****8000")
  })

  test("WeChat QR: an expired QR says so and the sign-in can be aborted", async () => {
    fake.state.wechatPollQueue = [{ errcode: "402", code: "" }]
    const method = plugin.auth.methods.find((m) => m.label.includes("WeChat QR"))
    const ctrl = new AbortController()
    const flow = await method.authorize({}, { signal: ctrl.signal })
    const key = new URL(flow.url).searchParams.get("k")
    const base = new URL(flow.url).origin
    const callback = flow.callback()
    expect((await (await fetch(`${base}/poll?k=${key}`)).json()).status).toBe("expired")
    ctrl.abort()
    expect((await callback).type).toBe("failed")
  })

  test("SMS: sends the code, then trades it for a 14-day session", async () => {
    const method = plugin.auth.methods.find((m) => m.label.includes("SMS"))
    const flow = await method.authorize({ phone: "138 0013 8000" }) // spaces tolerated
    expect(flow.method).toBe("code")
    expect(flow.instructions).toContain("已发送")
    expect(fake.state.smsSent).toBeTruthy()
    // wrong code fails with a reason
    expect((await flow.callback("000000")).type).toBe("failed")
    const result = await flow.callback("123456")
    expect(result.type).toBe("success")
    expect(result.access).toBe("sess-1")
    expect(result.expires).toBeGreaterThan(Date.now() + 13 * 86400e3)
    expect(result.accountId).toBe("138****8000")
    // the vendor's user id beside the masked phone, so two phones masked
    // alike stay two accounts in magpie's host; and when it was signed in
    expect(result.uid).toBe("261014155255771375")
    expect(Math.abs(result.signedInAt - Date.now())).toBeLessThan(60e3)
  })

  test("SMS: an invalid phone is refused before anything is sent", async () => {
    const method = plugin.auth.methods.find((m) => m.label.includes("SMS"))
    const bad = await method.authorize({ phone: "12345" })
    expect(bad.type).toBe("failed")
    expect(fake.state.smsSent).toBeNull()
  })

  test("manual paste works through the host's authorize → callback contract", async () => {
    const method = plugin.auth.methods.find((m) => m.label.includes("Paste"))
    const flow = await method.authorize({ session: "pasted" })
    expect(flow.method).toBe("auto")
    expect(typeof flow.callback).toBe("function")
    const result = await flow.callback()
    expect(result.type).toBe("success")
    expect(result.access).toBe("pasted")
    expect(await method.authorize({ session: "" })).toMatchObject({ type: "failed" })
  })

  // magpie's host keeps one account per accountId: one name for every paste
  // put a second pasted account over the first
  test("two pasted sessions are two accounts", async () => {
    const method = plugin.auth.methods.find((m) => m.label.includes("Paste"))
    const one = await (await method.authorize({ session: "session-aaaaaa111111" })).callback()
    const two = await (await method.authorize({ session: "session-bbbbbb222222" })).callback()
    expect(one.accountId).not.toBe(two.accountId)
    expect(one.accountId).toContain("111111")
    expect(one.accountId).not.toContain("session-aaaaaa")
  })
})

// The real gateway refuses a session with HTTP 200 and code 100002 on every
// path, never with a 401 or 403 (measured 2026-11-16 and 2026-11-17). A 401
// or 403 without that code came from a proxy or firewall on the way, and
// read as "signed out" it marked a good account for sign-in again
// (jenxingyoung on X: four accounts on a proxy, a different one dropped
// each day).
describe("a 401 or 403 from something on the way", () => {
  const waf = (status) => ({ status, type: "text/html", body: "<html><body>403 Forbidden - Access denied</body></html>" })

  test("a chat or a draw fails this try and leaves the sign-in as it is", async () => {
    for (const status of [401, 403]) {
      fake.state.denied = waf(status)
      const loader = await plugin.auth.loader(getAuth)
      for (const [path, body] of [
        ["/api/v1/chat/completions", JSON.stringify({ model: "spark-x", stream: true, messages: [{ role: "user", content: "hi" }] })],
        ["/api/v1/images/generations", JSON.stringify({ model: "doubao-seedream-5-lite", prompt: "a cat" })],
      ]) {
        const res = await loader.fetch(`${fake.gatewayUrl}${path}`, { method: "POST", body })
        expect(res.status).toBe(502)
        expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
        const msg = (await res.json()).error.message
        expect(msg).toContain(`HTTP ${status}`)
        expect(msg).toContain("不是登录失效")
        expect(msg).toContain("Access denied")
      }
    }
  })

  test("one that carries the sign-in code still says the sign-in expired", async () => {
    fake.state.denied = { status: 401, type: "application/json", body: JSON.stringify({ code: "100002", desc: "登录已失效，请重新登录" }) }
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "spark-x", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(401)
    expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
    const usage = await plugin.auth.usage(getAuth)
    expect(usage.signIn).toBe("expired")
    expect(usage.error).toContain("登录已失效")
  })

  test("a usage read is an error that keeps the sign-in", async () => {
    for (const status of [401, 403]) {
      fake.state.denied = waf(status)
      const usage = await plugin.auth.usage(getAuth)
      expect(usage.signIn).toBe("kept")
      expect(usage.error).toContain(`HTTP ${status}`)
      expect(usage.error).toContain("不是登录失效")
    }
  })

  test("a check-in fails, it doesn't say the sign-in expired", async () => {
    saved.webSession = fake.state.webSession
    fake.state.checkInReply = waf(403)
    const result = await plugin.auth.checkin(getAuth)
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("HTTP 403")
    expect(result.message).toContain("Access denied")
    expect(result.signIn).toBeUndefined()
  })
})

describe("a lapsed account says when it was signed in", () => {
  // 2026-11-03 10:00 Beijing
  const at = Date.UTC(2026, 10, 3, 2, 0, 0)

  test("from the time an SMS sign-in kept", async () => {
    saved = { type: "oauth", access: "dropped", expires: at + 14 * 86400e3, signedInAt: at, accountId: "138****8000" }
    const usage = await plugin.auth.usage(getAuth)
    expect(usage.signIn).toBe("expired")
    expect(usage.error).toContain("11 月 3 日")
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "spark-x", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(401)
    expect((await res.json()).error.message).toContain("11 月 3 日")
  })

  test("from the 14-day end of an account signed in before 0.1.12", async () => {
    saved = { type: "oauth", access: "dropped", expires: at + 14 * 86400e3, accountId: "138****8000" }
    expect((await plugin.auth.usage(getAuth)).error).toContain("11 月 3 日")
  })

  test("a pasted session, whose day isn't known, names none", async () => {
    saved = { type: "oauth", access: "dropped", expires: 0, accountId: "手动粘贴 ···ropped" }
    const usage = await plugin.auth.usage(getAuth)
    expect(usage.signIn).toBe("expired")
    expect(usage.error).not.toContain("月")
  })
})

describe("chat", () => {
  test("forwards with the double auth headers and streams through", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/v1/chat/completions`.replace("/v1/v1/", "/api/v1/"), {
      method: "POST",
      body: JSON.stringify({ model: "spark-x", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain('"content":"你"')
    expect(text).toContain("data: [DONE]")
    expect(fake.state.chatCalls.length).toBe(1)
    expect(fake.state.chatCalls[0].body.model).toBe("spark-x")
  })

  test("a chat names itself as Loomy 2.0's client does (#1970)", async () => {
    saved = { ...saved, userId: "u-42" }
    const loader = await plugin.auth.loader(getAuth)
    const send = () =>
      loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
        method: "POST",
        body: JSON.stringify({ model: "spark-x", stream: true, messages: [{ role: "user", content: "hi" }] }),
      })
    expect((await send()).status).toBe(200)
    expect((await send()).status).toBe(200)
    const [one, two] = fake.state.chatCalls.map((c) => c.headers)
    // the fingerprint contract: client and kernel, versions only
    expect(one["x-loomy-client"]).toBe("loomy-desktop/2.0.0")
    expect(one["x-loomy-kernel"]).toBe("pi/1.4.0")
    // the per-request trace and turn, fresh each time
    expect(one.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
    expect(one.turnid).toMatch(/^[0-9a-f-]{36}$/)
    expect(two.traceparent).not.toBe(one.traceparent)
    expect(two.turnid).not.toBe(one.turnid)
    // one install per account, in the shape the client's id store writes
    expect(one["x-loomy-device-id"]).toMatch(/^desktop-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(two["x-loomy-device-id"]).toBe(one["x-loomy-device-id"])
    expect(_internal.deviceId({ userId: "u-43" })).not.toBe(one["x-loomy-device-id"])
    // the sign-in headers the gateway reads stay as they were
    expect(one.token).toBe(fake.state.session)
    expect(one.authorization).toBe(`Bearer ${fake.state.session}`)
    expect(one["content-type"]).toBe("application/json;charset=utf-8")
  })

  test("a chat names its conversation and its reply as Loomy 2.0.2's client does (#2779)", async () => {
    saved = { ...saved, userId: "u-42" }
    const loader = await plugin.auth.loader(getAuth)
    const send = (headers) =>
      loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: "spark-x", stream: true, messages: [{ role: "user", content: "hi" }] }),
      })
    expect((await send({ "x-magpie-session": "conv-a" })).status).toBe(200)
    expect((await send({ "x-magpie-session": "conv-a" })).status).toBe(200)
    expect((await send({ "x-magpie-session": "conv-b" })).status).toBe(200)
    expect((await send()).status).toBe(200)
    expect((await send()).status).toBe(200)
    const [a1, a2, b, lone1, lone2] = fake.state.chatCalls.map((c) => c.headers)
    const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    // one conversation, one chatid; another conversation, another
    expect(a1.chatid).toMatch(v4)
    expect(a2.chatid).toBe(a1.chatid)
    expect(b.chatid).not.toBe(a1.chatid)
    // it says nothing of the id it was made from, and another account's differs
    expect(a1.chatid).not.toContain("conv-a")
    expect(_internal.chatHeaders({ userId: "u-43" }, new Headers({ "x-magpie-session": "conv-a" })).chatid).not.toBe(a1.chatid)
    // chats that name no conversation share the account's one
    expect(lone1.chatid).toMatch(v4)
    expect(lone2.chatid).toBe(lone1.chatid)
    // a new msgid for every reply
    const msgids = [a1, a2, b, lone1, lone2].map((h) => h.msgid)
    for (const m of msgids) expect(m).toMatch(v4)
    expect(new Set(msgids).size).toBe(5)
    // never the device evidence a plugin can't have
    expect(a1["x-loomy-device-token"]).toBeUndefined()
    expect(a1["x-loomy-risk-authorized"]).toBeUndefined()
  })

  test("the Loomy install's own device id is sent when this computer has one (#2779)", () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require("node:fs")
    const { tmpdir } = require("node:os")
    const { join } = require("node:path")
    const home = mkdtempSync(join(tmpdir(), "loomy-home-"))
    const was = process.env.HOME
    const wasProfile = process.env.USERPROFILE
    process.env.HOME = home
    process.env.USERPROFILE = home
    try {
      _internal.resetInstallDevice()
      // none: one per account
      const own = _internal.deviceId({ userId: "u-42" })
      expect(own).toMatch(/^desktop-/)
      mkdirSync(join(home, ".loomy"))
      for (const [file, sent] of [
        ["desktop-0F8A6C1E-1B2C-4D3E-8F40-5A6B7C8D9E0F\n", "desktop-0f8a6c1e-1b2c-4d3e-8f40-5a6b7c8d9e0f"],
        ["0f8a6c1e-1b2c-4d3e-8f40-5a6b7c8d9e0f", "desktop-0f8a6c1e-1b2c-4d3e-8f40-5a6b7c8d9e0f"],
        ["not an id", own],
        ["", own],
      ]) {
        writeFileSync(join(home, ".loomy", "device-id"), file)
        _internal.resetInstallDevice()
        expect(_internal.deviceId({ userId: "u-42" })).toBe(sent)
      }
      // the install's id is every account's on this computer, as in the client
      writeFileSync(join(home, ".loomy", "device-id"), "desktop-0f8a6c1e-1b2c-4d3e-8f40-5a6b7c8d9e0f")
      _internal.resetInstallDevice()
      expect(_internal.deviceId({ userId: "u-43" })).toBe("desktop-0f8a6c1e-1b2c-4d3e-8f40-5a6b7c8d9e0f")
      expect(_internal.clientHeaders({})["X-Loomy-Device-ID"]).toBe("desktop-0f8a6c1e-1b2c-4d3e-8f40-5a6b7c8d9e0f")
    } finally {
      process.env.HOME = was
      if (wasProfile === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = wasProfile
      _internal.resetInstallDevice()
      rmSync(home, { recursive: true, force: true })
    }
  })

  test("an account with no id sends no device id", () => {
    expect(_internal.deviceId({})).toBeNull()
    expect(_internal.clientHeaders({})["X-Loomy-Device-ID"]).toBeUndefined()
  })

  test("a genuinely over-length Kimi-k2.6 request still comes back 400", async () => {
    // 150 万 ASCII 字符 ≈ 37.5 万 token，对 262,144 窗口的 Kimi-k2.6 是真超长。
    // 旧实现按固定 200 万字符阈值判成「上游瞬时故障」并改成 502，magpie 会换号重试到整轮失败。
    fake.state.chatRefusal = "内容太长了，请精简输入或开启新对话"
    const loader = await plugin.auth.loader(getAuth)
    const huge = "word ".repeat(300_000)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "kimi-k2.6", stream: false, messages: [{ role: "user", content: huge }] }),
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain("上下文超出长度限制")
  })

  test("a request over Loomy's 3 MiB limit is said as a byte cap, in Loomy's words", async () => {
    // Loomy's gateway refuses a request over its limit with a 400 that says
    // nothing of size: 「请求有误，请重试；若多次出现请更新应用版本」. magpie's
    // tooLongRe and bodyCapWords match neither, so it ends the turn with it
    // instead of asking the group's other members (#2083).
    fake.state.chatRefusal = "请求有误，请重试；若多次出现请更新应用版本"
    const loader = await plugin.auth.loader(getAuth)
    const over = "x".repeat(_internal.BODY_CAP)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", stream: false, messages: [{ role: "user", content: over }] }),
    })
    // 413 is the status magpie reads as a body's bytes being over a cap
    expect(res.status).toBe(413)
    const body = JSON.parse(await res.text())
    expect(body.error.type).toBe("request_too_large")
    expect(body.error.message).toContain("request body is too large")
    // Loomy's own words are kept beside the size, so the agent is told them
    expect(body.error.message).toContain("请求有误，请重试")
    expect(res.headers.get("x-loomy-vendor-status")).toBe("400")
  })

  test("a request under Loomy's limit keeps the vendor's own refusal", async () => {
    // the same words, but a request the gateway could take: something else is
    // wrong with it, and it is not a size, so it is left as it came
    fake.state.chatRefusal = "请求有误，请重试；若多次出现请更新应用版本"
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain("请求有误，请重试")
  })

  test("a refusal that names its cause is left as it came", async () => {
    // a request over the limit, but a refusal that says what is wrong: not a size
    fake.state.chatRefusal = "模型不存在"
    const loader = await plugin.auth.loader(getAuth)
    const over = "x".repeat(_internal.BODY_CAP)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", stream: false, messages: [{ role: "user", content: over }] }),
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain("模型不存在")
  })

  test("the whole request counts: tool schemas and tool-call arguments too", async () => {
    // an agent that writes large files puts its bytes in tool-call arguments,
    // and the tools' schemas are sent whole every turn: both count, so the
    // body this plugin measures has to reach them
    fake.state.chatRefusal = "请求有误，请重试；若多次出现请更新应用版本"
    const loader = await plugin.auth.loader(getAuth)
    const bigTools = [{ type: "function", function: { name: "write", description: "d".repeat(_internal.BODY_CAP), parameters: { type: "object", properties: {} } } }]
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", stream: false, messages: [{ role: "user", content: "hi" }], tools: bigTools }),
    })
    expect(res.status).toBe(413)

    const bigCall = [{ role: "user", content: "hi" }, {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "c1", type: "function", function: { name: "write", arguments: JSON.stringify({ body: "x".repeat(_internal.BODY_CAP) }) } }],
    }]
    const res2 = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", stream: false, messages: bigCall }),
    })
    expect(res2.status).toBe(413)
  })

  test("vendorSaid reads Loomy's message out of its envelope", () => {
    expect(_internal.vendorSaid('{"error":{"message":"请求有误，请重试"}}')).toBe("请求有误，请重试")
    expect(_internal.vendorSaid('{"error":{"type":"invalid_request_error"}}')).toBe("no reason given")
    expect(_internal.vendorSaid("not json")).toBe("no reason given")
  })


  test("reasoning effort folds to low/medium/high", async () => {
    const loader = await plugin.auth.loader(getAuth)
    await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "spark-x", stream: false, reasoning_effort: "minimal", messages: [] }),
    })
    await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "spark-x", stream: false, reasoning_effort: "max", messages: [] }),
    })
    await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "spark-x", stream: false, reasoning_effort: "none", messages: [] }),
    })
    expect(fake.state.chatCalls[0].body.reasoning_effort).toBe("low")
    expect(fake.state.chatCalls[1].body.reasoning_effort).toBe("high")
    expect(fake.state.chatCalls[2].body.reasoning_effort).toBeUndefined()
  })

  test("deepseek images become base64 markers merged into the text", async () => {
    const loader = await plugin.auth.loader(getAuth)
    await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "deepseek-v4-flash",
        stream: false,
        messages: [
          { role: "user", content: [
            { type: "text", text: "看这张图" },
            { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
            { type: "image_url", image_url: { url: "https://example.com/x.png" } },
          ] },
        ],
      }),
    })
    const content = fake.state.chatCalls[0].body.messages[0].content
    expect(content).toHaveLength(2)
    expect(content[0].text).toContain("看这张图")
    expect(content[0].text).toContain("<image_base64>data:image/png;base64,QUJD</image_base64>")
    // an http(s) URL stays as it was (no evidence the marker accepts URLs)
    expect(content[1].type).toBe("image_url")
  })

  test("DeepSeek-V4.1-Flash keeps its image_url parts (plugins#811)", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const parts = [
      { type: "text", text: "图里写的数字是多少" },
      { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
    ]
    await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "DeepSeek-V4.1-Flash", stream: false, messages: [{ role: "user", content: parts }] }),
    })
    const content = fake.state.chatCalls[0].body.messages[0].content
    expect(content).toEqual(parts)
    expect(JSON.stringify(content)).not.toContain("<image_base64>")
  })

  test("which models get the base64 marker", () => {
    // the reporter's ids: V4.1 reads image_url parts, 0731 is the model the
    // marker was added for
    expect(_internal.prefersTagFormat("DeepSeek-V4.1-Flash")).toBe(false)
    expect(_internal.prefersTagFormat("deepseek-v4.1-flash")).toBe(false)
    expect(_internal.prefersTagFormat("deepseek-v4-flash-0731")).toBe(true)
    expect(_internal.prefersTagFormat("deepseek-v4-flash")).toBe(true)
    expect(_internal.prefersTagFormat("loomy/deepseek-v4-flash-0731")).toBe(true)
    // plugins#1139: 1017 reads image_url parts (232 vs 7,368 prompt tokens)
    expect(_internal.prefersTagFormat("deepseek-v4-flash-1017")).toBe(false)
    expect(_internal.prefersTagFormat("DeepSeek-V4-Flash-1017")).toBe(false)
    expect(_internal.prefersTagFormat("GLM-5.3-Flash")).toBe(false)
    expect(_internal.prefersTagFormat(undefined)).toBe(false)
  })

  test("a refused session says 401", async () => {
    saved = { type: "oauth", access: "gone", expires: 0 }
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "spark-x", stream: false, messages: [] }),
    })
    expect(res.status).toBe(401)
  })

  // the real gateway refuses a dropped session with HTTP 200 and code
  // 100002, a stream asked for too; passed through as a 200 it was a
  // success to magpie, which took the account's signed-out mark off until
  // the next usage read put it back (jenxingyoung on X, "轮着掉登录")
  test("a dropped session's 200 with code 100002 is a 401 that says the sign-in expired", async () => {
    for (const stream of [true, false]) {
      saved = { type: "oauth", access: "dropped", expires: 0 }
      const loader = await plugin.auth.loader(getAuth)
      const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
        method: "POST",
        body: JSON.stringify({ model: "spark-x", stream, messages: [{ role: "user", content: "hi" }] }),
      })
      expect(res.status).toBe(401)
      expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
      expect((await res.json()).error.message).toContain("登录已失效")
    }
  })

  test("another business code in a 200 is a 502 with the vendor's words, the sign-in left alone", async () => {
    fake.state.chatCode = { code: "100005", desc: "积分不足" }
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "spark-x", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(502)
    expect(res.headers.get("x-magpie-sign-in")).toBeNull()
    const msg = (await res.json()).error.message
    expect(msg).toContain("积分不足")
    expect(msg).toContain("100005")
  })

  test("a completion that isn't streamed comes back whole", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "spark-x", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: "c1", model: "spark-x", choices: [{ index: 0, message: { role: "assistant", content: "你好" }, finish_reason: "stop" }] })
  })

  test("only chat completions, image generations and videos are served", async () => {
    const loader = await plugin.auth.loader(getAuth)
    for (const path of ["/api/v1/embeddings", "/api/v1/images/edits", "/api/v1/videos/video-1abc_DEF/remix"]) {
      const res = await loader.fetch(`${fake.gatewayUrl}${path}`, { method: "POST", body: "{}" })
      expect(res.status).toBe(404)
    }
    expect(fake.state.imageCalls).toHaveLength(0)
    expect(fake.state.videoCalls).toHaveLength(0)
  })
})

describe("images (#609)", () => {
  // the request magpie's gateway writes for a draw (internal/gateway/draw.go
  // drawImages), as the reporter sent it by hand
  const drawBody = JSON.stringify({ model: "doubao-seedream-5-lite", prompt: "a red apple", n: 1, size: "1024x1024" })

  test("a draw goes to /images/generations with the session, asking for JSON", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/images/generations`, { method: "POST", body: drawBody })
    expect(res.status).toBe(200)
    // the reply is the upstream's own JSON, passed through
    expect(await res.text()).toBe('{"created":1793554989,"data":[{"url":"https://aigc-output-image-...png"}],"points_consumed":110}')
    expect(fake.state.imageCalls).toHaveLength(1)
    const call = fake.state.imageCalls[0]
    expect(call.token).toBe(fake.state.session)
    expect(call.bearer).toBe(fake.state.session)
    expect(call.accept).toBe("application/json")
    // as Loomy 2.0's image tool sends it: the client and the purpose, no kernel (#1970)
    expect(call.headers["x-loomy-client"]).toBe("loomy-desktop/2.0.0")
    expect(call.headers["x-loomy-request-purpose"]).toBe("image_generate")
    expect(call.headers["x-loomy-kernel"]).toBeUndefined()
    expect(call.body).toEqual(JSON.parse(drawBody))
    expect(fake.state.chatCalls).toHaveLength(0)
  })

  test("a Request object's body is sent as well", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const req = new Request(`${fake.gatewayUrl}/api/v1/images/generations`, { method: "POST", body: drawBody })
    const res = await loader.fetch(req)
    expect(res.status).toBe(200)
    expect(fake.state.imageCalls[0].body.model).toBe("doubao-seedream-5-lite")
  })

  test("a bare 401 or 403 is no sign-in verdict: the vendor's is code 100002", async () => {
    for (const status of [401, 403]) {
      fake.state.imageStatus = status
      const loader = await plugin.auth.loader(getAuth)
      const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/images/generations`, { method: "POST", body: drawBody })
      expect(res.status).toBe(502)
      expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
      expect((await res.json()).error.message).toContain(`refused ${status}`)
    }
  })

  test("a dropped session's 200 with code 100002 is a 401 that says the sign-in expired", async () => {
    saved = { type: "oauth", access: "dropped", expires: 0 }
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/images/generations`, { method: "POST", body: drawBody })
    expect(res.status).toBe(401)
    expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
    expect(fake.state.imageCalls).toHaveLength(0)
  })

  test("another upstream error keeps its status and says what came back", async () => {
    fake.state.imageStatus = 400
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/images/generations`, { method: "POST", body: drawBody })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("refused 400")
  })

  test("a chat still streams after a draw", async () => {
    const loader = await plugin.auth.loader(getAuth)
    await loader.fetch(`${fake.gatewayUrl}/api/v1/images/generations`, { method: "POST", body: drawBody })
    const res = await loader.fetch(`${fake.gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "spark-x", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(200)
    expect(await res.text()).toContain("data: [DONE]")
    expect(fake.state.chatCalls).toHaveLength(1)
    expect(fake.state.imageCalls).toHaveLength(1)
  })
})

describe("videos (Sun QAQ on Discord)", () => {
  // the request magpie's gateway writes for a video (internal/gateway/
  // video.go remoteVideoBody): seconds as a string, the size as MCP's
  // generate_video gives it, a first frame as a data URL
  const frame = "data:image/png;base64,iVBORw0KGgo="
  const start = (body) => loaderFetch("/api/v1/videos", { method: "POST", body: JSON.stringify(body) })
  const loaderFetch = async (path, init) => (await plugin.auth.loader(getAuth)).fetch(`${fake.gatewayUrl}${path}`, init ?? {})

  test("the vendor's video models say they make video, its image models images, its chat models text", async () => {
    const list = await plugin.provider.models({ models: {} }, { auth: saved })
    for (const id of ["seedance-2-0", "seedance-2-0-fast", "seedance-2-5"]) {
      expect(list[id].capabilities.output).toEqual({ text: false, image: false, audio: false, video: true, pdf: false })
      expect(list[id].capabilities.input.image).toBe(true)
      expect(list[id].modalities).toEqual({ input: ["text", "image"], output: ["video"] })
    }
    expect(list["doubao-seedream-5-lite"].capabilities.output.image).toBe(true)
    expect(list["doubao-seedream-5-lite"].capabilities.output.video).toBe(false)
    // a row that lists no kinds stays a chat model
    expect(list["spark-x"].capabilities.output).toEqual({ text: true })
    expect(list["glm-5.3-flash"].capabilities.output).toEqual({ text: true })
  })

  test("the kinds are read where Loomy 2.0's client reads them", () => {
    const m = _internal.modalitiesOf
    expect(m({ capabilities: { output_modalities: ["Video"] } }).outputs).toEqual(["video"])
    expect(m({ modalities: { input: ["text", "image"], output: ["video"] } })).toEqual({ inputs: ["text", "image"], outputs: ["video"] })
    expect(m({ architecture: { output_modalities: ["image"] } }).outputs).toEqual(["image"])
    expect(m({ type: "video" }).outputs).toEqual(["video"])
    expect(m({ type: "chat" })).toEqual({ inputs: undefined, outputs: undefined, added: undefined })
    expect(m({ capabilities: { output_modalities: ["video"] }, modalities: { output: ["text"] } }).outputs).toEqual(["video"])
  })

  test("the flat row /models answers since 2026-11 is read too: type, input_modalities, context_length, max_output_tokens", () => {
    const m = _internal.modalitiesOf
    // the type says what it makes, ahead of a flat output list
    expect(m({ type: "Video", input_modalities: ["text", "image"] })).toEqual({ inputs: undefined, outputs: ["video"], added: ["text", "image"] })
    expect(m({ type: "video", output_modalities: ["text"] }).outputs).toEqual(["video"])
    expect(m({ type: "chat", output_modalities: ["text"] }).outputs).toEqual(["text"])
    // the client's own lists come first
    expect(m({ capabilities: { input_modalities: ["text"] }, input_modalities: ["text", "image"] })).toEqual({ inputs: ["text"], outputs: undefined, added: undefined })
    const row = { id: "flat-chat", type: "chat", name: "Flat Chat · x2.0", context_length: 262144, max_output_tokens: 4096, input_modalities: ["text"] }
    expect(_internal.catalogModel(row).config.limit).toEqual({ context: 262144, output: 4096 })
    // a flat input list that leaves image out (qwen-3.8-max reads images
    // but is listed as text) doesn't take image away from what was known
    const was = { capabilities: { temperature: true, toolcall: true, input: { text: true, image: true }, output: { text: true }, attachment: true } }
    const listed = _internal.listedModel(was, _internal.catalogModel(row), row)
    expect(listed.capabilities.input).toEqual({ text: true, image: true })
    expect(listed.capabilities.attachment).toBe(true)
    expect(listed.capabilities.output).toEqual({ text: true })
    expect(listed.limit).toEqual({ context: 262144, output: 4096 })
  })

  test("a start goes to /videos as Loomy's client asks: 720p, audio, the first frame", async () => {
    const res = await start({ model: "seedance-2-0", prompt: "  a cat on a skateboard ", seconds: "5", size: "16:9", input_reference: frame })
    expect(res.status).toBe(200)
    const task = await res.json()
    expect(task.id).toBe("video-1abc_DEF")
    expect(task.status).toBe("queued")
    expect(fake.state.videoCalls).toHaveLength(1)
    const call = fake.state.videoCalls[0]
    expect(call.method).toBe("POST")
    expect(call.body).toEqual({
      model: "seedance-2-0",
      prompt: "a cat on a skateboard",
      size: "720p",
      seconds: 5,
      generate_audio: true,
      frame_images: [{ type: "image_url", image_url: { url: frame }, frame_type: "first_frame" }],
    })
    expect(call.headers.token).toBe(fake.state.session)
    expect(call.headers.authorization).toBe(`Bearer ${fake.state.session}`)
    expect(call.headers["content-type"]).toBe("application/json;charset=utf-8")
    expect(call.headers["x-loomy-client"]).toBe("loomy-desktop/2.0.0")
    expect(call.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/)
    expect(call.headers["x-loomy-kernel"]).toBeUndefined()
  })

  test("a start with no size or seconds asks for 720p and the model's length", async () => {
    await start({ model: "seedance-2-5", prompt: "rain", generate_audio: false })
    expect(fake.state.videoCalls[0].body).toEqual({ model: "seedance-2-5", prompt: "rain", size: "720p", generate_audio: false })
  })

  test("what Loomy doesn't make is refused here, before anything is sent", async () => {
    for (const [body, status, says] of [
      [{ model: "seedance-2-0", prompt: "x", size: "9:16" }, 400, "720p"],
      [{ model: "seedance-2-0-fast", prompt: "x", size: "1080p" }, 400, "最高支持 720p"],
      [{ model: "seedance-2-0", prompt: "x", seconds: "3" }, 400, "4 到 15"],
      [{ model: "seedance-2-0", prompt: "x", seconds: "16" }, 400, "4 到 15"],
      [{ model: "seedance-2-0", prompt: "x", last_frame: frame }, 400, "首帧"],
      [{ model: "seedance-2-0", prompt: "x", reference_images: [frame] }, 400, "首帧"],
      [{ model: "seedance-2-0" }, 400, "提示词"],
      [{ prompt: "x" }, 400, "model"],
      [{ model: "seedance-2-0", prompt: "x", input_reference: `data:image/png;base64,${"A".repeat(3 * 1024 * 1024)}` }, 413, "3 MiB"],
    ]) {
      const res = await start(body)
      expect(res.status).toBe(status)
      expect((await res.json()).error.message).toContain(says)
    }
    expect(fake.state.videoCalls).toHaveLength(0)
    // 1080p is there for a model that isn't Fast
    expect((await start({ model: "seedance-2-0", prompt: "x", size: "1920x1080" })).status).toBe(200)
    expect(fake.state.videoCalls[0].body.size).toBe("1920x1080")
  })

  test("a status read is the task, with Loomy's states as magpie reads them", async () => {
    const { id } = await (await start({ model: "seedance-2-0", prompt: "x" })).json()
    for (const [next, status, message] of [
      [{ status: "acceptance_unknown" }, "in_progress"],
      [{ status: "in_progress", progress: 40 }, "in_progress"],
      [{ status: "failed", error: { code: "content_policy", message: "内容不合规" } }, "failed", "内容不合规"],
      [{ status: "cancelled", error: null }, "failed", "已取消"],
      [{ status: "expired", error: null }, "failed", "已过期"],
      [{ status: "completed", error: null, seconds: 5 }, "completed"],
    ]) {
      fake.state.videoNext = next
      const res = await loaderFetch(`/api/v1/videos/${id}`)
      expect(res.status).toBe(200)
      const task = await res.json()
      expect(task.id).toBe(id)
      expect(task.status).toBe(status)
      if (message) expect(task.error.message).toContain(message)
      else expect(task.error ?? null).toBeNull()
    }
    const last = fake.state.videoCalls.at(-1)
    expect(last.method).toBe("GET")
    expect(last.headers.authorization).toBe(`Bearer ${fake.state.session}`)
  })

  test("the content is the mp4, read through the redirect without the session", async () => {
    const { id } = await (await start({ model: "seedance-2-0", prompt: "x" })).json()
    for (const how of ["mp4", "redirect"]) {
      fake.state.videoContent = how
      fake.state.videoCalls = []
      const res = await loaderFetch(`/api/v1/videos/${id}/content`)
      expect(res.status).toBe(200)
      expect(res.headers.get("content-type")).toBe("video/mp4")
      const bytes = new Uint8Array(await res.arrayBuffer())
      expect(new TextDecoder().decode(bytes.slice(4, 8))).toBe("ftyp")
      if (how === "redirect") {
        expect(fake.state.videoCalls.map((c) => c.path)).toEqual([`/api/v1/videos/${id}/content`, `/cdn/${id}.mp4`])
        expect(fake.state.videoCalls[1].headers.authorization).toBeUndefined()
        expect(fake.state.videoCalls[1].headers.token).toBeUndefined()
      }
    }
  })

  test("a redirect to a private address is not followed", async () => {
    const { id } = await (await start({ model: "seedance-2-0", prompt: "x" })).json()
    fake.state.videoContent = "redirect-private"
    const res = await loaderFetch(`/api/v1/videos/${id}/content`)
    expect(res.status).toBe(502)
    expect((await res.json()).error.message).toContain("下载地址不可用")
    expect(_internal.publicHttps("https://cdn.example.com/a.mp4")).toBe(true)
    for (const bad of ["http://cdn.example.com/a.mp4", "https://10.0.0.2/a", "https://192.168.1.2/a", "https://[::1]/a", "https://foo.localhost/a"])
      expect(_internal.publicHttps(bad)).toBe(false)
  })

  test("JSON where the video should be is no video: a lapsed session says so", async () => {
    const { id } = await (await start({ model: "seedance-2-0", prompt: "x" })).json()
    fake.state.videoContent = { code: "100002", desc: "登录已失效，请重新登录" }
    let res = await loaderFetch(`/api/v1/videos/${id}/content`)
    expect(res.status).toBe(401)
    expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
    fake.state.videoContent = { code: "000000", desc: "ok" }
    res = await loaderFetch(`/api/v1/videos/${id}/content`)
    expect(res.status).toBe(502)
    expect((await res.json()).error.message).toContain("没有给出视频文件")
  })

  test("a dropped session's 100002 is a 401 that says the sign-in expired", async () => {
    saved = { type: "oauth", access: "dropped", expires: 0 }
    const res = await start({ model: "seedance-2-0", prompt: "x" })
    expect(res.status).toBe(401)
    expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
  })

  test("a refusal keeps its status and says what came back; a bare 403 is no sign-in verdict", async () => {
    fake.state.videoStatus = 400
    let res = await start({ model: "seedance-2-0", prompt: "x" })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("refused 400")
    fake.state.videoStatus = 403
    res = await start({ model: "seedance-2-0", prompt: "x" })
    expect(res.status).toBe(502)
    expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
  })

  test("an id that isn't Loomy's never goes upstream", async () => {
    for (const path of ["/api/v1/videos/..%2Fmodels", "/api/v1/videos/task-1/content"]) {
      const res = await loaderFetch(path)
      expect(res.status).toBe(404)
    }
    expect(fake.state.videoCalls).toHaveLength(0)
  })
})

describe("checkin (plugins#2489)", () => {
  const withWeb = () => (saved = { ...saved, webSession: fake.state.webSession })
  const sent = () => fake.state.checkInCalls.map((c) => JSON.parse(c.body))

  test("checks in on the website with the cookie and Beijing's day", async () => {
    withWeb()
    const result = await plugin.auth.checkin(getAuth)
    expect(fake.state.checkInCalls).toHaveLength(1)
    const call = fake.state.checkInCalls[0]
    expect(call.method).toBe("POST")
    expect(call.path).toBe("/api/workspace/points/daily-check-in")
    expect(call.headers.cookie).toBe("loomy_web_session=web-sess-1")
    expect(call.headers["content-type"]).toBe("application/json")
    // the gateway session never goes to the website
    expect(call.headers.token).toBeUndefined()
    expect(call.headers.authorization).toBeUndefined()
    const today = _internal.businessDate()
    expect(sent()).toEqual([{ businessDate: today }])
    expect(fake.state.checkedIn[today]).toBe(true)
    // confirmed for the day by the vendor's own reply, with what it said
    expect(result.outcome).toBe("done")
    expect(result.message).toContain(today)
    expect(result.message).toContain("5000")
    expect(result.until).toBe(new Date(Date.parse(`${today}T16:00:00Z`)).toISOString())
    // the old gateway press, whose success credited nothing, isn't sent
    expect(fake.state.firstLoginCalls).toBe(0)
  })

  // the reply names the day's state: a repeat answers the same claimed /
  // 5000 / the day, so it is the day confirmed again, never a second grant
  test("a repeat is done, not a new claim", async () => {
    withWeb()
    const first = await plugin.auth.checkin(getAuth)
    const again = await plugin.auth.checkin(getAuth)
    expect(fake.state.checkInCalls).toHaveLength(2)
    for (const r of [first, again]) {
      expect(r.outcome).toBe("done")
      expect(r.credit).toBeUndefined()
    }
    expect(again.message).toBe(first.message)
  })

  // the issue's case: the gateway answers first-login with success while
  // its records hold nothing earned today and the day's debits come from
  // the permanent wallet. An account without the website cookie fails
  // saying what it lacks, and sends nothing
  test("no website session: failed, nothing sent, never 「已签到」", async () => {
    const earned = await (
      await fetch(`${fake.gatewayUrl}/api/v1/points/records?recordType=earned`, { headers: { token: saved.access, Authorization: `Bearer ${saved.access}` } })
    ).json()
    expect(earned.data.list.every((r) => r.dailyCycleDate === "2026-12-13")).toBe(true)
    const debits = await (await fetch(`${fake.gatewayUrl}/api/v1/points/records`, { headers: { token: saved.access, Authorization: `Bearer ${saved.access}` } })).json()
    expect(debits.data.list[0]).toMatchObject({ consumeSource: "permanent", dailyCycleDate: "" })
    for (const webSession of [undefined, "", "   ", "a b; c"]) {
      saved = { ...saved, webSession }
      const result = await plugin.auth.checkin(getAuth)
      expect(result.outcome).toBe("failed")
      expect(result.message).toContain("loomy_web_session")
      expect(result.message).not.toContain("已签到")
    }
    expect(fake.state.checkInCalls).toHaveLength(0)
    expect(fake.state.firstLoginCalls).toBe(0)
  })

  test("a website that refuses the cookie fails and keeps the sign-in", async () => {
    saved = { ...saved, webSession: "stale" }
    const result = await plugin.auth.checkin(getAuth)
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("HTTP 401")
    expect(result.message).toContain("loomy_web_session")
    expect(result.signIn).toBeUndefined()
  })

  // the reporter's bytes: {} with the cookie is 400 INVALID_REQUEST; the
  // plugin always sends businessDate, so this is the vendor changing its mind
  test("a 400 INVALID_REQUEST says so, not done", async () => {
    withWeb()
    fake.state.checkInReply = { status: 400, body: JSON.stringify({ success: false, error: { code: "INVALID_REQUEST" } }) }
    const result = await plugin.auth.checkin(getAuth)
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("HTTP 400")
    expect(result.message).toContain("INVALID_REQUEST")
  })

  test("a 200 that doesn't confirm today is not done", async () => {
    withWeb()
    const today = _internal.businessDate()
    const replies = [
      { success: false, data: { dailyCheckIn: { status: "claimed", amount: 5000, businessDate: today } } },
      { success: true },
      { success: true, data: { dailyCheckIn: { status: "available", amount: 5000, businessDate: today } } },
      { success: true, data: { dailyCheckIn: { status: "claimed", amount: 5000, businessDate: "2026-12-13" } } },
      { code: "000000", desc: "ok", data: { dailyBalance: 5000 } },
    ]
    for (const body of replies) {
      fake.state.checkInReply = { status: 200, body: JSON.stringify(body) }
      const result = await plugin.auth.checkin(getAuth)
      expect(result.outcome).toBe("failed")
      expect(result.message).toContain("未确认")
    }
  })

  test("a login redirect is a stale cookie, not a check-in", async () => {
    withWeb()
    fake.state.checkInReply = { status: 302, type: "text/html", body: "" }
    const result = await plugin.auth.checkin(getAuth)
    expect(result.outcome).toBe("failed")
    expect(result.message).toContain("HTTP 302")
  })

  test("a pasted Cookie header or name=value is cut to the value", () => {
    expect(_internal.webSessionOf("abc123")).toBe("abc123")
    expect(_internal.webSessionOf("loomy_web_session=abc123")).toBe("abc123")
    expect(_internal.webSessionOf("x=1; loomy_web_session=abc123; y=2")).toBe("abc123")
    expect(_internal.webSessionOf("x=1; y=2")).toBe("")
    expect(_internal.webSessionOf("abc\r\n123")).toBe("")
  })

  test("a signed-out account throws", async () => {
    saved = { type: "oauth", access: "", webSession: fake.state.webSession }
    await expect(plugin.auth.checkin(getAuth)).rejects.toThrow(/未登录/)
  })
})

// Beijing's day from the instant, in whatever zone the machine is in (the
// suite runs under TZ=UTC, Pacific/Kiritimati and Pacific/Pago_Pago)
describe("businessDate is Beijing's day", () => {
  afterEach(() => setSystemTime())

  test("the day turns at 16:00 UTC", () => {
    expect(_internal.businessDate(Date.parse("2026-12-14T15:59:59.999Z"))).toBe("2026-12-14")
    expect(_internal.businessDate(Date.parse("2026-12-14T16:00:00.000Z"))).toBe("2026-12-15")
    expect(_internal.businessDate(Date.parse("2026-12-13T16:00:00.000Z"))).toBe("2026-12-14")
    // a year's turn
    expect(_internal.businessDate(Date.parse("2026-12-31T16:00:00.000Z"))).toBe("2027-01-01")
  })

  test("the check-in sends Beijing's day on each side of its midnight", async () => {
    saved = { ...saved, webSession: fake.state.webSession }
    for (const [at, day] of [
      ["2026-12-14T15:59:59.000Z", "2026-12-14"],
      ["2026-12-14T16:00:01.000Z", "2026-12-15"],
      // 08:00 UTC-11 on 12-13 is already the 14th in Beijing
      ["2026-12-13T19:00:00.000Z", "2026-12-14"],
      // 23:00 UTC+14 on 12-14 is still the 14th in Beijing
      ["2026-12-14T09:00:00.000Z", "2026-12-14"],
    ]) {
      setSystemTime(new Date(at))
      const result = await plugin.auth.checkin(getAuth)
      expect(JSON.parse(fake.state.checkInCalls.at(-1).body)).toEqual({ businessDate: day })
      expect(result.outcome).toBe("done")
      expect(result.message).toContain(day)
    }
  })
})

describe("sign-in keeps the website session (plugins#2489)", () => {
  test("SMS and paste keep it; left empty, the account has none", async () => {
    const sms = plugin.auth.methods.find((m) => m.label.includes("SMS"))
    const paste = plugin.auth.methods.find((m) => m.label.includes("Paste"))
    for (const m of [sms, paste]) {
      const p = m.prompts.find((x) => x.key === "webSession")
      expect(p.type).toBe("password")
      expect(p.required).toBe(false)
      expect(p.validate("")).toBeUndefined()
      expect(p.validate("loomy_web_session=w1")).toBeUndefined()
      expect(p.validate("a b")).toBeString()
    }
    const flow = await sms.authorize({ phone: "13800138000", webSession: "loomy_web_session=w1" })
    expect((await flow.callback("123456")).webSession).toBe("w1")
    const bare = await sms.authorize({ phone: "13800138000" })
    expect("webSession" in (await bare.callback("123456"))).toBe(false)
    expect((await (await paste.authorize({ session: "s", webSession: "w2" })).callback()).webSession).toBe("w2")
    expect(await paste.authorize({ session: "s", webSession: "a b; c" })).toMatchObject({ type: "failed" })
  })

  // plugins#2764: an account signed in already gets a web session without a
  // new sign-in: magpie hands a sign-in again its saved sign-in
  // (ctx.account), and this keeps all of it but the web session
  test("Web session only keeps the account and its sign-in, the web session new", async () => {
    const web = plugin.auth.methods.find((m) => m.label.includes("Web session only"))
    expect(web.type).toBe("oauth")
    expect(web.prompts.map((p) => p.key)).toEqual(["webSession"])
    expect(web.prompts[0].required).toBe(true)
    expect(web.prompts[0].validate("")).toBeString()
    expect(web.prompts[0].validate("loomy_web_session=w9")).toBeUndefined()
    const account = { type: "oauth", refresh: "", access: "gw-1", expires: 1, signedInAt: 2, accountId: "138****8000", uid: "u7", userId: "u7", source: "sms", webSession: "old" }
    const flow = await web.authorize({ webSession: "loomy_web_session=w9; Path=/" }, { account: structuredClone(account) })
    expect(flow.method).toBe("auto")
    expect(await flow.callback()).toEqual({ ...account, type: "success", webSession: "w9" })
    // a new account, or a magpie that hands no account, is told where it goes
    for (const ctx of [undefined, {}, { account: { type: "api", key: "k" } }]) {
      const r = await web.authorize({ webSession: "w9" }, ctx)
      expect(r.type).toBe("failed")
      expect(r.error).toContain("⋯ › 重新登录")
    }
    expect(await web.authorize({ webSession: "" }, { account })).toMatchObject({ type: "failed" })
    expect(await web.authorize({ webSession: "a b; c" }, { account })).toMatchObject({ type: "failed" })
  })

  test("a check-in without a web session, or with a stale one, names Web session only", async () => {
    const getAuth = async () => ({ ...saved, webSession: undefined })
    const none = await plugin.auth.checkin(getAuth)
    expect(none.outcome).toBe("failed")
    expect(none.message).toContain("只更新网页会话")
  })
})

describe("models", () => {
  test("the catalog, with rates split out of the names", async () => {
    const p = { models: {} }
    const list = await plugin.provider.models(p, { auth: saved })
    expect(Object.keys(list)).toEqual(["spark-x", "deepseek-v4-flash", "glm-5.3-flash", "plain", "doubao-seedream-5-lite", "seedance-2-0", "seedance-2-0-fast", "seedance-2-5"])
    expect(list["spark-x"].rate).toBe("x0.1")
    expect(list["spark-x"].name).toBe("Spark X2.5")
    expect(list["spark-x"].reasoning).toBe(true)
    expect(list["spark-x"].tool_call).toBe(true)
    expect(list["deepseek-v4-flash"].rate).toBe("x3.0")
    expect(list["glm-5.3-flash"].modalities).toEqual({ input: ["text", "image"], output: ["text"] })
    expect(list["plain"].rate).toBeUndefined()
    expect(list["plain"].name).toBe("No Suffix At All")
    expect(list[Symbol.for("magpie.fellBack")]).toBeUndefined()
  })

  // Archivemylife on X (agy-cli's sibling): a list that isn't the account's
  // own, handed back as if it were, dropped the models the user picked
  test("a refusal in a 200 gives the static table marked as not the account's", async () => {
    fake.state.modelsCode = "100500"
    const p = { models: { ..._internal.STATIC_MODELS } }
    const list = await plugin.provider.models(p, { auth: saved })
    expect(Object.keys(list)).toEqual(Object.keys(_internal.STATIC_MODELS))
    expect(list[Symbol.for("magpie.fellBack")]).toBe(true)
  })

  // plugins#2273: Loomy answers an id it no longer lists with spark-x2.6-low
  // and a 200, so the static ids of 2026-10 went out as DeepSeek, MiniMax,
  // Kimi… and were answered by Spark. Once the account's list is read, a
  // static id it doesn't name is gone; auto (Loomy's router) and the
  // user's own models stay.
  test("a static id the account's list doesn't name isn't offered (plugins#2273)", async () => {
    const p = { models: { ..._internal.STATIC_MODELS, "my-own": { name: "Mine" } } }
    const list = await plugin.provider.models(p, { auth: saved })
    expect(Object.keys(list).sort()).toEqual(["auto", "deepseek-v4-flash", "doubao-seedream-5-lite", "glm-5.3-flash", "my-own", "plain", "seedance-2-0", "seedance-2-0-fast", "seedance-2-5", "spark-x"])
    for (const gone of ["DeepSeek-V4.1-Flash", "deepseek-v4-flash-0731", "MiniMax-M3", "Kimi-k2.6", "qwen-3.8-max", "GLM-5.3-Flash", "qwen3.8-flash", "mimo-v2.5"])
      expect(list[gone]).toBeUndefined()
    expect(list[Symbol.for("magpie.fellBack")]).toBeUndefined()
  })

  test("an empty list keeps what was given, marked as not the account's", async () => {
    const real = globalThis.fetch
    globalThis.fetch = (input, init) =>
      String(input?.url ?? input).endsWith("/api/v1/models")
        ? Promise.resolve(new Response(JSON.stringify({ object: "list", data: [] }), { headers: { "content-type": "application/json" } }))
        : real(input, init)
    try {
      const p = { models: { ..._internal.STATIC_MODELS } }
      const list = await plugin.provider.models(p, { auth: saved })
      expect(Object.keys(list)).toEqual(Object.keys(_internal.STATIC_MODELS))
      expect(list[Symbol.for("magpie.fellBack")]).toBe(true)
    } finally {
      globalThis.fetch = real
    }
  })

  // plugins#1141: the host reads a listed model by OpenCode's shape
  // (capabilities.input.image, capabilities.reasoning, capabilities.toolcall),
  // so the vendor's vision and reasoning go there too.
  test("the vendor's capabilities, in the shape the host reads", async () => {
    const p = { models: { "deepseek-v4-flash": { id: "deepseek-v4-flash", name: "DS", limit: { context: 1000000, output: 64000 }, capabilities: { temperature: true, reasoning: false, attachment: false, toolcall: true, input: { text: true, image: false }, output: { text: true } }, api: { id: "deepseek-v4-flash", npm: "@ai-sdk/openai-compatible" } } } }
    const list = await plugin.provider.models(p, { auth: saved })
    expect(list["glm-5.3-flash"].capabilities.input.image).toBe(true)
    expect(list["glm-5.3-flash"].capabilities.attachment).toBe(true)
    expect(list["spark-x"].capabilities.reasoning).toBe(true)
    expect(list["spark-x"].capabilities.toolcall).toBe(true)
    expect(list["spark-x"].capabilities.input.image).toBe(false)
    // what the vendor doesn't say keeps what was known of the model
    expect(list["deepseek-v4-flash"].limit.context).toBe(1000000)
    expect(list["deepseek-v4-flash"].api.npm).toBe("@ai-sdk/openai-compatible")
    expect(list["deepseek-v4-flash"].rate).toBe("x3.0")
  })
})

describe("usage", () => {
  test("the two wallets as windows", async () => {
    const usage = await plugin.auth.usage(getAuth)
    // a clean read says nothing about the sign-in, so magpie can clear a lapse
    expect(usage.signIn).toBeUndefined()
    const daily = usage.windows.find((w) => w.name === "每日赠送积分")
    // the vendor's own numbers: spent = dailyLimitPoints - dailyRemainingPoints
    // magpie reads `used` as the share spent (0–100) and `amount` as the
    // credits spent of `limit` (plugins#889)
    expect(daily.limit).toBe(5000)
    expect(daily.amount).toBe(5000 - fake.state.dailyBalance)
    expect(daily.used).toBe((100 * (5000 - fake.state.dailyBalance)) / 5000)
    expect(daily.unit).toBe("credits")
    expect(daily.resetsAt).toBeGreaterThan(Date.now())
    const permanent = usage.windows.find((w) => w.name === "永久积分")
    expect(permanent.display).toBe("5000 credits")
  })

  test("routing reads the two wallets added up, so permanent credits keep an account going after the daily ones run out (gocccy0 on X)", async () => {
    const realFetch = globalThis.fetch
    const reply = (data) => (input, init) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input)
      if (String(url).includes("/api/v2/points/records"))
        return new Response(JSON.stringify({ code: "000000", desc: "ok", data: { ...data, list: [], total: 0 } }), { status: 200 })
      return realFetch(input, init)
    }
    const read = async (data) => {
      globalThis.fetch = reply(data)
      return (await plugin.auth.usage(getAuth)).windows
    }
    // routing skips a window set aside: exactly one may stop the account
    const counted = (ws) => ws.filter((w) => !w.aside)
    try {
      // the daily credits all spent, 1,200 permanent left: not used up
      let ws = await read({ balance: 1200, dailyBalance: 0, dailyLimitPoints: 5000, dailyRemainingPoints: 0 })
      expect(counted(ws)).toHaveLength(1)
      let total = counted(ws)[0]
      expect(total).toMatchObject({ name: "积分合计", amount: 5000, limit: 6200, unit: "credits" })
      expect(total.used).toBeCloseTo((100 * 5000) / 6200)
      expect(total.used).toBeLessThan(100)
      // the daily wallet at 100% is shown, set aside
      expect(ws.find((w) => w.name === "每日赠送积分")).toMatchObject({ used: 100, aside: true })
      expect(ws.find((w) => w.name === "永久积分")).toMatchObject({ display: "1200 credits", aside: true })
      // nothing of the daily wallet left: nothing lapses at midnight, so the
      // total names no reset and smart routing puts accounts whose reset
      // loses credits ahead of it (plugins#1153); the daily wallet beside it
      // still shows midnight
      expect(total.runsOutAt).toBeUndefined()
      expect(total.resetsAt).toBeUndefined()
      expect(total.span).toBeUndefined()
      expect(ws.find((w) => w.name === "每日赠送积分").resetsAt).toBe(_internal.beijingMidnight())

      // both gone: used up, back at Beijing midnight
      ws = await read({ balance: 0, dailyBalance: 0, dailyLimitPoints: 5000, dailyRemainingPoints: 0 })
      expect(counted(ws)[0]).toMatchObject({ used: 100, amount: 5000, limit: 5000 })
      expect(counted(ws)[0].resetsAt).toBe(_internal.beijingMidnight())

      // 3,000 daily credits left are lost at midnight: runsOutAt / runsOut
      ws = await read({ balance: 1200, dailyBalance: 3000, dailyLimitPoints: 5000, dailyRemainingPoints: 3000 })
      total = counted(ws)[0]
      expect(total).toMatchObject({ amount: 2000, limit: 6200, runsOut: 3000, span: 86400 })
      expect(total.runsOutAt).toBe(_internal.beijingMidnight())

      // without the limit pair the daily wallet is what is left: the total
      // is a balance, used up only when both are 0
      ws = await read({ balance: 1200, dailyBalance: 0 })
      expect(counted(ws)).toHaveLength(1)
      expect(counted(ws)[0]).toMatchObject({ name: "积分合计", used: 0, amount: 0, limit: 1200 })
      ws = await read({ balance: 0, dailyBalance: 0 })
      expect(counted(ws)[0]).toMatchObject({ used: 100, limit: 0 })
      ws = await read({ balance: 1200, dailyBalance: 800 })
      expect(counted(ws)[0]).toMatchObject({ used: 0, limit: 2000, runsOut: 800 })

      // only the permanent balance told: it alone is the total, no reset
      ws = await read({ balance: 1200 })
      total = counted(ws)[0]
      expect(total).toMatchObject({ used: 0, limit: 1200 })
      expect(total.resetsAt).toBeUndefined()
      expect(total.runsOutAt).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a fresh daily wallet reads as nothing spent, and an empty one as all of it (plugins#889)", async () => {
    const realFetch = globalThis.fetch
    const reply = (limit, remaining) => (input, init) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input)
      if (String(url).includes("/api/v2/points/records"))
        return new Response(JSON.stringify({ code: "000000", desc: "ok", data: { balance: 5000, dailyBalance: remaining, dailyLimitPoints: limit, dailyRemainingPoints: remaining, list: [], total: 0 } }), { status: 200 })
      return realFetch(input, init)
    }
    const daily = async (limit, remaining) => {
      globalThis.fetch = reply(limit, remaining)
      return (await plugin.auth.usage(getAuth)).windows.find((w) => w.name === "每日赠送积分")
    }
    try {
      // a cap of 4 credits must not hold an account that has spent none
      expect(await daily(5000, 5000)).toMatchObject({ used: 0, amount: 0, limit: 5000 })
      expect(await daily(5000, 0)).toMatchObject({ used: 100, amount: 5000, limit: 5000 })
      // a zero allowance is no share spent, never NaN
      expect(await daily(0, 0)).toMatchObject({ used: 0, amount: 0, limit: 0 })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("a daily wallet without the limit pair is an amount without a limit", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (input, init) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input)
      if (String(url).includes("/api/v2/points/records"))
        return new Response(JSON.stringify({ code: "000000", desc: "ok", data: { balance: 5000, dailyBalance: 3000, list: [], total: 0 } }), { status: 200 })
      return realFetch(input, init)
    }
    try {
      const usage = await plugin.auth.usage(getAuth)
      const daily = usage.windows.find((w) => w.name === "每日赠送积分")
      expect(daily.limit).toBeUndefined()
      expect(daily.display).toBe("3000 credits")
      // a reply with only the limit/remaining pair still shows the daily
      // wallet (remaining IS its number), without dailyBalance
      globalThis.fetch = (input, init) => {
        const url = typeof input === "string" ? input : String(input?.url ?? input)
        if (String(url).includes("/api/v2/points/records"))
          return new Response(JSON.stringify({ code: "000000", desc: "ok", data: { dailyLimitPoints: 5000, dailyRemainingPoints: 4200, list: [] } }), { status: 200 })
        return realFetch(input, init)
      }
      try {
        const pairOnly = await plugin.auth.usage(getAuth)
        const dw = pairOnly.windows.find((w) => w.name === "每日赠送积分")
        expect(dw).toBeTruthy()
        // 800 spent of 5,000: 16% used, 800 credits spent (plugins#889) —
        // not 800% and not the 4,200 left
        expect(dw.used).toBe(16)
        expect(dw.amount).toBe(800)
        expect(dw.limit).toBe(5000)
        expect(pairOnly.windows.find((w) => w.name === "永久积分")).toBeUndefined()
      } finally {
        globalThis.fetch = realFetch
      }
      // a reply with neither balance field is an error, not a confident zero
      globalThis.fetch = (input, init) => {
        const url = typeof input === "string" ? input : String(input?.url ?? input)
        if (String(url).includes("/api/v2/points/records"))
          return new Response(JSON.stringify({ code: "000000", desc: "ok", data: { records: [] } }), { status: 200 })
        return realFetch(input, init)
      }
      try {
        const missing = await plugin.auth.usage(getAuth)
        expect(missing.error).toContain("没有返回余额字段")
      } finally {
        globalThis.fetch = realFetch
      }
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

describe("unreadable body (#2342)", () => {
  test("a body that cannot be read is not reported as empty", async () => {
    const real = globalThis.fetch
    globalThis.fetch = async () => ({
      status: 500,
      ok: false,
      text: async () => { throw new Error("socket hang up") },
    })
    try {
      await expect(_internal.tokenRequest("GET", "/api/v1/models", "sess")).rejects.toThrow(/响应读不出来：socket hang up/)
    } finally {
      globalThis.fetch = real
    }
  })

  test("a 401 that cannot be read is the gateway's refusal, not a lapsed sign-in", async () => {
    const real = globalThis.fetch
    globalThis.fetch = async () => ({
      status: 401,
      ok: false,
      text: async () => { throw new Error("socket hang up") },
    })
    try {
      let caught
      try {
        await _internal.tokenRequest("GET", "/api/v1/models", "sess")
      } catch (e) {
        caught = e
      }
      expect(caught?.signIn).toBeUndefined()
      expect(String(caught?.message ?? "")).toContain("不是登录失效")
      expect(String(caught?.message ?? "")).toContain("响应读不出来：socket hang up")
    } finally {
      globalThis.fetch = real
    }
  })

  test("an empty body is still just the status", async () => {
    const real = globalThis.fetch
    globalThis.fetch = async () => new Response("", { status: 500 })
    try {
      let caught
      try {
        await _internal.tokenRequest("GET", "/api/v1/models", "sess")
      } catch (e) {
        caught = e
      }
      expect(String(caught?.message ?? "")).toMatch(/HTTP 500/)
      expect(String(caught?.message ?? "")).not.toContain("读不出来")
    } finally {
      globalThis.fetch = real
    }
  })
})

describe("signature", () => {
  test("the 9-part HMAC string matches the client's shape", () => {
    const headers = _internal.signHeaders("POST", "/login/phone/sendMsgCode", '{"a":1}')
    expect(headers.Authorization).toMatch(/^account 2thryby66wxi53sk:[A-Za-z0-9+/=]+$/)
    expect(headers.Date).toMatch(/GMT$/)
    expect(headers.Nonce).toMatch(/^[0-9a-f-]{36}$/)
    expect(headers["Content-MD5"]).toBe(_internal.contentMD5('{"a":1}'))
    // no body: no MD5 header, and the empty part sits in the string
    const empty = _internal.signHeaders("GET", "/x", "")
    expect(empty["Content-MD5"]).toBeUndefined()
  })

  test("paths are escaped and trailing slashes dropped", () => {
    expect(_internal.escapedPath("/login/phone/sendMsgCode")).toBe("/login/phone/sendMsgCode")
    expect(_internal.escapedPath("a/b/")).toBe("/a/b")
    expect(_internal.escapedPath("/带中文/段")).toBe(`/${encodeURIComponent("带中文")}/${encodeURIComponent("段")}`)
  })
})

describe("helpers", () => {
  test("phone normalization", () => {
    expect(_internal.normalizePhone("13800138000")).toBe("13800138000")
    expect(_internal.normalizePhone("+86 138-0013-8000")).toBe("13800138000")
    expect(_internal.normalizePhone("8613800138000")).toBe("13800138000")
    expect(_internal.normalizePhone("12345")).toBeNull()
    expect(_internal.normalizePhone("12800138000")).toBeNull() // second digit not 3-9
  })

  test("rate suffix split", () => {
    expect(_internal.splitRateSuffix("DeepSeek V4 Flash 0731 (x3.0)")).toEqual({ name: "DeepSeek V4 Flash 0731", rate: "x3.0" })
    expect(_internal.splitRateSuffix("GLM 5.3 Flash(x0.8)")).toEqual({ name: "GLM 5.3 Flash", rate: "x0.8" })
    expect(_internal.splitRateSuffix("Spark X2.5 （x0.1）")).toEqual({ name: "Spark X2.5", rate: "x0.1" })
    expect(_internal.splitRateSuffix("限时免费")).toEqual({ name: "限时免费", rate: undefined })
    expect(_internal.splitRateSuffix("Model (free)")).toEqual({ name: "Model (free)", rate: undefined })
  })
})

// ── 「内容太长了」的分流 ────────────────────────────────────────────────
//
// 上游这条 400 不含「上下文」：v0.1.2189 之前的 magpie 的 tooLongRe 认不出，
// 这笔 try 就被当成错误、账号被休息、组里其它成员一次没被问，整轮失败。
// 这里只改写文案（状态码不变），让旧宿主也能认成 overflow；
// v0.1.2189 起宿主自己认得，这是给旧宿主的兜底。

describe("a 400 that says the content is too long", () => {
  // magpie `internal/gateway/gateway.go` 的 tooLongRe 中文两条 —— 逐字抄，改这里等于改契约
  const tooLongRe = /上下文(长度)?(超|过长)|超(过|出)(了)?(模型)?(的)?(最大)?上下文/
  const vendor = "内容太长了，请精简输入或开启新对话"

  test("改写成 tooLongRe 认得的说法，状态码保持 400", async () => {
    const out = _internal.retryableRefusal(400, JSON.stringify({ error: { message: vendor } }))
    expect(out).not.toBeNull()
    expect(out.status).toBe(400)
    const body = await out.text()
    expect(body).toMatch(tooLongRe)
    expect(body).not.toContain("内容太长")
  })

  test("413 与 422 同办，状态码不变", async () => {
    for (const status of [413, 422]) {
      const out = _internal.retryableRefusal(status, vendor)
      expect(out.status).toBe(status)
      expect(await out.text()).toMatch(tooLongRe)
    }
  })

  test("别的 400 不碰", () => {
    expect(_internal.retryableRefusal(400, JSON.stringify({ error: { message: "invalid api key" } }))).toBeNull()
  })

  test("不是 400/413/422 的不碰（2xx 是 SSE 干流）", () => {
    expect(_internal.retryableRefusal(200, vendor)).toBeNull()
    expect(_internal.retryableRefusal(429, vendor)).toBeNull()
    expect(_internal.retryableRefusal(500, vendor)).toBeNull()
  })
})

describe("JSON import and JSON paste sign-in (yetone/magpie#10795)", () => {
  test("auth.same matches accounts by userId/uid or identical session token", () => {
    expect(plugin.auth.same({ access: "a", userId: "u1" }, { access: "b", uid: "u1" })).toBe(true)
    expect(plugin.auth.same({ access: "same-tok" }, { access: "same-tok", accountId: "138****8000" })).toBe(true)
    expect(plugin.auth.same({ access: "tok1", userId: "u1" }, { access: "tok1", userId: "u2" })).toBe(false)
    expect(plugin.auth.same({ access: "tok1" }, { access: "tok2" })).toBe(false)
  })

  test("auth.import accepts Loomy desktop auth-session.json, dsh-connect-loomy bundles, and plugin-auth.json", async () => {
    expect(typeof plugin.auth.import).toBe("function")
    expect(plugin.auth.importFrom).toContain("auth-session.json")
    expect(plugin.auth.importFroms.zh).toContain("dsh-connect-loomy")

    const desktopJson = JSON.stringify({
      session: fake.state.session,
      userid: "u-desktop",
      phone: "13800138000",
      updatedAt: 1765000000000,
    })
    const res1 = await plugin.auth.import([desktopJson])
    expect(res1).toHaveLength(1)
    expect(res1[0]).toMatchObject({
      type: "success",
      access: fake.state.session,
      accountId: "138****8000",
      uid: "u-desktop",
      userId: "u-desktop",
      signedInAt: 1765000000000,
      source: "import",
    })

    // dsh-connect-loomy / dsh-connect-desktop bundle with one valid and one expired account
    const bundleJson = JSON.stringify({
      bundle: {
        version: 1,
        accounts: [
          { id: "a1", material: fake.state.session, phone: "13900139000", userId: "u-dsh", addedAt: 1765100000000, webSession: "ws-dsh" },
          { id: "a2", material: "expired-session-token", label: "old-account", userId: "u-old" },
        ],
      },
    })
    const res2 = await plugin.auth.import([bundleJson])
    expect(res2).toHaveLength(2)
    expect(res2[0]).toMatchObject({
      type: "success",
      access: fake.state.session,
      accountId: "139****9000",
      uid: "u-dsh",
      webSession: "ws-dsh",
    })
    expect(res2[1].type).toBe("failed")
    expect(res2[1].accountId).toBe("old-account")
    expect(res2[1].error).toContain("失效")

    // plugin-auth.json map imports only loomy entries and ignores other providers
    const pluginAuth = JSON.stringify({
      loomy: { type: "oauth", access: fake.state.session, accountId: "138****8000", uid: "u-map", webSession: "ws-map" },
      claude: { type: "oauth", access: "never-import-other-provider" },
    })
    const res3 = await plugin.auth.import([pluginAuth])
    expect(res3).toHaveLength(1)
    expect(res3[0]).toMatchObject({ type: "success", access: fake.state.session, uid: "u-map", webSession: "ws-map" })
  })

  test("auth.import rejects malformed or unrecognized JSON cleanly", async () => {
    const bad = await plugin.auth.import(["{not valid json", JSON.stringify({ foo: "bar" })])
    expect(bad).toHaveLength(2)
    expect(bad[0].type).toBe("failed")
    expect(bad[0].error).toContain("JSON 解析失败")
    expect(bad[1].type).toBe("failed")
    expect(bad[1].error).toContain("没有从 JSON 中识别出")
  })

  test("Paste token / JSON accepts a single-account JSON and directs multi-account JSON to file import", async () => {
    const paste = plugin.auth.methods.find((m) => m.label.includes("Paste"))
    const one = await (
      await paste.authorize({
        session: JSON.stringify({ session: fake.state.session, phone: "13800138000", userid: "u-json" }),
        webSession: "ws-pasted",
      })
    ).callback()
    expect(one).toMatchObject({
      type: "success",
      access: fake.state.session,
      accountId: "138****8000",
      uid: "u-json",
      webSession: "ws-pasted",
      source: "json",
    })

    // Re-signing in with the same session preserves existing webSession when blank
    const kept = await (
      await paste.authorize(
        { session: fake.state.session, webSession: "" },
        { account: { type: "oauth", access: fake.state.session, webSession: "ws-kept" } },
      )
    ).callback()
    expect(kept.webSession).toBe("ws-kept")

    const multi = await paste.authorize({
      session: JSON.stringify({ accounts: [{ material: "tok1" }, { material: "tok2" }] }),
    })
    expect(multi.type).toBe("failed")
    expect(multi.error).toContain("从文件导入账号")
  })
})
