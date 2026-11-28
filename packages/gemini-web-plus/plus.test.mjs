import { test, expect } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { CARBON, Session, effortWire, inspectModels, innerRequest, pageTokens, parseModels, parseUsage, thinkFor } from "./gemini.mjs"
import { _internal as I } from "./index.mjs"

const dir = path.join(import.meta.dir, "testdata")
const PONG = fs.readFileSync(path.join(dir, "pong.raw"), "utf8")
const PAGE = (at = "AJvLN6Mtoken") =>
  `<html><script>WIZ_global_data = {"SNlM0e":"${at}","cfb2h":"boq_assistant-bard-web-server_20261117.06_p0","FdrFJe":"-4096","oPEP7c":"${at ? "someone@example.com" : ""}"};</script></html>`
const enc = new TextEncoder()
const streamOf = (chunks) =>
  new ReadableStream({
    start(c) {
      for (const x of chunks) c.enqueue(enc.encode(x))
      c.close()
    },
  })

function fakeGoogle({ page = () => PAGE(), generate = () => [PONG], status = () => 200, models = ")]}'\n\n", usage = "<html>500</html>", modelsDelay = 0, rotate = 200 } = {}) {
  const calls = []
  const f = async (url, init = {}) => {
    const u = new URL(String(url))
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body
    calls.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), headers: init.headers ?? {}, body })
    if (u.pathname === "/app") return new Response(page(), { status: 200 })
    if (u.pathname === "/RotateCookies") return new Response("", { status: rotate })
    if (u.pathname.endsWith("/batchexecute")) {
      const usageRpc = u.searchParams.get("rpcids") === "jSf9Qc"
      if (modelsDelay && !usageRpc) await new Promise((resolve) => setTimeout(resolve, modelsDelay))
      const source = usageRpc ? usage : models
      return new Response(typeof source === "function" ? source(calls) : source, { status: 200 })
    }
    if (u.pathname.endsWith("/StreamGenerate")) {
      const s = status(calls)
      if (s !== 200) return new Response("nope", { status: s })
      return new Response(streamOf(generate(calls)), { status: 200 })
    }
    return new Response("?", { status: 404 })
  }
  f.calls = calls
  f.generates = () => calls.filter((c) => c.path.endsWith("/StreamGenerate"))
  return f
}

const COOKIES = { "__Secure-1PSID": "psid", "__Secure-1PSIDTS": "ts1", NID: "nid" }
const SIGNED_IN = { type: "oauth", access: JSON.stringify({ cookies: COOKIES }), refresh: "/profile", expires: 0, accountId: "someone@example.com" }
const browserOff = { profileRoot: () => "/root", signIn: async () => null, renew: async () => null }

async function load(g, auth, extra = {}) {
  const p = I.createPlugin({ fetchImpl: g, newId: () => "call_1", browser: browserOff, ...extra })
  const l = await p.auth.loader(async () => auth)
  const ask = (body) => l.fetch(I.BASE + "/chat/completions", { method: "POST", body: JSON.stringify(body) })
  return { p, l, ask }
}

function row({ hex, display, description, mode, icon = "" }) {
  const r = new Array(20).fill(null)
  r[0] = hex
  r[1] = display
  r[2] = description
  r[11] = display
  r[12] = description
  r[17] = mode
  r[18] = icon ? [icon, true] : null
  r[19] = display
  return r
}

function catalogRaw(rows, { defaultMode = 1, thinking = [] } = {}) {
  const payload = new Array(25).fill(null)
  payload[0] = defaultMode
  payload[15] = rows
  if (thinking.length) payload[24] = [null, thinking.map(([mode, levels, surface = 1]) => [[null, mode], levels.map((level) => [level]), null, [surface]])]
  return ")]}'\n\n" + JSON.stringify([["wrb.fr", "otAQ7b", JSON.stringify(payload), null, null, null, "generic"]]) + "\n"
}

function usageRaw(tier = 3, { current = 0.25, weekly = 0.5, credits = 120, reset = 2_000_000_000 } = {}) {
  const payload = [tier, [[null, current, 1, [[reset, 0]]], [null, weekly, 2, [[reset + 86400, 0]]], [credits, null, 3, null]], false]
  return ")]}'\n\n" + JSON.stringify([["wrb.fr", "jSf9Qc", JSON.stringify(payload), null, null, null, "generic"]]) + "\n"
}

const HYDROGEN = row({ hex: "56fdd199312815e2", display: "Everyday help", description: "4 Hydrogen", mode: 1 })
const NEON = row({ hex: "e6fa609c3fa255c0", display: "Deeper analysis", description: "4 Neon", mode: 3 })
const CARBON_ROW = row({ hex: CARBON, display: "Most complex work", description: "4 Carbon", mode: 8 })
const LOCKED_CARBON = row({ hex: CARBON, display: "Most complex work", description: "4 Carbon", mode: 8, icon: "https://fonts.gstatic.com/s/i/short-term/release/googlesymbols/lock/default/24px.svg" })
const prompt = (text = "ping") => [{ role: "user", content: text }]

test("parseModels normalizes current picker rows, thinking levels, defaults and lock metadata", () => {
  const raw = catalogRaw([HYDROGEN, NEON, LOCKED_CARBON], { thinking: [[1, [1, 4, 2]], [3, [1, 2]], [8, [1, 2]]] })
  const inspected = inspectModels(raw)
  expect(inspected).toMatchObject({ rpc: true, rows: 3, payloads: 1 })
  const got = parseModels(raw)
  expect(Object.keys(got)).toEqual(["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"])
  expect(got["gemini-4-hydrogen"]).toMatchObject({ name: "4 Hydrogen", label: "Everyday help", mode: 1, default: true, thinking: [1, 4, 2] })
  expect(got["gemini-4-neon"]).toMatchObject({ name: "4 Neon", mode: 3 })
  expect(got["gemini-4-carbon"]).toMatchObject({ name: "4 Carbon", mode: 8, paid: true, locked: true })
})

test("thinking effort maps to Gemini Web wire values and nearest supported level", () => {
  expect(effortWire("low")).toBe(1)
  expect(effortWire("medium")).toBe(4)
  expect(effortWire("high")).toBe(2)
  expect(effortWire("xhigh")).toBe(2)
  const m = { thinking: [1, 4, 2] }
  expect(thinkFor(m, "high")).toBe(2)
  expect(thinkFor({ thinking: [1] }, "high")).toBe(1)
  expect(thinkFor({ thinking: [4, 2] }, "low")).toBe(4)
  expect(thinkFor({}, "high")).toBe(2)
  const inner = innerRequest("x", { hex: HYDROGEN[0], mode: 1, think: 2 })
  expect([inner[79], inner[80], inner[96]]).toEqual([1, 2, 1])
})

test("an unknown model fails locally before any web request", async () => {
  const g = fakeGoogle()
  const { ask } = await load(g, SIGNED_IN)
  const res = await ask({ model: "gemini-4-hydrogen", messages: prompt() })
  expect(res.status).toBe(404)
  expect(g.calls.length).toBe(0)
  const j = await res.json()
  expect(j.error.message).toContain("真实模型清单尚未读取")
  expect(j.error.message).toContain("不要把这个本地 404 当成 Google 已下线该模型的证据")
})

test("after a live catalog read, unknown ids still fail without StreamGenerate and known ids run", async () => {
  const g = fakeGoogle({ models: catalogRaw([HYDROGEN]) })
  const { p, ask } = await load(g, SIGNED_IN)
  const listed = await p.provider.models({}, { auth: SIGNED_IN })
  expect(Object.keys(listed)).toEqual(["gemini-4-hydrogen"])
  const missing = await ask({ model: "gemini-4-neon", messages: prompt() })
  expect(missing.status).toBe(404)
  expect((await missing.json()).error.message).toContain("这个账号当前确认")
  expect(g.generates().length).toBe(0)
  const ok = await ask({ model: "gemini-4-hydrogen", messages: prompt() })
  expect(ok.status).toBe(200)
  expect(g.generates().length).toBe(1)
})

test("a dead sign-in rejects provider.models instead of silently using the fallback", async () => {
  const g = fakeGoogle({ page: () => PAGE(""), rotate: 401 })
  const { p } = await load(g, SIGNED_IN)
  await expect(p.provider.models({}, { auth: SIGNED_IN })).rejects.toMatchObject({ signIn: true, status: 401 })
  await expect(p.provider.models({}, { auth: SIGNED_IN })).rejects.toThrow(/重新登录/)
})

test("an empty catalog is validated and retried, then reported as catalog degradation", async () => {
  const g = fakeGoogle({ models: "<html>500</html>" })
  const { p } = await load(g, SIGNED_IN)
  await expect(p.provider.models({}, { auth: SIGNED_IN })).rejects.toMatchObject({ code: "gemini_catalog_empty" })
  await expect(p.provider.models({}, { auth: SIGNED_IN })).rejects.toThrow(/会话部分失效|网页版改版|重新登录/)
  expect(g.calls.filter((c) => c.path.endsWith("/batchexecute")).length).toBeGreaterThanOrEqual(2)
})

test("a lock-looking Carbon row is hidden and manual use gets a local paid-lock error", async () => {
  const g = fakeGoogle({ models: catalogRaw([HYDROGEN, LOCKED_CARBON]) })
  const { p, ask } = await load(g, SIGNED_IN)
  const listed = await p.provider.models({}, { auth: SIGNED_IN })
  expect(Object.keys(listed)).toEqual(["gemini-4-hydrogen"])
  const res = await ask({ model: "gemini-4-carbon", messages: prompt() })
  expect(res.status).toBe(403)
  expect((await res.json()).error).toMatchObject({ type: "paid_plan_required" })
  expect(g.generates().length).toBe(0)
})

test("an unlocked Carbon request that upstream downgrades fails as paid_plan_required", async () => {
  const g = fakeGoogle({ models: catalogRaw([CARBON_ROW], { defaultMode: 8 }) })
  const { p, ask } = await load(g, SIGNED_IN)
  await p.provider.models({}, { auth: SIGNED_IN })
  const res = await ask({ model: "gemini-4-carbon", messages: prompt() })
  expect(res.status).toBe(403)
  const j = await res.json()
  expect(j.error.type).toBe("paid_plan_required")
  expect(j.error.message).toContain("静默降级")
  expect(j.error.message).toContain("4 Hydrogen")
  const sent = g.generates()[0]
  expect(JSON.parse(sent.headers["x-goog-ext-525001261-jspb"])[14]).toBe(8)
  expect(JSON.parse(JSON.parse(sent.body["f.req"])[1])[49]).toBe(40)
})

test("reasoningEffort high is sent as Gemini Web thinking level 2", async () => {
  const g = fakeGoogle({ models: catalogRaw([HYDROGEN], { thinking: [[1, [1, 4, 2]]] }) })
  const { p, ask } = await load(g, SIGNED_IN)
  const listed = await p.provider.models({}, { auth: SIGNED_IN })
  expect(listed["gemini-4-hydrogen"].reasoning).toBe(true)
  expect(Object.keys(listed["gemini-4-hydrogen"].variants)).toEqual(["low", "medium", "high"])
  const res = await ask({ model: "gemini-4-hydrogen", reasoningEffort: "high", messages: prompt() })
  expect(res.status).toBe(200)
  const sent = g.generates()[0]
  expect(JSON.parse(sent.headers["x-goog-ext-525001261-jspb"])[15]).toBe(2)
  const inner = JSON.parse(JSON.parse(sent.body["f.req"])[1])
  expect([inner[79], inner[80], inner[96]]).toEqual([1, 2, 1])
})

test("page tokens accept plain and escaped WIZ data, and email proves a signed-in page without at", async () => {
  expect(pageTokens('"SNlM0e":"at","cfb2h":"bl","FdrFJe":"sid","oPEP7c":"someone@example.com"')).toMatchObject({ at: "at", bl: "bl", sid: "sid", email: "someone@example.com" })
  expect(pageTokens(String.raw`\"SNlM0e\":\"at\",\"cfb2h\":\"bl\",\"FdrFJe\":\"sid\"`)).toMatchObject({ at: "at", bl: "bl", sid: "sid" })
  const html = '<html><script>WIZ_global_data = {"cfb2h":"bl","FdrFJe":"sid","oPEP7c":"someone@example.com"};</script></html>'
  const s = new Session({ cookies: COOKIES, fetchImpl: fakeGoogle({ page: () => html }) })
  await expect(s.validate({ signal: AbortSignal.timeout(1000) })).resolves.toMatchObject({ signedIn: true, email: "someone@example.com" })
})

test("parseUsage reads plan tier, usage windows, reset times and credits", () => {
  const u = parseUsage(usageRaw(3, { current: 0.254, weekly: 0.5, credits: 120, reset: 2_000_000_000 }))
  expect(u).toMatchObject({ tier: "ultra", tierCode: 3, credits: 120, useOverageAICredits: false })
  expect(u.windows.current.usedRatio).toBeCloseTo(0.254)
  expect(u.windows.weekly.usedRatio).toBeCloseTo(0.5)
  expect(u.windows.current.resetsAt).toBe(new Date(2_000_000_000_000).toISOString())
})

test("the usage tier gates Neon and Carbon exactly as Google's plan matrix documents", async () => {
  const catalog = catalogRaw([HYDROGEN, NEON, CARBON_ROW], { defaultMode: 1 })
  const cases = [
    [4, ["gemini-4-hydrogen"]],
    [2, ["gemini-4-hydrogen", "gemini-4-neon"]],
    [3, ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"]],
  ]
  for (const [tier, expected] of cases) {
    const g = fakeGoogle({ models: catalog, usage: usageRaw(tier) })
    const { p } = await load(g, SIGNED_IN)
    expect(Object.keys(await p.provider.models({}, { auth: SIGNED_IN }))).toEqual(expected)
  }
  const g = fakeGoogle({ models: catalog, usage: usageRaw(2) })
  const { p, ask } = await load(g, SIGNED_IN)
  await p.provider.models({}, { auth: SIGNED_IN })
  const res = await ask({ model: "gemini-4-carbon", messages: prompt() })
  expect(res.status).toBe(403)
  const j = await res.json()
  expect(j.error.message).toContain("Google AI Ultra")
  expect(j.error.message).toContain("当前账号识别为 Google AI Pro")
  expect(g.generates().length).toBe(0)
})

test("usage hook reports the actual subscription tier and quota windows", async () => {
  const g = fakeGoogle({ usage: usageRaw(2, { current: 0.254, weekly: 0.5, credits: 120, reset: 2_000_000_000 }) })
  const p = I.createPlugin({ fetchImpl: g, browser: browserOff })
  const card = await p.auth.usage(async () => SIGNED_IN)
  expect(card).toMatchObject({ signIn: "kept", plan: "Google AI Pro", user: "someone@example.com" })
  expect(card.windows[0]).toMatchObject({ name: "5-hour window", used: 25.4, resetsAt: new Date(2_000_000_000_000).toISOString() })
  expect(card.windows[1]).toMatchObject({ name: "weekly window", used: 50 })
  expect(card.windows[2]).toMatchObject({ name: "AI credits", amount: 120, unit: "credits" })
})

test("provider.models answers within magpie's hook window while a slow catalog finishes in background", async () => {
  const g = fakeGoogle({ models: () => catalogRaw([HYDROGEN]), modelsDelay: 2000 })
  const { p } = await load(g, SIGNED_IN)
  const started = Date.now()
  const first = await p.provider.models({}, { auth: SIGNED_IN })
  expect(Date.now() - started).toBeLessThan(1800)
  expect(Object.keys(first)).toEqual(["gemini-auto"])
  expect(first[Symbol.for("magpie.fellBack")]).toBe(true)
  await new Promise((resolve) => setTimeout(resolve, 700))
  const second = await p.provider.models({}, { auth: SIGNED_IN })
  expect(Object.keys(second)).toEqual(["gemini-4-hydrogen"])
  expect(second[Symbol.for("magpie.fellBack")]).toBeUndefined()
})

test("usage reports a live account and marks a dead sign-in expired", async () => {
  const live = I.createPlugin({ fetchImpl: fakeGoogle(), browser: browserOff })
  await expect(live.auth.usage(async () => SIGNED_IN)).resolves.toMatchObject({ signIn: "kept", user: "someone@example.com", windows: [] })
  const dead = I.createPlugin({ fetchImpl: fakeGoogle({ page: () => PAGE(""), rotate: 401 }), browser: browserOff })
  const u = await dead.auth.usage(async () => SIGNED_IN)
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("重新登录")
})

test("model catalogs are isolated by account", async () => {
  const aCookies = { ...COOKIES, "__Secure-1PSID": "psid-a" }
  const bCookies = { ...COOKIES, "__Secure-1PSID": "psid-b" }
  const a = { ...SIGNED_IN, access: JSON.stringify({ cookies: aCookies }), accountId: "a@example.com" }
  const b = { ...SIGNED_IN, access: JSON.stringify({ cookies: bCookies }), accountId: "b@example.com" }
  const g = fakeGoogle({
    models: (calls) => (calls.at(-1).headers.cookie?.includes("psid-a") ? catalogRaw([HYDROGEN]) : catalogRaw([NEON], { defaultMode: 3 })),
  })
  const p = I.createPlugin({ fetchImpl: g, browser: browserOff })
  const lista = await p.provider.models({}, { auth: a })
  const listb = await p.provider.models({}, { auth: b })
  expect(Object.keys(lista)).toEqual(["gemini-4-hydrogen"])
  expect(Object.keys(listb)).toEqual(["gemini-4-neon"])
})
