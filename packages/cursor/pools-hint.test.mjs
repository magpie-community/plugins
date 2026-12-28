// plugins#1785 (gtk96): on one Team account at the same moment Cursor
// refused cursor/auto-smart with 429 "Your team has reached its usage
// limit", while cursor/composer-2.5 and cursor/grok-4.7@500k answered. Its
// reading had Cursor Models at 72.48%, Other Models at 100% and Total at
// 76.91%, with no on-demand. Cursor's words name no pool, so the refusal
// read as the whole account out. It now says which pool is out and which
// models still answer, and asks nothing again in their place. Against a
// fake Cursor: its API a stand-in fetch, its agent API an HTTP/2 server
// here. Nothing reaches Cursor.
import "./nonet.mjs" // first: no request leaves this machine
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import http2 from "node:http2"
import { CursorAuthPlugin, _internal } from "./index.mjs"

const { fields, pb, frame, failure, poolsHint, poolsRead } = _internal

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const jwt = (exp) => ["e30", Buffer.from(JSON.stringify({ exp, sub: "pools-" + Math.random() })).toString("base64url"), "sig"].join(".")
let n = 0
const fresh = () => ({ type: "oauth", access: jwt(Math.floor(Date.now() / 1000) + 7200 + 60_000 + ++n), refresh: "", expires: 0, accountId: "a@b.c" })

// the reporter's refusal, as the plugin put it (their gateway's reply)
const TITLE = "Your team has reached its usage limit"
const DETAIL = "Please reach out to an admin to enable on-demand usage, or return on 12/4/2026 when your limit resets."
const SAID = `usage limit reached: ${TITLE}: ${DETAIL}`
const refusal = { error: { code: "resource_exhausted", message: "Error", details: [{ debug: { error: "ERROR_USAGE_LIMIT", details: { title: TITLE, detail: DETAIL } } }] } }

const v = (o = {}) => ({ parameterValues: [], isDefaultNonMaxConfig: true, ...o })
const PICKER = [
  { name: "auto-smart", clientDisplayName: "Auto", contextTokenLimit: 200000, supportsNonMaxMode: true, variants: [v({ legacySlug: "auto-smart" })] },
  { name: "composer-2.5", clientDisplayName: "Composer 2.5", contextTokenLimit: 200000, supportsNonMaxMode: true, variants: [v({ legacySlug: "composer-2.5" })] },
  { name: "grok-4.7", clientDisplayName: "Grok 4.7", contextTokenLimit: 500000, supportsNonMaxMode: true, variants: [v({ legacySlug: "grok-4.7" })] },
  { name: "claude-opus-5-5", clientDisplayName: "Claude Opus 5.5", contextTokenLimit: 300000, supportsNonMaxMode: true, variants: [v({ legacySlug: "claude-opus-5-5" })] },
]
const MODELS = ["auto-smart", "composer-2.5", "grok-4.7@500k", "claude-opus-5-5"]

// the agent API: refuses the models Other Models counts, as Cursor did,
// and answers Cursor's own
let server, base
const runs = []
const refused = new Set(["auto-smart", "claude-opus-5-5"])
let late = false // refuse after some text has gone out
beforeAll(async () => {
  server = http2.createServer()
  server.on("stream", (stream) => {
    stream.respond({ ":status": 200, "content-type": "application/connect+proto" })
    let buf = Buffer.alloc(0)
    let answered = false
    stream.on("data", (c) => {
      buf = Buffer.concat([buf, c])
      if (answered || buf.length < 5 || buf.length < 5 + buf.readUInt32BE(1)) return
      answered = true
      const rr = fields(fields(buf.subarray(5, 5 + buf.readUInt32BE(1))).find((f) => f.num === 1).data)
      const model = fields(rr.find((f) => f.num === 3).data).find((f) => f.num === 1)?.data?.toString() ?? ""
      runs.push(model)
      const end = (body) => {
        const b = Buffer.from(JSON.stringify(body))
        const head = Buffer.alloc(5)
        head[0] = 2
        head.writeUInt32BE(b.length, 1)
        stream.end(Buffer.concat([head, b]))
      }
      const update = (k, body) => frame(pb().bytes(1, pb().bytes(k, body)).done())
      if (refused.has(model) && late) stream.write(update(1, pb().str(1, "par").done()))
      if (refused.has(model)) return end(refusal)
      stream.write(update(1, pb().str(1, "ok").done()))
      stream.write(update(14, pb().varint(1, 10).varint(2, 1).done()))
      end({})
    })
    stream.on("error", () => {})
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  base = `http://127.0.0.1:${server.address().port}`
})
afterAll(() => server.close())

// the reporter's reading: a Team member, no on-demand
const reading = (auto = 72.48, api = 100) => ({
  billingCycleStart: String(Date.now() - 4 * 86_400_000),
  billingCycleEnd: String(Date.now() + 3 * 86_400_000),
  planUsage: { autoPercentUsed: auto, apiPercentUsed: api, totalPercentUsed: 76.91 },
  spendLimitUsage: { limitType: "team", individualUsed: 0 },
  autoBucketModels: ["default", "composer-2", "composer-2.5", "grok-4.7"],
})

function fakeAPI(period) {
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.endsWith(".ServerConfigService/GetServerConfig")) return Response.json({ agentUrlConfig: { agentUrl: base } })
    if (u.endsWith(".AiService/AvailableModels")) return Response.json({ models: PICKER })
    if (u.endsWith(".DashboardService/GetCurrentPeriodUsage")) return Response.json(period)
    if (u.endsWith(".DashboardService/GetHardLimit")) return Response.json({ noUsageBasedAllowed: true })
    if (u.endsWith(".DashboardService/GetPlanInfo")) return Response.json({ planInfo: { planName: "Team" } })
    return new Response("", { status: 404 })
  }
}

async function plugin(auth) {
  const hooks = await CursorAuthPlugin()
  const l = await hooks.auth.loader(async () => auth)
  return {
    read: () => hooks.auth.usage(async () => auth, { models: Object.fromEntries(MODELS.map((id) => [id, { id }])) }),
    ask: async (model, stream = false) => {
      const res = await l.fetch(base + "/v1/chat/completions", { method: "POST", body: JSON.stringify({ model, stream, messages: [{ role: "user", content: "hi" }] }) })
      if (!stream || res.headers.get("content-type")?.includes("json")) return { status: res.status, body: await res.json() }
      const text = await res.text()
      const line = text.split("\n").find((l) => l.includes('"error"'))
      return { status: res.status, body: line ? JSON.parse(line.slice("data: ".length)) : text }
    },
  }
}

test("the reporter's refusal is worded as it was", () => {
  expect(failure(200, JSON.stringify(refusal))).toEqual({ status: 429, message: SAID })
})

test("Auto refused while Other Models is used up says so, and names the models that still answer", async () => {
  fakeAPI(reading())
  const p = await plugin(fresh())
  const u = await p.read()
  expect(u.windows.filter((w) => w.name !== "Total").map((w) => [w.name, w.used])).toEqual([["Cursor Models", 72.48], ["Other Models", 100]])
  runs.length = 0
  const r = await p.ask("auto-smart")
  expect(r.status).toBe(429)
  expect(r.body.error.message).toBe(
    SAID.replace(/\.$/, "") +
      " — auto-smart routes to models this account's Other Models pool counts, and that pool is used up (100%)." +
      " Its Cursor Models pool (72% used) still has room: pick one of its models by name (composer-2.5, grok-4.7@500k)",
  )
  // nothing asked again in its place
  expect(runs).toEqual(["auto-smart"])

  // a named model of Other Models
  const o = await p.ask("claude-opus-5-5")
  expect(o.status).toBe(429)
  expect(o.body.error.message).toContain(" — claude-opus-5-5 is counted by this account's Other Models pool, which is used up (100%). Its Cursor Models pool (72% used) still has room")

  // streamed: refused before anything went out, the same 429
  let s = await p.ask("auto-smart", true)
  expect([s.status, s.body.error.message]).toEqual([429, r.body.error.message])
  // and refused after some text, the stream's error says the same
  late = true
  try {
    s = await p.ask("auto-smart", true)
  } finally {
    late = false
  }
  expect([s.status, s.body.error.message, s.body.error.code]).toEqual([200, r.body.error.message, 429])

  // the models the hint names answer
  for (const m of ["composer-2.5", "grok-4.7@500k"]) expect((await p.ask(m)).status).toBe(200)
})

test("with no reading, or one that doesn't say Other Models alone is out, Cursor's words stand alone", async () => {
  fakeAPI(reading())
  let p = await plugin(fresh())
  let r = await p.ask("auto-smart")
  expect([r.status, r.body.error.message]).toEqual([429, SAID])

  // both pools used up: the account is out
  fakeAPI(reading(100, 100))
  p = await plugin(fresh())
  await p.read()
  r = await p.ask("auto-smart")
  expect([r.status, r.body.error.message]).toEqual([429, SAID])

  // Other Models with room: the refusal is about something else
  fakeAPI(reading(72.48, 40))
  p = await plugin(fresh())
  await p.read()
  r = await p.ask("claude-opus-5-5")
  expect([r.status, r.body.error.message]).toEqual([429, SAID])
})

test("only a usage-limit refusal of a model outside Cursor Models, on a fresh reading, gets the hint", () => {
  const tok = fresh().access
  const sub = JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString()).sub
  const now = Date.now()
  poolsRead.set(sub, { cursor: 72.48, other: 100, inCursor: (m) => m === "composer-2.5", named: ["composer-2.5"], resets: now + 86_400_000, at: now })
  const e = { status: 429, message: SAID }
  expect(poolsHint(tok, "auto-smart", e, now).message).toContain("Other Models pool")
  // a named model of Cursor Models refused: not this
  expect(poolsHint(tok, "composer-2.5", e, now)).toBe(e)
  // another failure
  const other = { status: 503, message: "busy" }
  expect(poolsHint(tok, "auto-smart", other, now)).toBe(other)
  // a reading over half an hour old, or from a period that has ended
  expect(poolsHint(tok, "auto-smart", e, now + 31 * 60_000)).toBe(e)
  poolsRead.get(sub).resets = now - 1
  expect(poolsHint(tok, "auto-smart", e, now)).toBe(e)
  poolsRead.delete(sub)
})
