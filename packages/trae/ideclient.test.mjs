// Trae CN lists some models only to a 3.4.x IDE (plugins#2241, 0.2.67).
//
// surge-me, one Trae CN Free account, 2026-12-09: the same
// batch_get_detail_param, with only x-app-version, x-app-version-code,
// x-ide-version and x-ide-version-code changed, listed 88 models as TRAE
// SOLO CN 0.1.69 (20260917) and 101 as the Trae CN IDE 3.4.30 (20261201).
// The extra ones were all in solo_agent (the ids below are theirs), and
// nothing the SOLO list had was missing from the IDE's. Kuka-T asked as
// SOLO answered 4001 "We're sorry, the param is invalid" on every function;
// asked as the IDE, 200 and a request_wait_in_queue event. Kuka-T's fields
// are the ones the report gives; the other entries' shapes are made up.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin, TraeGlobalAuthPlugin } from "./index.mjs"
import { fakeTrae, json, signedIn, sse } from "./fake.mjs"

let f
afterEach(() => f?.close())

const OPEN = String.raw`{"access":{"data":{"identity_list":[0,5,1,2,3,100]}},"consumption_rate":{"enable":true,"data":{"rate":0.78}},"reasoning":{"enable":true}}`

const entry = (id, name) => ({
  config_name: id, usage: "chat_completion", config_source: 1, is_preset: true, display_config: { display_name: name },
  display_contact_config: OPEN,
  model_detail_list: [{ model_name: id + "__dev", max_tokens: 32768 }],
  context_window_tokens: { dev: 200000 },
})
const glm = entry("glm-5.3", "GLM-5.3")
const flash = entry("deepseek-v4.1-flash", "DeepSeek-V4.1-Flash")
// Kuka-T as the 3.4.30 list gives it: no usage field, a time-limited free
// model (activity_free, rate 0) for every plan, Free (0) included
const kukaT = {
  config_name: "Kuka-T", config_source: 1, config_switch: true, is_invisible_to_user: false, display_config: { display_name: "Kuka-T" },
  display_contact_config: JSON.stringify({ access: { data: { identity_list: [0, 5, 1, 2, 3, 100] } }, consumption_rate: { enable: true, data: { rate: 0 } }, activity_free: { enable: true, activity_id: "Kuka-T_2026_12" } }),
  model_detail_list: [{ model_name: "Kuka-T__dev", max_tokens: 32768 }],
  context_window_tokens: { dev: 300000, max: 1000000 },
}
// the report's diff, 3.4.30 minus 0.1.69
const IDE_ONLY = ["Kuka-T", "deepseek-v4.1-flash-350K", "deepseek-v4.1-flash-400K", "deepseek-v4.1-flash-450K", "deepseek-v4.1-flash-500K", "glm-5.3_advisor", "search_agent_dpsk_v4.1_flash"]
const ideOnly = IDE_ONLY.map((id) => (id === "Kuka-T" ? kukaT : entry(id, id)))

const SOLO = { "x-app-version": "0.1.69", "x-app-version-code": "20260917", "x-ide-version": "0.1.69", "x-ide-version-code": "20260917" }
const IDE = { "x-app-version": "3.4.30", "x-app-version-code": "20261201", "x-ide-version": "3.4.30", "x-ide-version-code": "20261201" }
const versionsOf = (r) => Object.fromEntries(Object.keys(SOLO).map((k) => [k, r.headers.get(k)]))
const asIDE = (r) => r.headers.get("x-app-version") === "3.4.30"

// Trae CN's list: what it gives each client
const lists = (r) =>
  json({ function_configs: [
    { function: "chat_v3", config_info_list: [glm] },
    { function: "solo_agent", config_info_list: asIDE(r) ? [glm, flash, ...ideOnly] : [glm, flash] },
  ] })

// Trae CN's chat: an IDE-only model asked as SOLO is turned away
const chat = (r) => {
  const model = String(r.json.model_name).replace(/__dev$/, "")
  if (IDE_ONLY.includes(model) && !asIDE(r)) return json({ code: 4001, message: "We're sorry, the param is invalid" }, 400)
  return sse([
    ["request_wait_in_queue", { position: 6194, message: "Too many current requests. Your queue position is 6194. Please wait for a while." }],
    ["output", { response: `${r.json.function} ${r.json.model_name} ${r.headers.get("x-app-version")}` }],
    ["done", {}],
  ])
}

async function plugin(Plugin, id, { list = true } = {}) {
  const hooks = await Plugin({ client: {} })
  const cfg = { provider: {} }
  await hooks.config(cfg)
  const p = { id, models: Object.fromEntries(Object.entries(cfg.provider[id].models).map(([k, m]) => [k, { id: k, ...m }])) }
  const live = list ? await hooks.provider.models(p, { auth: signedIn() }) : null
  const opts = await hooks.auth.loader(async () => signedIn())
  const ask = async (model) => {
    const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }) })
    const v = await res.json()
    return v.choices?.[0]?.message?.content ?? `${res.status} ${JSON.stringify(v)}`
  }
  return { live, ask }
}

test("trae-cn: the models only Trae CN's 3.4.30 IDE is listed are listed, and asked as that IDE", async () => {
  f = fakeTrae("trae-cn")
  f.route("POST /api/ide/v1/batch_get_detail_param", lists)
  f.route("POST /api/agent/v3/llm_utils_chat", chat)
  const { live, ask } = await plugin(TraeCNAuthPlugin, "trae-cn")
  // the list is asked as SOLO and as the IDE, the same body both times
  const asks = f.seen.filter((r) => r.path === "/api/ide/v1/batch_get_detail_param")
  expect(asks.map(versionsOf)).toEqual(expect.arrayContaining([SOLO, IDE]))
  expect(asks.length).toBe(2)
  expect(asks[0].json).toEqual(asks[1].json)
  for (const id of IDE_ONLY) expect(Object.keys(live)).toContain(id)
  expect(Object.keys(live)).toContain("glm-5.3")
  expect(live["Kuka-T"].name).toBe("Kuka-T")
  // Kuka-T goes as the IDE, through solo_agent; a model SOLO lists keeps SOLO
  expect(await ask("Kuka-T")).toBe("solo_agent Kuka-T__dev 3.4.30")
  const sent = f.seen.filter((r) => r.path === "/api/agent/v3/llm_utils_chat").at(-1)
  expect(versionsOf(sent)).toEqual(IDE)
  expect(await ask("deepseek-v4.1-flash-500K")).toBe("solo_agent deepseek-v4.1-flash-500K__dev 3.4.30")
  expect(await ask("glm-5.3")).toBe("chat_v3 glm-5.3__dev 0.1.69")
  expect(await ask("deepseek-v4.1-flash")).toBe("solo_agent deepseek-v4.1-flash__dev 0.1.69")
})

test("trae-cn: a model SOLO lists too keeps SOLO's entry and identity, whatever the IDE's list says of it", async () => {
  f = fakeTrae("trae-cn")
  f.route("POST /api/ide/v1/batch_get_detail_param", (r) =>
    json({ function_configs: [{ function: "solo_agent", config_info_list: [asIDE(r) ? { ...glm, display_config: { display_name: "GLM-5.3 (IDE)" } } : glm] }] }))
  f.route("POST /api/agent/v3/llm_utils_chat", chat)
  const { live, ask } = await plugin(TraeCNAuthPlugin, "trae-cn")
  expect(Object.keys(live)).toEqual(["glm-5.3"])
  expect(live["glm-5.3"].name).toBe("GLM-5.3")
  expect(await ask("glm-5.3")).toBe("solo_agent glm-5.3__dev 0.1.69")
})

test("trae-cn: the IDE's list failing costs only its models", async () => {
  f = fakeTrae("trae-cn")
  f.route("POST /api/ide/v1/batch_get_detail_param", (r) => (asIDE(r) ? json({ code: 500, message: "boom" }, 500) : lists(r)))
  f.route("POST /api/agent/v3/llm_utils_chat", chat)
  const { live, ask } = await plugin(TraeCNAuthPlugin, "trae-cn")
  expect(Object.keys(live)).toEqual(["glm-5.3", "deepseek-v4.1-flash"])
  expect(await ask("glm-5.3")).toBe("chat_v3 glm-5.3__dev 0.1.69")
})

test("trae-cn: Kuka-T asked before the list was read here is read for, then asked as the IDE", async () => {
  f = fakeTrae("trae-cn")
  f.route("POST /api/ide/v1/batch_get_detail_param", lists)
  f.route("POST /api/agent/v3/llm_utils_chat", chat)
  const { ask } = await plugin(TraeCNAuthPlugin, "trae-cn", { list: false })
  expect(await ask("Kuka-T")).toBe("solo_agent Kuka-T__dev 3.4.30")
  // and a model the list did name is not read for again
  const before = f.seen.length
  expect(await ask("glm-5.3")).toBe("chat_v3 glm-5.3__dev 0.1.69")
  expect(f.seen.slice(before).map((r) => r.path)).toEqual(["/api/agent/v3/llm_utils_chat"])
})

test("trae-global: the list is asked once, as before (only Trae CN was measured)", async () => {
  f = fakeTrae("trae-global")
  f.route("POST /api/ide/v1/batch_get_detail_param", lists)
  f.route("POST /api/agent/v3/llm_utils_chat", chat)
  const { live } = await plugin(TraeGlobalAuthPlugin, "trae-global")
  expect(f.seen.filter((r) => r.path === "/api/ide/v1/batch_get_detail_param").length).toBe(1)
  expect(Object.keys(live)).not.toContain("Kuka-T")
})
