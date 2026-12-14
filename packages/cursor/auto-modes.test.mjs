// What follows Auto's modes (auto-smart-<optimize_for>, BoYanZh's #2144 for
// plugins#289) past the model list: a mode the list doesn't have is refused
// before any Run, and each mode counts in the usage pool and the credit
// grants auto-smart is in. The catalog is the one BoYanZh read from a real
// account's AvailableModels on 2026-12-07. Against a fake Cursor: its API a
// stand-in fetch, its agent API an HTTP/2 server here. Nothing reaches
// Cursor.
import "./nonet.mjs" // first: no request leaves this machine
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import http2 from "node:http2"
import { CursorAuthPlugin, _internal } from "./index.mjs"

const { fields, pb, frame, modelsOf, request } = _internal

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

// a token of this file's own: another file's {exp} alone can be the same
// token, and would find the endpoint and list kept for it
const jwt = (exp) => ["e30", Buffer.from(JSON.stringify({ exp, sub: "auto-modes-" + Math.random() })).toString("base64url"), "sig"].join(".")
let n = 0
const fresh = () => ({ type: "oauth", access: jwt(Math.floor(Date.now() / 1000) + 7200 + 60_000 + ++n), refresh: "", expires: 0, accountId: "a@b.c" })

// the reporter's entry, as pasted (plugins#289, comment 7475824868)
const AUTO_SMART = {
  name: "auto-smart",
  parameterDefinitions: [
    {
      id: "optimize_for",
      name: "Optimize For",
      parameterType: {
        enumParameter: {
          values: [
            { value: "intelligence", displayName: "Intelligence" },
            { value: "balanced", displayName: "Balance" },
            { value: "cost", displayName: "Cost" },
          ],
        },
      },
    },
  ],
  variants: [
    {
      parameterValues: [{ id: "optimize_for", value: "intelligence" }],
      displayName: "Auto Intelligence",
      variantStringRepresentation: "auto-smart[optimize_for=intelligence]",
      legacySlug: "auto-smart",
      isDefaultNonMaxConfig: false,
    },
    {
      parameterValues: [{ id: "optimize_for", value: "balanced" }],
      displayName: "Auto Balance",
      variantStringRepresentation: "auto-smart[optimize_for=balanced]",
      legacySlug: "auto-smart",
      isDefaultNonMaxConfig: true,
      isDefaultMaxConfig: true,
    },
    {
      parameterValues: [{ id: "optimize_for", value: "cost" }],
      displayName: "Auto Cost",
      variantStringRepresentation: "auto-smart[optimize_for=cost]",
      legacySlug: "auto-smart",
      isDefaultNonMaxConfig: false,
    },
  ],
}

const v = (pv, o = {}) => ({ parameterValues: Object.entries(pv).map(([id, value]) => ({ id, value })), ...o })
// plain Auto, as the picker gives it without parameters, and a model with none
const PICKER = [
  { name: "default", clientDisplayName: "Auto", contextTokenLimit: 200000, supportsNonMaxMode: true, variants: [v({}, { isDefaultNonMaxConfig: true, legacySlug: "default" })] },
  { ...AUTO_SMART, clientDisplayName: "Auto", contextTokenLimit: 200000, supportsNonMaxMode: true },
  { name: "composer-2.5", clientDisplayName: "Composer 2.5", contextTokenLimit: 200000, supportsNonMaxMode: true, variants: [v({}, { isDefaultNonMaxConfig: true, legacySlug: "composer-2.5" })] },
]
const USABLE = [{ modelId: "default" }, { modelId: "auto-smart" }, { modelId: "composer-2.5" }]

// the agent API: each Run's model and parameters noted
let server, base
const runs = []
const str = (fs, k) => fs.find((f) => f.num === k)?.data?.toString() ?? ""
const num = (fs, k) => fs.find((f) => f.num === k)?.n ?? 0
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
      const details = fields(rr.find((f) => f.num === 3).data)
      const requested = fields(rr.find((f) => f.num === 9).data)
      runs.push({
        model: str(details, 1),
        requested: str(requested, 1),
        maxMode: num(requested, 2),
        params: requested.filter((f) => f.num === 3).map((f) => fields(f.data)).map((p) => [str(p, 1), str(p, 2)]),
      })
      const update = (k, body) => frame(pb().bytes(1, pb().bytes(k, body)).done())
      stream.write(update(1, pb().str(1, "hi").done()))
      stream.write(update(14, pb().varint(1, 10).varint(2, 1).done()))
      const b = Buffer.from("{}")
      const head = Buffer.alloc(5)
      head[0] = 2
      head.writeUInt32BE(b.length, 1)
      stream.end(Buffer.concat([head, b]))
    })
    stream.on("error", () => {})
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  base = `http://127.0.0.1:${server.address().port}`
})
afterAll(() => server.close())

const API = "https://api2.cursor.sh/"
function fakeAPI({ picker = PICKER, usable = USABLE, period } = {}) {
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u === API + "aiserver.v1.ServerConfigService/GetServerConfig") return Response.json({ agentUrlConfig: { agentUrl: base } })
    if (u === API + "aiserver.v1.AiService/AvailableModels") return Response.json({ models: JSON.parse(init.body).scope === 3 ? [] : picker })
    if (u === API + "agent.v1.AgentService/GetUsableModels") return Response.json({ models: usable })
    if (u === API + "aiserver.v1.DashboardService/GetCurrentPeriodUsage" && period) return Response.json(period)
    if (u === API + "aiserver.v1.DashboardService/GetPlanInfo") return Response.json({ planInfo: { planName: "Teams" } })
    return new Response("not here", { status: 404 })
  }
}

async function ask(auth, model) {
  const hooks = await CursorAuthPlugin()
  const l = await hooks.auth.loader(async () => auth)
  const chat = { model, messages: [{ role: "user", content: "hello" }] }
  const res = await l.fetch(base + "/v1/chat/completions", { method: "POST", body: JSON.stringify(chat) })
  return { status: res.status, body: await res.json() }
}

const MODES = ["auto-smart", "auto-smart-intelligence", "auto-smart-balanced", "auto-smart-cost"]

test("every mode still goes as auto-smart with its optimize_for, end to end", async () => {
  fakeAPI()
  const auth = fresh()
  for (const [model, value] of [["auto-smart", "balanced"], ["auto-smart-intelligence", "intelligence"], ["auto-smart-balanced", "balanced"], ["auto-smart-cost", "cost"]]) {
    runs.length = 0
    const r = await ask(auth, model)
    expect([model, r.status, r.body.error]).toEqual([model, 200, undefined])
    expect(runs).toEqual([{ model: "auto-smart", requested: "auto-smart", maxMode: 0, params: [["optimize_for", value]] }])
  }
  runs.length = 0
  const r = await ask(auth, "auto")
  expect([r.status, runs]).toEqual([200, [{ model: "default", requested: "default", maxMode: 0, params: [] }]])
})

test("a mode the catalog doesn't have is refused with the ones it has, and no Run goes", async () => {
  fakeAPI()
  runs.length = 0
  const r = await ask(fresh(), "auto-smart-turbo")
  expect(r.status).toBe(400)
  expect(r.body.error.message).toBe('Cursor has no model "auto-smart-turbo": auto-smart\'s optimize_for modes are ' + MODES.join(", "))
  expect(runs).toEqual([])
})

test("a mode Cursor has since dropped is refused, not sent as a model id or run as another mode", () => {
  const values = AUTO_SMART.parameterDefinitions[0].parameterType.enumParameter.values.filter((x) => x.value !== "cost")
  const dropped = { ...AUTO_SMART, parameterDefinitions: [{ ...AUTO_SMART.parameterDefinitions[0], parameterType: { enumParameter: { values } } }], variants: AUTO_SMART.variants.filter((x) => x.parameterValues[0].value !== "cost") }
  const raw = modelsOf([dropped], null)
  expect(raw.map((e) => e.id)).toEqual(["auto-smart", "auto-smart-intelligence", "auto-smart-balanced"])
  const r = request(raw, "auto-smart-cost", "", undefined)
  expect(r.error?.status).toBe(400)
  expect(r.id).toBeUndefined()
  // an effort spelled onto Auto still goes as Auto, as before
  expect(request(raw, "auto-smart-high", "", undefined).id).toBe("auto-smart")
})

for (const bucket of [["default", "auto-smart"], ["default"]]) {
  test(`every Auto mode counts in the pool auto-smart is in (autoBucketModels ${bucket.join(", ")})`, async () => {
    fakeAPI({ period: { billingCycleEnd: "1792833042000", planUsage: { autoPercentUsed: 25, apiPercentUsed: 50, totalPercentUsed: 40 }, autoBucketModels: bucket } })
    const auth = fresh()
    const hooks = await CursorAuthPlugin()
    const models = await hooks.provider.models({ id: "cursor", models: {} }, { auth })
    const u = await hooks.auth.usage(async () => auth, { models })
    const [cursor] = u.windows
    const inCursor = bucket.includes("auto-smart")
    for (const m of MODES) expect([m, cursor.models.includes(m)]).toEqual([m, inCursor])
  })
}

test("a credit grant for auto-smart pays for each of its modes", () => {
  const raw = modelsOf([AUTO_SMART], null)
  const baseOf = (id) => raw.find((e) => e.id === id && e.mode)?.mode.base ?? id
  const grant = { totalCents: 1000, remainingCents: 500, allowedModelIds: ["auto-smart"] }
  const { covers } = _internal.credits({}, [grant], [...MODES, "composer-2.5"], {}, Date.now(), baseOf)
  expect([...covers]).toEqual(MODES)
})
