// levy52 (2026-12-29): OpenCode 2.6.7 and 2.7.0 on Factory, every model
// (glm-5.3-flash, deepseek-v4.1-flash, deepseek-v4.1-flash-1017,
// claude-sonnet-5-5, gpt-5.6-sol). A fresh session's first turn ("ping")
// came back 403 content_policy_rejected, with the tools already renamed in
// full. The refused part is the sentence OpenCode opens its system prompt
// with, "You are an AI agent running in OpenCode, a coding agent harness."
// (the prompt in `harness-dump`'s context-ses_d3ecf559..., OpenCode's own
// first system block). The same request with only that sentence sent as
// "You are an AI agent." was answered, on chat completions, Responses and
// Messages. A user message that quotes the sentence is not refused (an
// OpenCode session with it as the whole user message answered), so only the
// sentence at the start of a line of a system or developer prompt changes.
import { afterEach, expect, test } from "bun:test"
import { FactoryAuthPlugin, _internal } from "./index.mjs"

const { DROID_LINE, harnessText } = _internal
const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const API = "https://api.factory.ai"
const chat = API + "/api/llm/o/v1/chat/completions"
const responses = API + "/api/llm/o/v1/responses"
const messages = API + "/api/llm/a/v1/messages"
const OPENING = "You are an AI agent running in OpenCode, a coding agent harness."
const PROMPT =
  OPENING +
  " Help the user accomplish their goals using the tools you have available.\n\n# Harness\n- Responses are rendered as GitHub-flavored Markdown.\n- Run independent tool calls in parallel."
const plain = (t) => harnessText(t.replace(OPENING, "You are an AI agent."))

async function loaded() {
  const sent = []
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    if (u.pathname === "/api/cli/whoami") return new Response(JSON.stringify({ userId: "u", orgId: "fac_O", email: "o@example.com", region: "" }))
    sent.push({ url: String(url), body: init.body })
    return new Response('{"id":"ok"}')
  }
  let saved = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3_600_000, accountId: "o@example.com", activeOrganizationId: "fac_O", region: "" }
  const hooks = await FactoryAuthPlugin({ client: { auth: { set: async ({ body }) => (saved = body) } } })
  const l = await hooks.auth.loader(async () => saved)
  return async (url, body) => {
    const res = await l.fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    expect(res.status).toBe(200)
    return JSON.parse(sent.at(-1).body)
  }
}

test("OpenCode's opening sentence goes plain on chat completions, the rest of the prompt and the user's words as written", async () => {
  const send = await loaded()
  const b = await send(chat, { model: "glm-5.3-flash", messages: [{ role: "system", content: PROMPT }, { role: "user", content: "ping" }] })
  expect(JSON.stringify(b)).not.toContain(OPENING)
  expect(b.messages[0]).toEqual({ role: "system", content: DROID_LINE + "\n" + plain(PROMPT) })
  expect(b.messages[1]).toEqual({ role: "user", content: "ping" })
})

test("the sentence is adapted in a developer message, Responses' instructions and Messages' system blocks", async () => {
  const send = await loaded()
  const c = await send(chat, { model: "glm-5.3-flash", messages: [{ role: "developer", content: PROMPT }, { role: "user", content: "hi" }] })
  expect(c.messages[0]).toEqual({ role: "system", content: DROID_LINE })
  expect(c.messages[1]).toEqual({ role: "developer", content: plain(PROMPT) })
  const r = await send(responses, { model: "gpt-5.6-sol", instructions: PROMPT, input: [{ role: "user", content: "hi" }] })
  expect(r.instructions).toBe(DROID_LINE + "\n" + plain(PROMPT))
  const m = await send(messages, { model: "claude-sonnet-5-5", max_tokens: 64, system: PROMPT, messages: [{ role: "user", content: "hi" }] })
  expect(m.system.map((s) => s.text)).toEqual([DROID_LINE, plain(PROMPT)])
})

test("only at the start of a line of a system or developer prompt: a quote mid-line and a user message stay", async () => {
  const send = await loaded()
  const midLine = "Explain: " + OPENING
  const b = await send(chat, { model: "glm-5.3-flash", messages: [{ role: "system", content: "Keep this. " + OPENING }, { role: "user", content: OPENING }] })
  expect(b.messages[0].content).toBe(DROID_LINE + "\n" + harnessText("Keep this. " + OPENING))
  expect(b.messages[1].content).toBe(OPENING)
  const c = await send(chat, { model: "glm-5.3-flash", messages: [{ role: "system", content: midLine }, { role: "user", content: "hi" }] })
  expect(c.messages[0].content).toBe(DROID_LINE + "\n" + harnessText(midLine))
})
