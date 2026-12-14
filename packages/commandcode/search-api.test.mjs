// plugins#1836 (boa-z): Command Code's CLI runs its web_search tool through
// Command Code's own service, for every model (DeepSeek V4.1 Flash in
// boa-z's run of the CLI), not through the model's vendor. The plugin
// gives magpie that service as a web search API (its search hook, signed
// in as the provider's account), asked as the CLI asks it: POST
// /alpha/web-search, {query, numResults}, with the CLI's headers
// (command-code 1.72.2 and 1.93.6, createWebSearchTool).
import { afterEach, expect, test } from "bun:test"
import { CommandCodePlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
})

const KEY = "user_test_key"
const account = (extra = {}) => ({ type: "api", key: KEY, metadata: { plan: "Go" }, ...extra })

// hooks is the plugin's hooks; zdr is magpie's ZDR switch
async function hooks({ zdr = false } = {}) {
  const magpie = { option: (p, k) => zdr && p === "commandcode-plan" && k === "zdr" }
  return CommandCodePlugin({ magpie })
}

// answering sets fetch to note each request and answer it with reply
function answering(reply) {
  const asked = []
  globalThis.fetch = async (url, init = {}) => {
    asked.push({ url: String(url), method: init.method, headers: new Headers(init.headers), body: init.body, signal: init.signal })
    return typeof reply === "function" ? reply() : reply
  }
  return asked
}

// ctx is the host's: the account magpie chose (signed in, or none at all)
const ctx = (...a) => {
  const auth = a.length ? a[0] : account()
  return { getAuth: async () => auth, abort: AbortSignal.timeout(5_000) }
}

const RESULTS = {
  results: [
    { title: "DeepSeek V4.1 Flash", url: "https://api-docs.deepseek.com/news/v4.1", snippet: "DeepSeek V4.1 Flash is out." },
    { title: "", url: "https://example.com/a", snippet: "no title" },
    { title: "no url", snippet: "dropped" },
    { title: "Third", url: "https://example.com/b", snippet: "third" },
  ],
}

test("the plugin gives magpie Command Code's search, signed in as the provider", async () => {
  const h = await hooks()
  const s = h.search?.commandcode
  expect(s).toBeDefined()
  expect(s.name).toBe("Command Code")
  expect(s.auth).toBe("commandcode-plan")
  expect(s.auth).toBe(h.auth.provider)
  expect(typeof s.execute).toBe("function")
  expect(s.keysURL).toBeUndefined()
  expect(s.url).toBeUndefined()
})

test("a search is asked as the CLI asks it, and its results are the pages", async () => {
  const asked = answering(Response.json(RESULTS))
  const c = ctx()
  const pages = await (await hooks()).search.commandcode.execute({ query: "  deepseek v4.1 flash  ", count: 5 }, c)
  expect(asked.length).toBe(1)
  const r = asked[0]
  expect(r.url).toBe("https://api.commandcode.ai/alpha/web-search")
  expect(r.url).toBe(_internal.WEB_SEARCH)
  expect(r.method).toBe("POST")
  expect(JSON.parse(r.body)).toEqual({ query: "deepseek v4.1 flash", numResults: 5 })
  expect(r.signal).toBe(c.abort)
  // the CLI's buildCommandAuthHeaders
  expect(r.headers.get("authorization")).toBe(`Bearer ${KEY}`)
  expect(r.headers.get("content-type")).toBe("application/json")
  expect(r.headers.get("user-agent")).toBe("cli")
  expect(r.headers.get("x-command-code-version")).toMatch(/^\d+\.\d+\.\d+$/)
  expect(r.headers.get("x-cli-environment")).toBe("production")
  expect(r.headers.get("x-taste-learning")).toBe("false")
  expect(r.headers.get("x-session-id")).toMatch(/^[0-9a-f-]{36}$/)
  expect(r.headers.get("x-project-slug")).toBeTruthy()
  expect(r.headers.get("x-cmd-zdr")).toBeNull()
  // the Provider API's header isn't the CLI's
  expect(r.headers.get("x-api-key")).toBeNull()
  expect(pages).toEqual([
    { title: "DeepSeek V4.1 Flash", url: "https://api-docs.deepseek.com/news/v4.1", text: "DeepSeek V4.1 Flash is out." },
    { title: "", url: "https://example.com/a", text: "no title" },
    { title: "Third", url: "https://example.com/b", text: "third" },
  ])
})

test("numResults is the CLI's: 1 to 10, 5 when none is asked, and no more pages come back", async () => {
  const asked = answering(() => Response.json(RESULTS))
  const s = (await hooks()).search.commandcode
  await s.execute({ query: "magpie" }, ctx())
  await s.execute({ query: "magpie", count: 40 }, ctx())
  const two = await s.execute({ query: "magpie", count: 2 }, ctx())
  await s.execute({ query: "magpie", count: 3.4 }, ctx())
  expect(asked.map((a) => JSON.parse(a.body).numResults)).toEqual([5, 10, 2, 3])
  expect(two.map((p) => p.url)).toEqual(["https://api-docs.deepseek.com/news/v4.1", "https://example.com/a"])
})

test("under Zero Data Retention the search says so, as the CLI's does", async () => {
  const asked = answering(Response.json({ results: [] }))
  const pages = await (await hooks({ zdr: true })).search.commandcode.execute({ query: "magpie" }, ctx())
  expect(asked[0].headers.get("x-cmd-zdr")).toBe("1")
  expect(pages).toEqual([])
})

test("an answer with no results list finds nothing", async () => {
  answering(Response.json({ formatted: "No results found for: magpie" }))
  expect(await (await hooks()).search.commandcode.execute({ query: "magpie" }, ctx())).toEqual([])
})

test("a refusal throws its status, and a window's Retry-After, so magpie rests the account for search", async () => {
  const s = (await hooks()).search.commandcode
  answering(new Response(JSON.stringify({ error: { type: "RATE_LIMITED", message: "RATE_LIMITED: slow down" } }), { status: 429, headers: { "Retry-After": "30" } }))
  let e = await s.execute({ query: "magpie" }, ctx()).catch((x) => x)
  expect(e.status).toBe(429)
  expect(e.retryAfter).toBe("30")
  expect(e.message).toContain("slow down")

  answering(new Response(JSON.stringify({ error: { message: "PREMIUM_CREDITS_EXHAUSTED: no credits left" } }), { status: 403 }))
  e = await s.execute({ query: "magpie" }, ctx()).catch((x) => x)
  expect(e.status).toBe(402)

  answering(new Response(JSON.stringify({ error: { message: "Invalid 'Authorization' header or token." } }), { status: 401 }))
  e = await s.execute({ query: "magpie" }, ctx()).catch((x) => x)
  expect(e.status).toBe(401)
  expect(e.retryAfter).toBeUndefined()
})

test("nothing is asked for a query the CLI refuses, or with no account", async () => {
  const asked = answering(Response.json(RESULTS))
  const s = (await hooks()).search.commandcode
  for (const query of ["", " a ", undefined]) {
    const e = await s.execute({ query }, ctx()).catch((x) => x)
    expect(e).toBeInstanceOf(Error)
    expect(e.status).toBeUndefined()
  }
  for (const auth of [undefined, { type: "oauth", access: "x" }, { type: "api", key: "" }]) {
    const e = await s.execute({ query: "magpie" }, ctx(auth)).catch((x) => x)
    expect(e.message).toContain("not signed in")
  }
  expect(asked.length).toBe(0)
})
