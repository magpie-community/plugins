// In-bridge concurrent hosted web_search / web_fetch tests:
// verifies parallel execution via magpie's loopback /mcp/magpie/web-search
// (keyless on loopback, explicit key only on remote AGY_BRIDGE_SEARCH_URL),
// Anthropic server_tool_use / web_search_tool_result / web_fetch_tool_result
// SSE & JSON output, >6-round search, switch-gated one-way multi-turn session
// continuity, non-selection as magpie's own searcher, adaptive web_fetch
// budgets + per-URL offsets + max_uses, and non-interception of client tools.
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
  HOSTED_SEARCH_OPTION,
  buildHostedTool,
  domainAllowed,
  executeHostedWebFetch,
  executeHostedWebSearch,
  extractFetchTasksInfo,
  extractSearchQueries,
  fitMagpieFetchOutput,
  formatSearchOutcomesForModel,
  hostedSearchEnabled,
  isSiteOnlyQuery,
  magpieConfigDirs,
  matchesDomain,
  parseMagpieSearchText,
  resolveSearchApiKey,
  resolveSearchEndpoint,
} from "../hosted-search.mjs"
import {
  READ_TOOL,
  baseBody,
  continueWithToolResults,
  createBridgeKit,
  readJson,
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

async function withKit(options, fn) {
  const { defaultOff = false, ...rest } = options || {}
  const env = defaultOff
    ? { ...(rest.env || {}) }
    : { AGY_BRIDGE_HOSTED_SEARCH: "1", ...(rest.env || {}) }
  const kit = await createBridgeKit({ ...rest, env })
  try { return await fn(kit) } finally { await kit.dispose() }
}

// ---------------------------------------------------------------- Pure unit tests

test("parseMagpieSearchText parses em-dash titles, bare URLs and multiline snippets", () => {
  const sample = [
    "1. What’s New In Python 3.13 — Python 3.15.2 documentation — https://docs.python.org/3/whatsnew/3.13.html",
    "Python 3.13 was released on October 7, 2024.",
    "Second line of snippet.",
    "",
    "2. https://example.org/plain",
    "Bare URL snippet.",
  ].join("\r\n")
  const hits = parseMagpieSearchText(sample)
  assert.equal(hits.length, 2)
  assert.equal(hits[0].title, "What’s New In Python 3.13 — Python 3.15.2 documentation")
  assert.equal(hits[0].url, "https://docs.python.org/3/whatsnew/3.13.html")
  assert.match(hits[0].snippet, /October 7, 2024[\s\S]*Second line/)
  assert.equal(hits[1].title, "example.org")
  assert.equal(hits[1].url, "https://example.org/plain")
  assert.equal(hits[1].snippet, "Bare URL snippet.")
  assert.deepEqual(parseMagpieSearchText("No results found."), [])
})

test("extractSearchQueries and extractFetchTasksInfo deduplicate, trim, and enforce hard batch caps (10 and 3) ignoring env overrides", () => {
  assert.deepEqual(
    extractSearchQueries({ queries: ["  Alpha ", "beta", "ALPHA", ""], query: "gamma" }),
    ["Alpha", "beta", "gamma"],
  )
  const prevSearchBatch = process.env.AGY_BRIDGE_SEARCH_MAX_BATCH
  const prevFetchBatch = process.env.AGY_BRIDGE_FETCH_MAX_BATCH
  process.env.AGY_BRIDGE_SEARCH_MAX_BATCH = "50"
  process.env.AGY_BRIDGE_FETCH_MAX_BATCH = "20"
  try {
    const fifteen = Array.from({ length: 15 }, (_, i) => `q-${i + 1}`)
    assert.equal(extractSearchQueries({ queries: fifteen }).length, 10)
    const sixUrls = Array.from({ length: 6 }, (_, i) => `https://example.com/${i + 1}`)
    assert.equal(extractFetchTasksInfo({ urls: sixUrls }).items.length, 3)
  } finally {
    if (prevSearchBatch === undefined) delete process.env.AGY_BRIDGE_SEARCH_MAX_BATCH
    else process.env.AGY_BRIDGE_SEARCH_MAX_BATCH = prevSearchBatch
    if (prevFetchBatch === undefined) delete process.env.AGY_BRIDGE_FETCH_MAX_BATCH
    else process.env.AGY_BRIDGE_FETCH_MAX_BATCH = prevFetchBatch
  }
  assert.deepEqual(extractSearchQueries({}), [])
})

test("matchesDomain & domainAllowed handle subdomains, paths and blocked domains", () => {
  assert.equal(matchesDomain("https://docs.python.org/3/library/os.html", "python.org"), true)
  assert.equal(matchesDomain("https://docs.python.org/3/library/os.html", "docs.python.org/3/"), true)
  assert.equal(matchesDomain("https://docs.python.org/2/library/os.html", "docs.python.org/3/"), false)
  assert.equal(domainAllowed("https://docs.python.org/3/a", ["python.org"], ["bad.python.org"]), true)
  assert.equal(domainAllowed("https://bad.python.org/x", ["python.org"], ["bad.python.org"]), false)
})

test("buildHostedTool matches hosted web_search/web_fetch only when input_schema is absent", () => {
  const ws = buildHostedTool(HOSTED_WEB_SEARCH)
  assert.equal(ws?.config.kind, "web_search")
  assert.equal(ws?.mcpTool.name, "web_search")
  assert.ok(ws?.mcpTool.inputSchema.properties.queries)
  assert.ok(ws?.mcpTool.inputSchema.properties.query)

  const wf = buildHostedTool(HOSTED_WEB_FETCH)
  assert.equal(wf?.config.kind, "web_fetch")
  assert.equal(wf?.mcpTool.name, "web_fetch")

  // Client custom tool named web_search with input_schema MUST NOT be intercepted
  assert.equal(buildHostedTool({
    type: "web_search_20250305",
    name: "web_search",
    input_schema: { type: "object", properties: { q: { type: "string" } } },
  }), null)
  assert.equal(buildHostedTool(READ_TOOL), null)
})

test("hostedSearchEnabled defaults off and respects env > magpie option > pluginOptions", () => {
  assert.equal(hostedSearchEnabled({}), false)
  assert.equal(hostedSearchEnabled({}, { magpieOption: true }), true)
  assert.equal(hostedSearchEnabled({}, { magpieOption: false, pluginOptions: { hosted_search: true } }), false)
  assert.equal(hostedSearchEnabled({}, { pluginOptions: { hosted_search: true } }), true)
  assert.equal(hostedSearchEnabled({}, { pluginOptions: { hostedSearch: true } }), true)
  assert.equal(hostedSearchEnabled({ AGY_BRIDGE_HOSTED_SEARCH: "1" }, { magpieOption: false }), true)
  assert.equal(hostedSearchEnabled({ AGY_BRIDGE_HOSTED_SEARCH: "0" }, { magpieOption: true }), false)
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

test("a web_fetch with native limits takes that many URLs a call, runs that many at once and has that budget; without them it keeps the batched search's 3, 2 and 20", async () => {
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
  assert.equal(extractFetchTasksInfo({ urls: fifty }).items.length, 3)
  // the tool tells the model how many
  assert.match(buildHostedTool(HOSTED_WEB_FETCH, { fetchBatch: 10 }).mcpTool.inputSchema.properties.urls.description, /^Up to 10 /)
  assert.match(buildHostedTool(HOSTED_WEB_FETCH).mcpTool.inputSchema.properties.urls.description, /^Up to 3 /)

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
    // a tool with no limits of its own is the batched search's, as it was
    const before = mock.calls.length
    const batched = await executeHostedWebFetch(base, { urls: fifty }, { env: { AGY_BRIDGE_SEARCH_URL: mock.url } })
    assert.equal(mock.calls.length - before, 3)
    assert.equal(batched.usedDelta, 3)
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

test("formatSearchOutcomesForModel compacts large 8-query batches under agy spill limit while keeping every query", () => {
  const bigSnippet = "Detailed release notes and changelog information. ".repeat(40)
  const outcomes = Array.from({ length: 8 }, (_, i) => {
    const q = `topic-${i + 1}`
    const hits = Array.from({ length: 4 }, (_, h) => ({
      title: `Doc ${i + 1}-${h + 1}`,
      url: `https://example.com/${q}/${h + 1}`,
      snippet: bigSnippet,
    }))
    return { query: q, ok: true, text: bigSnippet.repeat(4), hits }
  })
  const formatted = formatSearchOutcomesForModel(outcomes, 7500)
  assert.ok(Buffer.byteLength(formatted, "utf8") <= 7500)
  for (let i = 1; i <= 8; i++) {
    assert.match(formatted, new RegExp(`=== Search query ${i}: topic-${i} ===`))
    assert.match(formatted, new RegExp(`https://example\\.com/topic-${i}/1`))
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

// ---------------------------------------------------------------- End-to-end bridge tests

test("10-query batch web_search runs at most 2 MCP calls in flight at once and sends no key on loopback", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => {
    await new Promise((r) => setTimeout(r, 35))
    const q = toolArgs.query
    return { text: `1. Result for ${q} — https://example.com/${encodeURIComponent(q)}\nSnippet about ${q}.` }
  })
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-hosted-key-"))
  fs.mkdirSync(path.join(cfgDir, "magpie"), { recursive: true })
  fs.writeFileSync(path.join(cfgDir, "magpie", "caller-keys.json"), JSON.stringify([
    { id: "1", name: "Alice's laptop (shared)", secret: "sk-alice", mcp: ["none"] },
  ]))
  try {
    await withKit({
      env: { AGY_BRIDGE_SEARCH_URL: mock.url, XDG_CONFIG_HOME: cfgDir, MAGPIE_API_KEY: "sk-env" },
    }, async (kit) => {
      const queries = Array.from({ length: 10 }, (_, i) => `topic-${i + 1}`)
      let mcpReply = null
      kit.defaultPrompt = async (agent) => {
        await agent.thought("Let me search all 10 topics in one batch.")
        const [reply] = await agent.tools([["web_search", { queries, count: 3 }]])
        mcpReply = reply
        await agent.text("All 10 topics summarized.")
        return { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 } }
      }

      const parsed = await readSse(await kit.request(baseBody({ tools: [HOSTED_WEB_SEARCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(kit.acpSpawns.length, 1)
      assert.equal(mock.calls.length, 10)
      assert.equal(mock.maxInFlight, 2, `expected at most 2 in-flight MCP calls on a 10-query batch, got maxInFlight=${mock.maxInFlight}`)
      // Loopback MUST NOT send any Authorization header
      assert.ok(mock.calls.every((c) => c.auth === ""), "loopback MCP calls must send no Authorization header")
      assert.ok(mock.calls.every((c) => c.toolArgs.count === 3))
      assert.equal(mcpReply?.result?.isError, false)
      assert.match(mcpReply?.result?.content?.[0]?.text || "", /=== Search query 10: topic-10 ===/)
      assert.deepEqual(parsed.usage.server_tool_use, { web_search_requests: 10 })
    })
  } finally {
    await mock.close()
    fs.rmSync(cfgDir, { recursive: true, force: true })
  }
})

test("more than 6 sequential web_search rounds run in 1 live agy session without cutoff", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => ({
    text: `1. Hit ${toolArgs.query} — https://news.example/${toolArgs.query}\nDetails.`,
  }))
  try {
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        for (let i = 1; i <= 8; i++) {
          const [reply] = await agent.tools([["web_search", { query: `round-${i}` }]])
          assert.equal(reply?.result?.isError, false)
        }
        await agent.text("Completed all 8 rounds.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [HOSTED_WEB_SEARCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(parsed.content.filter((b) => b.type === "server_tool_use").length, 8)
      assert.equal(parsed.content.filter((b) => b.type === "web_search_tool_result").length, 8)
      assert.deepEqual(parsed.usage.server_tool_use, { web_search_requests: 8 })
      assert.equal(kit.acpSpawns.length, 1)
    })
  } finally {
    await mock.close()
  }
})

test("multi-turn conversation keeps live agy session when client strips server blocks the live session already has, and never when switch is off or blocks are unseen", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => ({
    text: `1. Docs — https://docs.example/${toolArgs.query}\nInfo.`,
  }))
  try {
    // 1a. Switch ON (Kelivo-style client that strips server blocks across turns): reuses 1 live session
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      kit.prompts = [
        async (agent) => {
          await agent.tools([["web_search", { query: "q1" }]])
          await agent.text("First answer.")
          return { stopReason: "end_turn" }
        },
        async (agent) => {
          await agent.tools([["web_search", { query: "q2" }]])
          await agent.text("Second answer.")
          return { stopReason: "end_turn" }
        },
        async (agent) => {
          await agent.text("Third answer.")
          return { stopReason: "end_turn" }
        },
      ]
      const body1 = baseBody({ tools: [HOSTED_WEB_SEARCH], messages: [{ role: "user", content: "q1?" }] })
      await readSse(await kit.request(body1))
      assert.equal(kit.acpSpawns.length, 1)

      const body2 = {
        ...body1,
        messages: [
          ...body1.messages,
          { role: "assistant", content: "First answer." },
          { role: "user", content: "follow up?" },
        ],
      }
      const p2 = await readSse(await kit.request(body2))
      assert.equal(p2.content.find((b) => b.type === "text")?.text, "Second answer.")
      assert.equal(kit.acpSpawns.length, 1, "stripped history on turn 2 must reuse live agy session")

      const body3 = {
        ...body1,
        messages: [
          ...body2.messages,
          { role: "assistant", content: "Second answer." },
          { role: "user", content: "one more?" },
        ],
      }
      const p3 = await readSse(await kit.request(body3))
      assert.equal(p3.content.find((b) => b.type === "text")?.text, "Third answer.")
      assert.equal(kit.acpSpawns.length, 1, "stripped history on turn 3 must also reuse live agy session")
    })

    // 1b. Switch ON (client that echoes full server_tool_use + web_search_tool_result blocks): reuses 1 live session
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      kit.prompts = [
        async (agent) => {
          await agent.tools([["web_search", { query: "full-1" }]])
          await agent.text("Full first.")
          return { stopReason: "end_turn" }
        },
        async (agent) => {
          await agent.text("Full second.")
          return { stopReason: "end_turn" }
        },
      ]
      const body1 = baseBody({ tools: [HOSTED_WEB_SEARCH], messages: [{ role: "user", content: "full?" }] })
      const p1 = await readSse(await kit.request(body1))
      assert.equal(kit.acpSpawns.length, 1)
      const p2 = await readSse(await kit.request({
        ...body1,
        messages: [
          ...body1.messages,
          { role: "assistant", content: p1.content },
          { role: "user", content: "next?" },
        ],
      }))
      assert.equal(p2.content.find((b) => b.type === "text")?.text, "Full second.")
      assert.equal(kit.acpSpawns.length, 1, "full echoed server blocks must reuse live agy session")
    })

    // 2. Switch OFF (yetone's blocker #3): turn 1 plain answer; turn 2 history adds external
    //    server_tool_use + web_search_tool_result -> MUST open a new session and replay the search result!
    await withKit({ defaultOff: true }, async (kit) => {
      const seenPrompts = []
      kit.defaultPrompt = async (agent) => {
        seenPrompts.push(agent.prompt.map((p) => p.text || "").join("\n"))
        await agent.text(seenPrompts.length === 1 ? "Plain reply." : "Answered with replayed search.")
        return { stopReason: "end_turn" }
      }
      await readSse(await kit.request(baseBody({ messages: [{ role: "user", content: "hi" }] })))
      assert.equal(kit.acpSpawns.length, 1)

      const turn2 = await readSse(await kit.request(baseBody({
        messages: [
          { role: "user", content: "hi" },
          {
            role: "assistant",
            content: [
              { type: "server_tool_use", id: "srvtoolu_ext1", name: "web_search", input: { query: "ext" } },
              {
                type: "web_search_tool_result",
                tool_use_id: "srvtoolu_ext1",
                content: [{ type: "web_search_result", url: "https://e.x/", title: "EX", encrypted_content: "" }],
              },
              { type: "text", text: "Plain reply." },
            ],
          },
          { role: "user", content: "next" },
        ],
      })))
      assert.equal(turn2.stopReason, "end_turn")
      assert.equal(kit.acpSpawns.length, 2, "switch-off path must open a new session and replay unseen search blocks")
      assert.ok(seenPrompts.slice(1).some((p) => p.includes("https://e.x/")), "replayed prompt must include https://e.x/")
    })

    // 2b. Switch OFF: even if expectedMessages held replayed server blocks, dropping them on the next
    //     turn MUST NOT match via sameHistoryUpToServerTools while the switch is off (matches main).
    await withKit({ defaultOff: true }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        await agent.text("Switch-off reply.")
        return { stopReason: "end_turn" }
      }
      const prevAssistant = [
        { type: "server_tool_use", id: "srvtoolu_prev", name: "web_search", input: { query: "prev" } },
        {
          type: "web_search_tool_result",
          tool_use_id: "srvtoolu_prev",
          content: [{ type: "web_search_result", url: "https://prev.example/", title: "Prev", encrypted_content: "" }],
        },
        { type: "text", text: "Earlier answer." },
      ]
      await readSse(await kit.request(baseBody({
        messages: [
          { role: "user", content: "q0" },
          { role: "assistant", content: prevAssistant },
          { role: "user", content: "q1" },
        ],
      })))
      assert.equal(kit.acpSpawns.length, 1)

      await readSse(await kit.request(baseBody({
        messages: [
          { role: "user", content: "q0" },
          { role: "assistant", content: "Earlier answer." },
          { role: "user", content: "q1" },
          { role: "assistant", content: "Switch-off reply." },
          { role: "user", content: "q2" },
        ],
      })))
      assert.equal(kit.acpSpawns.length, 2, "switch-off path must never apply sameHistoryUpToServerTools")
    })

    // 3. Switch ON with unseen server blocks in client history: MUST ALSO open a new session and replay!
    await withKit({ env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      const seenPrompts = []
      kit.defaultPrompt = async (agent) => {
        seenPrompts.push(agent.prompt.map((p) => p.text || "").join("\n"))
        await agent.text(seenPrompts.length === 1 ? "No search on turn 1." : "Saw replayed search.")
        return { stopReason: "end_turn" }
      }
      await readSse(await kit.request(baseBody({
        tools: [HOSTED_WEB_SEARCH],
        messages: [{ role: "user", content: "hello" }],
      })))
      assert.equal(kit.acpSpawns.length, 1)

      await readSse(await kit.request(baseBody({
        tools: [HOSTED_WEB_SEARCH],
        messages: [
          { role: "user", content: "hello" },
          {
            role: "assistant",
            content: [
              { type: "server_tool_use", id: "srvtoolu_unseen", name: "web_search", input: { query: "unseen" } },
              {
                type: "web_search_tool_result",
                tool_use_id: "srvtoolu_unseen",
                content: [{ type: "web_search_result", url: "https://e.x/unseen", title: "Unseen", encrypted_content: "" }],
              },
              { type: "text", text: "No search on turn 1." },
            ],
          },
          { role: "user", content: "next" },
        ],
      })))
      assert.equal(kit.acpSpawns.length, 2, "even with switch on, unseen server blocks in client history must trigger replay")
      assert.ok(seenPrompts.slice(1).some((p) => p.includes("https://e.x/unseen")))
    })

    // 4. Switch ON with MIXED messages (one assistant message dropped blocks the session saw,
    //    while another assistant message carries unseen server blocks): MUST ALSO open a new session!
    await withKit({ env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      let turnNo = 0
      const seenPrompts = []
      kit.defaultPrompt = async (agent) => {
        turnNo++
        seenPrompts.push(agent.prompt.map((p) => p.text || "").join("\n"))
        if (turnNo === 1) {
          await agent.text("Plain reply 1.")
        } else if (turnNo === 2) {
          await agent.tools([["web_search", { query: "mixed-turn2" }]])
          await agent.text("Searched reply 2.")
        } else {
          await agent.text("Replayed reply 3.")
        }
        return { stopReason: "end_turn" }
      }
      // Turn 1: no search
      await readSse(await kit.request(baseBody({
        tools: [HOSTED_WEB_SEARCH],
        messages: [{ role: "user", content: "q1" }],
      })))
      // Turn 2: reuses session, executes hosted search
      await readSse(await kit.request(baseBody({
        tools: [HOSTED_WEB_SEARCH],
        messages: [
          { role: "user", content: "q1" },
          { role: "assistant", content: [{ type: "text", text: "Plain reply 1." }] },
          { role: "user", content: "q2" },
        ],
      })))
      assert.equal(kit.acpSpawns.length, 1)

      // Turn 3: assistant #1 injects unseen server blocks while assistant #2 drops Turn 2's server blocks
      await readSse(await kit.request(baseBody({
        tools: [HOSTED_WEB_SEARCH],
        messages: [
          { role: "user", content: "q1" },
          {
            role: "assistant",
            content: [
              { type: "server_tool_use", id: "srvtoolu_mixed_unseen", name: "web_search", input: { query: "unseen-mixed" } },
              {
                type: "web_search_tool_result",
                tool_use_id: "srvtoolu_mixed_unseen",
                content: [{ type: "web_search_result", url: "https://e.x/mixed-unseen", title: "Mixed Unseen", encrypted_content: "" }],
              },
              { type: "text", text: "Plain reply 1." },
            ],
          },
          { role: "user", content: "q2" },
          { role: "assistant", content: [{ type: "text", text: "Searched reply 2." }] },
          { role: "user", content: "q3" },
        ],
      })))
      assert.equal(kit.acpSpawns.length, 2, "mixed dropped + unseen server blocks must refuse session reuse and replay")
      assert.ok(seenPrompts.slice(2).some((p) => p.includes("https://e.x/mixed-unseen")))
    })
  } finally {
    await mock.close()
  }
})

test("stream:false JSON response reconstructs server_tool_use.input and usage.server_tool_use", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => ({
    text: `1. Page ${toolArgs.query} — https://site.test/${toolArgs.query}\nBody.`,
  }))
  try {
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        await agent.tools([["web_search", { queries: ["alpha", "beta"] }]])
        await agent.text("Done.")
        return { stopReason: "end_turn" }
      }
      const res = await kit.request(baseBody({ stream: false, tools: [HOSTED_WEB_SEARCH] }))
      const parsed = await readJson(res)
      const uses = parsed.content.filter((b) => b.type === "server_tool_use")
      assert.deepEqual(uses.map((u) => u.input), [{ query: "alpha" }, { query: "beta" }])
      assert.equal(parsed.content.filter((b) => b.type === "web_search_tool_result").length, 2)
      assert.deepEqual(parsed.usage.server_tool_use, { web_search_requests: 2 })
    })
  } finally {
    await mock.close()
  }
})

test("max_uses, domain filters, and partial MCP errors emit proper Anthropic error blocks", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => {
    if (toolArgs.query === "fail-me") return { httpStatus: 429, message: "rate limited" }
    return {
      text: [
        "1. Allowed — https://docs.python.org/3/ok\nGood doc.",
        "2. Disallowed — https://spam.example.com/bad\nNoise.",
      ].join("\n\n"),
    }
  })
  try {
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        const [reply] = await agent.tools([["web_search", { queries: ["ok-q", "fail-me", "over-limit"] }]])
        assert.equal(reply?.result?.isError, false)
        assert.match(reply?.result?.content?.[0]?.text || "", /docs\.python\.org/)
        assert.doesNotMatch(reply?.result?.content?.[0]?.text || "", /spam\.example\.com/)
        await agent.text("Handled partial errors.")
        return { stopReason: "end_turn" }
      }
      const tool = { ...HOSTED_WEB_SEARCH, max_uses: 2, allowed_domains: ["docs.python.org"] }
      const parsed = await readSse(await kit.request(baseBody({ tools: [tool] })))
      const results = parsed.content.filter((b) => b.type === "web_search_tool_result")
      assert.equal(results.length, 3)

      const okRes = results.find((r) => Array.isArray(r.content))
      assert.equal(okRes.content.length, 1)
      assert.equal(okRes.content[0].url, "https://docs.python.org/3/ok")

      const errCodes = results.filter((r) => !Array.isArray(r.content)).map((r) => r.content.error_code).sort()
      assert.deepEqual(errCodes, ["max_uses_exceeded", "too_many_requests"])
      // Only successful searches are billed; both max_uses_exceeded and failed
      // searches (e.g. 429/timeout/5xx) must NOT increment web_search_requests.
      assert.deepEqual(parsed.usage.server_tool_use, { web_search_requests: 1 })
    })
  } finally {
    await mock.close()
  }
})

test("custom client web_search tool with input_schema is NOT intercepted by hosted search", async () => {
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

test("mixed hosted web_search + client Read tool in one turn completes cleanly in 1 session", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => ({
    text: `1. Spec — https://spec.test/${toolArgs.query}\nSpec body.`,
  }))
  try {
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        const [searchReply] = await agent.tools([["web_search", { query: "api-spec" }]])
        assert.equal(searchReply?.result?.isError, false)
        const [readReply] = await agent.tools([["Read", { path: "README.md" }]])
        await agent.text("Combined: " + readReply.result.content[0].text)
        return { stopReason: "end_turn" }
      }
      const body1 = baseBody({ tools: [HOSTED_WEB_SEARCH, READ_TOOL] })
      const p1 = await readSse(await kit.request(body1))
      assert.equal(p1.stopReason, "tool_use")
      assert.equal(p1.content.filter((b) => b.type === "server_tool_use").length, 1)
      assert.equal(p1.content.filter((b) => b.type === "web_search_tool_result").length, 1)
      assert.equal(p1.content.filter((b) => b.type === "tool_use").length, 1)
      assert.deepEqual(p1.usage.server_tool_use, { web_search_requests: 1 })

      // Client sends back Read tool_result (even stripping server blocks!)
      const toolUse = p1.content.find((b) => b.type === "tool_use")
      const body2 = {
        ...body1,
        messages: [
          ...body1.messages,
          { role: "assistant", content: [toolUse] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: toolUse.id, content: "readme contents" }] },
        ],
      }
      const p2 = await readSse(await kit.request(body2))
      assert.equal(p2.stopReason, "end_turn")
      assert.equal(p2.content.find((b) => b.type === "text")?.text, "Combined: readme contents")
      assert.equal(kit.acpSpawns.length, 1)
    })
  } finally {
    await mock.close()
  }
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

test("isSiteOnlyQuery catches boolean/quoted/uppercase site:-only forms while preserving valid site: queries", () => {
  for (const bad of [
    "site:reuters.com",
    "SITE:reuters.com",
    "(site:a.com OR site:b.com)",
    "\"site:a.com\"",
    "site:\"a.com\"",
    "-site:spam.com AND site:docs.org",
    "site:a.com | site:b.com",
    "NOT site:example.com",
    "  ( site:a.com )  ",
  ]) {
    assert.equal(isSiteOnlyQuery(bad), true, `expected site-only rejection for: ${bad}`)
  }
  for (const good of [
    "site:docs.python.org 3.13",
    "site:reuters.com 黄金价格",
    "(site:a.com OR site:b.com) inflation",
    "python or rust",
    "site:sec.gov 10-K",
  ]) {
    assert.equal(isSiteOnlyQuery(good), false, `expected valid query for: ${good}`)
  }
})

test("site:-only queries are rejected before max_uses and Tavily; valid site: queries pass verbatim", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => ({
    text: `1. Official — https://docs.python.org/3/whatsnew/3.13.html\nReleased Oct 2024.`,
  }))
  try {
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        const [reply] = await agent.tools([[
          "web_search",
          { queries: ["(site:a.com OR site:b.com)", "\"SITE:c.com\"", "site:docs.python.org 3.13"] },
        ]])
        assert.equal(reply?.result?.isError, false)
        assert.match(reply?.result?.content?.[0]?.text || "", /only site: filter/)
        await agent.text("Done with valid site search.")
        return { stopReason: "end_turn" }
      }
      const tool = { ...HOSTED_WEB_SEARCH, max_uses: 1 }
      const parsed = await readSse(await kit.request(baseBody({ tools: [tool] })))
      assert.equal(mock.calls.length, 1, "site-only queries must never reach MCP/Tavily")
      assert.equal(mock.calls[0].toolArgs.query, "site:docs.python.org 3.13", "valid site: query must be forwarded verbatim")
      assert.match(mock.calls[0].userAgent, /^agy-cli\//)
      assert.doesNotMatch(mock.calls[0].userAgent, /^magpie-/i)

      const results = parsed.content.filter((b) => b.type === "web_search_tool_result")
      assert.equal(results.length, 3)
      const errors = results.filter((r) => !Array.isArray(r.content)).map((r) => r.content.error_code)
      assert.deepEqual(errors, ["invalid_tool_input", "invalid_tool_input"])
      assert.deepEqual(parsed.usage.server_tool_use, { web_search_requests: 1 })
    })
  } finally {
    await mock.close()
  }
})

test("default maxBatch=10 and default max_uses=20 cap oversized batches, show budget hints, and escalate on 2nd rejection", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => ({
    text: `1. Hit ${toolArgs.query} — https://example.com/${toolArgs.query}\nSummary.`,
  }))
  try {
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      const replies = []
      kit.defaultPrompt = async (agent) => {
        const [r1] = await agent.tools([["web_search", { queries: Array.from({ length: 15 }, (_, i) => `q${i + 1}`) }]])
        replies.push(r1.result.content[0].text)
        const [r2] = await agent.tools([["web_search", { queries: Array.from({ length: 7 }, (_, i) => `b${i + 1}`) }]])
        replies.push(r2.result.content[0].text)
        const [r3] = await agent.tools([["web_search", { queries: Array.from({ length: 5 }, (_, i) => `c${i + 1}`) }]])
        replies.push(r3.result.content[0].text)
        const [r4] = await agent.tools([["web_search", { query: "extra-1" }]])
        replies.push(r4.result.content[0].text)
        const [r5] = await agent.tools([["web_search", { query: "extra-2" }]])
        replies.push(r5.result.content[0].text)
        await agent.text("Final answer after hitting default 20 cap.")
        return { stopReason: "end_turn" }
      }

      const parsed = await readSse(await kit.request(baseBody({ tools: [HOSTED_WEB_SEARCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(mock.calls.length, 20)
      assert.deepEqual(parsed.usage.server_tool_use, { web_search_requests: 20 })
      assert.match(replies[0], /capped at 10 queries per call \(5 omitted\)/)
      assert.match(replies[1], /\[Search budget: 3 searches remaining for this turn\.\]/)
      assert.match(replies[2], /\[Search budget: 0 searches remaining for this turn\./)
      assert.match(replies[3], /max_uses_exceeded/)
      assert.match(replies[4], /^STOP calling web_search\./)
    })
  } finally {
    await mock.close()
  }
})

test("hosted web_search clears deniedSinceCall so an empty ending uses normal retry, not tool-off prompt", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => ({
    text: `1. Hit — https://example.com/${toolArgs.query}\nBody.`,
  }))
  try {
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      const seenPrompts = []
      kit.prompts = [
        async (agent) => {
          seenPrompts.push(agent.prompt[0]?.text || "")
          await agent.requestPermission({ toolCallId: "native-1", title: "run_command" })
          await agent.tools([["web_search", { query: "status" }]])
          await agent.thought("thinking without final text")
          return { stopReason: "end_turn" }
        },
        async (agent) => {
          seenPrompts.push(agent.prompt[0]?.text || "")
          await agent.text("Recovered answer.")
          return { stopReason: "end_turn" }
        },
      ]
      const parsed = await readSse(await kit.request(baseBody({ tools: [HOSTED_WEB_SEARCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(parsed.content.find((b) => b.type === "text")?.text, "Recovered answer.")
      assert.equal(seenPrompts.length, 2)
      assert.doesNotMatch(seenPrompts[1], /built-in tool|turned off/i)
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
    // 1. Client WITH Read tool (Claude Code / OpenCode): full 20,000-char budget, 3-URL batch gets 6666 each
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

test("agy-cli never marks models as Magpie searchers (no searchTool/searches), latches config switch, and refuses x-magpie-caller-agent: agy-cli loop", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => ({
    text: `1. Toggle Hit — https://example.com/${encodeURIComponent(toolArgs.query)}\nResult.`,
  }))
  try {
    let enabled = true
    const pluginInput = {
      magpie: {
        option: (provider, key) => (provider === "agy-cli" && key === HOSTED_SEARCH_OPTION ? enabled : undefined),
      },
    }
    await withKit({ defaultOff: true, pluginInput, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      const cfg = { provider: {} }
      await kit.plugin.config(cfg)
      assert.equal(cfg.provider["agy-cli"].searches, true)

      // Models MUST NEVER carry searchTool or searches (which would make Magpie pick agy-cli as its own searcher and recurse)
      const models = await kit.models()
      assert.ok(Object.keys(models).length > 0)
      for (const m of Object.values(models)) {
        assert.equal(m.searchTool, undefined, `model ${m.id} must not set searchTool`)
        assert.equal(m.searches, undefined, `model ${m.id} must not set searches`)
      }

      // Refuses recursive loopback hop where Magpie sets user-agent: magpie/<ver> and x-magpie-caller-agent: agy-cli
      const spawnsAfterModels = kit.acpSpawns.length
      const loopRes = await kit.request(baseBody({ tools: [HOSTED_WEB_SEARCH] }), {
        headers: {
          "user-agent": "magpie/0.1.5392",
          "x-magpie-caller-agent": "agy-cli",
        },
      })
      assert.equal(loopRes.status, 400)
      const loopErr = await loopRes.json()
      assert.doesNotMatch(loopErr?.error?.message || "", /agy-cli:agy/)
      assert.equal(kit.acpSpawns.length, spawnsAfterModels)

      // Flipping UI switch off mid-run keeps the load-time latched `true` until restart so active pass-through never breaks
      enabled = false
      kit.defaultPrompt = async (agent) => {
        const [reply] = await agent.tools([["web_search", { query: "latched-on" }]])
        assert.equal(reply.result.isError, false)
        await agent.text("Answered while latched.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [HOSTED_WEB_SEARCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(mock.calls.length, 1)

      // Explicit AGY_BRIDGE_HOSTED_SEARCH=0 still forces off even when latched ON
      kit.env.AGY_BRIDGE_HOSTED_SEARCH = "0"
      kit.defaultPrompt = async (agent) => {
        await agent.tools([["web_search", { query: "forced-off" }]])
        return { stopReason: "end_turn" }
      }
      const forcedOff = await readSse(await kit.request(baseBody({ tools: [HOSTED_WEB_SEARCH] })))
      assert.equal(forcedOff.stopReason, "tool_use")
      assert.equal(mock.calls.length, 1)
    })
  } finally {
    await mock.close()
  }
})

test("multi-turn session stays live when both image-slim placeholder and stripped server_tool blocks occur together", async () => {
  const mock = await startMockMcpServer(async ({ toolArgs }) => ({
    text: `1. Result — https://example.com/${encodeURIComponent(toolArgs.query)}\nSnippet.`,
  }))
  const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRX0AAAAASUVORK5CYII="
  try {
    await withKit({ promptImages: true, env: { AGY_BRIDGE_SEARCH_URL: mock.url } }, async (kit) => {
      let promptIdx = 0
      kit.defaultPrompt = async (agent) => {
        promptIdx++
        if (promptIdx === 1) {
          await agent.text("Ready for your screenshot.")
          return { stopReason: "end_turn" }
        }
        if (promptIdx === 2) {
          await agent.tools([["web_search", { query: "screenshot-topic" }]])
          await agent.text("Turn 2 answer with image and search.")
          return { stopReason: "end_turn" }
        }
        await agent.text("Turn 3 reused live session.")
        return { stopReason: "end_turn" }
      }

      await readSse(await kit.request(baseBody({
        tools: [HOSTED_WEB_SEARCH],
        messages: [{ role: "user", content: "Start investigation" }],
      })))
      assert.equal(kit.acpSpawns.length, 1)

      await readSse(await kit.request(baseBody({
        tools: [HOSTED_WEB_SEARCH],
        messages: [
          { role: "user", content: "Start investigation" },
          { role: "assistant", content: [{ type: "text", text: "Ready for your screenshot." }] },
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: "image/png", data: TINY_PNG_B64 } },
              { type: "text", text: "What is in this screenshot?" },
            ],
          },
        ],
      })))
      assert.equal(kit.acpSpawns.length, 1)

      const turn3 = await readSse(await kit.request(baseBody({
        tools: [HOSTED_WEB_SEARCH],
        messages: [
          { role: "user", content: "Start investigation" },
          { role: "assistant", content: [{ type: "text", text: "Ready for your screenshot." }] },
          {
            role: "user",
            content: [
              { type: "text", text: "[An earlier image was omitted here to keep this request within the model's image limit.]" },
              { type: "text", text: "What is in this screenshot?" },
            ],
          },
          { role: "assistant", content: [{ type: "text", text: "Turn 2 answer with image and search." }] },
          { role: "user", content: "Tell me more." },
        ],
      })))
      assert.equal(turn3.stopReason, "end_turn")
      assert.equal(kit.acpSpawns.length, 1, "must reuse live session when both image-slim and stripped search blocks occur")
      assert.equal(turn3.content.find((b) => b.type === "text")?.text, "Turn 3 reused live session.")
    })
  } finally {
    await mock.close()
  }
})

test("batch concurrency is per-call (<=2 each, not global), starts per-task timeouts on execution, stops on abort/batch-deadline without billing unstarted items, and clamps default max_uses <= 20", async () => {
  const wsConfig = buildHostedTool(HOSTED_WEB_SEARCH).config
  const wfConfig = buildHostedTool(HOSTED_WEB_FETCH).config

  // 1. web_fetch 3-URL batch runs at most 2 in flight at once; two concurrent sessions do NOT block each other (maxInFlight === 4 across 2 sessions, <= 2 per session)
  const fetchMock = await startMockMcpServer(async ({ toolArgs }) => {
    await new Promise((r) => setTimeout(r, 40))
    return { text: `URL: ${toolArgs.url}\n\nBody` }
  })
  try {
    const fRes = await executeHostedWebFetch(
      wfConfig,
      { urls: ["https://u1.test", "https://u2.test", "https://u3.test"] },
      { env: { AGY_BRIDGE_SEARCH_URL: fetchMock.url } },
    )
    assert.equal(fRes.mcpResult.isError, false)
    assert.equal(fetchMock.calls.length, 3)
    assert.equal(fetchMock.maxInFlight, 2, "3-URL web_fetch batch must cap in-flight MCP calls at 2")
  } finally {
    await fetchMock.close()
  }

  const dualMock = await startMockMcpServer(async ({ toolArgs }) => {
    await new Promise((r) => setTimeout(r, 50))
    return { text: `1. Hit — https://example.com/${toolArgs.query}\nSnippet.` }
  })
  try {
    const [b1, b2] = await Promise.all([
      executeHostedWebSearch(wsConfig, { queries: ["s1-a", "s1-b", "s1-c", "s1-d"] }, { env: { AGY_BRIDGE_SEARCH_URL: dualMock.url } }),
      executeHostedWebSearch(wsConfig, { queries: ["s2-a", "s2-b", "s2-c", "s2-d"] }, { env: { AGY_BRIDGE_SEARCH_URL: dualMock.url } }),
    ])
    assert.equal(b1.mcpResult.isError, false)
    assert.equal(b2.mcpResult.isError, false)
    assert.equal(dualMock.maxInFlight, 4, "two separate sessions may each run 2 in flight (4 total) without global queueing")
  } finally {
    await dualMock.close()
  }

  // 2. Per-task timeout starts when a task begins (4 queries x 45ms across 2 waves = ~90ms > 70ms per-call timeout, all 4 succeed)
  const waveMock = await startMockMcpServer(async ({ toolArgs }) => {
    await new Promise((r) => setTimeout(r, 45))
    return { text: `1. Wave — https://example.com/${toolArgs.query}\nOk.` }
  })
  try {
    const wRes = await executeHostedWebSearch(
      wsConfig,
      { queries: ["w1", "w2", "w3", "w4"] },
      { env: { AGY_BRIDGE_SEARCH_URL: waveMock.url, AGY_BRIDGE_SEARCH_TIMEOUT_MS: "75" } },
    )
    assert.equal(wRes.mcpResult.isError, false)
    assert.equal(wRes.usedDelta, 4)
    assert.doesNotMatch(wRes.mcpResult.content[0].text, /failed/)
  } finally {
    await waveMock.close()
  }

  // 3. Cancellation (AbortController) prevents queued Wave 2+ items from starting or charging max_uses
  const abortController = new AbortController()
  let seenBeforeAbort = 0
  const abortMock = await startMockMcpServer(async () => {
    seenBeforeAbort++
    if (seenBeforeAbort === 2) setTimeout(() => abortController.abort(), 10)
    await new Promise((r) => setTimeout(r, 50))
    return { text: "1. Hit — https://example.com/x\nOk." }
  })
  try {
    const aRes = await executeHostedWebSearch(
      wsConfig,
      { queries: ["a1", "a2", "a3", "a4", "a5", "a6"] },
      { signal: abortController.signal, env: { AGY_BRIDGE_SEARCH_URL: abortMock.url } },
    )
    assert.equal(abortMock.calls.length, 2, "queued queries must not start after abort")
    assert.equal(aRes.usedDelta, 2, "unstarted cancelled queries must not spend max_uses")
  } finally {
    await abortMock.close()
  }

  // 4. Batch wall-clock deadline stops remaining queued items and does NOT bill them against max_uses
  const deadlineMock = await startMockMcpServer(async ({ toolArgs }) => {
    await new Promise((r) => setTimeout(r, 65))
    return { text: `1. Hit — https://example.com/${toolArgs.query}\nOk.` }
  })
  try {
    let reservedCount = 0
    const dRes = await executeHostedWebSearch(
      wsConfig,
      { queries: ["d1", "d2", "d3", "d4", "d5", "d6"] },
      {
        onReserve: (n) => { reservedCount += n },
        batchDeadlineMs: 50,
        env: { AGY_BRIDGE_SEARCH_URL: deadlineMock.url },
      },
    )
    assert.equal(deadlineMock.calls.length, 2, "waves after batch deadline must not start")
    assert.equal(dRes.usedDelta, 2, "unstarted items past batch deadline must not spend max_uses")
    assert.equal(reservedCount, 2)
    assert.match(dRes.mcpResult.content[0].text, /batch time limit reached/)
  } finally {
    await deadlineMock.close()
  }

  // 5. AGY_BRIDGE_SEARCH_DEFAULT_MAX_USES can lower within 1..20, but NEVER raise past 20
  const capMock = await startMockMcpServer(async ({ toolArgs }) => ({
    text: `1. Hit — https://example.com/${toolArgs.query}\nOk.`,
  }))
  try {
    const lowered = await executeHostedWebSearch(
      wsConfig,
      { queries: ["c1", "c2", "c3", "c4", "c5"] },
      { env: { AGY_BRIDGE_SEARCH_URL: capMock.url, AGY_BRIDGE_SEARCH_DEFAULT_MAX_USES: "3" } },
    )
    assert.equal(lowered.usedDelta, 3, "AGY_BRIDGE_SEARCH_DEFAULT_MAX_USES=3 lowers default cap to 3")

    const clamped = await executeHostedWebSearch(
      wsConfig,
      { queries: ["m1", "m2", "m3"] },
      { usedCount: 19, env: { AGY_BRIDGE_SEARCH_URL: capMock.url, AGY_BRIDGE_SEARCH_DEFAULT_MAX_USES: "200" } },
    )
    assert.equal(clamped.usedDelta, 1, "AGY_BRIDGE_SEARCH_DEFAULT_MAX_USES=200 must clamp at 20 (only 1 left at usedCount=19)")
  } finally {
    await capMock.close()
  }
})
