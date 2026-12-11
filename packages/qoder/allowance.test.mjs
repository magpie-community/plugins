// plugins#2332 (KKRainbow): an international personal_ultra account with
// credits left, its day's allowance used up, was answered HTTP 403 "Daily
// allowance exhausted. Confirm to continue at 0.8 times the normal model
// price using credits." The plugin read it as a lapsed sign-in: magpie
// said "sign in again" and the plugin renewed the job token and asked
// again first. It is the plan's quota: a 429 with Qoder's words, the
// sign-in kept, no renewal, and nothing that confirms paying with credits.
//
// The words are the reporter's, byte for byte. The body around them and any
// code weren't recorded, so the 403 comes here as plain text, as JSON with
// no code, and in the stream; the match is on the words.
import { afterEach, expect, test } from "bun:test"
import { QoderAuthPlugin, _internal } from "./index.mjs"

const SAID = "Daily allowance exhausted. Confirm to continue at 0.8 times the normal model price using credits."

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.TASKS.clear()
})

const API_CHAT = "https://api3.qoder.sh/v1/chat/completions"
const ASK = { method: "POST", body: JSON.stringify({ model: "ultimate", messages: [{ role: "user", content: "hi" }] }) }
const LISTING = { chat: [{ key: "ultimate", display_name: "Ultimate", enable: true }] }
const json = (v) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } })
const sse = (v) => new Response(`data:${JSON.stringify(v)}\n\n`, { headers: { "Content-Type": "text/event-stream" } })

// the loader's fetch against the listing and a refused chat: sets is what
// the plugin wrote to the account, asked every other path it called (a
// renewal of the sign-in among them), chats the chat requests sent
async function chat(reply) {
  const auth = { type: "oauth", access: "jt", refresh: "rt", expires: Date.now() + 3_600_000, accountId: "one@x", uid: "u1", machineId: "m1" }
  const asked = []
  const sent = []
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith("/model/list")) return json(LISTING)
    if (path.endsWith("/agent_chat_generation")) {
      sent.push(String(init.body ?? ""))
      return reply()
    }
    asked.push(path)
    return new Response("unexpected", { status: 500 })
  }
  const sets = []
  const hooks = await QoderAuthPlugin({ client: { auth: { set: async ({ body }) => sets.push(body) } } })
  const l = await hooks.auth.loader(async () => auth)
  return { fetch: l.fetch, sets, asked, sent }
}

const WANT = {
  status: 429,
  signIn: null,
  message: `usage limit reached: ${SAID} (Qoder said 403; the plugin never confirms paying with credits for you)`,
}
const seen = async (res) => ({ status: res.status, signIn: res.headers.get("X-Magpie-Sign-In"), message: (await res.json()).error.message })

for (const [label, reply] of [
  ["as plain text", () => new Response(SAID, { status: 403, headers: { "Content-Type": "text/plain" } })],
  ["as JSON with no code", () => new Response(JSON.stringify({ message: SAID }), { status: 403, headers: { "Content-Type": "application/json" } })],
  ["in the stream", () => sse({ headers: {}, body: JSON.stringify({ message: SAID }), statusCodeValue: 403, statusCode: "FORBIDDEN" })],
]) {
  test(`Qoder's 403 "Daily allowance exhausted" ${label} is a 429 with its words, the sign-in kept and not renewed`, async () => {
    const { fetch, sets, asked, sent } = await chat(reply)
    expect(await seen(await fetch(API_CHAT, ASK))).toEqual(WANT)
    expect(sets).toEqual([])
    expect(asked).toEqual([])
    expect(sent.length).toBe(1)
    // nothing confirming credits went with the one request
    expect(sent[0]).not.toMatch(/credit/i)
  })
}

test("a used-up allowance in words is a quota on a 401 or 403 whatever the code, except Qoder's login-expired 105", () => {
  const f = (status, body) => _internal.failure(status, body)
  expect(f(401, SAID)).toEqual({ status: 429, message: `usage limit reached: ${SAID} (Qoder said 401; the plugin never confirms paying with credits for you)`, signIn: "" })
  expect(f(403, JSON.stringify({ code: "999", message: SAID })).status).toBe(429)
  // the words Qoder's own client reads as a used-up allowance with no code
  expect(f(403, JSON.stringify({ message: "Billing daily count exceeded" })).status).toBe(429)
  expect(f(403, "User quota exhausted")).toMatchObject({ status: 429, signIn: "" })
  // a code that says which quota keeps its own wording
  expect(f(403, JSON.stringify({ code: "110", message: SAID }))).toEqual({ status: 429, message: `usage limit reached: ${SAID}`, signIn: "" })
  // Qoder's own code for a lapsed sign-in still is one
  expect(f(403, JSON.stringify({ code: "105", message: SAID })).lapsed).toBe(true)
  // and a refusal that says nothing of an allowance is too
  expect(f(403, JSON.stringify({ message: "Login expired" })).lapsed).toBe(true)
})
