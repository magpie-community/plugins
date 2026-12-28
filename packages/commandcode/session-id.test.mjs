// Command Code's session id (commandcode.ai/docs/provider#session-id): the
// Provider API takes "one stable value per conversation, sent in the
// CommandCode-Session-Id header", the same on every request of it and new
// for the next; from 2026-12-23 a GOAT, Pro or Max request without one is
// refused (400 session_id_required). Go's /v1/generate is sent the
// conversation's as x-session-id, the header the CLI sends its session in.
import { afterEach, expect, test } from "bun:test"
import { CommandCodePlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.subsSeen.clear()
})

const OK_LINES = [{ type: "text-delta", text: "ok" }, { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 1 } }]
  .map((l) => JSON.stringify(l))
  .join("\n")

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// setup records each request for a reply, its path and headers, answered
// as Command Code would, without the network
function setup() {
  const sent = []
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url ?? String(input)
    const path = new URL(url).pathname
    // the plan's lookups (billing) aren't requests for a reply
    if (path === "/v1/generate" || path.startsWith("/provider/v1/"))
      sent.push({ path, headers: new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined)) })
    if (path === "/v1/generate") return new Response(OK_LINES + "\n")
    if (path.endsWith("/chat/completions") || path.endsWith("/messages") || path.endsWith("/responses")) return Response.json({ choices: [] })
    return new Response("", { status: 404 })
  }
  return sent
}

// ask sends one request the way OpenCode or magpie's host does: the
// chat.headers hook's headers, then the loader's fetch with them
async function ask(hooks, plan, { session, headers = {}, path = "/chat/completions" } = {}) {
  const out = { headers: {} }
  if (session !== undefined) await hooks["chat.headers"]({ sessionID: session, model: { providerID: "commandcode-plan", id: "deepseek/deepseek-v4-flash" } }, out)
  const opts = await hooks.auth.loader(async () => ({ type: "api", key: "k-" + plan, metadata: { plan } }))
  const body =
    path === "/messages"
      ? { model: "claude-sonnet-4-6", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }
      : { model: "deepseek/deepseek-v4-flash", stream: false, messages: [{ role: "user", content: "hi" }] }
  return opts.fetch("https://api.commandcode.ai/provider/v1" + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...out.headers, ...headers },
    body: JSON.stringify(body),
  })
}

test("every Provider API request carries CommandCode-Session-Id, the same for a conversation and new for the next", async () => {
  const sent = setup()
  const hooks = await CommandCodePlugin()
  for (const path of ["/chat/completions", "/messages", "/chat/completions"]) await ask(hooks, "Pro", { session: "ses_one", path })
  await ask(hooks, "Pro", { session: "ses_two" })
  expect(sent.map((s) => s.path)).toEqual(["/provider/v1/chat/completions", "/provider/v1/messages", "/provider/v1/chat/completions", "/provider/v1/chat/completions"])
  const ids = sent.map((s) => s.headers.get("CommandCode-Session-Id"))
  for (const id of ids) expect(id).toMatch(UUID)
  expect(ids[1]).toBe(ids[0])
  expect(ids[2]).toBe(ids[0])
  expect(ids[3]).not.toBe(ids[0])
  // the session it was made from, and the header that carried it to the
  // fetch, reach no one
  for (const s of sent) {
    expect(s.headers.has("x-magpie-commandcode-session")).toBe(false)
    expect([...s.headers.values()].join("\n")).not.toContain("ses_one")
  }
})

test("the id is the conversation's in a new process too", async () => {
  const sent = setup()
  await ask(await CommandCodePlugin(), "GOAT", { session: "ses_one" })
  await ask(await CommandCodePlugin(), "GOAT", { session: "ses_one" })
  expect(sent[1].headers.get("CommandCode-Session-Id")).toBe(sent[0].headers.get("CommandCode-Session-Id"))
  expect(sent[0].headers.get("CommandCode-Session-Id")).toBe(_internal.uuidOf("ses_one", "k-GOAT"))
})

test("the session the agent named to magpie comes first, and one already sent as CommandCode-Session-Id goes as it came", async () => {
  const sent = setup()
  const hooks = await CommandCodePlugin()
  await ask(hooks, "Max", { session: "magpie-0123456789abcdef01234567", headers: { "x-magpie-session": "claude-sess-1" } })
  await ask(hooks, "Max", { session: "magpie-fedcba9876543210fedcba98", headers: { "x-magpie-session": "claude-sess-1" } })
  await ask(hooks, "Max", { headers: { "x-session-id": "ses_oc2" } })
  await ask(hooks, "Max", { session: "ses_one", headers: { "CommandCode-Session-Id": "mine-1" } })
  const ids = sent.map((s) => s.headers.get("CommandCode-Session-Id"))
  expect(ids[0]).toBe(_internal.uuidOf("claude-sess-1", "k-Max"))
  expect(ids[1]).toBe(ids[0])
  expect(ids[2]).toBe(_internal.uuidOf("ses_oc2", "k-Max"))
  expect(ids[3]).toBe("mine-1")
})

test("a request that names no conversation still carries one, its account's for as long as the plugin runs", async () => {
  const sent = setup()
  const hooks = await CommandCodePlugin()
  await ask(hooks, "Pro")
  await ask(hooks, "Pro")
  await ask(hooks, "Max")
  const ids = sent.map((s) => s.headers.get("CommandCode-Session-Id"))
  expect(ids[0]).toMatch(UUID)
  expect(ids[1]).toBe(ids[0])
  expect(ids[2]).toMatch(UUID)
  expect(ids[2]).not.toBe(ids[0])
})

test("one conversation on two accounts has an id on each, so the two aren't linked", async () => {
  const sent = setup()
  const hooks = await CommandCodePlugin()
  await ask(hooks, "Pro", { session: "ses_one" })
  await ask(hooks, "Max", { session: "ses_one" })
  expect(sent[0].headers.get("CommandCode-Session-Id")).toMatch(UUID)
  expect(sent[1].headers.get("CommandCode-Session-Id")).not.toBe(sent[0].headers.get("CommandCode-Session-Id"))
})

test("a CommandCode-Session-Id Command Code wouldn't take is made one it takes", async () => {
  const sent = setup()
  const hooks = await CommandCodePlugin()
  await ask(hooks, "Pro", { session: "ses_one", headers: { "CommandCode-Session-Id": "caf\u00e9" } })
  await ask(hooks, "Pro", { session: "ses_one", headers: { "CommandCode-Session-Id": "x".repeat(257) } })
  for (const s of sent) expect(s.headers.get("CommandCode-Session-Id")).toBe(_internal.uuidOf("ses_one", "k-Pro"))
})

test("Go's /v1/generate is sent the conversation's session as x-session-id, as the CLI sends its session's", async () => {
  const sent = setup()
  const hooks = await CommandCodePlugin()
  await ask(hooks, "Go", { session: "ses_one" })
  await ask(hooks, "Go", { session: "ses_one" })
  await ask(hooks, "Go", { session: "ses_two" })
  expect(sent.map((s) => s.path)).toEqual(["/v1/generate", "/v1/generate", "/v1/generate"])
  const ids = sent.map((s) => s.headers.get("x-session-id"))
  expect(ids[0]).toBe(_internal.uuidOf("ses_one", "k-Go"))
  expect(ids[1]).toBe(ids[0])
  expect(ids[2]).toBe(_internal.uuidOf("ses_two", "k-Go"))
  for (const s of sent) expect(s.headers.has("x-magpie-commandcode-session")).toBe(false)
})

test("chat.headers names Command Code's requests only", async () => {
  const hooks = await CommandCodePlugin()
  const other = { headers: {} }
  await hooks["chat.headers"]({ sessionID: "ses_one", model: { providerID: "anthropic", id: "claude-sonnet-5" } }, other)
  expect(other.headers).toEqual({})
})
