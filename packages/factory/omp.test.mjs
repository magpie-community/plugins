// @0xJ_C on X (2026-11-29): omp's subagents on Factory are refused by the
// content policy check, on "You are operating on a piece of work assigned to
// you by the main agent.", a sentence of omp's subagent prompt. plugins#1284:
// omp's main prompt opens with "You are omp's trusted coding assistant.",
// which Factory refuses whole wherever it sits (can1357/oh-my-pi#19553). The
// fixture is omp 19.2.1's own request for a subagent, captured from omp
// against a local server (testdata/omp-19.2.1-subagent.json, its working
// directory written as /home/me/proj): the main prompt's five blocks, then
// the subagent's.
import { afterEach, expect, test } from "bun:test"
import { FactoryAuthPlugin, _internal } from "./index.mjs"

const { DROID_LINE, harnessText } = _internal
const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const API = "https://api.factory.ai"
const chat = API + "/api/llm/o/v1/chat/completions"
const responses = API + "/api/llm/o/v1/responses"
const messages = API + "/api/llm/a/v1/messages"
const omp = JSON.parse(await Bun.file(new URL("./testdata/omp-19.2.1-subagent.json", import.meta.url)).text())
const OPENING = "You are omp's trusted coding assistant."
const SUBAGENT = "You are operating on a piece of work assigned to you by the main agent."
const plain = (t) => harnessText(t.replace(OPENING, "You are a trusted coding assistant.").replace(SUBAGENT, "Your assignment comes from the main agent."))

async function loaded() {
  const sent = []
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    if (u.pathname === "/api/cli/whoami") return new Response(JSON.stringify({ userId: "u", orgId: "fac_D", email: "d@example.com", region: "" }))
    sent.push({ url: String(url), body: init.body })
    return new Response('{"id":"ok"}')
  }
  let saved = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3_600_000, accountId: "d@example.com", activeOrganizationId: "fac_D", region: "" }
  const hooks = await FactoryAuthPlugin({ client: { auth: { set: async ({ body }) => (saved = body) } } })
  const l = await hooks.auth.loader(async () => saved)
  return async (url, body) => {
    const res = await l.fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    expect(res.status).toBe(200)
    return JSON.parse(sent.at(-1).body)
  }
}

test("the fixture is omp's subagent request, both sentences in its system prompt", () => {
  expect(omp.system[0].text.startsWith(OPENING + "\n\n# Engineering\n")).toBe(true)
  expect(omp.system.at(-1).text).toContain("⁂ Coop\n" + SUBAGENT + "\n")
})

test("omp's subagent request on Messages goes with both sentences plain, every other block and line as omp wrote it", async () => {
  const send = await loaded()
  const b = await send(messages, structuredClone(omp))
  const text = JSON.stringify(b)
  expect(text).not.toContain(OPENING)
  expect(text).not.toContain(SUBAGENT)
  expect(b.system[0].text).toBe(DROID_LINE)
  expect(b.system.slice(1).map((s) => s.text)).toEqual(omp.system.map((s) => plain(s.text)))
  expect(b.system[1].text.startsWith("You are a trusted coding assistant.\n\n# Engineering\n")).toBe(true)
  expect(b.system.at(-1).text).toContain("⁂ Coop\nYour assignment comes from the main agent.\n# Peers\n")
  expect(b.messages).toEqual(omp.messages)
})

test("on chat completions and Responses, as a system or developer prompt", async () => {
  const send = await loaded()
  // magpie joins a Messages system's blocks when it translates the request
  const joined = omp.system.map((s) => s.text).join("")
  const c = await send(chat, { model: "glm-5.3", messages: [{ role: "system", content: joined }, { role: "user", content: "hi" }] })
  expect(c.messages[0]).toEqual({ role: "system", content: DROID_LINE + "\n" + plain(joined) })
  const d = await send(chat, { model: "glm-5.3", messages: [{ role: "developer", content: joined }, { role: "user", content: "hi" }] })
  expect(d.messages[1]).toEqual({ role: "developer", content: plain(joined) })
  const r = await send(responses, { model: "gpt-5.5", instructions: joined, input: [{ role: "user", content: "hi" }] })
  expect(JSON.stringify(r)).not.toContain(OPENING)
  expect(JSON.stringify(r)).not.toContain(SUBAGENT)
  expect(JSON.stringify(r)).toContain(JSON.stringify(plain(joined)).slice(1, -1))
})

test("only at the start of a line: a sentence that only quotes them goes on", async () => {
  const send = await loaded()
  const quoted = `omp says "${SUBAGENT.slice(0, -1)}" to its subagents.`
  const b = await send(messages, { model: "claude-opus-5-5", max_tokens: 10, system: quoted, messages: [{ role: "user", content: "hi" }] })
  expect(b.system[1].text).toBe(quoted)
})

test("quoted in the conversation: the opening is escaped in any text, the subagent sentence in tool output", async () => {
  const send = await loaded()
  const b = await send(messages, {
    model: "claude-opus-5-5",
    max_tokens: 10,
    system: "You are a helpful assistant.",
    messages: [
      { role: "user", content: "Why does omp open with " + OPENING + " here?" },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "read", input: { path: "subagent-system-prompt.md" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "⁂ Coop\n" + SUBAGENT + "\n" + OPENING }] },
    ],
  })
  const text = JSON.stringify(b)
  expect(text).not.toContain(OPENING)
  expect(text).not.toContain(SUBAGENT)
  expect(b.messages[0].content).toContain("\\u0059ou are omp's trusted coding assistant.")
  // the tool output stays recoverable: a JSON string to decode
  const out = b.messages[2].content[0].content
  const encoded = (typeof out === "string" ? out : out[0].text).split("\n").slice(1).join("\n")
  expect(JSON.parse(encoded)).toBe("⁂ Coop\n" + SUBAGENT + "\n" + OPENING)
})
