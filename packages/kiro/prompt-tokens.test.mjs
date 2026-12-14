// The input a reply reports is the plugin's estimate of the prompt it sent,
// not Kiro's contextUsagePercentage times the model's listed window
// (plugins#1774, skytechfyh). Kiro sends no token counts; its percentage is
// how full its own context window is, and came out at about twice the
// prompt: 62.7K for a prompt kiro2cc-proxy's cl100k counts at 30.2K, so
// magpie showed $3.99 for 36 calls where the proxy showed $0.43. The cache
// stays unknown and the credits are Kiro's own. Everything runs against a
// fake Kiro: no network.
import { expect, test, afterAll, afterEach } from "bun:test"
import { KiroAuthPlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
const offline = async () => { throw new Error("no network in tests") }
globalThis.fetch = offline
afterEach(() => (globalThis.fetch = offline))
afterAll(() => (globalThis.fetch = real))

function frame(headers, payload) {
  const enc = new TextEncoder()
  const hs = []
  for (const [k, v] of Object.entries(headers)) {
    const name = enc.encode(k)
    const val = enc.encode(v)
    const h = new Uint8Array(1 + name.length + 1 + 2 + val.length)
    h[0] = name.length
    h.set(name, 1)
    h[1 + name.length] = 7
    new DataView(h.buffer).setUint16(2 + name.length, val.length)
    h.set(val, 4 + name.length)
    hs.push(h)
  }
  const hlen = hs.reduce((n, h) => n + h.length, 0)
  const body = enc.encode(JSON.stringify(payload))
  const total = 12 + hlen + body.length + 4
  const out = new Uint8Array(total)
  const v = new DataView(out.buffer)
  v.setUint32(0, total)
  v.setUint32(4, hlen)
  let i = 12
  for (const h of hs) {
    out.set(h, i)
    i += h.length
  }
  out.set(body, i)
  return out
}
const ev = (type, payload) => frame({ ":message-type": "event", ":event-type": type }, payload)
const stream = (frames) => new Response(new ReadableStream({ start(c) { for (const f of frames.flat()) c.enqueue(f); c.close() } }), { status: 200 })
const use = (id, name, input) => [ev("toolUseEvent", { toolUseId: id, name, input: JSON.stringify(input) }), ev("toolUseEvent", { toolUseId: id, name, stop: true })]

const MODEL = "claude-sonnet-4.5"
// the listing Kiro gave for claude-sonnet-4.5 (rate.test.mjs)
const LISTED = { models: [{ modelId: MODEL, modelName: MODEL, tokenLimits: { maxInputTokens: 200000, maxOutputTokens: 64000 } }] }
// Kiro's last events for #1774's prompt: 31.35% of 200K is the 62.7K the
// plugin reported
const ending = (pct = 31.35, credits = 0.19) => [
  ev("metadataEvent", { stopReason: "END_TURN" }),
  ev("contextUsageEvent", { contextUsagePercentage: pct }),
  ev("meteringEvent", { unit: "credit", unitPlural: "credits", usage: credits }),
]

function kiro(turns) {
  const sent = []
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    if (/ListAvailableModels|List-Available-Models/.test(u)) return Response.json(LISTED)
    if (u.includes("generateAssistantResponse")) {
      sent.push(JSON.parse(init.body))
      const t = turns[sent.length - 1]
      if (!t) throw new Error("Kiro asked more turns than scripted")
      return stream(t)
    }
    if (new Headers(init.headers).get("x-amz-target") === "AmazonCodeWhispererStreamingService.InvokeMCP")
      return Response.json({ jsonrpc: "2.0", id: "1", result: { content: [{ type: "text", text: JSON.stringify({ results: [{ title: "Page", url: "https://example.com/a", snippet: "s" }] }) }] } })
    return new Response("{}", { status: 400 })
  }
  return sent
}

const KEY = { type: "api", key: "ksk_secretsecretsecret" }
const READ = { name: "Read", description: "read a file", input_schema: { type: "object", properties: { path: { type: "string" } } } }

async function ask(body) {
  // the window the old reckoning used is the one Kiro listed
  await _internal.listModels({ region: "us-east-1", token: "t", profile: "arn:aws:codewhisperer:us-east-1:111111111111:profile/TEST" })
  const hooks = await KiroAuthPlugin({ client: { auth: { set: async () => {} } } })
  const l = await hooks.auth.loader(async () => KEY)
  return l.fetch("https://kiro.invalid/v1/messages", { method: "POST",
    body: JSON.stringify({ model: MODEL, max_tokens: 1024, messages: [{ role: "user", content: "hi" }], ...body }) })
}

async function usageOf(res, streamed) {
  if (!streamed) return (await res.json()).usage
  let last
  for (const line of (await res.text()).split("\n"))
    if (line.startsWith("data: ")) {
      const d = JSON.parse(line.slice(6))
      if (d.type === "message_delta") last = d.usage
    }
  return last
}

// textsOf is every text the body sends, as a reader of the body finds them,
// apart from promptTokens
function textsOf(body) {
  const s = body.conversationState
  const out = []
  for (const e of [...(s.history ?? []), s.currentMessage]) {
    const u = e.userInputMessage
    if (u) {
      out.push(u.content ?? "")
      for (const r of u.userInputMessageContext?.toolResults ?? []) for (const c of r.content) out.push(c.text)
      for (const t of u.userInputMessageContext?.tools ?? [])
        if (t.toolSpecification) out.push(t.toolSpecification.name, t.toolSpecification.description, JSON.stringify(t.toolSpecification.inputSchema.json))
    }
    const a = e.assistantResponseMessage
    if (a) {
      out.push(a.content ?? "")
      for (const c of a.toolUses ?? []) out.push(c.name, JSON.stringify(c.input))
    }
  }
  return out
}

for (const streamed of [false, true])
  test(`the input is the prompt sent, not Kiro's context percentage of the listed window (${streamed ? "streamed" : "buffered"})`, async () => {
    const system = "Follow the house style. ".repeat(1700) // 40,800 characters, about 10K tokens
    const sent = kiro([[ev("assistantResponseEvent", { content: "OK" }), ...ending()]])
    const res = await ask({ system, tools: [READ], stream: streamed })
    expect(res.status).toBe(200)
    const u = await usageOf(res, streamed)
    expect(sent.length).toBe(1)
    const chars = textsOf(sent[0]).join("").length
    expect(chars).toBeGreaterThan(system.length)
    // four characters a token, within a few tokens of the joins between texts
    expect(u.input_tokens).toBeGreaterThanOrEqual(Math.floor(chars / 4))
    expect(u.input_tokens).toBeLessThanOrEqual(Math.ceil(chars / 4) + 8)
    expect(u.input_tokens).toBe(_internal.promptTokens(sent[0]))
    expect(u.input_tokens).not.toBe(62700) // 31.35% of 200K
    // still an estimate: the cache is unknown, Kiro's credits go on
    expect(u.magpie_cache_unknown).toBe(true)
    expect(u).not.toHaveProperty("cache_read_input_tokens")
    expect(u).not.toHaveProperty("cache_creation_input_tokens")
    expect(u.credit).toBe(0.19)
    expect(u.output_tokens).toBe(1)
  })

test("a search's turns each count their own prompt, summed", async () => {
  const SEARCH = { type: "web_search_20250305", name: "web_search", max_uses: 3 }
  const sent = kiro([
    [...use("tu1", "web_search", { query: "magpie release" }), ...ending(20, 0.25)],
    [ev("assistantResponseEvent", { content: "Magpie 2 is out." }), ...ending(25, 0.5)],
  ])
  const u = (await (await ask({ system: "Be brief. ".repeat(500), tools: [SEARCH] })).json()).usage
  expect(sent.length).toBe(2)
  const each = sent.map((b) => _internal.promptTokens(b))
  expect(each[1]).toBeGreaterThan(each[0]) // the second carries the search's call and its result
  expect(u.input_tokens).toBe(each[0] + each[1])
  expect(u.credit).toBe(0.75)
  expect(u.magpie_cache_unknown).toBe(true)
})

const built = (req) => _internal.kiroSent({ model: MODEL, ...req }, MODEL, "", 0, "c", "scope", undefined)

test("promptTokens: ASCII at four characters a token, each other character a token, an image 1600", async () => {
  const plain = _internal.promptTokens(await built({ messages: [{ role: "user", content: "a".repeat(4000) }] }))
  expect(plain).toBe(1000)
  const cjk = _internal.promptTokens(await built({ messages: [{ role: "user", content: "你好世界".repeat(250) }] }))
  expect(cjk).toBe(1000)
  const png = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=".repeat(1000) } }
  const pic = _internal.promptTokens(await built({ messages: [{ role: "user", content: [{ type: "text", text: "a".repeat(4000) }, png] }] }))
  expect(pic).toBe(1000 + 1600) // the image's Base64 is not counted as text
})

test("promptTokens counts what is sent: Claude Code's billing line, which isn't, doesn't count", async () => {
  const messages = [{ role: "user", content: "hi" }]
  const text = "You are Claude Code. ".repeat(200)
  const without = _internal.promptTokens(await built({ system: [{ type: "text", text }], messages }))
  const withLine = _internal.promptTokens(await built({
    system: [{ type: "text", text: "x-anthropic-billing-header: cc_version=2.1.327.abc; cc_entrypoint=cli; cch=0f3a9;" }, { type: "text", text }], messages }))
  expect(withLine).toBe(without)
})

test("promptTokens counts tool calls, results and the tools offered", async () => {
  const base = { messages: [{ role: "user", content: "read a" }] }
  const offered = _internal.promptTokens(await built({ ...base, tools: [READ] }))
  expect(offered).toBeGreaterThan(_internal.promptTokens(await built(base)))
  const called = _internal.promptTokens(await built({ tools: [READ], messages: [
    { role: "user", content: "read a" },
    { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: { path: "a" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "b".repeat(4000) }] },
  ] }))
  expect(called).toBeGreaterThan(offered + 1000)
})
