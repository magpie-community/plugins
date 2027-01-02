// plugins#2158 (zqhGeek): www.workbuddy.ai's /v3/config still lists
// gemini-4-hydrogen, and every request for it is answered HTTP 400 code
// 11166, "model [gemini-4-hydrogen] is offline since 2026-12-03
// (replacement: gemini-3.5-flash)". magpie read that as a plain failure
// ("other"): a routing group ended at it, and it stayed in every list.
//
// The model goes out of the site's list once WorkBuddy says so, and the
// reply is in words magpie reads as the model retired (its modelRetired and
// modelRefused): the group asks its next member, and the account is
// neither rested nor signed out. Every fetch here is a fake; nothing
// reaches the network.
import { afterAll, afterEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { unz } from "./testdata/unz.mjs"

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))
const dir = mkdtempSync(join(tmpdir(), "wb-offline-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

// the message as the reporter's magpie showed it ("WorkBuddy AI: <msg>
// (HTTP 400, 11166)"), in WorkBuddy's own {code, msg, requestId} envelope
const MSG = "model [gemini-4-hydrogen] is offline since 2026-12-03 (replacement: gemini-3.5-flash)"
const OFFLINE = JSON.stringify({ code: 11166, msg: MSG, requestId: "0c1d2e3f405162738495a6b7c8d9e0f1" })

const KEY = "ck_test0000000000abcdefgh"
const listing = (ids) => ({
  code: 0,
  data: { agents: [{ name: "cli", models: ids }], models: ids.map((id) => ({ id, credits: "x1.00" })) },
})
// the reporter's list, in part: gemini-4-hydrogen is in it, its replacement isn't
const LISTED = ["gemini-4-hydrogen", "gemini-4-argon", "gemini-3.8-flash"]

let runs = 0
// load is the module as a new process loads it: its own offline models,
// kept in file when one is named
async function load(file) {
  if (file) process.env.OPENCODE_WORKBUDDY_STATE = file
  try {
    return await import(`./index.mjs?offline=${++runs}`)
  } finally {
    delete process.env.OPENCODE_WORKBUDDY_STATE
  }
}

// serve answers /v3/config with ids, a chat for an offline model with the
// refusal, and any other chat with a stream; what was asked is in sent
function serve(ids = LISTED, offline = new Set(["gemini-4-hydrogen"]), refusal = OFFLINE) {
  const sent = []
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith("/v3/config")) return Response.json(listing(ids))
    const b = JSON.parse(unz(init.body))
    sent.push(b.model)
    if (offline.has(b.model)) return new Response(refusal, { status: 400, headers: { "content-type": "application/json; charset=utf-8" } })
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  }
  return sent
}

// open is a site's plugin as magpie's host has it: a chat as an account
// signed in, and the list a key gets
async function open(mod, site = "workbuddy-ai") {
  const Plugin = site === "workbuddy" ? mod.WorkBuddyAuthPlugin : mod.WorkBuddyAIAuthPlugin
  const url = site === "workbuddy" ? "https://copilot.tencent.com/v2/chat/completions" : "https://www.workbuddy.ai/v2/chat/completions"
  const h = await Plugin({ client: {} })
  const cfg = { provider: {} }
  await h.config(cfg)
  const loader = await h.auth.loader(async () => ({ type: "oauth", access: "access", uid: "uid", expires: Date.now() + 3600_000 }))
  const chat = (model) => loader.fetch(url, { method: "POST", body: JSON.stringify({ model, stream: true, messages: [{ role: "user", content: "hi" }] }) })
  const list = async () => Object.keys(await h.provider.models(cfg.provider[site], { auth: { type: "api", key: KEY } }))
  return { chat, list }
}

// magpie's words for a model retired and one not served, and for an
// account out of quota or credit, from internal/gateway/fallback.go
// (retiredWords, quotaWords) and internal/provider/plugins.go
// (ModelUnserved), magpie origin/main b855cfee9e: the reply must say the
// first two and none of the third
const RETIRED = /model.{0,80}(has been|was|is now|is) (deprecated|retired|discontinued|decommissioned|sunset)/i
const UNSERVED = /model_not_found|model.{0,80}(not (supported|accessible|available|found|enabled|allowed)|unsupported)/i
const QUOTA = /quota|insufficient|balance|credit|billing|out of budget|budget (exceeded|exhausted)|exceeded|rate.?limit|usage.?limit|limit.?reached|(?:hit|reached) your .*limit|limit.{0,24}resets|too many requests|overloaded|余额|额度|欠费|限流|频率|频繁|速率|套餐|用量|上限/i

test("WorkBuddy's 11166 is read: the model, the date and the replacement", async () => {
  const { _internal } = await load()
  expect(_internal.offlineSaid(OFFLINE, "gemini-4-hydrogen")).toEqual({ id: "gemini-4-hydrogen", since: "2026-12-03", replacement: "gemini-3.5-flash", msg: MSG })
  // in the other envelopes WorkBuddy's routes use
  for (const b of [
    JSON.stringify({ error: { code: "11166", message: MSG } }),
    JSON.stringify({ error: { data: { code: 11166, msg: MSG } } }),
    JSON.stringify({ code: 11102, error: `11166:${MSG}` }),
  ]) {
    expect(_internal.offlineSaid(b, "x")?.id).toBe("gemini-4-hydrogen")
  }
  // the code alone names the request's model
  expect(_internal.offlineSaid('{"code":11166,"msg":"offline"}', "gemini-4-argon")).toEqual({ id: "gemini-4-argon", since: "", replacement: "", msg: "" })
  // not another code that begins so, nor any other failure
  expect(_internal.offlineSaid('{"code":111660,"msg":"x"}', "m")).toBeNull()
  expect(_internal.offlineSaid('{"code":11153,"msg":"the conversation must end with a user message"}', "m")).toBeNull()
  expect(_internal.offlineSaid('{"error":{"message":"rate limited","requestId":"req-11166"}}', "m")).toBeNull()
})

test("a model WorkBuddy says is offline fails as retired, the account kept, and leaves the list", async () => {
  const { chat, list } = await open(await load())
  const sent = serve()
  expect(await list()).toContain("gemini-4-hydrogen")

  const res = await chat("gemini-4-hydrogen")
  expect(res.status).toBe(400)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
  const { error } = await res.json()
  expect(error.code).toBe("model_not_found")
  expect(error.type).toBe("invalid_request_error")
  expect(error.request_id).toBe("0c1d2e3f405162738495a6b7c8d9e0f1")
  // WorkBuddy's words first, then what they mean
  expect(error.message.startsWith(MSG + " — ")).toBe(true)
  expect(error.message).toMatch(RETIRED)
  expect(error.message).toMatch(UNSERVED)
  expect(error.message).not.toMatch(QUOTA)
  // the reporter's account has no gemini-3.5-flash: said, and nothing sent there
  expect(error.message).toContain("names gemini-3.5-flash as its replacement, which this account's models don't include")
  expect(sent).toEqual(["gemini-4-hydrogen"])

  const after = await list()
  expect(after).not.toContain("gemini-4-hydrogen")
  expect(after).toContain("gemini-4-argon")
  expect(after).toContain("gemini-3.8-flash")
  // the account's other models are served as before
  expect((await chat("gemini-3.8-flash")).status).toBe(200)
})

test("a replacement the account has is pointed out, never asked for it", async () => {
  const { chat } = await open(await load())
  const sent = serve([...LISTED, "gemini-3.5-flash"])
  const { error } = await (await chat("gemini-4-hydrogen")).json()
  expect(error.message).toContain("names gemini-3.5-flash as its replacement, which this account has: pick it instead.")
  expect(sent).toEqual(["gemini-4-hydrogen"])
})

test("a model answered again is listed again", async () => {
  const { chat, list } = await open(await load())
  const offline = new Set(["gemini-4-hydrogen"])
  serve(LISTED, offline)
  await chat("gemini-4-hydrogen")
  expect(await list()).not.toContain("gemini-4-hydrogen")
  // asked by name, it still goes to WorkBuddy, which serves it now
  offline.clear()
  expect((await chat("gemini-4-hydrogen")).status).toBe(200)
  expect(await list()).toContain("gemini-4-hydrogen")
})

test("the China build's list leaves its own offline models out, and only its own", async () => {
  const mod = await load()
  const cn = await open(mod, "workbuddy")
  const ai = await open(mod, "workbuddy-ai")
  serve()
  expect((await cn.chat("gemini-4-hydrogen")).status).toBe(400)
  expect(await cn.list()).not.toContain("gemini-4-hydrogen")
  // a mark is the site's: WorkBuddy AI hasn't said so
  expect(await ai.list()).toContain("gemini-4-hydrogen")
})

test("an offline model stays out of the list after a restart, for a week", async () => {
  const file = join(dir, "state.json")
  const { chat } = await open(await load(file))
  serve()
  await chat("gemini-4-hydrogen")
  const kept = JSON.parse(readFileSync(file, "utf8")).sites["workbuddy-ai"].offline
  expect(Object.keys(kept)).toEqual(["gemini-4-hydrogen"])

  const next = await load(file)
  serve()
  expect(await (await open(next)).list()).not.toContain("gemini-4-hydrogen")
  // a week on, it is listed again: the next refusal takes it out again
  const realNow = Date.now
  Date.now = () => realNow() + next._internal.OFFLINE_FOR + 1000
  try {
    expect(await (await open(next)).list()).toContain("gemini-4-hydrogen")
  } finally {
    Date.now = realNow
  }
})
