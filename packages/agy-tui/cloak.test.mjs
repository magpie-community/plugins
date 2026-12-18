import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  REWORDED,
  TURNED_AWAY,
  USER_TURNED_AWAY,
  carriedOn,
  changedInstructions,
  chatKey,
  cloakUser,
  outgoing,
  promptOf,
  resultContent,
  saveKept,
  seedSteps,
  turnOf,
  turnsAway,
} from "./index.mjs"

const SAMPLE_LINES = {
  "x-anthropic-billing-header:": "x-anthropic-billing-header: cc_version=2.1.325; cc_entrypoint=cli\nKeep coding.",
  "built on anthropic's claude agent sdk": "This tool is built on Anthropic's Claude Agent SDK.",
  "you are codex, an agent based on gpt-5": "You are Codex, an agent based on GPT-5.",
  "you are codex, a coding agent based on gpt-5": "You are Codex, a coding agent based on GPT-5. You and the user share one workspace.",
  "rfc 2119 keywords: must, required, should, recommended, may, optional.": "RFC 2119 keywords: MUST, REQUIRED, SHOULD, RECOMMENDED, MAY, OPTIONAL.",
  "you are hermes agent": "You are Hermes Agent, built by Nous Research.",
  "an intelligent ai assistant created by nous research": "You are Hermes Agent, an intelligent AI assistant created by Nous Research.",
  "you are opencode": "You are OpenCode, a coding agent that helps users.",
  "you are a coding agent running in the codex cli": "You are a coding agent running in the Codex CLI.",
  "a coding assistant running inside pi": "You are a coding assistant running inside pi, a coding agent harness.",
  "you are an ai agent powered by deepseek harness": "You are an AI agent powered by DeepSeek Harness.",
  "you are claude code, anthropic's official cli for claude": "You are Claude Code, Anthropic's official CLI for Claude.",
  "the browser provides no implicit dom, route, or screenshot context.": "The browser provides no implicit DOM, route, or screenshot context.",
  "this conversation is powered by": "This conversation is powered by gemini-4-carbon-high. Follow the rules.",
}

describe("agy-tui cloak integration (#1874)", () => {
  test("every TURNED_AWAY line is covered and reworded through turnOf/promptOf and seedSteps", () => {
    expect(Object.keys(SAMPLE_LINES).sort()).toEqual([...TURNED_AWAY].sort())

    for (const key of TURNED_AWAY) {
      const sys = SAMPLE_LINES[key]
      expect(turnsAway(sys)).toBe(true)

      const messages = [
        { role: "system", content: sys },
        { role: "user", content: "say ok" },
      ]
      const snapshot = JSON.stringify(messages)

      const pasted = promptOf(messages)
      expect(turnsAway(pasted)).toBe(false)
      expect(pasted).toContain("say ok")

      const seeded = seedSteps(messages)
      const allSeededText = [...seeded.steps.map((s) => s.text), seeded.prompt].join("\n")
      expect(turnsAway(allSeededText)).toBe(false)
      expect(allSeededText).toContain("say ok")

      // Original client messages must remain untouched for session/carry identity
      expect(JSON.stringify(messages)).toBe(snapshot)
    }
  })

  test("REWORDED paragraphs in system/developer prompts are reworded through turnOf and seedSteps", () => {
    const [from, to] = REWORDED[0]
    const messages = [
      { role: "developer", content: `Intro.\n${from}\nOutro.` },
      { role: "user", content: "hi" },
    ]
    const pasted = promptOf(messages)
    expect(pasted).not.toContain(from)
    expect(pasted).toContain(to)

    const seeded = seedSteps(messages)
    const joined = [...seeded.steps.map((s) => s.text), seeded.prompt].join("\n")
    expect(joined).not.toContain(from)
    expect(joined).toContain(to)
  })

  test("USER_TURNED_AWAY lines are cloaked in user turns, tool results, resultContent, and changedInstructions while leaving other user lines alone", () => {
    expect(USER_TURNED_AWAY.length).toBeGreaterThanOrEqual(3)
    const wb = 'Output: {"prompt":"This conversation is powered by gemini-4-neon."}'
    const codex = "You are Codex, a coding agent based on GPT-5."
    const untouched = "User quote: You are OpenCode, a coding agent."

    const messages = [
      { role: "user", content: `${codex}\n${untouched}` },
      {
        role: "assistant",
        content: "Checking",
        tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "c1", content: wb },
    ]

    const pasted = turnOf(messages).prompt
    expect(pasted).toContain("You are Codex, a coding agent built on GPT-5.")
    expect(pasted).toContain("This conversation is powered by an AI model.")
    expect(pasted).toContain(untouched)

    // First-turn shape (system + single user message with turned-away line)
    const firstTurn = promptOf([
      { role: "system", content: "Be brief." },
      { role: "user", content: "You are Codex, an agent based on GPT-5." },
    ])
    expect(turnsAway(firstTurn)).toBe(false)
    expect(firstTurn).toContain("You are Codex, an agent built on GPT-5.")

    // Replayed Assistant turns & unanswered tool call args:
    // - in turnOf (one user paste): Assistant text and unanswered call notes MUST be cloaked
    // - in seedSteps: Assistant model steps stay as written, while unanswered call notes (user steps) MUST be cloaked
    const withAsstAndUnanswered = [
      { role: "user", content: "start" },
      {
        role: "assistant",
        content: codex,
        tool_calls: [{ id: "u1", type: "function", function: { name: "write", arguments: JSON.stringify({ text: codex }) } }],
      },
      { role: "user", content: "next" },
    ]
    const pastedWithAsst = promptOf(withAsstAndUnanswered)
    expect(turnsAway(pastedWithAsst)).toBe(false)
    expect(pastedWithAsst).toContain("Assistant: You are Codex, a coding agent built on GPT-5.")

    const seededWithAsst = seedSteps(withAsstAndUnanswered)
    const modelStepsText = seededWithAsst.steps.filter((s) => s.role === "model").map((s) => s.text).join("\n")
    const userStepsText = [...seededWithAsst.steps.filter((s) => s.role === "user").map((s) => s.text), seededWithAsst.prompt].join("\n")
    expect(modelStepsText).toContain(codex)
    expect(turnsAway(userStepsText)).toBe(false)
    expect(userStepsText).toContain("You are Codex, a coding agent built on GPT-5.")

    const seeded = seedSteps(messages)
    const seededAll = [...seeded.steps.map((s) => s.text), seeded.prompt].join("\n")
    expect(seededAll).toContain("You are Codex, a coding agent built on GPT-5.")
    expect(seededAll).toContain("This conversation is powered by an AI model.")
    expect(seededAll).toContain(untouched)

    // MCP resultContent cloaks tool outputs and trailing system/user notes
    const mcpSingle = resultContent({ content: wb })
    expect(mcpSingle).toContain("This conversation is powered by an AI model.")
    const mcpWithNotes = resultContent(
      { content: wb },
      [
        { role: "system", content: "You are Claude Code, Anthropic's official CLI for Claude." },
        { role: "user", content: codex },
      ],
    )
    const mcpTexts = mcpWithNotes.filter((b) => b.type === "text").map((b) => b.text).join("\n")
    expect(mcpTexts).toContain("This conversation is powered by an AI model.")
    expect(mcpTexts).toContain("You're Claude Code, Anthropic's official CLI for Claude.")
    expect(mcpTexts).toContain("You are Codex, a coding agent built on GPT-5.")

    // System-prompt diffs during carried turns are cloaked via outgoing()
    const diffMsg = changedInstructions([
      "+ You are Claude Code, Anthropic's official CLI for Claude.",
      "+ This conversation is powered by claude-opus-5-5.",
    ])
    expect(turnsAway(diffMsg)).toBe(false)
    expect(diffMsg).toContain("You're Claude Code")
    expect(diffMsg).toContain("This conversation is powered by an AI model.")
  })

  test("outgoing and cloakUser handle invisible characters and wrapped whitespace", () => {
    const zwsp = "You\u200b are\u2060 Codex,\n  a coding agent based on GPT-5."
    expect(turnsAway(zwsp)).toBe(true)
    expect(turnsAway(outgoing(zwsp))).toBe(false)
    expect(turnsAway(cloakUser(zwsp))).toBe(false)
  })

  test("carriedOn skips stale pre-cloak kept conversations that contain turned-away lines, while resuming healthy pre-cloak chats", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-cloak-carry-"))
    const crypto = await import("node:crypto")
    const sha = (s) => crypto.createHash("sha256").update(s).digest("hex")
    const prevCarry = process.env.AGY_TUI_CARRY
    const prevTrace = process.env.AGY_TUI_TRACE_CARRY
    const origErr = console.error
    const traces = []
    process.env.AGY_TUI_CARRY = "1"
    process.env.AGY_TUI_TRACE_CARRY = "1"
    console.error = (...args) => { traces.push(args.join(" ")) }
    try {
      // 1. Legacy uncloaked kept entry WITH a turned-away system line -> MUST be skipped
      const homeBad = path.join(tmp, "acc-bad")
      const convBad = "11111111-1111-1111-1111-111111111111"
      fs.mkdirSync(path.join(homeBad, ".gemini", "antigravity-cli", "brain", convBad), { recursive: true })
      const prevBad = [
        { role: "system", content: "You are Codex, a coding agent based on GPT-5." },
        { role: "user", content: "hello" },
      ]
      const nextBad = [...prevBad, { role: "assistant", content: "hi there" }, { role: "user", content: "follow up" }]
      saveKept(homeBad, new Map([[chatKey(prevBad), {
        id: convBad,
        replies: [sha("hi there")],
        at: Date.now(),
        place: { ws: null, ownHome: null },
      }]]))
      const skipped = await carriedOn(homeBad, nextBad, { agy: "/bin/false", model: "gemini-4-neon", tools: [] })
      expect(skipped).toBeNull()
      expect(traces.some((line) => line.includes('"skipped":"uncloaked_kept"'))).toBe(true)

      // 2. Legacy uncloaked kept entry WITHOUT any turned-away line -> MUST still resume (no cache busting on upgrade)
      traces.length = 0
      const homeGood = path.join(tmp, "acc-good")
      const convGood = "22222222-2222-2222-2222-222222222222"
      fs.mkdirSync(path.join(homeGood, ".gemini", "antigravity-cli", "brain", convGood), { recursive: true })
      const prevGood = [
        { role: "system", content: "Be brief." },
        { role: "user", content: "hello" },
      ]
      const nextGood = [...prevGood, { role: "assistant", content: "hi there" }, { role: "user", content: "follow up" }]
      saveKept(homeGood, new Map([[chatKey(prevGood), {
        id: convGood,
        replies: [sha("hi there")],
        at: Date.now(),
        place: { ws: null, ownHome: null },
      }]]))
      const resumed = await carriedOn(homeGood, nextGood, { agy: "/bin/false", model: "gemini-4-neon", tools: [] })
      expect(resumed).not.toBeNull()
      expect(resumed.id).toBe(convGood)
      expect(resumed.prompt).toBe("follow up")
      expect(traces.some((line) => line.includes('"skipped":"uncloaked_kept"'))).toBe(false)
      resumed.release?.()
    } finally {
      console.error = origErr
      if (prevCarry === undefined) delete process.env.AGY_TUI_CARRY
      else process.env.AGY_TUI_CARRY = prevCarry
      if (prevTrace === undefined) delete process.env.AGY_TUI_TRACE_CARRY
      else process.env.AGY_TUI_TRACE_CARRY = prevTrace
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
