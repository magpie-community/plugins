// A client's own web search (web_search_20250305) answered with agy's own
// search_web, as agy itself searches (tmr11235 on X: agy-cli's Gemini had
// magpie search for it). The session lets search_web through its tool gate
// only when the client offered the search, and the client is given the
// server_tool_use and web_search_tool_result blocks Anthropic's API answers
// that tool with, the pages read from the step output agy keeps.
// search-web-output.txt is a real agy 1.5.17 step output, as it was written.
//
// bun test ./native-search.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { READ_TOOL, baseBody, createBridgeKit, readJson, readSse } from "./testkit.mjs"

const OUTPUT = fs.readFileSync(new URL("./search-web-output.txt", import.meta.url), "utf8")
const WEB_SEARCH = { type: "web_search_20250305", name: "web_search", max_uses: 8 }
const WEB_FETCH = { type: "web_fetch_20250910", name: "web_fetch" }
const ASKED_ONLY = { magpie: { askedOnlySearches: true } }
// a magpie that also has the plugin's "Web fetch in native search" switched on
const ASKED_WITH_FETCH = {
  magpie: {
    askedOnlySearches: true,
    option: (_provider, key) => (key === "native_web_fetch" ? true : undefined),
  },
}

// magpie's web search MCP server, as far as web_fetch goes: it records each
// call and how many ran at once
async function startMockFetchServer(handler) {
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
    calls.push({ toolName, toolArgs })
    try {
      const out = await handler({ toolName, toolArgs })
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        id: body?.id ?? 1,
        result: { content: [{ type: "text", text: out.text ?? "" }], ...(out.isError ? { isError: true } : {}) },
      }))
    } finally {
      inFlight--
    }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp/magpie/web-search`,
    calls,
    get maxInFlight() { return maxInFlight },
    reset() { calls.length = 0; maxInFlight = 0 },
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function withKit(fn, options = {}) {
  const kit = await createBridgeKit(options)
  try { return await fn(kit) } finally { await kit.dispose() }
}

// where the agy a spawn ran keeps a session's steps
function stepsOf(spawn, sessionId) {
  const i = spawn.args.indexOf("--gemini-dir")
  const base = i >= 0 ? path.join(spawn.args[i + 1], "antigravity-cli") : path.join(spawn.env.HOME, ".gemini", "antigravity-cli")
  return path.join(base, "brain", sessionId, ".system_generated", "steps")
}

// agy's model searches with search_web, then answers: the call, its output
// on disk, the call done, the answer
function searchesThenAnswers(kit, seen = {}) {
  kit.defaultPrompt = async (agent) => {
    const spawn = kit.acpSpawns.at(-1)
    seen.agent = fs.readFileSync(path.join(spawn.cwd, "AGENTS.md"), "utf8")
    seen.hooks = JSON.parse(fs.readFileSync(path.join(spawn.cwd, ".agents", "hooks.json"), "utf8"))
    await agent.text("Let me look.")
    agent.update({ sessionUpdate: "tool_call", toolCallId: "s1", name: "search_web", title: "search_web", rawInput: { query: "opencode plugin hooks" }, status: "in_progress", kind: "search" })
    const dir = path.join(stepsOf(spawn, agent.sessionId), "3")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "output.txt"), OUTPUT)
    agent.update({ sessionUpdate: "tool_call_update", toolCallId: "s1", status: "completed" })
    await agent.text("OpenCode plugins hook into events.")
    return { stopReason: "end_turn" }
  }
  return seen
}

function gate(seen) {
  return seen.hooks["tool-gate"].PreToolUse[0].hooks[0].command
}

test("the provider says it searches only to a magpie that never picks it to search by itself", async () => {
  await withKit(async (kit) => {
    const cfg = { provider: {} }
    await kit.plugin.config(cfg)
    assert.equal(cfg.provider["agy-cli"].searches, true)
    for (const m of Object.values(await kit.models())) assert.equal(m.searchTool, undefined)
  }, { pluginInput: ASKED_ONLY })
  // a magpie before askedOnlySearches would pick agy-cli to search for any
  // model by itself
  await withKit(async (kit) => {
    const cfg = { provider: {} }
    await kit.plugin.config(cfg)
    assert.equal(cfg.provider["agy-cli"].searches, undefined)
  }, { pluginInput: { magpie: {} } })
  await withKit(async (kit) => {
    const cfg = { provider: {} }
    await kit.plugin.config(cfg)
    assert.equal(cfg.provider["agy-cli"].searches, undefined)
  }, { pluginInput: ASKED_ONLY, env: { AGY_BRIDGE_NATIVE_SEARCH: "0" } })
})

for (const stream of [true, false]) {
  test(`a client's web search is agy's search_web, answered as web_search blocks (${stream ? "stream" : "json"})`, async () => {
    await withKit(async (kit) => {
      const seen = searchesThenAnswers(kit)
      const response = await kit.request(baseBody({ stream, tools: [READ_TOOL, WEB_SEARCH], messages: [{ role: "user", content: "what hooks do opencode plugins have?" }] }))
      const parsed = stream ? await readSse(response) : await readJson(response)
      assert.equal(parsed.stopReason, "end_turn")
      // search_web is let through the gate and named in the instructions;
      // the session's other agy tools stay off
      assert.match(gate(seen), /'search_web'/)
      assert.doesNotMatch(gate(seen), /'run_command'|'view_file'/)
      assert.match(seen.agent, /but for search_web/)
      assert.match(seen.agent, /due to a server restart is about Antigravity's own process only/)
      // the blocks in the order agy said them
      assert.deepEqual(parsed.content.map((b) => b.type), ["text", "server_tool_use", "web_search_tool_result", "text"])
      const [, use, result, answer] = parsed.content
      assert.equal(use.name, "web_search")
      assert.deepEqual(use.input, { query: "opencode plugin hooks" })
      assert.equal(result.tool_use_id, use.id)
      assert.match(use.id, /^srvtoolu_/)
      assert.deepEqual(result.content.map((p) => p.title), ["boot.dev", "symposium.dev", "open-code.ai", "sulat.com", "jsdelivr.com", "opencode-tutorial.com"])
      for (const p of result.content) {
        assert.equal(p.type, "web_search_result")
        assert.match(p.url, /^https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\//)
      }
      assert.equal(answer.text, "OpenCode plugins hook into events.")
      assert.equal(parsed.usage.server_tool_use?.web_search_requests, 1)
    }, { pluginInput: ASKED_ONLY })
  })
}

test("a request that offers no web search keeps search_web off", async () => {
  await withKit(async (kit) => {
    const seen = {}
    kit.defaultPrompt = async (agent) => {
      const spawn = kit.acpSpawns.at(-1)
      seen.agent = fs.readFileSync(path.join(spawn.cwd, "AGENTS.md"), "utf8")
      seen.hooks = JSON.parse(fs.readFileSync(path.join(spawn.cwd, ".agents", "hooks.json"), "utf8"))
      await agent.text("Hi.")
      return { stopReason: "end_turn" }
    }
    await readSse(await kit.request(baseBody({ tools: [READ_TOOL] })))
    assert.doesNotMatch(gate(seen), /search_web/)
    assert.match(seen.agent, /search_web, invoke_subagent and the rest\) are turned off/)
  }, { pluginInput: ASKED_ONLY })
})

// plugins#3224: search_web searches the whole web, so a search the client
// holds to some sites is left out, with the page reading that goes with one
for (const [name, more] of [
  ["allowed_domains", { tools: [READ_TOOL, { ...WEB_SEARCH, allowed_domains: ["docs.example.com"] }] }],
  ["blocked_domains", { tools: [{ ...WEB_SEARCH, blocked_domains: ["example.com"] }, READ_TOOL] }],
  ["one name, no list", { tools: [READ_TOOL, { ...WEB_SEARCH, allowed_domains: "docs.example.com" }] }],
  ["tool_choice naming it", { tools: [READ_TOOL, { ...WEB_SEARCH, allowed_domains: ["docs.example.com"] }], tool_choice: { type: "tool", name: "web_search" } }],
]) {
  test(`a web search held to sites (${name}) keeps search_web off`, async () => {
    await withKit(async (kit) => {
      const seen = {}
      kit.defaultPrompt = async (agent) => {
        const spawn = kit.acpSpawns.at(-1)
        seen.hooks = JSON.parse(fs.readFileSync(path.join(spawn.cwd, ".agents", "hooks.json"), "utf8"))
        await agent.text("Hi.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody(more)))
      assert.equal(parsed.stopReason, "end_turn")
      assert.doesNotMatch(gate(seen), /search_web/)
    }, { pluginInput: ASKED_ONLY })
  })
}

test("empty lists of sites hold a web search to nothing", async () => {
  await withKit(async (kit) => {
    searchesThenAnswers(kit)
    const parsed = await readSse(await kit.request(baseBody({ tools: [{ ...WEB_SEARCH, allowed_domains: [], blocked_domains: null }] })))
    assert.ok(parsed.content.some((b) => b.type === "web_search_tool_result"))
  }, { pluginInput: ASKED_ONLY })
})

// AGY_BRIDGE_NATIVE_SEARCH=0, and a magpie before askedOnlySearches, which
// would pick agy-cli to search for any model by itself
for (const [name, options] of [
  ["AGY_BRIDGE_NATIVE_SEARCH=0", { pluginInput: ASKED_ONLY, env: { AGY_BRIDGE_NATIVE_SEARCH: "0" } }],
  ["a magpie that never said askedOnlySearches", { pluginInput: { magpie: {} } }],
]) {
  test(`${name} keeps search_web off for a client's web search`, async () => {
    await withKit(async (kit) => {
      const seen = {}
      kit.defaultPrompt = async (agent) => {
        const spawn = kit.acpSpawns.at(-1)
        seen.hooks = JSON.parse(fs.readFileSync(path.join(spawn.cwd, ".agents", "hooks.json"), "utf8"))
        await agent.text("Hi.")
        return { stopReason: "end_turn" }
      }
      await readSse(await kit.request(baseBody({ tools: [READ_TOOL, WEB_SEARCH] })))
      assert.doesNotMatch(gate(seen), /search_web/)
    }, options)
  })
}

test("tool_choice naming the client's web search is taken", async () => {
  await withKit(async (kit) => {
    searchesThenAnswers(kit)
    const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_SEARCH], tool_choice: { type: "tool", name: "web_search" } })))
    assert.equal(parsed.stopReason, "end_turn")
    assert.ok(parsed.content.some((b) => b.type === "web_search_tool_result"))
  }, { pluginInput: ASKED_ONLY })
})

test("a session opened with search_web is not reused for a request without it, nor the other way", async () => {
  await withKit(async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("ok")
      return { stopReason: "end_turn" }
    }
    const first = baseBody({ tools: [READ_TOOL], messages: [{ role: "user", content: "one" }] })
    const p1 = await readSse(await kit.request(first))
    assert.equal(kit.acpSpawns.length, 1)
    await readSse(await kit.request({
      ...first,
      tools: [READ_TOOL, WEB_SEARCH],
      messages: [...first.messages, { role: "assistant", content: p1.content }, { role: "user", content: "two" }],
    }))
    assert.equal(kit.acpSpawns.length, 2)
  }, { pluginInput: ASKED_ONLY })
})

function stepOutput(query, host, url) {
  return [
    "Created At: 2026-12-03T15:00:00Z",
    "Completed At: 2026-12-03T15:00:02Z",
    `The search for "${query}" returned the following summary:`,
    `Summary for ${query}[1].`,
    "",
    "Sources:",
    `[1] [${host}](${url})`,
    "",
  ].join("\n")
}

test("parallel search_web calls wait for each query's own step output instead of taking another call's", async () => {
  await withKit(async (kit) => {
    kit.defaultPrompt = async (agent) => {
      const spawn = kit.acpSpawns.at(-1)
      const root = stepsOf(spawn, agent.sessionId)
      agent.update({ sessionUpdate: "tool_call", toolCallId: "s1", name: "search_web", title: "search_web", rawInput: { query: "rust 2026 release" }, status: "in_progress", kind: "search" })
      agent.update({ sessionUpdate: "tool_call", toolCallId: "s2", name: "search_web", title: "search_web", rawInput: { query: "deno 2026 release" }, status: "in_progress", kind: "search" })
      // s1's output lands on disk first, while s2 finishes before its own step
      // output is flushed: s2 must wait for its own query rather than stealing s1's.
      const dir1 = path.join(root, "4")
      fs.mkdirSync(dir1, { recursive: true })
      fs.writeFileSync(path.join(dir1, "output.txt"), stepOutput("rust 2026 release", "rust-lang.org", "https://vertexaisearch.cloud.google.com/grounding-api-redirect/rust"))
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "s2", status: "completed" })
      await new Promise((r) => setTimeout(r, 150))
      const dir2 = path.join(root, "5")
      fs.mkdirSync(dir2, { recursive: true })
      fs.writeFileSync(path.join(dir2, "output.txt"), stepOutput("deno 2026 release", "deno.com", "https://vertexaisearch.cloud.google.com/grounding-api-redirect/deno"))
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "s1", status: "completed" })
      await agent.text("Rust and Deno found.")
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_SEARCH], messages: [{ role: "user", content: "check rust and deno" }] })))
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(parsed.usage.server_tool_use?.web_search_requests, 2)
    const uses = parsed.content.filter((b) => b.type === "server_tool_use")
    const results = parsed.content.filter((b) => b.type === "web_search_tool_result")
    assert.deepEqual(uses.map((u) => u.input.query), ["deno 2026 release", "rust 2026 release"])
    assert.deepEqual(results.map((r) => r.content.map((p) => p.title)), [["deno.com"], ["rust-lang.org"]])
  }, { pluginInput: ASKED_ONLY })
})

test("concurrent search_web completions with identical queries claim distinct step outputs", async () => {
  await withKit(async (kit) => {
    kit.defaultPrompt = async (agent) => {
      const spawn = kit.acpSpawns.at(-1)
      const root = stepsOf(spawn, agent.sessionId)
      for (const [step, host] of [["6", "first.example"], ["7", "second.example"]]) {
        const dir = path.join(root, step)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, "output.txt"), stepOutput("same query", host, `https://vertexaisearch.cloud.google.com/grounding-api-redirect/${host}`))
      }
      agent.update({ sessionUpdate: "tool_call", toolCallId: "d1", name: "search_web", title: "search_web", rawInput: { query: "same query" }, status: "in_progress", kind: "search" })
      agent.update({ sessionUpdate: "tool_call", toolCallId: "d2", name: "search_web", title: "search_web", rawInput: { query: "same query" }, status: "in_progress", kind: "search" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "d1", status: "completed" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "d2", status: "completed" })
      await agent.text("Both read.")
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_SEARCH], messages: [{ role: "user", content: "run twice" }] })))
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(parsed.usage.server_tool_use?.web_search_requests, 2)
    const titles = parsed.content.filter((b) => b.type === "web_search_tool_result").flatMap((r) => r.content.map((p) => p.title)).sort()
    assert.deepEqual(titles, ["first.example", "second.example"])
  }, { pluginInput: ASKED_ONLY })
})

test("a turn that searched and then ended with no words hands over the search's results, and is not asked again", async () => {
  await withKit(async (kit) => {
    kit.defaultPrompt = async (agent) => {
      const spawn = kit.acpSpawns.at(-1)
      const dir = path.join(stepsOf(spawn, agent.sessionId), "3")
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, "output.txt"), OUTPUT)
      agent.update({ sessionUpdate: "tool_call", toolCallId: "s1", name: "search_web", title: "search_web", rawInput: { query: "opencode plugin hooks" }, status: "in_progress", kind: "search" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "s1", status: "completed" })
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_SEARCH], messages: [{ role: "user", content: "hooks" }] })))
    assert.equal(parsed.error, null)
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(parsed.content.find((b) => b.type === "web_search_tool_result").content.length, 6)
    assert.equal(kit.acpLog.filter((entry) => entry.method === "session/prompt").length, 1)
  }, { pluginInput: ASKED_ONLY })
})

test("a single search_web whose step output normalizes the query still falls back immediately without losing sources", async () => {
  await withKit(async (kit) => {
    kit.defaultPrompt = async (agent) => {
      const spawn = kit.acpSpawns.at(-1)
      const dir = path.join(stepsOf(spawn, agent.sessionId), "3")
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, "output.txt"), OUTPUT) // "opencode plugin hooks" (single spaces)
      agent.update({ sessionUpdate: "tool_call", toolCallId: "s1", name: "search_web", title: "search_web", rawInput: { query: "opencode  plugin hooks" }, status: "in_progress", kind: "search" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "s1", status: "completed" })
      await agent.text("Found.")
      return { stopReason: "end_turn" }
    }
    const t0 = Date.now()
    const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_SEARCH], messages: [{ role: "user", content: "hooks" }] })))
    const elapsed = Date.now() - t0
    assert.equal(parsed.stopReason, "end_turn")
    assert.ok(elapsed < 1000, `expected immediate fallback without 2s poll timeout, took ${elapsed}ms`)
    const result = parsed.content.find((b) => b.type === "web_search_tool_result")
    assert.deepEqual(result.content.map((p) => p.title), ["boot.dev", "symposium.dev", "open-code.ai", "sulat.com", "jsdelivr.com", "opencode-tutorial.com"])
  }, { pluginInput: ASKED_ONLY })
})

test("searchCalls entries are cleared when a turn ends or cancels so an unfinished search cannot poison the next turn", async () => {
  await withKit(async (kit) => {
    let turnNum = 0
    let searchStartedResolve
    const searchStarted = new Promise((r) => { searchStartedResolve = r })
    kit.defaultPrompt = async (agent) => {
      turnNum++
      const spawn = kit.acpSpawns.at(-1)
      if (turnNum === 1) {
        // Turn 1 starts search_web for "rust 2026" and is cancelled before finishing.
        agent.update({ sessionUpdate: "tool_call", toolCallId: "cancel-1", name: "search_web", title: "search_web", rawInput: { query: "rust 2026" }, status: "in_progress", kind: "search" })
        searchStartedResolve()
        await agent.waitCancel()
        return { stopReason: "cancelled" }
      }
      // Turn 2 reuses the same live session and searches "rust  2026", whose step
      // output agy normalized to "rust 2026". If cancel-1 remained unsettled in
      // proc.searchCalls, "rust 2026" would stay in otherQueries and starve Turn 2.
      const dir = path.join(stepsOf(spawn, agent.sessionId), "9")
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, "output.txt"), stepOutput("rust 2026", "rust-lang.org", "https://vertexaisearch.cloud.google.com/grounding-api-redirect/rust"))
      agent.update({ sessionUpdate: "tool_call", toolCallId: "turn2-1", name: "search_web", title: "search_web", rawInput: { query: "rust  2026" }, status: "in_progress", kind: "search" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "turn2-1", status: "completed" })
      await agent.text("Rust 1.100.1.")
      return { stopReason: "end_turn" }
    }

    const ac = new AbortController()
    const res1Promise = kit.request(baseBody({ tools: [WEB_SEARCH], messages: [{ role: "user", content: "turn 1" }] }), { signal: ac.signal })
    const res1 = await res1Promise
    const reader = res1.body.getReader()
    const readPump = (async () => {
      try {
        while (!(await reader.read()).done) {}
      } catch {}
    })()
    await searchStarted
    ac.abort()
    await readPump

    const [proc] = [...kit.module.__agyTestAllProcs]
    assert.ok(proc)
    for (let i = 0; i < 30 && proc.turn !== null; i++) await new Promise((r) => setTimeout(r, 20))
    assert.equal(proc.searchCalls.size, 0, "cancelled turn must prune unfinished searchCalls")

    const t0 = Date.now()
    const parsed2 = await readSse(await kit.request(baseBody({
      tools: [WEB_SEARCH],
      messages: [{ role: "user", content: "turn 1" }, { role: "assistant", content: [] }, { role: "user", content: "turn 2" }],
    })))
    const elapsed = Date.now() - t0
    assert.equal(kit.acpSpawns.length, 1, "turn 2 must reuse the same live session")
    assert.ok(elapsed < 1000, `turn 2 should match immediately without 2s timeout, took ${elapsed}ms`)
    const wsResult = parsed2.content.find((b) => b.type === "web_search_tool_result")
    assert.deepEqual(wsResult?.content.map((p) => p.title), ["rust-lang.org"])
    assert.equal(proc.searchCalls.size, 0, "completed turn must prune searchCalls")
  }, { pluginInput: ASKED_ONLY })
})

test("a cancelled turn's search stops looking for its step output, and leaves the next turn's for that turn", async () => {
  await withKit(async (kit) => {
    let turnNum = 0
    let searchEndedResolve
    const searchEnded = new Promise((r) => { searchEndedResolve = r })
    kit.defaultPrompt = async (agent) => {
      turnNum++
      const spawn = kit.acpSpawns.at(-1)
      if (turnNum === 1) {
        // Turn 1's search_web ends with no step output written yet, so the
        // bridge is looking for it when the client leaves.
        agent.update({ sessionUpdate: "tool_call", toolCallId: "left-1", name: "search_web", title: "search_web", rawInput: { query: "rust 2026" }, status: "in_progress", kind: "search" })
        agent.update({ sessionUpdate: "tool_call_update", toolCallId: "left-1", status: "completed" })
        searchEndedResolve()
        await agent.waitCancel()
        return { stopReason: "cancelled" }
      }
      // Turn 2 searches the same words. Its step output is on disk for longer
      // than one look of turn 1's search before turn 2's own search ends: a
      // search of turn 1 still looking would take it, and turn 2 would wait
      // its two seconds out and answer with no sources.
      const dir = path.join(stepsOf(spawn, agent.sessionId), "9")
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, "output.txt"), stepOutput("rust 2026", "rust-lang.org", "https://vertexaisearch.cloud.google.com/grounding-api-redirect/rust"))
      await new Promise((r) => setTimeout(r, 350))
      agent.update({ sessionUpdate: "tool_call", toolCallId: "turn2-1", name: "search_web", title: "search_web", rawInput: { query: "rust 2026" }, status: "in_progress", kind: "search" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "turn2-1", status: "completed" })
      await agent.text("Rust 1.100.1.")
      return { stopReason: "end_turn" }
    }

    const ac = new AbortController()
    const res1 = await kit.request(baseBody({ tools: [WEB_SEARCH], messages: [{ role: "user", content: "turn 1" }] }), { signal: ac.signal })
    const reader = res1.body.getReader()
    const readPump = (async () => {
      try {
        while (!(await reader.read()).done) {}
      } catch {}
    })()
    await searchEnded
    // let the search's first look at the folder happen before the client leaves
    await new Promise((r) => setTimeout(r, 150))
    ac.abort()
    await readPump
    const [proc] = [...kit.module.__agyTestAllProcs]
    assert.ok(proc)
    for (let i = 0; i < 30 && proc.turn !== null; i++) await new Promise((r) => setTimeout(r, 20))

    const t0 = Date.now()
    const parsed2 = await readSse(await kit.request(baseBody({
      tools: [WEB_SEARCH],
      messages: [{ role: "user", content: "turn 1" }, { role: "assistant", content: [] }, { role: "user", content: "turn 2" }],
    })))
    const elapsed = Date.now() - t0
    assert.equal(kit.acpSpawns.length, 1, "turn 2 must reuse the same live session")
    const wsResult = parsed2.content.find((b) => b.type === "web_search_tool_result")
    assert.deepEqual(wsResult?.content.map((p) => p.title), ["rust-lang.org"])
    assert.ok(elapsed < 1500, `turn 2's search should find its step output at once, took ${elapsed}ms`)
  }, { pluginInput: ASKED_ONLY })
})

// native_web_fetch: a native search session also gets magpie's web_fetch.

test("with native_web_fetch off a client's hosted web_fetch is passed over, not answered 400 nor handed to agy as a client tool", async () => {
  await withKit(async (kit) => {
    let listedTools = []
    kit.defaultPrompt = async (agent) => {
      listedTools = ((await agent.listTools())?.result?.tools ?? [])
      await agent.text("No fetch tool.")
      return { stopReason: "end_turn" }
    }
    // one with no name, which was a 400, and one with a name, which became a tool with no schema
    for (const fetchTool of [{ type: "web_fetch_20250910" }, WEB_FETCH]) {
      const res = await kit.request(baseBody({
        tools: [READ_TOOL, WEB_SEARCH, fetchTool],
        messages: [{ role: "user", content: `hi ${Boolean(fetchTool.name)}` }],
      }))
      assert.equal(res.status, 200)
      const parsed = await readSse(res)
      assert.equal(parsed.stopReason, "end_turn")
      assert.deepEqual(listedTools.map((t) => t.name), ["Read"])
    }
  }, { pluginInput: ASKED_ONLY })
})

for (const stream of [true, false]) {
  test(`native_web_fetch gives a client that offered only its search magpie's web_fetch beside search_web, a whole page, and no fetch blocks (${stream ? "stream" : "json"})`, async () => {
    const page = "Intro section.\n" + "Body line with details. ".repeat(500) + "\n### Thanks to 4 contributors!"
    const mock = await startMockFetchServer(async ({ toolName, toolArgs }) => {
      assert.equal(toolName, "web_fetch")
      const runes = Array.from(page)
      const start = toolArgs.offset || 0
      const end = Math.min(start + (toolArgs.max_chars ?? 20_000), runes.length)
      const rest = runes.length - end
      const tail = rest > 0 ? `\n\n[${rest} more characters: call web_fetch with offset=${end} to read on]` : ""
      return { text: `URL: ${toolArgs.url}\nTitle: Bun v1.4.5\n\n${runes.slice(start, end).join("")}${tail}` }
    })
    try {
      await withKit(async (kit) => {
        const calcTool = {
          name: "calculator",
          description: "Add two numbers.",
          input_schema: { type: "object", properties: { expr: { type: "string" } }, required: ["expr"] },
        }
        let turnNum = 0
        let fetched = ""
        let instructions = ""
        kit.defaultPrompt = async (agent) => {
          turnNum++
          if (turnNum > 1) {
            await agent.text("Continued in same session.")
            return { stopReason: "end_turn" }
          }
          const spawn = kit.acpSpawns.at(-1)
          instructions = fs.readFileSync(path.join(spawn.cwd, "AGENTS.md"), "utf8")
          const listed = ((await agent.listTools())?.result?.tools ?? [])
          assert.deepEqual(listed.map((t) => t.name).sort(), ["calculator", "web_fetch"])
          agent.update({ sessionUpdate: "tool_call", toolCallId: "s1", name: "search_web", title: "search_web", rawInput: { query: "bun 1.4.5 blog" }, status: "in_progress", kind: "search" })
          const dir = path.join(stepsOf(spawn, agent.sessionId), "3")
          fs.mkdirSync(dir, { recursive: true })
          fs.writeFileSync(path.join(dir, "output.txt"), OUTPUT)
          agent.update({ sessionUpdate: "tool_call_update", toolCallId: "s1", status: "completed" })
          const [r1] = await agent.tools([["web_fetch", { url: "https://bun.com/blog/bun-v1.4.5" }]])
          fetched = r1.result.content[0].text
          await agent.text("Dylan Conway — Thanks to 4 contributors!")
          return { stopReason: "end_turn" }
        }

        const req1 = baseBody({
          stream,
          tools: [calcTool, WEB_SEARCH],
          messages: [{ role: "user", content: "Who wrote bun 1.4.5 and what is the last heading?" }],
        })
        const res1 = await kit.request(req1)
        const parsed1 = stream ? await readSse(res1) : await readJson(res1)
        assert.equal(parsed1.stopReason, "end_turn")
        assert.match(instructions, /read_file may open that file and no other/)
        // the client has no tool that reads a file, and the page still comes
        // whole, not cut to the 7500 bytes of a client that can't read on:
        // the session reads agy's saved copy itself
        assert.ok(Buffer.byteLength(fetched, "utf8") > 12_000, `a whole page, got ${Buffer.byteLength(fetched, "utf8")} bytes`)
        assert.match(fetched, /Thanks to 4 contributors!/)
        assert.equal(mock.calls.length, 1)
        assert.equal(mock.calls[0].toolArgs.max_chars, 20_000)
        // the client is shown its search, and nothing of a fetch it never declared
        assert.deepEqual(parsed1.content.map((b) => b.type), ["server_tool_use", "web_search_tool_result", "text"])
        assert.ok(!parsed1.content.some((b) => b.type === "web_fetch_tool_result" || (b.type === "server_tool_use" && b.name === "web_fetch")))
        assert.deepEqual(parsed1.usage.server_tool_use, { web_search_requests: 1 })

        // a client that keeps only the reply's text goes on in the same session
        const res2 = await kit.request({
          ...req1,
          messages: [
            ...req1.messages,
            { role: "assistant", content: [{ type: "text", text: "Dylan Conway — Thanks to 4 contributors!" }] },
            { role: "user", content: "Thanks!" },
          ],
        })
        const parsed2 = stream ? await readSse(res2) : await readJson(res2)
        assert.equal(parsed2.stopReason, "end_turn")
        assert.equal(kit.acpSpawns.length, 1, "turn 2 must reuse the live session")
      }, { pluginInput: ASKED_WITH_FETCH, env: { AGY_BRIDGE_SEARCH_URL: mock.url } })
    } finally {
      await mock.close()
    }
  })
}

test("native web_fetch is bounded: 10 URLs a call, 4 in flight, 20 uses a turn, each raised by its environment variable, and a client's max_uses wins", async () => {
  const mock = await startMockFetchServer(async ({ toolArgs }) => {
    await new Promise((resolve) => setTimeout(resolve, 40))
    return { text: `URL: ${toolArgs.url}\nTitle: Page\n\nContent of ${toolArgs.url}` }
  })
  const urls = (tag, n) => Array.from({ length: n }, (_, i) => `https://site.example/${tag}-${i + 1}`)
  try {
    // 1. the defaults, for the tool added for a client that offered only its search
    await withKit(async (kit) => {
      const texts = []
      let tool = null
      kit.defaultPrompt = async (agent) => {
        tool = ((await agent.listTools())?.result?.tools ?? []).find((t) => t.name === "web_fetch")
        // a page that says "fetch these 50": 10 are fetched, 4 at a time
        const [r1] = await agent.tools([["web_fetch", { urls: urls("a", 50) }]])
        texts.push(r1.result.content[0].text)
        const [r2] = await agent.tools([["web_fetch", { urls: urls("b", 10) }]])
        texts.push(r2.result.content[0].text)
        // 20 used: the turn has none left
        const [r3] = await agent.tools([["web_fetch", { url: "https://site.example/c-1" }]])
        texts.push(r3.result.content[0].text)
        await agent.text("Done.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_SEARCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.match(tool.description, /up to 10 pages/)
      assert.match(tool.inputSchema.properties.urls.description, /^Up to 10 /)
      assert.equal(mock.calls.length, 20, "10 of the 50, the next 10, and none past the turn's 20")
      assert.ok(mock.maxInFlight <= 4, `at most 4 in flight, saw ${mock.maxInFlight}`)
      assert.equal(mock.maxInFlight, 4)
      assert.match(texts[0], /Content of https:\/\/site\.example\/a-10\b/)
      assert.doesNotMatch(texts[0], /a-11\b/)
      assert.match(texts[0], /capped at 10 URLs per call \(40 omitted\)/)
      assert.match(texts[2], /max_uses_exceeded/)
    }, { pluginInput: ASKED_WITH_FETCH, env: { AGY_BRIDGE_SEARCH_URL: mock.url } })

    // 1b. agy runs the calls of one step at once: five calls of 10 URLs share
    // the turn's 20 and its 4 in flight, they don't each get their own
    mock.reset()
    await withKit(async (kit) => {
      const texts = []
      kit.defaultPrompt = async (agent) => {
        const replies = await agent.tools(["h", "i", "j", "k", "l"].map((tag) => ["web_fetch", { urls: urls(tag, 10) }]))
        for (const r of replies) texts.push(r.result.content[0].text)
        await agent.text("Done.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_SEARCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(mock.calls.length, 20, "the turn's 20 across the five calls")
      assert.ok(mock.maxInFlight <= 4, `at most 4 in flight across the five calls, saw ${mock.maxInFlight}`)
      assert.equal(texts.filter((t) => /max_uses_exceeded/.test(t)).length, 3, "the calls that came after the 20 were used are told so")
    }, { pluginInput: ASKED_WITH_FETCH, env: { AGY_BRIDGE_SEARCH_URL: mock.url } })

    // 2. each bound raised by its environment variable
    mock.reset()
    await withKit(async (kit) => {
      kit.defaultPrompt = async (agent) => {
        await agent.tools([["web_fetch", { urls: urls("d", 50) }]])
        await agent.tools([["web_fetch", { urls: urls("e", 25) }]])
        await agent.text("Done.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_SEARCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(mock.calls.length, 30, "25 of the 50, then 5 more to the turn's 30")
      assert.equal(mock.maxInFlight, 8)
    }, {
      pluginInput: ASKED_WITH_FETCH,
      env: { AGY_BRIDGE_SEARCH_URL: mock.url, AGY_BRIDGE_NATIVE_FETCH_MAX_URLS: "25", AGY_BRIDGE_NATIVE_FETCH_CONCURRENCY: "8", AGY_BRIDGE_NATIVE_FETCH_MAX_USES: "30" },
    })

    // 3. a client's own web_fetch: its max_uses is the turn's, and without one the default is
    mock.reset()
    await withKit(async (kit) => {
      const texts = []
      kit.defaultPrompt = async (agent) => {
        const [r1] = await agent.tools([["web_fetch", { urls: urls("f", 3) }]])
        texts.push(r1.result.content[0].text)
        await agent.text("Done.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [READ_TOOL, WEB_SEARCH, { ...WEB_FETCH, max_uses: 2 }] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(mock.calls.length, 2)
      assert.match(texts[0], /max_uses_exceeded/)
      assert.deepEqual(parsed.usage.server_tool_use, { web_fetch_requests: 2 })
    }, { pluginInput: ASKED_WITH_FETCH, env: { AGY_BRIDGE_SEARCH_URL: mock.url } })
    mock.reset()
    await withKit(async (kit) => {
      kit.defaultPrompt = async (agent) => {
        await agent.tools([["web_fetch", { urls: urls("g", 5) }]])
        await agent.text("Done.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [READ_TOOL, WEB_SEARCH, WEB_FETCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(mock.calls.length, 3, "a client's web_fetch that names no max_uses has the default budget too")
    }, { pluginInput: ASKED_WITH_FETCH, env: { AGY_BRIDGE_SEARCH_URL: mock.url, AGY_BRIDGE_NATIVE_FETCH_MAX_USES: "3" } })
  } finally {
    await mock.close()
  }
})

test("native_web_fetch stays off when the client offers no search, runs a client's own web_fetch as declared, and the batched search's old switch changes nothing", async () => {
  const mock = await startMockFetchServer(async ({ toolArgs }) => ({
    text: `URL: ${toolArgs.url}\nTitle: Doc\n\n${"X".repeat(12_000)}`,
  }))
  try {
    // 1. no web search offered: neither search_web nor web_fetch
    await withKit(async (kit) => {
      let listed = []
      const seen = {}
      kit.defaultPrompt = async (agent) => {
        const spawn = kit.acpSpawns.at(-1)
        seen.hooks = JSON.parse(fs.readFileSync(path.join(spawn.cwd, ".agents", "hooks.json"), "utf8"))
        listed = ((await agent.listTools())?.result?.tools ?? [])
        await agent.text("Plain.")
        return { stopReason: "end_turn" }
      }
      await readSse(await kit.request(baseBody({ tools: [READ_TOOL] })))
      assert.doesNotMatch(gate(seen), /search_web/)
      assert.deepEqual(listed.map((t) => t.name), ["Read"])
    }, { pluginInput: ASKED_WITH_FETCH, env: { AGY_BRIDGE_SEARCH_URL: mock.url } })

    // 2. the client's own hosted web_fetch beside its search: one web_fetch,
    // run with the client's domains and max_uses, its blocks sent to the client
    await withKit(async (kit) => {
      let listed = []
      kit.defaultPrompt = async (agent) => {
        listed = ((await agent.listTools())?.result?.tools ?? [])
        const [blocked] = await agent.tools([["web_fetch", { url: "https://blocked.example/page" }]])
        assert.match(blocked.result.content[0].text, /url_not_allowed/)
        const [ok] = await agent.tools([["web_fetch", { url: "https://bun.com/docs" }]])
        assert.ok(ok.result.content[0].text.length > 10_000)
        await agent.text("Read docs.")
        return { stopReason: "end_turn" }
      }
      const clientFetch = { ...WEB_FETCH, allowed_domains: ["bun.com"], max_uses: 2 }
      const parsed = await readSse(await kit.request(baseBody({ tools: [READ_TOOL, WEB_SEARCH, clientFetch] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.deepEqual(listed.map((t) => t.name).sort(), ["Read", "web_fetch"])
      assert.equal(parsed.content.filter((b) => b.type === "web_fetch_tool_result").length, 2)
      assert.deepEqual(parsed.usage.server_tool_use, { web_fetch_requests: 1 })
    }, { pluginInput: ASKED_WITH_FETCH, env: { AGY_BRIDGE_SEARCH_URL: mock.url } })

    // 3. a client's own function tool named web_fetch stays the client's
    await withKit(async (kit) => {
      let listed = []
      kit.defaultPrompt = async (agent) => {
        listed = ((await agent.listTools())?.result?.tools ?? [])
        await agent.text("Custom.")
        return { stopReason: "end_turn" }
      }
      const customFetch = {
        name: "web_fetch",
        description: "Client custom fetcher.",
        input_schema: { type: "object", properties: { target: { type: "string" } }, required: ["target"] },
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_SEARCH, customFetch] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(listed.length, 1)
      assert.ok(listed[0].inputSchema.properties.target)
    }, { pluginInput: ASKED_WITH_FETCH, env: { AGY_BRIDGE_SEARCH_URL: mock.url } })

    // 4. the batched search is gone: its switch (hosted_search,
    // AGY_BRIDGE_HOSTED_SEARCH), still set by someone who had it on, changes
    // nothing. The search is agy's own search_web, with web_fetch beside it.
    await withKit(async (kit) => {
      let listed = []
      const seen = {}
      kit.defaultPrompt = async (agent) => {
        const spawn = kit.acpSpawns.at(-1)
        seen.hooks = JSON.parse(fs.readFileSync(path.join(spawn.cwd, ".agents", "hooks.json"), "utf8"))
        listed = ((await agent.listTools())?.result?.tools ?? [])
        await agent.text("Native.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_SEARCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.match(gate(seen), /search_web/)
      assert.deepEqual(listed.map((t) => t.name), ["web_fetch"])
      assert.ok(!kit.plugin.auth.options.some((o) => o.key === "hosted_search"))
    }, {
      pluginInput: { magpie: { askedOnlySearches: true, option: (_provider, key) => (key === "hosted_search" || key === "native_web_fetch" ? true : undefined) } },
      env: { AGY_BRIDGE_SEARCH_URL: mock.url, AGY_BRIDGE_HOSTED_SEARCH: "1" },
    })
  } finally {
    await mock.close()
  }
})

test("a client's web_fetch without its search is no search session: the page comes in parts the client can read, and the hook opens no file", async () => {
  const mock = await startMockFetchServer(async ({ toolArgs }) => {
    const runes = Array.from("Line of the page. ".repeat(1200))
    const start = toolArgs.offset || 0
    const end = Math.min(start + (toolArgs.max_chars ?? 20_000), runes.length)
    const rest = runes.length - end
    const tail = rest > 0 ? `\n\n[${rest} more characters: call web_fetch with offset=${end} to read on]` : ""
    return { text: `URL: ${toolArgs.url}\nTitle: Doc\n\n${runes.slice(start, end).join("")}${tail}` }
  })
  try {
    await withKit(async (kit) => {
      let fetched = ""
      let instructions = ""
      let decision = ""
      kit.defaultPrompt = async (agent) => {
        const spawn = kit.acpSpawns.at(-1)
        instructions = fs.readFileSync(path.join(spawn.cwd, "AGENTS.md"), "utf8")
        const [r1] = await agent.tools([["web_fetch", { url: "https://docs.example/long" }]])
        fetched = r1.result.content[0].text
        // agy would have saved a longer one here, and the hook would not open it
        const dir = path.join(stepsOf(spawn, agent.sessionId), "2")
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, "output.txt"), "saved")
        const command = JSON.parse(fs.readFileSync(path.join(spawn.cwd, ".agents", "hooks.json"), "utf8"))["tool-gate"].PreToolUse[0].hooks[0].command
        decision = JSON.parse(spawnSync("sh", ["-c", command], {
          input: JSON.stringify({ hookEventName: "PreToolUse", conversationId: agent.sessionId, toolCall: { name: "read_file", args: { Path: path.join(dir, "output.txt") } } }),
          encoding: "utf8",
          env: { ...spawn.env, PATH: process.env.PATH },
        }).stdout).decision
        await agent.text("Read the start.")
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_FETCH] })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.doesNotMatch(instructions, /read_file may open that file/)
      assert.equal(decision, "deny")
      assert.ok(Buffer.byteLength(fetched, "utf8") <= 7500, `a part of at most 7500 bytes, got ${Buffer.byteLength(fetched, "utf8")}`)
      assert.match(fetched, /offset=\d+ to read on\]$/)
      assert.equal(parsed.content.filter((b) => b.type === "web_fetch_tool_result").length, 1)
    }, { pluginInput: ASKED_WITH_FETCH, env: { AGY_BRIDGE_SEARCH_URL: mock.url } })
  } finally {
    await mock.close()
  }
})

test("a native search session's hook opens that session's saved tool output for read_file, and no other file", async () => {
  await withKit(async (kit) => {
    const seen = {}
    kit.defaultPrompt = async (agent) => {
      const spawn = kit.acpSpawns.at(-1)
      const own = path.join(stepsOf(spawn, agent.sessionId), "2", "output.txt")
      const other = path.join(path.dirname(path.dirname(path.dirname(path.dirname(own)))), "11111111-2222-4333-8444-555555555555", ".system_generated", "steps", "2", "output.txt")
      for (const file of [own, other]) {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, "saved")
      }
      const command = JSON.parse(fs.readFileSync(path.join(spawn.cwd, ".agents", "hooks.json"), "utf8"))["tool-gate"].PreToolUse[0].hooks[0].command
      const ask = (file) => JSON.parse(spawnSync("sh", ["-c", command], {
        input: JSON.stringify({ hookEventName: "PreToolUse", conversationId: agent.sessionId, toolCall: { name: "read_file", args: { Path: file, StartLine: 1, EndLine: 800 } } }),
        encoding: "utf8",
        env: { ...spawn.env, PATH: process.env.PATH },
      }).stdout).decision
      seen.own = ask(own)
      seen.url = ask(`file://${own}`)
      seen.other = ask(other)
      seen.instructions = ask(path.join(spawn.cwd, "AGENTS.md"))
      await agent.text("Checked.")
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await kit.request(baseBody({ tools: [WEB_SEARCH] })))
    assert.equal(parsed.stopReason, "end_turn")
    assert.deepEqual(seen, { own: "allow", url: "allow", other: "deny", instructions: "deny" })
  }, { pluginInput: ASKED_ONLY })
})
