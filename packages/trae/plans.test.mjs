// A Trae CN account is listed only the models its plan has (0.2.61).
//
// @jtbbtnt54249 on X: "无法切换到 Kimi-K3.1-Pro (Max)… HTTP 403: Trae CN: the
// model is not available to this account's plan (code 1005, plan 5); model
// kimi-k3.1-pro asked thro…". Trae's list names every model to every
// account; each entry's display_contact_config names the plans that may use
// it (access.data.identity_list), and Trae's IDE greys out the rest. The
// plugin listed them all, so the agent was offered a model the account's
// plan can't use.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin, TraeGlobalAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, json, signedIn, sse } from "./fake.mjs"

let f
afterEach(() => f?.close())

// A real display_contact_config, as Trae CN's batch_get_detail_param
// returned it on 2026-11-04 (models.test.mjs): every plan may use it. The
// locked one is the same string with Free and Lite taken out of its
// identities — no entry of Kimi-K3.1-Pro's own was captured, so which plans
// its list names is not known here; the refusal says Lite (5) isn't one.
const OPEN = String.raw`{"access":{"data":{"identity_list":[0,5,1,2,3,100]}},"consumption_rate":{"enable":true,"data":{"rate":0.78}},"discount":{"enable":true,"subKey":"member_discount","data":{"original_consumption_rate":0.78,"consumption_rate":0.58,"member_discount":75,"is_discount_matched":false}},"reasoning":{"enable":true}}`
const LOCKED = OPEN.replace("[0,5,1,2,3,100]", "[1,2,3,100]")

const entry = (id, name, contact, max) => ({
  config_name: id, usage: "chat_completion", config_source: 1, is_preset: true, display_config: { display_name: name },
  ...(contact ? { display_contact_config: contact } : {}),
  model_detail_list: [{ model_name: id + "__dev", max_tokens: 32768 }, ...(max ? [{ model_name: id + "__max", max_tokens: 32768 }] : [])],
  context_window_tokens: max ? { dev: 200000, max: 1000000 } : { dev: 200000 },
})
const glm = entry("glm-5.3", "GLM-5.3", OPEN)
const kimi = entry("kimi-k3.1-pro", "Kimi-K3.1-Pro", LOCKED, true)
const bare = entry("deepseek-v4.1-flash", "DeepSeek-V4.1-Flash", null)

// a pack as Trae CN's credits page answers it: gcq909893267's monthly pack
// on #718 (ids out), with the product_type and start the test gives it
const pack = (type, start = 1793462400, over = {}) => ({
  display_desc: "每月登录赠送",
  entitlement_base_info: { charge_amount: 0, currency: 1, end_time: 1796054399, ent_status: 0, product_extra: { package_extra: { duration: 1, package_duration_type: 1, package_source_type: 0, quota: { credits_limit: 500 } } }, product_id: 221, product_type: type, quota: { credits_limit: 500 }, start_time: start },
  expire_time: 1796054399, group_name: "每月登录积分", group_type: 3, is_hide: false, is_last_period: false, is_oneweek: false, next_billing_time: 0, source_id: "", status: 1, usage: {}, yearly_expire_time: 0,
  ...over,
})
const plans = _internal.SITES["trae-cn"].plans

test("the account's plan is read from its packs as trae.cn's own site reads it", () => {
  const of = (packs) => _internal.identityOf({ user_entitlement_pack_list: packs }, plans)
  // #718's account: three packs, every one bought on top (product_type 2),
  // so its plan is Free
  expect(of([pack(2), pack(2), pack(2)])).toBe(0)
  expect(of([])).toBe(0)
  // a Lite pack (product_type 8) is Lite, identity 5 — the plan 5 the
  // refusal named
  expect(of([pack(2), pack(8)])).toBe(5)
  // the highest plan held, whatever the order
  expect(of([pack(8), pack(1), pack(2)])).toBe(1)
  expect(of([pack(1), pack(6), pack(4)])).toBe(3)
  expect(of([pack(4), pack(100)])).toBe(100)
  // a hidden pack doesn't count
  expect(of([pack(8), pack(6, 1793462400, { is_hide: true })])).toBe(5)
  // an answer with no pack list is unknown, not Free
  expect(_internal.identityOf({ code: 0 }, plans)).toBe(null)
  expect(_internal.identityOf(null, plans)).toBe(null)
  // a realm with no table (Trae Global) knows no plan
  expect(_internal.identityOf({ user_entitlement_pack_list: [pack(8)] }, undefined)).toBe(null)
})

const plugin = async (list, packs, site = "trae-cn") => {
  f = fakeTrae(site)
  f.route("POST /api/ide/v1/batch_get_detail_param", () => json({ function_configs: [{ function: "chat_v3", config_info_list: list }] }))
  if (packs) f.route("POST /trae/api/v2/pay/ide_user_ent_usage", () => (packs === 500 ? json({ code: 500 }, 500) : json({ code: 0, user_entitlement_pack_list: packs })))
  return (site === "trae-cn" ? TraeCNAuthPlugin : TraeGlobalAuthPlugin)({ client: {} })
}

test("a Lite account's list leaves out the models Lite doesn't have, and their Max", async () => {
  const hooks = await plugin([glm, kimi, bare], [pack(2), pack(8)])
  const ms = await hooks.provider.models({ models: {} }, { auth: signedIn() })
  expect(Object.keys(ms).sort()).toEqual(["deepseek-v4.1-flash", "glm-5.3"])
  // an Ultra account has it, Max and all
  f.close()
  const ultra = await plugin([glm, kimi, bare], [pack(6)])
  const all = await ultra.provider.models({ models: {} }, { auth: signedIn() })
  expect(Object.keys(all).sort()).toEqual(["deepseek-v4.1-flash", "glm-5.3", "kimi-k3.1-pro", "kimi-k3.1-pro-max"])
  expect(all["kimi-k3.1-pro-max"].name).toBe("Kimi-K3.1-Pro (Max)")
})

test("a plan that can't be read holds nothing back", async () => {
  for (const packs of [null, 500]) {
    const hooks = await plugin([glm, kimi], packs)
    const ms = await hooks.provider.models({ models: {} }, { auth: signedIn() })
    expect(Object.keys(ms).sort()).toEqual(["glm-5.3", "kimi-k3.1-pro", "kimi-k3.1-pro-max"])
    f.close()
  }
})

test("an enterprise model is its seats' whatever their plan", async () => {
  const own = { ...entry("qwen4-max", "qwen4-max", LOCKED), config_source: 2, is_preset: false, is_custom_model: true, status: true }
  const hooks = await plugin([glm, own], [pack(2)])
  const ms = await hooks.provider.models({ models: {} }, { auth: signedIn() })
  expect(Object.keys(ms).sort()).toEqual(["glm-5.3", "qwen4-max"])
})

test("Trae Global's lists are served whole: its plans are another table", async () => {
  const hooks = await plugin([glm, kimi], [pack(8)], "trae-global")
  const ms = await hooks.provider.models({ models: {} }, { auth: signedIn() })
  expect(Object.keys(ms)).toContain("kimi-k3.1-pro")
  expect(f.seen.some((r) => r.path === "/trae/api/v2/pay/ide_user_ent_usage")).toBe(false)
})

// magpie's words for a model's refusal (provider.ModelUnserved) and for an
// account's (the gateway's quotaWords), as magpie 676425465 has them: a
// refusal that says the first and none of the second rests only the model
// on that account (modelRefused)
const UNSERVED = /model.{0,80}(not (supported|accessible|available|found|enabled|allowed)|unsupported|does ?n[o']t exist|may not exist or you may not have access|unknown|invalid)|not_found_error.{0,40}"model: |(no such|unknown|invalid|unsupported) model|model_not_found|has no provider supported|deployment[ _]?not[ _]?found|deployment.{0,60}does ?n[o']t exist|模型.{0,12}(不存在|不支持|无权|未开通)/i
const QUOTA = /quota|insufficient|balance|credit|billing|out of budget|budget (exceeded|exhausted)|exceeded|rate.?limit|usage.?limit|limit.?reached|(?:hit|reached) your .*limit|limit.{0,24}resets|too many requests|overloaded|余额|额度|欠费|限流|频率|频繁|速率|套餐|用量|上限/i
const words = (msg) => {
  expect(msg).toMatch(UNSERVED)
  expect(msg).not.toMatch(QUOTA)
}

test("a plan's 1005 names the account's plan, the plans that have the model and models this one has", async () => {
  // the reporter's ask: the Max of a model their Lite plan doesn't have,
  // asked though the list left it out (an agent set to it before)
  const hooks = await plugin([glm, kimi, bare], [pack(2), pack(8)])
  await hooks.provider.models({ models: {} }, { auth: signedIn() })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["error", { code: 1005, message: "", extra: '{"plan":5}' }]]))
  const opts = await hooks.auth.loader(async () => signedIn())
  const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "kimi-k3.1-pro-max", messages: [{ role: "user", content: "hi" }] }) })
  expect(res.status).toBe(403)
  const msg = (await res.json()).error.message
  expect(msg).toStartWith("Trae CN: the model kimi-k3.1-pro-max is not available to this account's plan (Lite); Trae offers kimi-k3.1-pro on Pro, Pro+, Ultra, Express; this plan has glm-5.3, deepseek-v4.1-flash (code 1005, plan 5); model kimi-k3.1-pro asked through chat_v3")
  words(msg)
})

test("a model Trae turns away for the plan though its list names the plan is left out after", async () => {
  // plugins#1501: glm-5.4 listed for every plan, and refused with a plan
  const glm54 = entry("glm-5.4", "GLM-5.4", OPEN, true)
  const hooks = await plugin([glm, glm54], [pack(4)])
  const before = await hooks.provider.models({ models: {} }, { auth: signedIn() })
  expect(Object.keys(before).sort()).toEqual(["glm-5.3", "glm-5.4", "glm-5.4-max"])
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => (r.json.config_name === "glm-5.4"
    ? sse([["error", { code: 1005, message: "", extra: '{"plan":2}' }]])
    : sse([["output", { response: "ok" }], ["done", {}]])))
  const opts = await hooks.auth.loader(async () => signedIn())
  const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5.4", messages: [{ role: "user", content: "hi" }] }) })
  expect(res.status).toBe(403)
  const msg = (await res.json()).error.message
  expect(msg).toContain("the model glm-5.4 is not available to this account's plan (Pro+); Trae offers glm-5.4 on Free, Lite, Pro, Pro+, Ultra, Express; this plan has glm-5.3 (code 1005, plan 2)")
  words(msg)
  const after = await hooks.provider.models({ models: {} }, { auth: signedIn() })
  expect(Object.keys(after)).toEqual(["glm-5.3"])
  // another account's list keeps it
  const other = await hooks.provider.models({ models: {} }, { auth: signedIn({ uid: "u-2", accountId: "Bob" }) })
  expect(Object.keys(other).sort()).toEqual(["glm-5.3", "glm-5.4", "glm-5.4-max"])
})
