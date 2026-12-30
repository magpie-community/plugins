// plugins#2881 (arkii): Kiro answers a model it has taken from an account
// with a 200 whose whole text is "Your access to this model is restricted…",
// ended CONTENT_FILTERED, up to an hour before ListAvailableModels leaves the
// model out. Passed on as the model's words, it ended the agent's turn (362
// times in a day over some 20 accounts), while the next request, on another
// account, was answered 131 times of 131. It is a status now, in words
// magpie's gateway reads as this model alone refused to this account.
import { test, expect, beforeAll, afterAll } from "bun:test"
import { _internal } from "./index.mjs"

const { events, reply, generate, features } = _internal
const NOTICE = "Your access to this model is restricted. You can continue using other available models. Contact support if you believe this is a mistake."

let realFetch
beforeAll(() => { realFetch = globalThis.fetch; features.clear() })
afterAll(() => { globalThis.fetch = realFetch; features.clear() })

function frame(headers, payload) {
  const enc = new TextEncoder()
  const hs = Object.entries(headers).map(([k, v]) => {
    const [name, val] = [enc.encode(k), enc.encode(v)]
    const h = new Uint8Array(4 + name.length + val.length)
    h[0] = name.length
    h.set(name, 1)
    h[1 + name.length] = 7
    new DataView(h.buffer).setUint16(2 + name.length, val.length)
    h.set(val, 4 + name.length)
    return h
  })
  const body = enc.encode(JSON.stringify(payload))
  const hlen = hs.reduce((n, h) => n + h.length, 0)
  const out = new Uint8Array(16 + hlen + body.length)
  const v = new DataView(out.buffer)
  v.setUint32(0, out.length)
  v.setUint32(4, hlen)
  let i = 12
  for (const h of hs) { out.set(h, i); i += h.length }
  out.set(body, i)
  return out
}
const ev = (type, payload) => frame({ ":message-type": "event", ":event-type": type }, payload)
const text = (content) => ev("assistantResponseEvent", { content })
const end = (stopReason) => ev("metadataEvent", { stopReason })
const body = (...fs) => new ReadableStream({ start(c) { for (const f of fs) c.enqueue(f); c.close() } })
const ask = (b, streaming, budget = 0) => reply(events(b, "claude-opus-5.6", budget), "claude-opus-5.6", streaming)

// what magpie asks of a refusal for one model (provider.ModelUnserved), and
// must not find in it (provider.QuotaWords): the account would rest whole
const UNSERVED = /model.{0,80}not available/i
const QUOTA = /quota|insufficient|balance|credit|billing|exceeded|rate.?limit|usage.?limit|limit.?reached|too many requests|overloaded/i

async function refused(res) {
  expect(res.status).toBe(404)
  const { error } = await res.json()
  expect(error.message).toContain("claude-opus-5.6")
  expect(error.message).toContain(NOTICE)
  expect(error.message).toMatch(UNSERVED)
  expect(error.message).not.toMatch(QUOTA)
  // the sign-in is fine: magpie doesn't mark the account
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
}

for (const streaming of [true, false])
  for (const budget of [0, 4096]) {
    const how = `${streaming ? "streamed" : "whole"}${budget ? ", thinking" : ""}`
    test(`a model taken from the account is a status, not the answer (${how})`, async () => {
      await refused(await ask(body(text(NOTICE), end("CONTENT_FILTERED")), streaming, budget))
      // in pieces, with the credits read between them
      await refused(await ask(body(text("Your acc"), text("ess to this model"), ev("meteringEvent", { usage: 0 }), text(NOTICE.slice(25)), end("CONTENT_FILTERED")), streaming, budget))
    })

    test(`every other reply comes as it did (${how})`, async () => {
      const said = async (...fs) => {
        const res = await ask(body(...fs), streaming, budget)
        expect(res.status).toBe(200)
        if (!streaming) {
          const m = await res.json()
          return [m.content.filter((b) => b.type === "text").map((b) => b.text).join(""), m.stop_reason]
        }
        const evs = (await res.text()).split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)))
        return [evs.map((e) => e.delta?.text ?? "").join(""), evs.map((e) => e.delta?.stop_reason).filter(Boolean).at(-1)]
      }
      // the filter turning the request itself away stays the agent's refusal
      expect(await said(text("I can't help with that."), end("CONTENT_FILTERED"))).toEqual(["I can't help with that.", "refusal"])
      // a model quoting the line ends its turn, and nothing of it is lost
      expect(await said(text(NOTICE), end("END_TURN"))).toEqual([NOTICE, "end_turn"])
      const long = NOTICE + " That is what Kiro says when" + " a plan loses a model.".repeat(20)
      expect(await said(text(long), end("CONTENT_FILTERED"))).toEqual([long, "refusal"])
      // begun like it, and gone another way
      expect(await said(text("Your"), text(" access"), text(" token is fine."), end("END_TURN"))).toEqual(["Your access token is fine.", "end_turn"])
      expect(await said(text("Your"), end("END_TURN"))).toEqual(["Your", "end_turn"])
    })
  }

test("text that can't be the notice isn't held back", async () => {
  let more
  const b = new ReadableStream({ start(c) { more = c; c.enqueue(text("Yo")); c.enqueue(text("u can.")) } })
  const it = events(b, "claude-opus-5.6", 0)
  expect(await it.next()).toEqual({ done: false, value: { kind: "text", text: "You can." } })
  more.close()
  await it.return()
})

test("text before a tool call comes before it", async () => {
  const b = body(text("Your"), ev("toolUseEvent", { toolUseId: "t1", name: "read", input: "{}" }), ev("toolUseEvent", { toolUseId: "t1", name: "read", stop: true }), end("TOOL_USE"))
  const m = await (await ask(b, false)).json()
  expect(m.content.map((c) => c.type)).toEqual(["text", "tool_use"])
  expect(m.content[0].text).toBe("Your")
})

const creds = async () => ({ token: "t", tokenType: "", idc: true, profile: "arn:aws:codewhisperer:us-east-1:1:profile/A", region: "us-east-1" })
const SEARCH = { type: "web_search_20250305", name: "web_search" }

for (const stream of [true, false]) {
  test(`through a request's own path, with web search too (${stream ? "streamed" : "whole"})`, async () => {
    for (const tools of [undefined, [SEARCH]]) {
      globalThis.fetch = async (input) => {
        const u = String(input)
        if (u.includes("generateAssistantResponse")) return new Response(body(text(NOTICE), end("CONTENT_FILTERED")), { status: 200 })
        if (u.includes("featureConfiguration")) return Response.json({})
        throw new Error("unexpected " + u)
      }
      await refused(await generate(creds, {}, { model: "claude-opus-5.6", max_tokens: 100, stream, tools, messages: [{ role: "user", content: "hi" }] }))
    }
  })
}
