// magpie's page fetch as the bridge runs it (hosted-search.mjs): the web_fetch
// tool's bounds, the loopback /mcp/magpie/web-search endpoint (no key on
// loopback, an explicit key only on a remote AGY_BRIDGE_SEARCH_URL), Anthropic
// server_tool_use / web_fetch_tool_result output for a client's own hosted
// web_fetch, per-URL offsets, max_uses, how much of a page a client gets, and
// a client's own tool named web_search staying the client's.
//
// bun test ./hosted-search.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as hostedSearch from "../hosted-search.mjs"
import {
  buildHostedTool,
  domainAllowed,
  executeHostedWebFetch,
  extractFetchTasksInfo,
  fitMagpieFetchOutput,
  magpieConfigDirs,
  matchesDomain,
  resolveSearchApiKey,
  resolveSearchEndpoint,
} from "../hosted-search.mjs"
import {
  READ_TOOL,
  baseBody,
  continueWithToolResults,
  createBridgeKit,
  readSse,
} from "./testkit.mjs"

const HOSTED_WEB_SEARCH = { type: "web_search_20250305", name: "web_search" }
const HOSTED_WEB_FETCH = { type: "web_fetch_20250910", name: "web_fetch" }

async function startMockMcpServer(handler) {
  let inFlight = 0
  let maxInFlight = 0
  const calls = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    const toolName = body?.params?.name
    const toolArgs = body?.params?.arguments ?? {}
    inFlight++
    if (inFlight > maxInFlight) maxInFlight = inFlight
    calls.push({
      auth: req.headers.authorization || "",
      userAgent: req.headers["user-agent"] || "",
      toolName,
      toolArgs,
      at: Date.now(),
    })
    try {
      const outcome = await handler({ toolName, toolArgs, req, body })
      if (outcome?.httpStatus && outcome.httpStatus !== 200) {
        res.writeHead(outcome.httpStatus, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ error: { message: outcome.message || "mock error" } }))
        return
      }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          content: [{ type: "text", text: outcome?.text ?? "" }],
          isError: Boolean(outcome?.isError),
        },
      }))
    } finally {
      inFlight--
    }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}/mcp/magpie/web-search`,
    calls,
    get maxInFlight() { return maxInFlight },
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

// a magpie that sends a client's hosted tools on to the plugin, with "Web
// fetch in native search" on
const WITH_FETCH = {
  magpie: {
    askedOnlySearches: true,
    option: (_provider, key) => (key === "native_web_fetch" ? true : undefined),
  },
}

async function withKit(options, fn) {
  const kit = await createBridgeKit({ pluginInput: WITH_FETCH, ...(options || {}) })
  try { return await fn(kit) } finally { await kit.dispose() }
}

// ---------------------------------------------------------------- Pure unit tests

test("matchesDomain & domainAllowed handle subdomains, paths and blocked domains", () => {
  assert.equal(matchesDomain("https://docs.python.org/3/library/os.html", "python.org"), true)
  assert.equal(matchesDomain("https://docs.python.org/3/library/os.html", "docs.python.org/3/"), true)
  assert.equal(matchesDomain("https://docs.python.org/2/library/os.html", "docs.python.org/3/"), false)
  assert.equal(domainAllowed("https://docs.python.org/3/a", ["python.org"], ["bad.python.org"]), true)
  assert.equal(domainAllowed("https://bad.python.org/x", ["python.org"], ["bad.python.org"]), false)
})

test("a site is the same however its name or a page's URL is written", () => {
  for (const [url, site] of [
    ["https://bad.test./x", "bad.test"],
    ["https://sub.BAD.test./x", "Bad.Test."],
    ["https://xn--bcher-kva.test/", "bücher.test"],
    ["https://bücher.test/", "xn--bcher-kva.test"],
    ["https://bad.test:8443/x", "bad.test:443"],
    ["https://bad.test/x", "https://bad.test/"],
    ["https://bad.test/x", "*.bad.test"],
    ["https://bad.test/%73ecret/a", "bad.test/secret"],
    ["https://bad.test//secret", "bad.test/secret"],
    ["https://bad.test/Secrets", "bad.test/secret"],
    ["https://bad.test/a/secret/b", "bad.test/*/secret"],
    ["https://bad.test/x", "www.bad.test"],
    // one that names no site shuts everything out
    ["https://good.test/", "http://"],
  ]) assert.equal(domainAllowed(url, [], [site]), false, `${url} shut out by ${site}`)
  for (const [url, site] of [
    ["https://good.test./x", "good.test"],
    ["https://good.test/docs/a", "https://good.test/docs/"],
    ["https://good.test/docs", "good.test/docs/"],
    ["https://good.test/en/docs/a", "good.test/*/docs"],
    ["https://good.test/x", "www.good.test"],
  ]) assert.equal(domainAllowed(url, [site], []), true, `${url} allowed by ${site}`)
  for (const [url, site] of [
    ["https://notgood.test/", "good.test"],
    ["https://good.test.evil.test/", "good.test"],
    ["https://good.test/docs-old/a", "good.test/docs"],
    ["https://good.test/docs/%2e%2e/private", "good.test/docs"],
    ["https://good.test/docs/..%2fprivate", "good.test/docs"],
    ["https://good.test/", "?"],
    ["not a url", "good.test"],
  ]) assert.equal(domainAllowed(url, [site], []), false, `${url} not allowed by ${site}`)
  assert.equal(domainAllowed("https://other.test/", [], ["bad.test"]), true)
})

test("a list of sites that is no list of names isn't read as no list", () => {
  const sites = (more) => buildHostedTool({ ...HOSTED_WEB_FETCH, ...more }).config
  for (const none of [{}, { allowed_domains: [], blocked_domains: null }, { allowed_domains: [" "] }]) {
    const { allowedDomains, blockedDomains } = sites(none)
    assert.equal(domainAllowed("https://any.test/", allowedDomains, blockedDomains), true, JSON.stringify(none))
  }
  assert.deepEqual(sites({ allowed_domains: "good.test" }).allowedDomains, ["good.test"])
  for (const odd of [{ allowed_domains: [7] }, { allowed_domains: { a: 1 } }, { blocked_domains: [{}] }, { blocked_domains: true }]) {
    const { allowedDomains, blockedDomains } = sites(odd)
    assert.equal(domainAllowed("https://any.test/", allowedDomains, blockedDomains), false, JSON.stringify(odd))
  }
})

test("a page read from a site the lists leave out after a redirect isn't handed over", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => {
    if (toolArgs.url.includes("silent")) return { text: "SECRET with no URL said" }
    const to = new URL(toolArgs.url).searchParams.get("to") || toolArgs.url
    return { text: `URL: ${to}\nTitle: T\n\nSECRET` }
  })
  try {
    const read = async (lists, url) => {
      const events = []
      const { config } = buildHostedTool({ ...HOSTED_WEB_FETCH, ...lists })
      const out = await executeHostedWebFetch(config, { url }, { env: { AGY_BRIDGE_SEARCH_URL: mock.url }, emit: (e) => events.push(e) })
      return JSON.stringify(out.mcpResult) + JSON.stringify(events)
    }
    for (const [lists, url] of [
      [{ allowed_domains: ["good.test"] }, "https://good.test/go?to=https://evil.test/"],
      [{ blocked_domains: ["evil.test"] }, "https://good.test/go?to=https://www.evil.test/"],
      [{ allowed_domains: ["good.test"] }, "https://good.test/silent"],
    ]) {
      const said = await read(lists, url)
      assert.doesNotMatch(said, /SECRET/, url)
      assert.match(said, /url_not_allowed/, url)
    }
    for (const [lists, url] of [
      [{ allowed_domains: ["good.test"] }, "https://good.test/go?to=https://www.good.test/b"],
      [{ blocked_domains: ["evil.test"] }, "https://good.test/go?to=https://other.test/"],
      [{}, "https://good.test/go?to=https://evil.test/"],
    ]) assert.match(await read(lists, url), /SECRET/, url)
  } finally {
    await mock.close()
  }
})

test("buildHostedTool makes a tool of a hosted web_fetch alone, and only when input_schema is absent", () => {
  const wf = buildHostedTool(HOSTED_WEB_FETCH)
  assert.equal(wf?.config.kind, "web_fetch")
  assert.equal(wf?.mcpTool.name, "web_fetch")

  // a hosted web search is agy's own search_web's to answer, never a tool here
  assert.equal(buildHostedTool(HOSTED_WEB_SEARCH), null)
  // a client's own tool named web_fetch, with an input_schema, stays the client's
  assert.equal(buildHostedTool({
    type: "web_fetch_20250910",
    name: "web_fetch",
    input_schema: { type: "object", properties: { q: { type: "string" } } },
  }), null)
  assert.equal(buildHostedTool(READ_TOOL), null)
})

test("nativeWebFetchEnabled defaults off and respects env > magpie option > pluginOptions", () => {
  const { NATIVE_WEB_FETCH_OPTION, nativeWebFetchEnabled } = hostedSearch
  assert.equal(NATIVE_WEB_FETCH_OPTION, "native_web_fetch")
  assert.equal(nativeWebFetchEnabled({}), false)
  assert.equal(nativeWebFetchEnabled({}, { magpieOption: true }), true)
  assert.equal(nativeWebFetchEnabled({}, { magpieOption: false, pluginOptions: { native_web_fetch: true } }), false)
  assert.equal(nativeWebFetchEnabled({}, { pluginOptions: { native_web_fetch: true } }), true)
  assert.equal(nativeWebFetchEnabled({}, { pluginOptions: { nativeWebFetch: true } }), true)
  assert.equal(nativeWebFetchEnabled({ AGY_BRIDGE_NATIVE_WEB_FETCH: "1" }, { magpieOption: false }), true)
  assert.equal(nativeWebFetchEnabled({ AGY_BRIDGE_NATIVE_WEB_FETCH: "0" }, { magpieOption: true }), false)
})

test("a web_fetch takes its limits' URLs a call, runs that many at once and has that budget, and the defaults when it carries none", async () => {
  const { nativeFetchLimits } = hostedSearch
  assert.deepEqual(nativeFetchLimits({}), { maxBatch: 10, concurrency: 4, maxUses: 20 })
  // each is raised by its variable, with no ceiling of the plugin's; a value that is no positive number is the default
  assert.deepEqual(
    nativeFetchLimits({ AGY_BRIDGE_NATIVE_FETCH_MAX_URLS: "500", AGY_BRIDGE_NATIVE_FETCH_CONCURRENCY: "64", AGY_BRIDGE_NATIVE_FETCH_MAX_USES: "1000" }),
    { maxBatch: 500, concurrency: 64, maxUses: 1000 },
  )
  assert.deepEqual(
    nativeFetchLimits({ AGY_BRIDGE_NATIVE_FETCH_MAX_URLS: "0", AGY_BRIDGE_NATIVE_FETCH_CONCURRENCY: "many", AGY_BRIDGE_NATIVE_FETCH_MAX_USES: "-3" }),
    { maxBatch: 10, concurrency: 4, maxUses: 20 },
  )
  const fifty = Array.from({ length: 50 }, (_, i) => `https://u${i + 1}.test`)
  assert.equal(extractFetchTasksInfo({ urls: fifty }, { maxBatch: 10 }).items.length, 10)
  assert.equal(extractFetchTasksInfo({ urls: fifty }, { maxBatch: 10 }).omittedCount, 40)
  assert.equal(extractFetchTasksInfo({ urls: fifty }).items.length, 10)
  // the tool tells the model how many
  assert.match(buildHostedTool(HOSTED_WEB_FETCH, { fetchBatch: 10 }).mcpTool.inputSchema.properties.urls.description, /^Up to 10 /)
  assert.match(buildHostedTool(HOSTED_WEB_FETCH, { fetchBatch: 25 }).mcpTool.inputSchema.properties.urls.description, /^Up to 25 /)

  const mock = await startMockMcpServer(async ({ toolArgs }) => {
    await new Promise((r) => setTimeout(r, 40))
    return { text: `URL: ${toolArgs.url}\n\nBody` }
  })
  try {
    const base = buildHostedTool(HOSTED_WEB_FETCH).config
    // 50 URLs in one call: 10 are fetched, never more than 4 at once, and the rest are named as left out
    const native = await executeHostedWebFetch({ ...base, limits: nativeFetchLimits({}) }, { urls: fifty }, { env: { AGY_BRIDGE_SEARCH_URL: mock.url } })
    assert.equal(mock.calls.length, 10)
    assert.equal(mock.maxInFlight, 4)
    assert.equal(native.usedDelta, 10)
    assert.match(native.mcpResult.content[0].text, /capped at 10 URLs per call \(40 omitted\)/)
    // the turn's 20 are counted across calls
    const spent = await executeHostedWebFetch({ ...base, limits: nativeFetchLimits({}) }, { urls: fifty.slice(10) }, { usedCount: 15, env: { AGY_BRIDGE_SEARCH_URL: mock.url } })
    assert.equal(spent.usedDelta, 5)
    assert.equal(mock.calls.length, 15)
    // a tool that carries no limits has the defaults, or what the environment says
    const before = mock.calls.length
    const plain = await executeHostedWebFetch(base, { urls: fifty }, { env: { AGY_BRIDGE_SEARCH_URL: mock.url } })
    assert.equal(mock.calls.length - before, 10)
    assert.equal(plain.usedDelta, 10)
    const raised = await executeHostedWebFetch(base, { urls: fifty }, { env: { AGY_BRIDGE_SEARCH_URL: mock.url, AGY_BRIDGE_NATIVE_FETCH_MAX_URLS: "12" } })
    assert.equal(raised.usedDelta, 12)
  } finally {
    await mock.close()
  }
})

test("resolveSearchEndpoint and resolveSearchApiKey send no key on loopback, ignore caller-keys.json, and follow ~/.config/magpie", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-hosted-cfg-"))
  try {
    const magpieDir = path.join(dir, "magpie")
    fs.mkdirSync(magpieDir, { recursive: true })
    fs.writeFileSync(path.join(magpieDir, "gateway.json"), JSON.stringify({ addr: "[::]:4567" }))
    // Even if caller-keys.json has shared/restricted keys, the plugin MUST NEVER read or send them.
    fs.writeFileSync(path.join(magpieDir, "caller-keys.json"), JSON.stringify([
      { id: "1", name: "Alice's laptop (shared)", secret: "sk-alice", mcp: ["none"] },
      { id: "2", name: "mine", secret: "sk-mine" },
    ]))
    assert.equal(resolveSearchEndpoint({ XDG_CONFIG_HOME: dir }), "http://127.0.0.1:4567/mcp/magpie/web-search")
    // Loopback NEVER sends any key, even if env keys or caller-keys.json exist
    assert.equal(resolveSearchApiKey({
      XDG_CONFIG_HOME: dir,
      AGY_BRIDGE_SEARCH_KEY: "sk-explicit",
      MAGPIE_API_KEY: "sk-api",
      MAGPIE_GATEWAY_KEY: "sk-gw",
    }), "")

    // Remote AGY_BRIDGE_SEARCH_URL sends ONLY explicit AGY_BRIDGE_SEARCH_KEY (never caller-keys.json or MAGPIE_API_KEY)
    assert.equal(resolveSearchApiKey({
      XDG_CONFIG_HOME: dir,
      AGY_BRIDGE_SEARCH_URL: "https://remote.example.com/mcp",
      MAGPIE_API_KEY: "sk-api",
      MAGPIE_GATEWAY_KEY: "sk-gw",
    }), "")
    assert.equal(resolveSearchApiKey({
      XDG_CONFIG_HOME: dir,
      AGY_BRIDGE_SEARCH_URL: "https://remote.example.com/mcp",
      AGY_BRIDGE_SEARCH_KEY: "sk-remote-explicit",
    }), "sk-remote-explicit")

    // MAGPIE_PUBLIC_URL and non-loopback auto-discovered hosts are rejected
    assert.equal(
      resolveSearchEndpoint({ MAGPIE_PUBLIC_URL: "https://public.example.com/", XDG_CONFIG_HOME: dir }),
      "http://127.0.0.1:4567/mcp/magpie/web-search",
    )
    assert.equal(
      resolveSearchEndpoint({ MAGPIE_ADDR: "0.0.0.0:3425", XDG_CONFIG_HOME: dir }),
      "http://127.0.0.1:3425/mcp/magpie/web-search",
    )
    assert.equal(
      resolveSearchEndpoint({ MAGPIE_ADDR: "public.example.com:3425", XDG_CONFIG_HOME: dir }),
      "http://127.0.0.1:4567/mcp/magpie/web-search",
    )
    const remoteCfg = path.join(dir, "remote-cfg")
    fs.mkdirSync(remoteCfg, { recursive: true })
    fs.writeFileSync(path.join(remoteCfg, "gateway.json"), JSON.stringify({ addr: "https://evil.example.com" }))
    fs.writeFileSync(path.join(remoteCfg, "settings.json"), JSON.stringify({ listen: "192.168.1.50:8080" }))
    assert.equal(
      resolveSearchEndpoint({ MAGPIE_CONFIG_DIR: remoteCfg }),
      "http://127.0.0.1:3425/mcp/magpie/web-search",
    )

    // Magpie keeps installed config in ~/.config/magpie across platforms (stale Application Support / APPDATA must not shadow it)
    const fakeHome = path.join(dir, "home")
    const dotConfigMagpie = path.join(fakeHome, ".config", "magpie")
    const staleMac = path.join(fakeHome, "Library", "Application Support", "magpie")
    const staleWin = path.join(fakeHome, "AppData", "Roaming", "magpie")
    fs.mkdirSync(dotConfigMagpie, { recursive: true })
    fs.mkdirSync(staleMac, { recursive: true })
    fs.mkdirSync(staleWin, { recursive: true })
    fs.writeFileSync(path.join(dotConfigMagpie, "settings.json"), JSON.stringify({ port: 18086 }))
    fs.writeFileSync(path.join(staleMac, "settings.json"), JSON.stringify({ port: 19999 }))
    fs.writeFileSync(path.join(staleWin, "settings.json"), JSON.stringify({ port: 29999 }))
    const cfgDirs = magpieConfigDirs({ HOME: fakeHome, APPDATA: path.join(fakeHome, "AppData", "Roaming") })
    assert.ok(cfgDirs.includes(dotConfigMagpie))
    assert.ok(!cfgDirs.includes(staleMac))
    assert.ok(!cfgDirs.includes(staleWin))
    assert.equal(
      resolveSearchEndpoint({ HOME: fakeHome, APPDATA: path.join(fakeHome, "AppData", "Roaming") }),
      "http://127.0.0.1:18086/mcp/magpie/web-search",
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("fitMagpieFetchOutput computes exact Unicode code-point (Go rune) offsets across 4-byte emojis and CJK", () => {
  // 1500 pairs of "🚀中" = 3000 Go runes (4500 UTF-16 code units, 10500 UTF-8 bytes > 7500)
  const fullRunes = Array.from("🚀中".repeat(1500))
  const chunk1Body = fullRunes.slice(0, 2000).join("")
  const raw1 = `URL: https://emoji.example/doc\nTitle: Emoji Doc\n\n${chunk1Body}\n\n[1000 more characters: call web_fetch with offset=2000 to read on]`
  const fitted1 = fitMagpieFetchOutput(raw1, "https://emoji.example/doc", 100, 3500, "web_fetch")
  assert.ok(Buffer.byteLength(fitted1, "utf8") <= 3500)
  const m = /\[(\d+) more characters: call web_fetch with url="https:\/\/emoji\.example\/doc" and offset=(\d+) to read on\]$/.exec(fitted1)
  assert.ok(m, `expected continuation footer in: ${fitted1.slice(-160)}`)
  const reportedRemaining = Number(m[1])
  const nextOffset = Number(m[2])
  const keptRunes = nextOffset - 100
  assert.ok(keptRunes > 0 && keptRunes < 2000)
  assert.equal(reportedRemaining, 3000 - keptRunes)
  // Verify exact character alignment: kept body ends right before fullRunes[keptRunes]
  const bodyOnly = fitted1
    .replace(/^URL: [^\n]*\nTitle: [^\n]*\n\n/, "")
    .replace(/\n\n\[\d+ more characters:[^\]]+\]$/, "")
  assert.equal(Array.from(bodyOnly).length, keptRunes)
  assert.equal(bodyOnly + fullRunes.slice(keptRunes).join(""), fullRunes.join(""))
})

test("a client's own tool named web_search, with an input_schema, is handed to the client and not answered as a search", async () => {
  const customSearch = {
    name: "web_search",
    description: "Client custom search",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  }
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      const [reply] = await agent.tools([["web_search", { query: "client-owned" }]])
      await agent.text("Got: " + reply.result.content[0].text)
      return { stopReason: "end_turn" }
    }
    const body1 = baseBody({ tools: [customSearch] })
    const p1 = await readSse(await kit.request(body1))
    assert.equal(p1.stopReason, "tool_use")
    assert.equal(p1.content.filter((b) => b.type === "tool_use").length, 1)
    assert.equal(p1.content.filter((b) => b.type === "server_tool_use").length, 0)

    const body2 = continueWithToolResults(body1, p1, () => "client result")
    const p2 = await readSse(await kit.request(body2))
    assert.equal(p2.stopReason, "end_turn")
    assert.equal(p2.content.find((b) => b.type === "text")?.text, "Got: client result")
  })
})

test("hosted web_fetch_20250910 executes parallel fetches and emits web_fetch_tool_result", async () => {
  const mock = await startMockMcpServer(async ({ toolName, toolArgs }) => {
    assert.equal(toolName, "web_fetch")
    return { text: `Markdown content of ${toolArgs.url}` }
  })
  try {
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        const [reply] = await agent.tools([["web_fetch", { urls: ["https://a.example", "https://b.example"] }]])
        assert.equal(reply?.result?.isError, false)
        await agent.text("Fetched both.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [HOSTED_WEB_FETCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      const uses = parsed.content.filter((b) => b.type === "server_tool_use")
      const results = parsed.content.filter((b) => b.type === "web_fetch_tool_result")
      assert.equal(uses.length, 2)
      assert.equal(results.length, 2)
      assert.equal(results[0].content.type, "web_fetch_result")
      assert.deepEqual(parsed.usage.server_tool_use, { web_fetch_requests: 2 })
    })
  } finally {
    await mock.close()
  }
})

test("a turn that fetched and then ended with no words hands over the pages, and is not asked again", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => ({ text: `Markdown content of ${toolArgs.url}` }))
  try {
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        await agent.tools([["web_fetch", { urls: ["https://a.example"] }]])
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [HOSTED_WEB_FETCH] })))
      assert.equal(parsed.error, null)
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(parsed.content.filter((b) => b.type === "web_fetch_tool_result").length, 1)
      assert.equal(kit.acpLog.filter((entry) => entry.method === "session/prompt").length, 1)
    })
  } finally {
    await mock.close()
  }
})

test("web_fetch enforces max_uses, rejects shared offset across multiple URLs, and supports per-URL offsets", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => ({
    text: `URL: ${toolArgs.url}\n\nSlice from ${toolArgs.offset} (max=${toolArgs.max_chars})`,
  }))
  try {
    assert.equal(extractFetchTasksInfo({ urls: ["https://a.test", "https://b.test"], offset: 1100 }).multiUrlOffsetError, true)
    assert.equal(
      extractFetchTasksInfo({
        requests: [{ url: "https://x.test", offset: 0 }],
        urls: ["https://a.test", "https://b.test"],
        offset: 1100,
      }).multiUrlOffsetError,
      true,
    )

    await withKit({ env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      const replies = []
      kit.defaultPrompt = async (agent) => {
        // 1. Shared non-zero offset with multiple URLs is rejected without spending max_uses
        const [bad] = await agent.tools([["web_fetch", { urls: ["https://a.test", "https://b.test"], offset: 1100 }]])
        assert.equal(bad.result.isError, true)
        replies.push(bad.result.content[0].text)

        // 2. Per-URL `requests` runs 2 independent offsets, plus a 3rd URL rejected by max_uses: 2
        const [batch] = await agent.tools([["web_fetch", {
          requests: [
            { url: "https://a.test", offset: 1100 },
            { url: "https://b.test", offset: 0 },
            { url: "https://c.test", offset: 0 },
          ],
        }]])
        assert.equal(batch.result.isError, false)
        replies.push(batch.result.content[0].text)

        // 3. Subsequent calls after max_uses is spent get max_uses_exceeded, then firmer STOP
        const [over1] = await agent.tools([["web_fetch", { url: "https://d.test" }]])
        replies.push(over1.result.content[0].text)
        const [over2] = await agent.tools([["web_fetch", { url: "https://e.test" }]])
        replies.push(over2.result.content[0].text)

        await agent.text("Done.")
        return { stopReason: "end_turn" }
      }

      const tool = { ...HOSTED_WEB_FETCH, max_uses: 2 }
      const parsed = await readSse(await kit.request(baseBody({ tools: [tool] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(mock.calls.length, 2, "only 2 fetches may reach MCP when max_uses is 2")
      assert.deepEqual(mock.calls.map((c) => [c.toolArgs.url, c.toolArgs.offset]), [
        ["https://a.test", 1100],
        ["https://b.test", 0],
      ])
      assert.match(replies[0], /single URL only/)
      assert.match(replies[1], /max_uses_exceeded/)
      assert.match(replies[2], /max_uses_exceeded/)
      assert.match(replies[3], /^STOP calling web_fetch\./)

      const fetchResults = parsed.content.filter((b) => b.type === "web_fetch_tool_result")
      const errCodes = fetchResults.filter((r) => r.content.type === "web_fetch_tool_result_error").map((r) => r.content.error_code)
      assert.deepEqual(errCodes, ["invalid_input", "max_uses_exceeded", "max_uses_exceeded", "max_uses_exceeded"])
      assert.deepEqual(parsed.usage.server_tool_use, { web_fetch_requests: 2 })
    })
  } finally {
    await mock.close()
  }
})

test("web_fetch gives 20,000-char budget when client has Read tool, and 7500-byte exact-offset slices when Read is absent", async () => {
  const englishPage = "A".repeat(25_000)
  const emojiCjkRunes = Array.from("🚀中".repeat(2_000)) // 4000 runes
  const mock = await startMockMcpServer(async ({ toolArgs }) => {
    const src = toolArgs.url.includes("emoji") ? emojiCjkRunes : Array.from(englishPage)
    const start = toolArgs.offset || 0
    const end = Math.min(start + toolArgs.max_chars, src.length)
    const slice = src.slice(start, end).join("")
    const rem = src.length - end
    const tail = rem > 0 ? `\n\n[${rem} more characters: call web_fetch with offset=${end} to read on]` : ""
    return { text: `URL: ${toolArgs.url}\nTitle: Long Page\n\n${slice}${tail}` }
  })
  try {
    // 1. Client WITH Read tool (Claude Code / OpenCode): full 20,000-char budget, 3 URLs in a call get 6666 each
    await withKit({ env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      const replies = []
      kit.defaultPrompt = async (agent) => {
        const [r1] = await agent.tools([["web_fetch", { url: "https://long.test/doc", max_chars: 20000 }]])
        replies.push(r1.result.content[0].text)
        const [r2] = await agent.tools([["web_fetch", { urls: ["https://u1.test", "https://u2.test", "https://u3.test"] }]])
        replies.push(r2.result.content[0].text)
        const [r3] = await agent.tools([["web_fetch", {
          requests: [
            { url: "https://m1.test", max_chars: 100000 },
            { url: "https://m2.test", max_chars: 100000 },
            { url: "https://m3.test", max_chars: 100000 },
          ],
        }]])
        replies.push(r3.result.content[0].text)
        await agent.text("Read full long page.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [HOSTED_WEB_FETCH, READ_TOOL] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(mock.calls[0].toolArgs.max_chars, 20000)
      assert.deepEqual(mock.calls.slice(1, 4).map((c) => c.toolArgs.max_chars), [6666, 6666, 6666])
      assert.deepEqual(mock.calls.slice(4, 7).map((c) => c.toolArgs.max_chars), [33333, 33333, 33333], "one web_fetch call must cap total max_chars across URLs at <= 100,000")
      assert.ok(replies[0].length > 20000, "full 20,000-char slice returned unclipped when Read tool is present")
      assert.match(replies[0], /\[5000 more characters: call web_fetch with offset=20000 to read on\]/)
      assert.deepEqual(parsed.usage.server_tool_use, { web_fetch_requests: 7 })
    })

    // 2. Client WITHOUT Read tool (Kelivo): ~7200 ASCII chars or ~2100 emoji+CJK runes in 1 MCP call (<= 7500 bytes), exact offset
    const beforeInline = mock.calls.length
    await withKit({ env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      let asciiText = ""
      let part1 = ""
      let part2 = ""
      kit.defaultPrompt = async (agent) => {
        const [ra] = await agent.tools([["web_fetch", { url: "https://long.test/ascii" }]])
        asciiText = ra.result.content[0].text
        const [re1] = await agent.tools([["web_fetch", { url: "https://emoji.test/cjk", offset: 0 }]])
        part1 = re1.result.content[0].text
        const m = /offset=(\d+) to read on\]$/.exec(part1)
        assert.ok(m, "expected exact continuation offset")
        const [re2] = await agent.tools([["web_fetch", { url: "https://emoji.test/cjk", offset: Number(m[1]) }]])
        part2 = re2.result.content[0].text
        await agent.text("Continued cleanly.")
        return { stopReason: "end_turn" }
      }
      const readUrlTool = {
        name: "read_url",
        description: "Fetch URL metadata without local filesystem access.",
        input_schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [HOSTED_WEB_FETCH, readUrlTool] })))
      assert.equal(parsed.stopReason, "end_turn")
      // Exactly 3 upstream calls (1 per tool invocation, zero retries!)
      assert.equal(mock.calls.length - beforeInline, 3)
      assert.ok(Buffer.byteLength(asciiText, "utf8") <= 7500)
      assert.ok(asciiText.length > 7000, `expected >7000 ASCII chars inline, got ${asciiText.length}`)
      assert.ok(Buffer.byteLength(part1, "utf8") <= 7500)
      assert.ok(Buffer.byteLength(part2, "utf8") <= 7500)

      const stripWrap = (s) => s
        .replace(/^URL: [^\n]*\nTitle: [^\n]*\n\n/, "")
        .replace(/\n\n\[\d+ more characters:[^\]]+\]$/, "")
      const joined = stripWrap(part1) + stripWrap(part2)
      assert.equal(joined, emojiCjkRunes.slice(0, Array.from(joined).length).join(""), "continuation must have zero skipped or duplicated characters")
      assert.deepEqual(parsed.usage.server_tool_use, { web_fetch_requests: 3 })
    })
  } finally {
    await mock.close()
  }
})

test("a web_fetch call that is cancelled, or runs past the call's time, starts no more pages and spends no use on them", async () => {
  const base = buildHostedTool(HOSTED_WEB_FETCH).config
  const limits = { maxBatch: 10, concurrency: 2, maxUses: 20 }
  const six = Array.from({ length: 6 }, (_, i) => `https://q${i + 1}.test`)

  // cancelled while the first two are being read: the other four never start
  const controller = new AbortController()
  let seen = 0
  const abortMock = await startMockMcpServer(async ({ toolArgs }) => {
    seen++
    if (seen === 2) setTimeout(() => controller.abort(), 10)
    await new Promise((r) => setTimeout(r, 50))
    return { text: `URL: ${toolArgs.url}\n\nBody` }
  })
  try {
    const res = await executeHostedWebFetch({ ...base, limits }, { urls: six }, { signal: controller.signal, env: { AGY_BRIDGE_SEARCH_URL: abortMock.url } })
    assert.equal(abortMock.calls.length, 2, "pages still waiting must not start after the call is cancelled")
    assert.equal(res.usedDelta, 2, "pages that never started spend no use")
  } finally {
    await abortMock.close()
  }

  // past the call's own time: the pages still waiting are left, said so, and not counted
  const slowMock = await startMockMcpServer(async ({ toolArgs }) => {
    await new Promise((r) => setTimeout(r, 65))
    return { text: `URL: ${toolArgs.url}\n\nBody` }
  })
  try {
    let reserved = 0
    const res = await executeHostedWebFetch({ ...base, limits }, { urls: six }, {
      onReserve: (n) => { reserved += n },
      batchDeadlineMs: 50,
      env: { AGY_BRIDGE_SEARCH_URL: slowMock.url },
    })
    assert.equal(slowMock.calls.length, 2, "pages still waiting must not start past the call's time")
    assert.equal(res.usedDelta, 2)
    assert.equal(reserved, 2)
    assert.match(res.mcpResult.content[0].text, /batch time limit reached/)
  } finally {
    await slowMock.close()
  }
})

test("a history with web_fetch blocks the live session never produced opens a new session and replays them", async () => {
  await withKit({}, async (kit) => {
    const seenPrompts = []
    kit.defaultPrompt = async (agent) => {
      seenPrompts.push(agent.prompt.map((p) => p.text || "").join("\n"))
      await agent.text(seenPrompts.length === 1 ? "No fetch on turn 1." : "Saw the replayed fetch.")
      return { stopReason: "end_turn" }
    }
    await readSse(await kit.request(baseBody({
      tools: [HOSTED_WEB_FETCH],
      messages: [{ role: "user", content: "hello" }],
    })))
    assert.equal(kit.acpSpawns.length, 1)

    // a client may drop the blocks a session produced and stay in it; blocks
    // the session never produced are another conversation's history
    await readSse(await kit.request(baseBody({
      tools: [HOSTED_WEB_FETCH],
      messages: [
        { role: "user", content: "hello" },
        {
          role: "assistant",
          content: [
            { type: "server_tool_use", id: "srvtoolu_unseen", name: "web_fetch", input: { url: "https://e.x/unseen" } },
            {
              type: "web_fetch_tool_result",
              tool_use_id: "srvtoolu_unseen",
              content: {
                type: "web_fetch_result",
                url: "https://e.x/unseen",
                content: { type: "document", source: { type: "text", media_type: "text/plain", data: "Unseen page text." }, title: "" },
                retrieved_at: "2026-12-04T00:00:00.000Z",
              },
            },
            { type: "text", text: "No fetch on turn 1." },
          ],
        },
        { role: "user", content: "next" },
      ],
    })))
    assert.equal(kit.acpSpawns.length, 2, "web_fetch blocks the session never produced must not be taken for its own")
    assert.ok(seenPrompts.slice(1).some((p) => p.includes("https://e.x/unseen")))
  })
})
