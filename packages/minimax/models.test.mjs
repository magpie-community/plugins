// The model list: MiniMax Code's live config when it answers, MiniMax
// Code's built-in four when it doesn't.
import "./nonet.mjs"
import { readFileSync } from "node:fs"
import { afterEach, expect, test } from "bun:test"
import { MiniMaxCodeAuthPlugin, _internal } from "./index.mjs"
import { fakeMiniMax, json } from "./fake.mjs"

let f
afterEach(() => f?.close())

const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000 }

async function given(hooks) {
  const cfg = { provider: {} }
  await hooks.config(cfg)
  // as the host hands provider.models what the config declared
  const p = cfg.provider["minimax-code"]
  return { id: "minimax-code", models: Object.fromEntries(Object.entries(p.models).map(([id, m]) => [id, { id, ...m }])) }
}

test("the config declares MiniMax Code's chat models on the Anthropic API, plus image, video and audio models", async () => {
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const cfg = { provider: {} }
  await hooks.config(cfg)
  const p = cfg.provider["minimax-code"]
  expect(p.npm).toBe("@ai-sdk/anthropic")
  expect(p.api).toBe(_internal.SITES["minimax-code"].llm + "/mavis/api/v1/llm/v1")
  const chat = ["MiniMax-M2.7", "MiniMax-M2.7-highspeed", "MiniMax-M3", "MiniMax-M3.1-Flash-Preview"]
  const media = ["MiniMax-H3", "MiniMax-H3-Max", "MiniMax-Hailuo-2.3", "MiniMax-Image", "MiniMax-Speech", "MiniMax-Transcribe"]
  expect(Object.keys(p.models).sort()).toEqual([...chat, ...media].sort())
  expect(p.models["MiniMax-Image"].modalities).toEqual({ input: ["text", "image"], output: ["image"] })
  expect(p.models["MiniMax-Image"].provider).toEqual({ npm: "@ai-sdk/openai-compatible" })
  expect(p.models["MiniMax-H3"].modalities.output).toEqual(["video"])
  expect(p.models["MiniMax-M3"].modalities.output).toEqual(["text"])
  expect(p.models["MiniMax-M3"].variants).toEqual({ none: { thinking: { type: "disabled" } }, high: { thinking: { type: "adaptive" } } })
  expect(Object.keys(p.models["MiniMax-M3.1-Flash-Preview"].variants)).toEqual(["low", "medium", "high", "xhigh", "max"])
  expect(p.models["MiniMax-M3.1-Flash-Preview"].variants.xhigh).toEqual({ thinking: { type: "adaptive" }, effort: "xhigh" })
  expect(p.models["MiniMax-M3"].modalities.input).toEqual(["text", "image"])
  expect(p.models["MiniMax-M2.7"].modalities.input).toEqual(["text"])
  expect(p.models["MiniMax-M3"].limit).toEqual({ context: 1048576, output: 524288 })
  expect(p.models["MiniMax-M3.1-Flash-Preview"].limit).toEqual({ context: 1048576, output: 524288 })
  expect(p.models["MiniMax-M2.7"].limit).toEqual({ context: 200000, output: 128000 })
})

test("a model whose advertised limits are under the real ones gets the real ones", async () => {
  f = fakeMiniMax()
  f.route("GET /mavis/api/v1/models", () => json({
    version: "7", ttlSeconds: 300,
    providers: [
      { providerId: "minimax", config: {
        model_order: ["MiniMax-M3.1-Flash", "MiniMax-M2.7"],
        models: {
          // what MiniMax Code's own list says today
          "MiniMax-M3.1-Flash": { name: "M3.1-Flash", limit: { context: 512000, output: 128000 }, modalities: { input: ["text", "image"] }, reasoning: true, thinking_config: { mode: "forced_on" } },
          "MiniMax-M2.7": { name: "MiniMax-M2.7", limit: { context: 200000, output: 128000 }, modalities: { input: ["text"] }, reasoning: true },
        },
      } },
    ],
  }))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const ms = await hooks.provider.models(await given(hooks), { auth })
  // the endpoint allows 1,048,576 input and 524,288 output tokens for it
  expect(ms["MiniMax-M3.1-Flash"].limit).toEqual({ context: 1048576, output: 524288 })
  // a model with no verified limits keeps the ones the list gave
  expect(ms["MiniMax-M2.7"].limit).toEqual({ context: 200000, output: 128000 })
})

test("the live list is MiniMax Code's model config", async () => {
  f = fakeMiniMax()
  f.route("GET /mavis/api/v1/models", () => json({
    version: "7", ttlSeconds: 300,
    providers: [
      { providerId: "other", config: { models: { x: {} } } },
      { providerId: "minimax", config: {
        model_order: ["MiniMax-M4", "MiniMax-M3"],
        models: {
          "MiniMax-M3": { name: "MiniMax-M3", limit: { context: 512000, output: 128000 }, modalities: { input: ["text", "image", "video"] }, reasoning: true, thinking_config: { mode: "switchable", default_value: "true" } },
          "MiniMax-M4": { name: "M4", limit: { context: 1000000, output: 128000 }, modalities: { input: ["text"] }, reasoning: true, thinking_config: { mode: "forced_on" }, thinking: { effortOptions: ["default", "low", "high"], defaultEffort: "default" } },
          "MiniMax-M2.7": { name: "MiniMax-M2.7", limit: { context: 200000, output: 128000 }, modalities: { input: ["text"] }, reasoning: true },
        },
      } },
    ],
  }))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const p = await given(hooks)
  const ms = await hooks.provider.models(p, { auth })
  expect(Object.keys(ms)).toEqual(["MiniMax-M4", "MiniMax-M3", "MiniMax-M2.7", "MiniMax-Image", "MiniMax-H3", "MiniMax-H3-Max", "MiniMax-Hailuo-2.3", "MiniMax-Speech", "MiniMax-Transcribe"])
  expect(ms["MiniMax-M4"]).toMatchObject({ id: "MiniMax-M4", providerID: "minimax-code", name: "M4", api: { id: "MiniMax-M4", npm: "@ai-sdk/anthropic" }, limit: { context: 1048536, output: 262144 } })
  expect(ms["MiniMax-M4"].variants).toEqual({ low: { thinking: { type: "adaptive" }, effort: "low" }, high: { thinking: { type: "adaptive" }, effort: "high" } })
  expect(ms["MiniMax-M3"].capabilities.input.image).toBe(true)
  expect(ms["MiniMax-M3"].variants.none).toEqual({ thinking: { type: "disabled" } })
  expect(ms["MiniMax-M2.7"].variants).toEqual({})
  const r = f.seen[0]
  expect(r.query.get("region")).toBe("cn")
  expect(r.query.get("buildEnv")).toBe("prod")
  expect(r.headers.get("authorization")).toBe("Bearer tok")
})

test("M4 is given the limits its endpoint really takes, whatever the config declares", async () => {
  f = fakeMiniMax()
  f.route("GET /mavis/api/v1/models", () => json({
    providers: [{ providerId: "minimax", config: { models: {
      // what MiniMax Code's own list says today
      "MiniMax-M4": { name: "M4", limit: { context: 400000, output: 128000 }, modalities: { input: ["text", "image", "video"] }, reasoning: true, thinking_config: { mode: "forced_on" } },
      "MiniMax-M2.7": { name: "MiniMax-M2.7", limit: { context: 200000, output: 128000 }, modalities: { input: ["text"] }, reasoning: true },
    } } }],
  }))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const ms = await hooks.provider.models(await given(hooks), { auth })
  // 1,048,536 input tokens answered, 1,048,546 refused; max_tokens 262,144 accepted, 262,145 refused
  expect(ms["MiniMax-M4"].limit).toEqual({ context: 1048536, output: 262144 })
  // a model with no verified limits keeps the ones the list gave
  expect(ms["MiniMax-M2.7"].limit).toEqual({ context: 200000, output: 128000 })
})

test("a list refused with the account is asked again without it", async () => {
  f = fakeMiniMax()
  f.route("GET /mavis/api/v1/models", (r) => (r.headers.get("authorization")
    ? json({}, 401)
    : json({ providers: [{ providerId: "minimax", config: { models: { "MiniMax-M3": { name: "MiniMax-M3" } } } }] })))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const ms = await hooks.provider.models(await given(hooks), { auth })
  expect(Object.keys(ms)).toEqual(["MiniMax-M3", "MiniMax-Image", "MiniMax-H3", "MiniMax-H3-Max", "MiniMax-Hailuo-2.3", "MiniMax-Speech", "MiniMax-Transcribe"])
  expect(f.seen.length).toBe(2)
})

test("when the list can't be had, the built-in one is given back as it came", async () => {
  for (const reply of [() => json({ error: "down" }, 500), () => new Response("not json"), () => json({ providers: [] })]) {
    f = fakeMiniMax()
    f.route("GET /mavis/api/v1/models", reply)
    const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
    const p = await given(hooks)
    // the very object it was given, which magpie reads as a fallback
    expect(await hooks.provider.models(p, { auth })).toBe(p.models)
    f.close()
    f = null
  }
  // signed out: not asked at all
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const p = await given(hooks)
  expect(await hooks.provider.models(p, { auth: undefined })).toBe(p.models)
})

// A spent sign-in is auth.refresh's to report: magpie calls it first for each
// account and keeps the account marked from it. Asking that account for the
// models still answers, with the built-in list, instead of failing the
// provider's whole list for one account of a rotating pool.
test("a signed-out account gives the built-in list back; auth.refresh still says it expired", async () => {
  f = fakeMiniMax()
  f.route("POST /oauth2/token", () => json({ error: "invalid_grant", error_description: "refresh token already used" }, 400))
  f.route("GET /mavis/api/v1/models", () => json({ error: "unauthorized" }, 401))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const p = await given(hooks)
  const spent = { type: "oauth", access: "old", refresh: "spent", expires: Date.now() - 1 }
  expect(await hooks.provider.models(p, { auth: spent })).toBe(p.models)
  const e = await hooks.auth.refresh({ ...spent, expires: Date.now() + 60_000 }).catch((e) => e)
  expect(e.signIn).toBe("expired")
})

// MiniMax Code's model config as it answered on 2026-12-15 (no account
// asked, the China site): DeepSeek-Flash and M4 at 400,000 with
// context_window_options [400000, 1000000], 1M at higher usage. magpie
// is told the most DeepSeek-Flash's window may be raised to (maxContext),
// so its 1M can be picked, while agents are told 400K until it is
// (CryptoSarom on X). M4's verified 1,048,536 is already above the 1M
// offered, and M3.1-Flash's verified 1,048,576 too: neither says a most.
test("a longer window the config offers is the most magpie may raise the model to", async () => {
  const body = JSON.parse(readFileSync(new URL("./testdata/models-cn-2026-12-15.json", import.meta.url), "utf8"))
  f = fakeMiniMax()
  f.route("GET /mavis/api/v1/models", () => json(body))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const ms = await hooks.provider.models(await given(hooks), { auth })
  expect(ms["DeepSeek-Flash"].limit).toEqual({ context: 400000, output: 128000 })
  expect(ms["DeepSeek-Flash"].maxContext).toBe(1000000)
  expect(ms["MiniMax-M4"].limit).toEqual({ context: 1048536, output: 262144 })
  expect(ms["MiniMax-M4"].maxContext).toBeUndefined()
  expect(ms["MiniMax-M3.1-Flash"].maxContext).toBeUndefined()
  expect(ms["MiniMax-M3"].maxContext).toBeUndefined()
})

test("a model whose config offers no longer window says no most", () => {
  const ms = _internal.parseModels({ providers: [{ providerId: "minimax", config: { models: {
    "A": { limit: { context: 400000, output: 128000 } },
    "B": { limit: { context: 400000, output: 128000 }, context_window_options: [400000] },
    "C": { limit: { context: 400000, output: 128000 }, context_window_options: ["1000000", "x", null, -1, 2.5] },
    "D": { limit: { context: 400000, output: 128000 }, contextWindowOptions: [200000] },
  } } }] })
  expect(ms.map((m) => [m.id, m.most])).toEqual([["A", undefined], ["B", undefined], ["C", 1000000], ["D", undefined]])
})
