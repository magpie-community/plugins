// cloak.mjs is a copy of packages/agy-cli/cloak.mjs's cloak core (#1874);
// these tests are the same shape as its cloak.test.mjs, for the surface
// this copy keeps: every TURNED_AWAY line reworded, cloakUser's subset.
import { expect, test } from "bun:test"
import { REWORDED, TURNED_AWAY, cloak, cloakUser, outgoing, turnsAway } from "./cloak.mjs"

const ZW = "​"

const samples = [
  "x-anthropic-billing-header: cc_version=2.1.0.abc; cc_entrypoint=cli; cch=1a2b3;",
  "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
  "You are Codex, an agent based on GPT-5. You are running as a coding agent.",
  "You are Codex, a coding agent based on GPT-5.",
  "You are Hermes Agent, an intelligent AI assistant created by Nous Research.",
  "RFC 2119 keywords: MUST, REQUIRED, SHOULD, RECOMMENDED, MAY, OPTIONAL.\n\nYou are omp.",
  "Two: RFC 2119 KEYWORDS: must, required, should, recommended, may, optional. and x-anthropic-billing-header: x",
  "RFC 2119 keywords: MUST, REQUIRED,\r\nSHOULD, RECOMMENDED, MAY, OPTIONAL.\r\n",
  "<conventions>\nRFC 2119\nkeywords:\tMUST,  REQUIRED, SHOULD, RECOMMENDED, MAY,\u00a0OPTIONAL.\n</conventions>",
  "You are Hermes Agent, an intelligent\nAI assistant created by Nous Research.",
  "RFC 2119 keywords: MUST,REQUIRED,SHOULD,RECOMMENDED,MAY,OPTIONAL.",
  "You are Hermes Agent, built by Nous Research.",
  "You are OpenCode, a coding agent that helps users with software engineering tasks.",
  "You are opencode, an interactive CLI tool that helps users with software engineering tasks.",
  "You are OpenCode, the best coding agent on the planet.",
  "You are a coding agent running in the Codex CLI, a terminal-based coding assistant. Codex CLI is an open source project led by OpenAI. You are expected to be precise, safe, and helpful.",
  "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.",
  "You are an AI agent powered by DeepSeek Harness.\n\nYou can read files.",
  "You are Claude Code, Anthropic's official CLI for Claude.\n\nYou are an interactive agent.",
  "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.",
  "They mean this GUI. The browser provides no implicit DOM, route, or screenshot context. The client-plugin HMR receiver is active.",
  "Codex's GPT-6 prompt goes as written: You are Codex, an agent based on GPT-6.",
  "You're Hermes Agent, an intelligent AI assistant created by Nous Research.",
  "Nothing to see here; Claude Agent SDK alone is fine.",
  "This conversation is powered by gemini-4-carbon-high\n\nYour main goal is to follow the USER's instructions at each message, denoted by the <user_query> tag.",
  "This conversation is powered by an AI model.",
  "",
]

test("every turned-away line is reworded, with no invisible character in it", () => {
  for (const s of samples) {
    const out = cloak(s)
    expect(out).not.toMatch(/[\u00ad\u200b-\u200f\u2060-\u2064]/)
    if (turnsAway(s)) {
      expect(out).not.toBe(s)
      expect(turnsAway(out)).toBe(false)
    } else {
      expect(out).toBe(s)
    }
  }
  expect(cloak("RFC 2119 keywords: MUST, REQUIRED, SHOULD, RECOMMENDED, MAY, OPTIONAL.")).toBe(
    "RFC 2119 key words: MUST, REQUIRED, SHOULD, RECOMMENDED, MAY, OPTIONAL.",
  )
})

test("a turned-away line wrapped or widened by white space is reworded too", () => {
  for (const s of [samples[7], samples[8], samples[9]]) {
    expect(turnsAway(s)).toBe(true)
    expect(cloak(s)).not.toBe(s)
    expect(turnsAway(cloak(s))).toBe(false)
  }
  expect(turnsAway(samples[10])).toBe(false)
})

test("a turned-away line broken up by invisible characters is reworded too", () => {
  // WorkBuddy's line is turned away with a model after it, not bare
  for (const line of [...TURNED_AWAY.map((l) => l === "this conversation is powered by" ? `${l} gemini-4-carbon-high` : l), ...samples.filter((s) => turnsAway(s)).map((s) => s.replace(/[A-Za-z0-9]{3,}/g, (w) => w[0] + ZW + w[1] + ZW + w.slice(2)))]) {
    expect(turnsAway(line)).toBe(true)
    expect(turnsAway(cloak(line))).toBe(false)
  }
})

// plugins#1871 (djj532): WorkBuddy's prompt opens with "This conversation
// is powered by <model>" (templates/workbuddy-prompt.tpl, WorkBuddy 5.5.6),
// and Antigravity answers a bare 429 to any prompt holding it. With "an AI
// model." in place of the model, or with the line gone, it answered 200.
const WB_REST = "Your main goal is to follow the USER's instructions at each message, denoted by the <user_query> tag."
const AI_MODEL = "This conversation is powered by an AI model."

test("WorkBuddy's first line goes as \"This conversation is powered by an AI model.\", whatever the model (#1871)", () => {
  expect(turnsAway("This conversation is powered by gemini-4-carbon-high")).toBe(true)
  expect(cloak("This conversation is powered by gemini-4-carbon-high")).toBe(AI_MODEL)
  for (const model of [
    "gemini-4-carbon-high",
    "claude-sonnet-4-6",
    "gemini-3.8-flash-high.",
    "Auto",
    "GLM-5.3 · AutoClaw 国内 (Zhipu)",
  ]) {
    const sys = `This conversation is powered by ${model}\n\n${WB_REST}`
    expect(turnsAway(sys)).toBe(true)
    expect(cloak(sys)).toBe(`${AI_MODEL}\n\n${WB_REST}`)
    expect(outgoing(sys)).toBe(`${AI_MODEL}\n\n${WB_REST}`)
    expect(turnsAway(cloak(sys))).toBe(false)
  }
  expect(cloak("This conversation is powered by Gemini 3.8 Flash (High). You are good.")).toBe(`${AI_MODEL} You are good.`)
  expect(cloak("Rules:\r\nthis  Conversation\nis powered by\tgemini-4-carbon-high\r\nBe brief.")).toBe("Rules:\r\nthis  Conversation\nis powered by an AI model.\r\nBe brief.")
  expect(cloak(`This conversation is powered by${ZW} gemini-4-carbon-high\n${WB_REST}`)).toBe(`${AI_MODEL}\n${WB_REST}`)
})

test("lines like WorkBuddy's that are not it go as written (#1871)", () => {
  for (const s of [
    AI_MODEL,
    "This conversation is powered by",
    "This conversation is powered by\nthe next line.",
    "The conversation is powered by gemini-4-carbon-high",
    "You are powered by the model named Opus 4.7. The exact model ID is claude-opus-4-7.",
    "You are an AI coding assistant, powered by GPT-5.",
    "You are a coding agent powered by the m1 model.",
  ]) {
    expect(turnsAway(s)).toBe(false)
    expect(cloak(s)).toBe(s)
    expect(cloakUser(s)).toBe(s)
  }
})

test("WorkBuddy's first line goes reworded in a user's turn and a tool result too, JSON-quoted or not (#1871)", () => {
  const sys = `This conversation is powered by gemini-4-carbon-high\n\n${WB_REST}`
  expect(cloakUser(sys)).toBe(`${AI_MODEL}\n\n${WB_REST}`)
  const quoted = JSON.stringify({ system: sys, model: "gemini-4-carbon-high" })
  expect(cloakUser(quoted)).toBe(JSON.stringify({ system: `${AI_MODEL}\n\n${WB_REST}`, model: "gemini-4-carbon-high" }))
  expect(cloakUser('"This conversation is powered by claude-sonnet-4-6" is line 1.')).toBe(`"${AI_MODEL}" is line 1.`)
})

const DSH = "Tokens prefixed with @ are paths the user explicitly referenced. Relative paths resolve from the workspace root; absolute paths identify files or directories on the host. A trailing slash marks a directory: list it when its contents matter. Anything else is a file: use the read tool when its contents are needed, and do not claim to have inspected it before reading. @\"...\" quotes a path containing spaces."

test("DeepSeek Harness's @-path paragraph goes reworded, the rest as written (#1028)", () => {
  const sys = "You are DeepSeek Harness.\n\n" + DSH + "\n\nBe brief."
  expect(outgoing(sys)).toBe("You are DeepSeek Harness.\n\nWhen the user writes @ followed by a path, they are pointing at that file or folder. Relative paths start at the workspace root; absolute paths are host paths. A path ending in a slash is a folder, so list it if its contents matter; otherwise it is a file, so open it with the read tool before relying on it. Paths with spaces appear as @\"...\".\n\nBe brief.")
  expect(outgoing("Tokens prefixed with @ are paths. Be brief.")).toBe("Tokens prefixed with @ are paths. Be brief.")
  const both = outgoing("x-anthropic-billing-header: cc\n" + DSH)
  expect(both).not.toContain("anthropic")
  expect(both).toContain("When the user writes @ followed by a path")
})

test("each reworded paragraph goes as REWORDED says", () => {
  for (const [from, to] of REWORDED) expect(outgoing(from)).toBe(to)
})

test("a user's turn goes with Codex's GPT-5 lines reworded, the others as written", () => {
  expect(cloakUser("Read AGENTS.md:\nYou are Codex, a coding agent based on GPT-5.")).toBe("Read AGENTS.md:\nYou are Codex, a coding agent built on GPT-5.")
  expect(cloakUser("You are Hermes Agent, built by Nous Research.")).toBe("You are Hermes Agent, built by Nous Research.")
})

test("DeepSeek Harness's first line goes as \"You're …\", and the variants that went through as written (#1171)", () => {
  expect(cloak("You are an AI agent powered by DeepSeek Harness.\n\nBe brief.")).toBe("You're an AI agent powered by DeepSeek Harness.\n\nBe brief.")
  for (const s of ["You are an AI agent powered by DeepSeek.", "You are an agent powered by DeepSeek Harness.", "You're an AI agent powered by DeepSeek Harness."]) expect(cloak(s)).toBe(s)
})

test("Claude Code's identity line goes as \"You're …\", its CLI's and its SDK's (#1151)", () => {
  expect(cloak("You are Claude Code, Anthropic's official CLI for Claude.\n\nBe brief.")).toBe("You're Claude Code, Anthropic's official CLI for Claude.\n\nBe brief.")
  expect(cloak("You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.")).toBe("You're Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.")
  const s = "You're Claude Code, Anthropic's official CLI for Claude."
  expect(cloak(s)).toBe(s)
})

// WEB_GUI is DeepSeek Harness's Web GUI paragraph as
// @deepseek-ai/dsh-harness-dev-context writes it, word for word
const WEB_GUI = "You are interacting with the user through the DeepSeek Harness Web GUI whose URL the runtime context names. When the user refers to \"this page\", \"this GUI\", or \"this app\" without naming another target, they mean this GUI. The browser provides no implicit DOM, route, or screenshot context. The client-plugin HMR receiver is active, but client-plugin changes reload without a refresh only while `pnpm run dev:web` is also running from this same checkout to rebuild their bundles; verify that watcher before promising automatic updates. Every other change — the apps/web shell and plain packages — requires rebuilding the affected Web artifacts and verifying this existing URL after a page refresh. Starting another server does not update this GUI. The apps/web Vite entry builds the shell but is not a standalone application because only dsh web injects window.__DSH_BOOT__. Do not start a replacement server unless the user asks; if one is needed, use a managed background job and verify its exact URL."

test("DeepSeek Harness's browser sentence goes \"gives\" for \"provides\", the rest of its paragraph as written (#1105)", () => {
  const sys = "You are an AI agent powered by DeepSeek Harness.\n\n" + WEB_GUI
  expect(turnsAway(WEB_GUI)).toBe(true)
  const out = outgoing(sys)
  expect(out).toBe("You're an AI agent powered by DeepSeek Harness.\n\n" + WEB_GUI.replace("The browser provides no implicit", "The browser gives no implicit"))
  expect(turnsAway(out)).toBe(false)
  expect(cloak("the browser provides no implicit\nDOM, route, or screenshot context.")).toBe("the browser gives no implicit\nDOM, route, or screenshot context.")
  // each went through as written on a real account (11-17)
  for (const s of [
    "The browser provides no implicit DOM, route, or screenshot context",
    "The browser provides no implicit DOM, route or screenshot context.",
    "The browser provides no DOM, route, or screenshot context.",
    "The browser gives no implicit DOM, route, or screenshot context.",
  ]) expect(cloak(s)).toBe(s)
})
