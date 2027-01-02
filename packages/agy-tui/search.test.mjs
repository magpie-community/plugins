import { afterAll, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chatRequestsSearch, isHostedSearchTool, mcpToolsOf } from "./tools.mjs"
import { existingSteps, formatSearchCard, pagesOfSearchWeb, readSearchSteps, searchedFor } from "./search.mjs"
import { AgyTuiPlugin, carriedOn, fitOf, handle, offeredOf, saveKept, sessionInstructions, settled, streamOf, tokenFile, toolBatchOf } from "./index.mjs"

// these start processes, which take longer than bun's 5 s on a busy machine
setDefaultTimeout(30_000)

const SAMPLE_SEARCH_OUTPUT = [
  'The search for "magpie latest release" returned the following summary:',
  "Magpie is an AI gateway released frequently on GitHub [1].",
  "Its plugin registry ships community providers [2].",
  "| Name | Kind |",
  "| --- | --- |",
  "| agy-tui | provider [2] |",
  "",
  "Sources:",
  "[1] [yetone/magpie Releases](https://github.com/yetone/magpie/releases)",
  "[2] [magpie-community/plugins](https://github.com/magpie-community/plugins)",
].join("\n")

describe("agy-tui native search_web passthrough", () => {
  test("chatRequestsSearch detects web_search_options and web_search* tools while respecting tool_choice", () => {
    expect(isHostedSearchTool({ type: "web_search" })).toBe(true)
    expect(isHostedSearchTool({ type: "web_search_preview" })).toBe(true)
    expect(isHostedSearchTool({ type: "function", function: { name: "web_search" } })).toBe(false)

    expect(chatRequestsSearch({ web_search_options: {} })).toBe(true)
    expect(chatRequestsSearch({ tools: [{ type: "web_search_preview" }] })).toBe(true)
    expect(chatRequestsSearch({ tools: [{ type: "function", function: { name: "web_search" } }] })).toBe(false)
    expect(chatRequestsSearch({ web_search_options: {}, tool_choice: "none" })).toBe(false)
    expect(chatRequestsSearch({ tools: [{ type: "web_search" }], tool_choice: { type: "none" } })).toBe(false)
    expect(chatRequestsSearch({ web_search_options: {}, tool_choice: { type: "function", function: { name: "foo" } } })).toBe(false)
  })

  // plugins#3224: search_web searches the whole web
  test("a web search held to some sites is left out, never agy's search_web", () => {
    const fn = { type: "function", function: { name: "read_code", parameters: { type: "object", properties: {} } } }
    for (const held of [
      { type: "web_search", filters: { allowed_domains: ["docs.example.com"] } },
      { type: "web_search_20250305", name: "web_search", allowed_domains: ["docs.example.com"] },
      { type: "web_search_20250305", name: "web_search", blocked_domains: ["example.com"] },
      { type: "web_search", filters: { excluded_domains: "example.com" } },
    ]) {
      expect(chatRequestsSearch({ tools: [held, fn] })).toBe(false)
      expect(chatRequestsSearch({ tools: [{ type: "web_search" }, held], web_search_options: {} })).toBe(false)
      expect(mcpToolsOf({ tools: [held, fn] }).map((t) => t.name)).toEqual(["read_code"])
      expect(mcpToolsOf({ tools: [held, fn], tool_choice: { type: held.type } })).toEqual([])
    }
    expect(chatRequestsSearch({ web_search_options: { filters: { allowed_domains: ["docs.example.com"] } } })).toBe(false)
    for (const open of [{ type: "web_search", filters: {} }, { type: "web_search", filters: { allowed_domains: [] } }, { type: "web_search", allowed_domains: null, blocked_domains: [""] }])
      expect(chatRequestsSearch({ tools: [open] })).toBe(true)
  })

  test("mcpToolsOf and offeredOf handle hosted web_search* tools and tool_choice cleanly", () => {
    const fn = { type: "function", function: { name: "read_code", parameters: { type: "object", properties: {} } } }
    expect(() => mcpToolsOf({ tools: [{ type: "web_search_preview" }] })).toThrow(/function tools only/)
    expect(mcpToolsOf({ tools: [{ type: "web_search_preview" }, fn] }, { nativeSearch: true }).map((t) => t.name)).toEqual(["read_code"])
    expect(mcpToolsOf({ tools: [{ type: "web_search" }] }, { nativeSearch: true })).toEqual([])
    expect(mcpToolsOf({ tools: [{ type: "web_search_preview" }, fn], tool_choice: { type: "web_search_preview" } }, { nativeSearch: true })).toEqual([])
    expect(() => mcpToolsOf({ tools: [{ type: "code_interpreter" }] }, { nativeSearch: true })).toThrow(/function tools only/)

    expect([...offeredOf({ tools: [{ type: "web_search_20250305", name: "web_search" }, fn] })]).toEqual(["read_code"])
    expect([...offeredOf({ tools: [fn], tool_choice: { type: "web_search_preview" } })]).toEqual([])
  })

  test("fitOf and sessionInstructions isolate native search turns from non-search turns", () => {
    expect(fitOf("gemini-4-neon", [])).toBe(fitOf("gemini-4-neon", [], false))
    expect(fitOf("gemini-4-neon", [], true)).not.toBe(fitOf("gemini-4-neon", [], false))
    expect(sessionInstructions(false, null, true, false)).not.toContain("search_web")
    expect(sessionInstructions(false, null, true, true)).toContain("search_web")
    expect(sessionInstructions(true, null, true, true)).toContain("search_web")
    expect(sessionInstructions(true, "/tmp/pdfs", true, true)).toContain("search_web")
  })

  test("readSearchSteps parses agy search_web step outputs (including markdown tables) and deduplicates via skip", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-search-test-"))
    try {
      const brain = path.join(dir, "brain")
      const conv = "conv-1"
      const writeStep = (step, content) => {
        const stepDir = path.join(brain, conv, ".system_generated", "steps", String(step))
        fs.mkdirSync(stepDir, { recursive: true })
        fs.writeFileSync(path.join(stepDir, "output.txt"), content, "utf8")
      }
      writeStep(2, SAMPLE_SEARCH_OUTPUT)
      writeStep(5, "unrelated non-search output")
      writeStep(10, SAMPLE_SEARCH_OUTPUT.replace("magpie latest release", "second query"))

      expect(searchedFor(SAMPLE_SEARCH_OUTPUT)).toBe("magpie latest release")
      const pages = pagesOfSearchWeb(SAMPLE_SEARCH_OUTPUT)
      expect(pages).toHaveLength(2)
      expect(pages[0].url).toBe("https://github.com/yetone/magpie/releases")
      expect(pages[0].text).toBe("Magpie is an AI gateway released frequently on GitHub.")
      expect(pages[1].text).toContain("Its plugin registry ships community providers.")
      expect(pages[1].text).toContain("agy-tui · provider")
      expect(pages[1].text).not.toContain("---")

      const skip = new Set(["2"])
      const first = readSearchSteps(brain, conv, { skip })
      expect(first.map((x) => x.step)).toEqual(["10"])
      expect(first[0].query).toBe("second query")
      expect(formatSearchCard(first[0])).toEqual({
        query: "second query",
        hits: [
          {
            title: "yetone/magpie Releases",
            url: "https://github.com/yetone/magpie/releases",
            cited_text: "Magpie is an AI gateway released frequently on GitHub.",
          },
          {
            title: "magpie-community/plugins",
            url: "https://github.com/magpie-community/plugins",
            cited_text: "Its plugin registry ships community providers.\nagy-tui · provider",
          },
        ],
      })
      expect(readSearchSteps(brain, conv, { skip })).toEqual([])

      // an output that isn't a search is read once, and again when it has changed
      const read = new Map()
      const again = new Set(["2", "10"])
      const reads = []
      const readFileSync = fs.readFileSync
      fs.readFileSync = (file, ...rest) => {
        reads.push(path.basename(path.dirname(String(file))))
        return readFileSync(file, ...rest)
      }
      try {
        expect(readSearchSteps(brain, conv, { skip: again, read })).toEqual([])
        expect(readSearchSteps(brain, conv, { skip: again, read })).toEqual([])
        expect(reads).toEqual(["5"])
        writeStep(5, SAMPLE_SEARCH_OUTPUT.replace("magpie latest release", "third query"))
        expect(readSearchSteps(brain, conv, { skip: again, read }).map((x) => x.query)).toEqual(["third query"])
      } finally {
        fs.readFileSync = readFileSync
      }

      const allExisting = existingSteps(brain, conv)
      expect(allExisting.has("2")).toBe(true)
      expect(allExisting.has("10")).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test("toolBatchOf ignores agy native search_web calls alongside read_file/view_file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-batch-test-"))
    try {
      const brain = path.join(dir, "brain")
      const conv = "conv-batch"
      const logs = path.join(brain, conv, ".system_generated", "logs")
      fs.mkdirSync(logs, { recursive: true })
      const row = {
        step_index: 5,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        tool_calls: [
          { name: "search_web", args: { query: "test" } },
          { name: "mcp_tools_grep", args: { pattern: "foo" } },
        ],
      }
      fs.writeFileSync(path.join(logs, "transcript_full.jsonl"), JSON.stringify(row) + "\n")
      const batch = toolBatchOf(brain, conv, 0)
      expect(batch?.step).toBe(5)
      expect(batch?.calls).toHaveLength(1)
      expect(batch?.calls[0].id).toContain("grep")

      const searchOnly = {
        step_index: 6,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        tool_calls: [{ name: "search_web", args: { query: "only search" } }],
      }
      fs.appendFileSync(path.join(logs, "transcript_full.jsonl"), JSON.stringify(searchOnly) + "\n")
      expect(toolBatchOf(brain, conv, 5)).toBeNull()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test("streamOf emits magpie_search SSE cards only when searchCards is true and does not re-emit across continuation steps", async () => {
    const readSSE = async (stream) => {
      const text = await new Response(stream).text()
      return text
        .split("\n\n")
        .filter((b) => b.startsWith("data: ") && !b.endsWith("[DONE]"))
        .map((b) => JSON.parse(b.slice(6)))
    }
    const makeTurn = () => {
      const live = { text: "", thinking: "", searches: [], listeners: new Set() }
      let step = 0
      return {
        live,
        sent: "",
        thought: "",
        searchesSent: 0,
        ended: false,
        next: async () => {
          step++
          if (step === 1) {
            live.searches.push({
              query: "magpie latest",
              hits: [{ title: "Releases", url: "https://github.com/yetone/magpie/releases" }],
            })
            for (const fn of live.listeners) fn()
            live.text = "Found release."
            for (const fn of live.listeners) fn()
            return { text: "Found release.", base: "Found release.", usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, magpie_searches: 1 } }
          }
          // Step 2 continuation with no new search: must NOT re-emit Step 1's card
          live.text = "Found release. Done."
          for (const fn of live.listeners) fn()
          return { text: "Done.", base: "Done.", usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } }
        },
      }
    }

    const turn1 = makeTurn()
    const withCards = await readSSE(streamOf("chatcmpl-1", "gemini-4-neon", turn1, true, new Set(), new Set(), true))
    const cards = withCards.filter((ev) => ev.magpie_search)
    expect(cards).toHaveLength(1)
    expect(cards[0].choices).toEqual([])
    expect(cards[0].magpie_search.query).toBe("magpie latest")
    expect(withCards.at(-1).usage?.magpie_searches).toBe(1)

    // Continuation step on the same turn must emit 0 duplicate search cards
    const step2 = await readSSE(streamOf("chatcmpl-1b", "gemini-4-neon", turn1, true, new Set(), new Set(), true))
    expect(step2.filter((ev) => ev.magpie_search)).toHaveLength(0)

    const withoutCards = await readSSE(streamOf("chatcmpl-2", "gemini-4-neon", makeTurn(), true, new Set(), new Set(), false))
    expect(withoutCards.filter((ev) => ev.magpie_search)).toHaveLength(0)
    expect(withoutCards.at(-1).usage?.magpie_searches).toBe(1)
  })

  test("saveKept and carriedOn isolate kept conversations by native search state", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-kept-search-"))
    try {
      const convId = "11111111-1111-4111-8111-111111111111"
      fs.mkdirSync(path.join(home, ".gemini", "antigravity-cli", "brain", convId), { recursive: true })
      const list = new Map([
        ["k1", { id: convId, replies: ["r1"], at: Date.now(), place: { ws: null, ownHome: null }, search: true }],
      ])
      saveKept(home, list)
      const saved = JSON.parse(fs.readFileSync(path.join(home, "agy-tui-conversations.json"), "utf8"))
      expect(saved.kept[0].search).toBe(true)

      // A mismatched search=false request must not carry on a search=true kept conversation
      const msgs = [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
        { role: "user", content: "next" },
      ]
      expect(await carriedOn(home, msgs, { agy: "agy", model: "gemini-4-neon", tools: [], search: false })).toBeNull()
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  test("AgyTuiPlugin advertises searches: true only when askedOnlySearches, chatSearches, and AGY_TUI_NATIVE_SEARCH are enabled", async () => {
    const prev = process.env.AGY_TUI_NATIVE_SEARCH
    try {
      delete process.env.AGY_TUI_NATIVE_SEARCH
      const p1 = await AgyTuiPlugin({ magpie: { askedOnlySearches: true, chatSearches: true, searchCards: true } })
      const cfg1 = {}
      await p1.config(cfg1)
      expect(cfg1.provider["agy-tui"].searches).toBe(true)

      const p2 = await AgyTuiPlugin({ magpie: { askedOnlySearches: false, chatSearches: true } })
      const cfg2 = {}
      await p2.config(cfg2)
      expect(cfg2.provider["agy-tui"].searches).toBeUndefined()

      process.env.AGY_TUI_NATIVE_SEARCH = "0"
      const p3 = await AgyTuiPlugin({ magpie: { askedOnlySearches: true, chatSearches: true } })
      const cfg3 = {}
      await p3.config(cfg3)
      expect(cfg3.provider["agy-tui"].searches).toBeUndefined()
    } finally {
      if (prev === undefined) delete process.env.AGY_TUI_NATIVE_SEARCH
      else process.env.AGY_TUI_NATIVE_SEARCH = prev
    }
  })
})

describe.skipIf(process.platform === "win32")("agy-tui native search end to end", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-search-e2e-"))
  const home = path.join(tmp, "home")
  const record = path.join(tmp, "record.json")
  const helper = path.join(tmp, "magpie")
  const agy = path.join(tmp, "agy")
  const fakeScript = fileURLToPath(new URL("./test/fake-tui-helper.mjs", import.meta.url))
  const saved = {}
  const setEnv = (k, v) => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }

  beforeAll(() => {
    fs.writeFileSync(helper, `#!/bin/sh\nexec '${process.execPath}' '${fakeScript}' "$@"\n`, { mode: 0o755 })
    fs.writeFileSync(agy, `#!/bin/sh\n[ "$1" = "--version" ] && echo 1.6.4 && exit 0\n[ "$1" = "--help" ] && echo "--conversation --settings" && exit 0\nexit 0\n`, { mode: 0o755 })
    fs.mkdirSync(path.dirname(tokenFile(home)), { recursive: true })
    fs.writeFileSync(tokenFile(home), "")
    for (const k of Object.keys(process.env)) if (k.startsWith("FAKE_TUI_")) setEnv(k, undefined)
    setEnv("XDG_STATE_HOME", path.join(tmp, "state"))
    setEnv("MAGPIE_EXE", helper)
    setEnv("AGY_PATH", agy)
    setEnv("FAKE_TUI_RECORD", record)
    setEnv("AGY_TUI_NATIVE_SEARCH", undefined)
    setEnv("AGY_TUI_CARRY", "1")
    setEnv("AGY_TUI_SPARES", "1")
  })

  afterAll(async () => {
    await settled()
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  const ask = async (messages, more = {}, can = { chatSearches: true, searchCards: true }) => {
    fs.rmSync(record, { force: true })
    const res = await handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", messages, ...more }),
    }, can)
    expect(res.status).toBe(200)
    const message = (await res.json()).choices[0].message
    return { message, hooks: String(JSON.parse(fs.readFileSync(record, "utf8")).hooks) }
  }

  test("agy's search_web is let through only for a request that asks for a search", async () => {
    const m1 = [{ role: "user", content: "What is new in magpie?" }]
    const one = await ask(m1, { web_search_options: {} })
    expect(one.hooks).toContain("search_web")
    // the next request asks for none: a new agy, with search_web shut again
    const m2 = [...m1, one.message, { role: "user", content: "Thanks. Sum it up." }]
    expect((await ask(m2)).hooks).not.toContain("search_web")
    // one held to some sites (plugins#3224)
    expect((await ask([{ role: "user", content: "Only the docs." }], { tools: [{ type: "web_search", filters: { allowed_domains: ["docs.example.com"] } }] })).hooks).not.toContain("search_web")
    // a magpie that doesn't pass searches on, and the switch
    expect((await ask([{ role: "user", content: "Other chat." }], { web_search_options: {} }, {})).hooks).not.toContain("search_web")
    process.env.AGY_TUI_NATIVE_SEARCH = "0"
    try {
      expect((await ask([{ role: "user", content: "Third chat." }], { web_search_options: {} })).hooks).not.toContain("search_web")
    } finally {
      delete process.env.AGY_TUI_NATIVE_SEARCH
    }
  }, 60_000)
})
