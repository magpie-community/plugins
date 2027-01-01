// plugins#1836 (boa-z): the plugin said no model of the plan searches the
// web by itself, so magpie ran its own search for all of them, though
// Command Code's Provider API runs a client's web search tool for 12 of
// its models (M3chD09's run of every model, yetone/magpie#1590, which the
// built-in's searchModels lists): its Claude models on Messages, the GPT,
// Grok and Muse models on Responses. Those are marked searchTool now, on
// the API they search on, so magpie sends them the client's search as it
// was sent; the rest, a Go account's and every model under Zero Data
// Retention (Command Code refuses every built-in tool then) keep magpie's.
// The list is testdata/models-2026-10-13.json, as api.commandcode.ai
// answered it.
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

const CLAUDE = ["claude-sonnet-5-5", "claude-haiku-5-5"]
const RESPONSES = ["gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-luna", "meta/muse-spark-1.2", "meta/muse-spark-1.2-contributor", "meta/muse-spark-1.3", "meta/muse-spark-1.3-contributor", "xai/grok-4.5", "xai/grok-4.6", "xai/grok-4.7"]

// the provider.models hook's list for a key whose plan isn't read (every
// model kept), Command Code's list answered with list; magpie's ZDR switch
// is zdr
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

const marked = (ms) => Object.keys(ms).filter((id) => ms[id].searchTool === true)

test("the models Command Code runs a web search tool for are marked, on the API they search on", async () => {
  const ms = await listed()
  expect(Object.keys(ms).length).toBeGreaterThan(80)
  expect(marked(ms).sort()).toEqual([...CLAUDE, ...RESPONSES].sort())
  for (const id of CLAUDE) {
    expect(ms[id].api.npm).toBe("@ai-sdk/anthropic")
    expect(ms[id].also).toBeUndefined()
  }
  // listed on chat completions first, and searching on Responses beside it
  for (const id of RESPONSES) {
    expect(ms[id].api.npm).toBe("@ai-sdk/openai-compatible")
    expect(ms[id].also).toEqual(["@ai-sdk/openai"])
  }
  // the rest aren't marked, and are on the APIs they are served on
  // (responses-native.test.mjs)
  for (const id of ["claude-opus-5-5", "gpt-6-sol", "deepseek/deepseek-v4-pro", "google/gemini-3.8-flash", _internal.JEV]) {
    expect(ms[id].searchTool).toBeUndefined()
  }
  for (const id of ["claude-opus-5-5", _internal.JEV]) expect(ms[id].also).toBeUndefined()
  for (const id of ["gpt-6-sol", "deepseek/deepseek-v4-pro", "google/gemini-3.8-flash"]) expect(ms[id].also).toEqual(["@ai-sdk/openai"])
})

test("a model not served on the API it searches on isn't marked", async () => {
  const l = JSON.parse(LIST)
  for (const m of l.data) if (m.id === "gpt-6-luna" || m.id === "claude-haiku-5-5") m.supported_endpoints = ["/chat/completions"]
  const ms = await listed({ list: JSON.stringify(l) })
  expect(ms["gpt-6-luna"].searchTool).toBeUndefined()
  expect(ms["gpt-6-luna"].also).toBeUndefined()
  expect(ms["claude-haiku-5-5"].searchTool).toBeUndefined()
  expect(marked(ms).length).toBe(10)
})

test("under Zero Data Retention no model is marked: Command Code refuses the tool then", async () => {
  const ms = await listed({ zdr: true })
  expect(marked(ms)).toEqual([])
  // still served on Responses: a Responses client's request goes as it
  // was sent, with magpie's search in place of the tool
  for (const id of RESPONSES) expect(ms[id].also).toEqual(["@ai-sdk/openai"])
})

test("a Go account's models aren't marked: every one goes to /v1/generate", async () => {
  const ms = await listed({ list: data("models.json"), auth: { type: "api", key: "go-key", metadata: { plan: "Go" } } })
  expect(Object.keys(ms)).toContain("gpt-6-luna")
  expect(marked(ms)).toEqual([])
  expect(Object.values(ms).some((m) => m.also)).toBe(false)
})
