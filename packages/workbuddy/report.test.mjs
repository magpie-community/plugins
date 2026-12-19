// WorkBuddy AI's client reports each chat on /v2/report (plugins#691); the
// plugin sends the same reports for the user's own chats, once the reply
// has been read to its end. Nothing leaves the machine.
import { afterEach, expect, test } from "bun:test"
import { WorkBuddyAIAuthPlugin, WorkBuddyAuthPlugin, _internal } from "./index.mjs"

const { replyFacts, stepOf } = _internal
const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const SSE_STOP = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":8,"total_tokens":128,"prompt_tokens_details":{"cached_tokens":100}}}\n\ndata: [DONE]\n\n'
const SSE_TOOLS = 'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}\n\ndata: [DONE]\n\n'

// Each chat signs in as a user of its own, and its fake keeps only that
// user's reports: a report another chat sends late (its body read after
// its test moved on) goes through whichever fetch is in place then, and
// must not be taken for this chat's (plugins#1594).
let chats = 0
async function chatThrough(plugin, body, reply, { read = true, status = 200, source } = {}) {
  const uid = `u${++chats}`
  const sent = []
  const reports = []
  let done
  const all = new Promise((r) => (done = r))
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith("/v2/report")) {
      if (new Headers(init.headers).get("x-user-id") !== uid) return Response.json({ code: 0, msg: "OK" })
      reports.push({ url: u, headers: new Headers(init.headers), body: JSON.parse(init.body) })
      if (reports.length === 3 || reports.some((r) => r.body.some((e) => e.eventCode === "chat_response_complete")) || (reports.length === 2 && !reports[1].body.some((e) => e.eventCode === "chat_request_response"))) done()
      return Response.json({ code: 0, msg: "OK" })
    }
    sent.push(u)
    return new Response(reply, { status, headers: { "content-type": "text/event-stream" } })
  }
  const hooks = await plugin({ client: {} })
  const auth = source === "key" ? { type: "api", key: "sk-test" } : { type: "oauth", access: "tok", uid, name: "小明", expires: Date.now() + 3600_000 }
  const l = await hooks.auth.loader(async () => auth)
  const res = await l.fetch("https://www.workbuddy.ai/v2/chat/completions", { method: "POST", headers: new Headers(), body: JSON.stringify(body) })
  if (read) await res.text()
  await Promise.race([all, new Promise((r) => setTimeout(r, 300))])
  return { res, sent, reports, uid }
}

const send = { model: "glm-5.3", stream: true, messages: [{ role: "system", content: "s" }, { role: "user", content: "你好呀" }] }
const call = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] }

test("a user's send answered to its end is reported as the client reports it", async () => {
  const { reports, uid } = await chatThrough(WorkBuddyAIAuthPlugin, send, SSE_STOP)
  expect(reports.map((r) => r.body.map((e) => e.eventCode))).toEqual([
    ["chat_message_send"],
    ["chat_request_send", "chat_message_response", "chat_message_status", "chat_request_response"],
    ["agent_task_completed", "chat_response_complete"],
  ])
  const [first, second] = reports
  expect(first.url).toBe("https://www.workbuddy.ai/v2/report")
  expect(first.headers.get("authorization")).toBe("Bearer tok")
  expect(first.headers.get("x-user-id")).toBe(uid)
  expect(first.headers.get("x-product")).toBe("SaaS")
  const msg = first.body[0]
  // the common fields are the 5.12.5 desktop's CLI's (plugins#2732): the
  // desktop it runs in, and its build's commit and date for this platform
  expect(first.headers.get("user-agent")).toBe("WorkBuddy/5.12.5 workbuddy-ai/5.12.5 CLI/2.181.0")
  expect([msg.ideName, msg.ideType, msg.ideVersion, msg.extName, msg.extVersion, msg.product]).toEqual(["WorkBuddy", "WorkBuddy", "5.12.5", "workbuddy-desktop", "5.12.5", "SaaS"])
  expect(msg.commit).toBe("fa32a818e8923b79bf4e17240ef9391f9ed128cb")
  const date = process.platform === "darwin" ? (process.arch === "x64" ? 1797266337550 : 1797266313020) : 1797266420316
  expect(msg.releaseDate).toBe(date)
  expect(msg.userId).toBe(uid)
  expect(msg.username).toBe("小明")
  expect(msg.machineId).toMatch(/^[0-9a-f]{64}$/)
  // whole GiB, as WorkBuddy's own OSEventProcessor sends it, never bytes (plugins#2776)
  expect(msg.memorySize).toBe(Math.round(require("node:os").totalmem() / 1024 / 1024 / 1024))
  expect(msg.memorySize).toBeLessThan(1 << 20)
  expect(msg.conversationId).toMatch(/^[0-9a-f]{32}$/)
  const req = second.body[0]
  expect(req.inputLength).toBe(3)
  expect(req.requestModelId).toBe("glm-5.3")
  const resp = second.body[1]
  expect([resp.inputToken, resp.outputToken, resp.totalToken, resp.cachedTokens]).toEqual([120, 8, 128, 100])
  expect(resp.finishReason).toBe("stop")
  // one conversation, one turn across every event
  const all = reports.flatMap((r) => r.body)
  expect(new Set(all.filter((e) => e.conversationId).map((e) => e.conversationId)).size).toBe(1)
})

test("a step that ends in tool calls reports its message only", async () => {
  const { reports } = await chatThrough(WorkBuddyAIAuthPlugin, { ...send, messages: [...send.messages, call, { role: "tool", tool_call_id: "c1", content: "x" }] }, SSE_TOOLS)
  expect(reports.map((r) => r.body.map((e) => e.eventCode))).toEqual([["chat_message_send"], ["chat_message_response", "chat_message_status"]])
})

test("nothing is reported for a reply not read to its end, a refusal, the China build or a key", async () => {
  expect((await chatThrough(WorkBuddyAIAuthPlugin, send, SSE_STOP, { read: false })).reports).toEqual([])
  expect((await chatThrough(WorkBuddyAIAuthPlugin, send, '{"error":{"message":"no"}}', { status: 400 })).reports).toEqual([])
  expect((await chatThrough(WorkBuddyAuthPlugin, send, SSE_STOP)).reports).toEqual([])
  expect((await chatThrough(WorkBuddyAIAuthPlugin, send, SSE_STOP, { source: "key" })).reports).toEqual([])
})

test("the reply passes through unchanged", async () => {
  const { res } = await chatThrough(WorkBuddyAIAuthPlugin, send, SSE_STOP, { read: false })
  expect(await res.text()).toBe(SSE_STOP)
})

test("replyFacts reads the last usage and finish reason; stepOf counts the turn's steps", () => {
  expect(replyFacts('{"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}')).toEqual({ finish: "stop", input: 3, output: 2, total: 5, cached: 0 })
  expect(replyFacts("")).toEqual({ finish: "", input: 0, output: 0, total: 0, cached: 0 })
  // plugins#2776: the cache read is the first positive count of the fields
  // WorkBuddy's own getCacheReadTokens reads, in its order
  const cachedOf = (usage) => replyFacts(`{"usage":${JSON.stringify(usage)}}`).cached
  expect(cachedOf({ cache_read_input_tokens: 40 })).toBe(40)
  expect(cachedOf({ cacheReadInputTokens: 41 })).toBe(41)
  expect(cachedOf({ prompt_tokens_details: { cached_tokens: 42 } })).toBe(42)
  expect(cachedOf({ prompt_cache_hit_tokens: 43 })).toBe(43)
  expect(cachedOf({ cache_read_input_tokens: 0, prompt_cache_hit_tokens: 44 })).toBe(44)
  expect(cachedOf({ cache_read_input_tokens: 45, prompt_tokens_details: { cached_tokens: 9 } })).toBe(45)
  const s = stepOf({ model: "m", messages: [{ role: "user", content: "ab" }, call, { role: "tool", content: "x" }, call, { role: "tool", content: "y" }] })
  expect(s).toMatchObject({ model: "m", input: 2, userSend: false, step: 3, toolCalls: 2 })
  expect(stepOf(send).userSend).toBe(true)
})
