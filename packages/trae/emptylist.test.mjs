// A list read that comes back empty is a read that failed (plugins#1928).
//
// On 2026-12-03 a Trae Global account's get_detail_param answered 200 with
// {"allow_tenant_user_add_model":true,"config_info_list":[],"metadata":{}}
// for every function, while batch_get_detail_param, with the same body and
// functions (chat_v3, solo_work_lite, solo_agent, solo_agent_lite,
// solo_coder, builder_v3, builder), carried the lists: 289 entries, 41
// named models, entries with config_switch true, display_config.
// display_name and context_window_tokens. The batch is ~1.28 MB; one that
// timed out or came back cut short fell through to the always-empty
// one-at-a-time lists, and the account was handed the short fallback list
// as its own, which magpie's host took as an answer (the last fetch was a
// 200). The empty get_detail_param body is the reporter's, byte for byte;
// the batch entries carry the fields the reporter named, with the display
// names they gave (Seed-2.1-Turbo for Dola-Seed-2.0-Code, GPT-6.2-Astra,
// Gemini-4-Neon) and config_names made up beside them.
import "./nonet.mjs"
import { afterEach, expect, setSystemTime, test } from "bun:test"
import { TraeCNAuthPlugin, TraeGlobalAuthPlugin } from "./index.mjs"
import { asIDE, fakeTrae, json, signedIn } from "./fake.mjs"

let f
afterEach(() => {
  f?.close()
  setSystemTime()
})

const FELL_BACK = Symbol.for("magpie.fellBack")
const EMPTY = '{"allow_tenant_user_add_model":true,"config_info_list":[],"metadata":{}}'

const entry = (id, name, over = {}) => ({
  config_name: id, usage: "chat_completion", config_switch: true, config_source: 1, is_preset: true,
  display_config: { display_name: name }, context_window_tokens: { dev: 200000 },
  model_detail_list: [{ model_name: id + "__dev", max_tokens: 32768 }], ...over,
})
const seed = entry("Dola-Seed-2.0-Code", "Seed-2.1-Turbo")
const astra = entry("gpt-6.2-astra", "GPT-6.2-Astra")
const neon = entry("gemini-4-neon", "Gemini-4-Neon")
const BATCH = { function_configs: [
  { function: "chat_v3", config_info_list: [seed, astra] },
  { function: "solo_work_lite", config_info_list: [] },
  { function: "solo_agent", config_info_list: [seed, neon] },
  { function: "solo_agent_lite", config_info_list: [] },
  { function: "solo_coder", config_info_list: [astra] },
  { function: "builder_v3", config_info_list: [seed] },
  { function: "builder", config_info_list: [] },
] }
const NAMES = ["Dola-Seed-2.0-Code", "gpt-6.2-astra", "gemini-4-neon"]

const realms = [
  ["trae-cn", TraeCNAuthPlugin],
  ["trae-global", TraeGlobalAuthPlugin],
]

async function host(id, Plugin) {
  const hooks = await Plugin({ client: {} })
  const cfg = { provider: {} }
  await hooks.config(cfg)
  const p = { id, models: Object.fromEntries(Object.entries(cfg.provider[id].models).map(([k, m]) => [k, { id: k, ...m }])) }
  return { p, list: () => hooks.provider.models(p, { auth: signedIn() }) }
}

const asked = (path) => f.seen.filter((r) => r.path === path && !asIDE(r)).length

for (const [id, Plugin] of realms) {
  test(`${id}: the batch's lists are the account's while get_detail_param answers an empty list`, async () => {
    f = fakeTrae(id)
    f.route("POST /api/ide/v1/batch_get_detail_param", () => json(BATCH))
    f.route("POST /api/ide/v1/get_detail_param", () => new Response(EMPTY, { headers: { "content-type": "application/json" } }))
    const { list } = await host(id, Plugin)
    const live = await list()
    expect(Object.keys(live).sort()).toEqual([...NAMES].sort())
    expect(live["Dola-Seed-2.0-Code"].name).toBe("Seed-2.1-Turbo")
    expect(live[FELL_BACK]).toBeUndefined()
    expect(asked("/api/ide/v1/get_detail_param")).toBe(0)
  })

  test(`${id}: a batch whose lists hold no entry gives way to get_detail_param's`, async () => {
    f = fakeTrae(id)
    f.route("POST /api/ide/v1/batch_get_detail_param", () => json({ function_configs: BATCH.function_configs.map((g) => ({ ...g, config_info_list: [] })) }))
    f.route("POST /api/ide/v1/get_detail_param", (r) => json({ config_info_list: r.json.function === "chat_v3" ? [seed, astra] : [] }))
    const { list } = await host(id, Plugin)
    const live = await list()
    expect(Object.keys(live).sort()).toEqual(["Dola-Seed-2.0-Code", "gpt-6.2-astra"])
    expect(live[FELL_BACK]).toBeUndefined()
  })

  for (const [what, batch] of [
    ["cut short", () => new Response(JSON.stringify(BATCH).slice(0, 300), { headers: { "content-type": "application/json" } })],
    ["empty", () => new Response("", { headers: { "content-type": "application/json" } })],
    ["a 502", () => new Response("bad gateway", { status: 502 })],
  ]) {
    test(`${id}: a batch ${what} with get_detail_param empty keeps the last list, said to be fallen back`, async () => {
      f = fakeTrae(id)
      let good = true
      f.route("POST /api/ide/v1/batch_get_detail_param", () => (good ? json(BATCH) : batch()))
      f.route("POST /api/ide/v1/get_detail_param", () => new Response(EMPTY, { headers: { "content-type": "application/json" } }))
      const { list } = await host(id, Plugin)
      const first = await list()
      expect(Object.keys(first).sort()).toEqual([...NAMES].sort())
      // the list is read again after REREAD_MS (5 minutes)
      good = false
      setSystemTime(new Date(Date.now() + 6 * 60 * 1000))
      const again = await list()
      expect(asked("/api/ide/v1/batch_get_detail_param")).toBe(2)
      expect(asked("/api/ide/v1/get_detail_param")).toBe(7)
      expect(Object.keys(again).sort()).toEqual([...NAMES].sort())
      expect(again[FELL_BACK]).toBe(true)
    })

    test(`${id}: a batch ${what} on the first read hands back the config's list, said to be fallen back`, async () => {
      f = fakeTrae(id)
      f.route("POST /api/ide/v1/batch_get_detail_param", batch)
      f.route("POST /api/ide/v1/get_detail_param", () => new Response(EMPTY, { headers: { "content-type": "application/json" } }))
      const { p, list } = await host(id, Plugin)
      const live = await list()
      expect(Object.keys(live).sort()).toEqual(Object.keys(p.models).sort())
      // magpie's host keeps the list it had for this, rather than take the
      // config's few models as the account's
      expect(live[FELL_BACK]).toBe(true)
    })
  }
}
