// The API-key side: the catalogue it reads, the models magpie lists for the
// account, the loader, and the sign-in methods. Everything runs against the
// local fake.
import "./nonet.mjs"
import { readFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, setSystemTime, test } from "bun:test"
import { InkStoneAuthPlugin, _internal } from "./index.mjs"
import { browserCandidates } from "./lib/browser.mjs"
import { fakeInkStone, json, ok } from "./fake.mjs"

let f
afterEach(() => f?.close())

const META = JSON.parse(readFileSync(new URL("./testdata/public-models.json", import.meta.url), "utf8"))
const auth = { type: "oauth", access: "sk-test", apiKey: "sk-test", uaaToken: "uaa-token" }

async function plugin(options) {
  return InkStoneAuthPlugin({ client: { auth: { set: async () => {} } } }, options)
}

function serve(live = [{ id: "glm-5.3" }, { id: "Agents-A1" }, { id: "intern-decision-4b" }]) {
  f.route("GET /v1/models", (r) => {
    expect(r.headers.get("authorization")).toBe("Bearer sk-test")
    return json({ object: "list", data: live })
  })
  f.route("GET /api/tokenplan/v1/public/models", () => json(META))
}

test("config declares the provider with a working npm, base URL and bootstrap models", async () => {
  f = fakeInkStone()
  const p = await plugin()
  const cfg = {}
  await p.config(cfg)
  const provider = cfg.provider["intern-inkstone"]
  expect(provider.name).toBe("书生·端砚")
  expect(provider.npm).toBe("@ai-sdk/openai-compatible")
  expect(provider.api).toBe(f.origin + "/v1")
  expect(Object.keys(provider.models).length).toBeGreaterThan(0)
  expect(provider.models["glm-5.3"].limit.context).toBe(1048576)
})

test("the listing is the key's live set intersected with the public metadata", async () => {
  f = fakeInkStone()
  serve()
  const p = await plugin()
  const models = await p.provider.models({ id: "intern-inkstone", models: {} }, { auth })
  expect(Object.keys(models).sort()).toEqual(["Agents-A1", "glm-5.3", "intern-decision-4b"])
  expect(models["glm-5.3"].limit.context).toBe(1048576)
  expect(models["glm-5.3"].reasoning).toBe(true)
  expect(models["Agents-A1"].capabilities.input.image).toBe(true)
  expect(models["glm-5.3"].variants).toBeUndefined()
  expect(models[Symbol.for("magpie.fellBack")]).toBeUndefined()
  // the magpie-only price markers reach provider.models too
  expect(models["glm-5.3"].rate).toBe(8)
  expect(models["glm-5.3"].free).toBeUndefined()
  expect(models["Agents-A1"].free).toBe(true)
  expect(models["Agents-A1"].rate).toBeUndefined()
})

test("a price the console changes reaches the rate at the next list after 10 minutes, not after the key's 6 hours (iwege on X)", async () => {
  f = fakeInkStone()
  serve([{ id: "Sage-A1.5" }, { id: "glm-5.3" }, { id: "intern-decision-4b" }])
  const p = await plugin()
  const t0 = Date.now()
  setSystemTime(new Date(t0))
  try {
    let models = await p.provider.models({ id: "intern-inkstone", models: {} }, { auth })
    // November's page: 书生-A1.5 free, glm-5.3 8000 ink points/1M
    expect(models["Sage-A1.5"].free).toBe(true)
    expect(models["glm-5.3"].rate).toBe(8)
    expect(models["intern-decision-4b"].rate).toBe(0.2)

    const repriced = structuredClone(META)
    for (const m of repriced.data.models) {
      if (m.id === "Sage-A1.5") Object.assign(m, { input_uncached_price: 4, output_price: 16 })
      if (m.id === "glm-5.3") Object.assign(m, { input_uncached_price: 6000 })
      if (m.id === "intern-decision-4b") Object.assign(m, { input_uncached_price: 300 })
    }
    f.route("GET /api/tokenplan/v1/public/models", () => json(repriced))
    setSystemTime(new Date(t0 + 11 * 60_000))
    models = await p.provider.models({ id: "intern-inkstone", models: {} }, { auth })
    expect(models["Sage-A1.5"].free).toBeUndefined()
    expect(models["Sage-A1.5"].rate).toBe(0.004)
    expect(models["glm-5.3"].rate).toBe(6)
    expect(models["intern-decision-4b"].rate).toBe(0.3)

    // the page failing keeps the prices last read
    f.route("GET /api/tokenplan/v1/public/models", () => new Response("down", { status: 502 }))
    setSystemTime(new Date(t0 + 22 * 60_000))
    models = await p.provider.models({ id: "intern-inkstone", models: {} }, { auth })
    expect(models["Sage-A1.5"].rate).toBe(0.004)
    expect(models["glm-5.3"].rate).toBe(6)
  } finally {
    setSystemTime()
  }
})

test("config's bootstrap models carry no price of their own", async () => {
  f = fakeInkStone()
  const p = await plugin()
  const cfg = {}
  await p.config(cfg)
  const models = cfg.provider["intern-inkstone"].models
  // before the console's prices are read, a price is unknown: no FREE, no rate
  for (const id of ["Sage-A1.5", "glm-5.3"]) {
    expect(models[id].free).toBeUndefined()
    expect(models[id].rate).toBeUndefined()
  }
})

test("an account with no API key advertises no models", async () => {
  f = fakeInkStone()
  const p = await plugin()
  const noKey = { type: "oauth", access: "", uaaToken: "uaa-token" }
  expect(await p.provider.models({ id: "intern-inkstone", models: { "glm-5.3": {} } }, { auth: noKey })).toEqual({})
  expect(await p.auth.loader(async () => noKey)).toEqual({})
})

test("a key the platform refused lists nothing, not the bootstrap set", async () => {
  f = fakeInkStone()
  f.route("GET /v1/models", () => json({ error: "unauthorized" }, 401))
  f.route("GET /api/tokenplan/v1/public/models", () => json(META))
  const p = await plugin()
  expect(await p.provider.models({ id: "intern-inkstone", models: { "glm-5.3": {} } }, { auth })).toEqual({})
})

test("a catalogue read that fails keeps the declared models", async () => {
  f = fakeInkStone()
  f.route("GET /v1/models", () => json({ error: "boom" }, 500))
  f.route("GET /api/tokenplan/v1/public/models", () => json(META))
  const p = await plugin()
  const given = { "glm-5.3": {} }
  const got = await p.provider.models({ id: "intern-inkstone", models: given }, { auth })
  expect(got).toEqual(given)
  // and says they aren't the account's list, so magpie keeps the one it
  // had and the models picked from it (Archivemylife on X, agy-cli's sibling)
  expect(got[Symbol.for("magpie.fellBack")]).toBe(true)
})

test("an account with no auth yet still sees the bootstrap list", async () => {
  f = fakeInkStone()
  const p = await plugin()
  const cfg = {}
  await p.config(cfg)
  const declared = cfg.provider["intern-inkstone"].models
  expect(await p.provider.models({ id: "intern-inkstone", models: {} }, {})).toEqual(declared)
})

test("the loader serves the models with the key at the platform's base URL", async () => {
  f = fakeInkStone()
  const p = await plugin()
  const loader = await p.auth.loader(async () => auth)
  expect(loader.apiKey).toBe("sk-test")
  expect(loader.baseURL).toBe(f.origin + "/v1")
})

test("the sign-in methods cover two browser ways, API key, and API key + console token", async () => {
  // a machine with two Chromium browsers, whatever the test machine has
  const p = await plugin({ browserCandidates: () => ["/opt/chromium/chrome", "/opt/edge/msedge"] })
  const labels = p.auth.methods.map((m) => m.label)
  // both browser sign-ins let the user pick an installed browser (Edge first)
  expect(labels[0]).toContain("Browser sign-in")
  expect(labels[0]).not.toContain("reuse")
  expect(labels[1]).toContain("Browser sign-in")
  expect(labels[1]).toContain("reuse")
  expect(labels[2]).toContain("API key only")
  expect(labels[3]).toContain("console token")
  for (const method of p.auth.methods.slice(0, 2)) {
    expect(method.prompts?.[0]).toMatchObject({ type: "select", key: "browser" })
    expect(method.prompts[0].options).toEqual([
      { label: "Chrome", value: "/opt/chromium/chrome", hint: "/opt/chromium/chrome" },
      { label: "Edge", value: "/opt/edge/msedge", hint: "/opt/edge/msedge" },
    ])
  }
  // both browser methods must not block the host's authorize call: the browser
  // work runs in its callback (the host's authorize deadline is short)
  const browser = p.auth.methods[0]
  const result = browser.authorize({})
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    // a displayless CI runner is refused up front, not left with a window it cannot open
    expect(result.type).toBe("failed")
    expect(result.error).toContain("needs a display")
  } else {
    expect(result.method).toBe("auto")
    expect(typeof result.callback).toBe("function")
    expect(result.instructions).toContain("Sign in there")
    expect(result.url).toBe("")
  }
  // the reuse method's key prompt is optional; a non-sk- one is refused
  const reuse = p.auth.methods[1]
  expect(reuse.prompts[1].validate("")).toBeUndefined()
  expect(reuse.prompts[1].validate("sk-abc")).toBeUndefined()
  expect(reuse.prompts[1].validate("nope")).toContain("sk-")
})

test("the browser sign-in hands the picked browser to the launcher", async () => {
  // the value from the prompt must reach the callback's launcher call, not
  // just the precheck: run the callback with a fake signInWithBrowser and
  // assert the browserPath it receives.
  const launched = []
  const p = await plugin({
    browserCandidates: () => ["/opt/chromium/chrome", "/opt/edge/msedge"],
    signInWithBrowser: async ({ browserPath }) => {
      launched.push(browserPath)
      throw new Error("stop the test here")
    },
  })
  const saved = process.env.DISPLAY
  if (process.platform === "linux") process.env.DISPLAY = ":0"
  try {
    const flow = p.auth.methods[0].authorize({ browser: "/opt/edge/msedge" })
    expect(flow.type).toBeUndefined()
    await flow.callback()
    expect(launched).toEqual(["/opt/edge/msedge"])
    // no pick -> the machine default reaches the launcher as undefined
    const flow2 = p.auth.methods[0].authorize({})
    await flow2.callback()
    expect(launched[1]).toBeUndefined()
  } finally {
    if (process.platform === "linux") {
      if (saved === undefined) delete process.env.DISPLAY
      else process.env.DISPLAY = saved
    }
  }
})

test("with no Chromium browser the browser sign-in fails at authorize and names the other sign-ins (#825)", async () => {
  // a display is claimed so a displayless runner reaches the browser check
  const display = process.env.DISPLAY
  process.env.DISPLAY = display || ":99"
  try {
    const p = await plugin({ browserCandidates: () => [] })
    // no candidates -> no select prompt (the host maps its options list)
    expect(p.auth.methods[0].prompts ?? []).toEqual([])
    const result = p.auth.methods[0].authorize({})
    // never "opened" with instructions that say a window opens
    expect(result.type).toBe("failed")
    expect(result.opened).toBeUndefined()
    expect(result.callback).toBeUndefined()
    expect(result.error).toContain("Microsoft Edge, Google Chrome, Chromium or Brave")
    expect(result.error).toContain('"API key only"')
    expect(result.error).toContain('"API key + console token"')
    // the names it gives are the other methods' own labels
    expect(p.auth.methods[2].label).toStartWith("API key only")
    expect(p.auth.methods[3].label).toStartWith("API key + console token")
    // the reuse-a-key method goes through the same browserAuthorize path:
    // it fails at authorize too, never with a window it cannot open
    const reuse = p.auth.methods[1].authorize({})
    expect(reuse.type).toBe("failed")
    expect(reuse.opened).toBeUndefined()
    expect(reuse.callback).toBeUndefined()
    expect(reuse.error).toContain("Microsoft Edge, Google Chrome, Chromium or Brave")
    if (process.platform === "darwin") expect(result.error).toContain("Safari can't be used")
    else expect(result.error).not.toContain("Safari")
  } finally {
    if (display === undefined) delete process.env.DISPLAY
    else process.env.DISPLAY = display
  }
})

test("the API-key + console-token method reads the token out of a pasted cookie", async () => {
  f = fakeInkStone()
  serve()
  f.route("GET /api/tokenplan/v1/users/validate", () => json({ code: 0, data: { name: "张三", phone: "12345678901" } }))
  const p = await plugin()
  const method = p.auth.methods[3]
  // a full cookie string must be reduced to just the uaa-token value
  const okResult = await method.authorize({
    apiKey: "sk-test",
    uaaToken: "sid=SESSIONSECRET; uaa-token=abc.def.ghi; other=1",
  })
  expect(okResult.type).toBe("success")
  expect(okResult.uaaToken).toBe("abc.def.ghi")
  expect(JSON.stringify(okResult)).not.toContain("SESSIONSECRET")
  // host save() stores {...inputs, ...result.metadata} under metadata (#826):
  // the result's metadata carries the parsed token, so the pasted cookie
  // string, with its other session cookies, is not what gets saved
  expect(okResult.metadata.uaaToken).toBe("abc.def.ghi")
  expect(okResult.metadata.apiKey).toBe("sk-test")
  // a bare token value is accepted as-is
  const bare = await method.authorize({ apiKey: "sk-test", uaaToken: "abc.def.ghi" })
  expect(bare.type).toBe("success")
  expect(bare.uaaToken).toBe("abc.def.ghi")
  // base64 padding at the end is still a bare token
  const padded = await method.authorize({ apiKey: "sk-test", uaaToken: "abc.def.gh==" })
  expect(padded.type).toBe("success")
  // a string without a uaa-token is refused, never stored verbatim
  for (const junk of ["sid=SESSIONSECRET", "Cookie: uaa-token=abc", "abc=def", "uaa-token", "abc def", "short"]) {
    const bad = await method.authorize({ apiKey: "sk-test", uaaToken: junk })
    expect(bad.type).toBe("failed")
    expect(bad.error).toContain("uaa-token")
  }
})

test("the key-management calls ride the session cookie, not the bearer", async () => {
  f = fakeInkStone()
  const p = await plugin()
  const seen = []
  const serve = (method, path) =>
    f.route(`${method} /api/tokenplan/v1${path}`, (r) => {
      seen.push(`${method} ${path}: auth=${r.headers.get("authorization") ? "bearer" : "none"} cookie=${r.headers.get("cookie") ? "yes" : "no"}`)
      return json({ code: 0, msg: "success", data: {} })
    })
  serve("GET", "/keys")
  serve("POST", "/keys")
  serve("DELETE", "/keys/ak_1")
  const { listKeys, createKey, deleteKey } = await import("./lib/protocol.mjs")
  const token = "fake-token"
  await listKeys(token).catch(() => {})
  await createKey(token, "ink-x", "idem-1").catch(() => {})
  await deleteKey(token, "ak_1").catch(() => {})
  expect(seen.length).toBe(3)
  for (const line of seen) {
    // the /keys family takes the session cookie; a bearer there is the
    // -10002 "not authenticated" the real console answers (verified live,
    // 2026-11-07: the sign-in then failed at key creation on the real thing)
    expect(line).toContain("cookie=yes")
    expect(line).not.toContain("auth=bearer")
  }
})

test("the fetch wiring is the request path — each piece breaks it in a way the fake sees", async () => {
  // 作者 review：他逐项破坏 chatFetch 的每一节（删 loader fetch、关翻译、关
  // rewrite、关软重试、还原分页），97 个测试全绿——纯函数测试抓不住接线。
  // 这一条把接线钉住：每一节都经这层 fetch（或 keys 层）被假服务看到。
  f = fakeInkStone()
  const p = await plugin()
  const loader = await p.auth.loader(async () => auth)
  const tiny = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

  // ① 预检在 fetch 层生效：9 张和 100 张到得了平台，101 张到不了（#1303）
  let asked = 0
  f.route("POST /v1/chat/completions", () => (asked++, json({ ok: true })))
  const withImages = (n) => ({
    model: "Sage-A1.5",
    messages: [{ role: "user", content: [{ type: "text", text: "x" }, ...Array.from({ length: n }, () => ({ type: "image_url", image_url: { url: `data:image/png;base64,${tiny}` } }))] }],
  })
  const nine = await loader.fetch(`${f.origin}/v1/chat/completions`, { method: "POST", body: JSON.stringify(withImages(9)) })
  expect(nine.status).toBe(200)
  const hundred = await loader.fetch(`${f.origin}/v1/chat/completions`, { method: "POST", body: JSON.stringify(withImages(100)) })
  expect(hundred.status).toBe(200)
  expect(asked).toBe(2)
  asked = 0
  const r1 = await loader.fetch(`${f.origin}/v1/chat/completions`, { method: "POST", body: JSON.stringify(withImages(101)) })
  expect(r1.status).toBe(400)
  const refused = await r1.json()
  expect(refused.error.message).toContain("extra inputs are not permitted")
  expect(refused.error.message).toContain("101 images")
  expect(refused.error.message).toContain("new conversation")
  expect(asked).toBe(0)

  // ② 翻译在 fetch 层生效：端砚的 invalid_media 400 被换写成宿主认得的形状
  f.route("POST /v1/chat/completions", () => json({ code: "invalid_media", message: "unsupported media type" }, 400))
  const r2 = await loader.fetch(`${f.origin}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }) })
  expect(r2.status).toBe(400)
  expect((await r2.json()).error.message).toContain("extra inputs are not permitted")

  // ③ 改写在 fetch 层生效：reasoning 被剥、detail 被补，上游收到的就是改写后的
  let received = null
  f.route("POST /v1/chat/completions", (r) => {
    asked++
    received = r.json
    return json({ ok: true })
  })
  const withReasoning = {
    model: "Sage-A1.5",
    reasoning: { effort: "high" },
    messages: [{ role: "user", content: [{ type: "text", text: "x" }, { type: "image_url", image_url: { url: `data:image/png;base64,${tiny}` } }] }],
  }
  const r3 = await loader.fetch(`${f.origin}/v1/chat/completions`, { method: "POST", body: JSON.stringify(withReasoning) })
  expect(r3.status).toBe(200)
  expect("reasoning" in received).toBe(false)
  expect(received.messages[0].content[1].image_url.detail).toBe("auto")

  // ④ /keys 的 cookie + 无分页 query（#839 的回归防线）。走 ensureKey 驱动
  // 而不是直接调 protocol.listKeys：query 由 lib/keys.mjs 的调用点传入，
  // 直调永远看不到它（作者 B05：query 加回 keys.mjs 时 101/101 依然绿）。
  // fake 对带 page/page_size 的 /keys 回 -15100——keys.mjs 的任何调用点把
  // query 加回来，这里立刻红。
  const seen = { query: "", cookie: "" }
  f.route("GET /api/tokenplan/v1/keys", (r) => {
    seen.query = r.url
    seen.cookie = r.headers.get("cookie") ?? ""
    if (/[?&]page(size)?=/.test(r.url)) return json({ code: -15100, msg: "API Key fetch failed, refresh page and retry" })
    return json({ code: 0, data: { total: 0, items: [] } })
  })
  const { ensureKey } = await import("./lib/keys.mjs")
  // keyCount is ensureKey's first call on the create path: the list request
  // this drives is the one whose query the fix removed
  f.route("POST /api/tokenplan/v1/keys", () => ok({ key: "sk-wiring" }))
  const wiringKey = await ensureKey("fake-token", "acct", { create: true, prune: false, log: () => {} })
  expect(wiringKey).toBe("sk-wiring")
  expect(seen.cookie).toContain("uaa-token=fake-token")
  expect(seen.query).not.toContain("page=")
  expect(seen.query).not.toContain("page_size=")

  // ⑤ 软拒绝重试在 keys 层生效：-15100 后换名字再试
  const attempts = []
  f.route("POST /api/tokenplan/v1/keys", (r) => {
    attempts.push(r.json?.name)
    if (attempts.length === 1) return json({ code: -15100, msg: "API Key fetch failed, refresh page and retry" })
    return ok({ key: "sk-retried" })
  })
  const key = await ensureKey("fake-token", "acct2", { create: true, log: () => {} })
  expect(key).toBe("sk-retried")
  expect(attempts.length).toBe(2)
  expect(attempts[0]).not.toBe(attempts[1])

  // ⑥ N2：input 是 Request 且 body 非 JSON 时，读完要原样交回上游——
  // 否则 fetch 带上一个已被 text() 消费的流。fake 的 r.text 就是收到的原文。
  let gotRaw = null
  f.route("POST /v1/chat/completions", (r) => {
    gotRaw = r.text
    return json({ ok: true })
  })
  const req = new Request(`${f.origin}/v1/chat/completions`, {
    method: "POST",
    body: "not json at all",
    headers: { "content-type": "text/plain" },
  })
  const r4 = await loader.fetch(req)
  expect(r4.status).toBe(200)
  expect(gotRaw).toBe("not json at all")

  // ⑥b 第四轮 review 备忘：Request 的流被读掉后，交给上游的是「url 字符串 +
  // 完整 init」，不是那个已读空的 Request。装一个一次性包装 fetch 钉住
  // 这一半——只把 init 原样转发的包装层（catpaw 泄漏那类）也照样能跑。
  const realFetch = globalThis.fetch
  let sawSpentRequest = false
  let sawUrl = ""
  globalThis.fetch = (input2, init2 = {}) => {
    if (String(init2?.method ?? "").toUpperCase() === "POST" && String(input2 ?? "").includes("/chat/completions")) {
      if (typeof input2 !== "string") sawSpentRequest = true
      else sawUrl = input2
    }
    return realFetch(input2, init2)
  }
  try {
    const r5 = await loader.fetch(
      new Request(`${f.origin}/v1/chat/completions`, {
        method: "POST",
        body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
        headers: { "content-type": "application/json" },
      }),
    )
    expect(r5.status).toBe(200)
    expect(sawSpentRequest).toBe(false)
    expect(sawUrl).toBe(`${f.origin}/v1/chat/completions`)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("cleanDetail masks real uaa-token, sk-, Bearer and JWT runs", async () => {
  const { cleanDetail } = await import("./lib/protocol.mjs")
  expect(cleanDetail("failed: uaa-token=secretValue123456")).toBe("failed: ***")
  expect(cleanDetail("cookie: uaa_token: secretValue123456; other")).toBe("cookie: ***; other")
  expect(cleanDetail("auth header: Bearer opaqueToken123456")).toBe("auth header: ***")
  expect(cleanDetail("key is sk-12345678abcdef")).toBe("key is ***")
  expect(cleanDetail("jwt: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.sig")).toBe("jwt: ***")
  // diagnostic words must stay
  expect(cleanDetail("error: token expired")).toBe("error: token expired")
})

test("a soft refusal leaves no orphan key behind - each made one is deleted before the retry", async () => {
  // -15100 有时吞掉的是已成功的 POST 的明文（真机：孤儿曾留下）。blocking 3：
  // 每个建成的孤儿按名字删掉，重试换新名；耗尽后如实报错。账号上零孤儿。
  f = fakeInkStone()
  const created = []
  let deleted = 0
  f.route("GET /api/tokenplan/v1/keys", () => json({ code: 0, data: { total: created.length, items: created } }))
  f.route("POST /api/tokenplan/v1/keys", (r) => {
    const id = `ak_${created.length + 1}`
    created.push({ id, name: r.json?.name, status: "active", created_at: new Date().toISOString() })
    // fake.mjs 只认精确字符串路由键——DELETE 按这把 Key 的真实 id 注册，
    // 这样「按名字删孤儿」才真的能命中（正则键永远匹配不上）。
    f.route(`DELETE /api/tokenplan/v1/keys/${id}`, () => (deleted++, json({ code: 0 })))
    // 平台建成了，但软风控把回复换成 -15100（明文没给）
    return json({ code: -15100, msg: "API Key fetch failed, refresh page and retry" })
  })
  const { ensureKey } = await import("./lib/keys.mjs")
  let said = ""
  try {
    await ensureKey("fake-token", "acct7", { create: true, log: () => {}, softRetryDelays: [0, 0] })
  } catch (e) {
    said = String(e?.message ?? e)
  }
  // 三次尝试（1 首发重试 2），每次建成即删：账号上零孤儿
  expect(created.length).toBe(3)
  expect(deleted).toBe(3)
  expect(created.length - deleted).toBe(0)
  // 耗尽后如实报 -15100
  expect(said).toContain("refresh page and retry")
})

test("browser select deduplicates alternatives and suffixes same-name entries", async () => {
  const dirA = mkdtempSync(join(tmpdir(), "browser-a-"))
  const dirB = mkdtempSync(join(tmpdir(), "browser-b-"))
  try {
    const chromeA = join(dirA, "chrome")
    const chromeLink = join(dirA, "google-chrome")
    const chromeB = join(dirB, "chrome")
    writeFileSync(chromeA, "")
    symlinkSync(chromeA, chromeLink)
    writeFileSync(chromeB, "")
    const p = await plugin({ browserCandidates: () => [chromeA, chromeLink, chromeB] })
    const methods = p.auth.methods.filter((m) => m.prompts?.[0]?.key === "browser")
    expect(methods.length).toBeGreaterThan(0)
    expect(methods[0].prompts[0].options).toEqual([
      { label: "Chrome 1", value: chromeA, hint: chromeA },
      { label: "Chrome 2", value: chromeB, hint: chromeB },
    ])
  } finally {
    rmSync(dirA, { recursive: true, force: true })
    rmSync(dirB, { recursive: true, force: true })
  }
})

test("browser select resolves two names of one real binary to the first candidate", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-realpath-"))
  const other = mkdtempSync(join(tmpdir(), "browser-other-"))
  try {
    const chromium = join(dir, "chromium")
    const googleChrome = join(dir, "google-chrome")
    const edge = join(other, "msedge")
    writeFileSync(chromium, "")
    writeFileSync(edge, "")
    symlinkSync(chromium, googleChrome, "file")
    expect(_internal.browserName(googleChrome)).toBe("Chrome")
    expect(_internal.browserName(chromium)).toBe("Chromium")
    // google-chrome and chromium are one file: one candidate, so no prompt.
    const one = await plugin({ browserCandidates: () => [googleChrome, chromium] })
    expect(one.auth.methods.filter((m) => m.prompts?.[0]?.key === "browser")).toEqual([])
    // With another browser installed, the first name is the one kept.
    const two = await plugin({ browserCandidates: () => [googleChrome, chromium, edge] })
    const methods = two.auth.methods.filter((m) => m.prompts?.[0]?.key === "browser")
    expect(methods[0].prompts[0].options).toEqual([
      { label: "Chrome", value: googleChrome, hint: googleChrome },
      { label: "Edge", value: edge, hint: edge },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})

test("two symlinks to one Brave binary count as one browser, so no prompt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "brave-"))
  try {
    const brave = join(dir, "brave")
    const link = join(dir, "brave-browser")
    writeFileSync(brave, "")
    symlinkSync(brave, link)
    const p = await plugin({ browserCandidates: () => [brave, link] })
    expect(p.auth.methods[0].prompts ?? []).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the browser prompt counts the browsers actually installed, Brave included", async () => {
  const promptsFor = async (paths) =>
    (await plugin({
      browserCandidates: () =>
        browserCandidates(undefined, { platform: "linux", env: {}, exists: (x) => paths.includes(x) }),
    })).auth.methods[0].prompts ?? []
  expect(await promptsFor(["/usr/bin/brave-browser"])).toEqual([])
  expect(await promptsFor([])).toEqual([])
  const two = await promptsFor(["/usr/bin/brave-browser", "/usr/bin/google-chrome"])
  expect(two[0]).toMatchObject({ type: "select", key: "browser" })
  expect(two[0].options.map((o) => o.label)).toEqual(["Chrome", "Brave"])
  expect(two[0].options.map((o) => o.value)).toEqual(["/usr/bin/google-chrome", "/usr/bin/brave-browser"])
  const three = await promptsFor(["/usr/bin/brave-browser", "/usr/bin/microsoft-edge", "/usr/bin/google-chrome"])
  expect(three[0].options.map((o) => o.label)).toEqual(["Edge", "Chrome", "Brave"])
})

test("sign-in stores the picked browser in the result metadata", async () => {
  f = fakeInkStone()
  serve()
  f.route("GET /api/tokenplan/v1/users/validate", () => json({ code: 0, data: { name: "张三", phone: "12345678901" } }))
  const p = await plugin({
    browserCandidates: () => ["/opt/chromium/chrome", "/opt/edge/msedge"],
    signInWithBrowser: async () => "abc.def.ghi",
  })
  const saved = process.env.DISPLAY
  if (process.platform === "linux") process.env.DISPLAY = ":0"
  try {
    // the paste-optional browser method: a pasted key keeps this from
    // needing the fake console's key-creation routes
    const result = await (await p.auth.methods[1].authorize({ browser: "/opt/edge/msedge", apiKey: "sk-test" })).callback()
    expect(result.type).toBe("success")
    expect(result.metadata).toEqual({ browser: "/opt/edge/msedge" })
  } finally {
    if (process.platform === "linux") {
      if (saved === undefined) delete process.env.DISPLAY
      else process.env.DISPLAY = saved
    }
  }
})

test("Brave's wrapper and its own binary in one install directory count as one browser", async () => {
  const dir = mkdtempSync(join(tmpdir(), "brave-install-"))
  try {
    const wrapper = join(dir, "brave-browser")
    const binary = join(dir, "brave")
    writeFileSync(wrapper, "")
    writeFileSync(binary, "")
    const p = await plugin({ browserCandidates: () => [wrapper, binary] })
    expect(p.auth.methods[0].prompts ?? []).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("cancelling sign-in during key creation deletes the newly created orphan key", async () => {
  f = fakeInkStone()
  const keys = []
  const ac = new AbortController()
  f.route("GET /api/tokenplan/v1/users/validate", () => ok({ name: "张三", phone: "12345678901" }))
  f.route("GET /api/tokenplan/v1/keys", () => ok({ total: keys.length, items: keys }))
  f.route("POST /api/tokenplan/v1/keys", (r) => {
    const id = `ak_${keys.length + 1}`
    keys.push({ id, name: r.json?.name, status: "active", created_at: new Date().toISOString() })
    f.route(`DELETE /api/tokenplan/v1/keys/${id}`, () => {
      const idx = keys.findIndex((k) => k.id === id)
      if (idx >= 0) keys.splice(idx, 1)
      return ok({})
    })
    // user cancels right after the POST created the key on the server
    ac.abort()
    return ok({ key: "sk-orphan" })
  })
  f.route("GET /v1/models", () => json({ object: "list", data: [] }))
  const p = await plugin({
    browserCandidates: () => ["/opt/edge/msedge"],
    signInWithBrowser: async () => "uaa-fresh-token",
  })
  const saved = process.env.DISPLAY
  if (process.platform === "linux") process.env.DISPLAY = ":0"
  try {
    const flow = p.auth.methods[0].authorize({})
    const res = await flow.callback("", { signal: ac.signal })
    expect(res.type).toBe("failed")
    expect(res.error).toContain("cancelled")
    expect(keys.length).toBe(0)
  } finally {
    if (process.platform === "linux") {
      if (saved === undefined) delete process.env.DISPLAY
      else process.env.DISPLAY = saved
    }
  }
})

test("chatFetch strips compression headers on rebuilt 400/502, skips reading 500, drops stale content-length, and handles URL + /systemone?query", async () => {
  f = fakeInkStone()
  const logs = []
  const p = await InkStoneAuthPlugin(
    { client: { auth: { set: async () => {} }, app: { log: ({ body }) => logs.push(body?.message ?? "") } } },
  )
  const loader = await p.auth.loader(async () => auth)
  const realFetch = globalThis.fetch
  try {
    // 1. Untranslated 400 with content-encoding: gzip must strip encoding/length headers on rebuilt Response
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { message: "bad param" } }), {
        status: 400,
        headers: { "content-type": "application/json", "content-encoding": "gzip", "content-length": "999", "x-req-id": "r1" },
      })
    const r400 = await loader.fetch(`${f.origin}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    })
    expect(r400.status).toBe(400)
    expect(r400.headers.get("content-encoding")).toBeNull()
    expect(r400.headers.get("content-length")).toBeNull()
    expect(r400.headers.get("x-req-id")).toBe("r1")
    expect((await r400.json()).error.message).toBe("bad param")

    // 2. Non-400/502 error (e.g. 500) must NOT read/consume body stream
    let textRead = false
    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      headers: new Headers({ "content-type": "text/plain" }),
      text: async () => {
        textRead = true
        return "boom"
      },
    })
    const r500 = await loader.fetch(`${f.origin}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    })
    expect(r500.status).toBe(500)
    expect(textRead).toBe(false)

    // 3. Rewritten body deletes stale content-length; URL instance works for chat/completions
    let seenContentLength = "untouched"
    let seenBody = null
    globalThis.fetch = async (_u, init) => {
      const h = new Headers(init?.headers)
      seenContentLength = h.get("content-length")
      seenBody = JSON.parse(String(init?.body ?? "{}"))
      return json({ ok: true })
    }
    const rRewrite = await loader.fetch(new URL(`${f.origin}/v1/chat/completions`), {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "99999" },
      body: JSON.stringify({ model: "Sage-A1.5", reasoning_effort: "high", messages: [{ role: "user", content: "hi" }] }),
    })
    expect(rRewrite.status).toBe(200)
    expect(seenContentLength).toBeNull()
    expect("reasoning_effort" in seenBody).toBe(false)

    // 4. /systemone?trace=1 (and URL instance) routes through systemOneFetch
    let seenSysUrl = ""
    let seenSysBody = null
    globalThis.fetch = async (u, init) => {
      seenSysUrl = typeof u === "string" ? u : u?.url ?? ""
      seenSysBody = JSON.parse(String(init?.body ?? "{}"))
      return json({ answers: {} })
    }
    const rSys = await loader.fetch(new URL(`${f.origin}/v1/systemone?trace=1`), {
      method: "POST",
      body: JSON.stringify({ model: "intern-inkstone/intern-decision-4b", questions: { q1: { type: "noul" } } }),
    })
    expect(rSys.status).toBe(200)
    expect(seenSysUrl).toContain("/v1/systemone?trace=1")
    expect(seenSysBody.model).toBe("intern-decision-4b")
    expect(seenSysBody.questions.q1.criteria).toEqual({
      true: "The stated condition is true.",
      false: "The stated condition is false.",
    })
  } finally {
    globalThis.fetch = realFetch
  }
})
