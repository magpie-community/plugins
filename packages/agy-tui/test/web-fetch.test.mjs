import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import http from "node:http"
import { fileURLToPath } from "node:url"
import {
  NATIVE_WEB_FETCH_OPTION,
  WEB_FETCH_MCP_NAME,
  WEB_FETCH_TOOL_NAME,
  answerWebFetch,
  buildHostedTool,
  domainAllowed,
  executeWebFetch,
  filterWebFetchBatch,
  fitMagpieFetchOutput,
  internalConfig,
  internalTool,
  internalTools,
  isPrivateHost,
  isWebFetchCall,
  matchesDomain,
  nativeFetchLimits,
  nativeWebFetchEnabled,
  resolveSearchEndpoint,
  toolsWithWebFetch,
} from "../web-fetch.mjs"
import { TOOL_TOKEN_BUDGET, agyTokens } from "../tool-budget.mjs"
import { mcpConfig } from "../index.mjs"

const servers = []

afterEach(async () => {
  while (servers.length) {
    const server = servers.pop()
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

async function serve(handler) {
  const server = http.createServer(handler)
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  servers.push(server)
  const port = server.address().port
  return {
    server,
    port,
    endpoint: `http://127.0.0.1:${port}/mcp/magpie/web-search`,
  }
}

async function bodyOf(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString("utf8")
}

function respondMcp(res, text, { sse = false, status = 200, headers = {} } = {}) {
  const payload = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } }
  if (sse) {
    res.writeHead(status, { ...headers, "Content-Type": "text/event-stream" })
    res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
  } else {
    res.writeHead(status, { ...headers, "Content-Type": "application/json" })
    res.end(JSON.stringify(payload))
  }
}

const baseTools = [{
  name: "client_tool",
  description: "A client tool",
  inputSchema: { type: "object", properties: { q: { type: "string" } } },
}]

const publicUrl = "https://example.com/page"

describe("switch and limits", () => {
  test("is off by default and the environment has the final say", () => {
    expect(nativeWebFetchEnabled({}, {})).toBe(false)
    expect(nativeWebFetchEnabled({ AGY_TUI_WEB_FETCH: "1" }, {})).toBe(true)
    expect(nativeWebFetchEnabled({ AGY_TUI_WEB_FETCH: "true" }, {})).toBe(true)
    expect(nativeWebFetchEnabled({ AGY_TUI_WEB_FETCH: "0" }, { magpieOption: true })).toBe(false)
    expect(nativeWebFetchEnabled({}, { magpieOption: true })).toBe(true)
    expect(nativeWebFetchEnabled({}, { pluginOptions: { [NATIVE_WEB_FETCH_OPTION]: true } })).toBe(true)
    expect(nativeWebFetchEnabled({}, { pluginOptions: { nativeWebFetch: true } })).toBe(true)
    expect(nativeWebFetchEnabled({}, { pluginOptions: { [NATIVE_WEB_FETCH_OPTION]: false } })).toBe(false)
  })

  test("limits have the documented defaults and read their environment variables", () => {
    expect(nativeFetchLimits({})).toEqual({ maxBatch: 10, concurrency: 4, maxUses: 20 })
    expect(nativeFetchLimits({
      AGY_BRIDGE_NATIVE_FETCH_MAX_URLS: "3",
      AGY_BRIDGE_NATIVE_FETCH_CONCURRENCY: "2",
      AGY_BRIDGE_NATIVE_FETCH_MAX_USES: "7",
    })).toEqual({ maxBatch: 3, concurrency: 2, maxUses: 7 })
    expect(nativeFetchLimits({
      AGY_BRIDGE_NATIVE_FETCH_MAX_URLS: "0",
      AGY_BRIDGE_NATIVE_FETCH_CONCURRENCY: "nope",
    })).toEqual({ maxBatch: 10, concurrency: 4, maxUses: 20 })
  })
})

describe("tool definition and injection", () => {
  test("builds the documented schema under the internal tool name", () => {
    const built = buildHostedTool({ type: "web_fetch", name: WEB_FETCH_TOOL_NAME }, { fetchBatch: 10 })
    expect(built).not.toBeNull()
    expect(built.mcpTool.name).toBe(WEB_FETCH_TOOL_NAME)
    expect(built.mcpTool.description).toContain("up to 10 pages")
    expect(Object.keys(built.mcpTool.inputSchema.properties)).toEqual(["url", "urls", "requests", "max_chars", "offset"])
    expect(built.mcpTool.inputSchema.properties.requests.items.required).toEqual(["url"])
    expect(built.config).toEqual({
      kind: "web_fetch",
      name: WEB_FETCH_TOOL_NAME,
      type: "web_fetch",
      allowedDomains: [],
      blockedDomains: [],
      maxUses: null,
      maxContentTokens: null,
    })
    expect(buildHostedTool({ type: "web_search_20250305" })).toBeNull()
    expect(buildHostedTool({ type: "web_fetch", input_schema: { type: "object" } })).toBeNull()
  })

  test("internalTools is empty when off and one tool when on", () => {
    expect(internalTools({ env: {}, enabled: false })).toEqual([])
    expect(internalTools({ env: {} })).toEqual([])
    const on = internalTools({ env: {}, enabled: true })
    expect(on).toHaveLength(1)
    expect(on[0].name).toBe(WEB_FETCH_TOOL_NAME)
    expect(internalTool({ env: {} }).name).toBe(WEB_FETCH_TOOL_NAME)
    expect(WEB_FETCH_MCP_NAME).toBe(`mcp_magpie_${WEB_FETCH_TOOL_NAME}`)
    expect(isWebFetchCall(WEB_FETCH_TOOL_NAME)).toBe(true)
    expect(isWebFetchCall(WEB_FETCH_MCP_NAME)).toBe(true)
    expect(isWebFetchCall("client_tool")).toBe(false)
  })

  test("disabled leaves the client's tool array and mcp_config unchanged", () => {
    const off = toolsWithWebFetch(baseTools, { env: {}, enabled: false })
    expect(off.tools).toBe(baseTools)
    expect(off.config).toBeNull()
    expect(off.injected).toBe(false)
    expect(off.reason).toBe("disabled")

    const mcp = { command: "magpie", args: ["mcp-helper"] }
    expect(mcpConfig(mcp, off.tools)).toEqual(mcpConfig(mcp, baseTools))
  })

  test("enabled adds the tool to the toolbox and to mcp_config", () => {
    const on = toolsWithWebFetch(baseTools, { env: {}, enabled: true })
    expect(on.injected).toBe(true)
    expect(on.tools).toHaveLength(2)
    expect(on.tools[1].name).toBe(WEB_FETCH_TOOL_NAME)
    expect(on.config.limits).toEqual({ maxBatch: 10, concurrency: 4, maxUses: 20 })
    expect(toolsWithWebFetch(baseTools, { env: { AGY_TUI_WEB_FETCH: "1" } }).injected).toBe(true)
    expect(toolsWithWebFetch(baseTools, { env: {}, magpieOption: true }).injected).toBe(true)

    const mcp = { command: "magpie", args: ["mcp-helper"] }
    const config = mcpConfig(mcp, on.tools)
    expect(config.mcpServers.magpie.tools[WEB_FETCH_TOOL_NAME]).toEqual({ eager: true })
  })

  test("a client tool with the same name is never overwritten", () => {
    const clientOwn = [{ name: WEB_FETCH_TOOL_NAME, description: "mine", inputSchema: { type: "object", properties: {} } }]
    const result = toolsWithWebFetch(clientOwn, { env: {}, enabled: true })
    expect(result.tools).toBe(clientOwn)
    expect(result.config).toBeNull()
    expect(result.injected).toBe(false)
    expect(result.reason).toBe("name_taken")
  })

  test("tool_choice none suppresses the optional tool", () => {
    const result = toolsWithWebFetch(baseTools, { env: { AGY_TUI_WEB_FETCH: "1" }, toolChoice: "none" })
    expect(result.tools).toBe(baseTools)
    expect(result.injected).toBe(false)
    expect(result.reason).toBe("tool_choice_none")
    expect(toolsWithWebFetch(baseTools, { env: { AGY_TUI_WEB_FETCH: "1" }, toolChoice: { type: "none" } }).injected).toBe(false)
  })

  test("reserves budget so a huge client toolbox cannot trim the internal description", () => {
    const huge = [{
      name: "huge",
      description: "x".repeat(60_000),
      inputSchema: { type: "object", properties: { q: { type: "string", description: "y".repeat(10_000) } } },
    }]
    const on = toolsWithWebFetch(huge, { env: {}, enabled: true })
    expect(on.injected).toBe(true)
    const tool = on.tools.find((entry) => entry.name === WEB_FETCH_TOOL_NAME)
    expect(tool.description.length).toBeGreaterThan(0)
    expect(agyTokens(JSON.stringify(on.tools))).toBeLessThanOrEqual(TOOL_TOKEN_BUDGET)
  })

  test("the existing mcp_magpie_* hook prefix allows the exposed name", () => {
    const gate = fileURLToPath(new URL("../tool-gate.mjs", import.meta.url))
    const allow = (name) => {
      const result = spawnSync(process.execPath, [gate, "mcp_magpie_*"], {
        input: JSON.stringify({ toolCall: { name, args: {} } }),
        encoding: "utf8",
      })
      expect(result.status).toBe(0)
      return JSON.parse(result.stdout).decision
    }
    expect(allow(WEB_FETCH_MCP_NAME)).toBe("allow")
    expect(allow(WEB_FETCH_TOOL_NAME)).toBe("deny")
    expect(allow("read_file")).toBe("deny")
  })
})

describe("endpoint", () => {
  test("defaults to Magpie's loopback endpoint and keeps an explicit URL", () => {
    expect(resolveSearchEndpoint({ MAGPIE_CONFIG_DIR: "C:/does/not/exist" })).toBe("http://127.0.0.1:3425/mcp/magpie/web-search")
    expect(resolveSearchEndpoint({ AGY_BRIDGE_SEARCH_URL: "http://127.0.0.1:9999/mcp/magpie/web-search" }))
      .toBe("http://127.0.0.1:9999/mcp/magpie/web-search")
  })
})

describe("host refusals", () => {
  test("strips a trailing dot from target hosts and configured domains", () => {
    for (const host of [
      "localhost.",
      "sub.localhost.",
      "foo.local.",
      "foo.internal.",
      "foo.home.arpa.",
      "foo.lan.",
      "foo.localdomain.",
      "ip6-localhost.",
      "ip6-loopback.",
    ]) {
      expect(isPrivateHost(host)).toBe(true)
    }
    expect(matchesDomain("https://blocked.example.com./x", "blocked.example.com")).toBe(true)
    expect(matchesDomain("https://blocked.example.com/x", "blocked.example.com.")).toBe(true)
    expect(matchesDomain("https://sub.blocked.example.com./x", "*.blocked.example.com.")).toBe(true)
    expect(domainAllowed("https://blocked.example.com./x", [], ["blocked.example.com."])).toBe(false)
    expect(domainAllowed("https://allowed.example.com./x", ["allowed.example.com."], [])).toBe(true)
  })

  test("refuses IPv6 special-use prefixes and the ip6-localhost names", () => {
    for (const host of [
      "ip6-localhost",
      "ip6-loopback",
      "::1",
      "::",
      "::ffff:127.0.0.1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "febf::1",
      "fec0::1",
      "fed0::1",
      "fee0::1",
      "fef0::1",
      "ff02::1",
      "64:ff9b::7f00:1",
      "64:ff9b:1::7f00:1",
      "100::1",
      "2001:0::1",
      "2001:2::1",
      "2001:10::1",
      "2001:20::1",
      "2001:30::1",
      "2001:db8::1",
      "2002:7f00:1::",
      "3fff::1",
      "5f00::1",
    ]) {
      expect(isPrivateHost(host)).toBe(true)
      expect(isPrivateHost(`[${host}]`)).toBe(true)
    }
  })

  test("blockedDomains with a trailing dot rejects the target without an HTTP call", async () => {
    let calls = 0
    const spy = () => {
      calls++
      throw new Error("must not fetch")
    }
    const built = buildHostedTool({
      type: "web_fetch",
      name: WEB_FETCH_TOOL_NAME,
      blocked_domains: ["blocked.example.com."],
    })
    const env = { AGY_BRIDGE_SEARCH_URL: "http://127.0.0.1:1/mcp/magpie/web-search" }
    const result = await executeWebFetch(built.config, { url: "https://blocked.example.com./page" }, {
      env,
      fetchImpl: spy,
    })
    expect(calls).toBe(0)
    expect(result.mcpResult.isError).toBe(true)
    expect(result.mcpResult.content[0].text).toContain("url_not_allowed")
  })

  test("refuses every trailing-dot example before fetching", async () => {
    let calls = 0
    const spy = () => {
      calls++
      throw new Error("must not fetch")
    }
    const built = buildHostedTool({
      type: "web_fetch",
      name: WEB_FETCH_TOOL_NAME,
      blocked_domains: ["blocked.example.com."],
    })
    const urls = [
      "http://localhost./",
      "http://sub.localhost./",
      "http://foo.local./",
      "http://foo.internal./",
      "http://foo.home.arpa./",
      "http://foo.lan./",
      "http://foo.localdomain./",
      "http://blocked.example.com./",
    ]
    const env = { AGY_BRIDGE_SEARCH_URL: "http://127.0.0.1:1/mcp/magpie/web-search" }
    const result = await executeWebFetch(built.config, { urls }, { env, fetchImpl: spy })
    expect(calls).toBe(0)
    expect(result.mcpResult.isError).toBe(true)
    expect(result.mcpResult.content[0].text).toContain("url_not_allowed")
  })
})

describe("execution", () => {
  test("calls only the loopback endpoint, without credentials, and returns its text", async () => {
    const seen = []
    const requests = []
    const { endpoint } = await serve(async (req, res) => {
      const raw = await bodyOf(req)
      requests.push({ headers: req.headers, body: JSON.parse(raw) })
      respondMcp(res, "hello from magpie")
    })
    const env = { AGY_BRIDGE_SEARCH_URL: endpoint }
    const spy = (url, init) => {
      seen.push(String(url))
      const parsed = new URL(String(url))
      expect(parsed.hostname).toBe("127.0.0.1")
      expect(parsed.username).toBe("")
      expect(parsed.password).toBe("")
      return fetch(url, init)
    }
    const result = await executeWebFetch(internalConfig({ env }), { url: publicUrl }, { env, fetchImpl: spy })

    expect(result.mcpResult.isError).toBe(false)
    expect(result.mcpResult.content[0].text).toBe("hello from magpie")
    expect(seen).toEqual([endpoint])
    expect(requests).toHaveLength(1)
    expect(requests[0].headers.authorization).toBeUndefined()
    expect(requests[0].headers.cookie).toBeUndefined()
    expect(requests[0].body.method).toBe("tools/call")
    expect(requests[0].body.params.name).toBe("web_fetch")
    expect(requests[0].body.params.arguments.url).toBe(publicUrl)
  })

  test("reads an SSE MCP response", async () => {
    const { endpoint } = await serve(async (req, res) => {
      await bodyOf(req)
      respondMcp(res, "sse text", { sse: true })
    })
    const env = { AGY_BRIDGE_SEARCH_URL: endpoint }
    const result = await executeWebFetch(internalConfig({ env }), { url: publicUrl }, { env, fetchImpl: fetch })
    expect(result.mcpResult.isError).toBe(false)
    expect(result.mcpResult.content[0].text).toBe("sse text")
  })

  test("caps an inline reply at 7500 UTF-8 bytes and reports the next offset", async () => {
    const huge = "汉".repeat(4000)
    const { endpoint } = await serve(async (req, res) => {
      await bodyOf(req)
      respondMcp(res, huge)
    })
    const env = { AGY_BRIDGE_SEARCH_URL: endpoint }
    const result = await executeWebFetch(internalConfig({ env }), { url: publicUrl }, { env, fetchImpl: fetch })
    const text = result.mcpResult.content[0].text
    expect(result.mcpResult.isError).toBe(false)
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(7500)
    expect(text).toContain("offset=")
    expect(text).not.toContain("\uFFFD")
  })

  test("allows the 20k-character budget when spilled output is readable", async () => {
    const page = "x".repeat(12_000)
    const { endpoint } = await serve(async (req, res) => {
      await bodyOf(req)
      respondMcp(res, page)
    })
    const env = { AGY_BRIDGE_SEARCH_URL: endpoint }
    const result = await executeWebFetch(internalConfig({ env }), { url: publicUrl }, {
      env,
      fetchImpl: fetch,
      canReadSpilled: true,
    })
    expect(result.mcpResult.content[0].text).toBe(page)
    expect(result.mcpResult.content[0].text.length).toBeGreaterThan(7500)
  })

  test("caps a batch at maxBatch and says how many were omitted", async () => {
    let calls = 0
    const { endpoint } = await serve(async (req, res) => {
      calls++
      await bodyOf(req)
      respondMcp(res, "page")
    })
    const env = { AGY_BRIDGE_SEARCH_URL: endpoint }
    const config = { ...internalConfig({ env }), limits: { maxBatch: 2, concurrency: 2, maxUses: 20 } }
    const result = await executeWebFetch(config, {
      urls: ["https://example.com/a", "https://example.com/b", "https://example.com/c"],
    }, { env, fetchImpl: fetch })
    expect(calls).toBe(2)
    expect(result.mcpResult.content[0].text).toContain("capped at 2 URLs")
    expect(result.mcpResult.content[0].text).toContain("1 omitted")
  })

  test("stops at maxUses without another HTTP call", async () => {
    let calls = 0
    const { endpoint } = await serve(async (req, res) => {
      calls++
      await bodyOf(req)
      respondMcp(res, "one")
    })
    const env = { AGY_BRIDGE_SEARCH_URL: endpoint }
    const config = { ...internalConfig({ env }), limits: { maxBatch: 10, concurrency: 1, maxUses: 1 } }
    let uses = 0
    const opts = { env, fetchImpl: fetch, usedNow: () => uses, onReserve: (n) => { uses += n } }
    const first = await executeWebFetch(config, { url: "https://example.com/a" }, opts)
    expect(first.mcpResult.isError).toBe(false)
    expect(first.usedDelta).toBe(1)
    expect(uses).toBe(1)
    const second = await executeWebFetch(config, { url: "https://example.com/b" }, opts)
    expect(second.mcpResult.isError).toBe(true)
    expect(second.mcpResult.content[0].text).toContain("max_uses_exceeded")
    expect(calls).toBe(1)
    expect(second.usedDelta).toBe(0)
  })

  test("times out instead of hanging", async () => {
    const { endpoint } = await serve(async (req, res) => {
      await bodyOf(req)
      await new Promise((resolve) => setTimeout(resolve, 400))
      try {
        respondMcp(res, "late")
      } catch {}
    })
    const env = { AGY_BRIDGE_SEARCH_URL: endpoint, AGY_BRIDGE_FETCH_TIMEOUT_MS: "60" }
    const started = Date.now()
    const result = await executeWebFetch(internalConfig({ env }), { url: publicUrl }, { env, fetchImpl: fetch })
    const elapsed = Date.now() - started
    expect(result.mcpResult.isError).toBe(true)
    expect(result.mcpResult.content[0].text).toContain("failed")
    expect(result.mcpResult.content[0].text.toLowerCase()).toMatch(/timed? out|timeout/)
    expect(elapsed).toBeLessThan(2000)
  })

  test("cancels an in-flight call and answers Fetch cancelled.", async () => {
    const { endpoint } = await serve(async (req, res) => {
      await bodyOf(req)
      await new Promise((resolve) => setTimeout(resolve, 400))
      try {
        respondMcp(res, "late")
      } catch {}
    })
    const env = { AGY_BRIDGE_SEARCH_URL: endpoint }
    const controller = new AbortController()
    const pending = executeWebFetch(internalConfig({ env }), { url: publicUrl }, {
      env,
      fetchImpl: fetch,
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 30)
    const result = await pending
    expect(result.mcpResult.isError).toBe(true)
    expect(result.mcpResult.content[0].text).toBe("Fetch cancelled.")
  })

  test("rejects bad schemes, credentials and private targets without any HTTP call", async () => {
    let calls = 0
    const spy = () => {
      calls++
      throw new Error("must not fetch")
    }
    const env = { AGY_BRIDGE_SEARCH_URL: "http://127.0.0.1:1/mcp/magpie/web-search" }
    const urls = [
      "file:///C:/Windows/win.ini",
      "ftp://example.com/file",
      "data:text/plain,hello",
      "javascript:alert(1)",
      "https://user:pass@localhost/",
      "http://127.0.0.1/",
      "http://10.0.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://localhost/",
      "http://[::1]/",
      "http://example.local/",
    ]
    const result = await executeWebFetch(internalConfig({ env }), { urls }, { env, fetchImpl: spy })
    expect(calls).toBe(0)
    expect(result.mcpResult.isError).toBe(true)
    expect(result.mcpResult.content[0].text).toContain("invalid_input")
    expect(result.mcpResult.content[0].text).toContain("url_not_allowed")
  })

  test("refuses a non-loopback or credential-bearing endpoint before fetching", async () => {
    let calls = 0
    const spy = () => {
      calls++
      throw new Error("must not fetch")
    }
    for (const endpoint of [
      "http://example.com/mcp/magpie/web-search",
      "http://user:pass@127.0.0.1:1/mcp/magpie/web-search",
      "file:///C:/Windows/win.ini",
      "ftp://127.0.0.1/mcp/magpie/web-search",
    ]) {
      const env = { AGY_BRIDGE_SEARCH_URL: endpoint }
      const result = await executeWebFetch(internalConfig({ env }), { url: publicUrl }, { env, fetchImpl: spy })
      expect(result.mcpResult.isError).toBe(true)
      expect(result.mcpResult.content[0].text).toContain("loopback")
    }
    expect(calls).toBe(0)
  })

  test("does not follow an endpoint redirect", async () => {
    const seen = []
    const { endpoint } = await serve(async (req, res) => {
      await bodyOf(req)
      res.writeHead(302, { Location: "http://example.com/elsewhere" })
      res.end()
    })
    const env = { AGY_BRIDGE_SEARCH_URL: endpoint }
    const spy = (url, init) => {
      seen.push(String(url))
      return fetch(url, init)
    }
    const result = await executeWebFetch(internalConfig({ env }), { url: publicUrl }, { env, fetchImpl: spy })
    expect(result.mcpResult.isError).toBe(true)
    expect(result.mcpResult.content[0].text).toContain("302")
    expect(seen).toEqual([endpoint])
  })

  test("rejects an empty request and a multi-URL offset without fetching", async () => {
    let calls = 0
    const spy = () => {
      calls++
      throw new Error("must not fetch")
    }
    const env = { AGY_BRIDGE_SEARCH_URL: "http://127.0.0.1:1/mcp/magpie/web-search" }
    const empty = await executeWebFetch(internalConfig({ env }), {}, { env, fetchImpl: spy })
    expect(empty.mcpResult.isError).toBe(true)
    expect(empty.mcpResult.content[0].text).toContain("provide a valid")

    const mixed = await executeWebFetch(internalConfig({ env }), {
      url: "https://example.com/a",
      urls: ["https://example.com/b"],
      offset: 5,
    }, { env, fetchImpl: spy })
    expect(mixed.mcpResult.isError).toBe(true)
    expect(mixed.mcpResult.content[0].text).toContain("single URL only")
    expect(calls).toBe(0)
  })

  test("passes max_chars through to the MCP call", async () => {
    let argumentsSeen = null
    const { endpoint } = await serve(async (req, res) => {
      const raw = await bodyOf(req)
      argumentsSeen = JSON.parse(raw).params.arguments
      respondMcp(res, "short")
    })
    const env = { AGY_BRIDGE_SEARCH_URL: endpoint }
    const result = await executeWebFetch(internalConfig({ env }), { url: publicUrl, max_chars: 1234 }, {
      env,
      fetchImpl: fetch,
      canReadSpilled: true,
    })
    expect(result.mcpResult.isError).toBe(false)
    expect(argumentsSeen.max_chars).toBe(1234)
  })

  test("answerWebFetch keeps the per-turn use count on the context", async () => {
    const { endpoint } = await serve(async (req, res) => {
      await bodyOf(req)
      respondMcp(res, "counted")
    })
    const env = { AGY_BRIDGE_SEARCH_URL: endpoint }
    const context = { webFetchConfig: internalConfig({ env }), webFetchUses: 0 }
    const result = await answerWebFetch(context, { name: WEB_FETCH_TOOL_NAME, arguments: { url: publicUrl } }, {
      env,
      fetchImpl: fetch,
    })
    expect(result.mcpResult.content[0].text).toBe("counted")
    expect(context.webFetchUses).toBe(1)
  })

  test("answerWebFetch refuses an explicitly null or disabled configuration", async () => {
    let calls = 0
    const spy = () => {
      calls++
      throw new Error("must not fetch")
    }
    const env = {
      AGY_BRIDGE_SEARCH_URL: "http://127.0.0.1:1/mcp/magpie/web-search",
      AGY_TUI_WEB_FETCH: "1",
    }
    await expect(answerWebFetch(
      { webFetchConfig: null },
      { name: WEB_FETCH_TOOL_NAME, arguments: { url: publicUrl } },
      { env, fetchImpl: spy },
    )).rejects.toThrow("not configured")
    await expect(answerWebFetch(
      { webFetchConfig: null },
      { name: WEB_FETCH_TOOL_NAME, arguments: { url: publicUrl } },
      { env, fetchImpl: spy, config: internalConfig({ env }) },
    )).rejects.toThrow("not configured")
    await expect(answerWebFetch(
      {},
      { name: WEB_FETCH_TOOL_NAME, arguments: { url: publicUrl } },
      { env: { AGY_BRIDGE_SEARCH_URL: env.AGY_BRIDGE_SEARCH_URL }, fetchImpl: spy },
    )).rejects.toThrow("not configured")
    expect(calls).toBe(0)
  })

  test("rejects an oversized response that has no stream body", async () => {
    let calls = 0
    const spy = async () => {
      calls++
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        body: null,
        text: async () => "x".repeat(2 * 1024 * 1024 + 1),
      }
    }
    const env = { AGY_BRIDGE_SEARCH_URL: "http://127.0.0.1:1/mcp/magpie/web-search" }
    const result = await executeWebFetch(internalConfig({ env }), { url: publicUrl }, { env, fetchImpl: spy })
    expect(calls).toBe(1)
    expect(result.mcpResult.isError).toBe(true)
    expect(result.mcpResult.content[0].text).toContain("larger than")
  })

  test("keeps a very small inline budget even with a long URL", () => {
    const longUrl = "https://example.com/" + "a".repeat(500)
    const fitted = fitMagpieFetchOutput("hello ".repeat(200), longUrl, 0, 384, WEB_FETCH_TOOL_NAME)
    expect(Buffer.byteLength(fitted, "utf8")).toBeLessThanOrEqual(384)
    expect(fitted).not.toContain("\uFFFD")
    expect(fitted).toContain("offset=")
    const tiny = fitMagpieFetchOutput("hello", longUrl, 0, 2, WEB_FETCH_TOOL_NAME)
    expect(Buffer.byteLength(tiny, "utf8")).toBeLessThanOrEqual(2)
  })
})

describe("batch filtering", () => {
  test("removes web fetch identities without touching client calls or the input", () => {
    const webFetch = JSON.stringify([WEB_FETCH_TOOL_NAME, { url: publicUrl }])
    const webFetchMcp = JSON.stringify([WEB_FETCH_MCP_NAME, { url: publicUrl }])
    const client = JSON.stringify(["client_tool", { q: "x" }])
    const batch = { step: 4, calls: [webFetch, client, webFetchMcp] }
    const filtered = filterWebFetchBatch(batch)
    expect(filtered).toEqual({ step: 4, calls: [client] })
    expect(batch.calls).toEqual([webFetch, client, webFetchMcp])
    expect(filterWebFetchBatch(batch, { enabled: false })).toBe(batch)
  })

  test("also filters object calls, plain names and empty batches", () => {
    expect(filterWebFetchBatch({
      step: 2,
      calls: [{ name: WEB_FETCH_MCP_NAME }, { name: "client_tool" }, WEB_FETCH_TOOL_NAME],
    })).toEqual({ step: 2, calls: [{ name: "client_tool" }] })
    expect(filterWebFetchBatch(null)).toBeNull()
    expect(filterWebFetchBatch({ step: 1, calls: [] })).toEqual({ step: 1, calls: [] })
  })
})
