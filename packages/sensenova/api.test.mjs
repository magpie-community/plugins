// The API key side: the catalogue it reads, the models magpie lists for the
// account (its own plan's coverage ∩ what the key serves ∩ what answers a chat
// request), the reasoning effort levels each declares, and the chat loader.
// Everything runs against the local fake.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { SenseNovaAuthPlugin, _internal, optionEnabled } from "./index.mjs"
import { fakeSenseNova, json } from "./fake.mjs"

let f
afterEach(() => f?.close())

// the account one sign-in leaves behind: the console JWT for the pools, the
// API key (kept beside it) for the models and chat
const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000, accountId: "yiheng13", apiKey: "sk-test" }

// the catalogue the key is served, in the shape the live /v1/models actually
// returns (2026-12: id/created/input_modalities/output_modalities/
// context_length/max_output_length/businesses — no name, no capability
// fields): two models the plan covers and chat answers, one the plan doesn't
// cover (the vendor 403s it), one that draws (a chat endpoint 404s it)
const CATALOGUE = {
  data: [
    { id: "glm-5.3", created: 1793721600, context_length: 1048576, max_output_length: 131072, input_modalities: ["text"], output_modalities: ["text"], businesses: ["tokenplan"] },
    { id: "sensenova-6.8-flash-lite", created: 1786377600, context_length: 262144, max_output_length: 65536, input_modalities: ["text", "image"], output_modalities: ["text"], businesses: ["tokenplan", "metered"] },
    { id: "deepseek-v4.1-flash", created: 1792512000, context_length: 1048576, max_output_length: 65536, input_modalities: ["text"], output_modalities: ["text"], businesses: ["tokenplan"] },
    { id: "sensenova-u1.6-lite", created: 1795449600, input_modalities: ["text", "image"], output_modalities: ["image"], businesses: ["tokenplan", "metered"] },
  ],
}

// the plan this account's pools cover
const PLAN = (ids) => ({ plan: { name: "Free Plan" }, pools: [{ name: "通用积分池", pool_type: "default", model_ids: ids }] })

// routes for a listing: the pools the console shows and the catalogue the key
// is served. Both are counted so a test can say what was asked for.
function serve(list = CATALOGUE, planIds = ["glm-5.3", "sensenova-6.8-flash-lite", "sensenova-u1.6-lite"]) {
  f.route("GET /models", (r) => {
    expect(r.headers.get("authorization")).toBe("Bearer sk-test")
    return json(list)
  })
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) => {
    expect(r.headers.get("authorization")).toBe("Bearer tok")
    return json(PLAN(planIds))
  })
}

async function plugin(options) {
  return SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } }, options)
}

// the host's own default for a lead it isn't told (host.js RENEW_LEAD)
const HOST_DEFAULT_LEAD = 5 * 60 * 1000

test("a cold listing gives the plan's models, not the raw catalogue", async () => {
  // no usage() read first: this is a fresh host process, or the first listing
  // after a sign-in. What the plan covers is read here, from this account.
  f = fakeSenseNova()
  serve()
  const p = await plugin()
  const models = await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth })
  // deepseek-v4.1-flash is in the catalogue but not the plan (403 from the
  // vendor); sensenova-u1.6-lite is in the plan but draws (404 at chat)
  expect(Object.keys(models).sort()).toEqual(["glm-5.3", "sensenova-6.8-flash-lite"])
})

test("a catalogue row the Token Plan doesn't serve is left out", async () => {
  // live rows carry businesses; a metered-only row must not be advertised to
  // a Token Plan account even when the plan read names it
  f = fakeSenseNova()
  const meteredOnly = {
    id: "metered-only-model",
    created: 1793721600,
    context_length: 1000,
    max_output_length: 100,
    input_modalities: ["text"],
    output_modalities: ["text"],
    businesses: ["metered"],
  }
  serve({ data: [...CATALOGUE.data, meteredOnly] }, ["glm-5.3", "metered-only-model"])
  const p = await plugin()
  const models = await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth })
  expect(Object.keys(models)).toEqual(["glm-5.3"])
})

test("the responses protocol lists only the models its endpoint serves", async () => {
  // docs' Responses table: 6.9 Flash, 6.8 Flash Lite, DeepSeek V4.1 Flash,
  // Kimi K3 — glm-5.3 and 6.8 Flash are not served there
  const p = await plugin({ protocol: "responses" })
  const cfg = {}
  await p.config(cfg)
  expect(Object.keys(cfg.provider["sensenova-token-plan"].models).sort()).toEqual([
    "deepseek-flash",
    "kimi-k3",
    "sensenova-6.8-flash-lite",
    "sensenova-6.9-flash",
  ])
})

test("the listing carries each model's limits, input kinds and effort tiers", async () => {
  f = fakeSenseNova()
  serve()
  const p = await plugin()
  const models = await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth })
  expect(models["glm-5.3"].limit).toEqual({ context: 1048576, output: 131072 })
  // tiers are the docs' per-model lists, even though the live rows carry no
  // capability fields at all: glm-5.3 takes no "none", 6.8 Flash-Lite has five
  expect(Object.keys(models["glm-5.3"].variants)).toEqual(["low", "high", "max"])
  expect(Object.keys(models["sensenova-6.8-flash-lite"].variants)).toEqual(["none", "low", "medium", "high", "max"])
  // what is claimed is checkable from the reply itself: whether it takes images
  expect(models["sensenova-6.8-flash-lite"].capabilities.input.image).toBe(true)
  expect(models["glm-5.3"].capabilities.input.image).toBe(false)
})

test("the listing keeps each row's normalized capabilities and follows the wire protocol", async () => {
  // provider.models must hand modelOf what normalizeModel decided (an explicit
  // no-reasoning row stays no-reasoning) and this wire's protocol (video is
  // Chat-only, and variants take each wire's own shape)
  f = fakeSenseNova()
  const row = {
    id: "deepseek-flash",
    created: 1795449600,
    input_modalities: ["text", "image", "video"],
    output_modalities: ["text"],
    businesses: ["tokenplan", "metered"],
    reasoning: false,
    supports_tools: false,
  }
  f.route("GET /models", () => json({ data: [row] }))
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json(PLAN(["deepseek-flash"])))
  const chat = await (await plugin()).provider.models({ id: "sensenova-token-plan", models: {} }, { auth })
  expect(chat["deepseek-flash"].reasoning).toBe(false)
  expect(chat["deepseek-flash"].capabilities.reasoning).toBe(false)
  expect(chat["deepseek-flash"].tool_call).toBe(false)
  expect(chat["deepseek-flash"].capabilities.toolcall).toBe(false)
  expect(chat["deepseek-flash"].modalities.input).toContain("video")
  for (const protocol of ["anthropic", "responses"]) {
    const p = await plugin({ protocol })
    f.route("GET /models", () => json({ data: [{ ...row, reasoning: true, supports_tools: true }] }))
    const models = await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth })
    expect(models["deepseek-flash"].modalities.input).not.toContain("video")
    expect(models["deepseek-flash"].capabilities.input.video).toBeUndefined()
    if (protocol === "anthropic") {
      expect(models["deepseek-flash"].variants.none).toEqual({ thinking: { type: "disabled" } })
      expect(models["deepseek-flash"].variants.low.thinking).toEqual({ type: "enabled" })
    } else {
      expect(Object.keys(models["deepseek-flash"].variants)).toEqual(["none"])
      expect(models["deepseek-flash"].variants.none).toEqual({ reasoningEffort: "none" })
    }
  }
})

// plugins#2595 (cybergy0162): the row SenseNova's live catalogue gives for its
// U1.6 Lite, as the report quotes it, byte for byte. Its images API draws
// with it (a PNG); the record said text, so it was listed as a chat model.
const U16_ROW = JSON.parse(
  '{"id":"sensenova-u1.6-lite","input_modalities":["text","image"],"output_modalities":["image"],"businesses":["tokenplan","metered"]}',
)

// a listing in magpie, where image models are listed for its Drawers
async function magpiePlugin() {
  return SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } }, magpie: { option: () => undefined } })
}

test("an image model is listed in magpie as giving images, not text (plugins#2595)", async () => {
  f = fakeSenseNova()
  serve({ data: [...CATALOGUE.data, U16_ROW] }, ["glm-5.3", "sensenova-6.8-flash-lite", "sensenova-u1.6-lite"])
  const p = await magpiePlugin()
  const models = await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth })
  const u = models["sensenova-u1.6-lite"]
  expect(u).toBeDefined()
  expect(u.modalities).toEqual({ input: ["text", "image"], output: ["image"] })
  // what magpie's host reads first (host.js hooked): the capabilities' word
  expect(u.capabilities.output).toEqual({ text: false, image: true })
  expect(u.capabilities.input).toEqual({ text: true, image: true })
  // the images API takes no tools
  expect(u.tool_call).toBe(false)
  expect(u.capabilities.toolcall).toBe(false)
  expect(u.reasoning).toBe(false)
  expect(u.variants).toBeUndefined()
})

test("a chat model's record is what it was before plugins#2595", async () => {
  f = fakeSenseNova()
  serve({ data: [...CATALOGUE.data, U16_ROW] }, ["glm-5.3", "sensenova-6.8-flash-lite", "sensenova-u1.6-lite"])
  const p = await magpiePlugin()
  const models = await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth })
  // the whole record, as 0.3.3 gave it for a chat model (name/tiers now come
  // from the curated docs table, since the live row carries neither)
  expect(models["glm-5.3"]).toEqual({
    id: "glm-5.3",
    name: "GLM-5.3",
    limit: { context: 1048576, output: 131072 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
    capabilities: { reasoning: true, toolcall: true, attachment: false, input: { text: true, image: false }, output: { text: true } },
    variants: { low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" }, max: { reasoningEffort: "max" } },
  })
  expect(models["sensenova-6.8-flash-lite"].modalities).toEqual({ input: ["text", "image"], output: ["text"] })
  expect(models["sensenova-6.8-flash-lite"].capabilities.output).toEqual({ text: true })
})

test("modelOf gives what the row says it gives, text when it says nothing", () => {
  const draws = _internal.modelOf({ id: U16_ROW.id, input_modalities: U16_ROW.input_modalities, output_modalities: U16_ROW.output_modalities })
  expect(draws.modalities.output).toEqual(["image"])
  expect(draws.capabilities.output).toEqual({ text: false, image: true })
  // nothing said, an empty list, or only kinds no record names: text, as before
  for (const output_modalities of [undefined, [], ["decisions"]]) {
    const m = _internal.modelOf({ id: "x", output_modalities })
    expect(m.modalities.output).toEqual(["text"])
    expect(m.capabilities.output).toEqual({ text: true })
    expect(m.capabilities.toolcall).toBe(true)
  }
  // a model that gives both stays a chat model that also draws
  const both = _internal.modelOf({ id: "y", output_modalities: ["text", "image"], supported_features: ["tools"] })
  expect(both.modalities.output).toEqual(["text", "image"])
  expect(both.capabilities.output).toEqual({ text: true, image: true })
  expect(both.tool_call).toBe(true)
})

test("an unknown image-only model gets no reasoning or variants", () => {
  // not in IMAGE_MODELS: capabilitiesFor defaults it to a reasoning chat
  // model, but the images API takes neither tiers nor tools
  const m = _internal.modelOf({ id: "brand-new-draw", input_modalities: ["text"], output_modalities: ["image"] })
  expect(m.modalities.output).toEqual(["image"])
  expect(m.reasoning).toBe(false)
  expect(m.capabilities.reasoning).toBe(false)
  expect(m.variants).toBeUndefined()
  expect(m.tool_call).toBe(false)
  expect(m.capabilities.toolcall).toBe(false)
})

test("a video-capable model lists video input only on the chat wire", () => {
  // docs: video input is Chat Completions only (deepseek-flash); the other
  // wires pass video:false and list no video modality
  const row = { id: "deepseek-flash", input_modalities: ["text", "image", "video"], output_modalities: ["text"] }
  expect(_internal.modelOf(row).modalities.input).toEqual(["text", "image", "video"])
  expect(_internal.modelOf(row).capabilities.input).toEqual({ text: true, image: true, video: true })
  expect(_internal.modelOf({ ...row, video: false }).modalities.input).toEqual(["text", "image"])
})

test("a model the catalogue says doesn't reason gets no effort tiers", () => {
  // an explicit reasoning:false on the row still wins over the defaults: a
  // model that stops reasoning stops offering tiers, with nothing to update
  const flat = _internal.modelOf({ id: "x", name: "x", context: 1000, output: 100, reasoning: false })
  expect(flat.reasoning).toBe(false)
  expect(flat.variants).toBeUndefined()
  const deep = _internal.modelOf({ id: "y", name: "y", context: 1000, output: 100, reasoning: true })
  expect(Object.keys(deep.variants)).toEqual(["none", "low", "high", "max"])
})

test("a model whose tiers SenseNova's docs list gets exactly those", () => {
  // from the docs' per-model parameter tables: kimi-k3 and glm-5.3 take no
  // "none", 6.9 Flash maps medium/xhigh to high so its native set is four,
  // 6.8 Flash-Lite natively has five
  const tiers = (id) => Object.keys(_internal.modelOf({ id, name: id, context: 1, output: 1, reasoning: true }).variants)
  expect(tiers("kimi-k3")).toEqual(["low", "medium", "high", "max"])
  expect(tiers("glm-5.3")).toEqual(["low", "high", "max"])
  expect(tiers("deepseek-flash")).toEqual(["none", "low", "high", "max"])
  expect(tiers("sensenova-6.9-flash")).toEqual(["none", "low", "high", "max"])
  expect(tiers("sensenova-6.8-flash-lite")).toEqual(["none", "low", "medium", "high", "max"])
  expect(_internal.modelOf({ id: "kimi-k3", name: "k", context: 1, output: 1, reasoning: true }).variants.max).toEqual({ reasoningEffort: "max" })
  // a model the docs don't list yet gets the chat-model defaults, no update needed
  expect(tiers("some-future-model")).toEqual(["none", "low", "high", "max"])
})

test("two accounts on different plans list different models", async () => {
  // nothing about the plan is kept between calls: a module global would let
  // the first account's plan filter the second's list
  f = fakeSenseNova()
  const p = await plugin()
  const wide = { ...auth, access: "tok-wide", apiKey: "sk-wide" }
  const narrow = { ...auth, access: "tok-narrow", apiKey: "sk-narrow" }
  f.route("GET /models", (r) => {
    const want = r.headers.get("authorization") === "Bearer sk-wide" ? CATALOGUE : { data: CATALOGUE.data.slice(0, 1) }
    return json(want)
  })
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) => {
    const ids = r.headers.get("authorization") === "Bearer tok-wide"
      ? ["glm-5.3", "sensenova-6.8-flash-lite"]
      : ["glm-5.3"]
    return json(PLAN(ids))
  })
  const a = await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth: wide })
  const b = await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth: narrow })
  expect(Object.keys(a).sort()).toEqual(["glm-5.3", "sensenova-6.8-flash-lite"])
  expect(Object.keys(b)).toEqual(["glm-5.3"])
})

test("a plan read that fails keeps the bootstrap list rather than the catalogue", async () => {
  // the vendor refusing the pools says nothing about what the key can call,
  // so the raw catalogue (which holds a model that 403s) must not be listed
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json({ error: "no" }, 500))
  f.route("GET /models", () => json(CATALOGUE))
  const p = await plugin()
  const given = { "glm-5.2": {} }
  const models = await p.provider.models({ id: "sensenova-token-plan", models: given }, { auth })
  expect(Object.fromEntries(Object.entries(models))).toEqual(given)
  expect(models[Symbol.for("magpie.fellBack")]).toBe(true)
  expect(models[Symbol.for("magpie.fellBackWhy")]).toContain("Token Plan coverage")
})

test("a key the platform has refused lists nothing, not the bootstrap set", async () => {
  // a refused key calls nothing, whatever the plan covers: falling back to the
  // bootstrap list here would advertise five models that every request to them
  // would fail on
  f = fakeSenseNova()
  serve()
  f.route("GET /models", () => json({ error: "unauthorized" }, 401))
  const p = await plugin()
  const given = { "glm-5.2": {} }
  expect(await p.provider.models({ id: "sensenova-token-plan", models: given }, { auth })).toEqual({})
})

test("a catalogue that refuses with 403 keeps the declared models, not an empty list", async () => {
  // 403 from /models is the catalogue's permission_denied (or a WAF), not a
  // dead key: clearing the list would hide every model for a transient refusal
  f = fakeSenseNova()
  serve()
  f.route("GET /models", () => json({ error: "language unsupported" }, 403))
  const p = await plugin()
  const given = { "glm-5.2": {} }
  const models = await p.provider.models({ id: "sensenova-token-plan", models: given }, { auth })
  expect(models["glm-5.2"]).toEqual({})
  expect(models[Symbol.for("magpie.fellBack")]).toBe(true)
  expect(models[Symbol.for("magpie.fellBackWhy")]).toContain("403")
})

test("a catalogue wrapped in { models: [...] } is read as raw rows too", async () => {
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json(PLAN(["glm-5.3"])))
  f.route("GET /models", () => json({ models: CATALOGUE.data }))
  const p = await plugin()
  const models = await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth })
  expect(Object.keys(models)).toEqual(["glm-5.3"])
})

test("an empty live catalogue marks fellBackWhy with the reason (plugins#2089)", async () => {
  f = fakeSenseNova()
  serve()
  f.route("GET /models", () => json({ data: [] }))
  const p = await plugin()
  const models = await p.provider.models({ id: "sensenova-token-plan", models: { "glm-5.2": {} } }, { auth })
  expect(models[Symbol.for("magpie.fellBack")]).toBe(true)
  expect(models[Symbol.for("magpie.fellBackWhy")]).toContain("no Token Plan models")
})

test("a 200 that carries no pools is a failed read, so the bootstrap list stands", async () => {
  // an empty plan and a reply that isn't the console's shape must not be read
  // the same way: the first means the account can call nothing, the second
  // means we don't know, and only the second falls back
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json({ plan: { name: "Free Plan" } }))
  f.route("GET /models", () => json(CATALOGUE))
  const p = await plugin()
  const given = { "glm-5.2": {} }
  const models = await p.provider.models({ id: "sensenova-token-plan", models: given }, { auth })
  expect(Object.fromEntries(Object.entries(models))).toEqual(given)
  expect(models[Symbol.for("magpie.fellBack")]).toBe(true)
  expect(models[Symbol.for("magpie.fellBackWhy")]).toContain("Token Plan coverage")
})

test("an account with no API key advertises no models and serves no chat", async () => {
  // the five models in the provider's config belong to an account that has a
  // key; without one, listing them would offer models whose requests go out
  // with no auth at all
  f = fakeSenseNova()
  const p = await plugin()
  const noKey = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000, accountId: "yiheng13" }
  expect(await p.provider.models({ id: "sensenova-token-plan", models: { "glm-5.2": {} } }, { auth: noKey })).toEqual({})
  expect(await p.auth.loader(async () => noKey)).toEqual({})
})

test("the loader serves the models with the key, at the platform's base URL", async () => {
  f = fakeSenseNova()
  const p = await plugin()
  const loader = await p.auth.loader(async () => auth)
  // magpie sends "Authorization: Bearer <apiKey>" for @ai-sdk/openai-compatible
  // itself (host.js sdkHeaders), so the loader only says where and with what
  expect(loader.apiKey).toBe("sk-test")
  expect(loader.baseURL).toBe(f.origin)
  // The loader supplies a plugin-local context guard (context-guard.mjs). It
  // sends first and re-labels only a generic 400 with the low estimate
  // (context_guard is on by default; context_guard_under_estimate reaches it
  // too, and off keeps the vendor's error untouched — see below).
  expect(typeof loader.fetch).toBe("function")
  f.route("POST /chat/completions", () =>
    json({ error: { message: "inference request is invalid", type: "invalid_request_error" } }, 400),
  )
  const res = await loader.fetch(`${f.origin}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "x".repeat(2_400_000) }], max_tokens: 1000 }),
  })
  expect(res.status).toBe(400)
  expect((await res.json()).error.type).toBe("context_length_exceeded")
  // the vendor really was called: this classified a reply, it did not refuse
  // before sending
  expect(f.seen.filter((r) => r.path === "/chat/completions").length).toBe(1)
})

test("a model gone upstream (404) drops the catalogue cache", async () => {
  // the catalogue is cached for hours; a chat 404 (docs: not_found_error for a
  // retired model id) must force the next listing to re-read the live list
  // instead of re-advertising the dead id until the TTL runs out
  f = fakeSenseNova()
  let calls = 0
  f.route("GET /models", () => {
    calls++
    return json(CATALOGUE)
  })
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json(PLAN(["glm-5.3"])))
  f.route("POST /chat/completions", () =>
    json({ error: { message: "model not found", type: "not_found_error" } }, 404),
  )
  const p = await plugin()
  await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth })
  expect(calls).toBe(1)
  const loader = await p.auth.loader(async () => auth)
  const res = await loader.fetch(`${f.origin}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "glm-5.3", messages: [{ role: "user", content: "hi" }] }),
  })
  expect(res.status).toBe(404)
  await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth })
  expect(calls).toBe(2)
})

test("context_guard off still keeps the reasoning repair wrapper (independent switches)", async () => {
  f = fakeSenseNova()
  const p = await plugin({ context_guard: false })
  const loader = await p.auth.loader(async () => auth)
  // context_guard off: no guard wrapper, so an over-window request keeps the
  // vendor's generic 400 -- but the #7668 reasoning-alias repair (its own
  // switch, default on) still drops `reasoning` before sending.
  const assistant = { role: "assistant", content: "", reasoning: "look up", reasoning_content: "look up" }
  let seen
  f.route("POST /chat/completions", (req) => {
    seen = req.json
    return json({ error: { message: "inference request is invalid", type: "invalid_request_error" } }, 400)
  })
  const res = await loader.fetch(`${f.origin}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "sensenova-6.8-flash-lite", stream: true, messages: [assistant] }),
  })
  expect(res.status).toBe(400)
  expect((await res.json()).error.type).toBe("invalid_request_error")
  expect(seen.messages[0].reasoning).toBeUndefined()
  expect(seen.messages[0].reasoning_content).toEqual("look up")
})

test("loader keeps a standalone reasoning field on an assistant tool-call turn", async () => {
  f = fakeSenseNova()
  const p = await plugin()
  const loader = await p.auth.loader(async () => auth)
  let seen
  f.route("POST /chat/completions", (req) => { seen = req.json; return json({ choices: [] }) })
  const turn = {
    role: "assistant", content: "",
    reasoning: "plan A: call get_number",
    tool_calls: [{ id: "call_1", type: "function", function: { name: "get_number", arguments: "{}" } }],
  }
  await loader.fetch(`${f.origin}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "sensenova-6.8-flash-lite", stream: true, messages: [turn] }),
  })
  expect(seen.messages[0]).toEqual(turn)
})

test("the guard judges against the live catalogue window, not the curated fallback", async () => {
  // The window comes from the live catalogue (10,000 here), not the curated
  // fallback (sensenova-6.8-flash-lite: 262,144, which would not classify).
  f = fakeSenseNova()
  f.route("GET /models", () => json({
    data: [{ id: "sensenova-6.8-flash-lite", name: "sensenova-6.8-flash-lite", context_length: 10_000, max_output_length: 1000,
      input_modalities: ["text"], output_modalities: ["text"] }],
  }))
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json(PLAN(["sensenova-6.8-flash-lite"])))
  const p = await plugin()
  await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth }) // populate the live catalogue
  const loader = await p.auth.loader(async () => auth)
  f.route("POST /chat/completions", () =>
    json({ error: { message: "inference request is invalid", type: "invalid_request_error" } }, 400),
  )
  const res = await loader.fetch(`${f.origin}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "x".repeat(1_000_000) }], max_tokens: 1000 }),
  })
  expect(res.status).toBe(400)
  expect((await res.json()).error.type).toBe("context_length_exceeded")
})

test("the guard uses a catalogue changed after the loader was created", async () => {
  // A cached loader stays alive across catalogue refreshes. The window must
  // be read from the CURRENT catalogue on every request, not snapshotted when
  // auth.loader() ran.
  f = fakeSenseNova()
  let window = 10_000
  f.route("GET /models", () => json({
    data: [{ id: "sensenova-6.8-flash-lite", name: "sensenova-6.8-flash-lite", context_length: window, max_output_length: 1000,
      input_modalities: ["text"], output_modalities: ["text"] }],
  }))
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json(PLAN(["sensenova-6.8-flash-lite"])))
  const p = await plugin()
  await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth }) // initial catalogue: 10,000
  const loader = await p.auth.loader(async () => auth)
  f.route("POST /chat/completions", () =>
    json({ error: { message: "inference request is invalid", type: "invalid_request_error" } }, 400),
  )
  const send = () => loader.fetch(`${f.origin}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // 800k chars at the run cap of 8 = 100,000 low-estimate tokens. Over a
    // 10,000 window, under a 200,000 window.
    body: JSON.stringify({ model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "x".repeat(800_000) }], max_tokens: 1000 }),
  })
  expect((await (await send()).json()).error.type).toBe("context_length_exceeded")
  // Refresh the catalogue AFTER the loader exists; a once-at-loader-time read
  // would still use 10,000 and keep classifying this request.
  window = 200_000
  const freshAuth = { ...auth, access: "tok-refreshed", apiKey: "sk-refreshed" }
  await p.provider.models({ id: "sensenova-token-plan", models: {} }, { auth: freshAuth })
  const later = await loader.fetch(`${f.origin}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "x".repeat(800_000) }], max_tokens: 1000 }),
  })
  expect((await later.json()).error.type).toBe("invalid_request_error")
})

test("the renewal lead is where the host reads it", async () => {
  // host.js takes the lead from auth (leadOf(a), a = auth), not from the
  // hooks object: on the wrong side of auth it is silently the host's default
  const p = await plugin()
  expect(p.refreshLead).toBeUndefined()
  expect(p.auth.refreshLead).toBe(_internal.EARLY_MS)
  expect(p.auth.refreshLead).toBeGreaterThan(HOST_DEFAULT_LEAD)
})

test("the sign-in asks for the account, its password and an optional key", async () => {
  const p = await plugin()
  const m = p.auth.methods[1] // the password method; [0] is the browser one
  expect(m.prompts.map((x) => x.key)).toEqual(["username", "password", "apiKey"])
  // the key is optional: an empty one passes, a non-sk- one doesn't
  expect(m.prompts[2].validate("")).toBeUndefined()
  expect(m.prompts[2].validate("sk-abc")).toBeUndefined()
  expect(m.prompts[2].validate("nope")).toContain("sk-")
  // the sign-in runs in the background: a url would open the console for nothing
  expect(m.authorize({ username: "u", password: "p", apiKey: "" }).url).toBe("")
})

test("a plan that names no models lists none, rather than the bootstrap set", async () => {
  // an empty plan is an answer, not a failed read: falling back to the
  // bootstrap list would offer models the vendor then refuses. The pools must
  // be read for this to mean anything — a test that returns {} before reading
  // them would pass whatever this branch does.
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json({ plan: { name: "Free Plan" }, pools: [] }))
  f.route("GET /models", () => json(CATALOGUE))
  const p = await plugin()
  const given = { "glm-5.2": {} }
  const models = await p.provider.models({ id: "sensenova-token-plan", models: given }, { auth })
  expect(models).toEqual({})
  // it got as far as the plan, and stopped there: the catalogue was never asked
  expect(f.seen.some((r) => r.path.includes("pool-usage"))).toBe(true)
  expect(f.seen.some((r) => r.path === "/models")).toBe(false)
})

test("a plan and a catalogue that share no model list none", async () => {
  // both reads succeeded and agree there is nothing to offer: that is an
  // answer too, and the bootstrap set must not reappear to cover it up
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json(PLAN(["some-model-the-key-isnt-served"])))
  f.route("GET /models", () => json(CATALOGUE))
  const p = await plugin()
  const given = { "glm-5.2": {} }
  expect(await p.provider.models({ id: "sensenova-token-plan", models: given }, { auth })).toEqual({})
  // both were really consulted this time
  expect(f.seen.some((r) => r.path.includes("pool-usage"))).toBe(true)
  expect(f.seen.some((r) => r.path === "/models")).toBe(true)
})

test("create_key defaults on outside magpie, where the host has no option", () => {
  // OpenCode has no magpie.option: optionOn() used to answer false for an
  // unset option, which silently turned key creation off there while the
  // comment and the option's default:true said on
  expect(optionEnabled(undefined, {}, "create_key", true)).toBe(true)
  expect(optionEnabled(undefined, { create_key: false }, "create_key", true)).toBe(false)
  expect(optionEnabled({ option: () => false }, { create_key: true }, "create_key", true)).toBe(false)
  expect(optionEnabled({ option: () => true }, {}, "create_key", true)).toBe(true)
  // pruning stays opt-in in both hosts
  expect(optionEnabled(undefined, {}, "prune_old_keys", false)).toBe(false)
})
test("a key-only account lists what its key serves, with no plan read (plugins#1158)", async () => {
  // a key-only sign-in keeps no console token, so the pools can't be read;
  // the key's own /models is the only live word on what it can call, and the
  // static fallback must not stand in for it (the live output bound wins)
  f = fakeSenseNova()
  const listed = {
    data: [
      { id: "glm-5.3", created: 1793721600, context_length: 1048576, max_output_length: 424242, input_modalities: ["text"], output_modalities: ["text"], businesses: ["tokenplan"] },
      ...CATALOGUE.data.slice(1),
    ],
  }
  let poolReads = 0
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => {
    poolReads++
    return json({ error: "no" }, 401)
  })
  f.route("GET /models", (r) => {
    expect(r.headers.get("authorization")).toBe("Bearer sk-test")
    return json(listed)
  })
  const p = await plugin()
  const keyOnly = { type: "api", key: "sk-test" }
  const models = await p.provider.models({ id: "sensenova-token-plan", models: { "glm-5.2": {} } }, { auth: keyOnly })
  expect(Object.keys(models)).toContain("glm-5.3")
  expect(models["glm-5.3"].limit).toEqual({ context: 1048576, output: 424242 })
  // the image-output model still draws, key-only or not
  expect(Object.keys(models)).not.toContain("sensenova-u1.6-lite")
  // the model every key 403s stays out too
  expect(Object.keys(models)).not.toContain("deepseek-v4.1-flash")
  expect(poolReads).toBe(0)
})


test("guard scope: only the ambiguous vendor is covered, and off disables it", async () => {
  // guardCovers is what the loader hands the guard; context_guard (on by
  // default) gates it.
  const { guardCovers } = await import("./index.mjs")
  expect(guardCovers("sensenova-6.8-flash-lite")).toBe(true)
  expect(guardCovers("deepseek-flash")).toBe(false)
  expect(guardCovers("sensenova-6.8-flash-lite", false)).toBe(false)
  expect(guardCovers("deepseek-flash", true)).toBe(false)
})


test("the low estimate reaches the loader and classifies", async () => {
  f = fakeSenseNova()
  const p = await plugin({ context_guard_under_estimate: true })
  const loader = await p.auth.loader(async () => auth)
  expect(loader.fetch).not.toBe(globalThis.fetch)
  f.route("POST /chat/completions", () =>
    json({ error: { message: "inference request is invalid", type: "invalid_request_error" } }, 400),
  )
  const res = await loader.fetch(`${f.origin}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "x".repeat(2_400_000) }] }),
  })
  expect(res.status).toBe(400)
  const parsed = await res.json()
  expect(parsed.error.type).toBe("context_length_exceeded")
  expect(parsed.error.message).toContain("low estimate")
  // the request was sent first: the vendor's 400 is what got re-labelled
  expect(f.seen.some((r) => r.path === "/chat/completions")).toBe(true)
})


test("loader pre-send drops only reasoning, keeps reasoning_content", async () => {
  f = fakeSenseNova()
  const p = await plugin()
  const loader = await p.auth.loader(async () => auth)
  const assistant = { role: "assistant", content: "", reasoning: "look up", reasoning_content: "look up" }
  let seen
  f.route("POST /chat/completions", (req) => { seen = req.json; return json({ choices: [] }) })
  await loader.fetch(`${f.origin}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "sensenova-6.8-flash-lite", stream: true, messages: [assistant] }),
  })
  expect(seen.messages[0].reasoning).toBeUndefined()
  expect(seen.messages[0].reasoning_content).toEqual("look up")
})
