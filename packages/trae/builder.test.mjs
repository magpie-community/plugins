// The Trae IDE's own agents' model lists are asked too (0.2.63).
//
// A Trae CN user on magpie's Discord: the plugin lists models, but not the
// free ones Trae CN's own app offers (Kuka). The plugin asked the lists of
// the functions TRAE SOLO CN 0.1.69 asks (chat_v3, solo_work_lite,
// solo_agent, solo_agent_lite, solo_coder). Trae CN's IDE (3.4.24,
// ai-modules-chat) asks others: refreshModelListConfig asks builder,
// builder_v3, chat_v3, code_reviewer, code_review_summary, refactor and
// solo_agent, its default agent chats through builder, and outside SOLO
// its model picker and model management show builder_v3's list
// (originModelListMap[SoloAgent or BuilderV3]). A model the IDE lists only
// there was never seen. Kuka's own entry wasn't captured, so its
// config_name here is made up; the entry's shape is plans.test.mjs's, a
// real batch_get_detail_param entry of 2026-11-04.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin, TraeGlobalAuthPlugin } from "./index.mjs"
import { fakeTrae, json, signedIn, sse } from "./fake.mjs"

let f
afterEach(() => f?.close())

const OPEN = String.raw`{"access":{"data":{"identity_list":[0,5,1,2,3,100]}},"consumption_rate":{"enable":true,"data":{"rate":0.78}},"discount":{"enable":true,"subKey":"member_discount","data":{"original_consumption_rate":0.78,"consumption_rate":0.58,"member_discount":75,"is_discount_matched":false}},"reasoning":{"enable":true}}`

const entry = (id, name) => ({
  config_name: id, usage: "chat_completion", config_source: 1, is_preset: true, display_config: { display_name: name },
  display_contact_config: OPEN,
  model_detail_list: [{ model_name: id + "__dev", max_tokens: 32768 }],
  context_window_tokens: { dev: 200000 },
})
const glm = entry("glm-5.3", "GLM-5.3")
const kuka = entry("kuka", "Kuka")
const seed = entry("doubao-seed-code", "Doubao-Seed-Code")

const realms = [
  ["trae-cn", TraeCNAuthPlugin],
  ["trae-global", TraeGlobalAuthPlugin],
]

async function plugin(id, Plugin) {
  const hooks = await Plugin({ client: {} })
  const cfg = { provider: {} }
  await hooks.config(cfg)
  const p = { id, models: Object.fromEntries(Object.entries(cfg.provider[id].models).map(([k, m]) => [k, { id: k, ...m }])) }
  const live = await hooks.provider.models(p, { auth: signedIn() })
  const opts = await hooks.auth.loader(async () => signedIn())
  const ask = async (model) => {
    const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }) })
    return (await res.json()).choices[0].message.content
  }
  return { live, ask }
}

for (const [id, Plugin] of realms) {
  test(`${id}: a model the IDE's Builder lists alone is listed, and asked through its function`, async () => {
    f = fakeTrae(id)
    f.route("POST /api/ide/v1/batch_get_detail_param", () => json({ function_configs: [
      { function: "chat_v3", config_info_list: [glm] },
      { function: "builder_v3", config_info_list: [glm, kuka] },
      { function: "builder", config_info_list: [glm, seed] },
    ] }))
    f.route("POST /api/agent/v3/llm_utils_chat", (r) => sse([["output", { response: r.json.function + " " + r.json.model_name }], ["done", {}]]))
    const { live, ask } = await plugin(id, Plugin)
    const r = f.seen.find((r) => r.path === "/api/ide/v1/batch_get_detail_param")
    expect(r.json.functions).toEqual(["chat_v3", "solo_work_lite", "solo_agent", "solo_agent_lite", "solo_coder", "builder_v3", "builder"])
    expect(Object.keys(live)).toEqual(["glm-5.3", "kuka", "doubao-seed-code"])
    expect(live.kuka.name).toBe("Kuka")
    expect(await ask("kuka")).toBe("builder_v3 kuka__dev")
    expect(await ask("doubao-seed-code")).toBe("builder doubao-seed-code__dev")
    // a model SOLO's functions list too keeps the function it had
    expect(await ask("glm-5.3")).toBe("chat_v3 glm-5.3__dev")
  })

  test(`${id}: with no batch, the Builder lists are asked one at a time too`, async () => {
    f = fakeTrae(id)
    const lists = { chat_v3: [glm], builder_v3: [kuka] }
    f.route("POST /api/ide/v1/get_detail_param", (r) => json({ config_info_list: lists[r.json.function] ?? [] }))
    const { live } = await plugin(id, Plugin)
    const asked = f.seen.filter((r) => r.path === "/api/ide/v1/get_detail_param").map((r) => r.json.function)
    expect(asked).toContain("builder_v3")
    expect(asked).toContain("builder")
    expect(Object.keys(live)).toContain("kuka")
  })
}
