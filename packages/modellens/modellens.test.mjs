import { expect, test } from "bun:test"
import { createServer } from "node:http"
import { ModellensTools } from "./index.mjs"

const { tool } = await ModellensTools({})
// the host calls execute(args, ctx); this tool needs nothing from ctx
const call = (args) => tool.probe.execute(args, { agent: "test", abort: AbortSignal.timeout(30000) })

// A mock gateway advertising five models: one healthy, one delisted
// (404), one out of quota (429), one that hangs past the timeout, and
// one that only answers with the right key.
function mockGateway() {
  const seenAuth = []
  const server = createServer((req, res) => {
    let raw = ""
    req.on("data", (c) => (raw += c))
    req.on("end", () => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" })
        return res.end(JSON.stringify({ data: ["alive", "gone", "broke", "slow", "locked"].map((id) => ({ id })) }))
      }
      if (req.url === "/v1/chat/completions") {
        seenAuth.push(req.headers.authorization || null)
        const { model } = JSON.parse(raw || "{}")
        if (model === "alive") {
          res.writeHead(200, { "content-type": "application/json" })
          return res.end(JSON.stringify({ choices: [{ message: { content: "pong" } }] }))
        }
        if (model === "gone") { res.writeHead(404); return res.end("{}") }
        if (model === "broke") { res.writeHead(429); return res.end("{}") }
        if (model === "locked") {
          if (req.headers.authorization === "Bearer test-key") {
            res.writeHead(200, { "content-type": "application/json" })
            return res.end(JSON.stringify({ choices: [{ message: { content: "pong" } }] }))
          }
          res.writeHead(401); return res.end("{}")
        }
        if (model === "slow") return setTimeout(() => { res.writeHead(200); res.end("{}") }, 3000)
        res.writeHead(400); return res.end("{}")
      }
      res.writeHead(404); res.end("{}")
    })
  })
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ base: `http://127.0.0.1:${server.address().port}/v1`, seenAuth, close: () => server.close() }))
  })
}

test("gives one tool with a JSON Schema and an execute", () => {
  expect(Object.keys(tool)).toEqual(["probe"])
  expect(tool.probe.description.length).toBeGreaterThan(40)
  expect(tool.probe.args.type).toBe("object")
  expect(typeof tool.probe.execute).toBe("function")
})

test("classifies advertised models by what they actually do", async () => {
  const gw = await mockGateway()
  try {
    const out = await call({ base_url: gw.base, timeout_ms: 500 })
    expect(out.advertised).toBe(5)
    expect(out.probed).toBe(5)
    const byModel = Object.fromEntries(out.results.map((r) => [r.model, r.status]))
    expect(byModel).toEqual({
      alive: "healthy",
      gone: "dead",
      broke: "quota_blocked",
      slow: "error",
      locked: "auth",
    })
    expect(out.counts).toEqual({ healthy: 1, dead: 1, quota_blocked: 1, error: 1, auth: 1 })
    expect(out.summary).toContain("5 probed")
    for (const r of out.results) expect(typeof r.latency_ms).toBe("number")
  } finally {
    gw.close()
  }
})

test("probes only the models asked for, with the key from the named env var", async () => {
  const gw = await mockGateway()
  process.env.MODELLENS_TEST_KEY = "test-key"
  try {
    const out = await call({ base_url: gw.base, models: ["locked"], api_key_env: "MODELLENS_TEST_KEY" })
    expect(out.results).toHaveLength(1)
    expect(out.results[0].status).toBe("healthy")
    expect(gw.seenAuth).toEqual(["Bearer test-key"])
    // the key is used, never echoed
    expect(JSON.stringify(out)).not.toContain("test-key")
  } finally {
    delete process.env.MODELLENS_TEST_KEY
    gw.close()
  }
})

test("says so when the advertised list is longer than the probe cap", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" })
      return res.end(JSON.stringify({ data: Array.from({ length: 60 }, (_, i) => ({ id: `m${i}` })) }))
    }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ choices: [{ message: { content: "pong" } }] }))
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  try {
    const out = await call({ base_url: `http://127.0.0.1:${server.address().port}/v1`, timeout_ms: 2000 })
    expect(out.advertised).toBe(60)
    expect(out.probed).toBe(50)
    expect(out.truncated).toContain("50")
  } finally {
    server.close()
  }
})
