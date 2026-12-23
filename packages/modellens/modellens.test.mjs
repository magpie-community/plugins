import { expect, test } from "bun:test"
import { createServer } from "node:http"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
  const bodies = []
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
        const parsed = JSON.parse(raw || "{}")
        bodies.push(parsed)
        const { model } = parsed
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
        bodies,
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

test("gives probe and status tools; probe accepts no destination or credential", () => {
  expect(Object.keys(tool)).toEqual(["probe", "status"])
  expect(tool.probe.description.length).toBeGreaterThan(40)
  expect(Object.keys(tool.probe.args.properties).sort()).toEqual(["models", "timeout_ms"])
  expect(tool.probe.args.additionalProperties).toBe(false)
  expect(tool.probe.args.required).toEqual(["models"])
  expect(tool.probe.args.properties.models.maxItems).toBe(5)
  // The description is prompt text for every agent: no external link.
  expect(tool.probe.description).not.toContain("http")
  expect(typeof tool.probe.execute).toBe("function")
  expect(tool.status.args.properties).toEqual({
    models: expect.objectContaining({ type: "array", maxItems: 25 }),
  })
  expect(tool.status.args.additionalProperties).toBe(false)
  expect(tool.status.description).not.toContain("http")
  expect(typeof tool.status.execute).toBe("function")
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
    // A reasoning model needs room to think: no max_tokens: 1 trap.
    for (const b of gw.bodies) {
      expect(b.max_tokens).toBe(512)
      expect(b.messages).toEqual([{ role: "user", content: "Reply with exactly: OK" }])
      expect(b.stream).toBe(false)
    }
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

test("status reads the monitor's status.json with zero tokens and no network", async () => {
  const dir = mkdtempSync(join(tmpdir(), "modellens-status-"))
  const file = join(dir, "status.json")
  writeFileSync(file, JSON.stringify({
    schema: "modellens/status@1",
    gateway: "magpie",
    updated_at: "2026-12-16T05:49:31Z",
    summary: {
      advertised: 249, monitored: 249, alive: 101, down: 148,
      structural_down: 96, passive_alive: 81, passive_down: 85, unknown: 0, alive_pct: 40.6,
    },
    models: [
      {
        id: "a/x", state: "alive", fail: null, fail_status: null, evidence: "usage",
        latency_ms: 797, probed_at: "2026-12-16T05:30:00Z",
        last_ok_at: "2026-12-16T05:30:00Z", next_due_at: "2026-12-17T05:30:00Z",
      },
      {
        id: "b/y", state: "down", fail: "not found (404)", fail_status: 404,
        evidence: "probe", latency_ms: null, probed_at: "2026-12-16T05:30:00Z",
        last_ok_at: null, next_due_at: "2026-12-17T05:30:00Z",
      },
    ],
  }))
  try {
    const { tool: statusTool } = await ModellensTools({}, { allow_probing: false, status_file: file })
    const out = await statusTool.status.execute({ models: ["a/x", "b/y", "missing/z"] }, {})
    expect(out.available).toBe(true)
    expect(out.gateway).toBe("magpie")
    expect(out.updated_at).toBe("2026-12-16T05:49:31Z")
    expect(typeof out.age_s).toBe("number")
    expect(out.summary.alive).toBe(101)
    expect(out.summary.passive_alive).toBe(81)
    expect(out.models.map((m) => m.id)).toEqual(["a/x", "b/y", "missing/z"])
    expect(out.models[0]).toMatchObject({
      state: "alive", evidence: "usage", latency_ms: 797,
      last_ok_at: "2026-12-16T05:30:00Z", next_due_at: "2026-12-17T05:30:00Z",
    })
    expect(out.models[1]).toMatchObject({ state: "down", fail_status: 404, evidence: "probe" })
    expect(out.models[2].state).toBe("not_found")

    // No models argument: summary only, still no network.
    const summaryOnly = await statusTool.status.execute({}, {})
    expect(summaryOnly.models).toBeUndefined()
    expect(summaryOnly.hint).toContain("Pass models")

    // The path is user-owned (plugin options), never taken from agent args.
    const redirected = await statusTool.status.execute({
      models: ["a/x"], status_file: join(dir, "does-not-exist.json"), path: "/etc/passwd",
    }, {})
    expect(redirected.available).toBe(true)
    expect(redirected.models[0].state).toBe("alive")

    // Nothing is sent: no global fetch is needed for a status lookup.
    const realFetch = globalThis.fetch
    globalThis.fetch = () => { throw new Error("status must not use the network") }
    try {
      const again = await statusTool.status.execute({ models: ["a/x"] }, {})
      expect(again.models[0].state).toBe("alive")
    } finally {
      globalThis.fetch = realFetch
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("status explains missing or malformed status files instead of guessing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "modellens-status-"))
  try {
    const { tool: missing } = await ModellensTools({}, { status_file: join(dir, "none.json") })
    const out = await missing.status.execute({ models: ["a/x"] }, {})
    expect(out.available).toBe(false)
    expect(out.reason).toContain("no ModelLens status file")
    expect(out.hint).toContain("modellens-monitor")

    const bad = join(dir, "bad.json")
    writeFileSync(bad, "not json")
    const { tool: broken } = await ModellensTools({}, { status_file: bad })
    const out2 = await broken.status.execute({}, {})
    expect(out2.available).toBe(false)
    expect(out2.reason).toContain("not valid JSON")

    const wrong = join(dir, "wrong.json")
    writeFileSync(wrong, JSON.stringify({ schema: "something/else@1", summary: {}, models: [] }))
    const { tool: wrongTool } = await ModellensTools({}, { status_file: wrong })
    const out3 = await wrongTool.status.execute({}, {})
    expect(out3.available).toBe(false)
    expect(out3.reason).toContain("modellens/status@1")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
