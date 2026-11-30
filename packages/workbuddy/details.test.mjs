// A WorkBuddy error keeps what WorkBuddy said of it (plugins#1697,
// aEgoist): a 400 11133 "Invalid request parameters" reached the agent as
// those three words, its code and its request id, since magpie reads only
// msg of WorkBuddy's envelope, and whatever its extError said was lost.
//
// No 11133 body is on record whole. REJECTED is the reporter's literal msg,
// code and request id, in the envelope WorkBuddy sent on 2026-10-14 for
// 11153 (AFTER_TOOLS, word for word from aftertools.test.mjs), with the
// detail plugins#122 read from a real 11133, "the request parameters were
// rejected by the model provider", in its extError.
import { expect, test } from "bun:test"
import { WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin, _internal } from "./index.mjs"
import { unz } from "./testdata/unz.mjs"

const { explained, saidOf, SAID_MAX } = _internal

const extError = (more = {}) => ({
  code: "400001",
  message: "the request parameters were rejected by the model provider",
  param: "",
  type: "invalid_request_error",
  StatusCode: 400,
  Request: null,
  Response: null,
  ...more,
})
const REJECTED = JSON.stringify({ code: 11133, msg: "Invalid request parameters", requestId: "c80aae1d690abd7a4ea25ed6125b1aa8", extError: extError() })

const AFTER_TOOLS = JSON.stringify({
  code: 11153,
  msg: "the conversation must end with a user message",
  requestId: "555fb7db0fb1ef01abc76992cbfcad0e",
  extError: { code: "400001", message: "the conversation must end with a user message", param: "", type: "invalid_request_error", StatusCode: 400, Request: null, Response: null },
  displayMsg: { en: "This conversation must end with a user message. Please add your input and retry." },
})

// the body www.workbuddy.ai and copilot.tencent.com sent for 11128 on
// 2026-10-21 (systemasuser.test.mjs), its displayTips left out
const REFUSAL = JSON.stringify({
  code: 11128,
  msg: "Illegal API invocation from an unapproved channel",
  requestId: "77e85b2840d5e111705b54090bc89318",
  displayMsg: { en: "Request blocked. Please send it again", zh: "请求被拦截，请重新发送", "zh-hant": "請求已被攔截，請重新傳送" },
  actions: ["EDIT_INPUT", "SUBMIT_FEEDBACK"],
})

async function withService(Plugin, url, answer, fn) {
  const realFetch = globalThis.fetch
  const sent = []
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(unz(init.body)))
    return new Response(answer, { status: 400, headers: { "content-type": "application/json; charset=utf-8", "x-request-id": "edge-1" } })
  }
  try {
    const hooks = await Plugin({ client: {} })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "access", uid: "uid", expires: Date.now() + 3600_000 }))
    const res = await loader.fetch(url, { method: "POST", body: JSON.stringify({ model: "hy4flash-free", stream: true, messages: [{ role: "user", content: "hi" }] }) })
    await fn(res, sent)
  } finally {
    globalThis.fetch = realFetch
  }
}

for (const [name, Plugin, url] of [
  ["WorkBuddy", WorkBuddyAuthPlugin, "https://copilot.tencent.com/v2/chat/completions"],
  ["WorkBuddy AI", WorkBuddyAIAuthPlugin, "https://www.workbuddy.ai/v2/chat/completions"],
]) {
  test(`${name}: a 400 11133 says what its extError said, with its code and request id as they came`, async () => {
    await withService(Plugin, url, REJECTED, async (res, sent) => {
      expect(res.status).toBe(400)
      // asked once: the plugin knows no cure for it, and tries none
      expect(sent.length).toBe(1)
      expect(res.headers.get("x-request-id")).toBe("edge-1")
      const body = await res.json()
      expect(body.msg).toBe("Invalid request parameters: the request parameters were rejected by the model provider (model provider's code 400001)")
      // the rest of the envelope as WorkBuddy sent it, for magpie to read
      // the code and request id from
      const { msg: _, ...rest } = body
      const { msg: __, ...came } = JSON.parse(REJECTED)
      expect(rest).toEqual(came)
      expect(Object.keys(body)).toEqual(Object.keys(JSON.parse(REJECTED)))
    })
  })
}

test("the param extError names goes with it", () => {
  const v = { code: 11133, msg: "Invalid request parameters", requestId: "r", extError: extError({ param: "tools[2].function.parameters" }) }
  expect(saidOf(v)).toBe(
    "Invalid request parameters: the request parameters were rejected by the model provider (param tools[2].function.parameters, model provider's code 400001)",
  )
  // a param alone, with a message msg already says
  const alone = { ...v, extError: extError({ message: "Invalid request parameters", param: "messages[4].tool_calls[0].id" }) }
  expect(saidOf(alone)).toBe("Invalid request parameters (param messages[4].tool_calls[0].id, model provider's code 400001)")
})

test("a body whose extError adds nothing goes byte for byte as it came", async () => {
  for (const [body, status] of [
    [AFTER_TOOLS, 400],
    [JSON.stringify({ code: 11133, msg: "Invalid request parameters", requestId: "r" }), 400],
    [JSON.stringify({ code: 11133, msg: "Invalid request parameters", requestId: "r", extError: extError({ message: "", param: null }) }), 400],
    ['{"error":{"message":"upstream timeout","code":"x"}}', 504],
    ["not json", 400],
  ]) {
    const res = await explained(new Response(body, { status }))
    expect(res.status).toBe(status)
    expect(await res.text()).toBe(body)
  }
})

test("nothing is said that WorkBuddy didn't say: no cause is guessed for 11133", async () => {
  const res = await explained(new Response(REJECTED, { status: 400 }))
  const { msg } = await res.json()
  expect(msg).not.toMatch(/schema|tool|image|context|too long|session|model state|switch/i)
  // and the plugin's advice separator isn't in WorkBuddy's words, which
  // magpie tells from a plugin's advice by the first " — "
  expect(msg).not.toContain(" — ")
})

test("a long extError message is cut, and its Request and Response never go", () => {
  const long = "x".repeat(SAID_MAX + 50)
  const v = { code: 11133, msg: "Invalid request parameters", extError: extError({ message: long, Request: { body: "secret prompt" }, Response: { body: "r" } }) }
  const said = saidOf(v)
  expect(said).toBe(`Invalid request parameters: ${"x".repeat(SAID_MAX)}… (model provider's code 400001)`)
  expect(said).not.toContain("secret")
})

test("an error explained with a hint keeps the request id WorkBuddy gave it", async () => {
  const refused = await (await explained(new Response(REFUSAL, { status: 400 }))).json()
  expect(refused.error.request_id).toBe("77e85b2840d5e111705b54090bc89318")
  expect(refused.error.message.startsWith("Illegal API invocation from an unapproved channel — ")).toBe(true)
  // 14018 in its nested shape (refused.test.mjs)
  const spent = await (
    await explained(new Response(JSON.stringify({ error: { data: { code: 14018, msg: "Credits exhausted.", requestId: "test-req" } } }), { status: 429 }))
  ).json()
  expect(spent.error.request_id).toBe("test-req")
  expect(spent.error.code).toBe(14018)
  // none given, none made up
  const none = await (await explained(new Response(JSON.stringify({ error: { message: "Illegal API invocation from an unapproved channel" } }), { status: 403 }))).json()
  expect("request_id" in none.error).toBe(false)
})
