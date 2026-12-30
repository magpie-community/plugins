// Tests against test/fake-vibe-acp.mjs, a stand-in that speaks vibe-acp's
// protocol, and fake console and billing servers on 127.0.0.1. Nothing
// here reaches the network or a real Vibe.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mistral-vibe-test-"))
const LOG = path.join(tmp, "stub.log")
process.env.XDG_DATA_HOME = path.join(tmp, "data")
process.env.LOCALAPPDATA = path.join(tmp, "data")
process.env.VIBE_ACP_PATH = path.join(here, "test", "fake-vibe-acp.mjs")
process.env.VIBE_BRIDGE_STUB_LOG = LOG
// how long a model vibe-acp refuses waits for its catalog; a test that
// waits sets its own
process.env.VIBE_BRIDGE_CATALOG_WAIT_MS = "200"
// the user's own Vibe settings and key never reach the account's vibe-acp
process.env.VIBE_ACTIVE_MODEL = "users-own"
process.env.MISTRAL_API_KEY = "users-own-key"

const plugin = await import("./index.mjs")
const { Bridge, hooksToml } = await import("./relay.mjs")
const { readUsage, budgetWindow } = await import("./usage.mjs")
const { startSignIn, under } = await import("./signin.mjs")
const { ensureVibeAcp, installVibeAcp, assetFor, noteVibeVersion, resolveVibeAcp, olderOwnCopies, upgradeOwnCopy, dropLeftovers } = await import("./install.mjs")
const { findVibeAcp, dataDir, ownVibeAcpPath, vibeTooOld, VIBE_VERSION } = await import("./platform.mjs")
const { Writer, toolsOf, freshPrompt, hashMessages } = await import("./anthropic.mjs")

const servers = []
afterEach(() => plugin.closeBridge())
afterAll(() => {
  plugin.closeBridge()
  for (const s of servers) s.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

function stubLog() {
  try {
    return fs.readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
beforeAll(() => fs.rmSync(LOG, { force: true }))
afterEach(() => fs.rmSync(LOG, { force: true }))

async function waitFor(fn, ms = 5000) {
  const until = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > until) throw new Error("timed out waiting")
    await new Promise((r) => setTimeout(r, 20))
  }
}

// STARTS_MS bounds a test that starts more than one vibe-acp. Each start
// is a bun process plus initialize and session/new: under 100ms here, but bun's
// 5s default is three of them at 1.7s, which a loaded machine reaches.
// Injecting that delay into the fake's initialize reproduces #2116's red
// exactly: the cap test timed out at 5003ms, bun killed the vibe-acp still
// starting, and the request it was for got a 502 with no data: line.
const STARTS_MS = 30_000

const URL_ = "vibe://local/v1/messages"
function send(body, { key = "vibe-key-1", headers = {}, signal, url = URL_ } = {}) {
  return plugin.handle(url, { method: "POST", body: JSON.stringify(body), headers, signal }, key)
}

function events(text) {
  return text.split("\n\n").filter((b) => b.trim()).map((b) => {
    const data = b.split("\n").find((l) => l.startsWith("data: "))
    return JSON.parse(data.slice(6))
  })
}

function streamed(evs) {
  const out = { text: "", thinking: "", tools: [], stop: null }
  for (const e of evs) {
    if (e.type === "content_block_start" && e.content_block.type === "tool_use") out.tools.push({ ...e.content_block, json: "" })
    if (e.type === "content_block_delta") {
      if (e.delta.type === "text_delta") out.text += e.delta.text
      if (e.delta.type === "thinking_delta") out.thinking += e.delta.thinking
      if (e.delta.type === "input_json_delta") out.tools.at(-1).json += e.delta.partial_json
    }
    if (e.type === "message_delta") out.stop = e.delta.stop_reason
  }
  for (const t of out.tools) t.input = JSON.parse(t.json || "{}")
  return out
}

const SYSTEM = "You are a helpful assistant."

test("a turn runs in vibe-acp with the account's key, in the plugin's own home", async () => {
  const res = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, thinking: { type: "enabled", budget_tokens: 1024 }, messages: [{ role: "user", content: "SAY hello there" }] })
  expect(res.status).toBe(200)
  expect(res.headers.get("content-type")).toBe("text/event-stream")
  const out = streamed(events(await res.text()))
  expect(out.text).toBe("hello there")
  expect(out.thinking).toBe("thinking it over")
  expect(out.stop).toBe("end_turn")

  const start = stubLog().find((e) => e.kind === "start")
  expect(start.env.MISTRAL_API_KEY).toBe("vibe-key-1")
  expect(start.env.VIBE_HOME).toBe(path.join(dataDir(), "home"))
  expect(start.env.VIBE_SESSION_LOGGING__GENERATE_TITLES).toBe("false")
  expect(start.env.VIBE_SESSION_LOGGING__ENABLED).toBe("false")
  expect(start.env.VIBE_ENABLE_TELEMETRY).toBe("false")
  expect(start.env.VIBE_ACTIVE_MODEL).toBeUndefined()
  expect(start.cwd.startsWith(fs.realpathSync(os.tmpdir())) || start.cwd.startsWith(os.tmpdir())).toBe(true)
  const prompt = stubLog().find((e) => e.kind === "prompt")
  expect(prompt.mode).toBe("ask")
  expect(prompt.text).toContain(SYSTEM)
})

test("a request without streaming gets one JSON message", async () => {
  const res = await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: [{ role: "user", content: "SAY whole answer" }] })
  expect(res.status).toBe(200)
  const msg = await res.json()
  expect(msg.type).toBe("message")
  expect(msg.stop_reason).toBe("end_turn")
  expect(msg.content.filter((b) => b.type === "text").map((b) => b.text).join("")).toBe("whole answer")
  // thinking wasn't asked for, so none is given
  expect(msg.content.some((b) => b.type === "thinking")).toBe(false)
  expect(msg.usage.output_tokens).toBe(3)
})

test("a reply's cache counts reach the client, apart from the input", async () => {
  // Mistral counts a cache hit inside its input; Anthropic reports it apart,
  // so a client that adds them up bills the prompt once. The stub's CACHE
  // says how much of that input was read from and written to the cache.
  const res = await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: [{ role: "user", content: "CACHE 1000 900 0" }] })
  expect((await res.json()).usage).toEqual({ input_tokens: 100, output_tokens: 2, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 })
})

// the conversion itself, with no vibe-acp behind it
async function usageOf(usage, stream = false) {
  const w = new Writer({ stream, model: "mistral-medium-3.5" })
  w.end("end_turn", usage)
  const res = await w.ready
  return stream ? events(await res.text()).find((e) => e.type === "message_delta").usage : (await res.json()).usage
}

test("cache counts are taken out of the input, and never below zero", async () => {
  // a read and a write, both counted in the input Mistral reports
  expect(await usageOf({ input: 500, output: 2, cachedRead: 200, cachedWrite: 100 }))
    .toEqual({ input_tokens: 200, output_tokens: 2, cache_read_input_tokens: 200, cache_creation_input_tokens: 100 })
  // a reply that says nothing of its cache reports none, not a missing field
  expect(await usageOf({ input: 10, output: 3 }))
    .toEqual({ input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })
  // a count the provider oversells can't take the input below zero
  expect(await usageOf({ input: 100, output: 1, cachedRead: 90, cachedWrite: 90 }))
    .toEqual({ input_tokens: 0, output_tokens: 1, cache_read_input_tokens: 90, cache_creation_input_tokens: 10 })
  // the streamed message_delta carries the same counts
  expect(await usageOf({ input: 1000, output: 4, cachedRead: 900 }, true))
    .toEqual({ input_tokens: 100, output_tokens: 4, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 })
})

test("the next message of a conversation is prompted alone, in the same session", async () => {
  const first = [{ role: "user", content: "SAY one" }]
  const r1 = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: first })
  await r1.text()
  const r2 = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: [...first, { role: "assistant", content: [{ type: "text", text: "one" }] }, { role: "user", content: "SAY two" }] })
  expect(streamed(events(await r2.text())).text).toBe("two")
  const prompts = stubLog().filter((e) => e.kind === "prompt")
  expect(prompts.length).toBe(2)
  expect(prompts[1].sessionId).toBe(prompts[0].sessionId)
  expect(prompts[1].text).toBe("SAY two")
  expect(stubLog().filter((e) => e.kind === "start").length).toBe(1)
})

test("a conversation Vibe hasn't seen is sent whole, in a new session", async () => {
  const r = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: [
    { role: "user", content: "earlier question" },
    { role: "assistant", content: "earlier answer" },
    { role: "user", content: "SAY again" },
  ] })
  expect(streamed(events(await r.text())).text).toBe("again")
  const p = stubLog().find((e) => e.kind === "prompt")
  expect(p.text).toContain("earlier question")
  expect(p.text).toContain("earlier answer")
})

// CyberCaius on Discord (12-06): Claude Code's auto mode classifier, served
// by Vibe, read 0-9% of its ~44K prompts from the cache. It asks every few
// seconds with the same rules, the user's CLAUDE.md first and a transcript
// that grows in the middle, never a reply to its last answer, so every
// request started its conversation over in a new session: a new x-affinity,
// and nothing but Vibe's own system prompt read from Mistral's cache.
// Starting over rewinds the session in place, so its id stays.
const CLASSIFIER = "You are a security monitor for autonomous AI coding agents."
const classify = (actions) => [
  { role: "user", content: [{ type: "text", text: "The following is the user's CLAUDE.md configuration.\n<user_claude_md>\nbe careful\n</user_claude_md>" }] },
  { role: "user", content: [{ type: "text", text: "<transcript>\n" }, ...actions.map((a) => ({ type: "text", text: a + "\n" })), { type: "text", text: "</transcript>\n" }, { type: "text", text: "SAY <block>no" }] },
]

test("a conversation started over keeps its session, rewound, so Vibe's prompt cache affinity stays", async () => {
  const r1 = await send({ model: "mistral-medium-3.5", system: CLASSIFIER, messages: classify(["Bash: ls"]) })
  expect((await r1.json()).usage.output_tokens).toBe(3)
  const r2 = await send({ model: "mistral-medium-3.5", system: CLASSIFIER, messages: classify(["Bash: ls", "Bash: git status"]) })
  const m2 = await r2.json()
  expect(m2.content.map((b) => b.text).join("")).toBe("<block>no")
  // the second call's own tokens, not the session's totals
  expect(m2.usage).toEqual({ input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })

  const log = stubLog()
  const prompts = log.filter((e) => e.kind === "prompt")
  expect(prompts.length).toBe(2)
  expect(prompts[1].sessionId).toBe(prompts[0].sessionId)
  // the whole conversation again, into a session that holds none of the first
  expect(prompts[1].history).toBe(0)
  expect(prompts[1].text).toContain("Bash: git status")
  expect(prompts[1].mode).toBe("ask")
  expect(log.filter((e) => e.kind === "in" && e.method === "session/new").length).toBe(1)
  expect(log.filter((e) => e.kind === "in" && e.method === "session/close").length).toBe(0)
  expect(log.filter((e) => e.kind === "in" && e.method === "_rewind/to").length).toBe(1)
  expect(log.filter((e) => e.kind === "start").length).toBe(1)
})

test("a rewound session's responses report their own calls, not what came before", async () => {
  // Vibe's totals go on through a rewind; a response that ends with a
  // tool call reports what it read of them since the last response
  const tools = [{ name: "echo", description: "Echo", input_schema: { type: "object" } }]
  await (await send({ model: "mistral-medium-3.5", system: SYSTEM, tools, messages: [{ role: "user", content: "SAY a" }] })).json()
  const r = await send({ model: "mistral-medium-3.5", system: SYSTEM, tools, messages: [{ role: "user", content: "SAY a" }, { role: "user", content: 'TOOL echo {"text":"x"}' }] })
  const m = await r.json()
  expect(m.stop_reason).toBe("tool_use")
  expect(m.usage).toEqual({ input_tokens: 400, output_tokens: 20, cache_read_input_tokens: 600, cache_creation_input_tokens: 0 })
  const prompts = stubLog().filter((e) => e.kind === "prompt")
  expect(prompts[1].sessionId).toBe(prompts[0].sessionId)
  expect(prompts[1].history).toBe(0)
})

test("a vibe-acp that can't rewind starts a conversation over in a new session", async () => {
  process.env.VIBE_BRIDGE_STUB_NO_REWIND = "1"
  try {
    await (await send({ model: "mistral-medium-3.5", system: CLASSIFIER, messages: classify(["Bash: ls"]) })).json()
    const r2 = await send({ model: "mistral-medium-3.5", system: CLASSIFIER, messages: classify(["Bash: ls", "Bash: pwd"]) })
    expect((await r2.json()).content.map((b) => b.text).join("")).toBe("<block>no")
    const log = stubLog()
    const prompts = log.filter((e) => e.kind === "prompt")
    expect(prompts[1].sessionId).not.toBe(prompts[0].sessionId)
    expect(prompts[1].history).toBe(0)
    expect(prompts[1].mode).toBe("ask")
    expect(log.filter((e) => e.kind === "in" && e.method === "session/close").length).toBe(1)
  } finally {
    delete process.env.VIBE_BRIDGE_STUB_NO_REWIND
  }
})

// Claude Code names its session (magpie's X-Magpie-Session), and the
// requests of one session that aren't its main conversation start in
// ways of their own: the auto mode classifier without a CLAUDE.md puts
// the whole transcript in its first message (CyberCaius on Discord: a
// low cache hit rate with Claude Code).
const S1 = { "x-magpie-session": "6f1c2d3e-0000-4000-8000-000000000001" }
const transcript = (actions) => [{ role: "user", content: [{ type: "text", text: "<transcript>\nUser: fix the build\n" }, ...actions.map((a) => ({ type: "text", text: a + "\n" })), { type: "text", text: "</transcript>\n" }, { type: "text", text: "SAY <block>no" }] }]
const said = async (r) => (await r.json()).content.map((b) => b.text).join("")
const prompts = () => stubLog().filter((e) => e.kind === "prompt")
const started = () => stubLog().filter((e) => e.kind === "start").length

test("a session's requests are one conversation whatever their first message, so the classifier keeps one session", async () => {
  expect(await said(await send({ model: "mistral-medium-3.5", system: CLASSIFIER, messages: transcript(["Bash: ls"]) }, { headers: S1 }))).toBe("<block>no")
  expect(await said(await send({ model: "mistral-medium-3.5", system: CLASSIFIER, messages: transcript(["Bash: ls", "Bash: pwd"]) }, { headers: S1 }))).toBe("<block>no")
  const p = prompts()
  expect(p[1].sessionId).toBe(p[0].sessionId)
  expect(p[1].history).toBe(0)
  expect(p[1].text).toContain("Bash: pwd")
  expect(started()).toBe(1)
  expect(stubLog().filter((e) => e.kind === "in" && e.method === "_rewind/to").length).toBe(1)

  // another session, another subagent, another system prompt: apart
  await (await send({ model: "mistral-medium-3.5", system: CLASSIFIER, messages: transcript(["Bash: ls"]) }, { headers: { "x-magpie-session": "6f1c2d3e-0000-4000-8000-000000000002" } })).json()
  await (await send({ model: "mistral-medium-3.5", system: CLASSIFIER, messages: transcript(["Bash: ls"]) }, { headers: { ...S1, "x-magpie-subagent": "agent-a1" } })).json()
  await (await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: transcript(["Bash: ls"]) }, { headers: S1 })).json()
  const ids = new Set(prompts().map((e) => e.sessionId))
  expect(ids.size).toBe(4)
  expect(started()).toBe(4)
})

test("without a session, or with magpie's per-request one, the first message still tells conversations apart", async () => {
  for (const headers of [{}, { "x-magpie-session": "magpie-0123456789abcdef01234567" }]) {
    fs.rmSync(LOG, { force: true })
    plugin.closeBridge()
    await (await send({ model: "mistral-medium-3.5", system: CLASSIFIER, messages: transcript(["Bash: ls"]) }, { headers })).json()
    await (await send({ model: "mistral-medium-3.5", system: CLASSIFIER, messages: transcript(["Bash: ls", "Bash: pwd"]) }, { headers })).json()
    const p = prompts()
    expect(p[1].sessionId).not.toBe(p[0].sessionId)
    expect(started()).toBe(2)
  }
})

test("a side request made from the history goes on in the main session, and the main conversation's next message is still prompted alone", async () => {
  const u1 = { role: "user", content: "SAY one" }
  const a1 = { role: "assistant", content: [{ type: "text", text: "one" }] }
  expect(await said(await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: [u1] }, { headers: S1 }))).toBe("one")
  // Claude Code's prompt suggestion: the history, then its own ask
  expect(await said(await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: [u1, a1, { role: "user", content: "SAY maybe run the tests" }] }, { headers: S1 }))).toBe("maybe run the tests")
  // the user's real next message: the session is rewound to before the
  // suggestion, so it goes on from "one"
  expect(await said(await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: [u1, a1, { role: "user", content: "SAY two" }] }, { headers: S1 }))).toBe("two")
  const a2 = { role: "assistant", content: [{ type: "text", text: "two" }] }
  // a compaction made from the history the same way, then the next message
  expect(await said(await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: [u1, a1, { role: "user", content: "SAY two" }, a2, { role: "user", content: "SAY summary" }] }, { headers: S1 }))).toBe("summary")
  expect(await said(await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: [u1, a1, { role: "user", content: "SAY two" }, a2, { role: "user", content: "SAY three" }] }, { headers: S1 }))).toBe("three")

  const p = prompts()
  expect(p.map((e) => e.text)).toEqual([expect.stringContaining("SAY one"), "SAY maybe run the tests", "SAY two", "SAY summary", "SAY three"])
  expect(p.map((e) => e.history)).toEqual([0, 1, 1, 2, 2])
  expect(new Set(p.map((e) => e.sessionId)).size).toBe(1)
  expect(started()).toBe(1)
  expect(stubLog().filter((e) => e.kind === "in" && e.method === "_rewind/to").length).toBe(2)
})

test("two kinds of request of one session in turn don't wipe each other's session", async () => {
  const u1 = { role: "user", content: "SAY one" }
  const a1 = { role: "assistant", content: [{ type: "text", text: "one" }] }
  const u2 = { role: "user", content: "SAY two" }
  const a2 = { role: "assistant", content: [{ type: "text", text: "two" }] }
  await (await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: [u1] }, { headers: S1 })).json()
  // a request with the main system prompt that starts another way, and
  // comes again and again (a summary of the transcript, say)
  await (await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: transcript(["Bash: ls"]) }, { headers: S1 })).json()
  expect(await said(await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: [u1, a1, u2] }, { headers: S1 }))).toBe("two")
  await (await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: transcript(["Bash: ls", "Bash: pwd"]) }, { headers: S1 })).json()
  expect(await said(await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: [u1, a1, u2, a2, { role: "user", content: "SAY three" }] }, { headers: S1 }))).toBe("three")

  const p = prompts()
  const [m1, x1, m2, x2, m3] = p
  expect([m2.text, m3.text]).toEqual(["SAY two", "SAY three"])
  expect([m2.history, m3.history]).toEqual([1, 2])
  expect(m2.sessionId).toBe(m1.sessionId)
  expect(m3.sessionId).toBe(m1.sessionId)
  // the other kind started over in a session of its own, rewound
  expect(x1.sessionId).not.toBe(m1.sessionId)
  expect(x2.sessionId).toBe(x1.sessionId)
  expect(x2.history).toBe(0)
  expect(started()).toBe(2)
})

test("a side request while the main turn waits on its tools leaves that turn be", async () => {
  const tools = [{ name: "echo", description: "Echo", input_schema: { type: "object" } }]
  const messages = [{ role: "user", content: 'TOOL echo {"text":"hi"}' }]
  const out1 = streamed(events(await (await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools, messages }, { headers: S1 })).text()))
  expect(out1.stop).toBe("tool_use")
  // Claude Code's /btw, asked while the tool runs: the history and a question
  expect(await said(await send({ model: "mistral-medium-3.5", system: SYSTEM, tools, messages: [...messages, { role: "user", content: "SAY by the way" }] }, { headers: S1 }))).toBe("by the way")
  const id = out1.tools[0].id
  const out2 = streamed(events(await (await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools, messages: [
    ...messages,
    { role: "assistant", content: [{ type: "tool_use", id, name: "echo", input: { text: "hi" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text: "pong" }] }] },
  ] }, { headers: S1 })).text()))
  expect(out2.text).toBe("RESULT: pong")
  expect(stubLog().find((e) => e.kind === "permission").answer.outcome.optionId).toBe("allow_once")
})

test("a request while the session's conversation has a turn running goes to another vibe-acp", async () => {
  const ac = new AbortController()
  const slow = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: [{ role: "user", content: "SLOW" }] }, { headers: S1, signal: ac.signal })
  await waitFor(() => prompts().length === 1)
  expect(await said(await send({ model: "mistral-medium-3.5", system: SYSTEM, messages: [{ role: "user", content: "SAY meanwhile" }] }, { headers: S1 }))).toBe("meanwhile")
  const p = prompts()
  expect(p[1].sessionId).not.toBe(p[0].sessionId)
  expect(started()).toBe(2)
  ac.abort()
  await slow.text().catch(() => {})
})

test("a client whose tools run on another system is told to use that system's paths, not vibe-acp's folder", async () => {
  // magpie on Windows and the agent in WSL (a Discord report, 12-03):
  // vibe-acp runs in a Windows temp folder, and its project context would
  // put that folder's path in the system prompt as the project's, beside a
  // bash description for native Windows. The client's tools run in WSL.
  const system = "You are an agent.\nPrimary working directory: /home/caius/proj\nPlatform: linux\nShell: bash"
  const tools = [{ name: "Read", description: "Reads a file", input_schema: { type: "object", properties: { file_path: { type: "string" } } } }]
  const r = await send({ model: "mistral-medium-3.5", stream: true, system, tools, messages: [{ role: "user", content: "SAY ok" }] })
  expect(streamed(events(await r.text())).text).toBe("ok")
  const start = stubLog().find((e) => e.kind === "start")
  expect(start.env.VIBE_INCLUDE_PROJECT_CONTEXT).toBe("false")
  const p = stubLog().find((e) => e.kind === "prompt")
  expect(p.text).toContain("Primary working directory: /home/caius/proj")
  expect(p.text).toContain("They run on the user's computer, as the instructions above describe it")
  expect(p.text).not.toContain(start.cwd)
})

test.each(["same tool list", "omitted tool list"])("a client's tool is called through Vibe's question, and the turn goes on with its result (%s)", async (toolList) => {
  const tools = [{ name: "echo.tool", description: "Echo text", input_schema: { type: "object", properties: { text: { type: "string" } } } }]
  const messages = [{ role: "user", content: 'TOOL echo.tool {"text":"hi"}' }]
  const r1 = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools, messages })
  const out1 = streamed(events(await r1.text()))
  expect(out1.stop).toBe("tool_use")
  expect(out1.tools.length).toBe(1)
  expect(out1.tools[0].name).toBe("echo.tool")
  expect(out1.tools[0].input).toEqual({ text: "hi" })
  expect(stubLog().find((e) => e.kind === "tools").tools).toEqual(["echo_tool"])
  expect(stubLog().some((e) => e.kind === "permission")).toBe(false) // held

  const id = out1.tools[0].id
  const continuationTools = toolList === "same tool list" ? { tools } : {}
  const r2 = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, ...continuationTools, messages: [
    ...messages,
    { role: "assistant", content: [{ type: "tool_use", id, name: "echo.tool", input: { text: "hi" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text: "pong" }] }] },
  ] })
  const out2 = streamed(events(await r2.text()))
  expect(out2.text).toBe("RESULT: pong")
  expect(out2.stop).toBe("end_turn")
  const perm = stubLog().find((e) => e.kind === "permission")
  expect(perm.answer.outcome.optionId).toBe("allow_once")
  // one turn of Vibe's over both responses
  expect(stubLog().filter((e) => e.kind === "prompt").length).toBe(1)
})

test("a tool search continuation uses the expanded MCP tool list and replays the search result once", async () => {
  const schema = { type: "object", properties: { text: { type: "string" } } }
  const search = { name: "tool_search", description: "Find tools", input_schema: schema }
  const found = { name: "workspace.lookup", description: "Look up text", input_schema: schema }
  const body = { model: "mistral-medium-3.5", stream: true, system: SYSTEM }
  const searchInput = { text: "workspace tools" }
  const foundInput = { text: "README" }
  const user = { role: "user", content: `ON_REPLAY TOOL ${found.name} ${JSON.stringify(foundInput)}\nTOOL ${search.name} ${JSON.stringify(searchInput)}` }
  const r1 = await send({ ...body, tools: [search], messages: [user] }, { headers: S1 })
  expect(r1.status).toBe(200)
  const out1 = streamed(events(await r1.text()))
  expect(out1.stop).toBe("tool_use")
  expect(out1.tools).toEqual([expect.objectContaining({ name: search.name, input: searchInput })])
  expect(stubLog().find((e) => e.kind === "tools")?.tools).toEqual(["tool_search"])

  const searchId = out1.tools[0].id
  const searchResult = "Discovered workspace.lookup (search hit 731)"
  const image = { type: "image", source: { type: "base64", media_type: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5S0AAAAASUVORK5CYII=" } }
  const history = [
    user,
    { role: "assistant", content: [{ type: "tool_use", id: searchId, name: search.name, input: searchInput }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: searchId, content: [{ type: "text", text: searchResult }, image] }] },
  ]
  const tools = [search, found]
  const r2 = await send({ ...body, tools, messages: history }, { headers: S1 })
  expect(r2.status).toBe(200)
  const out2 = streamed(events(await r2.text()))
  expect(stubLog().filter((e) => e.kind === "tools").at(-1)?.tools.slice().sort()).toEqual(["tool_search", "workspace_lookup"])
  const replay = prompts().at(-1)
  expect(replay.text).toContain(`[tool result (${searchId}): ${searchResult}`)
  expect(replay.text.split(searchResult)).toHaveLength(2)
  expect(replay.images).toBe(1)
  expect(out2.stop).toBe("tool_use")
  expect(out2.tools).toEqual([expect.objectContaining({ name: found.name, input: foundInput })])

  const foundId = out2.tools[0].id
  expect(foundId).not.toBe(searchId)
  const r3 = await send({ ...body, tools, messages: [
    ...history,
    { role: "assistant", content: [{ type: "tool_use", id: foundId, name: found.name, input: foundInput }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: foundId, content: "Found README" }] },
  ] }, { headers: S1 })
  expect(r3.status).toBe(200)
  const out3 = streamed(events(await r3.text()))
  expect(out3.stop).toBe("end_turn")
  expect(out3.text).toBe("RESULT: Found README")
  // The old call was left behind. Only the newly discovered tool ran over MCP.
  const ran = stubLog().filter((e) => e.kind === "tool-result")
  expect(ran.map((e) => e.tool)).toEqual(["workspace_lookup"])
}, STARTS_MS)

test("a tool search continuation with a changed system clears the old waiting turn", async () => {
  const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome: path.join(tmp, "home-tool-search"), maxProcs: 1 })
  try {
    const schema = { type: "object", properties: { text: { type: "string" } } }
    const search = { name: "tool_search", description: "Find tools", input_schema: schema }
    const found = { name: "workspace.lookup", description: "Look up text", input_schema: schema }
    const user = { role: "user", content: 'ON_REPLAY TOOL workspace.lookup {"text":"README"}\nTOOL tool_search {"text":"workspace tools"}' }
    const options = { apiKey: "k" }
    const body = { model: "mistral-medium-3.5", stream: true, system: "SYS-A", tools: [search], messages: [user] }
    const first = await bridge.handle(body, options)
    expect(first.status).toBe(200)
    const searchCall = streamed(events(await first.text())).tools[0]
    expect(searchCall.name).toBe(search.name)
    const oldTurn = bridge.byToolUse.get(searchCall.id).turn
    expect(oldTurn.waiting).toBe(true)

    const next = await bridge.handle({ ...body, system: "SYS-B", tools: [search, found], messages: [
      user,
      { role: "assistant", content: [{ type: "tool_use", id: searchCall.id, name: searchCall.name, input: searchCall.input }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: searchCall.id, content: "Discovered workspace.lookup" }] },
    ] }, options)
    expect(next.status).toBe(200)
    const out = streamed(events(await next.text()))
    expect(oldTurn.waiting).toBe(false)
    expect(bridge.byToolUse.has(searchCall.id)).toBe(false)
    expect(oldTurn.conv.turn).toBeNull()
    expect(oldTurn.conv.proc).toBeNull()
    expect(out.stop).toBe("tool_use")
    expect(out.tools).toEqual([expect.objectContaining({ name: found.name, input: { text: "README" } })])
    expect(prompts().at(-1).text).toContain("SYS-B")
  } finally {
    bridge.close()
  }
}, STARTS_MS)

// what a streamed response reported: its message_delta's usage
const usageIn = (evs) => evs.find((e) => e.type === "message_delta").usage

// one Claude Code tool loop over a fresh conversation: the response with
// the tool call, then the one with the answer, then the next message
async function toolLoop() {
  const tools = [{ name: "echo", description: "Echo", input_schema: { type: "object" } }]
  const messages = [{ role: "user", content: 'TOOL echo {"text":"x"}' }]
  const r1 = streamed1(events(await (await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools, messages })).text()))
  const id = r1.out.tools[0].id
  const looped = [
    ...messages,
    { role: "assistant", content: [{ type: "tool_use", id, name: "echo", input: { text: "x" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "pong" }] },
  ]
  const r2 = streamed1(events(await (await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools, messages: looped })).text()))
  const r3 = streamed1(events(await (await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools, messages: [
    ...looped,
    { role: "assistant", content: [{ type: "text", text: r2.out.text }] },
    { role: "user", content: "SAY next" },
  ] })).text()))
  return [r1, r2, r3]
}
const streamed1 = (evs) => ({ out: streamed(evs), usage: usageIn(evs) })

test("two tool lists give two MCP server configs, so Vibe's tool cache can't hand one the other's tools", async () => {
  // Vibe caches a stdio server's tools/list for a day, keyed by the server's
  // config with its env values left out: two conversations whose servers
  // differ only in control port and token shared one entry, and a tool only
  // the second had (a subagent's structured_output) was never called
  const schema = { type: "object", properties: { text: { type: "string" } } }
  const a = [{ name: "read", description: "Read", input_schema: schema }]
  const b = [...a, { name: "structured_output", description: "Report", input_schema: schema }]
  await (await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools: a, messages: [{ role: "user", content: "SAY one" }] })).text()
  await (await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools: b, messages: [{ role: "user", content: "SAY two" }] })).text()
  const starts = stubLog().filter((e) => e.kind === "start")
  expect(starts.length).toBe(2)
  // what Vibe's cache key sees: the config, with the env's names only
  const keyed = (start) => {
    const [{ env, ...rest }] = JSON.parse(start.env.VIBE_MCP_SERVERS)
    return JSON.stringify({ ...rest, env_names: Object.keys(env).sort() })
  }
  expect(keyed(starts[0])).not.toBe(keyed(starts[1]))
})

test("each response of a tool loop reports its own model calls, their cache included", async () => {
  // CyberCaius on Discord: a subagent's requests showed no cache hit rate,
  // and the lead's went up and down. The responses that ended with tool
  // calls reported no tokens at all, and the turn's last one all of the
  // turn's calls. Vibe sends its session's totals after each call.
  const [r1, r2, r3] = await toolLoop()
  expect(r1.out.stop).toBe("tool_use")
  expect(r1.usage).toEqual({ input_tokens: 400, output_tokens: 20, cache_read_input_tokens: 600, cache_creation_input_tokens: 0 })
  expect(r2.out.stop).toBe("end_turn")
  expect(r2.usage).toEqual({ input_tokens: 100, output_tokens: 4, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 })
  // the next turn, in the same session, reports its own call alone
  expect(r3.out.text).toBe("next")
  expect(r3.usage).toEqual({ input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })
  const prompts = stubLog().filter((e) => e.kind === "prompt")
  expect(new Set(prompts.map((p) => p.sessionId)).size).toBe(1)
})

test("a call's usage that comes after its tool call went out is reported with the next response, once", async () => {
  process.env.VIBE_BRIDGE_STUB_LATE_USAGE = "1"
  try {
    const [r1, r2, r3] = await toolLoop()
    expect(r1.usage).toEqual({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })
    // both calls of the turn, as Vibe's usage for it says
    expect(r2.usage).toEqual({ input_tokens: 500, output_tokens: 24, cache_read_input_tokens: 1600, cache_creation_input_tokens: 0 })
    expect(r3.usage).toEqual({ input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })
  } finally {
    delete process.env.VIBE_BRIDGE_STUB_LATE_USAGE
  }
})

test("a call Vibe starts while the client runs the one before it is answered with the client's own result", async () => {
  // a program's second call came after the first had gone out, while no
  // response was open: the next response carried it at once (a 200 of no
  // tokens in a fifth of a second), and Vibe was told it "wasn't run"
  // before the client was even given it, so the client's result for it
  // found no turn waiting and went to a new session
  const tools = [{ name: "echo", description: "Echo", input_schema: { type: "object" } }]
  const messages = [{ role: "user", content: 'TWO echo {"text":"a"} {"text":"b"} 400' }]
  const r1 = streamed1(events(await (await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools, messages })).text()))
  expect(r1.out.stop).toBe("tool_use")
  expect(r1.out.tools.map((t) => t.input.text)).toEqual(["a"])
  // the second call's notice comes while the client runs the first
  await new Promise((r) => setTimeout(r, 600))
  const a = r1.out.tools[0]
  const m2 = [...messages,
    { role: "assistant", content: [{ type: "tool_use", id: a.id, name: "echo", input: a.input }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: a.id, content: "pong a" }] }]
  const r2 = streamed1(events(await (await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools, messages: m2 })).text()))
  expect(r2.out.stop).toBe("tool_use")
  expect(r2.out.tools.map((t) => t.input.text)).toEqual(["b"])
  const b = r2.out.tools[0]
  const m3 = [...m2,
    { role: "assistant", content: [{ type: "tool_use", id: b.id, name: "echo", input: b.input }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: b.id, content: "pong b" }] }]
  const r3 = streamed1(events(await (await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools, messages: m3 })).text()))
  expect(r3.out.stop).toBe("end_turn")
  expect(r3.out.text).toBe("RESULTS: pong a | pong b")
  // one session: the last result went back to the turn that asked for it
  expect(new Set(stubLog().filter((e) => e.kind === "prompt").map((p) => p.sessionId)).size).toBe(1)
})

test("Vibe's commit signature is left to the client", async () => {
  // CyberCaius on Discord: the agent had co-authoring turned off, and a
  // commit made through Vibe still ended "Co-Authored-By: Mistral Vibe".
  // Vibe's include_commit_signature (on by default) asks for it in its
  // system prompt; the commits are the client's
  const r = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: [{ role: "user", content: "SAY ok" }] })
  expect(streamed(events(await r.text())).text).toBe("ok")
  expect(stubLog().find((e) => e.kind === "start").env.VIBE_INCLUDE_COMMIT_SIGNATURE).toBe("false")
})

test("a tool of Vibe's own is refused", async () => {
  const res = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: [{ role: "user", content: "ASKBASH" }] })
  expect(streamed(events(await res.text())).text).toBe("bash: reject_once")
})

test("a request that leaves a tool call unanswered cancels that turn", async () => {
  const tools = [{ name: "echo", description: "Echo", input_schema: { type: "object" } }]
  const r1 = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools, messages: [{ role: "user", content: 'TOOL echo {"text":"x"}' }] })
  expect(streamed(events(await r1.text())).stop).toBe("tool_use")
  // the user edits their message and sends it again
  const r2 = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools, messages: [{ role: "user", content: 'TOOL echo {"text":"x"}' }] })
  expect(streamed(events(await r2.text())).stop).toBe("tool_use")
  const perms = await waitFor(() => stubLog().filter((e) => e.kind === "permission").length >= 1 && stubLog().filter((e) => e.kind === "permission"))
  expect(perms[0].answer.outcome.outcome).toBe("cancelled")
})

test("a client that goes away cancels Vibe's turn", async () => {
  const ac = new AbortController()
  const res = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: [{ role: "user", content: "SLOW" }] }, { signal: ac.signal })
  expect(res.status).toBe(200)
  const reader = res.body.getReader()
  await reader.read()
  ac.abort()
  await waitFor(() => stubLog().some((e) => e.kind === "in" && e.method === "session/cancel"))
})

test("an exhausted Vibe allowance is a 429 with when it resets, not retried", async () => {
  const res = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: [{ role: "user", content: "LIMIT" }] })
  expect(res.status).toBe(429)
  expect(res.headers.get("x-should-retry")).toBe("false")
  const secs = Number(res.headers.get("retry-after"))
  expect(secs > 3500 && secs <= 3600).toBe(true)
  expect((await res.json()).error.message).toContain("Vibe allowance")
})

test("a key Mistral refuses asks for a new sign-in", async () => {
  const res = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: [{ role: "user", content: "SAY hi" }] }, { key: "bad-key" })
  expect(res.status).toBe(401)
  expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
})

test("no key is a sign-in, with nothing started", async () => {
  const res = await send({ model: "mistral-medium-3.5", messages: [{ role: "user", content: "SAY hi" }] }, { key: "" })
  expect(res.status).toBe(401)
  expect(stubLog().length).toBe(0)
})

test("count_tokens is answered here, with nothing started", async () => {
  const res = await send({ model: "mistral-medium-3.5", messages: [{ role: "user", content: "x".repeat(400) }] }, { url: "vibe://local/v1/messages/count_tokens" })
  expect(res.status).toBe(200)
  expect((await res.json()).input_tokens > 100).toBe(true)
  expect(stubLog().length).toBe(0)
})

test("the model and its thinking level are set on the session", async () => {
  const r1 = await send({ model: "mistral-large-4-0", stream: true, system: SYSTEM, messages: [{ role: "user", content: "SAY a" }] }, { headers: { "x-magpie-effort": "low" } })
  await r1.text()
  const r2 = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM + " 2", thinking: { type: "disabled" }, messages: [{ role: "user", content: "SAY b" }] })
  await r2.text()
  const prompts = stubLog().filter((e) => e.kind === "prompt")
  expect([prompts[0].model, prompts[0].thinking]).toEqual(["mistral-large-4-0", "low"])
  expect([prompts[1].model, prompts[1].thinking]).toEqual(["mistral-medium-3.5", "off"])
  // the models the session offered are listed from now on
  const models = await plugin.modelList()
  expect(Object.keys(models).sort()).toEqual(["mistral-large-4-0", "mistral-medium-3.5"])
  expect(models[Symbol.for("magpie.fellBack")]).toBeUndefined()
  expect(Object.keys(models["mistral-medium-3.5"].variants).sort()).toEqual(["high", "none"])
})

// converse sends asks as one conversation, each turn continuing the last in
// the same session, so a level is only seen if the turn itself set it.
async function converse(model, tag, asks) {
  let messages = []
  for (const [i, [extra, headers]] of asks.entries()) {
    messages = [...messages, { role: "user", content: `SAY ${i}` }]
    const r = await send({ model, stream: true, system: `${SYSTEM} ${tag}`, ...extra, messages }, { headers })
    expect(r.status).toBe(200)
    await r.text()
    messages = [...messages, { role: "assistant", content: [{ type: "text", text: String(i) }] }]
  }
}
const thinkingSet = () => stubLog()
  .filter((e) => e.kind === "in" && e.method === "session/set_config_option" && e.params.configId === "thinking")
  .map((e) => e.params.value)

test("an Anthropic thinking budget alone sets the session's thinking level", async () => {
  const think = (t) => [{ thinking: t }, {}]
  const large = [
    // the default budget ladder: 1024 and 2048 low, 8192 medium, 16384 high, more max
    [think({ type: "enabled", budget_tokens: 1024 }), "low"],
    [think({ type: "enabled", budget_tokens: 8192 }), "medium"],
    // max on a model whose levels end at high is high
    [think({ type: "enabled", budget_tokens: 32000 }), "high"],
    [think({ type: "enabled", budget_tokens: 2048 }), "low"],
    [think({ type: "adaptive" }), "high"],
    [think({ type: "enabled", budget_tokens: 1024 }), "low"],
    [think({ type: "enabled", budget_tokens: 16384 }), "high"],
    [think({ type: "enabled", budget_tokens: 1024 }), "low"],
    // xhigh is max, and max on a model whose levels end at high is high
    [[{}, { "x-magpie-effort": "xhigh" }], "high"],
  ]
  const medium = [
    [think({ type: "disabled" }), "off"],
    // thinking asked for never lands on off when the model can think
    [think({ type: "enabled", budget_tokens: 1024 }), "high"],
    // a budget of 0 is no thinking
    [think({ type: "enabled", budget_tokens: 0 }), "off"],
    // an enabled block with no budget is high
    [think({ type: "enabled" }), "high"],
  ]
  await converse("mistral-large-4-0", "budget large", large.map(([ask]) => ask))
  await converse("mistral-medium-3.5", "budget medium", medium.map(([ask]) => ask))
  const prompts = stubLog().filter((e) => e.kind === "prompt")
  expect(prompts.map((p) => [p.model, p.thinking])).toEqual([
    ...large.map(([, level]) => ["mistral-large-4-0", level]),
    ...medium.map(([, level]) => ["mistral-medium-3.5", level]),
  ])
  // one session per conversation: every level was set by its own turn
  expect(new Set(prompts.slice(0, large.length).map((p) => p.sessionId)).size).toBe(1)
  expect(new Set(prompts.slice(large.length).map((p) => p.sessionId)).size).toBe(1)
  expect(thinkingSet()).toEqual(["low", "medium", "high", "low", "high", "low", "high", "low", "high", "off", "high", "off", "high"])
})

test("a model Vibe doesn't offer is a 400, not retried", async () => {
  const res = await send({ model: "gpt-5", stream: true, system: SYSTEM, messages: [{ role: "user", content: "SAY hi" }] })
  expect(res.status).toBe(400)
  expect(res.headers.get("x-should-retry")).toBe("false")
})

// ---- the account's model catalog (#1892), the models the reporter's
// account was offered: vibe-acp 3.2.0 downloads it into its VIBE_HOME a
// few seconds after its first session/new, with no config_option_update.
// test/model-catalog.json has the reporter's six ids, then two entries
// Vibe hides (a locked model, another provider) from Vibe's own
// tests/core/model_catalog/test_cache.py.
const CATALOG_FILE = path.join(here, "test", "model-catalog.json")
const REPORTED = ["deepseek-v4-1-flash-1017", "mistral-large-4-0", "mistral-medium-latest", "zai-glm-5-3", "zai-glm-5-3-flash", "zai-glm-5-3-flash-vibe-free"]

async function withCatalog(env, fn) {
  const files = [path.join(dataDir(), "home", "model_catalog_cache.json"), path.join(dataDir(), "models.json")]
  for (const f of files) fs.rmSync(f, { force: true })
  plugin.closeBridge()
  Object.assign(process.env, { VIBE_BRIDGE_STUB_CATALOG: CATALOG_FILE, ...env })
  const was = process.env.VIBE_BRIDGE_CATALOG_WAIT_MS
  try {
    await fn(files[0])
  } finally {
    plugin.closeBridge()
    for (const k of ["VIBE_BRIDGE_STUB_CATALOG", ...Object.keys(env)]) delete process.env[k]
    process.env.VIBE_BRIDGE_CATALOG_WAIT_MS = was
    for (const f of files) fs.rmSync(f, { force: true })
  }
}

test("modelList preserves the native effort order", async () => {
  await withCatalog({}, (cache) => {
    const payload = JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8"))
    const model = payload.models.find((m) => m.id === "deepseek-v4-1-flash-1017")
    model.parameters.reasoning = ["off", "low", "high", "max"]
    fs.mkdirSync(path.dirname(cache), { recursive: true })
    fs.writeFileSync(cache, JSON.stringify({
      account: { stored_at_timestamp: Math.floor(Date.now() / 1000), payload },
    }))

    const models = plugin.modelList()
    expect(Object.keys(models[model.id].variants)).toEqual(["none", "low", "high", "max"])
  })
})

test("a catalog model that offers off and max is given low, high and max", async () => {
  // vibe-acp 3.2.0's catalog: DeepSeek V4.1 Flash thinks off, low, high, max
  const file = path.join(tmp, "catalog-off-max.json")
  const payload = JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8"))
  payload.models.find((m) => m.id === "deepseek-v4-1-flash-1017").parameters.reasoning = ["off", "low", "high", "max"]
  fs.writeFileSync(file, JSON.stringify(payload))
  await withCatalog({ VIBE_BRIDGE_STUB_CATALOG: file, VIBE_BRIDGE_STUB_CATALOG_MS: "0", VIBE_BRIDGE_CATALOG_WAIT_MS: "8000" }, async () => {
    const asks = [
      [{ thinking: { type: "enabled", budget_tokens: 2048 } }, {}, "low"],
      [{ thinking: { type: "enabled", budget_tokens: 16384 } }, {}, "high"],
      [{ thinking: { type: "enabled", budget_tokens: 32768 } }, {}, "max"],
      [{ thinking: { type: "enabled", budget_tokens: 2048 } }, {}, "low"],
      [{}, { "x-magpie-effort": "max" }, "max"],
      [{ output_config: { effort: "medium" } }, {}, "high"],
      [{}, { "x-magpie-effort": "xhigh" }, "max"],
      [{ thinking: { type: "disabled" } }, {}, "off"],
    ]
    await converse("deepseek-v4-1-flash-1017", "off-max", asks.map(([extra, headers]) => [extra, headers]))
    const prompts = stubLog().filter((e) => e.kind === "prompt")
    expect(prompts.map((p) => [p.model, p.thinking])).toEqual(asks.map(([, , level]) => ["deepseek-v4-1-flash-1017", level]))
    expect(new Set(prompts.map((p) => p.sessionId)).size).toBe(1)
    expect(thinkingSet()).toEqual(asks.map(([, , level]) => level))
  })
}, 20_000)

test("the account's catalog, downloaded after the first session, is listed and served", async () => {
  await withCatalog({ VIBE_BRIDGE_STUB_CATALOG_MS: "100" }, async (cache) => {
    const first = [{ role: "user", content: "SAY one" }]
    const r1 = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: first })
    expect(streamed(events(await r1.text())).text).toBe("one")
    await waitFor(() => fs.existsSync(cache))

    const models = plugin.modelList()
    expect(Object.keys(models).sort()).toEqual(REPORTED)
    expect(models[Symbol.for("magpie.fellBack")]).toBeUndefined()
    const ds = models["deepseek-v4-1-flash-1017"]
    expect(ds.name).toBe("DeepSeek V4.1 Flash (Mistral Hosted)")
    expect(ds.limit.context).toBe(1_048_576)
    expect(Object.keys(ds.variants).sort()).toEqual(["high", "low", "medium", "none"])
    expect(models["zai-glm-5-3"].capabilities.input.image).toBe(false)

    // the same session, which offered two models and said nothing since
    const r2 = await send({ model: "deepseek-v4-1-flash-1017", stream: true, system: SYSTEM, messages: [
      ...first, { role: "assistant", content: [{ type: "text", text: "one" }] }, { role: "user", content: "SAY two" },
    ] })
    expect(r2.status).toBe(200)
    expect(streamed(events(await r2.text())).text).toBe("two")
    const prompts = stubLog().filter((e) => e.kind === "prompt")
    expect(prompts.map((p) => p.model)).toEqual(["mistral-medium-3.5", "deepseek-v4-1-flash-1017"])
    expect(prompts[1].sessionId).toBe(prompts[0].sessionId)
  })
})

test("a first request for a catalog model waits for vibe-acp's catalog", async () => {
  await withCatalog({ VIBE_BRIDGE_STUB_CATALOG_MS: "200", VIBE_BRIDGE_CATALOG_WAIT_MS: "8000" }, async () => {
    const r = await send({ model: "deepseek-v4-1-flash-1017", stream: true, system: SYSTEM, messages: [{ role: "user", content: "SAY ds" }] })
    expect(r.status).toBe(200)
    expect(streamed(events(await r.text())).text).toBe("ds")
    expect(stubLog().find((e) => e.kind === "prompt").model).toBe("deepseek-v4-1-flash-1017")
    // asked for before the catalog came, and again once it had
    const asked = () => stubLog().filter((e) => e.kind === "in" && e.method === "session/set_config_option" && e.params.configId === "model")
    expect(asked().map((e) => e.params.value)).toEqual(["deepseek-v4-1-flash-1017", "deepseek-v4-1-flash-1017"])
    // once the catalog is there, a model it doesn't have is refused, asked once
    const bad = await send({ model: "gpt-5", stream: true, system: SYSTEM + " 2", messages: [{ role: "user", content: "SAY no" }] })
    expect(bad.status).toBe(400)
    expect(asked().filter((e) => e.params.value === "gpt-5").length).toBe(1)
  })
}, 20_000)

test("options vibe-acp changes mid-session are kept", async () => {
  await withCatalog({ VIBE_BRIDGE_STUB_CATALOG_MS: "50", VIBE_BRIDGE_STUB_CATALOG_NOTIFY: "1" }, async () => {
    const r = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: [{ role: "user", content: "SAY hi" }] })
    await r.text()
    const kept = await waitFor(() => {
      try {
        const list = JSON.parse(fs.readFileSync(path.join(dataDir(), "models.json"), "utf8")).models
        return list?.length === REPORTED.length && list
      } catch {
        return null
      }
    })
    expect(kept.map((m) => m.id).sort()).toEqual(REPORTED)
  })
}, 15_000)

test("Vibe's catalog cache is read as Vibe reads it", () => {
  const file = path.join(tmp, "catalog-cache.json")
  const payload = JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8"))
  const now = Date.now()
  const at = Math.floor(now / 1000)
  // an entry past Vibe's 30 days is one Vibe doesn't use
  fs.writeFileSync(file, JSON.stringify({
    old: { stored_at_timestamp: at - 31 * 86400, payload },
    other: { stored_at_timestamp: at, payload: { models: payload.models.filter((m) => m.id === "zai-glm-5-3") } },
  }))
  expect(plugin.readCatalog(file, now).map((m) => m.id)).toEqual(["zai-glm-5-3"])
  // every account signed in here, a locked model and another provider's left out
  fs.writeFileSync(file, JSON.stringify({ a: { stored_at_timestamp: at, payload }, b: { stored_at_timestamp: at - 10, payload } }))
  expect(plugin.readCatalog(file, now).map((m) => m.id).sort()).toEqual(REPORTED)
  // one being written: the last one read stands
  fs.writeFileSync(file, '{"a":{"stored_at_timestamp":')
  expect(plugin.readCatalog(file, now).length).toBe(REPORTED.length)
  fs.rmSync(file)
  expect(plugin.readCatalog(file, now)).toBeNull()
})

// ---- the catalog read at listing time (dalek on Discord): a fresh sign-in
// listed only Vibe's two built-in models, since vibe-acp downloads the
// catalog only after a first conversation. The models hook now reads it as
// Vibe does, from a fake Mistral on 127.0.0.1.
async function catalogServer(answer) {
  const seen = []
  const base = await serve((req, res) => {
    seen.push([req.method, req.url, req.headers.authorization])
    const [status, body] = answer(req)
    res.writeHead(status, { "Content-Type": "application/json" }).end(typeof body === "string" ? body : JSON.stringify(body))
  })
  return { base: base + "/v1", seen }
}

// fresh: a module of its own, with no models an earlier test's session
// offered held in memory
let instances = 0
async function withCatalogAPI(answer, fn, { fresh = false } = {}) {
  const { base, seen } = await catalogServer(answer)
  const mod = fresh ? await import(`./index.mjs?catalog-${++instances}`) : plugin
  await withCatalog({ VIBE_BRIDGE_API: base }, async (cache) => {
    // no download by vibe-acp: what is listed is what the hook read
    delete process.env.VIBE_BRIDGE_STUB_CATALOG
    await fn({ seen, cache, mod, hooks: await mod.MistralVibePlugin() })
  })
}

const CATALOG_BODY = fs.readFileSync(CATALOG_FILE, "utf8")

test("a fresh sign-in lists the account's catalog before any conversation, and vibe-acp offers it at once", async () => {
  await withCatalogAPI(() => [200, CATALOG_BODY], async ({ seen, cache, hooks }) => {
    const models = await hooks.provider.models({}, { auth: { type: "api", key: "vibe-key-1" } })
    expect(Object.keys(models).sort()).toEqual(REPORTED)
    expect(models[Symbol.for("magpie.fellBack")]).toBeUndefined()
    expect(models["deepseek-v4-1-flash-1017"].limit.context).toBe(1_048_576)
    // asked as Vibe asks, with the account's key
    expect(seen).toEqual([["GET", "/v1/model-catalog?surface=vibe-code", "Bearer vibe-key-1"]])
    // kept where vibe-acp keeps it, under the key's principal
    const entries = JSON.parse(fs.readFileSync(cache, "utf8"))
    expect(Object.keys(entries)).toEqual([plugin.principalOf("vibe-key-1")])
    expect(entries[plugin.principalOf("vibe-key-1")].payload.models.length).toBe(JSON.parse(CATALOG_BODY).models.length)

    // the first request for a catalog model is served in its first session,
    // asked for once, with no wait for a download
    const r = await send({ model: "deepseek-v4-1-flash-1017", stream: true, system: SYSTEM, messages: [{ role: "user", content: "SAY ds" }] })
    expect(r.status).toBe(200)
    expect(streamed(events(await r.text())).text).toBe("ds")
    const asked = stubLog().filter((e) => e.kind === "in" && e.method === "session/set_config_option" && e.params.configId === "model")
    expect(asked.map((e) => e.params.value)).toEqual(["deepseek-v4-1-flash-1017"])

    // listed again within Vibe's 10 minutes: not asked again, unless the
    // user asks for the list (Fetch models)
    await hooks.provider.models({}, { auth: { type: "api", key: "vibe-key-1" } })
    expect(seen.length).toBe(1)
    await hooks.provider.models({}, { auth: { type: "api", key: "vibe-key-1" }, refresh: true })
    expect(seen.length).toBe(2)
  })
}, STARTS_MS)

test("a catalog Mistral won't give leaves the built-in models, saying why", async () => {
  await withCatalogAPI(() => [503, "{}"], async ({ seen, cache, hooks }) => {
    const models = await hooks.provider.models({}, { auth: { type: "api", key: "vibe-key-1" } })
    expect(Object.keys(models).sort()).toEqual(["mistral-large-4-0", "mistral-medium-3.5"])
    expect(models[Symbol.for("magpie.fellBack")]).toBe(true)
    expect(models[Symbol.for("magpie.fellBackWhy")]).toContain("503")
    expect(seen.length).toBe(1)
    expect(fs.existsSync(cache)).toBe(false)
  }, { fresh: true })
  // a body that isn't a catalog is never kept
  await withCatalogAPI(() => [200, { error: "nope" }], async ({ cache, hooks }) => {
    const models = await hooks.provider.models({}, { auth: { type: "api", key: "vibe-key-1" } })
    expect(models[Symbol.for("magpie.fellBackWhy")]).toContain("isn't one")
    expect(fs.existsSync(cache)).toBe(false)
  }, { fresh: true })
})

test("an account whose catalog has nothing runnable here lists Vibe's built-in models, not as a fallback", async () => {
  const locked = { models: JSON.parse(CATALOG_BODY).models.filter((m) => m.requires != null || (m.provider ?? "mistral") !== "mistral") }
  await withCatalogAPI(() => [200, locked], async ({ hooks }) => {
    const models = await hooks.provider.models({}, { auth: { type: "api", key: "vibe-key-1" } })
    expect(Object.keys(models).sort()).toEqual(["mistral-large-4-0", "mistral-medium-3.5"])
    expect(models[Symbol.for("magpie.fellBack")]).toBeUndefined()
  }, { fresh: true })
})

// ---- gandli on X: "6 个模型中有 6 个没有响应；mistral-large-4-0：400 ·
// Mistral Vibe: Unknown model: mistral-large-4-0. Available:
// mistral-medium-3.5". The account's catalog listed six models, and the
// vibe-acp that ran them offered one, not among them.
test("the models listed are the ones the running vibe-acp offers, not the catalog's it can't run (gandli on X)", async () => {
  let body = CATALOG_BODY
  await withCatalogAPI(() => [200, body], async ({ hooks, mod }) => {
    process.env.VIBE_BRIDGE_STUB_MEDIUM_ONLY = "1"
    const auth = { auth: { type: "api", key: "vibe-key-1" } }
    const ask = (model, text) => mod.handle(URL_, { method: "POST", body: JSON.stringify({ model, stream: true, system: SYSTEM, messages: [{ role: "user", content: `SAY ${text}` }] }) }, "vibe-key-1")
    try {
      // before any conversation the catalog is all there is to go by
      expect(Object.keys(await hooks.provider.models({}, auth)).sort()).toEqual(REPORTED)
      const r = await ask("mistral-large-4-0", "large")
      expect(r.status).toBe(400)
      expect(await r.text()).toContain("Mistral Vibe: Unknown model: mistral-large-4-0. Available: mistral-medium-3.5")
      // from then on, what that vibe-acp offered, the catalog read again or not
      for (const refresh of [false, true]) {
        const models = await hooks.provider.models({}, { ...auth, refresh })
        expect(Object.keys(models)).toEqual(["mistral-medium-3.5"])
        expect(models[Symbol.for("magpie.fellBack")]).toBeUndefined()
        // the catalog's entry it is an alias of gives its window and levels
        expect(models["mistral-medium-3.5"].limit.context).toBe(262_144)
        expect(Object.keys(models["mistral-medium-3.5"].variants).sort()).toEqual(["high", "none"])
      }
      const ok = await ask("mistral-medium-3.5", "medium")
      expect(ok.status).toBe(200)
      expect(streamed(events(await ok.text())).text).toBe("medium")
      // a catalog that changed is listed until a session offers against it
      const more = JSON.parse(CATALOG_BODY)
      more.models.push({ ...more.models[0], id: "mistral-large-5", label: "Mistral Large 5" })
      body = JSON.stringify(more)
      expect(Object.keys(await hooks.provider.models({}, { ...auth, refresh: true }))).toContain("mistral-large-5")
      const again = await ask("mistral-large-5", "five")
      expect(again.status).toBe(400)
      expect(Object.keys(await hooks.provider.models({}, auth))).toEqual(["mistral-medium-3.5"])
    } finally {
      delete process.env.VIBE_BRIDGE_STUB_MEDIUM_ONLY
      mod.closeBridge()
    }
  }, { fresh: true })
}, STARTS_MS)

// a vibe-acp that reads the catalog offers all of it, so all of it is listed
test("a vibe-acp that offers the account's catalog has all of it listed", async () => {
  await withCatalogAPI(() => [200, CATALOG_BODY], async ({ hooks, mod }) => {
    const auth = { auth: { type: "api", key: "vibe-key-1" } }
    try {
      await hooks.provider.models({}, auth)
      const r = await mod.handle(URL_, { method: "POST", body: JSON.stringify({ model: "zai-glm-5-3", stream: true, system: SYSTEM, messages: [{ role: "user", content: "SAY glm" }] }) }, "vibe-key-1")
      expect(r.status).toBe(200)
      await r.text()
      const models = await hooks.provider.models({}, { ...auth, refresh: true })
      expect(Object.keys(models).sort()).toEqual(REPORTED)
      expect(models["deepseek-v4-1-flash-1017"].limit.context).toBe(1_048_576)
      expect(models["zai-glm-5-3"].capabilities.input.image).toBe(false)
    } finally {
      mod.closeBridge()
    }
  }, { fresh: true })
}, STARTS_MS)

test("listing without a sign-in asks Mistral nothing", async () => {
  await withCatalogAPI(() => [200, CATALOG_BODY], async ({ seen, hooks }) => {
    const models = await hooks.provider.models({}, {})
    expect(Object.keys(models).sort()).toEqual(["mistral-large-4-0", "mistral-medium-3.5"])
    expect(models[Symbol.for("magpie.fellBack")]).toBe(true)
    expect(seen.length).toBe(0)
  }, { fresh: true })
})

test("a message that starts with a slash isn't a Vibe command", async () => {
  const res = await send({ model: "mistral-medium-3.5", stream: true, messages: [{ role: "user", content: "/compact" }] })
  await res.text()
  const p = stubLog().find((e) => e.kind === "prompt")
  expect(p.text.trim().startsWith("/")).toBe(false)
})

test("the idle vibe-acp goes when there are more conversations than the cap", async () => {
  const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome: path.join(tmp, "home2"), maxProcs: 1 })
  try {
    const go = async (text) => (await bridge.handle({ model: "mistral-medium-3.5", stream: true, system: text, messages: [{ role: "user", content: `SAY ${text}` }] }, { apiKey: "k" })).text()
    await go("first")
    await go("second")
    const live = [...bridge.convs.values()].filter((c) => c.proc)
    expect(live.length).toBe(1)
    expect(stubLog().filter((e) => e.kind === "start").length).toBe(2)
  } finally {
    bridge.close()
  }
}, STARTS_MS)

// CyberCaius on Discord (12-04): a main agent's 40.1K prompt read 7.97%
// from the cache, ~3.2K, Vibe's own system prompt: its conversation had
// been sent whole into a new session. Vibe's prompt cache follows the
// session (x-affinity), so a conversation keeps its session through a
// pause longer than a one-off ask's wait, and a client's side asks (a
// title and a suggestion each turn) never push it out.
test("a conversation that went on, or an agent's, keeps its session through a long pause", async () => {
  const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome: path.join(tmp, "home3"), idleMs: 60_000 })
  try {
    const ask = async (system, messages, tools) => streamed(events(await (await bridge.handle({ model: "mistral-medium-3.5", stream: true, system, tools, messages }, { apiKey: "k" })).text())).text
    const chat = [{ role: "user", content: "SAY one" }]
    await ask(SYSTEM, chat)
    chat.push({ role: "assistant", content: [{ type: "text", text: "one" }] }, { role: "user", content: "SAY two" })
    await ask(SYSTEM, chat)
    const tools = [{ name: "Read", description: "Reads a file", input_schema: { type: "object", properties: { file_path: { type: "string" } } } }]
    const agent = [{ role: "user", content: "SAY a" }]
    await ask("You are an agent.", agent, tools)
    await ask("Generate a title.", [{ role: "user", content: "SAY a title" }])
    expect(stubLog().filter((e) => e.kind === "start").length).toBe(3)

    // longer than a one-off ask waits, well short of an hour
    bridge.reap(Date.now() + 5 * 60_000)
    const live = [...bridge.convs.values()].filter((c) => c.proc)
    expect(live.length).toBe(2)

    chat.push({ role: "assistant", content: [{ type: "text", text: "two" }] }, { role: "user", content: "SAY three" })
    expect(await ask(SYSTEM, chat)).toBe("three")
    agent.push({ role: "assistant", content: [{ type: "text", text: "a" }] }, { role: "user", content: "SAY b" })
    expect(await ask("You are an agent.", agent, tools)).toBe("b")
    const prompts = stubLog().filter((e) => e.kind === "prompt")
    expect(prompts.map((p) => p.text).slice(-2)).toEqual(["SAY three", "SAY b"])
    expect(prompts.at(-2).sessionId).toBe(prompts[0].sessionId)
    expect(prompts.at(-1).sessionId).toBe(prompts[2].sessionId)
    expect(stubLog().filter((e) => e.kind === "start").length).toBe(3)

    // an hour on, they go too
    bridge.reap(Date.now() + 61 * 60_000)
    expect([...bridge.convs.values()].filter((c) => c.proc).length).toBe(0)
  } finally {
    bridge.close()
  }
}, STARTS_MS)

test("at the cap, an ask made once goes before a conversation that went on", async () => {
  const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome: path.join(tmp, "home4"), maxProcs: 2 })
  try {
    const ask = async (system, messages) => streamed(events(await (await bridge.handle({ model: "mistral-medium-3.5", stream: true, system, messages }, { apiKey: "k" })).text())).text
    const chat = [{ role: "user", content: "SAY one" }]
    await ask(SYSTEM, chat)
    chat.push({ role: "assistant", content: [{ type: "text", text: "one" }] }, { role: "user", content: "SAY two" })
    await ask(SYSTEM, chat)
    // a client's title and suggestion asks, after the conversation's turn
    await ask("Generate a title.", [{ role: "user", content: "SAY a title" }])
    await ask("Suggest the next prompt.", [{ role: "user", content: "SAY a suggestion" }])
    chat.push({ role: "assistant", content: [{ type: "text", text: "two" }] }, { role: "user", content: "SAY three" })
    expect(await ask(SYSTEM, chat)).toBe("three")
    const prompts = stubLog().filter((e) => e.kind === "prompt")
    expect(prompts.at(-1).text).toBe("SAY three")
    expect(prompts.at(-1).sessionId).toBe(prompts[0].sessionId)
    expect(stubLog().filter((e) => e.kind === "start").length).toBe(3)
  } finally {
    bridge.close()
  }
}, STARTS_MS)

// Fei on Discord (12-19): a 2 GB server ran out of memory when
// concurrent conversations each started a vibe-acp, VIBE_BRIDGE_MAX_PROCS
// only putting idle ones away. The cap holds while every one is busy: a
// request waits for a turn to end, or takes the vibe-acp of a turn that
// waits on the client's tool results.
test("at the cap, a request waits while every vibe-acp answers, then starts one", async () => {
  const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome: path.join(tmp, "home-cap-busy"), maxProcs: 1, reclaimMs: 100 })
  try {
    const ac = new AbortController()
    const slow = await bridge.handle({ model: "mistral-medium-3.5", stream: true, system: "ONE", messages: [{ role: "user", content: "SLOW" }] }, { apiKey: "k", signal: ac.signal })
    const slowText = slow.text()
    let answered = false
    const next = bridge.handle({ model: "mistral-medium-3.5", stream: true, system: "TWO", messages: [{ role: "user", content: "SAY two" }] }, { apiKey: "k" })
      .then(async (r) => { answered = true; return streamed(events(await r.text())).text })
    // longer than reclaimMs: a turn that answers is never taken
    await new Promise((r) => setTimeout(r, 600))
    expect(answered).toBe(false)
    expect(stubLog().filter((e) => e.kind === "start").length).toBe(1)
    expect([...bridge.convs.values()].filter((c) => c.proc).length).toBe(1)
    ac.abort()
    await slowText.catch(() => {})
    expect(await next).toBe("two")
    expect(stubLog().filter((e) => e.kind === "start").length).toBe(2)
    expect([...bridge.convs.values()].filter((c) => c.proc).length).toBe(1)
  } finally {
    bridge.close()
  }
}, STARTS_MS)

test("at the cap, a turn waiting on the client's tool results gives its vibe-acp up", async () => {
  const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome: path.join(tmp, "home-cap-wait"), maxProcs: 1, reclaimMs: 100 })
  try {
    const schema = { type: "object", properties: { text: { type: "string" } } }
    const tools = [{ name: "lookup", description: "Look up text", input_schema: schema }]
    const first = streamed(events(await (await bridge.handle({ model: "mistral-medium-3.5", stream: true, system: "MAIN", tools, messages: [{ role: "user", content: 'TOOL lookup {"text":"a"}' }] }, { apiKey: "k" })).text()))
    expect(first.stop).toBe("tool_use")
    const main = [...bridge.convs.values()].find((c) => c.turn)
    expect(main.turn.waiting).toBe(true)
    // the subagent the main agent waits on
    const sub = await bridge.handle({ model: "mistral-medium-3.5", stream: true, system: "SUB", messages: [{ role: "user", content: "SAY sub" }] }, { apiKey: "k" })
    expect(streamed(events(await sub.text())).text).toBe("sub")
    expect(main.proc).toBe(null)
    expect(bridge.byToolUse.size).toBe(0)
    expect([...bridge.convs.values()].filter((c) => c.proc).length).toBe(1)
  } finally {
    bridge.close()
  }
}, STARTS_MS)

test("a request that ends while it waits at the cap starts nothing", async () => {
  const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome: path.join(tmp, "home-cap-gone"), maxProcs: 1, reclaimMs: 100 })
  try {
    const ac = new AbortController()
    const slow = await bridge.handle({ model: "mistral-medium-3.5", stream: true, system: "ONE", messages: [{ role: "user", content: "SLOW" }] }, { apiKey: "k", signal: ac.signal })
    const slowText = slow.text()
    const gone = new AbortController()
    const next = bridge.handle({ model: "mistral-medium-3.5", stream: false, system: "TWO", messages: [{ role: "user", content: "SAY two" }] }, { apiKey: "k", signal: gone.signal })
    await new Promise((r) => setTimeout(r, 300))
    gone.abort()
    const res = await next
    expect(res.status).toBe(499)
    expect((await res.json()).error.message).toContain("VIBE_BRIDGE_MAX_PROCS")
    expect(stubLog().filter((e) => e.kind === "start").length).toBe(1)
    ac.abort()
    await slowText.catch(() => {})
  } finally {
    bridge.close()
  }
}, STARTS_MS)

// #2116: a vibe-acp that exits while its conversation is held for it to
// start reached onExit's turn.fail on a placeholder with no fail(), which
// threw out of the child's exit handler before the process was let go
// (bun reports it as an unhandled error between tests).
test("a vibe-acp that exits while it starts is answered, with nothing thrown", async () => {
  const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome: path.join(tmp, "home-exit") })
  try {
    const pending = bridge.handle({ model: "mistral-medium-3.5", stream: false, system: SYSTEM, messages: [{ role: "user", content: "SAY hi" }] }, { apiKey: "exit-key" })
    const conv = [...bridge.convs.values()][0]
    const starting = conv.turn
    expect(starting).toBeTruthy()
    const res = await pending
    expect(res.status).toBe(502)
    expect((await res.json()).error.message).toContain("vibe-acp exited")
    expect(conv.turn).toBe(null)
    expect(conv.proc).toBe(null)
    // what else a turn is asked while it is held: none of it throws
    expect(starting.permission({ options: [{ kind: "reject_once", optionId: "no" }] })).toEqual({ outcome: { outcome: "selected", optionId: "no" } })
    expect(starting.control("Read", {})).toEqual({ error: "no turn is running" })
    expect(() => starting.onUpdate({ sessionUpdate: "agent_message_chunk" })).not.toThrow()
    expect(() => starting.cancel("closing")).not.toThrow()

    // the next request starts a vibe-acp of its own and is answered
    const again = await bridge.handle({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, messages: [{ role: "user", content: "SAY back" }] }, { apiKey: "k" })
    expect(streamed(events(await again.text())).text).toBe("back")
  } finally {
    bridge.close()
  }
}, STARTS_MS)

function sharedBridge(name, maxProcs = 1) {
  return new Bridge({
    findAcp: () => process.env.VIBE_ACP_PATH,
    vibeHome: path.join(tmp, "home-shared-" + name),
    maxProcs,
    sessionsPerProc: 2,
  })
}

function sharedRequest(bridge, scope, messages, { apiKey = "shared-key", signal, ...body } = {}) {
  const input = typeof messages === "string" ? [{ role: "user", content: messages }] : messages
  return bridge.handle({ model: "mistral-medium-3.5", messages: input, ...body }, { apiKey, scope, signal })
}

const acpCalls = (method) => stubLog().filter((e) => e.kind === "in" && e.method === method)

test("shared vibe-acp starts two concurrent sessions at the process cap and cancels only one", async () => {
  const env = { VIBE_BRIDGE_SESSIONS_PER_PROC: "2", VIBE_BRIDGE_MAX_PROCS: "1" }
  const saved = Object.keys(env).map((key) => [key, process.env[key]])
  Object.assign(process.env, env)
  const alpha = new AbortController()
  const beta = new AbortController()
  const ask = (agent, content, { signal, model = "mistral-medium-3.5" } = {}) =>
    send({ model, stream: !!signal, messages: [{ role: "user", content }] }, {
      headers: { ...S1, "x-magpie-subagent": agent }, signal,
    })
  const pending = [
    ask("alpha", "SLOW alpha", { signal: alpha.signal }),
    ask("beta", "SLOW beta", { signal: beta.signal, model: "mistral-large-4-0" }),
  ]
  try {
    await waitFor(() => prompts().length === 2, 10_000)
    const [alphaResponse, betaResponse] = await Promise.all(pending)
    const a = prompts().find((p) => p.text.endsWith("SLOW alpha"))
    const b = prompts().find((p) => p.text.endsWith("SLOW beta"))
    expect(a.pid).toBe(b.pid)
    expect(a.sessionId).not.toBe(b.sessionId)
    expect([a.model, b.model]).toEqual(["mistral-medium-3.5", "mistral-large-4-0"])
    expect(started()).toBe(1)
    expect(acpCalls("initialize")).toHaveLength(1)
    expect(new Set(acpCalls("session/new").map((e) => e.params.cwd)).size).toBe(2)

    alpha.abort()
    const alphaEvents = events(await alphaResponse.text())
    expect(streamed(alphaEvents).text).toBe("alpha")
    expect(alphaEvents.find((e) => e.type === "error")?.error.message).toContain("cancelled")
    expect(await said(await ask("gamma", "SAY gamma"))).toBe("gamma")
    expect(prompts().at(-1).pid).toBe(b.pid)
    expect(acpCalls("session/cancel").map((e) => e.params.sessionId)).toEqual([a.sessionId])
    expect(acpCalls("session/close").map((e) => e.params.sessionId)).toEqual([a.sessionId])

    beta.abort()
    const betaEvents = events(await betaResponse.text())
    expect(streamed(betaEvents).text).toBe("beta")
    expect(betaEvents.find((e) => e.type === "error")?.error.message).toContain("cancelled")
    expect(started()).toBe(1)
  } finally {
    alpha.abort()
    beta.abort()
    await Promise.allSettled(pending)
    plugin.closeBridge()
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}, STARTS_MS)

const SHARED_TOOL = { name: "echo.tool", input_schema: { type: "object" } }
const SHARED_TOOL_PROMPT = 'TOOL echo.tool {"text":"same"}'
const SHARED_TOOL_MESSAGES = [{ role: "user", content: SHARED_TOOL_PROMPT }]
function sharedToolResult({ id, name, input }, text, extra = []) {
  return [
    ...SHARED_TOOL_MESSAGES,
    { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }, ...extra] },
  ]
}

test("shared vibe-acp isolates identical tool calls by MCP server name and reuses closed slots", async () => {
  const bridge = sharedBridge("tools")
  const tools = [SHARED_TOOL]
  const ask = async (scope, messages) => events(await (await sharedRequest(bridge, scope, messages, { system: scope, tools, stream: true })).text())
  try {
    const initial = await Promise.all([
      ask("client\nalpha", SHARED_TOOL_MESSAGES),
      ask("client\nbeta", SHARED_TOOL_MESSAGES),
    ])
    const [alpha, beta] = initial.map(streamed)
    for (const out of [alpha, beta]) {
      expect(out.stop).toBe("tool_use")
      expect(out.tools).toHaveLength(1)
      expect(out.tools[0].name).toBe(SHARED_TOOL.name)
      expect(out.tools[0].input).toEqual({ text: "same" })
    }
    expect(alpha.tools[0].id).not.toBe(beta.tools[0].id)
    expect(started()).toBe(1)
    expect(prompts()).toHaveLength(2)
    expect(stubLog().filter((e) => e.kind === "permission")).toHaveLength(0)
    const registration = stubLog().filter((e) => e.method === "session/new" || e.kind === "session/new-reply")
    expect(registration.map((e) => e.method ?? e.kind)).toEqual([
      "session/new", "session/new-reply", "session/new", "session/new-reply",
    ])
    expect(new Set(prompts().map((p) => p.sessionId)).size).toBe(2)
    expect(new Set(prompts().map((p) => p.pid)).size).toBe(1)
    expect(stubLog().find((e) => e.kind === "start").env.VIBE_MCP_SERVERS).toBeUndefined()
    const hostNames = acpCalls("session/new").flatMap((e) => e.params.mcpServers.map((server) => server.name))
    expect(hostNames).toHaveLength(2)
    expect(new Set(hostNames).size).toBe(2)
    const [alphaPrompt, betaPrompt] = ["client\nalpha", "client\nbeta"].map((scope) => prompts().find((p) => p.text.includes(scope)))
    for (const p of [alphaPrompt, betaPrompt]) {
      expect(hostNames).toContain(p.mcpName)
      expect(p.text).toContain(`tools.mcp_${p.mcpName}.echo_tool`)
    }

    const betaAnswer = await ask("client\nbeta", sharedToolResult(beta.tools[0], "for beta"))
    const alphaHistory = sharedToolResult(alpha.tools[0], "for alpha")
    const alphaAnswer = await ask("client\nalpha", alphaHistory)
    for (const [answer, label] of [[betaAnswer, "beta"], [alphaAnswer, "alpha"]]) {
      expect(streamed(answer)).toMatchObject({ text: "RESULT: for " + label, stop: "end_turn" })
      expect(usageIn(answer)).toMatchObject({ input_tokens: 100, output_tokens: 4, cache_read_input_tokens: 1000 })
    }
    expect(prompts()).toHaveLength(2)
    expect(stubLog().filter((e) => e.kind === "tool-result")).toHaveLength(2)

    const alphaAgain = streamed(await ask("client\nalpha", [
      ...alphaHistory,
      { role: "assistant", content: "RESULT: for alpha" },
      ...SHARED_TOOL_MESSAGES,
    ]))
    expect(alphaAgain.stop).toBe("tool_use")
    expect(prompts().at(-1)).toMatchObject({ sessionId: alphaPrompt.sessionId, mcpName: alphaPrompt.mcpName })

    const gamma = streamed(await ask("client\ngamma", SHARED_TOOL_MESSAGES))
    expect(gamma.stop).toBe("tool_use")
    expect(acpCalls("session/close").map((e) => e.params.sessionId)).toEqual([betaPrompt.sessionId])
    expect(acpCalls("session/new")).toHaveLength(3)
    expect(prompts().at(-1)).toMatchObject({ pid: betaPrompt.pid, mcpName: betaPrompt.mcpName })
    expect(prompts().at(-1).sessionId).not.toBe(betaPrompt.sessionId)
    const gammaAnswer = streamed(await ask("client\ngamma", sharedToolResult(gamma.tools[0], "for gamma")))
    expect(gammaAnswer).toMatchObject({ text: "RESULT: for gamma", stop: "end_turn" })
  } finally {
    bridge.close()
  }
}, STARTS_MS)

test("shared vibe-acp fails both live streams on process exit and starts a fresh worker", async () => {
  const bridge = sharedBridge("exit", 2)
  const slow = (scope) => sharedRequest(bridge, scope, "SLOW " + scope, { stream: true })
  const pending = [slow("alpha"), slow("beta")]
  try {
    await waitFor(() => prompts().length === 2, 10_000)
    const responses = await Promise.all(pending)
    expect(started()).toBe(1)
    const child = stubLog().find((e) => e.kind === "start")
    expect(prompts().map((e) => e.pid)).toEqual([child.pid, child.pid])
    process.kill(child.pid, "SIGTERM")
    const outputs = await Promise.all(responses.map(async (r) => events(await r.text())))
    for (const [out, label] of [[outputs[0], "alpha"], [outputs[1], "beta"]]) {
      expect(streamed(out).text).toBe(label)
      expect(out.find((e) => e.type === "error")?.error.message).toContain("vibe-acp exited")
    }
    await waitFor(() => !fs.existsSync(path.dirname(child.env.TMPDIR)))

    const fresh = await Promise.all([
      sharedRequest(bridge, "alpha", "SAY new alpha"),
      sharedRequest(bridge, "beta", "SAY new beta"),
    ])
    expect(await Promise.all(fresh.map(said))).toEqual(["new alpha", "new beta"])
    expect(started()).toBe(2)
    expect(prompts()).toHaveLength(4)
    const newPids = prompts().slice(2).map((p) => p.pid)
    expect(newPids[0]).toBe(newPids[1])
    expect(newPids[0]).not.toBe(child.pid)
  } finally {
    bridge.close()
    await Promise.allSettled(pending)
  }
}, STARTS_MS)

test("shared vibe-acp reports shutdown to a session waiting for an eviction to close", async () => {
  const bridge = new Bridge({
    findAcp: () => process.env.VIBE_ACP_PATH,
    vibeHome: path.join(tmp, "home-shared-race"),
    maxProcs: 1,
    sessionsPerProc: 2,
    extraEnv: { VIBE_BRIDGE_STUB_HOLD_SESSION_CLOSE: "1" },
  })
  try {
    expect(await said(await sharedRequest(bridge, "alpha", "SAY alpha"))).toBe("alpha")
    expect(await said(await sharedRequest(bridge, "beta", "SAY beta"))).toBe("beta")
    const pending = sharedRequest(bridge, "gamma", "SAY gamma")
    await waitFor(() => acpCalls("session/close").length === 1)
    bridge.close()
    const response = await pending
    expect(response.ok).toBe(false)
    expect((await response.json()).error.message).toMatch(/clos(?:ed|ing)/)
    expect(acpCalls("session/new")).toHaveLength(2)
  } finally {
    bridge.close()
  }
}, STARTS_MS)

test("shared vibe-acp isolates account processes and only resumes a tool for its own account", async () => {
  const bridge = sharedBridge("accounts", 2)
  const tools = [SHARED_TOOL]
  try {
    const first = await sharedRequest(bridge, "same-scope", SHARED_TOOL_MESSAGES, { tools, stream: true, apiKey: "account-alpha" })
    const call = streamed(events(await first.text())).tools[0]
    const forged = sharedToolResult(call, "from wrong account", [{ type: "text", text: "SAY account beta" }])
    expect(await said(await sharedRequest(bridge, "same-scope", forged, { apiKey: "account-beta" }))).toBe("account beta")
    expect(stubLog().filter((e) => e.kind === "tool-result")).toHaveLength(0)

    const valid = await sharedRequest(bridge, "same-scope", sharedToolResult(call, "from same account"), { tools, apiKey: "account-alpha" })
    expect(await said(valid)).toBe("RESULT: from same account")
    const workers = stubLog().filter((e) => e.kind === "start")
    expect(workers.map((e) => e.env.MISTRAL_API_KEY)).toEqual(["account-alpha", "account-beta"])
    expect(prompts().map((e) => e.pid)).toEqual(workers.map((e) => e.pid))
  } finally {
    bridge.close()
  }
}, STARTS_MS)

test("tool names Vibe can't call are made callable, and told apart", () => {
  const t = toolsOf({ tools: [{ name: "a.b", input_schema: {} }, { name: "a-b", input_schema: {} }, { name: "9x", input_schema: {} }] })
  expect(t.list.map((x) => x.name)).toEqual(["a_b", "a_b_2", "_9x"])
  expect(t.fromSafe.get("a_b_2")).toBe("a-b")
  const p = freshPrompt({ system: "s", tools: [{ name: "a.b", input_schema: {} }], messages: [{ role: "user", content: "hi" }] }, toolsOf({ tools: [{ name: "a.b", input_schema: {} }] }))
  expect(p[0].text).toContain("tools.mcp_host.a_b")
  // cache_control and thinking don't change what a conversation is
  expect(hashMessages([{ role: "assistant", content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "a", cache_control: { type: "ephemeral" } }] }]))
    .toBe(hashMessages([{ role: "assistant", content: [{ type: "text", text: "a" }] }]))
})

// ---- the account's card, sign-in and install, against local servers

function serve(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler)
    servers.push(s)
    s.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${s.address().port}`))
  })
}

test("a Vibe key's card is the plan's Vibe month", async () => {
  const seen = []
  const base = await serve((req, res) => {
    seen.push([req.url, req.headers.authorization])
    if (req.headers.authorization !== "Bearer good") return res.writeHead(401).end("{}")
    const body = req.url === "/api/vibe/whoami" ? { plan_type: "chat" }
      : req.url === "/v1/billing/budget" ? { vibe_budget: { initial_budget: 20, usage_percentage: 25, currency: "eur", reset_at: "2026-12-31T00:00:00Z" }, api_budget: { initial_budget: 5, usage_percentage: 90, currency: "eur" } }
      : req.url === "/v1/billing/subscription" ? { plan_name: "INDIVIDUAL", vibe_payg_enabled: false }
      : null
    if (!body) return res.writeHead(404).end()
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body))
  })
  const env = { VIBE_BRIDGE_CONSOLE: base + "/api", VIBE_BRIDGE_BILLING: base + "/v1" }
  const u = await readUsage("good", { env })
  expect(u.plan).toBe("Pro")
  expect(u.windows.length).toBe(1)
  expect(u.windows[0]).toMatchObject({ name: "Month", used: 25, limit: 20, amount: 5, unit: "EUR", resetsAt: "2026-12-31T00:00:00.000Z", span: 30 * 86400 })
  expect(u.windows[0].aside).toBeUndefined()
  const refused = await readUsage("old", { env })
  expect(refused.signIn).toBe("expired")
  expect(budgetWindow({ initial_budget: 0 }, "Month")).toBeNull()
})

test("signing in polls the console and exchanges for a key", async () => {
  let polls = 0
  let exchanged = null
  const base = await serve((req, res) => {
    let data = ""
    req.on("data", (c) => (data += c))
    req.on("end", () => {
      const json = (status, body) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body))
      if (req.method === "POST" && req.url === "/api/vibe/sign-in") {
        expect(JSON.parse(data).code_challenge_method).toBe("S256")
        return json(200, { process_id: "p1", sign_in_url: `${base}/vibe/sign-in/p1`, poll_url: `${base}/api/vibe/sign-in/p1`, expires_at: new Date(Date.now() + 60_000).toISOString() })
      }
      if (req.method === "GET" && req.url === "/api/vibe/sign-in/p1") return json(200, ++polls < 2 ? { status: "pending" } : { status: "completed", exchange_token: "tok" })
      if (req.method === "POST" && req.url === "/api/vibe/sign-in/p1/exchange") {
        exchanged = JSON.parse(data)
        return json(200, { api_key: " the-key " })
      }
      json(404, {})
    })
  })
  const s = await startSignIn({ env: { VIBE_BRIDGE_CONSOLE: base + "/api" }, pollMs: 10 })
  expect(s.url).toBe(`${base}/vibe/sign-in/p1`)
  expect(await s.wait()).toBe("the-key")
  expect(exchanged.exchange_token).toBe("tok")
  expect(exchanged.code_verifier.length > 40).toBe(true)
  expect(under("https://evil.example/api/x", "https://console.mistral.ai/api")).toBe(false)
  expect(under("https://console.mistral.ai/api/../x", "https://console.mistral.ai/api")).toBe(false)
  expect(under("https://console.mistral.ai/api/vibe/p", "https://console.mistral.ai/api")).toBe(true)
})

test("a sign-in asked too often waits longer, and still gets its key (#2854)", async () => {
  const at = []
  const answers = [429, 429, 429, 429, 200]
  const exchanges = [429, 200]
  let life = 60_000
  const base = await serve((req, res) => {
    const json = (status, body, headers = {}) => res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body))
    if (req.method === "POST" && req.url === "/api/vibe/sign-in") {
      return json(200, { process_id: "p1", sign_in_url: `${base}/vibe/sign-in/p1`, poll_url: `${base}/api/vibe/sign-in/p1`, expires_at: new Date(Date.now() + life).toISOString() })
    }
    if (req.method === "GET") {
      at.push(Date.now())
      const status = answers.length > 1 ? answers.shift() : answers[0]
      return status === 429 ? json(429, { detail: "Rate limit exceeded" }, at.length === 4 ? { "Retry-After": "1" } : {}) : json(200, { status: "completed", exchange_token: "tok" })
    }
    const status = exchanges.shift()
    return status === 429 ? json(429, { detail: "Rate limit exceeded" }) : json(200, { api_key: "the-key" })
  })
  const env = { VIBE_BRIDGE_CONSOLE: base + "/api" }
  const s = await startSignIn({ env, pollMs: 5 })
  expect(await s.wait()).toBe("the-key")
  expect(at.length).toBe(5)
  expect(exchanges.length).toBe(0)
  // each refused poll doubles the wait, and Mistral's own Retry-After is kept to
  expect(at[3] - at[2]).toBeGreaterThanOrEqual(35)
  expect(at[4] - at[3]).toBeGreaterThanOrEqual(990)
  // refused to the end, it is the page that ran out, not a failed sign-in
  answers.splice(0, answers.length, 429)
  life = 400
  const late = await startSignIn({ env, pollMs: 5 })
  await expect(late.wait()).rejects.toThrow("ran out before you signed in")
}, 60_000)

test("a sign-in page outside the console isn't opened", async () => {
  const base = await serve((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ process_id: "p", sign_in_url: "https://evil.example/x", poll_url: "https://evil.example/p" }))
  })
  await expect(startSignIn({ env: { VIBE_BRIDGE_CONSOLE: base + "/api" } })).rejects.toThrow("outside")
})

test("an install whose download isn't Mistral's release installs nothing", async () => {
  if (!assetFor()) return
  const base = await serve((req, res) => res.writeHead(200).end("not the release"))
  const env = { ...process.env, VIBE_BRIDGE_INSTALL_BASE: base + "/" }
  await expect(installVibeAcp({ env })).rejects.toThrow("SHA-256")
  const noPath = { ...env, VIBE_ACP_PATH: "", PATH: "" }
  expect(findVibeAcp(noPath, tmp)).toBeNull()
})

test("an install says how far its download is (tmr11235 on X)", async () => {
  if (!assetFor()) return
  const body = Buffer.alloc(200_000, 7)
  const base = await serve((req, res) => res.writeHead(200, { "content-length": body.length }).end(body))
  const env = { ...process.env, VIBE_BRIDGE_INSTALL_BASE: base + "/" }
  const seen = []
  await expect(installVibeAcp({ env, progress: (done, total) => seen.push([done, total]) })).rejects.toThrow("SHA-256")
  expect(seen[0]).toEqual([0, body.length])
  expect(seen.at(-1)).toEqual([body.length, body.length])
})

test("the plugin is what magpie's host loads", async () => {
  expect(plugin.default.id).toBe("mistral-vibe")
  const hooks = await plugin.default.server({})
  expect(hooks.auth.provider).toBe("mistral-vibe")
  expect(hooks.auth.methods.map((m) => m.type)).toEqual(["oauth", "api"])
  const cfg = {}
  await hooks.config(cfg)
  expect(cfg.provider["mistral-vibe"]).toEqual({ npm: "@ai-sdk/anthropic", name: "Mistral Vibe" })
  const loaded = await hooks.auth.loader(async () => ({ type: "api", key: "vibe-key-1" }))
  expect(loaded.baseURL).toBe("vibe://local")
  const res = await loaded.fetch("vibe://local/v1/messages", { method: "POST", body: JSON.stringify({ model: "mistral-medium-3.5", messages: [{ role: "user", content: "SAY via loader" }] }) })
  expect((await res.json()).content.map((b) => b.text).join("")).toBe("via loader")
})

test("vibeTooOld flags versions before 3.2.0 and accepts 3.2.0+", () => {
  expect(vibeTooOld("2.26.1")).toBe(true)
  expect(vibeTooOld("3.1.2")).toBe(true)
  expect(vibeTooOld("3.1.5")).toBe(true)
  expect(vibeTooOld("3.2.0")).toBe(false)
  expect(vibeTooOld("3.2.3")).toBe(false)
  expect(vibeTooOld("4.0.0")).toBe(false)
  expect(vibeTooOld("")).toBe(false)
  expect(vibeTooOld("unknown")).toBe(false)
})

test("an outdated vibe-acp on PATH is skipped for the plugin's own copy, and installed once on demand", async () => {
  if (process.platform === "win32") return
  const root = fs.mkdtempSync(path.join(tmp, "minver-"))
  const oldBin = path.join(root, "old-bin")
  const newBin = path.join(root, "new-bin")
  const home = path.join(root, "home")
  fs.mkdirSync(oldBin, { recursive: true })
  fs.mkdirSync(newBin, { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  const writeExe = (file, version) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `#!/bin/sh\necho "vibe-acp ${version}"\n`, { mode: 0o755 })
  }
  const oldExe = path.join(oldBin, "vibe-acp")
  const newExe = path.join(newBin, "vibe-acp")
  writeExe(oldExe, "3.1.2")
  writeExe(newExe, "3.2.3")

  const env = { PATH: oldBin, XDG_DATA_HOME: path.join(root, "xdg") }
  // Outdated PATH binary with no plugin copy: not installed yet
  const before = await resolveVibeAcp({ env, home })
  expect(before.file).toBeNull()
  expect(before.outdated).toEqual({ file: oldExe, version: "3.1.2" })

  // Failing install reports both the old binary and the upgrade hint
  await expect(ensureVibeAcp({
    env,
    home,
    install: async () => { throw new Error("offline") },
  })).rejects.toMatchObject({
    status: 503,
    message: expect.stringContaining("3.1.2"),
  })
  await expect(ensureVibeAcp({
    env,
    home,
    install: async () => { throw new Error("offline") },
  })).rejects.toThrow("uv tool upgrade mistral-vibe")

  // Concurrent requests share one on-demand install and get the plugin's own copy
  const own = ownVibeAcpPath(env, home)
  let installs = 0
  const install = async ({ env: e, home: h }) => {
    installs++
    await new Promise((r) => setTimeout(r, 30))
    const dest = ownVibeAcpPath(e, h)
    writeExe(dest, "3.2.0")
    return dest
  }
  const picked = await Promise.all([
    ensureVibeAcp({ env, home, install }),
    ensureVibeAcp({ env, home, install }),
    ensureVibeAcp({ env, home, install }),
  ])
  expect(installs).toBe(1)
  expect(picked).toEqual([own, own, own])

  // Once own copy exists, resolveVibeAcp skips oldExe and returns own
  const after = await resolveVibeAcp({ env, home })
  expect(after.file).toBe(own)
  expect(after.outdated).toEqual({ file: oldExe, version: "3.1.2" })

  // An up-to-date PATH binary is still preferred over the plugin's own copy
  const freshEnv = { ...env, PATH: `${newBin}:${oldBin}` }
  const fresh = await resolveVibeAcp({ env: freshEnv, home })
  expect(fresh.file).toBe(newExe)
  expect(fresh.version).toBe("3.2.3")
})

test("a plugin update that pins a newer vibe-acp installs it in the background and drops the older copies", async () => {
  const root = fs.mkdtempSync(path.join(tmp, "upgrade-"))
  const env = { PATH: "", VIBE_ACP_PATH: "", XDG_DATA_HOME: path.join(root, "xdg") }
  const data = dataDir(env, root)
  const own = ownVibeAcpPath(env, root)
  const install = async ({ env: e, home: h }) => {
    installs++
    const dest = ownVibeAcpPath(e, h)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, `#!/bin/sh\necho 'vibe-acp ${VIBE_VERSION}'\n`, { mode: 0o755 })
    return dest
  }
  let installs = 0

  // Nothing installed before: no background download for someone who never used it
  expect(await upgradeOwnCopy({ env, home: root, install })).toBe(false)
  expect(installs).toBe(0)

  // An earlier version's copy, and things in the folder that aren't copies
  for (const name of ["vibe-3.1.2", "vibe-3.2.0"]) {
    fs.mkdirSync(path.join(data, name, "_internal"), { recursive: true })
    fs.writeFileSync(path.join(data, name, "vibe-acp"), "#!/bin/sh\necho 'vibe-acp 3.2.0'\n", { mode: 0o755 })
  }
  fs.mkdirSync(path.join(data, "vibe-home"), { recursive: true })
  fs.mkdirSync(path.join(data, "vibe-99.0.0"), { recursive: true })
  expect(olderOwnCopies(env, root).map((d) => path.basename(d)).sort()).toEqual(["vibe-3.1.2", "vibe-3.2.0"])

  // VIBE_ACP_PATH set: never swapped, nothing downloaded
  expect(await upgradeOwnCopy({ env: { ...env, VIBE_ACP_PATH: path.join(data, "vibe-3.2.0", "vibe-acp") }, home: root, install })).toBe(false)
  // A usable vibe-acp on PATH: it is used, nothing downloaded
  const bin = path.join(root, "bin")
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, "vibe-acp"), "#!/bin/sh\necho 'vibe-acp 3.2.5'\n", { mode: 0o755 })
  if (process.platform !== "win32") {
    expect(await upgradeOwnCopy({ env: { ...env, PATH: bin }, home: root, install })).toBe(false)
  }
  expect(installs).toBe(0)

  // Only the old own copy: installed once, however many loads ask at the same time
  const done = await Promise.all([upgradeOwnCopy({ env, home: root, install }), upgradeOwnCopy({ env, home: root, install })])
  expect(done).toEqual([true, true])
  expect(installs).toBe(1)
  expect(fs.existsSync(own)).toBe(true)
  expect(fs.readdirSync(data).sort()).toEqual([`vibe-${VIBE_VERSION}`, "vibe-99.0.0", "vibe-home"].sort())

  // Afterwards nothing older is left, so a load starts nothing
  expect(await upgradeOwnCopy({ env, home: root, install })).toBe(false)
  expect(installs).toBe(1)
})

test("an install stopped part way leaves no archive or half-unpacked folder for good", async () => {
  const root = fs.mkdtempSync(path.join(tmp, "leftovers-"))
  const env = { PATH: "", VIBE_ACP_PATH: "", XDG_DATA_HOME: path.join(root, "xdg") }
  const data = dataDir(env, root)
  fs.mkdirSync(data, { recursive: true })
  const asset = `vibe-acp-linux-aarch64-${VIBE_VERSION}.tar.gz`
  const leave = (name, { dir = false, hoursAgo = 0 } = {}) => {
    const p = path.join(data, name)
    if (dir) {
      fs.mkdirSync(path.join(p, "_internal"), { recursive: true })
      fs.writeFileSync(path.join(p, "_internal", "lib"), "x")
    } else fs.writeFileSync(p, "x")
    const t = new Date(Date.now() - hoursAgo * 3_600_000)
    fs.utimesSync(p, t, t)
  }
  // the installer's own (this process) and another live one, just made
  leave(`.download-${process.pid}-aaaaaaaaaaaa-${asset}`)
  leave(`.unpack-${process.pid}-aaaaaaaaaaaa`, { dir: true })
  leave(`.unpack-4242-bbbbbbbbbbbb`, { dir: true })
  // a process that is gone
  leave(`.download-4343-cccccccccccc-${asset}`)
  leave(`.unpack-4343-cccccccccccc`, { dir: true })
  // a live pid an hour old: no install runs that long
  leave(`.unpack-4242-dddddddddddd`, { dir: true, hoursAgo: 2 })
  // named before the pid: kept while it could still be running, dropped after an hour
  leave(`.download-34ee6f29df6c-${asset}`, { hoursAgo: 2 })
  leave(`.unpack-34ee6f29df6c`, { dir: true, hoursAgo: 2 })
  leave(`.unpack-0123456789ab`, { dir: true })
  // what isn't a leftover stays, however old
  for (const name of [`vibe-${VIBE_VERSION}`, "home", ".unpack-notours", ".download-note.txt"]) leave(name, { dir: true, hoursAgo: 5 })
  fs.writeFileSync(path.join(data, "models.json"), "{}")

  dropLeftovers(env, root, { alive: (pid) => pid === process.pid || pid === 4242 })
  expect(fs.readdirSync(data).sort()).toEqual([
    `.download-${process.pid}-aaaaaaaaaaaa-${asset}`,
    ".download-note.txt",
    `.unpack-${process.pid}-aaaaaaaaaaaa`,
    ".unpack-0123456789ab",
    ".unpack-4242-bbbbbbbbbbbb",
    ".unpack-notours",
    "home",
    "models.json",
    `vibe-${VIBE_VERSION}`,
  ].sort())

  // a real process that has ended, found by its pid alone, when the plugin loads
  const { spawnSync } = await import("node:child_process")
  const gone = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout
  expect(Number(gone)).toBeGreaterThan(0)
  leave(`.unpack-${gone}-eeeeeeeeeeee`, { dir: true })
  leave(`.download-${gone}-eeeeeeeeeeee-${asset}`)
  expect(await upgradeOwnCopy({ env, home: root, install: async () => { throw new Error("not asked") } })).toBe(false)
  expect(fs.readdirSync(data).filter((n) => n.includes(gone))).toEqual([])
  expect(fs.existsSync(path.join(data, `.unpack-${process.pid}-aaaaaaaaaaaa`))).toBe(true)
})

test("an explicit VIBE_ACP_PATH that is too old is refused rather than silently swapped", async () => {
  const root = fs.mkdtempSync(path.join(tmp, "explicit-old-"))
  const stub = path.join(root, "old-stub.mjs")
  fs.writeFileSync(stub, `if (process.argv.includes("--version")) { process.stdout.write("vibe-acp 3.1.2\\n"); process.exit(0) }\n`)
  const env = { VIBE_ACP_PATH: stub, XDG_DATA_HOME: path.join(root, "xdg") }
  const own = ownVibeAcpPath(env, root)
  fs.mkdirSync(path.dirname(own), { recursive: true })
  fs.writeFileSync(own, "#!/bin/sh\necho 'vibe-acp 3.2.0'\n", { mode: 0o755 })

  const found = await resolveVibeAcp({ env, home: root })
  expect(found.file).toBeNull()
  expect(found.explicit).toBe(true)
  expect(found.outdated).toEqual({ file: stub, version: "3.1.2" })

  let installed = false
  await expect(ensureVibeAcp({
    env,
    home: root,
    install: async () => { installed = true },
  })).rejects.toThrow("VIBE_ACP_PATH")
  expect(installed).toBe(false)
})

test("a vibe-acp whose ACP initialize reports an old version is rejected or retried with a newer copy", async () => {
  const root = fs.mkdtempSync(path.join(tmp, "init-old-"))
  const oldStub = path.join(root, "old-acp.mjs")
  // Exits non-zero on --version so only ACP initialize reveals its 3.1.2 version
  fs.writeFileSync(oldStub, `
import { createInterface } from "node:readline"
if (process.argv.includes("--version")) process.exit(1)
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return
  const m = JSON.parse(line)
  if (m.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentInfo: { name: "@mistralai/mistral-vibe", version: "3.1.2" } } }) + "\\n")
  }
})
`)

  // Without a newer fallback, the bridge kills it and answers 503
  const b1 = new Bridge({ findAcp: () => oldStub, vibeHome: path.join(root, "h1") })
  try {
    const r = await b1.handle({ model: "mistral-large-4-0", messages: [{ role: "user", content: "SAY hi" }] }, { apiKey: "k" })
    expect(r.status).toBe(503)
    expect(await r.text()).toContain("3.1.2")
  } finally {
    b1.close()
  }

  // With onVersion + a fallback, the first request switches to the newer copy and succeeds
  const noted = []
  let calls = 0
  const b2 = new Bridge({
    findAcp: () => (++calls === 1 ? oldStub : process.env.VIBE_ACP_PATH),
    onVersion: (file, ver) => { noted.push([file, ver]); noteVibeVersion(file, ver) },
    vibeHome: path.join(root, "h2"),
  })
  try {
    const r = await b2.handle({ model: "mistral-medium-3.5", messages: [{ role: "user", content: "SAY recovered" }] }, { apiKey: "k" })
    expect(r.status).toBe(200)
    expect((await r.json()).content.map((b) => b.text).join("")).toBe("recovered")
    expect(noted[0]).toEqual([oldStub, "3.1.2"])
  } finally {
    b2.close()
  }
}, STARTS_MS)

test("the prompt says Vibe's own tools are refused and names the client's tool for each", () => {
  const tools = toolsOf({
    tools: [
      { name: "Glob", description: "Find files", input_schema: { type: "object" } },
      { name: "Read", description: "Read file", input_schema: { type: "object" } },
      { name: "Bash", description: "Run shell command", input_schema: { type: "object" } },
      { name: "Edit", description: "Edit file", input_schema: { type: "object" } },
      { name: "Write", description: "Write file", input_schema: { type: "object" } },
    ],
  })
  const text = freshPrompt({ messages: [{ role: "user", content: "check server" }] }, tools, "host_1")[0].text
  expect(text).toContain("return await tools.mcp_host_1.Bash(")
  expect(text).toContain("Never call Vibe's own top-level built-in tools")
  expect(text).toContain("`tools.mcp_host_1.Bash` instead of `bash`, `tools.mcp_host_1.Read` instead of `read_file`, `tools.mcp_host_1.Write` instead of `write_file`, `tools.mcp_host_1.Edit` instead of `edit`")
})

const CODE_TOOLS = [
  { name: "Bash", description: "Run a command", input_schema: { type: "object", required: ["command"], properties: {
    command: { type: "string", description: "The command" }, timeout: { type: "number", description: "Milliseconds, \u6700\u591a 600000" } } } },
  { name: "Read", description: "Read a file", input_schema: { type: "object", required: ["file_path"], properties: { file_path: { type: "string" } } } },
]

// what the model reads after a call of a tool, by the fake's CALL
async function called(bridge, key, tool, tools) {
  const r = await bridge.handle({ model: "mistral-medium-3.5", system: "s " + tool, tools, messages: [{ role: "user", content: "CALL " + tool }] }, { apiKey: key })
  expect(r.status).toBe(200)
  return (await r.json()).content.filter((b) => b.type === "text").map((b) => b.text).join("")
}

for (const sessionsPerProc of [1, 4]) {
  test(`a refused call of Vibe's own tool says which of the client's tools to call (${sessionsPerProc} a process)`, async () => {
    const vibeHome = path.join(tmp, "home-refused-" + sessionsPerProc)
    const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome, sessionsPerProc })
    const key = "k-refused-" + sessionsPerProc
    try {
      const bash = await called(bridge, key, "file_system.bash", CODE_TOOLS)
      expect(bash).toMatch(/Call `tools\.mcp_host(_\d)?\.Bash` from run_typescript instead/)
      expect(bash).toContain("- `command` (string, required): The command")
      expect(bash).toContain("- `timeout` (number): Milliseconds, \u6700\u591a 600000")
      expect(await called(bridge, key, "file_system.read_file", CODE_TOOLS)).toContain("- `file_path` (string, required)")
      expect(await called(bridge, key, "process.start", CODE_TOOLS)).toMatch(/`process_start` is turned off.*\.Bash`/)
      // no tool of the client's for that job: the ones it has
      expect(await called(bridge, key, "file_system.write_file", CODE_TOOLS)).toMatch(/called from run_typescript: Bash, Read\.$/)
      expect(await called(bridge, key, "file_system.edit", [])).toContain("This conversation has no tools: answer in text.")
      // findstr reads no line over 8191 characters: long descriptions go
      const long = (n, text) => [{ name: "Bash", description: "", input_schema: { type: "object",
        properties: Object.fromEntries(Array.from({ length: n }, (_, i) => ["arg" + i, { type: "string", description: text }])) } }]
      expect(await called(bridge, key, "file_system.bash", long(20, "\u8bf4".repeat(200)))).toMatch(/- `arg0` \(string\)\n[^]*- `arg19` \(string\)$/)
      // nor is an emoji cut in half
      expect(await called(bridge, key, "file_system.bash", long(1, "x".repeat(158) + "\u{1f600}".repeat(9)))).toMatch(/- `arg0` \(string\): x{158}\u2026$/)
      // the client's own tools go by the same short names
      for (const name of ["bash", "edit", "write_file", "read_file", "process_start"]) {
        const own = [{ name, description: "", input_schema: { type: "object" } }]
        expect(await called(bridge, key, "mcp_host." + name, own)).toBe("ran")
      }
    } finally {
      bridge.close()
    }
  }, STARTS_MS)
}

test("hooks someone wrote in Vibe's home stay; older ones of the plugin's are written again", async () => {
  const vibeHome = path.join(tmp, "home-hooks")
  const file = path.join(vibeHome, "hooks.toml")
  fs.mkdirSync(vibeHome, { recursive: true })
  const turn = async (key) => {
    const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome })
    try {
      return await called(bridge, key, "file_system.bash", CODE_TOOLS)
    } finally {
      bridge.close()
    }
  }
  const own = '[[hooks]]\nname = "mine"\ntype = "post_agent"\ncommand = "true"\n'
  fs.writeFileSync(file, own)
  expect(await turn("k-hooks-1")).toBe("tool_denied")
  expect(fs.readFileSync(file, "utf8")).toBe(own)
  fs.writeFileSync(file, "# Written by the Mistral Vibe plugin: older\n")
  expect(await turn("k-hooks-2")).toContain(".Bash`")
  expect(fs.readFileSync(file, "utf8")).toBe(hooksToml())
  expect(hooksToml(true)).toContain(`command = 'findstr "^" .refused-bash.json'`)
  expect(hooksToml(false)).toContain("command = 'cat .refused-bash.json'")
}, STARTS_MS)

test("isolates vibe-acp TMPDIR under vibeHome/tmp and removes vibe-session-logging-disabled-* on kill (#10950)", async () => {
  const vibeHome = path.join(tmp, "home-10950-kill")
  const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome })
  try {
    const res = await bridge.handle({ model: "mistral-medium-3.5", messages: [{ role: "user", content: "SAY hi" }] }, { apiKey: "k-10950-kill" })
    expect(res.status).toBe(200)
    const start = stubLog().findLast((e) => e.kind === "start")
    const tmpRoot = path.join(vibeHome, "tmp")
    expect(start.env.TMPDIR).toBeTruthy()
    expect(start.env.TMPDIR).toBe(start.env.TEMP)
    expect(start.env.TMPDIR).toBe(start.env.TMP)
    expect(path.resolve(start.env.TMPDIR).startsWith(path.resolve(tmpRoot) + path.sep)).toBe(true)
    const created = fs.readdirSync(start.env.TMPDIR).filter((n) => n.startsWith("vibe-session-logging-disabled-"))
    expect(created.length).toBe(1)

    const runDir = path.dirname(start.env.TMPDIR)
    expect(fs.existsSync(runDir)).toBe(true)
    bridge.close()
    // wait briefly for child exit cleanup if needed
    for (let i = 0; i < 20 && fs.existsSync(runDir); i++) await new Promise((r) => setTimeout(r, 25))
    expect(fs.existsSync(runDir)).toBe(false)
    expect(fs.readdirSync(tmpRoot)).toEqual([])
  } finally {
    bridge.close()
  }
}, STARTS_MS)

test("openSession sweeps prior vibe-session-logging-disabled-* dirs without deleting unrelated runtime files (#10950)", async () => {
  const vibeHome = path.join(tmp, "home-10950-reopen")
  const bridge = new Bridge({
    findAcp: () => process.env.VIBE_ACP_PATH,
    vibeHome,
    extraEnv: { VIBE_BRIDGE_STUB_NO_REWIND: "1" },
  })
  try {
    const r1 = await bridge.handle({ model: "mistral-medium-3.5", system: "s", messages: [{ role: "user", content: "SAY first" }] }, { apiKey: "k-10950-reopen", scope: "sess-1\n" })
    expect(r1.status).toBe(200)
    const conv = [...bridge.convs.values()][0]
    const tmpDir = conv.proc.tmp
    const firstDirs = fs.readdirSync(tmpDir).filter((n) => n.startsWith("vibe-session-logging-disabled-"))
    expect(firstDirs.length).toBe(1)
    // Simulate a bundled runtime directory (e.g. PyInstaller _MEI*) that must stay intact while vibe-acp is alive.
    const runtimeDir = path.join(tmpDir, "_MEI12345")
    fs.mkdirSync(runtimeDir)
    fs.writeFileSync(path.join(runtimeDir, "lib.so"), "ok")

    // Same opening with an altered history reuses the same vibe-acp process via openSession (session/close + session/new) when rewind is unavailable.
    const r2 = await bridge.handle({ model: "mistral-medium-3.5", system: "s", messages: [{ role: "user", content: "SAY first" }] }, { apiKey: "k-10950-reopen", scope: "sess-1\n" })
    expect(r2.status).toBe(200)
    const afterDirs = fs.readdirSync(tmpDir).filter((n) => n.startsWith("vibe-session-logging-disabled-"))
    expect(afterDirs.length).toBe(1)
    expect(afterDirs[0]).not.toBe(firstDirs[0])
    expect(fs.existsSync(path.join(runtimeDir, "lib.so"))).toBe(true)
  } finally {
    bridge.close()
  }
}, STARTS_MS)

test("Bridge startup sweeps stale run dirs from dead host PIDs and keeps live PID dirs (#10950)", () => {
  const vibeHome = path.join(tmp, "home-10950-stale")
  const tmpRoot = path.join(vibeHome, "tmp")
  // PID 99999999 is not a running process; process.pid is alive.
  const deadDir = path.join(tmpRoot, "p99999999-dead")
  const liveDir = path.join(tmpRoot, `p${process.pid}-live`)
  const otherDir = path.join(tmpRoot, "unrelated")
  fs.mkdirSync(path.join(deadDir, "tmp", "vibe-session-logging-disabled-old"), { recursive: true })
  fs.mkdirSync(path.join(liveDir, "tmp"), { recursive: true })
  fs.mkdirSync(otherDir, { recursive: true })

  const bridge = new Bridge({ findAcp: () => process.env.VIBE_ACP_PATH, vibeHome })
  try {
    expect(fs.existsSync(deadDir)).toBe(false)
    expect(fs.existsSync(liveDir)).toBe(true)
    expect(fs.existsSync(otherDir)).toBe(true)
  } finally {
    bridge.close()
    fs.rmSync(liveDir, { recursive: true, force: true })
    fs.rmSync(otherDir, { recursive: true, force: true })
  }
})

test("failed spawn cleans up its scratch dir without leaking (#10950)", async () => {
  const vibeHome = path.join(tmp, "home-10950-fail")
  const bridge = new Bridge({ findAcp: () => path.join(tmp, "no-such-vibe-acp-binary"), vibeHome })
  try {
    const res = await bridge.handle({ model: "mistral-medium-3.5", messages: [{ role: "user", content: "SAY hi" }] }, { apiKey: "k-10950-fail" })
    expect(res.status).toBeGreaterThanOrEqual(500)
    const tmpRoot = path.join(vibeHome, "tmp")
    // wait briefly in case async error event triggers exit cleanup
    for (let i = 0; i < 20 && fs.existsSync(tmpRoot) && fs.readdirSync(tmpRoot).length > 0; i++) {
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(fs.existsSync(tmpRoot) ? fs.readdirSync(tmpRoot) : []).toEqual([])
  } finally {
    bridge.close()
  }
}, STARTS_MS)

// text Claude Code sends beside a tool result: a message the user typed
// while the tool ran, a system reminder, a hook's context
const TOOLS = [{ name: "echo", description: "Echo", input_schema: { type: "object" } }]
const askEvents = async (messages) => events(await (await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools: TOOLS, messages })).text())
const ask = async (messages) => streamed1(await askEvents(messages))
const textBlocks = (evs) => {
  const out = []
  for (const e of evs) {
    if (e.type === "content_block_start" && e.content_block.type === "text") out.push("")
    if (e.type === "content_block_delta" && e.delta.type === "text_delta") out[out.length - 1] += e.delta.text
  }
  return out
}

test("what comes beside a tool result reaches Vibe as the user's next message, in the same session, once", async () => {
  const m1 = [{ role: "user", content: 'TOOL echo {"text":"hi"}' }]
  const r1 = await ask(m1)
  expect(r1.out.stop).toBe("tool_use")
  const id = r1.out.tools[0].id
  const m2 = [...m1,
    { role: "assistant", content: [{ type: "tool_use", id, name: "echo", input: { text: "hi" } }] },
    { role: "user", content: [
      { type: "tool_result", tool_use_id: id, content: "pong" },
      { type: "text", text: "<system-reminder>hook says hi</system-reminder>" },
      { type: "text", text: "SAY noted" },
    ] }]
  const e2 = await askEvents(m2)
  const r2 = streamed1(e2)
  expect(r2.out.stop).toBe("end_turn")
  // the follow-up's answer is a block of its own
  expect(textBlocks(e2)).toEqual(["RESULT: pong", "noted"])
  const ps = prompts()
  expect(ps.length).toBe(2)
  expect(ps[1].sessionId).toBe(ps[0].sessionId)
  expect(ps[1].history).toBe(1)
  expect(ps[1].text).toBe("<system-reminder>hook says hi</system-reminder>\nSAY noted")
  expect(ps.some((p) => /magpie/i.test(p.text))).toBe(false)
  // both prompts' calls, the tool step's reported already
  expect(r2.usage).toEqual({ input_tokens: 110, output_tokens: 7, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 })
  const r3 = await ask([...m2, { role: "assistant", content: [{ type: "text", text: r2.out.text }] }, { role: "user", content: "SAY next" }])
  expect(r3.out.text).toBe("next")
  expect(r3.usage).toEqual({ input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })
  const after = prompts()
  expect(after.length).toBe(3)
  expect(after[2].text).toBe("SAY next")
  expect(after[2].history).toBe(2)
  expect(after[2].sessionId).toBe(ps[0].sessionId)
  expect(stubLog().filter((e) => e.kind === "in" && e.method === "_rewind/to").length).toBe(0)
  expect(started()).toBe(1)
})

test("what comes beside several results reaches Vibe once, in order, with its image", async () => {
  const img = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }
  const m1 = [{ role: "user", content: 'TWO echo {"text":"a"} {"text":"b"} 400' }]
  const r1 = await ask(m1)
  const a = r1.out.tools[0]
  const m2 = [...m1,
    { role: "assistant", content: [{ type: "tool_use", id: a.id, name: "echo", input: a.input }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: a.id, content: "pong a" }, img, { type: "text", text: "first aside" }] }]
  const r2 = await ask(m2)
  expect(r2.out.stop).toBe("tool_use")
  const b = r2.out.tools[0]
  const m3 = [...m2,
    { role: "assistant", content: [{ type: "tool_use", id: b.id, name: "echo", input: b.input }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: b.id, content: "pong b" }, { type: "text", text: "SAY second aside" }] }]
  const r3 = await ask(m3)
  expect(r3.out.stop).toBe("end_turn")
  expect(r3.out.text).toBe("RESULTS: pong a | pong bsecond aside")
  const ps = prompts()
  expect(ps.length).toBe(2)
  expect(ps[1].text).toBe("[image]\nfirst aside\n\nSAY second aside")
  expect(ps[1].images).toBe(1)
})

test("a follow-up that calls a tool goes on through the tool loop", async () => {
  const m1 = [{ role: "user", content: 'TOOL echo {"text":"hi"}' }]
  const r1 = await ask(m1)
  const id = r1.out.tools[0].id
  const m2 = [...m1,
    { role: "assistant", content: [{ type: "tool_use", id, name: "echo", input: { text: "hi" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "pong" }, { type: "text", text: 'TOOL echo {"text":"again"}' }] }]
  const r2 = await ask(m2)
  expect(r2.out.stop).toBe("tool_use")
  expect(r2.out.text).toBe("RESULT: pong")
  const c = r2.out.tools[0]
  expect(c.input).toEqual({ text: "again" })
  const r3 = await ask([...m2,
    { role: "assistant", content: [{ type: "text", text: r2.out.text }, { type: "tool_use", id: c.id, name: "echo", input: c.input }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: c.id, content: "pong2" }] }])
  expect(r3.out.stop).toBe("end_turn")
  expect(r3.out.text).toBe("RESULT: pong2")
  expect(new Set(prompts().map((p) => p.sessionId)).size).toBe(1)
  expect(prompts().length).toBe(2)
})

test("a hook's bare success line beside a tool result costs no model call", async () => {
  const m1 = [{ role: "user", content: 'TOOL echo {"text":"hi"}' }]
  const r1 = await ask(m1)
  const id = r1.out.tools[0].id
  const r2 = await ask([...m1,
    { role: "assistant", content: [{ type: "tool_use", id, name: "echo", input: { text: "hi" } }] },
    { role: "user", content: [
      { type: "tool_result", tool_use_id: id, content: "pong" },
      { type: "text", text: "<system-reminder>\nPostToolUse:Bash hook success: Success\n</system-reminder>" },
      { type: "text", text: "<system-reminder>\nPostToolUse:Bash hook success: Success\nPostToolUse:Bash hook success: \n</system-reminder>" },
      { type: "text", text: "<system-reminder>Token usage: 1000/200000; 199000 remaining</system-reminder>" },
      { type: "text", text: "  " },
    ] }])
  expect(r2.out.text).toBe("RESULT: pong")
  expect(prompts().length).toBe(1)
})

test("a follow-up Vibe refuses leaves the answered turn as it was, and the next request gives Vibe the history again", async () => {
  const m1 = [{ role: "user", content: 'TOOL echo {"text":"hi"}' }]
  const r1 = await ask(m1)
  const id = r1.out.tools[0].id
  const m2 = [...m1,
    { role: "assistant", content: [{ type: "tool_use", id, name: "echo", input: { text: "hi" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "pong" }, { type: "text", text: "LIMIT" }] }]
  const r2 = await ask(m2)
  // as the same request without the text beside the result answers
  expect(r2.out.stop).toBe("end_turn")
  expect(r2.out.text).toBe("RESULT: pong")
  expect(r2.usage).toEqual({ input_tokens: 100, output_tokens: 4, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 })
  const r3 = await ask([...m2, { role: "assistant", content: [{ type: "text", text: r2.out.text }] }, { role: "user", content: "SAY next" }])
  expect(r3.out.text).toBe("next")
  const last = prompts().at(-1)
  expect(last.text).toContain("[tool result (")
  expect(last.text).toContain("LIMIT")
})

test("a turn's cache writes are its prompts' together", async () => {
  process.env.VIBE_BRIDGE_STUB_TOOL_WRITE = "40"
  try {
    const m1 = [{ role: "user", content: 'TOOL echo {"text":"hi"}' }]
    const r1 = await ask(m1)
    const id = r1.out.tools[0].id
    const r2 = await ask([...m1,
      { role: "assistant", content: [{ type: "tool_use", id, name: "echo", input: { text: "hi" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "pong" }, { type: "text", text: "CACHE 50 10 7" }] }])
    expect(r2.out.text).toBe("RESULT: pongcached")
    expect(r2.usage.cache_creation_input_tokens).toBe(47)
  } finally {
    delete process.env.VIBE_BRIDGE_STUB_TOOL_WRITE
  }
})

test("a client that leaves during the follow-up gets it again from a replay", async () => {
  const m1 = [{ role: "user", content: 'TOOL echo {"text":"hi"}' }]
  const r1 = await ask(m1)
  const id = r1.out.tools[0].id
  const m2 = [...m1,
    { role: "assistant", content: [{ type: "tool_use", id, name: "echo", input: { text: "hi" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "pong" }, { type: "text", text: "SLOW aside" }] }]
  const ac = new AbortController()
  const res = await send({ model: "mistral-medium-3.5", stream: true, system: SYSTEM, tools: TOOLS, messages: m2 }, { signal: ac.signal })
  await waitFor(() => prompts().length === 2)
  ac.abort()
  await waitFor(() => stubLog().some((e) => e.kind === "in" && e.method === "session/cancel"))
  // the client sends it again (SAY in place of SLOW, which the fake would hold again)
  const again = [...m2.slice(0, -1), { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "pong" }, { type: "text", text: "SAY aside" }] }]
  const r3 = await ask(again)
  expect(r3.out.text).toBe("aside")
  const last = prompts().at(-1)
  expect(last.text).toContain("[tool result (")
  expect(last.text).toContain("SAY aside")
})
