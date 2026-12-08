// A conversation goes on after magpie restarts (an update, a quit and a
// start) in the bytes it went in before, so WorkBuddy's prompt cache still
// holds it (unscientific-9 on Discord, magpie v0.1.5810: one account, one
// DeepSeek Harness conversation, 387,584 cached tokens before an update and
// 640 after). What this plugin learned in a run and shapes a chat by — the
// system prompts sent as the user's instructions (refusedSystems) or with a
// comma (commaSystems), the models given a reply after tool results
// (endsAfterTools), and the salt each conversation's id is made with — is
// kept on disk (STATE_FILE) and read by the next run.
//
// A run is the module loaded anew: a fresh import has its own module state,
// as a new process does, and reads the same file.
import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { unz } from "./testdata/unz.mjs"

const dir = mkdtempSync(join(tmpdir(), "wb-restart-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let runs = 0
// run loads the plugin as a new process would, keeping its state in file
async function run(file) {
  process.env.OPENCODE_WORKBUDDY_STATE = file
  try {
    return await import(`./index.mjs?run=${++runs}`)
  } finally {
    delete process.env.OPENCODE_WORKBUDDY_STATE
  }
}

const REFUSAL = JSON.stringify({ code: 11128, msg: "Illegal API invocation from an unapproved channel", requestId: "77e85b2840d5e111705b54090bc89318" })
const refused = () => new Response(REFUSAL, { status: 400, headers: { "content-type": "application/json; charset=utf-8" } })
const done = () => new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })

// chat sends body through Plugin's loader as magpie's host does, answering
// each send with answer(body) or a stream that ends; what went out is in sent
async function chat(Plugin, body, answer = () => undefined) {
  const real = globalThis.fetch
  const sent = []
  globalThis.fetch = async (_url, init) => {
    const b = JSON.parse(unz(init.body))
    sent.push({ body: b, headers: new Headers(init.headers) })
    return answer(b, sent.length) ?? done()
  }
  try {
    const hooks = await Plugin({ client: {} })
    const out = { headers: {} }
    await hooks["chat.headers"]({ sessionID: "ses_restart", model: { providerID: "workbuddy", id: body.model }, provider: { info: { id: "workbuddy" } } }, out)
    const l = await hooks.auth.loader(async () => ({ type: "oauth", access: "tok", uid: "u1", expires: Date.now() + 3600_000 }))
    const res = await l.fetch("https://copilot.tencent.com/v2/chat/completions", { method: "POST", headers: new Headers(out.headers), body: JSON.stringify({ stream: true, ...body }) })
    expect(res.status).toBe(200)
    await res.text()
  } finally {
    globalThis.fetch = real
  }
  return sent
}

const system = { role: "system", content: "You are a careful agent.\nUse the tools to answer. (restart)" }
const ask = { role: "user", content: "Read calc.py." }
const call = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: '{"path":"calc.py"}' } }] }
const result = { role: "tool", tool_call_id: "c1", content: "def add(a, b): return a + b" }
const model = "deepseek-v4.1-flash"

// The system prompt was moved once in the first run (a refusal WorkBuddy
// gave that turn), and every later turn of the conversation went moved and
// was cached so. After a restart the same conversation goes moved at once
// too: sent as written, its head would be another prompt and nothing cached.
test("a system prompt moved in one run goes moved in the next, from its first send", async () => {
  const file = join(dir, "moved.json")
  const first = await run(file)
  // refused as written, taken moved
  const before = await chat(first.WorkBuddyAuthPlugin, { model, messages: [system, ask] }, (_b, n) => (n < 2 ? refused() : undefined))
  expect(before.length).toBe(2)
  const cached = before[1].body.messages
  expect(cached[0].content).toBe(first._internal.DEFAULT_SYSTEM)

  const second = await run(file)
  const after = await chat(second.WorkBuddyAuthPlugin, { model, messages: [system, ask, call, result] })
  expect(after.length).toBe(1)
  // the head the cache was written with, byte for byte
  expect(after[0].body.messages.slice(0, 2)).toEqual(cached)
})

// The salt a conversation's id is made with is the run's own: a new one each
// start gave the same conversation another X-Conversation-ID after every
// restart (plugins#2102), which WorkBuddy's own client never does to a
// conversation it goes on with.
test("a conversation keeps its X-Conversation-ID across a restart", async () => {
  const file = join(dir, "ids.json")
  const one = await chat((await run(file)).WorkBuddyAuthPlugin, { model, messages: [system, ask] })
  const two = await chat((await run(file)).WorkBuddyAuthPlugin, { model, messages: [system, ask, call, result] })
  const id = one[0].headers.get("X-Conversation-ID")
  expect(id).toMatch(/^[0-9a-f]{32}$/)
  expect(two[0].headers.get("X-Conversation-ID")).toBe(id)
  // another file is another machine's: its ids are its own
  const other = await chat((await run(join(dir, "other.json"))).WorkBuddyAuthPlugin, { model, messages: [system, ask] })
  expect(other[0].headers.get("X-Conversation-ID")).not.toBe(id)
})

// a system prompt whose comma passed in one run goes with it in the next
test("a system prompt given a comma in one run has it in the next", async () => {
  const file = join(dir, "comma.json")
  const opener = { role: "system", content: "You are an AI agent powered by Restart Harness." }
  const uncommaed = (b) => b.messages.some((m) => m.role === "system" && /agent powered by/.test(m.content))
  const before = await chat((await run(file)).WorkBuddyAuthPlugin, { model, messages: [opener, ask] }, (b) => (uncommaed(b) ? refused() : undefined))
  expect(before.length).toBe(2)
  const after = await chat((await run(file)).WorkBuddyAuthPlugin, { model, messages: [opener, ask, call, result] })
  expect(after.length).toBe(1)
  expect(after[0].body.messages[0]).toEqual(before[1].body.messages[0])
})

test("the file is the user's alone, and a broken one is started over", async () => {
  const file = join(dir, "own.json")
  await chat((await run(file)).WorkBuddyAuthPlugin, { model, messages: [system, ask] })
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600)
  await Bun.write(file, "{not json")
  const sent = await chat((await run(file)).WorkBuddyAuthPlugin, { model, messages: [system, ask] })
  expect(sent.length).toBe(1)
  expect(sent[0].headers.get("X-Conversation-ID")).toMatch(/^[0-9a-f]{32}$/)
})
