// The usage card: the account's credits from its entitlement packs; and
// the model list, the account's own when Trae answers.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin, _internal } from "./index.mjs"
import { asIDE, fakeTrae, json, signedIn, sse } from "./fake.mjs"

let f
afterEach(() => f?.close())

test("credits are the packs' limits and what they used", async () => {
  f = fakeTrae()
  f.route("POST /trae/api/v2/pay/ide_user_ent_usage", () => json({ is_credits_billing: false, user_entitlement_pack_list: [
    { entitlement_base_info: { quota: { credits_limit: 300 }, end_time: 4102444800 }, usage: { credits_amount: 75 } },
    { entitlement_base_info: { quota: {} }, usage: {} }, // a feature pack, no credits
    { entitlement_base_info: { quota: { credits_limit: 100 } }, usage: { credits_amount: 25 } },
  ] }))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => signedIn())
  expect(f.seen[0].json).toEqual({ require_usage: true, req_source: 0 })
  expect(f.seen[0].headers.get("authorization")).toBe("Cloud-IDE-JWT jwt-1")
  expect(u.plan).toBe("Free")
  expect(u.user).toBe("Ann")
  expect(u.signIn).toBe("renewed")
  expect(u.balance).toBeUndefined() // the window carries the count (yetone/magpie#694)
  expect(u.windows).toEqual([{ name: "Credits", used: 25, amount: 100, limit: 400, unit: "credits", resetsAt: new Date(4102444800 * 1000).toISOString(), runsOutAt: new Date(4102444800 * 1000).toISOString(), runsOut: 225 }])
})

// A clean usage read is the token requests send working now, so it says
// "renewed" and takes off a lapse magpie marked before (a request's 401), as
// agy-cli (plugins#2309) and agy-tui (0.1.96) do. It said "kept" unless the
// read had renewed the token, which leaves magpie's mark as it is: the
// account stayed signed out while its credits read fine. A failed read, or a
// 200 carrying an error code, keeps it.
test("a clean usage read says renewed, so magpie's signed-out mark goes; a failed one keeps it", async () => {
  f = fakeTrae()
  let answer = () => json({ is_credits_billing: true, user_entitlement_pack_list: [
    { entitlement_base_info: { quota: { credits_limit: 300 }, end_time: 4102444800 }, usage: { credits_amount: 75 } },
  ] })
  f.route("POST /trae/api/v2/pay/ide_user_ent_usage", () => answer())
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const clean = await hooks.auth.usage(async () => signedIn())
  expect(clean.error).toBeUndefined()
  expect(clean.signIn).toBe("renewed")
  for (const failed of [() => json({ message: "busy" }, 503), () => json({ code: 4008, message: "quota exceeded" })]) {
    answer = failed
    const u = await hooks.auth.usage(async () => signedIn())
    expect(u.error).toBeTruthy()
    expect(u.signIn).toBe("kept")
  }
})

test("unlimited packs say so", () => {
  expect(_internal.credits({ user_entitlement_pack_list: [{ entitlement_base_info: { quota: { credits_limit: -1 } }, usage: { credits_amount: 3 } }] }).unlimited).toBe(true)
})

test("a 401 reading credits marks the account", async () => {
  f = fakeTrae()
  f.route("POST /trae/api/v2/pay/ide_user_ent_usage", () => json({ code: 1001, message: "not login" }, 401))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => signedIn())
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("sign in again")
})

async function given(hooks) {
  const cfg = { provider: {} }
  await hooks.config(cfg)
  const p = cfg.provider["trae-cn"]
  return { id: "trae-cn", models: Object.fromEntries(Object.entries(p.models).map(([id, m]) => [id, { id, ...m }])) }
}

test("the config declares the known models; the live list replaces them", async () => {
  f = fakeTrae()
  f.route("POST /api/ide/v1/get_detail_param", () => json({ config_info_list: [
    { config_name: "glm-5.2", display_name: "GLM-5.2", context_window_size: { max: [200000] } },
    { config_name: "DeepSeek-V4-Pro", display_name: "DeepSeek-V4-Pro" },
  ] }))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  expect(Object.keys(p.models)).toContain("kimi-k2.6")
  const live = await hooks.provider.models(p, { auth: signedIn() })
  expect(Object.keys(live)).toEqual(["glm-5.2", "DeepSeek-V4-Pro"])
  expect(live["glm-5.2"].limit.context).toBe(200000)
  // no batch list (404 here): one function at a time
  expect(f.seen[0].path).toBe("/api/ide/v1/batch_get_detail_param")
  expect(f.seen.slice(1).map((r) => r.json.function).sort()).toEqual(["builder", "builder_v3", "chat_v3", "solo_agent", "solo_agent_lite", "solo_coder", "solo_work_lite"])
})

// what batch_get_detail_param answered TRAE SOLO CN, cut down: each
// function's own list; deepseek-v4.1-flash is the TRAE agent's (solo_agent),
// where it names its __dev model; chat_v3 lists it without one
const BATCH = { function_configs: [
  { function: "chat_v3", config_info_list: [
    { config_name: "glm-5.2", usage: "chat_completion", display_config: { display_name: "GLM-5.2" }, context_window_tokens: { dev: 200000, max: 1000000 }, model_detail_list: [{ model_name: "glm-5.2__dev", max_tokens: 32000 }] },
    { config_name: "deepseek-v4.1-flash", usage: "chat_completion", display_config: { display_name: "DeepSeek-V4-Flash 正式版" } },
    { config_name: "summary", usage: "summary" },
    { config_name: "custom_model_200k", usage: "chat_completion" },
    { config_name: "kimi-k2", usage: "chat_completion", config_switch: false },
  ] },
  { function: "solo_agent", config_info_list: [
    { config_name: "glm-5.2", usage: "chat_completion", display_config: { display_name: "GLM-5.2" }, model_detail_list: [{ model_name: "glm-5.2__dev" }] },
    { config_name: "deepseek-v4.1-flash", usage: "chat_completion", display_config: { display_name: "DeepSeek-V4.1-Flash", multimodal: true }, context_window_tokens: { dev: 200000, max: 1000000 }, model_detail_list: [{ model_name: "deepseek-v4.1-flash__max", max_tokens: 128000 }, { model_name: "deepseek-v4.1-flash__dev", max_tokens: 64000 }] },
  ] },
  { function: "code_reviewer", config_info_list: [{ config_name: "reviewer-only", usage: "chat_completion" }] },
] }

test("the lists are asked in one batch, as TRAE SOLO CN asks them, and DeepSeek V4.1 Flash is the TRAE agent's (yetone/magpie#681)", async () => {
  f = fakeTrae()
  f.route("POST /api/ide/v1/batch_get_detail_param", () => json(BATCH))
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => sse([["output", { response: r.json.function + " " + (r.json.model_name ?? "-") }], ["done", {}]]))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  const live = await hooks.provider.models(p, { auth: signedIn() })
  // one ask for the lists, the client SOLO CN is, beside the credits page
  // the account's plan is read from (0.2.61); the ask as the IDE is
  // ideclient.test.mjs's
  expect(f.seen.filter((r) => !asIDE(r)).map((r) => r.path).sort()).toEqual(["/api/ide/v1/batch_get_detail_param", "/trae/api/v2/pay/ide_user_ent_usage"])
  const r = f.seen.find((r) => r.path === "/api/ide/v1/batch_get_detail_param" && !asIDE(r))
  expect(r.json).toEqual({
    functions: ["chat_v3", "solo_work_lite", "solo_agent", "solo_agent_lite", "solo_coder", "builder_v3", "builder"], agent_type: "", current_config_info: { config_name: "", is_custom_model: false },
    mode_type: 0, access_type: 0, ab_force_vids: "", ab_autotest_advanced_mode: 0, show_custom_model: true,
  })
  expect(r.headers.get("x-ide-version")).toBe("0.1.69")
  expect(r.headers.get("x-ide-version-code")).toBe("20260917")
  expect(r.headers.get("x-app-version-code")).toBe("20260917")
  // the IDE's helpers, custom-model slots, configs switched off and other functions' models aren't models to pick
  // and DeepSeek's Max a model of its own (glm-5.2 names no __max model)
  expect(Object.keys(live)).toEqual(["glm-5.2", "deepseek-v4.1-flash", "deepseek-v4.1-flash-max"])
  expect(live["deepseek-v4.1-flash-max"].limit).toEqual({ context: 1000000, output: 128000 })
  const m = live["deepseek-v4.1-flash"]
  expect(m.name).toBe("DeepSeek-V4.1-Flash")
  expect(m.limit).toEqual({ context: 1000000, output: 64000 })
  expect(live["glm-5.2"].limit).toEqual({ context: 200000, output: 32000 })
  const opts = await hooks.auth.loader(async () => signedIn())
  const ask = async (model) => {
    const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }) })
    return (await res.json()).choices[0].message.content
  }
  // asked through the function that serves it, with the model it names there
  expect(await ask("deepseek-v4.1-flash")).toBe("solo_agent deepseek-v4.1-flash__dev")
  expect(await ask("glm-5.2")).toBe("chat_v3 glm-5.2__dev")
})

test("a batch answered with no lists falls back to one function at a time", async () => {
  f = fakeTrae()
  f.route("POST /api/ide/v1/batch_get_detail_param", () => json({ code: 0 }))
  f.route("POST /api/ide/v1/get_detail_param", (r) => json({ config_info_list: r.json.function === "solo_agent" ? [{ config_name: "deepseek-v4.1-flash" }] : [] }))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  expect(Object.keys(await hooks.provider.models(p, { auth: signedIn() }))).toEqual(["deepseek-v4.1-flash"])
})

test("signed out asking the batch marks the account", async () => {
  f = fakeTrae()
  f.route("POST /api/ide/v1/batch_get_detail_param", () => json({ code: 1001, message: "not login" }, 401))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  await expect(hooks.provider.models(p, { auth: signedIn() })).rejects.toThrow("sign in again")
})

test("a refresh that joins a request's failing read still hears the expiry", async () => {
  // the request starts the read; the refresh arrives while it is in flight and
  // rides it. The read's outcome is the record, not the bare null a failed read
  // answers, so the refresh still marks the account lapsed instead of quietly
  // returning the config's fallback models.
  f = fakeTrae()
  f.route("POST /api/ide/v1/batch_get_detail_param", async () => {
    await new Promise((r) => setTimeout(r, 50))
    return json({ code: 1001, message: "not login" }, 401)
  })
  f.route("POST /api/ide/v1/get_detail_param", () => json({ code: 1001, message: "not login" }, 401))
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["done", { finish_reason: "stop" }]]))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  const opts = await hooks.auth.loader(async () => signedIn())
  const chat = opts.fetch(opts.baseURL + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "not-listed", stream: true, messages: [{ role: "user", content: "hi" }], reasoning_effort: "high" }),
  })
  await new Promise((r) => setTimeout(r, 5))
  const refresh = hooks.provider.models(p, { auth: signedIn() })
  // attached now, not at the assertion: bun reports an expectation's rejection
  // as an error between tests if it goes unclaimed for a tick
  const refreshOutcome = refresh.then((m) => ({ ok: true, models: m }), (e) => ({ ok: false, error: e }))
  // the request answers through its own path, and the refresh marks the lapse
  await expect(chat).resolves.toBeDefined()
  const outcome = await refreshOutcome
  expect(outcome.ok).toBe(false)
  expect(outcome.error.message).toContain("sign in again")
  expect(f.seen.filter((x) => x.path === "/api/ide/v1/batch_get_detail_param" && !asIDE(x)).length).toBe(1)
})

test("a re-sign-in is not held to the cached expiry: the host's refresh reads again", async () => {
  // the host's refresh is strict, so a cached lapse is read again for rather
  // than replayed for the rest of the window: signing in again is exactly the
  // case that must not be stuck with the old lapse
  f = fakeTrae()
  let lapsed = true
  f.route("POST /api/ide/v1/batch_get_detail_param", () => lapsed
    ? json({ code: 1001, message: "not login" }, 401)
    : json({ function_configs: [{ function: "chat_v3", config_info_list: [
        { config_name: "glm-5.3", usage: "chat_completion", display_config: { display_name: "GLM-5.3" },
          model_detail_list: [{ model_name: "glm-5.3__dev", max_tokens: 32000 }] }] }] }))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  await expect(hooks.provider.models(p, { auth: signedIn() })).rejects.toThrow("sign in again")
  lapsed = false
  const ms = await hooks.provider.models(p, { auth: signedIn({ access: "jwt-2", refresh: "r-2" }) })
  expect(Object.keys(ms)).toContain("glm-5.3")
  expect(f.seen.filter((x) => x.path === "/api/ide/v1/batch_get_detail_param" && !asIDE(x)).length).toBe(2)
})

test("SOLO's and the TRAE agent's models are listed too, and asked through the function that lists them (yetone/magpie#681)", async () => {
  f = fakeTrae()
  const lists = {
    chat_v3: [{ config_name: "glm-5.2", display_name: "GLM-5.2" }],
    solo_work_lite: [{ config_name: "glm-5.2", display_name: "GLM-5.2" }, { config_name: "DeepSeek-V4-Flash-Official", display_name: "DeepSeek-V4-Flash-Official" }],
    solo_agent: [{ config_name: "glm-5.2", display_name: "GLM-5.2" }, { config_name: "deepseek-v4.1-flash", display_name: "DeepSeek V4.1 Flash", context_window_size: { max: [1000000] } }],
  }
  f.route("POST /api/ide/v1/get_detail_param", (r) => json({ config_info_list: lists[r.json.function] ?? [] }))
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => sse([["output", { response: r.json.function }], ["done", {}]]))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  const live = await hooks.provider.models(p, { auth: signedIn() })
  expect(Object.keys(live)).toEqual(["glm-5.2", "DeepSeek-V4-Flash-Official", "deepseek-v4.1-flash"])
  expect(live["deepseek-v4.1-flash"].name).toBe("DeepSeek V4.1 Flash")
  expect(live["deepseek-v4.1-flash"].limit.context).toBe(1000000)
  const opts = await hooks.auth.loader(async () => signedIn())
  const ask = async (model) => {
    const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }) })
    return (await res.json()).choices[0].message.content
  }
  expect(await ask("deepseek-v4.1-flash")).toBe("solo_agent")
  expect(await ask("DeepSeek-V4-Flash-Official")).toBe("solo_work_lite")
  expect(await ask("glm-5.2")).toBe("chat_v3")
})

test("solo_coder's models are listed, and asked through solo_coder", async () => {
  // SOLO's coder roster is the only one listing these: no other chat
  // function the plugin reads names them, so a model left out of it was
  // absent from the account's list altogether
  f = fakeTrae()
  f.route("POST /api/ide/v1/batch_get_detail_param", () => json({ function_configs: [
    { function: "chat_v3", config_info_list: [{ config_name: "glm-5.3", usage: "chat_completion", display_config: { display_name: "GLM-5.3" } }] },
    { function: "solo_coder", config_info_list: [
      { config_name: "glm-5v-turbo", usage: "chat_completion", display_config: { display_name: "GLM-5V-Turbo" }, model_detail_list: [{ model_name: "glm-5v-turbo__dev", max_tokens: 32000 }] },
      { config_name: "qwen-3.6-plus", usage: "chat_completion", display_config: { display_name: "Qwen3.6-Plus" }, model_detail_list: [{ model_name: "qwen-3.6-plus__dev", max_tokens: 32000 }] },
    ] },
  ] }))
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => sse([["output", { response: r.json.function }], ["done", {}]]))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  const live = await hooks.provider.models(p, { auth: signedIn() })
  expect(Object.keys(live)).toEqual(["glm-5.3", "glm-5v-turbo", "qwen-3.6-plus"])
  const opts = await hooks.auth.loader(async () => signedIn())
  const ask = async (model) => {
    const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }) })
    return (await res.json()).choices[0].message.content
  }
  expect(await ask("glm-5v-turbo")).toBe("solo_coder")
  expect(await ask("qwen-3.6-plus")).toBe("solo_coder")
})

test("one function's list failing leaves the other's", async () => {
  f = fakeTrae()
  f.route("POST /api/ide/v1/get_detail_param", (r) => r.json.function === "chat_v3"
    ? json({ config_info_list: [{ config_name: "glm-5.2" }] })
    : new Response("down", { status: 503 }))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  expect(Object.keys(await hooks.provider.models(p, { auth: signedIn() }))).toEqual(["glm-5.2"])
})

test("when the list can't be read, the known models stand", async () => {
  f = fakeTrae()
  f.route("POST /api/ide/v1/get_detail_param", () => new Response("down", { status: 503 }))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  // the known models, said to be fallen back, so magpie keeps the list it
  // had rather than take these as the account's (plugins#1928)
  const live = await hooks.provider.models(p, { auth: signedIn() })
  expect(Object.fromEntries(Object.entries(live))).toEqual(p.models)
  expect(live[Symbol.for("magpie.fellBack")]).toBe(true)
})

// as Trae CN answered the reporter (yetone/magpie#681): chat_v3 lists
// deepseek-v4.1-flash with its __dev model but under DeepSeek-V4-Flash-Official's
// name, and Trae's usage page books it under that name; SOLO's lists name it
// DeepSeek-V4.1-Flash
const SAME_NAME = { function_configs: [
  { function: "chat_v3", config_info_list: [
    { config_name: "deepseek-v4.1-flash", usage: "chat_completion", display_config: { display_name: "DeepSeek-V4-Flash 正式版" }, model_detail_list: [{ model_name: "deepseek-v4.1-flash__dev" }, { model_name: "deepseek-v4.1-flash__max" }] },
    { config_name: "DeepSeek-V4-Flash-Official", usage: "chat_completion", display_config: { display_name: "DeepSeek-V4-Flash 正式版" }, model_detail_list: [{ model_name: "DeepSeek-V4-Flash-Official__dev" }] },
  ] },
  { function: "solo_work_lite", config_info_list: [
    { config_name: "deepseek-v4.1-flash", usage: "chat_completion", display_config: { display_name: "DeepSeek-V4.1-Flash" }, model_detail_list: [{ model_name: "deepseek-v4.1-flash__dev" }] },
    { config_name: "DeepSeek-V4-Flash-Official", usage: "chat_completion", display_config: { display_name: "DeepSeek-V4-Flash 正式版" }, model_detail_list: [{ model_name: "DeepSeek-V4-Flash-Official__dev" }] },
  ] },
  { function: "solo_agent", config_info_list: [
    { config_name: "deepseek-v4.1-flash", usage: "chat_completion", display_config: { display_name: "DeepSeek-V4.1-Flash" }, model_detail_list: [{ model_name: "deepseek-v4.1-flash__dev" }] },
  ] },
] }

test("a model chat_v3 gives another's name is named and asked as SOLO lists it (yetone/magpie#681)", async () => {
  f = fakeTrae()
  f.route("POST /api/ide/v1/batch_get_detail_param", () => json(SAME_NAME))
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => sse([["output", { response: r.json.function + " " + (r.json.model_name ?? "-") }], ["done", {}]]))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  const live = await hooks.provider.models(p, { auth: signedIn() })
  expect(live["deepseek-v4.1-flash"].name).toBe("DeepSeek-V4.1-Flash")
  expect(live["DeepSeek-V4-Flash-Official"].name).toBe("DeepSeek-V4-Flash 正式版")
  const opts = await hooks.auth.loader(async () => signedIn())
  const ask = async (model) => {
    const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }) })
    return (await res.json()).choices[0].message.content
  }
  // the first list that names it rightly, with its __dev model
  expect(await ask("deepseek-v4.1-flash")).toBe("solo_work_lite deepseek-v4.1-flash__dev")
  // named alike everywhere: kept on chat_v3, as before
  expect(await ask("DeepSeek-V4-Flash-Official")).toBe("chat_v3 DeepSeek-V4-Flash-Official__dev")
})

// what Trae CN answered on 2026-10-09, after it renamed its official entries
// (DeepSeek-V4-Flash-Official is "DeepSeek-V4-Flash" there now): chat_v3 is
// the only list still calling deepseek-v4.1-flash by another's name, and
// nothing in it carries that name any more, so the collision the case above
// leans on is gone. The name the lists mostly give is the one Trae's own
// client is served under, and the one its usage page books: the model is
// named, limited and asked as the three SOLO lists have it.
const RENAMED = { function_configs: [
  { function: "chat_v3", config_info_list: [
    { config_name: "deepseek-v4.1-flash", usage: "chat_completion", display_config: { display_name: "DeepSeek-V4-Flash 正式版" }, context_window_tokens: { dev: 116000, max: 1000000 }, model_detail_list: [{ model_name: "deepseek-v4.1-flash__dev", max_tokens: 16000 }, { model_name: "deepseek-v4.1-flash__max", max_tokens: 64000 }] },
    { config_name: "DeepSeek-V4-Flash-Official", usage: "chat_completion", display_config: { display_name: "DeepSeek-V4-Flash" }, model_detail_list: [{ model_name: "DeepSeek-V4-Flash-Official__dev", max_tokens: 16000 }] },
  ] },
  { function: "solo_work_lite", config_info_list: [
    { config_name: "deepseek-v4.1-flash", usage: "chat_completion", display_config: { display_name: "DeepSeek-V4.1-Flash" }, context_window_tokens: { dev: 200000 }, model_detail_list: [{ model_name: "deepseek-v4.1-flash__dev", max_tokens: 32000 }] },
  ] },
  { function: "solo_agent", config_info_list: [
    { config_name: "deepseek-v4.1-flash", usage: "chat_completion", display_config: { display_name: "DeepSeek-V4.1-Flash" }, context_window_tokens: { dev: 200000, max: 1000000 }, model_detail_list: [{ model_name: "deepseek-v4.1-flash__dev", max_tokens: 32000 }, { model_name: "deepseek-v4.1-flash__max", max_tokens: 64000 }] },
  ] },
] }

test("a model whose lists mostly name it alike keeps that name, its limit and its function after Trae renames another", async () => {
  f = fakeTrae()
  f.route("POST /api/ide/v1/batch_get_detail_param", () => json(RENAMED))
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => sse([["output", { response: r.json.function + " " + (r.json.model_name ?? "-") }], ["done", {}]]))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  const live = await hooks.provider.models(p, { auth: signedIn() })
  expect(live["deepseek-v4.1-flash"].name).toBe("DeepSeek-V4.1-Flash")
  expect(live["deepseek-v4.1-flash"].limit).toEqual({ context: 1000000, output: 32000 })
  expect(live["deepseek-v4.1-flash-max"].name).toBe("DeepSeek-V4.1-Flash (Max)")
  const opts = await hooks.auth.loader(async () => signedIn())
  const ask = async (model) => {
    const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model, max_tokens: 64000, messages: [{ role: "user", content: "hi" }] }) })
    return (await res.json()).choices[0].message.content
  }
  // both asked through the SOLO lists, with the __dev/__max models they name
  expect(await ask("deepseek-v4.1-flash")).toBe("solo_work_lite deepseek-v4.1-flash__dev")
  expect(await ask("deepseek-v4.1-flash-max")).toBe("solo_agent deepseek-v4.1-flash__max")
})

// ARNO on magpie's Discord: Trae CN's DeepSeek V4.1 Flash said a 32K reply
// limit, one Trae never gave: a model whose list names no max_tokens says
// none (0), and magpie tells agents models.dev's. One Trae gives is kept,
// and a request asking more than it is held to it.
test("a reply limit is Trae's own or none, and a request is held to Trae's", async () => {
  f = fakeTrae()
  f.route("POST /api/ide/v1/batch_get_detail_param", () => json({ function_configs: [
    { function: "chat_v3", config_info_list: [
      { config_name: "glm-5.2", usage: "chat_completion", model_detail_list: [{ model_name: "glm-5.2__dev", max_tokens: 32000 }] },
      { config_name: "deepseek-v4.1-flash", usage: "chat_completion", context_window_tokens: { dev: 200000 }, model_detail_list: [{ model_name: "deepseek-v4.1-flash__dev" }] },
      { config_name: "kimi-k2.6", usage: "chat_completion" },
    ] },
  ] }))
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => sse([["output", { response: String(r.json.max_tokens) }], ["done", {}]]))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const p = await given(hooks)
  expect(p.models["kimi-k2.6"].limit.output).toBe(0)
  expect(p.models["DeepSeek-V4-Flash"].limit.output).toBe(0)
  const live = await hooks.provider.models(p, { auth: signedIn() })
  expect(live["glm-5.2"].limit.output).toBe(32000)
  expect(live["deepseek-v4.1-flash"].limit).toEqual({ context: 200000, output: 0 })
  expect(live["kimi-k2.6"].limit.output).toBe(0)
  const opts = await hooks.auth.loader(async () => signedIn())
  const ask = async (model, max_tokens) => {
    const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model, max_tokens, messages: [{ role: "user", content: "hi" }] }) })
    return (await res.json()).choices[0].message.content
  }
  expect(await ask("glm-5.2", 131072)).toBe("32000")
  expect(await ask("glm-5.2", 8000)).toBe("8000")
  expect(await ask("deepseek-v4.1-flash", 384000)).toBe("384000")
})

// the date the credits turn over is a pack's that still counts: a spent
// pack, or one already past its end, names nothing (#718, #1157)
test("the soonest end is a live pack's", () => {
  const now = Date.parse("2026-11-14T12:00:00Z")
  const sec = (iso) => Date.parse(iso) / 1000
  const pack = (limit, used, end) => ({ entitlement_base_info: { quota: { credits_limit: limit }, end_time: sec(end) }, usage: { credits_amount: used } })
  const c = _internal.credits({ user_entitlement_pack_list: [
    pack(300, 300, "2026-11-14T16:00:38Z"), // today's daily pack, spent
    pack(500, 10, "2026-11-13T16:00:00Z"), // yesterday's, ended with credits left
    pack(3000, 0, "2026-11-30T15:59:59Z"), // the monthly pack
  ] }, now)
  expect(c.until).toBe(Date.parse("2026-11-30T15:59:59Z"))
  expect(c.limit).toBe(3800)
  expect(c.used).toBe(310)
  // the daily pack with credits left is the soonest again
  const d = _internal.credits({ user_entitlement_pack_list: [pack(300, 100, "2026-11-14T16:00:38Z"), pack(3000, 0, "2026-11-30T15:59:59Z")] }, now)
  expect(d.until).toBe(Date.parse("2026-11-14T16:00:38Z"))
  // an unlimited pack counts as one with credits left
  const u = _internal.credits({ user_entitlement_pack_list: [pack(-1, 5, "2026-11-20T00:00:00Z"), pack(3000, 0, "2026-11-30T15:59:59Z")] }, now)
  expect(u.until).toBe(Date.parse("2026-11-20T00:00:00Z"))
  // nothing live: no date at all
  expect(_internal.credits({ user_entitlement_pack_list: [pack(300, 300, "2026-11-20T00:00:00Z")] }, now).until).toBe(0)
})

// gcq909893267's account B on #718, its packs as Trae answered them (ids
// out): the monthly pack, a spent sign-in reward and one with 95.85 left
test("a sign-in reward pack's credits run out at its end", async () => {
  const packs = [
    { display_desc: "每月登录赠送", entitlement_base_info: { charge_amount: 0, currency: 1, end_time: 1796054399, ent_status: 0, product_extra: { package_extra: { duration: 1, package_duration_type: 1, package_source_type: 0, quota: { credits_limit: 500 } } }, product_id: 221, product_type: 2, quota: { credits_limit: 500 }, start_time: 1793462400 }, expire_time: 1796054399, group_name: "每月登录积分", group_type: 3, is_hide: false, is_last_period: false, is_oneweek: false, next_billing_time: 0, source_id: "", status: 1, usage: {}, yearly_expire_time: 0 },
    { display_desc: "签到奖励", entitlement_base_info: { charge_amount: 0, currency: 1, end_time: 1794758624, ent_status: 0, product_extra: { package_extra: { duration: 31, package_duration_type: 0, package_name: "签到奖励", package_source_type: 9, quota: { credits_limit: 100 } } }, product_id: 208, product_type: 2, quota: { credits_limit: 100 }, start_time: 1792080224 }, expire_time: 1794758624, group_name: "每日签到", group_type: 1, is_hide: false, is_last_period: false, is_oneweek: false, next_billing_time: 0, source_id: "", status: 1, usage: { credits_amount: 100 }, yearly_expire_time: 0 },
    { display_desc: "签到奖励", entitlement_base_info: { charge_amount: 0, currency: 1, end_time: 1794931244, ent_status: 0, product_extra: { package_extra: { duration: 31, package_duration_type: 0, package_name: "签到奖励", package_source_type: 9, quota: { credits_limit: 100 } } }, product_id: 208, product_type: 2, quota: { credits_limit: 100 }, start_time: 1792252844 }, expire_time: 1794931244, group_name: "每日签到", group_type: 1, is_hide: false, is_last_period: false, is_oneweek: false, next_billing_time: 0, source_id: "", status: 1, usage: { credits_amount: 4.1456 }, yearly_expire_time: 0 },
  ]
  const now = Date.parse("2026-11-14T16:31:21Z")
  const c = _internal.credits({ user_entitlement_pack_list: packs }, now)
  expect(c.until).toBe(1794931244 * 1000) // 11-18 00:00:44 Beijing, not the spent 11-16 pack
  expect(Math.round(c.lapsing * 100) / 100).toBe(95.85)
  // two rewards ending at the same second lapse together
  const twin = structuredClone(packs[2])
  twin.usage = { credits_amount: 0 }
  expect(Math.round(_internal.credits({ user_entitlement_pack_list: [...packs, twin] }, now).lapsing * 100) / 100).toBe(195.85)
  // once both rewards are past, the monthly pack is what lapses, all 500
  const later = _internal.credits({ user_entitlement_pack_list: packs }, Date.parse("2026-11-20T00:00:00Z"))
  expect(later.until).toBe(1796054399 * 1000)
  expect(later.lapsing).toBe(500)
})

// Jiabubu on Discord: a group spending free quota first passed over Trae CN
// accounts holding the monthly grant and check-in rewards. Those packs are
// charged 0 (#718's bytes), so the window says its credits were free.
test("credits given for nothing mark the window free, a paid plan's never", async () => {
  const site = _internal.SITES["trae-cn"].plans
  const reward = (end, used, extra = {}) => ({ display_desc: "签到奖励", entitlement_base_info: { charge_amount: 0, currency: 1, end_time: end, ent_status: 0, product_extra: { package_extra: { duration: 31, package_duration_type: 0, package_name: "签到奖励", package_source_type: 9, quota: { credits_limit: 100 } } }, product_id: 208, product_type: 2, quota: { credits_limit: 100 }, start_time: end - 31 * 86400, ...extra }, expire_time: end, group_name: "每日签到", group_type: 1, is_hide: false, status: 1, usage: { credits_amount: used } })
  const now = Date.parse("2026-11-14T16:31:21Z")
  // #718 account B: a reward with 95.85 left
  expect(_internal.credits({ user_entitlement_pack_list: [reward(1794758624, 100), reward(1794931244, 4.1456)] }, now, site).free).toBe(true)
  // spent, or past its end: nothing free is left
  expect(_internal.credits({ user_entitlement_pack_list: [reward(1794931244, 100)] }, now, site).free).toBe(false)
  expect(_internal.credits({ user_entitlement_pack_list: [reward(1794931244, 4)] }, Date.parse("2026-11-20T00:00:00Z"), site).free).toBe(false)
  // a pack Trae charged for, or one that names no charge
  expect(_internal.credits({ user_entitlement_pack_list: [reward(1794931244, 4, { charge_amount: 3900 })] }, now, site).free).toBe(false)
  const { charge_amount, ...unnamed } = reward(1794931244, 4).entitlement_base_info
  expect(_internal.credits({ user_entitlement_pack_list: [{ ...reward(1794931244, 4), entitlement_base_info: unnamed }] }, now, site).free).toBe(false)
  // a Pro plan's own pack (product_type 1) is paid even at charge 0
  expect(_internal.credits({ user_entitlement_pack_list: [reward(1794931244, 4, { product_type: 1 })] }, now, site).free).toBe(false)
  // through usage: a Pro account holding a live reward
  const end = Math.floor(Date.now() / 1000) + 10 * 86400
  f = fakeTrae()
  f.route("POST /trae/api/v2/pay/ide_user_ent_usage", () => json({ is_credits_billing: true, user_entitlement_pack_list: [
    { display_desc: "Pro", entitlement_base_info: { charge_amount: 3900, currency: 1, end_time: end + 20 * 86400, product_type: 1, quota: { credits_limit: 2000 } }, is_hide: false, usage: { credits_amount: 10 } },
    reward(end, 4),
  ] }))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => signedIn())
  expect(u.windows.length).toBe(1)
  expect(u.windows[0].free).toBe(true)
  // the same account once its reward is spent
  f.close()
  f = fakeTrae()
  f.route("POST /trae/api/v2/pay/ide_user_ent_usage", () => json({ is_credits_billing: true, user_entitlement_pack_list: [
    { display_desc: "Pro", entitlement_base_info: { charge_amount: 3900, currency: 1, end_time: end + 20 * 86400, product_type: 1, quota: { credits_limit: 2000 } }, is_hide: false, usage: { credits_amount: 10 } },
    reward(end, 100),
  ] }))
  const again = await (await TraeCNAuthPlugin({ client: {} })).auth.usage(async () => signedIn())
  expect(again.windows[0].free).toBeUndefined()
})

// plugins#2910 (Zey0829): 302.51 credits left, 2.51 of them in the pack that
// ends first. The window's reset is that pack's end, and magpie took all
// 302.51 as lost there until told what outlasts it.
test("the credits window says how many credits are in packs that end after its reset", async () => {
  const pack = (limit, used, end) => ({ entitlement_base_info: { quota: { credits_limit: limit }, ...(end ? { end_time: end } : {}) }, usage: { credits_amount: used } })
  const read = async (...packs) => {
    f?.close()
    f = fakeTrae()
    f.route("POST /trae/api/v2/pay/ide_user_ent_usage", () => json({ is_credits_billing: true, user_entitlement_pack_list: packs }))
    const hooks = await TraeCNAuthPlugin({ client: {} })
    return (await hooks.auth.usage(async () => signedIn())).windows[0]
  }
  const first = 4102444800
  const w = await read(pack(2700, 2697.49, first), pack(100, 0, first + 86400), pack(200, 0, first + 2 * 86400))
  expect(w.resetsAt).toBe(new Date(first * 1000).toISOString())
  expect(w.runsOut).toBe(2.51)
  expect(w.outlasts).toBe(300)
  // the order the packs come in changes nothing
  expect((await read(pack(200, 0, first + 2 * 86400), pack(2700, 2697.49, first), pack(100, 0, first + 86400))).outlasts).toBe(300)
  // packs ending together, one that ended, one spent and one naming no end
  // add nothing
  const none = await read(pack(100, 40, first), pack(100, 0, first), pack(500, 0, 1700000000), pack(50, 50, first + 86400), pack(80, 0))
  expect(none.runsOut).toBe(160)
  expect(none.outlasts).toBeUndefined()
})
