import test from "node:test"
import assert from "node:assert/strict"
import { AStudioPlugin, _internal } from "./index.mjs"
import * as astroBrowser from "./browser.mjs"
import { browserArgs, browserCandidates, windowsBrowserPath } from "./browser-runtime.mjs"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

const {
  createPlugin,
  rowFromCatalogEntry,
  bootstrapRows,
  readDesktopCredential,
  waitForDesktopCredential,
  readAcodeConfigToken,
  registryDataRoots,
  buildCookieHeader,
  studioJson,
  exchangeModelToken,
  migrateModelCredential,
  uidFromModelToken,
  modelFetch,
  modelHeaders,
  NO_ORDER_HINT,
  CLIENT_TYPE,
  BILLING_MIGRATION_URL,
  MODEL_GATEWAY_BASE,
  MODEL_MANAGER_URL,
  STUDIO_API_BASE,
  STUDIO_VERSION,
  STUDIO_WEB_URL,
  OFFICIAL_SITE,
  DESKTOP_WAIT_MS,
  BOOTSTRAP,
  EXTRA_CATALOG,
  sparkModelIds,
  ID,
} = _internal

const methodByLabel = (plugin, pattern) => {
  const method = plugin.auth.methods.find((m) => pattern.test(m.label))
  assert.ok(method, `没有找到匹配 ${pattern} 的登录方式`)
  return method
}
const desktopMethod = (plugin) => methodByLabel(plugin, /桌面端/)
const pasteMethod = (plugin) => methodByLabel(plugin, /粘贴/)
const webMethod = (plugin) => methodByLabel(plugin, /浏览器登录/)

const CATALOG_ENTRY = {
  slug: "spark-x2.6-4b",
  badge: { text: { en: "Free", "zh-CN": "限免" } },
  visibility: "list",
  display_name: "Spark-X2.6-Lite",
  description: "Spark-X2.6-Lite 文本模型。",
  context_window: 1048576,
  max_context_window: 1048576,
  max_output_tokens: 110000,
  input_modalities: ["text"],
  supported_in_api: true,
  default_reasoning_level: "high",
  supported_reasoning_levels: [
    { effort: "none", description: "关闭思考" },
    { effort: "high", description: "高强度思考" },
    { effort: "max", description: "最大强度思考" },
  ],
  supports_parallel_tool_calls: true,
}

test("rowFromCatalogEntry maps the live catalog shape", () => {
  const m = rowFromCatalogEntry(CATALOG_ENTRY)
  assert.equal(m.id, "spark-x2.6-4b")
  assert.equal(m.name, "Spark-X2.6-Lite")
  assert.deepEqual(m.limit, { context: 1048576, output: 110000 })
  assert.equal(m.reasoning, true)
  assert.equal(m.tool_call, true)
  assert.equal(m.free, true)
  assert.deepEqual(m.variants, {
    none: { reasoningEffort: "none" },
    high: { reasoningEffort: "high" },
    max: { reasoningEffort: "max" },
  })
  assert.equal(m.capabilities.input.image, false)
})

test("rowFromCatalogEntry degrades safely on sparse entries", () => {
  const m = rowFromCatalogEntry({ slug: "m1", display_name: "M1", input_modalities: ["text", "image"] })
  assert.deepEqual(m.limit, { context: 0, output: 32768 })
  assert.equal(m.reasoning, false)
  assert.equal("variants" in m, false)
  assert.equal(m.capabilities.attachment, true)
  assert.equal(m.capabilities.input.image, true)

  const none = rowFromCatalogEntry({
    slug: "m2",
    supported_reasoning_levels: [{ effort: "none" }],
  })
  assert.equal(none.reasoning, false)
  assert.equal("variants" in none, false)
})

test("bootstrap table covers the observed catalog", () => {
  const rows = bootstrapRows()
  assert.equal(Object.keys(rows).length, 12)
  for (const id of ["astronclaw-auto", "spark-x2.6", "spark-x2.6-4b", "xopglm52", "xopdeepseekv4pro0813"]) {
    assert.ok(rows[id], `missing ${id}`)
  }
  assert.equal(rows["spark-x2.6-4b"].free, true)
  assert.equal(rows["xopglm52"].limit.context, 1048576)
  // 目录接口尚未上、网关已接受的模型：目录读不到时也要能选到。
  assert.equal(rows["xdeepseek-flash-in"].name, "DeepSeek-V4.1-Flash")
  // 与 EXTRA_CATALOG 同步（plugins#2734）：补位表的每个 slug 启动表里都有。
  for (const m of EXTRA_CATALOG) assert.equal(rows[m.slug]?.name, m.display_name, `bootstrap missing ${m.slug}`)
})

test("readAcodeConfigToken parses the astron-spark section", () => {
  const toml = `
[features]
hooks = true

[model_providers.astron-spark]
name = "Astron Spark"
experimental_bearer_token = "tok-abc"
uid = "18800000000"

[marketplaces.x]
last_updated = "2026-10-31T16:27:14Z"
`
  assert.deepEqual(readAcodeConfigToken(toml), { key: "tok-abc", uid: "18800000000" })
  assert.equal(readAcodeConfigToken("[other]\nkey = \"x\""), null)
  assert.equal(readAcodeConfigToken("[model_providers.astron-spark]\nname = \"Astron Spark\""), null)
})

function fakeFs(files) {
  return (path) => {
    if (path in files) return files[path]
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
  }
}

test("readDesktopCredential reads the desktop session via ASTUDIO_HOME", () => {
  const cred = readDesktopCredential({
    env: { ASTUDIO_HOME: "F:\\AStudio Data" },
    readFileImpl: fakeFs({
      "F:\\AStudio Data/userdata/astron-session.json": JSON.stringify({
        uid: "18800000000", accountId: "18800000000", banned: false,
        modelBearerToken: "tok-65", token: "tok-36", loginMethod: "wechat",
      }),
    }),
  })
  assert.deepEqual(cred, {
    key: "tok-65",
    uid: "18800000000",
    session: { token: "tok-36", ssoSessionId: undefined, accountId: "18800000000" },
    source: "F:\\AStudio Data/userdata/astron-session.json",
  })
})

test("readDesktopCredential falls back to token and to the acode config", () => {
  const cred = readDesktopCredential({
    env: { ASTUDIO_HOME: "D:\\astudio" },
    readFileImpl: fakeFs({
      "D:\\astudio/userdata/astron-session.json": JSON.stringify({ uid: "u1", token: "tok-36" }),
    }),
  })
  assert.deepEqual(cred, { key: "tok-36", uid: "u1", session: undefined, source: "D:\\astudio/userdata/astron-session.json" })

  const cred2 = readDesktopCredential({
    env: { ASTUDIO_HOME: "D:\\astudio" },
    readFileImpl: fakeFs({
      "D:\\astudio/runtime/acode-home/config.toml": '[model_providers.astron-spark]\nexperimental_bearer_token = "tok-cfg"\nuid = "u2"\n',
    }),
  })
  assert.deepEqual(cred2, { key: "tok-cfg", uid: "u2", session: undefined, source: "D:\\astudio/runtime/acode-home/config.toml" })
})

test("readDesktopCredential uses registry roots and rejects banned accounts", () => {
  const cred = readDesktopCredential({
    env: {},
    registryQuery: (key, name) => (name === "ProductionDataRoot" ? "F:\\AStudio Data" : null),
    readFileImpl: fakeFs({
      "F:\\AStudio Data/userdata/astron-session.json": JSON.stringify({ uid: "u3", modelBearerToken: "tok-reg" }),
    }),
  })
  assert.equal(cred.key, "tok-reg")

  assert.throws(
    () => readDesktopCredential({
      env: { ASTUDIO_HOME: "D:\\astudio" },
      readFileImpl: fakeFs({
        "D:\\astudio/userdata/astron-session.json": JSON.stringify({ banned: true, modelBearerToken: "x" }),
      }),
    }),
    /封禁/,
  )

  assert.throws(
    () => readDesktopCredential({ env: {}, readFileImpl: fakeFs({}) }),
    /未找到 AStudio 桌面端登录态/,
  )
})

test("registryDataRoots queries each profile prefix", () => {
  const seen = []
  const roots = registryDataRoots((key, name) => {
    seen.push(`${key}|${name}`)
    return name === "ProductionDataRoot" ? "C:\\data" : null
  })
  assert.deepEqual(roots, ["C:\\data"])
  assert.ok(seen.includes("HKCU\\Software\\AStudioStorage|ProductionDataRoot"))
  assert.ok(seen.includes("HKCU\\Software\\AStudioStorage|CanaryDataRoot"))
})

test("config hook declares the Responses provider without clobbering user config", async () => {
  const plugin = createPlugin()
  const cfg = {}
  await plugin.config(cfg)
  assert.equal(cfg.provider[ID].npm, "@ai-sdk/openai")
  assert.equal(cfg.provider[ID].api, MODEL_GATEWAY_BASE)
  assert.ok(cfg.provider[ID].models["astronclaw-auto"])

  const existing = { provider: { [ID]: { name: "mine" } } }
  await plugin.config(existing)
  assert.deepEqual(existing.provider[ID], { name: "mine" })
})

test("loader hands the key to the OpenAI provider; no auth yields empty", async () => {
  const plugin = createPlugin()
  assert.deepEqual(await plugin.auth.loader(async () => undefined), {})
  const out = await plugin.auth.loader(async () => ({ type: "api", key: "k" }))
  assert.equal(typeof out.fetch, "function")
  assert.deepEqual({ ...out, fetch: undefined }, { baseURL: MODEL_GATEWAY_BASE, apiKey: "k", headers: modelHeaders(), fetch: undefined })
})

// 模型凭据的形状：HS256 JWT，载荷 { uid, iat, exp }（签名部分测试里无所谓）。
const modelJwt = (claims) =>
  ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".")

test("uidFromModelToken reads the JWT's uid and gives empty for anything else", () => {
  assert.equal(uidFromModelToken(modelJwt({ uid: "30812345", iat: 1, exp: 2 })), "30812345")
  assert.equal(uidFromModelToken(modelJwt({ uid: 30812345 })), "30812345")
  assert.equal(uidFromModelToken("k"), "")
  assert.equal(uidFromModelToken("a.!!!.c"), "")
  assert.equal(uidFromModelToken(modelJwt({ iat: 1 })), "")
})

test("migrateModelCredential sends the desktop's request: POST, Bearer key, Idempotency-Key, {user_id}", async () => {
  const calls = []
  const ok = await migrateModelCredential("tok", "30812345", {
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init })
      return { ok: true, status: 200, text: async () => "{}" }
    },
  })
  assert.equal(ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, BILLING_MIGRATION_URL)
  assert.equal(BILLING_MIGRATION_URL, "https://astronstudio-api-volces-prod.xf-yun.com/billing-migration/api/migration/start")
  const { init } = calls[0]
  assert.equal(init.method, "POST")
  assert.equal(init.headers.Authorization, "Bearer tok")
  assert.equal(init.headers["Content-Type"], "application/json")
  assert.match(init.headers["Idempotency-Key"], /^[0-9a-f-]{36}$/)
  assert.deepEqual(JSON.parse(init.body), { user_id: "30812345" })
})

test("migrateModelCredential retries 408/425/429/5xx and network errors on one key, stops on other 4xx, never throws", async () => {
  const statuses = [503, 429, "net", 408, 425]
  const keys = []
  let n = 0
  assert.equal(
    await migrateModelCredential("tok", "u", {
      fetchImpl: async (_url, init) => {
        keys.push(init.headers["Idempotency-Key"])
        const s = statuses[n++]
        if (s === "net") throw new Error("ECONNRESET")
        return { ok: false, status: s, text: async () => "" }
      },
    }),
    false,
  )
  assert.equal(n, 5, "five tries at most")
  assert.equal(new Set(keys).size, 1, "one Idempotency-Key across the retries")

  n = 0
  await migrateModelCredential("tok", "u", { fetchImpl: async () => (n++, { ok: false, status: 400, text: async () => "" }) })
  assert.equal(n, 1, "a 400 isn't retried")

  n = 0
  await migrateModelCredential("tok", "u", { fetchImpl: async () => (n++ ? { ok: true, status: 200, text: async () => "" } : { ok: false, status: 502, text: async () => "" }) })
  assert.equal(n, 2, "stops at the first success")

  // 5 秒的总时限按时钟算：过了时限不再发。
  let clock = 0
  n = 0
  await migrateModelCredential("tok", "u", {
    nowMs: () => clock,
    fetchImpl: async () => {
      n++
      clock += 3000
      return { ok: false, status: 503, text: async () => "" }
    },
  })
  assert.equal(n, 2)

  n = 0
  assert.equal(await migrateModelCredential("tok", "", { fetchImpl: async () => (n++, null) }), false)
  assert.equal(n, 0, "no uid, no call")
})

test("loader migrates each key once before handing it over, and a failed migration doesn't hold the key back", async () => {
  const key = modelJwt({ uid: "30812345", iat: 1, exp: 2 })
  const bodies = []
  const plugin = createPlugin({
    fetchImpl: async (url, init) => {
      assert.equal(String(url), BILLING_MIGRATION_URL)
      bodies.push(JSON.parse(init.body))
      return { ok: false, status: 404, text: async () => "" }
    },
  })
  // uid 以凭据里的为准，粘贴时手填的（这里是手机号）不用。
  const auth = { type: "api", key, metadata: { uid: "18800000000" } }
  const [a, b] = await Promise.all([plugin.auth.loader(async () => auth), plugin.auth.loader(async () => auth)])
  const plain = (o) => ({ ...o, fetch: typeof o.fetch })
  assert.deepEqual(plain(a), { baseURL: MODEL_GATEWAY_BASE, apiKey: key, headers: modelHeaders(), fetch: "function" })
  assert.deepEqual(plain(b), plain(a))
  assert.deepEqual(plain(await plugin.auth.loader(async () => auth)), plain(a))
  assert.deepEqual(bodies, [{ user_id: "30812345" }], "one migration for the key, however many loads")

  // 不是 JWT 的凭据退回账号 metadata 里的 uid。
  await plugin.auth.loader(async () => ({ type: "api", key: "opaque", metadata: { uid: "u-meta" } }))
  assert.deepEqual(bodies.at(-1), { user_id: "u-meta" })
})

// plugins#2535（wangliangmu）：magpie 的模型测试显示「200 · no valid authorization: …」，
// 即网关以 200 开流、流里给 error。下面是那句原文。
const NO_ORDER_SAID = "no valid authorization: the account lacks an active order, has insufficient quota, or the order is invalid"

const sse = (events, { split = 0 } = {}) => {
  const text = events.map((e) => (e.event ? `event: ${e.event}\n` : "") + `data: ${JSON.stringify(e.data)}\n\n`).join("")
  const bytes = new TextEncoder().encode(text)
  const parts = split ? Array.from({ length: Math.ceil(bytes.length / split) }, (_, i) => bytes.slice(i * split, (i + 1) * split)) : [bytes]
  let cancelled = false
  const body = new ReadableStream({
    pull(c) {
      const next = parts.shift()
      if (next) c.enqueue(next)
      else c.close()
    },
    cancel() {
      cancelled = true
    },
  })
  const res = new Response(body, { status: 200, headers: { "content-type": "text/event-stream", "x-request-id": "rq-1" } })
  return { res, text, cancelled: () => cancelled }
}

const created = { event: "response.created", data: { type: "response.created", response: { id: "resp_1", status: "in_progress" } } }

test("model requests carry the desktop's clientType, studioVersion and body user", async () => {
  assert.deepEqual(modelHeaders(), { clientType: CLIENT_TYPE, studioVersion: STUDIO_VERSION })
  const seen = []
  const send = modelFetch("30812345", async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) })
    return new Response("{}", { headers: { "content-type": "application/json" } })
  })
  await send(`${MODEL_GATEWAY_BASE}/responses`, { method: "POST", body: JSON.stringify({ model: "xopdeepseekv4pro0813", input: "hi", user: "someone" }) })
  assert.deepEqual(seen[0].body, { model: "xopdeepseekv4pro0813", input: "hi", user: "30812345" }, "the account's uid, as the desktop's builtinUid wins")
  // 没有 uid、不是 /responses：请求体不动
  await modelFetch("", async (url, init) => (seen.push({ url, body: JSON.parse(init.body) }), new Response("{}")))(`${MODEL_GATEWAY_BASE}/responses`, { body: '{"a":1}' })
  assert.deepEqual(seen[1].body, { a: 1 })
  await send(`${MODEL_GATEWAY_BASE}/models`, { body: '{"a":1}' })
  assert.deepEqual(seen[2].body, { a: 1 })
})

test("the gateway's 200 stream that says no valid authorization reads as the desktop's 429 insufficient_quota", async () => {
  for (const [name, failure] of [
    ["error event", { event: "error", data: { type: "error", code: "", message: NO_ORDER_SAID } }],
    ["nested error", { event: "error", data: { type: "error", error: { message: NO_ORDER_SAID } } }],
    ["response.failed", { event: "response.failed", data: { type: "response.failed", response: { id: "resp_1", status: "failed", error: { code: "server_error", message: NO_ORDER_SAID } } } }],
  ]) {
    for (const split of [0, 7]) {
      const s = sse([created, failure], { split })
      const res = await modelFetch("u", async () => s.res)(`${MODEL_GATEWAY_BASE}/responses`, { body: "{}" })
      assert.equal(res.status, 429, `${name} split=${split}`)
      assert.equal(res.headers.get("x-request-id"), "rq-1")
      const { error } = await res.json()
      assert.equal(error.type, "insufficient_quota")
      assert.equal(error.code, "insufficient_quota")
      assert.ok(error.message.startsWith(NO_ORDER_SAID), error.message)
      assert.ok(error.message.endsWith(NO_ORDER_HINT))
      // the reporter's every model said it, and re-adding the account from
      // the desktop's sign-in made them work (#2535): the hint says that way
      assert.match(error.message, /Spark-X2\.6-Lite 也这样报.*「读取 AStudio 桌面端登录态」重新添加/)
    }
  }
})

test("a stream with an answer, or another error, goes through byte for byte", async () => {
  const answer = [
    created,
    { event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: "no valid authorization is just words here" } },
    { event: "response.completed", data: { type: "response.completed", response: { id: "resp_1", status: "completed" } } },
  ]
  const other = [created, { event: "error", data: { type: "error", message: "upstream busy" } }]
  for (const events of [answer, other]) {
    for (const split of [0, 5]) {
      const s = sse(events, { split })
      const res = await modelFetch("u", async () => s.res)(`${MODEL_GATEWAY_BASE}/responses`, { body: "{}" })
      assert.equal(res.status, 200)
      assert.equal(res.headers.get("content-type"), "text/event-stream")
      assert.equal(await res.text(), s.text)
    }
  }
})

test("an error body that says no valid authorization is the 429 too, another error is left as it came", async () => {
  for (const status of [200, 403]) {
    const res = await modelFetch("u", async () => new Response(JSON.stringify({ error: { message: NO_ORDER_SAID, code: "no valid authorization" } }), { status, headers: { "content-type": "application/json" } }))(`${MODEL_GATEWAY_BASE}/responses`, { body: "{}" })
    assert.equal(res.status, 429)
    const { error } = await res.json()
    assert.equal(error.type, "insufficient_quota")
    assert.equal(error.upstream_code, "no valid authorization")
  }
  const body = JSON.stringify({ error: { message: "Astron points exhausted.", code: "astron_points_exhausted" } })
  const res = await modelFetch("u", async () => new Response(body, { status: 429, headers: { "content-type": "application/json" } }))(`${MODEL_GATEWAY_BASE}/responses`, { body: "{}" })
  assert.equal(res.status, 429)
  assert.equal(await res.text(), body)
  const page = await modelFetch("u", async () => new Response("<html>502</html>", { status: 502, headers: { "content-type": "text/html" } }))(`${MODEL_GATEWAY_BASE}/responses`, { body: "{}" })
  assert.equal(page.status, 502)
  assert.equal(await page.text(), "<html>502</html>")
})

// plugins#3076（bibibiu-84）/ yetone/magpie#11796：2026-12-28 起一个 4.27 MB 的请求
// 在路由组里失败，provider_code=invalid_prompt。AStudio 把它数成约 118 万 token，
// 窗口 1,048,576；同一份请求 trae-cn 数 506,404。差的是历史里回放的 reasoning 项
// （magpie 给模型名带 deepseek 的加上，DeepSeek 官方 Responses 的要求）：网关把它们
// 算进窗口，自己却不要求——一个 reasoning 都不带，照常 200。真超窗时网关只说下面
// 这句（200 里带着），没有一个长度字样，magpie 认不出是超窗，当成普通 400 停掉整组。
const INVALID_PROMPT = { code: "invalid_prompt", message: "invalid request", type: "invalid_request_error" }
const reasoningItem = (text) => ({ type: "reasoning", summary: [], content: [{ type: "reasoning_text", text }] })
const functionCall = (call_id) => ({ type: "function_call", call_id, name: "get_time", arguments: "{}" })
const toolOutput = (call_id) => ({ type: "function_call_output", call_id, output: "04:30" })
const asked = (text) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] })
const REQUEST = { model: "xdeepseek-flash-in", stream: true, tools: [{ type: "function", name: "get_time", parameters: { type: "object" } }] }
const post = (reply, { model = REQUEST.model, input = [asked("hi")], uid = "u" } = {}) =>
  modelFetch(uid, async () => reply())(`${MODEL_GATEWAY_BASE}/responses`, { method: "POST", body: JSON.stringify({ ...REQUEST, model, input }) })
const invalidPromptBody = () => new Response(JSON.stringify(INVALID_PROMPT), { status: 200, headers: { "content-type": "application/json", "x-request-id": "rq-1" } })
// 估算过了窗口：说"超过窗口"
const PAST_WINDOW = /^AStudio: prompt is too long: about \d+ tokens, more than xdeepseek-flash-in's context window of 1048576 \(the gateway answered invalid_prompt for it\)$/
// 估算在八成和窗口之间：网关数出来超了，估算还没到，不说"超过窗口"（magpie tooLongUnsaid 也是这两种说法）
const UNDER_WINDOW = /^AStudio: prompt is too long: about \d+ tokens, more than xdeepseek-flash-in takes here, though its context window is 1048576 \(the gateway answered invalid_prompt for it\)$/
// 按 magpie 的口径（字节 ÷ 4）约 85 万 token：过了 1,048,576 的八成，没到窗口
const NEAR_THE_END = [asked("x".repeat(3400000))]
// 约 105 万 token：过了窗口
const PAST_THE_END = [asked("x".repeat(4200000))]

test("a model request leaves out the reasoning of earlier steps and keeps the last step's", async () => {
  const bodies = []
  const got = async (url, init) => (bodies.push(JSON.parse(init.body)), new Response("{}", { headers: { "content-type": "application/json" } }))
  const send = (input) => modelFetch("30812345", got)(`${MODEL_GATEWAY_BASE}/responses`, { method: "POST", body: JSON.stringify({ ...REQUEST, input }) })
  // 请求以最后一步的工具结果结尾（agent 等着模型接着走）：这一步的留着
  await send([asked("几点了？"), reasoningItem("r1"), functionCall("c1"), toolOutput("c1"), reasoningItem("r2"), functionCall("c2"), toolOutput("c2"), reasoningItem("r3"), functionCall("c3"), toolOutput("c3")])
  assert.deepEqual(bodies[0].input, [asked("几点了？"), functionCall("c1"), toolOutput("c1"), functionCall("c2"), toolOutput("c2"), reasoningItem("r3"), functionCall("c3"), toolOutput("c3")])
  // 最后一步有几个工具调用：它们前面的 reasoning 都是这一步的
  await send([asked("几点了？"), reasoningItem("r1"), functionCall("c1"), toolOutput("c1"), reasoningItem("r2a"), reasoningItem("r2b"), functionCall("c2"), functionCall("c3"), toolOutput("c2"), toolOutput("c3")])
  assert.deepEqual(bodies[1].input.filter((item) => item.type === "reasoning"), [reasoningItem("r2a"), reasoningItem("r2b")])
  // 以新的用户消息结尾：没有等着结果的工具调用，reasoning 都不回放；其余照旧
  await send([asked("几点了？"), reasoningItem("r1"), functionCall("c1"), toolOutput("c1"), asked("谢谢")])
  assert.deepEqual(bodies[2], { ...REQUEST, user: "30812345", input: [asked("几点了？"), functionCall("c1"), toolOutput("c1"), asked("谢谢")] })
  // 没有 uid 也一样不回放；字符串 input、没有 reasoning 可去的请求体原样传递
  for (const body of [{ ...REQUEST, input: "hi" }, { ...REQUEST, input: [asked("几点了？"), functionCall("c1"), toolOutput("c1")] }]) {
    const init = { method: "POST", body: JSON.stringify(body) }
    await modelFetch("", async (url, handed) => {
      assert.equal(handed, init)
      return new Response("{}")
    })(`${MODEL_GATEWAY_BASE}/responses`, init)
  }
})

test("the gateway's invalid_prompt for a request near the window's end is a 400 that says prompt is too long; a smaller request's is left as it came", async () => {
  const res = await post(invalidPromptBody, { input: NEAR_THE_END })
  assert.equal(res.status, 400)
  assert.equal(res.headers.get("x-request-id"), "rq-1")
  const { error } = await res.json()
  // 话里带 too long、code 是 context_length_exceeded：magpie 按上游自己说超窗的错误处理
  assert.equal(error.type, "invalid_request_error")
  assert.equal(error.code, "context_length_exceeded")
  assert.equal(error.upstream_code, "invalid_prompt")
  // 估算（约 85 万）还在窗口内：不说"超过窗口"，说它这里装不下
  assert.match(error.message, UNDER_WINDOW)
  // 估算过了窗口：说"超过窗口"
  const past = await post(invalidPromptBody, { input: PAST_THE_END })
  assert.equal(past.status, 400)
  assert.match((await past.json()).error.message, PAST_WINDOW)
  // 离窗口还远的请求吃到 invalid_prompt 是别的毛病：原文交回
  const small = await post(invalidPromptBody)
  assert.equal(small.status, 200)
  assert.equal(await small.text(), JSON.stringify(INVALID_PROMPT))
})

test("a stream that opens with the gateway's invalid_prompt is that 400 for a request near the window's end, and goes through byte for byte for a smaller one", async () => {
  for (const [name, failure] of [
    ["nested error", { event: "error", data: { type: "error", error: INVALID_PROMPT } }],
    ["flat error", { event: "error", data: { type: "error", code: "invalid_prompt", message: "invalid request" } }],
    ["response.failed", { event: "response.failed", data: { type: "response.failed", response: { id: "resp_1", status: "failed", error: INVALID_PROMPT } } }],
  ]) {
    for (const split of [0, 7]) {
      const s = sse([created, failure], { split })
      const res = await post(() => s.res, { input: NEAR_THE_END })
      assert.equal(res.status, 400, `${name} split=${split}`)
      assert.equal(res.headers.get("x-request-id"), "rq-1")
      const { error } = await res.json()
      assert.equal(error.code, "context_length_exceeded")
      assert.match(error.message, UNDER_WINDOW)
      const small = sse([created, failure], { split })
      const through = await post(() => small.res)
      assert.equal(through.status, 200, `${name} split=${split}`)
      assert.equal(await through.text(), small.text)
    }
  }
})

test("an invalid_prompt that says what is wrong is the vendor's, however long the request", async () => {
  // 网关对超窗只说 "invalid request"；说了具体毛病的是别的拒绝（int8259 对 #3209 的审阅）
  const named = { code: "invalid_prompt", message: "unsupported parameter: temperature", type: "invalid_request_error" }
  const res = await post(() => new Response(JSON.stringify(named), { status: 200, headers: { "content-type": "application/json" } }), { input: PAST_THE_END })
  assert.equal(res.status, 200)
  assert.equal(await res.text(), JSON.stringify(named))
  for (const [name, failure] of [
    ["error event", { event: "error", data: { type: "error", error: named } }],
    ["response.failed", { event: "response.failed", data: { type: "response.failed", response: { id: "resp_1", status: "failed", error: named } } }],
  ]) {
    const s = sse([created, failure])
    const through = await post(() => s.res, { input: PAST_THE_END })
    assert.equal(through.status, 200, name)
    assert.equal(await through.text(), s.text, name)
  }
  // 大小写和句点不算说了别的
  const polite = { ...INVALID_PROMPT, message: "Invalid Request." }
  const again = await post(() => new Response(JSON.stringify(polite), { status: 200, headers: { "content-type": "application/json" } }), { input: PAST_THE_END })
  assert.equal(again.status, 400)
  assert.match((await again.json()).error.message, PAST_WINDOW)
})

test("the too-long reply keeps what the gateway said about retrying", async () => {
  // magpie 按候选认 X-Should-Retry（yetone/magpie#10269）：网关给了就照带，没给不编
  const said = (stream) => {
    const headers = { "x-should-retry": "false", "x-request-id": "rq-2" }
    if (!stream) return new Response(JSON.stringify(INVALID_PROMPT), { status: 200, headers: { ...headers, "content-type": "application/json" } })
    return new Response(sse([created, { event: "error", data: { type: "error", error: INVALID_PROMPT } }]).text, { status: 200, headers: { ...headers, "content-type": "text/event-stream" } })
  }
  for (const stream of [false, true]) {
    const res = await post(() => said(stream), { input: PAST_THE_END })
    assert.equal(res.status, 400)
    assert.equal(res.headers.get("x-should-retry"), "false", `stream=${stream}`)
    assert.equal(res.headers.get("x-request-id"), "rq-2", `stream=${stream}`)
  }
  assert.equal((await post(invalidPromptBody, { input: PAST_THE_END })).headers.get("x-should-retry"), null)
})

test("what counts as near the window's end is the catalog's number once the models hook has read it", async () => {
  const plugin = createPlugin({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ code: 0, data: { models: [{ ...CATALOG_ENTRY, slug: "xtest-small", context_window: 200000 }] } }) }),
  })
  await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
  // 64 万字节 ≈ 16 万 token：过了 200,000 的八成，离补位表里 1,048,576 的八成还远
  const input = [asked("x".repeat(640000))]
  const narrow = await post(invalidPromptBody, { model: "xtest-small", input })
  assert.equal(narrow.status, 400)
  assert.match((await narrow.json()).error.message, /more than xtest-small takes here, though its context window is 200000/)
  const wide = await post(invalidPromptBody, { input })
  assert.equal(wide.status, 200)
  assert.equal(await wide.text(), JSON.stringify(INVALID_PROMPT))
})

const okRes = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

test("models hook maps the live catalog and keeps the old list on network failure", async () => {
  const plugin = createPlugin({
    fetchImpl: async (url) => {
      assert.equal(url, MODEL_MANAGER_URL)
      return okRes({ code: 0, data: { models: [CATALOG_ENTRY, { slug: "xopglm52", display_name: "GLM-5.2", context_window: 1048576, max_output_tokens: 32768, input_modalities: ["text"], visibility: "list", supported_in_api: true, supported_reasoning_levels: [{ effort: "high" }] }] } })
    },
  })
  const rows = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
  assert.deepEqual(Object.keys(rows), [
    "spark-x2.6-4b",
    "xopglm52",
    "xdeepseek-flash-in",
    "zhipu/glm-5.4",
    "zhipu/glm-5.3",
    "zhipu/glm-5.3-flash",
    "moonshot/kimi-k2.8-preview",
  ])
  assert.equal(rows["spark-x2.6-4b"].free, true)
  // 目录没上的模型由 EXTRA_CATALOG 补位，形状与目录行一致（context/推理档位都在）。
  assert.equal(rows["xdeepseek-flash-in"].name, "DeepSeek-V4.1-Flash")
  assert.equal(rows["xdeepseek-flash-in"].limit.context, 1048576)
  assert.equal(rows["xdeepseek-flash-in"].reasoning, true)

  const keep = createPlugin({ fetchImpl: async () => { throw new Error("down") } })
  const previousProvider = { models: { kept: true } }
  assert.deepEqual(
    await keep.provider.models(previousProvider, { auth: { type: "api", key: "k" } }),
    previousProvider.models,
  )

  const expired = createPlugin({ fetchImpl: async () => okRes({}, 401) })
  await assert.rejects(
    expired.provider.models({ models: {} }, { auth: { type: "api", key: "k" } }),
    (e) => e.signIn === "expired",
  )

  const malformed = createPlugin({ fetchImpl: async () => okRes({ data: {} }) })
  await assert.rejects(malformed.provider.models({ models: {} }, { auth: { type: "api", key: "k" } }))
})

// plugins#2734（bibibiu-84）：2026-12-19 目录只给这 6 个，桌面端列 11 个；差的是
// xdeepseek-flash-in 和智谱、月之暗面经网关转发的 4 个第三方 id。
const REPORTED_CATALOG = ["xopglm52", "astronclaw-auto", "xopdsv4flash0731in", "xopdeepseekv4pro0813", "spark-x2.6", "spark-x2.6-4b"]
const THIRD_PARTY = ["zhipu/glm-5.4", "zhipu/glm-5.3", "zhipu/glm-5.3-flash", "moonshot/kimi-k2.8-preview"]
const catalogRow = (slug) => ({ slug, display_name: `${slug}（目录）`, context_window: 4096, max_output_tokens: 512, input_modalities: ["text"], visibility: "list", supported_in_api: true, supported_reasoning_levels: [{ effort: "high" }] })

test("the reporter's 6-model catalog lists the desktop's 11, the third-party ids included (#2734)", async () => {
  const plugin = createPlugin({
    fetchImpl: async () => okRes({ code: 0, data: { models: REPORTED_CATALOG.map(catalogRow) } }),
  })
  const rows = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
  assert.deepEqual(Object.keys(rows), [...REPORTED_CATALOG, "xdeepseek-flash-in", ...THIRD_PARTY])
  const names = { "zhipu/glm-5.4": "GLM-5.4", "zhipu/glm-5.3": "GLM-5.3", "zhipu/glm-5.3-flash": "GLM-5.3-Flash", "moonshot/kimi-k2.8-preview": "Kimi-K2.8-Preview" }
  for (const id of THIRD_PARTY) {
    assert.equal(rows[id].id, id)
    assert.equal(rows[id].name, names[id])
    assert.equal(rows[id].reasoning, true)
    // 档位只放报告人实测网关收下的三档。
    assert.deepEqual(Object.keys(rows[id].variants), ["none", "high", "max"])
    assert.deepEqual(rows[id].limit, { context: 1048576, output: 100000 })
  }
})

test("a third-party id the catalog returns is listed once, from the catalog's row (#2734)", async () => {
  const plugin = createPlugin({
    fetchImpl: async () => okRes({ code: 0, data: { models: [...REPORTED_CATALOG, "zhipu/glm-5.4"].map(catalogRow) } }),
  })
  const rows = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
  const ids = Object.keys(rows)
  assert.equal(ids.filter((id) => id === "zhipu/glm-5.4").length, 1)
  assert.equal(ids.length, new Set(ids).size)
  assert.equal(ids.length, 11)
  assert.equal(rows["zhipu/glm-5.4"].name, "zhipu/glm-5.4（目录）")
  assert.equal(rows["zhipu/glm-5.4"].limit.context, 4096)
  assert.equal(rows["zhipu/glm-5.3"].name, "GLM-5.3")
})

test("catalog rows win over EXTRA_CATALOG for the same slug", async () => {
  const plugin = createPlugin({
    fetchImpl: async () => okRes({
      code: 0,
      data: { models: [{ slug: "xdeepseek-flash-in", display_name: "DeepSeek-V4.1-Flash（目录）", context_window: 4096, max_output_tokens: 512, visibility: "list", supported_in_api: true, supported_reasoning_levels: [{ effort: "none" }] }] },
    }),
  })
  const rows = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
  assert.equal(rows["xdeepseek-flash-in"].name, "DeepSeek-V4.1-Flash（目录）")
  assert.equal(rows["xdeepseek-flash-in"].limit.context, 4096)
})

test("EXTRA_CATALOG does not revive a slug the catalog delisted", async () => {
  // 目录给了这个名字但标成 hidden：那是上游下架的表态，补位表不能把它复活。
  const plugin = createPlugin({
    fetchImpl: async () => okRes({
      code: 0,
      data: { models: [
        { slug: "xopglm52", display_name: "GLM-5.2", visibility: "list", supported_in_api: true, supported_reasoning_levels: [{ effort: "none" }] },
        { slug: "xdeepseek-flash-in", display_name: "DeepSeek-V4.1-Flash", visibility: "hidden", supported_in_api: true, supported_reasoning_levels: [{ effort: "none" }] },
      ] },
    }),
  })
  const rows = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
  // 目录没提过的第三方 id 照常补位，被标 hidden 的那个不补。
  assert.deepEqual(Object.keys(rows), ["xopglm52", ...THIRD_PARTY])
})

test("an empty catalog is still an error, EXTRA_CATALOG does not mask it", async () => {
  const plugin = createPlugin({ fetchImpl: async () => okRes({ code: 0, data: { models: [] } }) })
  await assert.rejects(
    plugin.provider.models({ models: {} }, { auth: { type: "api", key: "k" } }),
    /AStudio 模型目录为空/,
  )
})

test("catalog reads refuse redirects and carry a timeout", async () => {
  let init
  const plugin = createPlugin({
    fetchImpl: async (_url, options) => {
      init = options
      return okRes({ code: 0, data: { models: [CATALOG_ENTRY] } })
    },
  })
  await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
  assert.equal(init.redirect, "error")
  assert.ok(init.signal, "目录请求要带 AbortSignal 超时")
})

test("usage hook checks the credential without burning quota", async () => {
  const ok = createPlugin({ fetchImpl: async () => okRes({ code: 0, data: { models: [] } }) })
  assert.deepEqual(await ok.auth.usage(async () => ({ type: "api", key: "k" })), { plan: "AStudio", windows: [] })

  const expired = createPlugin({ fetchImpl: async () => okRes({}, 403) })
  const out = await expired.auth.usage(async () => ({ type: "api", key: "k" }))
  assert.equal(out.signIn, "expired")

  const down = createPlugin({ fetchImpl: async () => { throw new Error("no route") } })
  const err = await down.auth.usage(async () => ({ type: "api", key: "k" }))
  assert.match(err.error, /不可达/)

  assert.deepEqual(await ok.auth.usage(async () => undefined), {})
})

test("desktop login method is oauth, so magpie shows no key input box", () => {
  const plugin = createPlugin({ env: {}, registryQuery: () => null, readFileImpl: fakeFs({}) })
  const method = desktopMethod(plugin)
  // type:"api" 在 magpie 里就是一个 key 输入框 —— 本方法自己读磁盘，不该要用户输入。
  assert.equal(method.type, "oauth")
  assert.match(method.label, /桌面端/)
  assert.equal(method.prompts, undefined)
})

test("desktop login method reads real files through authorize", async () => {
  const plugin = createPlugin({
    env: { ASTUDIO_HOME: "D:\\astudio" },
    registryQuery: () => null,
    readFileImpl: fakeFs({
      "D:\\astudio/userdata/astron-session.json": JSON.stringify({ uid: "u9", modelBearerToken: "tok-9" }),
    }),
  })
  const out = await desktopMethod(plugin).authorize({})
  assert.equal(out.url, "")
  assert.match(out.instructions, /已读取本机 AStudio 登录态（u9）/)
  assert.equal(out.method, "auto")
  assert.deepEqual(await out.callback(), {
    type: "success",
    key: "tok-9",
    accountId: "u9",
    metadata: { uid: "u9", source: "D:\\astudio/userdata/astron-session.json", method: "desktop", session: undefined },
  })
})

test("desktop login method points at the official site and waits when nothing is on disk", async () => {
  let clock = 0
  const slept = []
  const plugin = createPlugin({
    env: {},
    registryQuery: () => null,
    readFileImpl: fakeFs({}),
    sleepImpl: async (ms) => {
      slept.push(ms)
      // 变异把 deadline 判断删掉时这里立刻报红，而不是让假 sleep 把事件循环占死。
      if (slept.length > 400) throw new Error("轮询没有封顶")
      clock += ms
    },
    nowMsImpl: () => clock,
  })
  const out = await desktopMethod(plugin).authorize({})
  assert.equal(out.url, OFFICIAL_SITE)
  assert.equal(out.method, "auto")
  assert.match(out.instructions, /没有找到 AStudio 桌面端登录态/)
  // 用户去装桌面端：等不到就是 failed，并告诉他装好后重试
  const failed = await out.callback()
  assert.equal(failed.type, "failed")
  assert.match(failed.error, /重新点一次/)
  // 轮询被 DESKTOP_WAIT_MS 封顶，不会无限等下去
  assert.equal(slept.length, DESKTOP_WAIT_MS / 2000)
})

test("desktop login method completes on its own once the desktop signs in", async () => {
  const session = JSON.stringify({ uid: "u7", modelBearerToken: "tok-7" })
  let reads = 0
  const plugin = createPlugin({
    env: { ASTUDIO_HOME: "D:\\astudio" },
    registryQuery: () => null,
    sleepImpl: async () => {},
    readFileImpl: (path) => {
      if (path !== "D:\\astudio/userdata/astron-session.json") throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
      reads += 1
      if (reads < 3) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
      return session
    },
  })
  const out = await desktopMethod(plugin).authorize({})
  assert.equal(out.url, OFFICIAL_SITE)
  assert.equal(reads, 1) // authorize 读一次
  assert.equal((await out.callback()).key, "tok-7")
  assert.equal(reads, 3)
})

test("waitForDesktopCredential stops at the deadline", async () => {
  let clock = 0
  const slept = []
  const result = await waitForDesktopCredential({
    read: () => ({ error: new Error("没找到") }),
    sleep: async (ms) => {
      slept.push(ms)
      clock += ms
    },
    now: () => clock,
    waitMs: 5000,
    stepMs: 2000,
  })
  assert.equal(result.status, "timeout")
  assert.equal(result.error.message, "没找到") // 超时要把最后一次的原因带出来
  assert.deepEqual(slept, [2000, 2000, 2000])
})

test("desktop login method refuses banned accounts instead of offering the site", async () => {
  const plugin = createPlugin({
    env: { ASTUDIO_HOME: "D:\\astudio" },
    registryQuery: () => null,
    readFileImpl: fakeFs({
      "D:\\astudio/userdata/astron-session.json": JSON.stringify({ banned: true, modelBearerToken: "tok" }),
    }),
  })
  // 宿主 host.js 不看 oauth authorize 结果里的 type，只看它抛出的 message 或 callback；
  // 抛错在任何宿主版本上都把原因原样交给用户。
  await assert.rejects(() => desktopMethod(plugin).authorize({}, {}), /封禁/)
})

test("desktop login method explains an unreadable session instead of pointing at install", async () => {
  const plugin = createPlugin({
    env: { ASTUDIO_HOME: "D:\\astudio" },
    registryQuery: () => null,
    readFileImpl: fakeFs({ "D:\\astudio/userdata/astron-session.json": "{ 不是 JSON" }),
  })
  const out = await desktopMethod(plugin).authorize({}, {})
  assert.equal(out.url, OFFICIAL_SITE)
  assert.match(out.instructions, /不是有效 JSON/)
  assert.doesNotMatch(out.instructions, /本机没有找到/)
})

test("desktop login method keeps a read error instead of calling the machine empty", async () => {
  const plugin = createPlugin({
    env: { ASTUDIO_HOME: "D:\\astudio" },
    registryQuery: () => null,
    readFileImpl: () => {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" })
    },
  })
  const out = await desktopMethod(plugin).authorize({}, {})
  assert.match(out.instructions, /读取失败.*EACCES/s) // 读不了 ≠ 没装
})

test("desktop login method reports the last reason when it times out", async () => {
  let clock = 0
  const slept = []
  const plugin = createPlugin({
    env: { ASTUDIO_HOME: "D:\\astudio" },
    registryQuery: () => null,
    readFileImpl: fakeFs({ "D:\\astudio/userdata/astron-session.json": "{}" }),
    sleepImpl: async (ms) => {
      slept.push(ms)
      if (slept.length > 400) throw new Error("轮询没有封顶")
      clock += ms
    },
    nowMsImpl: () => clock,
  })
  const out = await desktopMethod(plugin).authorize({}, {})
  const failed = await out.callback(undefined, {})
  assert.equal(failed.type, "failed")
  assert.match(failed.error, /没有 modelBearerToken.token/)
})

test("desktop login method stops polling when the sign-in is cancelled", async () => {
  let clock = 0
  const slept = []
  const controller = new AbortController()
  const plugin = createPlugin({
    env: {},
    registryQuery: () => null,
    readFileImpl: fakeFs({}),
    sleepImpl: async (ms) => {
      slept.push(ms)
      clock += ms
      controller.abort()
    },
    nowMsImpl: () => clock,
  })
  const out = await desktopMethod(plugin).authorize({}, { signal: controller.signal })
  const failed = await out.callback(undefined, { signal: controller.signal })
  assert.equal(failed.type, "failed")
  assert.match(failed.error, /取消/)
  assert.equal(slept.length, 1) // 取消后不再空转
})

test("desktop credential carries the cookie session for points and check-in", () => {
  const cred = readDesktopCredential({
    env: { ASTUDIO_HOME: "D:\\astudio" },
    readFileImpl: fakeFs({
      "D:\\astudio/userdata/astron-session.json": JSON.stringify({
        uid: "18800000000", accountId: "18800000000", token: "tok-36", ssoSessionId: "sso-36", modelBearerToken: "tok-65",
      }),
    }),
  })
  assert.deepEqual(cred.session, { token: "tok-36", ssoSessionId: "sso-36", accountId: "18800000000" })
})

test("buildCookieHeader mirrors the desktop client", () => {
  assert.equal(
    buildCookieHeader({ token: "T", ssoSessionId: "S", accountId: "A" }),
    "ssoSessionId=S; sso_sessionid=S; account_id=A; token=T",
  )
  assert.equal(buildCookieHeader({ token: "T", accountId: "A" }), "account_id=A; token=T")
  assert.equal(buildCookieHeader(undefined), "")
})

const jsonRes = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

test("studioJson unwraps the envelope and flags dead sessions", async () => {
  const session = { token: "T", ssoSessionId: "S", accountId: "A" }
  const data = await studioJson("points/balance", {
    session,
    operation: "测试",
    fetchImpl: async (input, init) => {
      assert.equal(String(input), STUDIO_API_BASE + "points/balance")
      assert.match(init.headers.cookie, /sso_sessionid=S/)
      return jsonRes({ flag: true, code: 0, desc: "成功", data: { totalBalance: 1 } })
    },
  })
  assert.deepEqual(data, { totalBalance: 1 })

  await assert.rejects(
    studioJson("points/balance", { session, operation: "测试", fetchImpl: async () => jsonRes({ flag: false, code: 80000, desc: "登录异常，请重新登录" }) }),
    (e) => e.signIn === "expired",
  )
  await assert.rejects(
    studioJson("points/balance", { session, operation: "测试", fetchImpl: async () => jsonRes({}, 401) }),
    (e) => e.signIn === "expired",
  )
  await assert.rejects(
    studioJson("points/balance", { session, operation: "测试", fetchImpl: async () => jsonRes({ flag: true, code: 500, desc: "boom" }) }),
    /boom/,
  )
})

// 上游 #2071：读失败/解析失败 = 未知，不是「登录失效」。只有明确鉴权答复才让用户重登。
test("a 5xx or a cut-off body is an error, not a dead sign-in", async () => {
  const session = { token: "T", ssoSessionId: "S", accountId: "A" }
  const html = { ok: false, status: 502, json: async () => { throw new SyntaxError("Unexpected token <") } }
  await assert.rejects(
    studioJson("points/balance", { session, operation: "测试", fetchImpl: async () => html }),
    (e) => e.signIn === undefined && /HTTP 502/.test(e.message),
  )
  const cutOff = { ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected end of JSON input") } }
  await assert.rejects(
    studioJson("points/balance", { session, operation: "测试", fetchImpl: async () => cutOff }),
    (e) => e.signIn === undefined && /不是 JSON/.test(e.message),
  )
  // 5xx 带 transient 供登录回调重试，且不标记失效。
  await assert.rejects(
    studioJson("points/balance", { session, operation: "测试", fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) }),
    (e) => e.transient === true && e.signIn === undefined,
  )
})

// plugins#2342：失败应答以前只留 desc，message/msg 与不是 JSON 的正文都被丢掉，
// 卡片和 magpie 日志里只剩一个状态码。应答自己说的话要带上；desc 优先、空 body、
// 登录失效判定一字不改。
test("a failed reply says what its body said", async () => {
  const session = { token: "T", ssoSessionId: "S", accountId: "A" }
  const textRes = (text, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => text })
  const call = (text, status) => studioJson("points/balance", { session, operation: "测试", fetchImpl: async () => textRes(text, status) })

  // 没有 desc 时补 message / msg。
  await assert.rejects(
    call(JSON.stringify({ flag: false, code: 11001001, message: "参数无效" })),
    (e) => e.message === "测试 失败（HTTP 200：参数无效）",
  )
  await assert.rejects(
    call(JSON.stringify({ flag: false, code: 11001001, msg: "服务繁忙" }), 503),
    (e) => e.message === "测试 失败（HTTP 503：服务繁忙）" && e.transient === true,
  )
  // desc 在就照旧用它，message 不抢。
  await assert.rejects(
    call(JSON.stringify({ flag: false, code: 7, desc: "拒绝", message: "别的" })),
    (e) => e.message === "测试 失败（HTTP 200：拒绝）",
  )

  // 不是 JSON：正文开头约 200 字，HTML 标签去掉、空白折叠。
  await assert.rejects(
    call("<html><body>\n  <p>网关超时，请稍后再试</p>\n</body></html>", 502),
    (e) => e.message === "测试 返回的不是 JSON（HTTP 502：网关超时，请稍后再试）" && e.signIn === undefined,
  )
  await assert.rejects(call("x".repeat(500), 502), (e) => /x{200}…/.test(e.message))

  // 空 body、没有可说的话：消息和以前完全一样。
  await assert.rejects(call("", 502), (e) => e.message === "测试 返回的不是 JSON（HTTP 502）")
  await assert.rejects(call(JSON.stringify({ flag: false, code: 7 }), 500), (e) => e.message === "测试 失败（HTTP 500）")

  // code 80000 / desc 里的「重新登录」仍是登录失效，不看 message。
  await assert.rejects(call(JSON.stringify({ flag: false, code: 80000, message: "别的" })), (e) => e.signIn === "expired")
  await assert.rejects(call(JSON.stringify({ flag: false, code: 7, desc: "登录异常，请重新登录" })), (e) => e.signIn === "expired")

  // 应答里像令牌的一串要打码，请求里的会话值更不能回显。
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "c2lnbmF0dXJl"].join(".")
  const real = { token: "tok-1234567890", ssoSessionId: "sso-1234567890", accountId: "18800000000" }
  await assert.rejects(
    studioJson("points/balance", { session: real, operation: "测试", fetchImpl: async () => textRes(`拒绝：${jwt} / tok-1234567890`, 500) }),
    (e) => /拒绝/.test(e.message) && !/eyJhbGci/.test(e.message) && !/tok-1234567890/.test(e.message),
  )
})

// 签到走的是同一个 studioJson：失败消息里也要有应答说的话。
test("a failed check-in says what the reply's body said", async () => {
  const plugin = createPlugin({
    fetchImpl: async (input) => {
      const url = String(input)
      if (url.includes("membership/plan-config")) {
        return { ok: false, status: 502, text: async () => JSON.stringify({ flag: false, code: 11001001, message: "签到配置服务不可用" }) }
      }
      throw new Error(`unexpected ${url}`)
    },
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "failed")
  assert.match(out.message, /HTTP 502/)
  assert.match(out.message, /签到配置服务不可用/)
})

test("outbound requests pin redirect:error, a timeout signal and the bearer header", async () => {
  const seen = []
  const plugin = createPlugin({
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), init })
      return String(url).includes("credits-balance")
        ? jsonRes({ code: "000000", message: "success", data: BALANCE })
        : jsonRes({ data: [MODEL_ENTRY] })
    },
  })
  await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "k" } })
  await plugin.auth.usage(async () => ({ type: "api", key: "k" }))
  assert.equal(seen.length, 2)
  for (const { url, init } of seen) {
    assert.equal(init.redirect, "error", url)
    assert.ok(init.signal, `${url} 缺少超时 signal`)
    assert.equal(init.headers.authorization, "Bearer k", url)
    assert.match(String(init.headers.accept), /json/, url)
  }
})

test("studioJson via usage: balance and membership map to quota windows", async () => {
  const session = { token: "T", ssoSessionId: "S", accountId: "A" }
  const plugin = createPlugin({
    // 时钟钉在 2026-11-06：否则 11-22 之后这条断言会随真实时间过期。
    nowMsImpl: () => Date.parse("2026-11-06T00:00:00+08:00"),
    fetchImpl: async (input) => {
      const url = String(input)
      if (url.includes("points/balance")) {
        return jsonRes({ flag: true, code: 0, data: { totalBalance: 7900, activityBalance: 7900, activityNextExpireTime: "2026-11-03T06:11:12", sparkTotalBalance: 35000, sparkActivityBalance: 35000 } })
      }
      if (url.includes("membership/me")) {
        return jsonRes({ flag: true, code: 0, data: { uid: 18800000000, active: true, planCode: "TRIAL", planName: "体验版" } })
      }
      if (url.includes("points/details")) {
        return jsonRes({ flag: true, code: 0, data: { total: 1, items: [sparkGrantRow(35000, "2026-11-22T21:34:30")] } })
      }
      throw new Error(`unexpected ${url}`)
    },
  })
  const out = await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { session } }))
  assert.equal(out.plan, "体验版")
  assert.equal(out.user, "18800000000")
  assert.deepEqual(out.windows[0], { name: "通用积分", balance: 7900, aside: false, runsOutAt: "2026-11-03T06:11:12", runsOut: 7900 })
  // 星火到期从入账流水推（balance 接口不给星火到期时间）。
  assert.deepEqual(out.windows[1], { name: "星火积分", balance: 35000, aside: false, models: ["spark-x2.5", "spark-x2.6"], runsOutAt: "2026-11-22T13:34:30.000Z", runsOut: 35000 })
})

test("usage spark window omits expiry when the ledger query fails", async () => {
  const session = { token: "T", ssoSessionId: "S", accountId: "A" }
  const plugin = createPlugin({
    fetchImpl: async (input) => {
      const url = String(input)
      if (url.includes("points/balance")) {
        return jsonRes({ flag: true, code: 0, data: { totalBalance: 7900, activityBalance: 7900, sparkTotalBalance: 35000, sparkActivityBalance: 35000 } })
      }
      if (url.includes("membership/me")) {
        return jsonRes({ flag: true, code: 0, data: { uid: 18800000000, active: true, planCode: "TRIAL", planName: "体验版" } })
      }
      if (url.includes("points/details")) {
        return jsonRes({ flag: false, code: 11001001, desc: "参数无效" })
      }
      throw new Error(`unexpected ${url}`)
    },
  })
  const out = await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { session } }))
  // 到期推算失败不塌方：星火窗口退回无 runsOut 形态。
  assert.deepEqual(out.windows[1], { name: "星火积分", balance: 35000, aside: false, models: ["spark-x2.5", "spark-x2.6"] })
})

const checkinFetch = (balanceSequence, { popups = [], identityAssert, popupFails = false, onComplete, completeFails = false, ledger, ledgerSequence, ledgerFails = false, sparkLedger, sparkPages, sparkTotalBalance } = {}) => {
  let balanceCalls = 0
  let ledgerCalls = 0
  return async (input, init) => {
    const url = String(input)
    if (identityAssert) identityAssert(init.headers, init)
    if (url.includes("membership/plan-config")) {
      return jsonRes({ flag: true, code: 0, data: { dailyLoginEnabled: true, dailyLoginValidDays: 31, plans: [{ planCode: "TRIAL", dailyLoginPoints: 100 }] } })
    }
    if (url.includes("points/balance")) {
      balanceCalls += 1
      const total = balanceSequence[Math.min(balanceCalls - 1, balanceSequence.length - 1)]
      // 星火余额单给：到期提示说的是「某批还剩多少」，没有余额就说不出来。
      return jsonRes({ flag: true, code: 0, data: { totalBalance: total, activityBalance: total, ...(sparkTotalBalance === undefined ? {} : { sparkTotalBalance }) } })
    }
    if (url.includes("points/details")) {
      if (ledgerFails) return jsonRes({ flag: false, code: 11001001, desc: "参数无效" })
      // 当日窗口（起止同日）=「每日登录赠送」查询；跨 60 天窗口 = 星火到期查询。
      const params = new URL(url).searchParams
      const isDailyQuery = params.get("startTime")?.slice(0, 10) === params.get("endTime")?.slice(0, 10)
      if (!isDailyQuery && sparkPages) {
        const page = Number(params.get("pageNum") ?? 1)
        const items = sparkPages[page - 1] ?? []
        return jsonRes({ flag: true, code: 0, data: { total: 0, pageNum: page, pageSize: 50, items } })
      }
      // ledgerSequence 区分「签到前读」与「签到后读」：前者没有行，后者有。
      let items
      if (isDailyQuery) {
        ledgerCalls += 1
        items = ledgerSequence
          ? ledgerSequence[Math.min(ledgerCalls - 1, ledgerSequence.length - 1)]
          : ledger
      } else {
        items = sparkLedger
      }
      return jsonRes({ flag: true, code: 0, data: { total: items?.length ?? 0, pageNum: 1, pageSize: 50, items: items ?? [] } })
    }
    if (url.includes("client-popups/pending")) {
      if (popupFails) return jsonRes({ flag: false, code: 11001001, desc: "客户端平台、版本或构建号无效", data: null })
      return jsonRes({ flag: true, code: 0, data: popups })
    }
    if (url.includes("client-popups/complete")) {
      if (completeFails) return jsonRes({ flag: false, code: 11003002, desc: "每日奖励已领取" }, 409)
      if (onComplete) onComplete(JSON.parse(init.body))
      return jsonRes({ flag: true, code: 0, data: null })
    }
    if (url.includes("membership/me") || url.includes("points/summary")) {
      return jsonRes({ flag: true, code: 0, data: {} })
    }
    throw new Error(`unexpected ${url}`)
  }
}

const dailyGrantRow = (createTime = "2026-11-06T00:00:30", amount = 100) => ({
  assetCode: "GENERAL_POINTS", deductions: [], direction: "CREDIT", operation: "GRANT",
  amount, balanceAfter: 8000, sourceType: "ACTIVITY", reason: "每日登录赠送", createTime,
  expireTime: "2026-12-07T00:00:30",
})

const sparkGrantRow = (amount, expireTime) => ({
  assetCode: "SPARK_POINTS", deductions: [], direction: "CREDIT", operation: "GRANT",
  amount, balanceAfter: 35000, sourceType: "ACTIVITY", reason: "1024讯飞开发者节狂欢", createTime: "2026-10-22T21:34:30",
  expireTime,
})

const dailyRewardPopup = [{
  popupId: 42, popupCode: "DAILY_LOGIN_REWARD_V1", popupType: "BANNER", componentType: "DAILY_REWARD_DIALOG",
  priority: 100, instanceKey: "20261109", payload: { confirmText: "知道了", title: "今日登录积分已到账" },
}]

const otherRewardPopup = {
  popupId: 7, popupCode: "CLIENT_DOWNLOAD_REWARD", popupType: "MODAL", componentType: "CLIENT_DOWNLOAD_REWARD_DIALOG",
  priority: 300, instanceKey: "download", payload: {},
}

const checkinAuth = { type: "api", key: "k", metadata: { session: { token: "T", ssoSessionId: "S", accountId: "A" } } }

test("check-in completes the pending daily reward popup and claims from the ledger", async () => {
  // 主路径：当日还没有 GRANT 行 ⇒ complete 这一条每日奖励弹窗 ⇒ 再读流水。
  const completed = []
  const plugin = createPlugin({
    fetchImpl: checkinFetch([7900, 8000], {
      popups: dailyRewardPopup,
      ledgerSequence: [[], [dailyGrantRow()]],
      onComplete: (body) => completed.push(body),
    }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "claimed")
  assert.equal(out.credit, 100)
  assert.match(out.message, /本次领取/)
  assert.deepEqual(completed, [{ popupId: 42, instanceKey: "20261109" }])
})

test("check-in trusts the daily grant ledger and writes nothing when already granted", async () => {
  // 当日已有 GRANT 行：done，一个弹窗不读、一个写请求不发。
  let popupReads = 0
  let completeCalls = 0
  const plugin = createPlugin({
    fetchImpl: async (input, init) => {
      const url = String(input)
      if (url.includes("client-popups/pending")) popupReads += 1
      if (url.includes("client-popups/complete")) completeCalls += 1
      return checkinFetch([8000, 8000], { ledger: [dailyGrantRow()] })(input, init)
    },
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "done")
  assert.equal(out.credit, 100)
  assert.match(out.message, /已发放/)
  assert.equal(popupReads, 0)
  assert.equal(completeCalls, 0)
})

test("check-in never reports done without a daily grant ledger row", async () => {
  const completed = []
  const plugin = createPlugin({
    fetchImpl: checkinFetch([7900, 7900], { popups: [], ledger: [], onComplete: (body) => completed.push(body) }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "inactive")
  assert.notEqual(out.outcome, "done")
  assert.equal(completed.length, 0)
})

test("check-in claims when the grant lands after the complete call", async () => {
  // complete 之后才有 GRANT 行 ⇒ 本次领取。
  const completed = []
  const plugin = createPlugin({
    fetchImpl: checkinFetch([7900, 8000], {
      popups: dailyRewardPopup,
      ledgerSequence: [[], [dailyGrantRow()]],
      onComplete: (body) => completed.push(body),
    }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "claimed")
  assert.equal(completed.length, 1)
})

test("check-in completes only the daily reward popup among mixed popups", async () => {
  const completed = []
  const plugin = createPlugin({
    fetchImpl: checkinFetch([7900, 8000], {
      popups: [otherRewardPopup, ...dailyRewardPopup],
      ledgerSequence: [[], [dailyGrantRow()]],
      onComplete: (body) => completed.push(body),
    }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "claimed")
  assert.deepEqual(completed, [{ popupId: 42, instanceKey: "20261109" }])
})

test("check-in message warns about spark points expiring within 7 days", async () => {
  // 星火大额批次 5 天后到期：签到消息要带上提醒。
  const soon = new Date(Date.now() + 5 * 86400000)
  const p2 = (n) => String(n).padStart(2, "0")
  const stamp = `${soon.getFullYear()}-${p2(soon.getMonth() + 1)}-${p2(soon.getDate())}T21:34:30`
  const plugin = createPlugin({
    fetchImpl: checkinFetch([8000, 8000], {
      ledger: [dailyGrantRow()],
      sparkLedger: [sparkGrantRow(35000, stamp)],
      sparkTotalBalance: 35000,
    }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "done")
  assert.match(out.message, /35000 星火积分 \d 天内到期|35000 星火积分 今天到期/)
})

test("check-in message stays quiet when spark expiry is far away", async () => {
  const far = new Date(Date.now() + 40 * 86400000)
  const p2 = (n) => String(n).padStart(2, "0")
  const stamp = `${far.getFullYear()}-${p2(far.getMonth() + 1)}-${p2(far.getDate())}T21:34:30`
  const plugin = createPlugin({
    fetchImpl: checkinFetch([8000, 8000], {
      ledger: [dailyGrantRow()],
      sparkLedger: [sparkGrantRow(35000, stamp)],
      sparkTotalBalance: 35000,
    }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.doesNotMatch(out.message, /到期/)
})

test("check-in fails without writes when the ledger query fails", async () => {
  // 流水是唯一判据：读不到就不能猜，也不发 complete。
  const completed = []
  const plugin = createPlugin({
    fetchImpl: checkinFetch([7900, 7900], { ledgerFails: true, popups: dailyRewardPopup, onComplete: (body) => completed.push(body) }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "failed")
  assert.match(out.message, /获得明细|参数无效/)
  assert.equal(completed.length, 0)
})

test("check-in reports ineligible without a session and inactive without the campaign", async () => {
  const noSession = createPlugin()
  const out = await noSession.auth.checkin(async () => ({ type: "api", key: "k", metadata: {} }))
  assert.equal(out.outcome, "ineligible")

  const inactive = createPlugin({
    fetchImpl: async () => jsonRes({ flag: true, code: 0, data: { dailyLoginEnabled: false, dailyLoginValidDays: 0, plans: [] } }),
    sleepImpl: async () => {},
  })
  const out2 = await inactive.auth.checkin(async () => checkinAuth)
  assert.equal(out2.outcome, "inactive")
})

test("check-in sends the desktop client identity on account requests", async () => {
  const seen = []
  const plugin = createPlugin({
    fetchImpl: checkinFetch([7900, 7900], {
      identityAssert: (headers, init) => seen.push({ headers, method: init.method ?? "GET" }),
    }),
    sleepImpl: async () => {},
  })
  await plugin.auth.checkin(async () => checkinAuth)
  // 没有待领取弹窗的 inactive 路径只发只读 GET：plan-config、当日流水、pending。
  const gets = seen.filter((item) => item.method !== "POST")
  assert.equal(gets.length, 3)
  assert.ok(seen.every((item) => item.method !== "POST"))
  for (const { headers } of seen) {
    assert.equal(headers.clientType, process.platform === "darwin" ? "22" : "21")
    assert.equal(headers.studioVersion, STUDIO_VERSION)
  }
})

test("check-in reports inactive without completing when no daily popup is pending", async () => {
  const completed = []
  const plugin = createPlugin({
    fetchImpl: checkinFetch([7900, 7900], { popups: [], ledger: [], onComplete: (body) => completed.push(body) }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "inactive")
  assert.match(out.message, /没有待领取/)
  assert.equal(completed.length, 0)
})

test("check-in only completes popups that match the daily reward contract", async () => {
  // popupId 非正整数、instanceKey 为空：契约不成立，绝不 complete，也不判 done。
  for (const broken of [
    { ...dailyRewardPopup[0], popupId: 0 },
    { ...dailyRewardPopup[0], popupId: -1 },
    { ...dailyRewardPopup[0], instanceKey: "  " },
    { ...dailyRewardPopup[0], instanceKey: undefined },
  ]) {
    const completed = []
    const plugin = createPlugin({
      fetchImpl: checkinFetch([7900, 7900], { popups: [broken], ledger: [], onComplete: (body) => completed.push(body) }),
      sleepImpl: async () => {},
    })
    const out = await plugin.auth.checkin(async () => checkinAuth)
    assert.equal(out.outcome, "inactive")
    assert.equal(completed.length, 0)
  }
})

test("check-in ignores other popup types and never completes them", async () => {
  const completed = []
  const plugin = createPlugin({
    fetchImpl: checkinFetch([7900, 7900], {
      popups: [otherRewardPopup, { ...dailyRewardPopup[0], componentType: "NEW_USER_DIALOG" }],
      ledger: [],
      onComplete: (body) => completed.push(body),
    }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "inactive")
  assert.equal(completed.length, 0)
})

test("check-in fails without writes when the popup query fails", async () => {
  const completed = []
  const plugin = createPlugin({
    fetchImpl: checkinFetch([7900, 7900], { popupFails: true, ledger: [], onComplete: (body) => completed.push(body) }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "failed")
  assert.match(out.message, /11001001|平台|版本/)
  assert.equal(completed.length, 0)
})

test("check-in does not report done when complete succeeds but no grant row appears", async () => {
  // complete 成功 ≠ 到账：流水没有再复读一次，仍未出现就 failed。
  let sleeps = 0
  let ledgerReads = 0
  const completed = []
  const plugin = createPlugin({
    fetchImpl: async (input, init) => {
      const url = String(input)
      if (url.includes("points/details")) ledgerReads += 1
      return checkinFetch([7900, 7900], {
        popups: dailyRewardPopup,
        ledger: [],
        onComplete: (body) => completed.push(body),
      })(input, init)
    },
    sleepImpl: async () => { sleeps += 1 },
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "failed")
  assert.match(out.message, /流水未出现/)
  assert.equal(completed.length, 1)
  // complete 前 1 次 + complete 后立即 1 次 + 4 次轮询；不无限重试。
  assert.equal(ledgerReads, 6)
  assert.equal(sleeps, 4)
})

test("check-in stops polling the ledger as soon as the grant lands", async () => {
  // 流水第 1 次轮询就出现：读 3 次、等 1 次即收工；忽略 grant 的循环会读完 4 次预算。
  let sleeps = 0
  let ledgerReads = 0
  const inner = checkinFetch([7900, 8000], {
    popups: dailyRewardPopup,
    ledgerSequence: [[], [], [dailyGrantRow()]],
    onComplete: () => {},
  })
  const plugin = createPlugin({
    fetchImpl: async (input, init) => {
      if (String(input).includes("points/details")) {
        const params = new URL(String(input)).searchParams
        // 只数当日窗口的读；星火到期查询是跨 60 天窗口，不算轮询。
        if (params.get("startTime")?.slice(0, 10) === params.get("endTime")?.slice(0, 10)) ledgerReads += 1
      }
      return inner(input, init)
    },
    sleepImpl: async () => { sleeps += 1 },
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "claimed")
  assert.equal(out.credit, 100)
  assert.equal(ledgerReads, 3)
  assert.equal(sleeps, 1)
})

test("check-in keeps polling past a single retry when the grant is late", async () => {
  // 流水第 2 次轮询才出现：读 4 次、等 2 次；main 的单次复读会在这里放弃。
  let sleeps = 0
  let ledgerReads = 0
  const inner = checkinFetch([7900, 8000], {
    popups: dailyRewardPopup,
    ledgerSequence: [[], [], [], [dailyGrantRow()]],
    onComplete: () => {},
  })
  const plugin = createPlugin({
    fetchImpl: async (input, init) => {
      if (String(input).includes("points/details")) {
        const params = new URL(String(input)).searchParams
        // 只数当日窗口的读；星火到期查询是跨 60 天窗口，不算轮询。
        if (params.get("startTime")?.slice(0, 10) === params.get("endTime")?.slice(0, 10)) ledgerReads += 1
      }
      return inner(input, init)
    },
    sleepImpl: async () => { sleeps += 1 },
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "claimed")
  assert.equal(out.credit, 100)
  assert.equal(ledgerReads, 4)
  assert.equal(sleeps, 2)
})

test("check-in surfaces complete failures and does not claim", async () => {
  const plugin = createPlugin({
    fetchImpl: checkinFetch([7900, 7900], { popups: dailyRewardPopup, ledger: [], completeFails: true }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "failed")
  assert.match(out.message, /每日奖励领取/)
  assert.match(out.message, /已领取/)
})

test("check-in never calls init-app or auth/bearer-token", async () => {
  const paths = []
  const plugin = createPlugin({
    fetchImpl: async (input) => {
      const url = String(input)
      paths.push(url)
      if (url.includes("membership/plan-config")) {
        return jsonRes({ flag: true, code: 0, data: { dailyLoginEnabled: true } })
      }
      if (url.includes("points/balance")) {
        return jsonRes({ flag: true, code: 0, data: { totalBalance: 7900, activityBalance: 7900 } })
      }
      if (url.includes("client-popups/pending")) return jsonRes({ flag: true, code: 0, data: [] })
      if (url.includes("points/details")) return jsonRes({ flag: true, code: 0, data: { total: 0, items: [] } })
      return jsonRes({ flag: true, code: 0, data: {} })
    },
    sleepImpl: async () => {},
  })
  await plugin.auth.checkin(async () => checkinAuth)
  assert.ok(!paths.some((p) => p.includes("tenant-app/v2/init-app")))
  assert.ok(!paths.some((p) => p.includes("auth/bearer-token")))
})

test("check-in propagates dead sessions as signIn expired", async () => {
  const dead = createPlugin({
    fetchImpl: async () => jsonRes({ flag: false, code: 80000, desc: "登录异常，请重新登录" }, 200),
    sleepImpl: async () => {},
  })
  await assert.rejects(
    dead.auth.checkin(async () => checkinAuth),
    (e) => e.signIn === "expired",
  )
})

test("paste login method stores key plus cookie session inputs", async () => {
  const plugin = createPlugin()
  const method = pasteMethod(plugin)
  assert.match(method.label, /粘贴/)
  const out = await method.authorize({ modelBearerToken: "tok-p", uid: "u7", sessionToken: "tok-36", accountId: "A7", ssoSessionId: "sso-7" })
  assert.deepEqual(out, {
    type: "success",
    key: "tok-p",
    accountId: "A7",
    metadata: { uid: "u7", source: "paste", method: "paste", session: { token: "tok-36", accountId: "A7", ssoSessionId: "sso-7" } },
  })

  // 只有模型凭据也放行（无 Cookie 会话，积分/签到不可用），但缺失 key 拒绝。
  const bare = await method.authorize({ modelBearerToken: "tok-p" })
  assert.equal(bare.type, "success")
  assert.equal(bare.metadata.session, undefined)

  const missing = await method.authorize({})
  assert.equal(missing.type, "failed")
  assert.match(missing.error, /必填/)
})

// plugins#2745: magpie names an account by usage's user. The paste sign-in
// asks for 「账号 uid（可选，用于显示…）」, so what was typed there is the
// name, not membership.uid (the reporter's row read their accountId).
test("a pasted account is named by the optional display value it was given", async () => {
  const membershipUid = "22150598376"
  const plugin = createPlugin({
    fetchImpl: async (input) => {
      const url = String(input)
      if (url.includes("points/balance")) return jsonRes({ flag: true, code: 0, data: { totalBalance: 1300, sparkTotalBalance: 0 } })
      if (url.includes("membership/me")) return jsonRes({ flag: true, code: 0, data: { uid: Number(membershipUid), active: true, planCode: "TRIAL", planName: "体验版" } })
      if (url.includes("points/details")) return jsonRes({ flag: true, code: 0, data: { total: 0, items: [] } })
      if (url === MODEL_MANAGER_URL) return jsonRes({ data: [CATALOG_ENTRY] })
      throw new Error(`unexpected ${url}`)
    },
  })
  const signIn = await pasteMethod(plugin).authorize({ modelBearerToken: "tok-p", uid: " 主号 ", sessionToken: "tok-36", accountId: membershipUid, ssoSessionId: "sso-7" })
  const stored = { type: "api", key: signIn.key, metadata: signIn.metadata }
  const out = await plugin.auth.usage(async () => stored)
  assert.equal(out.plan, "体验版")
  assert.equal(out.user, "主号")

  // no cookie session: still named by it
  const bare = await pasteMethod(plugin).authorize({ modelBearerToken: "tok-p", uid: "主号" })
  const bareOut = await plugin.auth.usage(async () => ({ type: "api", key: bare.key, metadata: bare.metadata }))
  assert.equal(bareOut.user, "主号")

  // left empty, the account's own uid names it, as before
  const blank = await pasteMethod(plugin).authorize({ modelBearerToken: "tok-p", sessionToken: "tok-36", accountId: membershipUid })
  const blankOut = await plugin.auth.usage(async () => ({ type: "api", key: blank.key, metadata: blank.metadata }))
  assert.equal(blankOut.user, membershipUid)

  // a desktop sign-in's uid is read from the account: membership.uid stays
  const desktop = await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { uid: "u9", method: "desktop", session: { token: "T", ssoSessionId: "S", accountId: membershipUid } } }))
  assert.equal(desktop.user, membershipUid)
})

test("fallback discovery honors the injected homedir", () => {
  const cred = readDesktopCredential({
    env: {},
    registryQuery: () => null,
    homedir: "/home/t",
    readFileImpl: fakeFs({
      "/home/t/.acode/acode/userdata/astron-session.json": JSON.stringify({ uid: "u8", modelBearerToken: "tok-8" }),
    }),
  })
  assert.equal(cred.key, "tok-8")
  assert.equal(cred.source, "/home/t/.acode/acode/userdata/astron-session.json")
})

test("usage keeps signIn expired when the cookie session dies mid-read", async () => {
  const plugin = createPlugin({ fetchImpl: async () => jsonRes({}, 401) })
  const out = await plugin.auth.usage(async () => ({
    type: "api",
    key: "k",
    metadata: { session: { token: "T", accountId: "A" } },
  }))
  assert.equal(out.signIn, "expired")
  assert.match(out.error, /会话已失效/)
})

test("module export is a plugin factory", async () => {
  const plugin = await AStudioPlugin()
  assert.equal(typeof plugin.config, "function")
  assert.equal(typeof plugin.auth.loader, "function")
  assert.equal(plugin.auth.methods.length, 3)
})

// ---------------------------------------------------------------- 网页登录（多账号）

// 假浏览器模块：startBrowserHarvest 立刻给出一个收割结果，removeProfile 记账。
function fakeBrowser({ session = { token: "tok-web", accountId: "A-web", ssoSessionId: "sso-web" }, profilePath = "C:/tmp/astudio-profile" } = {}) {
  const calls = { started: 0, closed: 0, removed: [] }
  return {
    calls,
    startBrowserHarvest() {
      calls.started++
      return {
        promise: Promise.resolve({
          session,
          profilePath,
          close: async () => { calls.closed++ },
        }),
        abort: async () => {},
      }
    },
    async removeProfile(path) { calls.removed.push(path) },
  }
}

const webFetch = ({ uid = "u-web", token = "tok-model-web", exchangeStatus = 200 } = {}) => async (input) => {
  const url = String(input)
  if (url.includes("membership/me")) return jsonRes({ flag: true, code: 0, data: uid ? { uid } : {} })
  if (url.includes("auth/bearer-token")) {
    if (exchangeStatus !== 200) return jsonRes({}, exchangeStatus)
    return jsonRes({ flag: true, code: 0, data: { modelBearerToken: token } })
  }
  throw new Error(`unexpected ${url}`)
}

test("web login is the recommended oauth method, listed first", () => {
  const plugin = createPlugin()
  const method = webMethod(plugin)
  assert.equal(method.type, "oauth")
  assert.match(method.label, /推荐/)
  assert.match(method.label, /多账号/)
  assert.equal(method.prompts, undefined)
  assert.equal(plugin.auth.methods[0], method)
})

test("web login harvests cookies, exchanges the model token, and drops the browser profile", async () => {
  const browser = fakeBrowser()
  const plugin = createPlugin({ fetchImpl: webFetch(), browserModule: browser })
  const out = await webMethod(plugin).authorize({}, {})
  // 浏览器由插件自己弹出，宿主不要再开 url（mclaw 同款 opened:true）。
  assert.equal(out.url, "")
  assert.equal(out.opened, true)
  assert.match(out.instructions, /登录/)
  assert.equal(out.method, "auto")
  const result = await out.callback()
  assert.deepEqual(result, {
    type: "success",
    key: "tok-model-web",
    accountId: "u-web",
    metadata: {
      uid: "u-web",
      method: "web",
      source: STUDIO_WEB_URL,
      session: { token: "tok-web", accountId: "A-web", ssoSessionId: "sso-web" },
    },
  })
  assert.equal(browser.calls.started, 1)
  assert.equal(browser.calls.closed, 1)
  // 会话已进 metadata.session，浏览器目录不留第二份凭据。
  assert.deepEqual(browser.calls.removed, ["C:/tmp/astudio-profile"])
})

test("web login retries a transient membership read before failing", async () => {
  let reads = 0
  const sleeps = []
  const flaky = async (input) => {
    if (String(input).includes("membership/me") && reads++ === 0) throw new Error("network down")
    return webFetch()(input)
  }
  const plugin = createPlugin({ fetchImpl: flaky, sleepImpl: async (ms) => { sleeps.push(ms) }, browserModule: fakeBrowser() })
  const out = await webMethod(plugin).authorize({}, {})
  const result = await out.callback()
  assert.equal(result.type, "success")
  assert.equal(result.accountId, "u-web")
  assert.equal(reads, 2)
  // 真实等 2s 会让这条测试变成最慢的一条；注入 sleep 只验「等过」。
  assert.deepEqual(sleeps, [2000])
})

test("web login retries a membership read that answered 5xx", async () => {
  let reads = 0
  const flaky = async (input) => {
    if (String(input).includes("membership/me") && reads++ === 0) return jsonRes({}, 502)
    return webFetch()(input)
  }
  const plugin = createPlugin({ fetchImpl: flaky, sleepImpl: async () => {}, browserModule: fakeBrowser() })
  const result = await (await webMethod(plugin).authorize({}, {})).callback()
  assert.equal(result.type, "success")
  assert.equal(reads, 2)
})

test("web login refuses to promise a window when no browser is installed", async () => {
  const browser = {
    ...fakeBrowser(),
    browserExecutable: async () => { throw new Error("找不到 Chrome/Edge；请安装其中一个") },
  }
  const plugin = createPlugin({ fetchImpl: webFetch(), browserModule: browser })
  await assert.rejects(() => webMethod(plugin).authorize({}, {}), /找不到 Chrome/)
  assert.equal(browser.calls.started, 0)
})

test("check-in reads the ledger for a web session without a token cookie", async () => {
  const urls = []
  const plugin = createPlugin({
    nowMsImpl: () => Date.parse("2026-11-06T02:00:00Z"),
    fetchImpl: async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.includes("membership/plan-config")) {
        return jsonRes({ flag: true, code: 0, data: { dailyLoginEnabled: true } })
      }
      if (url.includes("points/details")) {
        return jsonRes({
          flag: true,
          code: 0,
          data: { items: [{ direction: "CREDIT", operation: "GRANT", reason: "每日登录赠送", amount: 100, createTime: "2026-11-06 00:00:30" }] },
        })
      }
      throw new Error(`unexpected ${url}`)
    },
  })
  // 网页登录收割的会话可以没有 token Cookie（只需 ssoSessionId + account_id）。
  const out = await plugin.auth.checkin(async () => ({
    type: "api",
    key: "k",
    metadata: { session: { accountId: "A-web", ssoSessionId: "S-web" } },
  }))
  assert.equal(out.outcome, "done")
  assert.ok(urls.some((url) => url.includes("points/details")))
})

test("web login drops the profile when the session cannot become an account", async () => {
  const browser = fakeBrowser()
  const plugin = createPlugin({ fetchImpl: webFetch({ uid: "" }), browserModule: browser })
  const out = await webMethod(plugin).authorize({}, {})
  const result = await out.callback()
  assert.equal(result.type, "failed")
  assert.match(result.error, /没有 uid/)
  assert.deepEqual(browser.calls.removed, ["C:/tmp/astudio-profile"])
  assert.equal(browser.calls.closed, 1)
})

test("web login drops the profile when the exchange is refused", async () => {
  const browser = fakeBrowser()
  const plugin = createPlugin({ fetchImpl: webFetch({ exchangeStatus: 401 }), browserModule: browser })
  const out = await webMethod(plugin).authorize({}, {})
  const result = await out.callback()
  assert.equal(result.type, "failed")
  assert.match(result.error, /会话已失效/)
  assert.deepEqual(browser.calls.removed, ["C:/tmp/astudio-profile"])
})

test("two web logins with different accounts return different accountIds", async () => {
  const signIn = async (uid) => {
    const plugin = createPlugin({ fetchImpl: webFetch({ uid }), browserModule: fakeBrowser() })
    const out = await webMethod(plugin).authorize({}, {})
    return (await out.callback()).accountId
  }
  // 宿主按 accountId 给账号池分格：uid 不同 = 两个账号，uid 相同 = 同一账号。
  assert.equal(await signIn("u-a"), "u-a")
  assert.equal(await signIn("u-b"), "u-b")
})

test("exchangeModelToken reads modelBearerToken and reports the envelope error", async () => {
  const session = { token: "T", accountId: "A" }
  assert.equal(await exchangeModelToken(session, webFetch({ token: "tok-x" })), "tok-x")
  await assert.rejects(() => exchangeModelToken(session, async () => jsonRes({ flag: false, code: 7, desc: "拒绝" })), /拒绝/)
  await assert.rejects(() => exchangeModelToken(session, async () => ({ ok: true, status: 200, json: async () => { throw new Error("x") } })), /不是 JSON/)
})

test("desktop sign-in falls back to account_id when the session has no uid", async () => {
  const plugin = createPlugin({
    env: { ASTUDIO_HOME: "D:\astudio" },
    readFileImpl: fakeFs({
      "D:\astudio/userdata/astron-session.json": JSON.stringify({
        accountId: "A-only", token: "tok-36", ssoSessionId: "sso-36", modelBearerToken: "tok-65",
      }),
    }),
  })
  const out = await desktopMethod(plugin).authorize({}, {})
  const result = await out.callback()
  assert.equal(result.accountId, "A-only")
})

test("the same account signed in both ways lands on one accountId", async () => {
  const plugin = createPlugin({
    env: { ASTUDIO_HOME: "D:\astudio" },
    readFileImpl: fakeFs({
      "D:\astudio/userdata/astron-session.json": JSON.stringify({
        uid: "u-same", accountId: "u-same", token: "tok-36", ssoSessionId: "sso-36", modelBearerToken: "tok-65",
      }),
    }),
    fetchImpl: webFetch({ uid: "u-same" }),
    browserModule: fakeBrowser(),
  })
  const desktop = await (await desktopMethod(plugin).authorize({}, {})).callback()
  const web = await (await webMethod(plugin).authorize({}, {})).callback()
  assert.equal(desktop.accountId, "u-same")
  assert.equal(web.accountId, desktop.accountId)
})

// ---------------------------------------------------------------- browser.mjs

const fakeChrome = (cookies = []) => ({
  cookies: async () => cookies,
  exited: false,
  close: async () => {},
})

test("browserExecutable uses the Windows default browser command", async () => {
  const expected = "D:\\Portable Chrome++\\chrome.exe"
  const executable = await astroBrowser.browserExecutable({
    platform: "win32",
    env: {},
    defaultBrowser: `"${expected}" --single-argument %1`,
    exists: path => path === expected,
  })
  assert.equal(executable, expected)
})

test("browserExecutable parses quoted and bare Windows browser commands", () => {
  assert.equal(windowsBrowserPath('"C:\\Chrome\\chrome.exe" --single-argument %1'), "C:\\Chrome\\chrome.exe")
  assert.equal(windowsBrowserPath("C:\\Edge\\msedge.exe --single-argument %1"), "C:\\Edge\\msedge.exe")
  assert.equal(windowsBrowserPath(""), undefined)
})

test("browserArgs adds --portable for a Chrome++ portable directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "astudio-portable-"))
  try {
    await writeFile(join(directory, "chrome++.ini"), "")
    const args = browserArgs({ browser: join(directory, "chrome.exe"), profile: directory, transport: "pipe" })
    assert.equal(args[0], "--portable")
    assert.ok(args.includes(`--user-data-dir=${directory}`))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("harvestAstronSession prefers the most specific domain and needs ssoSessionId plus account_id", async () => {
  const cookies = [
    { name: "token", value: "t-other", domain: ".example.com" },
    { name: "token", value: "t-generic", domain: ".xfyun.cn" },
    { name: "token", value: "t-passport", domain: "passport.xfyun.cn" },
    { name: "token", value: "t-host", domain: "agent.xfyun.cn" },
    { name: "account_id", value: "A1", domain: ".xfyun.cn" },
    { name: "ssoSessionId", value: "S1", domain: ".xfyun.cn" },
  ]
  assert.deepEqual((await astroBrowser.harvestAstronSession(fakeChrome(cookies))).session, {
    token: "t-host", accountId: "A1", ssoSessionId: "S1",
  })
  // 网页登录可能没有 token Cookie：账号面与换发只需 ssoSessionId + account_id。
  const noToken = cookies.filter((c) => c.name !== "token")
  assert.deepEqual((await astroBrowser.harvestAstronSession(fakeChrome(noToken))).session, {
    accountId: "A1", ssoSessionId: "S1",
  })
  assert.equal(await astroBrowser.harvestAstronSession(fakeChrome([{ name: "token", value: "t", domain: ".xfyun.cn" }])), undefined)
  assert.equal(await astroBrowser.harvestAstronSession(fakeChrome([
    { name: "account_id", value: "A1", domain: ".xfyun.cn" },
  ])), undefined)
})

test("startBrowserHarvest rejects, closes the window, and removes the profile on abort", async () => {
  let closed = 0
  const removed = []
  const open = async () => ({ ...fakeChrome(), close: async () => { closed++ } })
  const harvest = astroBrowser.startBrowserHarvest({
    startUrl: "https://example.com",
    profilePath: "C:/tmp/astudio-abort-profile",
    open,
    removeProfileImpl: async (path) => { removed.push(path) },
  })
  // 先挂 rejection 断言再 abort：abort 会立刻让 promise 拒绝。
  const rejected = assert.rejects(() => harvest.promise, /登录已取消/)
  await harvest.abort()
  await rejected
  assert.equal(closed, 1)
  // 宿主取消后 callback 不会再被调，profile 没人认领，必须删掉（abort 与 catch
  // 都会删，rm 幂等，所以只断言「删过这个路径」）。
  assert.ok(removed.includes("C:/tmp/astudio-abort-profile"))
})

test("startBrowserHarvest times out when no sign-in appears", async () => {
  const removed = []
  const open = async () => fakeChrome()
  const harvest = astroBrowser.startBrowserHarvest({
    startUrl: "https://example.com",
    deadlineMs: 0,
    open,
    removeProfileImpl: async (path) => { removed.push(path) },
  })
  await assert.rejects(() => harvest.promise, (error) => {
    assert.match(error.message, /登录超时/)
    // 不足 1 分钟要说秒，不能渲染成「0 分钟」。
    assert.doesNotMatch(error.message, /0 分钟/)
    return true
  })
  assert.equal(removed.length, 1)
})

test("startBrowserHarvest removes the profile when the browser cannot start", async () => {
  const removed = []
  const harvest = astroBrowser.startBrowserHarvest({
    startUrl: "https://example.com",
    profilePath: "C:/tmp/never-opened",
    open: async () => { throw new Error("找不到浏览器") },
    removeProfileImpl: async (path) => { removed.push(path) },
  })
  await assert.rejects(() => harvest.promise, /找不到浏览器/)
  assert.deepEqual(removed, ["C:/tmp/never-opened"])
})

test("web login does not retry a deterministic 4xx", async () => {
  let calls = 0
  const plugin = createPlugin({
    fetchImpl: async (input) => {
      if (String(input).includes("membership/me")) {
        calls++
        return jsonRes({ flag: false, code: 7, desc: "参数无效" }, 400)
      }
      return webFetch()(input)
    },
    browserModule: fakeBrowser(),
  })
  const out = await webMethod(plugin).authorize({}, {})
  const result = await out.callback()
  assert.equal(result.type, "failed")
  assert.match(result.error, /参数无效/)
  assert.equal(calls, 1)
})

test("usage reads the account API from a token-less web session", async () => {
  const seen = []
  const plugin = createPlugin({
    fetchImpl: async (input) => {
      seen.push(String(input))
      if (String(input).includes("points/balance")) {
        return jsonRes({ flag: true, code: 0, data: { totalBalance: 42 } })
      }
      if (String(input).includes("membership/me")) return jsonRes({ flag: true, code: 0, data: { uid: "u" } })
      return jsonRes({ flag: true, code: 0, data: {} })
    },
  })
  const out = await plugin.auth.usage(async () => ({
    type: "api",
    key: "k",
    metadata: { session: { accountId: "A", ssoSessionId: "S" } },
  }))
  assert.ok(seen.some((u) => u.includes("points/balance")))
  assert.equal(out.windows[0].balance, 42)
})

// ---------------------------------------------------------------- 北京时间窗口

test("check-in builds the daily ledger window in Beijing time", async () => {
  // 北京 2026-11-06 00:00:30（UTC 还是 11-05）：窗口必须是北京的当日，
  // 否则午夜批量发放会被算到窗口外，签到误报 inactive。
  const seen = []
  const plugin = createPlugin({
    nowMsImpl: () => Date.parse("2026-11-05T16:00:30Z"),
    fetchImpl: async (input) => {
      const url = String(input)
      seen.push(url)
      if (url.includes("points/details")) return jsonRes({ flag: true, code: 0, data: { items: [] } })
      if (url.includes("membership/plan-config")) return jsonRes({ flag: true, code: 0, data: { dailyLoginEnabled: true } })
      if (url.includes("points/balance")) return jsonRes({ flag: true, code: 0, data: { totalBalance: 8000, activityBalance: 8000 } })
      return jsonRes({ flag: true, code: 0, data: {} })
    },
    sleepImpl: async () => {},
  })
  await plugin.auth.checkin(async () => checkinAuth)
  const daily = seen.find((url) => url.includes("points/details"))
  const params = new URL(daily).searchParams
  assert.equal(params.get("startTime"), "2026-11-06 00:00:00")
  assert.equal(params.get("endTime"), "2026-11-06 00:00:30")
})

test("spark expiry window also uses Beijing bounds", async () => {
  const seen = []
  const plugin = createPlugin({
    nowMsImpl: () => Date.parse("2026-11-06T00:00:00+08:00"),
    fetchImpl: async (input) => {
      const url = String(input)
      seen.push(url)
      if (url.includes("points/balance")) {
        return jsonRes({ flag: true, code: 0, data: { totalBalance: 0, activityBalance: 0, sparkTotalBalance: 35000 } })
      }
      if (url.includes("membership/me")) return jsonRes({ flag: true, code: 0, data: {} })
      if (url.includes("points/details")) return jsonRes({ flag: true, code: 0, data: { items: [] } })
      throw new Error(`unexpected ${url}`)
    },
  })
  await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { session: { token: "T", accountId: "A" } } }))
  const spark = seen.find((url) => url.includes("points/details"))
  const params = new URL(spark).searchParams
  assert.equal(params.get("startTime"), "2026-09-07 00:00:00")
  assert.equal(params.get("endTime"), "2026-11-06 00:00:00")
})

test("check-in ignores a GRANT row that is not the daily login grant", async () => {
  // reason 过滤：别的活动赠送不能冒充每日登录积分。
  const plugin = createPlugin({
    fetchImpl: checkinFetch([8000, 8000], { ledger: [{ ...dailyGrantRow(), reason: "活动奖励" }] }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.equal(out.outcome, "inactive")
})

test("spark expiry sums one batch, skips expired rows, and reports the batch's remainder", async () => {
  const plugin = createPlugin({
    nowMsImpl: () => Date.parse("2026-11-06T00:00:00+08:00"),
    fetchImpl: async (input) => {
      const url = String(input)
      if (url.includes("points/balance")) {
        return jsonRes({ flag: true, code: 0, data: { totalBalance: 0, activityBalance: 0, sparkTotalBalance: 20000 } })
      }
      if (url.includes("membership/me")) return jsonRes({ flag: true, code: 0, data: {} })
      if (url.includes("points/details")) {
        return jsonRes({ flag: true, code: 0, data: { items: [
          sparkGrantRow(10000, "2026-11-22T21:34:30"),
          sparkGrantRow(25000, "2026-11-22T21:34:30"),
          sparkGrantRow(9999, "2026-10-01T00:00:00"), // 已过期，跳过
        ] } })
      }
      throw new Error(`unexpected ${url}`)
    },
  })
  const out = await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { session: { token: "T", accountId: "A" } } }))
  // 同批 10000+25000=35000，但余额只剩 20000 ⇒ 这批还剩 20000（余额摊到批次上）。
  const spark = out.windows.find((w) => w.name === "星火积分")
  assert.equal(spark.runsOut, 20000)
  assert.equal(spark.runsOutAt, "2026-11-22T13:34:30.000Z")
})

test("spark expiry reads past the first page of ledger rows", async () => {
  const filler = Array.from({ length: 50 }, (_, i) => ({ ...dailyGrantRow(), createTime: `2026-10-${String((i % 28) + 1).padStart(2, "0")}T00:00:00` }))
  const plugin = createPlugin({
    nowMsImpl: () => Date.parse("2026-11-06T00:00:00+08:00"),
    fetchImpl: async (input) => {
      const url = String(input)
      if (url.includes("points/balance")) {
        return jsonRes({ flag: true, code: 0, data: { totalBalance: 0, activityBalance: 0, sparkTotalBalance: 35000 } })
      }
      if (url.includes("membership/me")) return jsonRes({ flag: true, code: 0, data: {} })
      if (url.includes("points/details")) {
        const page = Number(new URL(url).searchParams.get("pageNum") ?? 1)
        const items = page === 1 ? filler : [sparkGrantRow(35000, "2026-11-22T21:34:30")]
        return jsonRes({ flag: true, code: 0, data: { items } })
      }
      throw new Error(`unexpected ${url}`)
    },
  })
  const out = await plugin.auth.usage(async () => ({
    type: "api",
    key: "k",
    metadata: { session: { token: "T", accountId: "A" } },
  }))
  const spark = out.windows.find((w) => w.name === "星火积分")
  assert.equal(spark.runsOut, 35000)
  assert.equal(spark.runsOutAt, "2026-11-22T13:34:30.000Z")
})

test("check-in counts days to expiry by Beijing calendar days", async () => {
  // 北京 11-06 23:00，到期 11-07 00:30：不到 24 小时，但日历上是「1 天内」。
  const plugin = createPlugin({
    nowMsImpl: () => Date.parse("2026-11-06T23:00:00+08:00"),
    fetchImpl: checkinFetch([8000, 8000], {
      ledger: [dailyGrantRow()],
      sparkLedger: [sparkGrantRow(35000, "2026-11-07T00:30:00")],
      sparkTotalBalance: 35000,
    }),
    sleepImpl: async () => {},
  })
  const out = await plugin.auth.checkin(async () => checkinAuth)
  assert.match(out.message, /35000 星火积分 1 天内到期/)
})

test("web login does not retry a session the server turns away", async () => {
  // code 80000 = 登录异常：studioJson 映射成 signIn expired，retryTransient 不重试。
  let calls = 0
  const plugin = createPlugin({
    fetchImpl: async (input) => {
      if (String(input).includes("membership/me")) {
        calls++
        return jsonRes({ flag: false, code: 80000, desc: "登录异常，请重新登录" })
      }
      return webFetch()(input)
    },
    browserModule: fakeBrowser(),
  })
  const out = await webMethod(plugin).authorize({}, {})
  const result = await out.callback()
  assert.equal(result.type, "failed")
  assert.match(result.error, /会话已失效/)
  assert.equal(calls, 1)
})

test("web login's account requests refuse redirects and carry a timeout", async () => {
  let exchangeInit
  const plugin = createPlugin({
    fetchImpl: async (input, init) => {
      if (String(input).includes("auth/bearer-token")) {
        exchangeInit = init
        return jsonRes({ flag: true, code: 0, data: { modelBearerToken: "tok" } })
      }
      return webFetch()(input)
    },
    browserModule: fakeBrowser(),
  })
  const out = await webMethod(plugin).authorize({}, {})
  const result = await out.callback()
  assert.equal(result.type, "success")
  assert.equal(exchangeInit.redirect, "error")
  assert.ok(exchangeInit.signal, "请求要带超时 signal")
})

test("web login maps a code 80000 from the exchange to sign-in expired", async () => {
  let exchangeCalls = 0
  const plugin = createPlugin({
    fetchImpl: async (input) => {
      if (String(input).includes("auth/bearer-token")) {
        exchangeCalls++
        return jsonRes({ flag: false, code: 80000, desc: "登录异常，请重新登录" })
      }
      return webFetch()(input)
    },
    browserModule: fakeBrowser(),
  })
  const out = await webMethod(plugin).authorize({}, {})
  const result = await out.callback()
  assert.equal(result.type, "failed")
  assert.match(result.error, /会话已失效/)
  assert.equal(exchangeCalls, 1)
})

// magpie 怎么读窗口（internal/provider/routing.go allowanceOf / Limit.applies）：
// aside 的窗口不挡账号；列了 models 的窗口只算这些模型；balance ≤ 0 即用光。
const gating = (windows, model) =>
  windows.filter((w) => !w.aside && (!w.models || w.models.map((m) => m.toLowerCase()).includes(model.toLowerCase())))
const exhaustedFor = (windows, model) => gating(windows, model).some((w) => typeof w.balance === "number" && w.balance <= 0)

// 额度优先的路由按账号最早到期的窗口排（Allowance.Lapse）：到期时间指着一个
// 花光的批次，账号就一直排第一（plugins#2076）。
const lapseAt = (windows, model) => {
  const at = gating(windows, model).map((w) => w.runsOutAt).filter(Boolean).sort()
  return at.length ? at[0] : null
}

// 两批星火积分：先到期的那批 2026-11-22，后到期的那批 2026-12-22。
const sparkUsage = (sparkTotalBalance) => createPlugin({
  nowMsImpl: () => Date.parse("2026-11-06T00:00:00+08:00"),
  fetchImpl: async (input) => {
    const url = String(input)
    if (url.includes("points/balance")) {
      return jsonRes({ flag: true, code: 0, data: { totalBalance: 0, activityBalance: 0, sparkTotalBalance } })
    }
    if (url.includes("membership/me")) return jsonRes({ flag: true, code: 0, data: {} })
    if (url.includes("points/details")) {
      return jsonRes({ flag: true, code: 0, data: { items: [
        sparkGrantRow(10000, "2026-11-22T21:34:30"),
        sparkGrantRow(20000, "2026-12-22T21:34:30"),
      ] } })
    }
    throw new Error(`unexpected ${url}`)
  },
})

test("spark expiry reports what is left of a partly spent batch, not its face value (#2076)", async () => {
  // 先到期的那批发了 10000、已经花掉 6000，只剩 4000；后到期的那批 20000 没动过。
  // 流水只给发放额（面值），到期提示要说的是「这批还剩多少」。
  const plugin = sparkUsage(24000)
  const out = await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { session: { token: "T", accountId: "A" } } }))
  const spark = out.windows.find((w) => w.name === "星火积分")
  assert.equal(spark.runsOut, 4000)
  assert.equal(spark.runsOutAt, "2026-11-22T13:34:30.000Z")
})

test("a spent Spark batch is passed over instead of steering routing to it (#2076)", async () => {
  // 先到期的那批 10000 已经花光：余额 20000 全在后到期那批里。到期提示不能
  // 再指着花光那批——额度优先的路由按最早到期排，指着空批次会让账号一直排第一。
  const plugin = sparkUsage(20000)
  const out = await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { session: { token: "T", accountId: "A" } } }))
  const spark = out.windows.find((w) => w.name === "星火积分")
  assert.equal(spark.runsOut, 20000)
  assert.equal(spark.runsOutAt, "2026-12-22T13:34:30.000Z")
  assert.notEqual(lapseAt(out.windows, "spark-x2.6"), "2026-11-22T13:34:30.000Z")
})

const poolsFetch = (totalBalance, sparkTotalBalance) => async (input) => {
  const url = String(input)
  if (url.includes("points/balance")) return jsonRes({ flag: true, code: 0, data: { totalBalance, activityBalance: 0, sparkTotalBalance } })
  if (url.includes("membership/me")) return jsonRes({ flag: true, code: 0, data: { uid: 1, planName: "体验版" } })
  if (url.includes("points/details")) return jsonRes({ flag: true, code: 0, data: { items: [] } })
  throw new Error(`unexpected ${url}`)
}

test("Spark points at 0 leave the general-points models routable (plugins#990)", async () => {
  // 报告者的账号：通用积分 1500，星火积分 0。
  const plugin = createPlugin({ fetchImpl: poolsFetch(1500, 0) })
  const out = await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { session: { token: "T", accountId: "A" } } }), { models: bootstrapRows() })
  const spark = out.windows.find((w) => w.name === "星火积分")
  assert.equal(spark.balance, 0)
  assert.deepEqual(spark.models, ["spark-x2.5", "spark-x2.6"])
  for (const model of ["xopdsv4flash0731in", "xopdeepseekv4pro0813", "xopglm52", "astronclaw-auto"]) {
    assert.equal(exhaustedFor(out.windows, model), false, `${model} 扣通用积分，不该被星火积分挡住`)
  }
  // 星火模型仍按星火积分判：0 就是用光。限免的 Lite 不扣积分，不挡。
  assert.equal(exhaustedFor(out.windows, "spark-x2.6"), true)
  assert.equal(exhaustedFor(out.windows, "spark-x2.5"), true)
  assert.equal(exhaustedFor(out.windows, "spark-x2.6-4b"), false)
})

test("general points at 0 still stop the account", async () => {
  const plugin = createPlugin({ fetchImpl: poolsFetch(0, 35000) })
  const out = await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { session: { token: "T", accountId: "A" } } }), { models: bootstrapRows() })
  assert.equal(exhaustedFor(out.windows, "xopdsv4flash0731in"), true)
  assert.equal(out.windows.find((w) => w.name === "通用积分").models, undefined)
})

test("the Spark window follows the account's live catalog", () => {
  // 目录新增星火模型就圈进去；目录说限免的不圈；目录把 Lite 的限免撤了就圈。
  assert.deepEqual(
    sparkModelIds({
      "spark-x3": { id: "spark-x3" },
      "spark-x2.6-4b": { id: "spark-x2.6-4b" },
      "spark-x2.6": { id: "spark-x2.6", free: true },
      xopglm52: { id: "xopglm52" },
    }),
    ["spark-x2.5", "spark-x2.6-4b", "spark-x3"],
  )
  // 没有目录（usage 没拿到 provider）时退回启动表。
  const fromBootstrap = BOOTSTRAP.filter((m) => /^spark-/.test(m.id) && !m.free).map((m) => m.id).sort()
  assert.deepEqual(sparkModelIds(undefined), fromBootstrap)
})

test("a Spark window with no model to count is shown only", async () => {
  const all = Object.fromEntries(BOOTSTRAP.filter((m) => /^spark-/.test(m.id)).map((m) => [m.id, { id: m.id, free: true }]))
  const plugin = createPlugin({ fetchImpl: poolsFetch(1500, 0) })
  const out = await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { session: { token: "T", accountId: "A" } } }), { models: all })
  const spark = out.windows.find((w) => w.name === "星火积分")
  assert.equal(spark.aside, true)
  assert.equal(spark.models, undefined)
  assert.equal(exhaustedFor(out.windows, "xopdsv4flash0731in"), false)
})

const chromium = ["1", "true"].includes(process.env.BROWSER_TEST)
  ? browserCandidates({ explicit: process.env.ASTUDIO_CHROME_PATH })[0] : process.env.BROWSER_TEST

test("AStudio reads HttpOnly cookies from the login window and removes its profile on cancellation", { skip: !chromium }, async () => {
  const root = await mkdtemp(join(tmpdir(), "astudio-login-"))
  const env = { ...process.env, XDG_CACHE_HOME: root, ASTUDIO_CHROME_PATH: `"${chromium}"` }
  const apiRequests = []
  const server = createServer((req, res) => {
    if (req.url === "/api") {
      apiRequests.push(req.url)
      res.writeHead(401).end()
      return
    }
    res.setHeader("Set-Cookie", ["account_id=A7; Domain=xfyun.cn; HttpOnly", "ssoSessionId=S7; HttpOnly"])
    res.end("ok")
  })
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  const profilePath = join(root, "profile")
  const launch = () => astroBrowser.startBrowserHarvest({
    startUrl: `http://agent.xfyun.cn:${server.address().port}/`,
    deadlineMs: 6000,
    profilePath,
    open: options => astroBrowser.openBrowser({
      ...options, env, headless: true,
      args: ["--no-proxy-server", "--host-resolver-rules=MAP agent.xfyun.cn 127.0.0.1"],
    }),
  })
  let harvest
  const plugin = createPlugin({
    browserModule: { ...astroBrowser, browserExecutable: () => astroBrowser.browserExecutable({ env }), startBrowserHarvest: () => harvest = launch() },
    fetchImpl: (_, init) => fetch(`http://127.0.0.1:${server.address().port}/api`, init),
  })
  try {
    const flow = await webMethod(plugin).authorize({})
    const { session } = await harvest.promise
    assert.deepEqual(session, { accountId: "A7", ssoSessionId: "S7" })
    const locks = join(root, "magpie", "astudio", "profiles")
    assert.equal((await readdir(locks)).length, 1)
    const controller = new AbortController()
    controller.abort()
    const result = await flow.callback(undefined, { signal: controller.signal })
    assert.equal(result.type, "failed")
    assert.deepEqual(apiRequests, [])
    assert.match(result.error, /取消/)
    assert.deepEqual(await readdir(locks), [])
    await assert.rejects(readdir(profilePath), { code: "ENOENT" })
  } finally {
    await harvest?.abort()
    server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test("package.json declares AStudio ban risk for magpie", async () => {
  const pkg = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8"))
  assert.equal(pkg.magpie?.providers?.astudio?.risk, true)
})
