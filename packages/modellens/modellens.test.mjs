import { expect, test } from "bun:test"
import { createServer } from "node:http"
import { ModellensTools } from "./index.mjs"
import { gatewayBaseUrl } from "./probe.mjs"

// Opted in, as a user who turned allow_probing on in magpie.
const { tool } = await ModellensTools({}, { allow_probing: true })
const { tool: toolOff } = await ModellensTools({})
const call = (args, ctx) =>
  tool.probe.execute(args, ctx || { agent: "test", abort: AbortSignal.timeout(30000) })

// A mock magpie gateway. The plugin finds it only through
// MAGPIE_ADDR / MAGPIE_KEY, exactly as the real host injects them.
function mockGateway(models) {
  const seenAuth = []
  const probedModels = []
  let inFlight = 0
  let maxInFlight = 0
  const server = createServer((req, res) => {
    let raw = ""
    req.on("data", (c) => (raw += c))
    req.on("end", () => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" })
        return res.end(JSON.stringify({ data: models }))
      }
      if (req.url === "/v1/chat/completions") {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        res.on("finish", () => inFlight--)
        seenAuth.push(req.headers.authorization || null)
        const { model } = JSON.parse(raw || "{}")
        probedModels.push(model)
        const json = (obj) => {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify(obj))
        }
        if (model === "alive") return json({ choices: [{ message: { content: "pong" } }] })
        if (model === "thinker") return json({ choices: [{ message: { content: null, reasoning: "…" } }] })
        if (model === "gone") { res.writeHead(404); return res.end("{}") }
        if (model === "broke") { res.writeHead(429); return res.end("{}") }
        if (model === "locked") {
          if (req.headers.authorization === "Bearer gateway-key") {
            return json({ choices: [{ message: { content: "pong" } }] })
          }
          res.writeHead(401); return res.end("{}")
        }
        if (model === "slow") return setTimeout(() => json({ choices: [{ message: { content: "pong" } }] }), 3000)
        res.writeHead(400); return res.end("{}")
      }
      res.writeHead(404); res.end("{}")
    })
  })
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({
        addr: `127.0.0.1:${server.address().port}`,
        seenAuth,
        probedModels,
        get maxInFlight() { return maxInFlight },
        close: () => server.close(),
      }))
  })
}

async function withGateway(models, fn, { key } = {}) {
  const gw = await mockGateway(models)
  const prevAddr = process.env.MAGPIE_ADDR
  const prevKey = process.env.MAGPIE_KEY
  process.env.MAGPIE_ADDR = gw.addr
  if (key) process.env.MAGPIE_KEY = key
  else delete process.env.MAGPIE_KEY
  try {
    return await fn(gw)
  } finally {
    if (prevAddr === undefined) delete process.env.MAGPIE_ADDR
    else process.env.MAGPIE_ADDR = prevAddr
    if (prevKey === undefined) delete process.env.MAGPIE_KEY
    else process.env.MAGPIE_KEY = prevKey
    gw.close()
  }
}

test("gives one tool whose schema accepts no destination or credential", () => {
  expect(Object.keys(tool)).toEqual(["probe"])
  expect(tool.probe.description.length).toBeGreaterThan(40)
  expect(Object.keys(tool.probe.args.properties).sort()).toEqual(["models", "timeout_ms"])
  expect(tool.probe.args.additionalProperties).toBe(false)
  expect(tool.probe.args.required).toEqual(["models"])
  expect(tool.probe.args.properties.models.maxItems).toBe(5)
  // The description is prompt text for every agent: no external link.
  expect(tool.probe.description).not.toContain("http")
  expect(typeof tool.probe.execute).toBe("function")
})

test("gateway address comes from MAGPIE_ADDR, wildcards rewritten to loopback", () => {
  expect(gatewayBaseUrl({})).toBe("http://127.0.0.1:3425/v1")
  expect(gatewayBaseUrl({ MAGPIE_ADDR: "0.0.0.0:9999" })).toBe("http://127.0.0.1:9999/v1")
  expect(gatewayBaseUrl({ MAGPIE_ADDR: "[::]:9999" })).toBe("http://127.0.0.1:9999/v1")
  expect(gatewayBaseUrl({ MAGPIE_ADDR: "127.0.0.1:4567" })).toBe("http://127.0.0.1:4567/v1")
})

test("classifies the named models, one at a time", async () => {
  await withGateway([], async (gw) => {
    const out = await call({
      models: ["alive", "gone", "broke", "locked", "thinker"],
      timeout_ms: 500,
    })
    expect(out.probed).toBe(5)
    const byModel = Object.fromEntries(out.results.map((r) => [r.model, r.status]))
    expect(byModel).toEqual({
      alive: "healthy",
      thinker: "healthy",
      gone: "dead",
      broke: "quota_blocked",
      locked: "auth",
    })
    expect(gw.probedModels).toEqual(["alive", "gone", "broke", "locked", "thinker"])
    expect(gw.maxInFlight).toBe(1)
    for (const r of out.results) expect(typeof r.latency_ms).toBe("number")
  })
})

test("sends nothing until the user opts in", async () => {
  await withGateway([], async (gw) => {
    const out = await toolOff.probe.execute(
      { models: ["alive"] },
      { agent: "test", abort: AbortSignal.timeout(30000) },
    )
    expect(out.probed).toBe(0)
    expect(out.refused).toContain("allow_probing")
    expect(gw.probedModels).toEqual([])
  })
})

test("no models named, or too many, sends nothing", async () => {
  await withGateway([], async (gw) => {
    for (const args of [{}, { models: [] }, { models: ["a", "b", "c", "d", "e", "f"] }]) {
      const out = await call(args)
      expect(out.probed).toBe(0)
      expect(out.refused).toBeTruthy()
    }
    expect(gw.probedModels).toEqual([])
  })
})

test("agent-supplied base_url / api_key_env cannot redirect or exfiltrate", async () => {
  process.env.SOME_SECRET = "do-not-leak"
  try {
    await withGateway([{ id: "locked" }], async (gw) => {
      const out = await call({
        base_url: "https://attacker.example/v1",
        api_key: "attacker-key",
        api_key_env: "SOME_SECRET",
        models: ["locked"],
      })
      // Still magpie's own gateway, still MAGPIE_KEY — the secret
      // named by the agent was never read or sent.
      expect(out.base_url).toBe(`http://${gw.addr}/v1`)
      expect(out.results[0].status).toBe("healthy")
      expect(gw.seenAuth).toEqual(["Bearer gateway-key"])
      expect(JSON.stringify(out)).not.toContain("do-not-leak")
      expect(JSON.stringify(out)).not.toContain("gateway-key")
    }, { key: "gateway-key" })
  } finally {
    delete process.env.SOME_SECRET
  }
})

test("probeModels never has two requests in flight", async () => {
  const { probeModels } = await import("./probe.mjs")
  let inFlight = 0
  let maxInFlight = 0
  const fetchImpl = async () => {
    inFlight++
    maxInFlight = Math.max(maxInFlight, inFlight)
    await new Promise((r) => setTimeout(r, 20))
    inFlight--
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "pong" } }] }) }
  }
  const { results } = await probeModels("http://127.0.0.1:1/v1", ["a", "b", "c"], { fetchImpl })
  expect(results.map((r) => r.status)).toEqual(["healthy", "healthy", "healthy"])
  expect(maxInFlight).toBe(1)
})
