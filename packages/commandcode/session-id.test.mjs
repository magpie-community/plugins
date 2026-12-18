// Command Code's Provider API requires a session id on every message
// request from 2026-12-23 (commandcode.ai/docs/provider#session-id): one
// value per conversation, any printable ASCII up to 256 characters, sent in
// CommandCode-Session-Id. The plugin takes the host's conversation id (the
// chat.headers hook, magpie's x-magpie-session, OpenCode's session headers)
// as a UUID made from it, and falls back to one UUID per account.
import { afterEach, expect, test } from "bun:test"
import { CommandCodePlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.subsSeen.clear()
  _internal.extraSeen.clear()
  _internal.sessionIds.clear()
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const PROVIDER = "https://api.commandcode.ai/provider/v1"

// record answers every Provider API request and notes what went out.
function record() {
  const sent = []
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const path = new URL(url).pathname
    const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined))
    sent.push({ url, path, headers })
    if (path.startsWith("/provider/")) return Response.json({ choices: [] })
    return new Response("", { status: 404 })
  }
  return sent
}

async function loader(auth = { type: "api", key: "k-pro", metadata: { plan: "Pro" } }) {
  const hooks = await CommandCodePlugin()
  return { hooks, opts: await hooks.auth.loader(async () => auth) }
}

test("chat.headers names the conversation with CommandCode-Session-Id on this provider alone", async () => {
  const { hooks } = await loader()
  const out = { headers: {} }
  await hooks["chat.headers"]({ sessionID: "ses_alpha", model: { providerID: "commandcode-plan" } }, out)
  const id = out.headers["CommandCode-Session-Id"]
  expect(id).toMatch(UUID)
  expect(id).toBe(_internal.sessionIdOf("ses_alpha"))
  expect(id).not.toContain("ses_alpha")

  const again = { headers: {} }
  await hooks["chat.headers"]({ sessionID: "ses_alpha", model: { providerID: "commandcode-plan" } }, again)
  expect(again.headers["CommandCode-Session-Id"]).toBe(id)

  const other = { headers: {} }
  await hooks["chat.headers"]({ sessionID: "ses_beta", model: { providerID: "commandcode-plan" } }, other)
  expect(other.headers["CommandCode-Session-Id"]).not.toBe(id)

  const viaProvider = { headers: {} }
  await hooks["chat.headers"]({ sessionID: "ses_beta", provider: { info: { id: "commandcode-plan" } } }, viaProvider)
  expect(viaProvider.headers["CommandCode-Session-Id"]).toBe(other.headers["CommandCode-Session-Id"])

  const foreign = { headers: {} }
  await hooks["chat.headers"]({ sessionID: "ses_alpha", model: { providerID: "other" }, provider: { info: { id: "other" } } }, foreign)
  expect(foreign.headers).toEqual({})

  const empty = { headers: {} }
  await hooks["chat.headers"]({ model: { providerID: "commandcode-plan" } }, empty)
  expect(empty.headers).toEqual({})
})

test("chat, responses and messages requests carry the conversation's session id", async () => {
  for (const path of ["/chat/completions", "/responses", "/messages"]) {
    const sent = record()
    const { hooks, opts } = await loader()
    const out = { headers: {} }
    await hooks["chat.headers"]({ sessionID: "conv-1", model: { providerID: "commandcode-plan" } }, out)
    const body =
      path === "/messages"
        ? { model: "claude-sonnet-5-5", max_tokens: 16, messages: [{ role: "user", content: "hi" }] }
        : path === "/responses"
          ? { model: "gpt-6-sol", input: "hi" }
          : { model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }
    const res = await opts.fetch(PROVIDER + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...out.headers },
      body: JSON.stringify(body),
    })
    expect(res.status).toBe(200)
    const s = sent.filter((x) => x.path === "/provider/v1" + path)
    expect(s).toHaveLength(1)
    expect(s[0].headers.get("CommandCode-Session-Id")).toBe(out.headers["CommandCode-Session-Id"])
    expect(s[0].headers.get("CommandCode-Session-Id")).toMatch(UUID)
  }
})

test("without the hook, the host's session header names the conversation and stays off the wire", async () => {
  const sent = record()
  const { opts } = await loader()
  const send = async (headers) => {
    const res = await opts.fetch(PROVIDER + "/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
    })
    await res.text()
    return sent.filter((s) => s.path.endsWith("/chat/completions")).at(-1)
  }

  const magpie = await send({ "x-magpie-session": "magpie-0123456789abcdef01234567" })
  expect(magpie.headers.get("CommandCode-Session-Id")).toBe(_internal.sessionIdOf("magpie-0123456789abcdef01234567"))
  expect(magpie.headers.get("x-magpie-session")).toBeNull()
  expect([magpie.url, ...[...magpie.headers].flat()].join("\n")).not.toMatch(/magpie/i)

  const sources = [
    ["x-magpie-conversation", "magpie-conv-1"],
    ["x-opencode-session-id", "opencode-session-1"],
    ["x-opencode-session", "opencode-session-2"],
    ["x-session-id", "ses_1"],
    ["x-claude-code-session-id", "cc-1"],
    ["session-id", "codex-1"],
    ["x-session-affinity", "affinity-1"],
    ["x-deepseek-harness-session-id", "dsh-1"],
  ]
  for (const [name, value] of sources) {
    const s = await send({ [name]: value })
    expect(s.headers.get("CommandCode-Session-Id")).toBe(_internal.sessionIdOf(value))
  }
  const same = await send({ "x-opencode-session-id": "opencode-session-1" })
  expect(same.headers.get("CommandCode-Session-Id")).toBe(_internal.sessionIdOf("opencode-session-1"))
  const other = await send({ "x-opencode-session-id": "opencode-session-other" })
  expect(other.headers.get("CommandCode-Session-Id")).not.toBe(same.headers.get("CommandCode-Session-Id"))
})

test("without a host session, each account keeps one stable fallback UUID", async () => {
  const sent = record()
  let auth = { type: "api", key: "key-a", metadata: { plan: "Pro" } }
  const hooks = await CommandCodePlugin()
  const opts = await hooks.auth.loader(async () => auth)
  const send = async () => {
    const res = await opts.fetch(PROVIDER + "/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
    })
    await res.text()
    return sent.filter((s) => s.path.endsWith("/chat/completions")).at(-1).headers.get("CommandCode-Session-Id")
  }
  const a1 = await send()
  expect(a1).toMatch(UUID)
  expect(await send()).toBe(a1)
  auth = { type: "api", key: "key-b", metadata: { plan: "Pro" } }
  const b = await send()
  expect(b).toMatch(UUID)
  expect(b).not.toBe(a1)
  auth = { type: "api", key: "key-a", metadata: { plan: "Pro" } }
  expect(await send()).toBe(a1)
})

test("a valid caller session header is kept and an invalid one is replaced", async () => {
  const sent = record()
  const { opts } = await loader()
  const send = async (headers) => {
    const res = await opts.fetch(PROVIDER + "/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
    })
    await res.text()
    return sent.filter((s) => s.path.endsWith("/chat/completions")).at(-1).headers.get("CommandCode-Session-Id")
  }
  expect(await send({ "CommandCode-Session-Id": "caller-session" })).toBe("caller-session")
  const tooLong = "x".repeat(257)
  const replaced = await send({ "CommandCode-Session-Id": tooLong })
  expect(replaced).toMatch(UUID)
  expect(replaced).not.toBe(tooLong)
  // whitespace trims and empty names are ignored
  expect(_internal.sessionIdOf("  conv  ")).toBe(_internal.sessionIdOf("conv"))
  expect(_internal.sessionIdOf("")).toBe("")
  expect(_internal.sessionIdOf(undefined)).toBe("")
  expect(_internal.sessionIdOf("conv")).toMatch(UUID)
  expect(_internal.sessionIdOf("conv").length).toBeLessThanOrEqual(256)
})
