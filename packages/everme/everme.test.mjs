import { afterEach, beforeEach, expect, test } from "bun:test"
import { flush, onRequest, onResponse, reset } from "./everme.hooks.mjs"

const realFetch = globalThis.fetch
let calls
let answer
const ok = (result) => ({ status: 0, result })
beforeEach(() => {
  reset()
  calls = []
  answer = (call) => {
    if (call.url.endsWith("/agents")) return ok({ agentId: "agt_1", agentToken: "evt_1" })
    if (call.url.endsWith("/mem/search")) return ok({ items: [{ episode: "Email verification moved to after first login.", atomicFacts: ["It caused drop-off at sign-up."] }], agentMemory: { cases: [{ taskIntent: "Fix Redis timeouts", approach: "Pool 10 to 50" }], skills: [{ name: "deploy", description: "staging first" }] } })
    return ok({})
  }
  globalThis.fetch = async (url, init) => {
    const call = { url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body), redirect: init.redirect }
    calls.push(call)
    const out = answer(call)
    if (out instanceof Response) return out
    return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } })
  }
})
afterEach(() => { globalThis.fetch = realFetch })

const ctx = (extra = {}) => {
  const reports = []
  return { protocol: "anthropic", origin: "local", agent: "claude", session: "s1", state: {}, options: { apiKey: "emk_test" }, report: (code, bytes) => reports.push([code, bytes]), reports, ...extra }
}
const ask = (text) => ({ model: "m", messages: [{ role: "user", content: text }] })

test("registers once with the account key, then searches with the agent token", async () => {
  const c = ctx()
  const out = await onRequest(ask("What did we decide about onboarding?"), c)
  expect(calls.map((x) => [x.url, x.auth])).toEqual([
    ["https://api.everme.evermind.ai/api/v1/agents", "Bearer emk_test"],
    ["https://api.everme.evermind.ai/api/v1/mem/search", "Bearer evt_1"],
  ])
  expect(calls[0].body).toMatchObject({ platform: "magpie", name: "Magpie" })
  expect(calls[0].body.machineFingerprint).toMatch(/^[0-9a-f]{32}$/)
  expect(calls[1].body).toEqual({ query: "What did we decide about onboarding?", topK: 5 })
  const text = out.messages[0].content
  expect(text).toContain("<everme_memory>")
  expect(text).toContain("- Email verification moved to after first login.\n  - It caused drop-off at sign-up.")
  expect(text).toContain("- Task: Fix Redis timeouts\n  - Approach: Pool 10 to 50")
  expect(text).toContain("- Skill: deploy — staging first")
  expect(c.reports[0][0]).toBe("ready")

  await onRequest(ask("again"), ctx())
  expect(calls.filter((x) => x.url.endsWith("/agents"))).toHaveLength(1)
})

test("requests that arrive together share one registration", async () => {
  await Promise.all([onRequest(ask("a"), ctx()), onRequest(ask("b"), ctx())])
  expect(calls.filter((x) => x.url.endsWith("/agents"))).toHaveLength(1)
  expect(calls.filter((x) => x.url.endsWith("/mem/search"))).toHaveLength(2)
})

test("registers once more when EverMe no longer takes the agent token", async () => {
  await onRequest(ask("a"), ctx())
  let refused = false
  answer = (call) => {
    if (call.url.endsWith("/agents")) return ok({ agentToken: "evt_2" })
    if (call.auth === "Bearer evt_1") { refused = true; return new Response("{}", { status: 401 }) }
    return ok({ items: [{ episode: "kept" }] })
  }
  const out = await onRequest(ask("b"), ctx())
  expect(refused).toBe(true)
  expect(calls.at(-1).auth).toBe("Bearer evt_2")
  expect(out.messages[0].content).toContain("kept")
})

test("a refused account key, an EverMe error and no memory leave the request alone", async () => {
  answer = () => new Response("{}", { status: 401 })
  let c = ctx()
  expect(await onRequest(ask("q"), c)).toBeUndefined()
  expect(c.reports[0][0]).toBe("unauthorized")

  reset()
  answer = (call) => call.url.endsWith("/agents") ? ok({ agentToken: "evt_1" }) : { status: 50000, error: "boom" }
  c = ctx()
  expect(await onRequest(ask("q"), c)).toBeUndefined()
  expect(c.reports[0][0]).toBe("unavailable")

  reset()
  answer = (call) => call.url.endsWith("/agents") ? ok({ agentToken: "evt_1" }) : ok({ items: [] })
  c = ctx()
  expect(await onRequest(ask("q"), c)).toBeUndefined()
  expect(c.reports[0][0]).toBe("empty")
})

test("skips other keys' requests, tool results and unknown protocols without calling EverMe", async () => {
  for (const [body, extra] of [
    [ask("q"), { origin: "key" }],
    [ask("q"), { protocol: "gemini" }],
    [{ messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "x" }] }] }, {}],
  ]) {
    const c = ctx(extra)
    expect(await onRequest(body, c)).toBeUndefined()
    expect(c.reports[0][0]).toBe("skipped")
  }
  expect(calls).toHaveLength(0)
})

test("capture is off by default, and saves the turn with the agent token when on", async () => {
  let c = ctx()
  await onRequest(ask("remember I use pnpm"), c)
  onResponse({ content: [{ type: "text", text: "Noted." }] }, { ...c, success: true })
  await flush()
  expect(calls.filter((x) => x.url.endsWith("/mem/agent-memory"))).toHaveLength(0)

  c = ctx({ options: { apiKey: "emk_test", capture: true } })
  await onRequest(ask("remember I use pnpm"), c)
  onResponse({ content: [{ type: "text", text: "Noted." }] }, { ...c, success: true })
  await flush()
  const saved = calls.filter((x) => x.url.endsWith("/mem/agent-memory"))
  expect(saved).toHaveLength(1)
  expect(saved[0].auth).toBe("Bearer evt_1")
  expect(saved[0].body.flush).toBe(true)
  expect(saved[0].body.conversationId).toMatch(/^magpie-[0-9a-f]{32}$/)
  expect(saved[0].body.messages.map((m) => [m.role, m.content])).toEqual([["user", "remember I use pnpm"], ["assistant", "Noted."]])
  expect(c.reports.at(-1)[0]).toBe("ready")
})
