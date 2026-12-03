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
import fs from "node:fs"
import path from "node:path"
import { READ_TOOL, baseBody, createBridgeKit, readJson, readSse } from "./testkit.mjs"

const OUTPUT = fs.readFileSync(new URL("./search-web-output.txt", import.meta.url), "utf8")
const WEB_SEARCH = { type: "web_search_20250305", name: "web_search", max_uses: 8 }
const ASKED_ONLY = { magpie: { askedOnlySearches: true } }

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
  return seen.hooks["magpie-tool-gate"].PreToolUse[0].hooks[0].command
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
