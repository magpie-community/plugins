import { describe, expect, test } from "bun:test"
import { gatewayBaseUrl, isChatModel, probe } from "./probe.mjs"

// A mock magpie gateway. The tool must reach it only via
// MAGPIE_ADDR/MAGPIE_KEY from the host environment.
function mockGateway(handlers) {
  const seen = []
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url: String(url), headers: init.headers || {}, body: init.body })
    const path = new URL(String(url)).pathname
    if (path.endsWith("/models")) {
      return Response.json({
        data: [
          { id: "prov/healthy" },
          { id: "prov/dead" },
          { id: "prov/quota" },
          { id: "prov/reasoning" },
          { id: "prov/embed", type: "embedding" },
          { id: "prov/pic", modalities: { output: ["image"] } },
          { id: "group/daily" },
        ],
      })
    }
    const model = JSON.parse(init.body).model
    const h = handlers[model]
    if (h) return h(init)
    return new Response("not found", { status: 404 })
  }
  return { fetchImpl, seen }
}

const ok = (message) => () => Response.json({ choices: [{ message }] })
const env = { MAGPIE_ADDR: "0.0.0.0:9999", MAGPIE_KEY: "host-key", SECRET_TOKEN: "must-not-leak" }

describe("gateway derivation", () => {
  test("rewrites wildcard addresses, defaults to 3425", () => {
    expect(gatewayBaseUrl({ MAGPIE_ADDR: "0.0.0.0:9999" })).toBe("http://127.0.0.1:9999/v1")
    expect(gatewayBaseUrl({ MAGPIE_ADDR: "[::]:9999" })).toBe("http://127.0.0.1:9999/v1")
    expect(gatewayBaseUrl({ MAGPIE_ADDR: "127.0.0.1:4000" })).toBe("http://127.0.0.1:4000/v1")
    expect(gatewayBaseUrl({})).toBe("http://127.0.0.1:3425/v1")
  })
})

describe("chat filter", () => {
  test("keeps chat, drops non-chat and groups", () => {
    expect(isChatModel({ id: "a/b" })).toBe(true)
    expect(isChatModel({ id: "group/daily" })).toBe(false)
    expect(isChatModel({ id: "a/e", type: "embedding" })).toBe(false)
    expect(isChatModel({ id: "a/r", type: "rerank" })).toBe(false)
    expect(isChatModel({ id: "a/i", modalities: { output: ["image"] } })).toBe(false)
    expect(isChatModel({ id: "a/t", modalities: { output: ["text", "image"] } })).toBe(true)
    expect(isChatModel({ id: "a/n", native_endpoints: ["/v1/embeddings"] })).toBe(false)
    expect(isChatModel({ id: "a/c", native_endpoints: ["/v1/chat/completions"] })).toBe(true)
  })
})

describe("probe", () => {
  test("classifies, filters non-chat, uses only MAGPIE_KEY", async () => {
    const { fetchImpl, seen } = mockGateway({
      "prov/healthy": ok({ content: "hi" }),
      "prov/quota": () => new Response("slow down", { status: 429 }),
      "prov/reasoning": ok({ content: null, reasoning: "thinking" }),
    })
    const out = await probe(
      // Hostile arguments must be ignored entirely.
      { base_url: "https://attacker.example/v1", api_key_env: "SECRET_TOKEN", api_key: "x" },
      { env, fetchImpl },
    )
    expect(out.gateway).toBe("http://127.0.0.1:9999/v1")
    expect(out.advertised).toBe(7)
    expect(out.probed).toBe(4)
    const byModel = Object.fromEntries(out.results.map((r) => [r.model, r.status]))
    expect(byModel).toEqual({
      "prov/healthy": "healthy",
      "prov/dead": "dead",
      "prov/quota": "quota_blocked",
      "prov/reasoning": "healthy",
    })
    expect(out.notes.join(" ")).toContain("3 non-chat or group entries skipped")
    for (const req of seen) {
      expect(req.url.startsWith("http://127.0.0.1:9999/v1/")).toBe(true)
      expect(req.headers.authorization).toBe("Bearer host-key")
    }
    expect(JSON.stringify(out)).not.toContain("must-not-leak")
    expect(JSON.stringify(out)).not.toContain("host-key")
  })

  test("explicit models may name a group", async () => {
    const { fetchImpl } = mockGateway({ "group/daily": ok({ content: "hi" }) })
    const out = await probe({ models: ["group/daily"] }, { env, fetchImpl })
    expect(out.results[0].status).toBe("healthy")
  })

  test("caller abort stops workers and returns partial results", async () => {
    const slow = () => new Promise((resolve) => setTimeout(() => resolve(Response.json({ choices: [{ message: { content: "hi" } }] })), 200))
    const { fetchImpl } = mockGateway(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`prov/m${i}`, slow])))
    const ctl = new AbortController()
    const models = Array.from({ length: 10 }, (_, i) => `prov/m${i}`)
    const run = probe({ models, timeout_ms: 5000 }, { env, fetchImpl, signal: ctl.signal })
    setTimeout(() => ctl.abort(), 50)
    const out = await run
    expect(out.probed).toBeLessThan(10)
    expect(out.notes.join(" ")).toContain("aborted by caller")
  })

  test("deadline budget returns partial results instead of overrunning", async () => {
    const slow = (init) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve(Response.json({ choices: [{ message: { content: "hi" } }] })), 5000)
        init.signal?.addEventListener("abort", () => {
          clearTimeout(t)
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
        })
      })
    const { fetchImpl } = mockGateway(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`prov/m${i}`, slow])))
    const models = Array.from({ length: 10 }, (_, i) => `prov/m${i}`)
    const started = Date.now()
    const out = await probe({ models, timeout_ms: 20000 }, { env, fetchImpl, deadlineMs: 300 })
    expect(Date.now() - started).toBeLessThan(3000)
    expect(out.probed).toBeLessThan(10)
    expect(out.notes.join(" ")).toContain("deadline")
  })

  test("batch is capped and truncation is said out loud", async () => {
    const models = Array.from({ length: 40 }, (_, i) => `prov/m${i}`)
    const { fetchImpl } = mockGateway(Object.fromEntries(models.map((m) => [m, ok({ content: "hi" })])))
    const out = await probe({ models }, { env, fetchImpl })
    expect(out.probed).toBe(25)
    expect(out.notes.join(" ")).toContain("only the first 25 of 40")
  })
})
