// L on magpie's Discord (GOAT plan): Codex's and DeepSeek Harness's
// Responses requests through the plan showed "Responses → Chat" in
// magpie's request log, while the same models through magpie's key-based
// Command Code provider went out on Responses as they were sent. The
// plugin listed each model on the first API of its supported_endpoints
// alone, chat completions for the 68 open models Command Code serves on
// chat completions and Responses, so magpie translated every Responses
// request to them. Each model now lists the rest of its APIs as also, as
// the key-based provider takes supported_endpoints, so a Responses client
// is relayed as it sent the request and a chat client stays on chat.
// The Responses requests that come as they were sent now get what the
// chat completion's got from providerBody: "off" for a model that turns
// thinking off, no level for one that doesn't, a Google model's $refs
// written out and surrogate patterns left out. The list is
// testdata/models-2026-10-13.json, as api.commandcode.ai answered it.
import { afterEach, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { CommandCodePlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
const saved = { ..._internal.waits }
afterEach(() => {
  globalThis.fetch = real
  _internal.subsSeen.clear()
  _internal.extraSeen.clear()
  Object.assign(_internal.waits, saved)
})

const data = (f) => readFileSync(join(import.meta.dir, "testdata", f), "utf8")
const LIST = data("models-2026-10-13.json")
const CHAT = "@ai-sdk/openai-compatible"
const RESPONSES = "@ai-sdk/openai"
const MESSAGES = "@ai-sdk/anthropic"

// the provider.models hook's list for auth, Command Code's list answered
// with list; magpie's ZDR switch is zdr
async function listed({ list = LIST, zdr = false, auth = { type: "api", key: "k" } } = {}) {
  globalThis.fetch = async (url) => {
    const path = new URL(String(url)).pathname
    if (path === "/provider/v1/models") return new Response(list, { status: 200 })
    if (path === "/v1/billing/subscriptions" && auth.metadata?.plan === "Go")
      return Response.json({ success: true, data: { planId: "individual-go-monthly", status: "active" } })
    return new Response("", { status: 503 })
  }
  _internal.waits.subWait = 50
  _internal.waits.creditWait = 50
  const magpie = { option: (p, k) => zdr && p === "commandcode-plan" && k === "zdr" }
  const hooks = await CommandCodePlugin({ magpie })
  const config = { provider: {} }
  await hooks.config(config)
  return hooks.provider.models({ models: config.provider["commandcode-plan"].models }, { auth })
}

// the APIs a model of the list is served on, as magpie reads the plugin's
// model: its own, then also
const apisOf = (m) => [m.api.npm, ...(m.also ?? [])]

test("each model lists every API Command Code serves it on, chat completions first", async () => {
  for (const zdr of [false, true]) {
    const ms = await listed({ zdr })
    let both = 0
    for (const row of JSON.parse(LIST).data) {
      const m = ms[row.id]
      expect(m).toBeDefined()
      const eps = row.supported_endpoints
      const want = [
        eps.includes("/chat/completions") && CHAT,
        eps.includes("/responses") && RESPONSES,
        eps.includes("/messages") && MESSAGES,
      ].filter(Boolean)
      expect(apisOf(m)).toEqual(want)
      if (want.length === 1) expect(m.also).toBeUndefined()
      if (eps.includes("/chat/completions") && eps.includes("/responses")) both++
    }
    expect(both).toBe(68)
    // L's: on chat completions, and on Responses beside it
    for (const id of ["deepseek/deepseek-v4-pro", "deepseek/deepseek-v4.1-flash", "gpt-6-sol", "moonshotai/Kimi-K3"]) {
      expect(ms[id].api.npm).toBe(CHAT)
      expect(ms[id].also).toEqual([RESPONSES])
    }
    // on chat completions alone, and Messages alone, as before
    expect(apisOf(ms["deepseek/deepseek-v4-flash-fast"])).toEqual([CHAT])
    expect(apisOf(ms["claude-opus-5-5"])).toEqual([MESSAGES])
  }
})

test("a model on Responses alone has it as its own API, and one the list names no API of is as before", async () => {
  const l = JSON.parse(LIST)
  for (const m of l.data) {
    if (m.id === "gpt-6-sol") m.supported_endpoints = ["/v1/responses/"]
    if (m.id === "deepseek/deepseek-v4-pro" || m.id === "claude-opus-5-5") delete m.supported_endpoints
  }
  const ms = await listed({ list: JSON.stringify(l) })
  expect(apisOf(ms["gpt-6-sol"])).toEqual([RESPONSES])
  expect(apisOf(ms["deepseek/deepseek-v4-pro"])).toEqual([CHAT])
  expect(apisOf(ms["claude-opus-5-5"])).toEqual([MESSAGES])
})

test("a Go account's models stay on chat completions alone: /v1/generate takes nothing else", async () => {
  const ms = await listed({ list: data("models.json"), auth: { type: "api", key: "go-key", metadata: { plan: "Go" } } })
  expect(Object.keys(ms)).toContain("deepseek/deepseek-v4-pro")
  for (const m of Object.values(ms)) {
    expect(m.api.npm).toBe(CHAT)
    expect(m.also).toBeUndefined()
  }
})

// send posts body to path through a GOAT account's fetch and gives what
// the Provider API was sent: its path and body
async function send(path, body) {
  let seen
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url
    const raw = init.body ?? (input instanceof Request ? await input.text() : undefined)
    seen = { path: new URL(url).pathname, raw, json: JSON.parse(raw) }
    return Response.json({ id: "r1", status: "completed", output: [] })
  }
  const hooks = await CommandCodePlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: "cc_test", metadata: { plan: "GOAT" } }))
  const payload = JSON.stringify(body)
  const res = await loader.fetch(`https://api.commandcode.ai/provider/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) },
    body: payload,
  })
  expect(res.status).toBe(200)
  return seen
}

const INPUT = [{ role: "user", content: [{ type: "input_text", text: "1+1=?" }] }]

test("a Responses request's off level is Command Code's off for a model that turns thinking off, and no level for one that doesn't", async () => {
  for (const effort of ["none", "off"]) {
    const off = await send("/responses", { model: "deepseek/deepseek-v4-pro", input: INPUT, reasoning: { effort, summary: "auto" } })
    expect(off.path).toBe("/provider/v1/responses")
    expect(off.json.reasoning).toEqual({ effort: "off", summary: "auto" })
    expect(off.json.input).toEqual(INPUT)
    const on = await send("/responses", { model: "moonshotai/Kimi-K3", input: INPUT, reasoning: { effort, summary: "auto" } })
    expect(on.json.reasoning).toEqual({ summary: "auto" })
  }
  // any other level, and a request with none, go as they were sent
  const body = { model: "deepseek/deepseek-v4-pro", input: INPUT, reasoning: { effort: "high" } }
  expect((await send("/responses", body)).raw).toBe(JSON.stringify(body))
  const plain = { model: "gpt-6-sol", input: INPUT }
  expect((await send("/responses", plain)).raw).toBe(JSON.stringify(plain))
})

test("a Responses request's function tools are written as a chat completion's are", async () => {
  const GUARD = "^[^\\uD800-\\uDFFF]*$"
  const params = {
    type: "object",
    properties: { func: { type: "object", properties: { at: { type: "string" } } }, again: { $ref: "#/properties/func" }, path: { type: "string", pattern: GUARD } },
  }
  const tools = [{ type: "function", name: "f", parameters: params }, { type: "web_search" }]
  const g = await send("/responses", { model: "google/gemini-3.8-flash", input: INPUT, tools })
  expect(g.json.tools[0].parameters.properties.again).toEqual({ type: "object", properties: { at: { type: "string" } } })
  expect(g.json.tools[0].parameters.properties.path).toEqual({ type: "string" })
  expect(g.json.tools[1]).toEqual({ type: "web_search" })
  // another model's $ref goes as it came; its surrogate pattern doesn't
  const o = await send("/responses", { model: "deepseek/deepseek-v4-pro", input: INPUT, tools })
  expect(o.json.tools[0].parameters.properties.again).toEqual({ $ref: "#/properties/func" })
  expect(o.json.tools[0].parameters.properties.path).toEqual({ type: "string" })
  // and the caller's tools are untouched
  expect(params.properties.path.pattern).toBe(GUARD)
})

test("a chat completion is sent as before", async () => {
  const s = await send("/chat/completions", { model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }], reasoning_effort: "none" })
  expect(s.path).toBe("/provider/v1/chat/completions")
  expect(s.json.reasoning_effort).toBe("off")
})
