// plugins#2332 (KKRainbow): once a model's free use for the day is spent,
// Qoder answers 403 with code 146 and "Daily allowance exhausted. Confirm to
// continue at 0.8 times the normal model price using credits." Qoder
// Desktop 0.6.8 shows Continue for 145 and 146, and the request after it
// carries Cosy-Paid-Confirmed: true. The plugin's Continue with Credits
// switch, off unless the user turns it on, does the same: off, the answer
// is the 429 it was and one request went; on, the request goes once more
// with the header, and only after a 145 or 146.
import { afterEach, expect, test } from "bun:test"
import { QoderAuthPlugin, QoderCNAuthPlugin, QwenWorkAuthPlugin, _internal } from "./index.mjs"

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
const line = (body, statusCodeValue = 200) => `data:${JSON.stringify({ headers: {}, body: JSON.stringify(body), statusCodeValue })}\n\n`
const answered = () =>
  new Response(line({ choices: [{ delta: { content: "hello" } }] }) + line({ choices: [{ delta: {}, finish_reason: "stop" }] }) + `data:${JSON.stringify({ headers: {}, body: "[DONE]", statusCodeValue: 200 })}\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  })
const refused = (code, message = SAID) => () => new Response(JSON.stringify({ code, message }), { status: 403, headers: { "Content-Type": "application/json" } })

// the loader's fetch with the switch as on says (undefined: no magpie, as
// in OpenCode). replies answer the chat requests in turn, the last again;
// sent is each chat request's Cosy-Paid-Confirmed (null for none), asked
// every path but the listing and the chat, sets what was saved
async function chat(replies, on, plugin = QoderAuthPlugin) {
  const auth = { type: "oauth", access: "jt", refresh: "rt", expires: Date.now() + 3_600_000, accountId: "one@x", uid: "u1", machineId: "m1" }
  const asked = []
  const sent = []
  const read = []
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith("/model/list")) return json(LISTING)
    if (path.endsWith("/agent_chat_generation")) {
      sent.push(new Headers(init.headers).get("Cosy-Paid-Confirmed"))
      return replies[Math.min(sent.length, replies.length) - 1]()
    }
    asked.push(path)
    return new Response("unexpected", { status: 500 })
  }
  const sets = []
  const magpie = on === undefined ? undefined : { option: (provider, key) => (read.push([provider, key]), on) }
  const hooks = await plugin({ client: { auth: { set: async ({ body }) => sets.push(body) } }, ...(magpie ? { magpie } : {}) })
  const l = await hooks.auth.loader(async () => auth)
  return { fetch: l.fetch, sets, asked, sent, read }
}
const seen = async (res) => ({ status: res.status, signIn: res.headers.get("X-Magpie-Sign-In"), message: (await res.json()).error.message })

for (const code of ["145", "146", 146]) {
  test(`off: Qoder's ${code} is the 429 with its words after one request, with no confirmation sent`, async () => {
    for (const on of [false, undefined]) {
      const { fetch, sets, asked, sent } = await chat([refused(code), answered], on)
      const got = await seen(await fetch(API_CHAT, ASK))
      expect(got.status).toBe(429)
      expect(got.signIn).toBeNull()
      expect(got.message.startsWith(`usage limit reached: ${SAID} (Qoder ${code}: `)).toBe(true)
      expect(got.message).toContain('"Continue with Credits"')
      expect(sent).toEqual([null])
      expect(sets).toEqual([])
      expect(asked).toEqual([])
    }
  })

  test(`on: Qoder's ${code} sends the request once more with Cosy-Paid-Confirmed: true`, async () => {
    const { fetch, sets, asked, sent, read } = await chat([refused(code), answered], true)
    const res = await fetch(API_CHAT, ASK)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain("hello")
    expect(sent).toEqual([null, "true"])
    expect(read).toEqual([["qoder", "continue_with_credits"]])
    expect(sets).toEqual([])
    expect(asked).toEqual([])
  })
}

test("on: a second 146 after the confirmed request is the 429, with no third request", async () => {
  const { fetch, sent } = await chat([refused("146")], true)
  const got = await seen(await fetch(API_CHAT, ASK))
  expect(got).toEqual({ status: 429, signIn: null, message: `usage limit reached: ${SAID}` })
  expect(sent).toEqual([null, "true"])
})

test("on: a 146 in the stream is confirmed the same way", async () => {
  const inStream = () => new Response(line({ code: 146, message: SAID }, 403), { headers: { "Content-Type": "text/event-stream" } })
  const { fetch, sent } = await chat([inStream, answered], true)
  expect((await fetch(API_CHAT, ASK)).status).toBe(200)
  expect(sent).toEqual([null, "true"])
})

test("on: the next request starts without the confirmation", async () => {
  const replies = [refused("146"), answered, answered]
  const { fetch, sent } = await chat(replies, true)
  expect((await fetch(API_CHAT, ASK)).status).toBe(200)
  expect((await fetch(API_CHAT, ASK)).status).toBe(200)
  expect(sent).toEqual([null, "true", null])
})

// codes Qoder's client gives no Continue for, 147 (which has one but isn't
// a spent allowance), and the words with no code: never sent with the
// confirmation. 147 goes as any other refusal does (the sign-in renewed,
// which the fake refuses), so only what was sent is checked for it.
for (const [label, reply, status] of [
  ["110", refused("110"), 429],
  ["122", refused("122"), 429],
  ["147", refused("147", "Your exclusive pack for this model is running low.")],
  ["the words with no code", () => new Response(SAID, { status: 403, headers: { "Content-Type": "text/plain" } }), 429],
  ["the words with code 999", refused("999"), 429],
]) {
  test(`on: ${label} is never sent with the confirmation`, async () => {
    const { fetch, sent } = await chat([reply, answered], true)
    const res = await fetch(API_CHAT, ASK)
    if (status) expect(res.status).toBe(status)
    else expect(res.status).not.toBe(200)
    expect(sent).toEqual([null])
  })
}

test("on: a queued 10605 waits as before and sends no confirmation", async () => {
  const { budget, silent } = _internal.QUEUE
  _internal.QUEUE.budget = 0
  try {
    const queued = () => new Response(JSON.stringify({ code: "10605", message: "queued" }), { status: 403, headers: { "Content-Type": "application/json" } })
    const { fetch, sent } = await chat([queued], true)
    expect((await fetch(API_CHAT, ASK)).status).toBe(503)
    expect(sent.every((h) => h === null)).toBe(true)
  } finally {
    Object.assign(_internal.QUEUE, { budget, silent })
  }
})

test("the switch is declared off on Qoder and Qoder CN, with a confirmation, and not on QwenWork", async () => {
  const opts = async (p) => (await p({ client: { auth: { set: async () => {} } } })).auth.options
  for (const p of [QoderAuthPlugin, QoderCNAuthPlugin]) {
    const [o, ...rest] = await opts(p)
    expect(rest).toEqual([])
    expect(o).toMatchObject({ key: "continue_with_credits", label: "Continue with Credits", default: false })
    expect(o.confirm).toMatch(/Credits/)
    expect(o.labels.zh).toBeTruthy()
    expect(o.confirms.zh).toBeTruthy()
  }
  expect((await opts(QwenWorkAuthPlugin)).map(o => o.key)).toEqual(["task_center", "task_auto"])
})

test("failure marks 145 and 146 as a quota that asks to confirm, and nothing else", () => {
  const f = (body) => _internal.failure(403, JSON.stringify(body))
  expect(f({ code: 146, message: SAID })).toEqual({ status: 429, message: `usage limit reached: ${SAID}`, signIn: "", paidConfirm: "146" })
  expect(f({ code: "145", message: "Free usage limit reached" }).paidConfirm).toBe("145")
  for (const code of ["110", "147", "105", "10605", "999"]) expect(f({ code, message: SAID }).paidConfirm).toBeUndefined()
})
