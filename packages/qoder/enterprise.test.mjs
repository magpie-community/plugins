// A qoder.com Enterprise seat can get empty app and chat scenes and all
// its models in byok_enterprise. Their labels can match personal models,
// but their keys are the organization's own. Use invented keys throughout.
import { afterEach, expect, test } from "bun:test"
import { QoderAuthPlugin, QoderCNAuthPlugin, QoderTeamAuthPlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.TASKS.clear()
})

const flash = {
  key: "org-flash", display_name: "DeepSeek-Flash", enable: true, source: "organization", format: "openai",
  is_free: true, is_vl: true, max_input_tokens: 180_000,
  context_config: { "200k": { token_count: 200_000, is_default: true }, "1m": { token_count: 1_000_000 } },
  thinking_config: { enabled: { efforts: { high: { is_default: true }, max: {} } } },
}
const ultra = { key: "org-ultra", display_name: "旗舰（Ultra）", enable: true, source: "organization", format: "responses" }
const kimi = { key: "org-kimi", display_name: "Kimi-K3.1-Pro", enable: true, source: "organization", format: "kimi-responses-api" }
const listing = {
  app: [], chat: [],
  byok_teams: [{ key: "team-flash", display_name: "DeepSeek-Flash", source: "byokTeams", enable: true }],
  byok_enterprise: [flash, ultra, kimi],
}
const personal = { key: "dfmodel", display_name: flash.display_name, enable: true, source: "system" }
const user = { id: "one", email: "one@example.org", organization_id: "org-1", organization_name: "Example" }
const sse = (chunk, statusCodeValue = 200) => new Response(
  `data: ${JSON.stringify({ statusCodeValue, body: JSON.stringify(chunk) })}\n\ndata: {"body":"[DONE]"}\n\n`,
  { headers: { "content-type": "text/event-stream" } },
)

async function fixture(create = QoderAuthPlugin) {
  const auth = { type: "oauth", uid: "one", machineId: "machine", access: "jt", refresh: "jrt", expires: Date.now() + 3_600_000 }
  const f = { auth, listing, user, requests: [], chats: [], replies: [], saved: [] }
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname
    f.requests.push(path)
    if (path.endsWith("/deviceToken/poll")) return Response.json({ token: "dt", refresh_token: "drt", user_id: user.id })
    if (path.endsWith("/jobToken/refresh") && f.onRefresh) return f.onRefresh()
    if (path.endsWith("/me/jobToken") || path.endsWith("/jobToken/exchange") || path.endsWith("/jobToken/refresh"))
      return Response.json({ token: "jt2", refresh_token: "jrt2", expires_in: 3_600_000 })
    if (path.endsWith("/userinfo")) {
      await f.onUserInfo?.()
      return Response.json(f.user)
    }
    if (path.endsWith("/model/list")) return f.listing instanceof Response ? f.listing : Response.json(f.listing)
    if (path.endsWith("/queue/status")) {
      f.queued = new URL(url).searchParams.get("modelKey")
      return Response.json({ isQueued: false })
    }
    if (!path.endsWith("/agent_chat_generation")) throw new Error(`unexpected request: ${path}`)
    f.chats.push({ headers: new Headers(init.headers), body: JSON.parse(_internal.decodeBody(init.body)) })
    f.onChat?.()
    return f.replies.shift() ?? sse({ choices: [{ delta: { content: "OK" }, finish_reason: "stop" }] })
  }
  const hooks = await create({ client: { auth: { set: async ({ body }) => { f.saved.push(body); f.auth = body } } } })
  f.hooks = hooks
  const config = {}
  await hooks.config(config)
  const provider = config.provider[hooks.auth.provider]
  const loader = await hooks.auth.loader(async () => f.auth)
  f.list = () => hooks.provider.models(provider, { auth: f.auth })
  f.ask = (model, stream = false, extra = {}) => loader.fetch(`${loader.baseURL}/v1/chat/completions`, {
    method: "POST", body: JSON.stringify({ model, stream, messages: [{ role: "user", content: "hi" }], ...extra }),
  })
  return f
}

test("an existing international sign-in lists its organization's keys and capabilities instead of the bundled models", async () => {
  const f = await fixture()
  const models = await f.list()
  expect(Object.keys(models)).toEqual([flash.key, ultra.key, kimi.key])
  expect(models[flash.key]).toMatchObject({
    name: flash.display_name, api: { id: flash.key }, limit: { context: 1_000_000 }, free: false,
    capabilities: { attachment: true, reasoning: true },
  })
  expect(Object.keys(models[flash.key].variants)).toEqual(["high", "max"])
  expect(f.requests).toEqual(["/algo/api/v2/model/list"])
  expect(f.saved).toHaveLength(0)
})

test("an Enterprise catalog reads its bilingual rate badges by key and updates them with the listing", async () => {
  const f = await fixture()
  f.listing = {
    app: [{ ...personal, description: "【0.5X】" }],
    byok_enterprise: [
      { ...flash, description: "【企业模型】【0.18X】响应快\n[Enterprise] [0.18X]2x faster" },
      { ...ultra, description: "[External Model][1.6X]Balanced" },
      { ...kimi, description: "【外部模型】【0.6X】推理模型" },
    ],
  }
  const ms = await f.list()
  expect(ms[personal.key].rate).toBe(0)
  expect(ms[flash.key]).toMatchObject({ rate: 0.18, rateWas: 0, free: false })
  expect(ms[ultra.key].rate).toBe(1.6)
  expect(ms[kimi.key].rate).toBe(0.6)
  f.listing.byok_enterprise[0] = { ...flash, description: "[ 0.25 × ]" }
  expect((await f.list())[flash.key].rate).toBe(0.25)
  expect(f.requests).toEqual(["/algo/api/v2/model/list", "/algo/api/v2/model/list"])
})

test("a structured rate, including zero and a promotion, takes precedence over an Enterprise badge", async () => {
  const f = await fixture()
  const description = "【0.8X】"
  const promotion = { active: true, before_promotion_price_factor: 1, discount_factor: 0.5 }
  f.listing = { byok_enterprise: [
    { ...flash, description, price_factor: 0, original_price_factor: 0.2 },
    { ...ultra, description, priceFactor: 1.2 },
    { ...kimi, description, price_factor: 0, promotion },
    { ...kimi, key: "offpeak", description, promotion },
    { ...kimi, key: "regular", description, promotion: { ...promotion, active: false } },
  ] }
  const ms = await f.list()
  expect(ms[flash.key]).toMatchObject({ rate: 0, rateWas: 0.2, free: false })
  expect(ms[ultra.key].rate).toBe(1.2)
  expect(ms[kimi.key]).toMatchObject({ rate: 0.5, rateWas: 1 })
  expect(ms.offpeak).toMatchObject({ rate: 0.5, rateWas: 1 })
  expect(ms.regular).toMatchObject({ rate: 0.8, rateWas: 0 })
})

test("only unambiguous rate badges on qoder.com organization models count", () => {
  const { modelInfo, SITES } = _internal
  for (const description of ["2x faster", "[2X speed]", "【0.4X]", "[-1X]", "【0.4X】 [0.6X]", { en: "[0.4X]" }, null]) {
    expect(modelInfo({ ...flash, description }, SITES.qoder)).toMatchObject({ rate: 0, rateWas: 0, free: false })
  }
  for (const id of ["qoder-cn", "qoder-team", "qwenwork", "qwenwork-enterprise"]) {
    expect(modelInfo({ ...flash, description: "[0.4X]" }, SITES[id]).rate).toBe(0)
  }
})

test("a mixed catalog keeps the scene order, gives scene keys precedence and preserves distinct keys with one label", async () => {
  const f = await fixture()
  f.listing = {
    app: [personal, { ...personal, display_name: "Another label" }, { ...kimi, enable: false }],
    chat: [personal, { ...ultra, display_name: "From chat" }],
    byok_enterprise: [flash, { ...flash, display_name: "Duplicate" }, ultra, kimi, { ...flash, key: personal.key },
      ...["auto", "default", " ", " bad ", null].map((key) => ({ ...flash, key })), ...listing.byok_teams, null],
  }
  const models = await f.list()
  expect(Object.keys(models)).toEqual([personal.key, ultra.key, flash.key])
  expect(models[flash.key].name).toBe(models[personal.key].name)
  expect(models[ultra.key].name).toBe("From chat")
  for (const m of [personal, flash]) {
    expect((await f.ask(m.key)).status).toBe(200)
    expect(f.chats.at(-1).body.model_config).toMatchObject({ key: m.key, source: m.source })
  }
  expect((await f.ask(kimi.key)).status).toBe(400)
  expect(f.saved).toHaveLength(0)
})

test("an empty or disabled catalog replaces the last list and never spends a token on an old pick", async () => {
  const f = await fixture()
  await f.list()
  for (const entries of [[{ ...flash, enable: false, is_free: false }], []]) {
    f.listing = { ...listing, byok_enterprise: entries }
    expect(await f.list()).toEqual({})
    for (const key of [flash.key, personal.key, "team-flash"]) expect((await f.ask(key)).status).toBe(400)
  }
  expect(f.chats).toHaveLength(0)
  expect(f.requests.every((path) => path.endsWith("/model/list"))).toBe(true)
})

test("a failed list keeps only this sign-in's last successful catalog, even when empty", async () => {
  const f = await fixture()
  const first = await f.list()
  for (const bad of [new Response("offline", { status: 503 }), { error: "not a listing" }]) {
    f.listing = bad
    const stale = await f.list()
    expect(Object.keys(stale)).toEqual(Object.keys(first))
    expect(stale[Symbol.for("magpie.fellBack")]).toBe(true)
    expect((await f.ask(flash.key)).status).toBe(200)
  }
  f.listing = { ...listing, byok_enterprise: [] }
  expect(await f.list()).toEqual({})
  f.listing = new Response("offline", { status: 502 })
  expect(Object.keys(await f.list())).toEqual([])
  f.auth = { ...f.auth, uid: "another" }
  f.listing = new Response("offline", { status: 502 })
  expect(Object.keys(await f.list())).toContain(personal.key)
})

const freeView = { app: [{ ...personal, price_factor: 0 }, { key: "fast", price_factor: 0.8, enable: false }] }

test("a cold chat recovers a saved organization key hidden by the free view", async () => {
  for (const orgId of [undefined, user.organization_id]) {
    const f = await fixture()
    f.auth.orgId = orgId
    f.listing = freeView
    f.onRefresh = () => {
      f.listing = listing
      return Response.json({ token: "jt2", refresh_token: "jrt2", expires_in: 3_600_000 })
    }
    expect((await f.ask(flash.key)).status).toBe(200)
    expect(f.saved).toHaveLength(1)
    expect(f.chats).toHaveLength(1)
    expect(f.chats[0].body.model_config).toMatchObject({ key: flash.key, source: "organization" })
  }
})

test("a confirmed free view doesn't keep renewing for a missing organization key", async () => {
  const f = await fixture()
  f.auth.orgId = user.organization_id
  f.listing = freeView
  expect((await f.ask(flash.key)).status).toBe(400)
  expect(f.saved).toHaveLength(1)
  const now = Date.now
  try {
    Date.now = () => now() + 10 * 60_000
    expect((await f.ask(flash.key)).status).toBe(400)
    expect(Object.keys(await f.list())).toEqual([personal.key])
  } finally {
    Date.now = now
  }
  expect(f.requests.filter((p) => p.endsWith("/jobToken/refresh"))).toHaveLength(1)
  expect(f.chats).toHaveLength(0)
})

for (const via of ["listing", "chat"]) test(`a free view during ${via} never displaces the enterprise catalog if the renewed token's listing fails`, async () => {
  const f = await fixture()
  f.auth.orgId = user.organization_id
  const first = await f.list()
  f.listing = freeView
  f.onRefresh = () => {
    f.listing = new Response("offline", { status: 503 })
    return Response.json({ token: "jt2", refresh_token: "jrt2", expires_in: 3_600_000 })
  }
  if (via === "listing") {
    const stale = await f.list()
    expect(stale[Symbol.for("magpie.fellBack")]).toBe(true)
    expect(Object.keys(stale)).toEqual(Object.keys(first))
  } else {
    expect((await f.ask("fast")).status).toBe(502)
  }
  expect(f.saved).toHaveLength(1)
  expect((await f.ask(flash.key)).status).toBe(200)
})

test("the same uid with another sign-in or organization cannot use a previous private model", async () => {
  for (const other of [{ machineId: "new" }, { orgId: "org-2" }, { uid: "two" }]) {
    const f = await fixture()
    await f.list()
    f.auth = { ...f.auth, ...other }
    f.listing = { app: [personal] }
    expect((await f.ask(flash.key)).status).toBe(400)
    expect(f.requests.every((path) => path.endsWith("/model/list"))).toBe(true)
  }
})

test("a 105 cannot replay the conversation under a replacement sign-in", async () => {
  const f = await fixture()
  f.onChat = () => { f.auth = { ...f.auth, access: "other", machineId: "other" } }
  f.replies.push(sse({ code: "105", message: "Login expired" }, 403))
  expect((await f.ask(flash.key)).status).toBe(409)
  expect(f.chats).toHaveLength(1)
  expect(f.saved).toHaveLength(0)
})

test("a chat renewal notices an organization change before replaying a 105", async () => {
  const f = await fixture()
  f.auth.orgId = "old-org"
  f.replies.push(sse({ code: "105", message: "Login expired" }, 403))
  expect((await f.ask(flash.key)).status).toBe(409)
  expect(f.saved[0]).toMatchObject({ access: "jt2", orgId: user.organization_id })
  expect(f.requests.filter((p) => p.endsWith("/userinfo"))).toHaveLength(1)
  f.listing = { byok_enterprise: [kimi] }
  expect((await f.ask(flash.key)).status).toBe(400)
  expect(f.chats).toHaveLength(1)
})

test("a request renewing a due token retires the previous organization's cached keys", async () => {
  const f = await fixture()
  f.auth.orgId = "old-org"
  await f.list()
  f.auth.expires = 0
  f.listing = { byok_enterprise: [kimi] }
  expect((await f.ask(flash.key)).status).toBe(400)
  expect(f.saved[0]).toMatchObject({ access: "jt2", orgId: user.organization_id })
  expect(f.chats).toHaveLength(0)
})

test("a renewed token waits for its organization before using a private catalog, without holding another account", async () => {
  const f = await fixture()
  f.auth.orgId = "old-org"
  await f.list()
  let reached, release
  const reading = new Promise((r) => { reached = r })
  const gate = new Promise((r) => { release = r })
  f.onUserInfo = () => { reached(); return gate }
  const renewal = f.hooks.auth.refresh(f.auth)
  await reading
  f.listing = { byok_enterprise: [kimi] }
  const request = f.ask(flash.key)
  try {
    const other = { ...f.auth, uid: "two", access: "other", refresh: "other-refresh" }
    const models = await f.hooks.provider.models({}, { auth: other })
    expect(Object.keys(models)).toEqual([kimi.key])
  } finally {
    release()
  }
  expect(await renewal).toMatchObject({ access: "jt2", orgId: user.organization_id })
  // magpie still has the old credential; the request follows the spent token.
  expect((await request).status).toBe(400)
  expect(f.chats).toHaveLength(0)
  expect(f.requests.filter((p) => p.endsWith("/jobToken/refresh"))).toHaveLength(1)
})

test("a renewed PAT changes organization with the token; another uid ends the sign-in", async () => {
  for (const sameUser of [true, false]) {
    const f = await fixture()
    f.auth = { ...f.auth, orgId: "old-org", patAuth: true, pat: "pt-example" }
    if (!sameUser) f.user = { ...user, id: "someone-else" }
    f.onRefresh = () => new Response("expired", { status: 401 })
    f.replies.push(sse({ code: "105", message: "Login expired" }, 403))
    const res = await f.ask(flash.key)
    if (sameUser) {
      expect(res.status).toBe(409)
      expect(f.saved[0]).toMatchObject({ access: "jt2", orgId: user.organization_id, orgName: user.organization_name })
      f.listing = { byok_enterprise: [kimi] }
      expect((await f.ask(flash.key)).status).toBe(400)
    } else {
      expect(res.status).toBe(401)
      expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
      expect(f.saved).toHaveLength(0)
    }
    expect(f.chats).toHaveLength(1)
  }
})

test("CN and CN Teams use their own scenes even with an enterprise bucket", async () => {
  for (const create of [QoderCNAuthPlugin, QoderTeamAuthPlugin]) {
    const f = await fixture(create)
    f.listing = { ...listing, app: [personal] }
    expect(Object.keys(await f.list())).toEqual([personal.key])
  }
})

test("each enterprise format reaches chat with the selected key, source and label, including on a cold request", async () => {
  const f = await fixture()
  for (const m of listing.byok_enterprise) {
    const stream = m === ultra
    const response = await f.ask(m.key, stream)
    expect(response.status).toBe(200)
    if (stream) expect(await response.text()).toContain(`"model":"${m.display_name}"`)
    else expect((await response.json()).model).toBe(m.display_name)
    const { headers, body } = f.chats.at(-1)
    expect(headers.get("X-Model-Key")).toBe(m.key)
    expect(headers.get("X-Model-Source")).toBe("organization")
    expect(body.business.model_key).toBe(m.key)
    expect(body.model_config).toMatchObject({ key: m.key, display_name: m.display_name, source: m.source, format: m.format })
    expect(body.model_config).not.toHaveProperty("enterprise_model_id")
  }
  expect(f.requests).toHaveLength(4)
})

test("a refused token and a queue resend keep the enterprise selection, effort and tool call", async () => {
  const f = await fixture()
  f.auth = { ...f.auth, orgId: "org-1", orgName: "Example" }
  f.listing = { byok_enterprise: [{ ...flash, is_reasoning: true, enterprise_model_id: "enterprise-1" }] }
  const call = { id: "call-1", type: "function", function: { name: "check", arguments: "{}" } }
  f.replies.push(
    sse({ code: 105, message: "Login expired" }, 403),
    sse({ code: "10605", queue: { isQueued: true } }, 403),
    sse({ choices: [{ delta: { tool_calls: [call] }, finish_reason: "tool_calls" }] }),
  )
  const res = await f.ask(flash.key, false, { reasoning_effort: "max", tools: [{ type: "function", function: { name: "check" } }] })
  expect(res.status).toBe(200)
  expect((await res.json()).choices[0].message.tool_calls[0]).toMatchObject(call)
  expect(f.saved).toHaveLength(1)
  expect(f.queued).toBe(flash.key)
  expect(f.chats).toHaveLength(3)
  for (const { headers, body } of f.chats) {
    expect(headers.has("Cosy-Organization-Id")).toBe(false)
    expect(headers.has("Cosy-Organization-Tags")).toBe(false)
    expect(headers.get("X-Model-Key")).toBe(flash.key)
    expect(body.model_config).toMatchObject({ key: flash.key, source: "organization", enterprise_model_id: "enterprise-1" })
    expect(body.parameters.reasoning_effort).toBe("max")
  }
})

test("the enterprise vendor's insufficient_quota in a 403 stream is a 429 without a sign-in renewal", async () => {
  const f = await fixture()
  const message = "当前模型请求暂时受限，请稍后重试。"
  const error = { code: "insufficient_quota", type: "permission_denied_error", message }
  const refusal = { code: "101400", message: `event: error\ndata: ${JSON.stringify({ error })}\n\n`, upstream_code: error.code, upstream_type: error.type, retryable: false }
  f.replies.push(sse(refusal, 403), Response.json({ ...refusal, code: 101400, message }, { status: 403 }))
  for (const stream of [true, false]) {
    const res = await f.ask(ultra.key, stream)
    expect(res.status).toBe(429)
    expect(res.headers.get("X-Magpie-Sign-In")).toBeNull()
    expect((await res.json()).error).toMatchObject({ code: error.code, message: `usage limit reached: ${message} (Qoder 101400: insufficient_quota)` })
  }
  expect(f.requests).toHaveLength(3)
  expect(f.saved).toHaveLength(0)
  expect(_internal.failure(403, JSON.stringify({ ...refusal, code: 105 })).lapsed).toBe(true)
  expect(_internal.failure(403, JSON.stringify({ code: "101400", upstream_code: "other" })).status).not.toBe(429)
})

test("device and PAT sign-ins keep the organization without renaming the international account", async () => {
  const f = await fixture()
  for (const method of f.hooks.auth.methods) {
    const flow = await method.authorize({ pat: "pt-example" })
    expect(await flow.callback()).toMatchObject({
      uid: user.id, accountId: user.email, cardName: user.email, orgId: user.organization_id, orgName: user.organization_name,
    })
  }
})

test("the normal renewal fills in an old account's organization and notices a change of membership", async () => {
  const f = await fixture()
  await f.list()
  const updated = await f.hooks.auth.refresh(f.auth)
  expect(updated).toMatchObject({ orgId: user.organization_id, orgName: user.organization_name })
  expect(updated).not.toHaveProperty("accountId")
  Object.assign(f.auth, updated)
  await f.list()
  await f.list()
  expect(f.requests.filter((p) => p.endsWith("/userinfo"))).toHaveLength(1)
  expect(f.saved).toHaveLength(0)
  f.user = { id: user.id, email: user.email }
  const left = await f.hooks.auth.refresh(f.auth)
  expect(left).toMatchObject({ orgId: "", orgName: "" })
  Object.assign(f.auth, left)
  // The pre-upgrade catalog also had no orgId. It must not reappear.
  f.listing = new Response("offline", { status: 503 })
  expect(Object.keys(await f.list())).not.toContain(flash.key)
  f.listing = { app: [personal] }
  expect((await f.ask(flash.key)).status).toBe(400)
})

// plugins#2704 (wlxxy1): two Free qoder.com accounts with no credits left
// listed "0 models from Qoder" on 0.2.107, and the ids still picked showed
// no name. Since 0.2.104 an empty catalog was taken as the account's for
// every qoder.com sign-in, while only an organization's seat lists its
// models in byok_enterprise and can mean none. A personal sign-in whose
// listing has nothing on (every model off, the scenes empty) lists the
// declared models again, named, as it did up to 0.2.103; a request for
// one then meets the account's spent credits (plugins#880).
test("a personal sign-in whose listing has nothing on lists the declared models, named (#2704)", async () => {
  const spent = [
    { key: "qmodel_latest", display_name: "Qwen4-Max", enable: false, source: "system", price_factor: 0.4 },
    { key: "dfmodel", display_name: "DeepSeek-Flash", enable: false, source: "system", price_factor: 0.2 },
  ]
  for (const personalListing of [{ app: spent, chat: spent }, { app: [], chat: [] }]) {
    const f = await fixture()
    f.user = { id: user.id, email: user.email }
    f.listing = personalListing
    const ms = await f.list()
    expect(Object.keys(ms)).toContain("qmodel_latest")
    expect(ms.qmodel_latest.name).toBe("Qwen4-Max")
    expect(ms.qmodel.name).toBe("Qwen3.7-Plus")
    expect(ms[Symbol.for("magpie.fellBack")]).toBeUndefined()
  }
})

test("an organization's sign-in still takes an empty catalog as its own (#2704)", async () => {
  // the organization on the sign-in, before any listing named one
  const f = await fixture()
  f.auth.orgId = user.organization_id
  f.listing = { app: [], chat: [], byok_enterprise: [] }
  expect(await f.list()).toEqual({})
  // and a sign-in that recorded none, whose listing named the organization's models before
  const g = await fixture()
  await g.list()
  g.listing = { app: [], chat: [], byok_enterprise: [] }
  expect(await g.list()).toEqual({})
})
