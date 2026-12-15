// A chat goes out as MiniMax Code sends one: the account in Authorization,
// the SDK's key a placeholder, MiniMax Code's User-Agent and X-Mavis-*
// headers, the conversation's id from magpie's session.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { MiniMaxCodeAuthPlugin, MiniMaxCodeGlobalAuthPlugin } from "./index.mjs"
import { fakeMiniMax, json } from "./fake.mjs"

let f
afterEach(() => f?.close())

const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000 }
const body = '{"model":"MiniMax-M3.1-Flash-Preview","max_tokens":10,"messages":[{"role":"user","content":"hi"}]}'

test("a chat carries MiniMax Code's headers", async () => {
  f = fakeMiniMax()
  f.route("POST /mavis/api/v1/llm/v1/messages", () => json({ type: "message", content: [] }))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => auth)
  expect(opts.baseURL).toBe(f.origin + "/mavis/api/v1/llm/v1")
  expect(opts.apiKey).toBe("sk-xxx")
  // magpie's chat.headers hook gives the conversation's id
  const out = { headers: {} }
  await hooks["chat.headers"]({ sessionID: "ses_1", model: { providerID: "minimax-code", id: "MiniMax-M3" }, provider: { info: { id: "minimax-code" } } }, out)
  expect(out.headers).toEqual({ "X-Mavis-Session-Id": "ses_1" })
  // as the host sends it: the SDK's key, the hook's headers, the body
  const res = await opts.fetch(opts.baseURL + "/messages", {
    method: "POST",
    headers: new Headers({ "x-api-key": "sk-xxx", "content-type": "application/json", "anthropic-beta": "interleaved-thinking-2025-05-14", ...out.headers }),
    body,
  })
  expect(res.status).toBe(200)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
  const r = f.seen.at(-1)
  expect(r.path).toBe("/mavis/api/v1/llm/v1/messages")
  expect(r.text).toBe(body)
  expect(r.headers.get("authorization")).toBe("Bearer tok")
  expect(r.headers.get("x-api-key")).toBe("sk-xxx")
  expect(r.headers.get("user-agent")).toBe("MiniMaxAgent")
  expect(r.headers.get("x-mavis-agent-id")).toBe("main")
  expect(r.headers.get("x-mavis-session-id")).toBe("ses_1")
  expect(r.headers.get("x-mavis-timezone-offset")).toBe(String(new Date().getTimezoneOffset() * -60))
  expect(r.headers.get("anthropic-version")).toBe("2023-06-01")
  expect(r.headers.get("anthropic-beta")).toBe("interleaved-thinking-2025-05-14")
})

test("chat.headers leaves other providers' requests alone", async () => {
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const out = { headers: {} }
  await hooks["chat.headers"]({ sessionID: "ses_1", model: { providerID: "minimax-code-global" }, provider: { info: { id: "minimax-code-global" } } }, out)
  expect(out.headers).toEqual({})
})

test("a request with no session of its own gets one that stays the same", async () => {
  f = fakeMiniMax()
  f.route("POST /mavis/api/v1/llm/v1/messages", () => json({}))
  const hooks = await MiniMaxCodeGlobalAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => auth)
  await opts.fetch(opts.baseURL + "/messages", { method: "POST", body })
  await opts.fetch(opts.baseURL + "/messages", { method: "POST", body })
  const [a, b] = f.seen.map((r) => r.headers.get("x-mavis-session-id"))
  expect(a).toMatch(/^[0-9a-f-]{36}$/)
  expect(b).toBe(a)
})

test("credits run out is a 429, so another account takes over", async () => {
  f = fakeMiniMax()
  f.route("POST /mavis/api/v1/llm/v1/messages", () => json({ type: "error", error: { type: "permission_error", message: "积分余额不足" } }, 402))
  const opts = await (await MiniMaxCodeAuthPlugin({ client: {} })).auth.loader(async () => auth)
  const res = await opts.fetch(opts.baseURL + "/messages", { method: "POST", body })
  expect(res.status).toBe(429)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
  expect((await res.json()).error).toEqual({ type: "rate_limit_error", message: "usage limit reached: 积分余额不足" })
})

// plugins#2214 (iSaddam): MiniMax's plan-limit 429 names no model, and one
// model refused on it (MiniMax-M4) rested the whole account, the model
// still answering on the credits (MiniMax-M3.1-Flash) with it. Named,
// magpie rests that model alone.
const PLAN_429 = { type: "error", error: { type: "rate_limit_error", message: "已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)" } }

test("a plan-limit refusal names the request's model", async () => {
  f = fakeMiniMax()
  f.route("POST /mavis/api/v1/llm/v1/messages", () => json(PLAN_429, 429))
  const opts = await (await MiniMaxCodeAuthPlugin({ client: {} })).auth.loader(async () => auth)
  const m4 = '{"model":"MiniMax-M4","max_tokens":10,"messages":[{"role":"user","content":"hi"}]}'
  for (const sent of [m4, new TextEncoder().encode(m4), new TextEncoder().encode(m4).buffer]) {
    const res = await opts.fetch(opts.baseURL + "/messages", { method: "POST", body: sent })
    expect(res.status).toBe(429)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect((await res.json()).error).toEqual({ type: "rate_limit_error", message: PLAN_429.error.message + " (model: MiniMax-M4)" })
  }
  // not JSON: the words end with it
  f.route("POST /mavis/api/v1/llm/v1/messages", () => new Response("Token Plan usage limit reached (2056)\n", { status: 429 }))
  expect(await (await opts.fetch(opts.baseURL + "/messages", { method: "POST", body: m4 })).text()).toBe("Token Plan usage limit reached (2056) (model: MiniMax-M4)")
})

test("other refusals don't name the model, nor does a body with none", async () => {
  f = fakeMiniMax()
  const opts = await (await MiniMaxCodeAuthPlugin({ client: {} })).auth.loader(async () => auth)
  // a rate limit, and credits run out, are the account's
  const rate = { type: "error", error: { type: "rate_limit_error", message: "rate limit exceeded (1002)" } }
  f.route("POST /mavis/api/v1/llm/v1/messages", () => json(rate, 429))
  expect((await (await opts.fetch(opts.baseURL + "/messages", { method: "POST", body })).json())).toEqual(rate)
  f.route("POST /mavis/api/v1/llm/v1/messages", () => json({ type: "error", error: { type: "permission_error", message: "积分余额不足" } }, 402))
  expect((await (await opts.fetch(opts.baseURL + "/messages", { method: "POST", body })).json()).error.message).toBe("usage limit reached: 积分余额不足")
  // a body that names no model, or isn't JSON
  f.route("POST /mavis/api/v1/llm/v1/messages", () => json(PLAN_429, 429))
  for (const sent of ['{"messages":[]}', "not json"]) {
    expect((await (await opts.fetch(opts.baseURL + "/messages", { method: "POST", body: sent })).json())).toEqual(PLAN_429)
  }
  // one that names the model already is left alone
  const named = { type: "error", error: { type: "rate_limit_error", message: "MiniMax-M3.1-Flash-Preview: Token Plan 用量上限 (2056)" } }
  f.route("POST /mavis/api/v1/llm/v1/messages", () => json(named, 429))
  expect((await (await opts.fetch(opts.baseURL + "/messages", { method: "POST", body })).json())).toEqual(named)
})

// plugins#2534 (PHLIH): MiniMax Code answers 1008 "insufficient balance"
// for DeepSeek-Flash on an account without an M Plan, while
// MiniMax-M3.1-Flash answers on the same account. Turned into a 429
// "usage limit reached", it read as a rate limit and rested the account
// with every model on it. It is that model's refusal: a 403 that says the
// model isn't available to the account, in words that name no balance,
// credit or quota, which magpie rests for that model alone.
const ds = '{"model":"DeepSeek-Flash","max_tokens":10,"messages":[{"role":"user","content":"hi"}]}'
const UNPAID = "model DeepSeek-Flash is not available to this MiniMax Code account (MiniMax 1008): MiniMax Code serves it with an M Plan (Go, Explore, Build or Scale). The account's other models are not affected."

test("a 1008 refusal is the request's model's, not the account's", async () => {
  f = fakeMiniMax()
  const opts = await (await MiniMaxCodeAuthPlugin({ client: {} })).auth.loader(async () => auth)
  const refusals = [
    () => json({ type: "error", error: { type: "permission_error", message: "insufficient balance (1008)" } }, 402),
    () => json({ type: "error", error: { type: "permission_error", message: "insufficient balance (1008)" } }, 403),
    () => json({ type: "error", error: { type: "rate_limit_error", message: "insufficient balance (1008)" } }, 429),
    () => json({ base_resp: { status_code: 1008, status_msg: "insufficient balance" } }, 402),
    () => new Response("insufficient balance (1008)\n", { status: 402 }),
  ]
  for (const refusal of refusals) {
    f.route("POST /mavis/api/v1/llm/v1/messages", refusal)
    const res = await opts.fetch(opts.baseURL + "/messages", { method: "POST", body: ds })
    expect(res.status).toBe(403)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect(res.headers.get("content-type")).toBe("application/json")
    const got = await res.json()
    expect(got).toEqual({ type: "error", error: { type: "permission_error", message: UNPAID } })
    // magpie's words: a model the account isn't served, and none of a
    // balance, credit, quota or sign-in, which would be the account's
    expect(got.error.message).toMatch(/model.{0,80}not available/i)
    expect(got.error.message).not.toMatch(/quota|insufficient|balance|credit|billing|payment|exceeded|limit|余额|额度|套餐|用量|上限|token|api.?key|credential|sign.?in|log.?in|expired|session/i)
  }
  // the Global site names itself
  const global = await (await MiniMaxCodeGlobalAuthPlugin({ client: {} })).auth.loader(async () => auth)
  f.route("POST /mavis/api/v1/llm/v1/messages", refusals[0])
  const g = await (await global.fetch(global.baseURL + "/messages", { method: "POST", body: ds })).json()
  expect(g.error.message).toBe(UNPAID.replace("MiniMax Code account", "MiniMax Code (Global) account"))
  // a body that names no model has no model to rest: the account's, as before
  f.route("POST /mavis/api/v1/llm/v1/messages", refusals[0])
  const none = await opts.fetch(opts.baseURL + "/messages", { method: "POST", body: '{"messages":[]}' })
  expect(none.status).toBe(429)
  expect((await none.json()).error.message).toBe("usage limit reached: insufficient balance (1008)")
})

test("other refusals go on as they came, the account kept", async () => {
  f = fakeMiniMax()
  f.route("POST /mavis/api/v1/llm/v1/messages", () => json({ type: "error", error: { type: "invalid_request_error", message: "bad model" } }, 400))
  const opts = await (await MiniMaxCodeAuthPlugin({ client: {} })).auth.loader(async () => auth)
  const res = await opts.fetch(opts.baseURL + "/messages", { method: "POST", body })
  expect(res.status).toBe(400)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
  expect((await res.json()).error.message).toBe("bad model")
})
