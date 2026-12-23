// A Trae CN 4011 can be one stuck conversation_id rather than a short rate
// limit: the same id is refused on every account while a fresh id answers on
// the same account (shuishuipingan/trae2api-hub#39, plugins#2836). On such a
// 4011 the plugin asks once more with a rotated conversation_id, and keeps
// using that id for the later turns of the chat.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, sse, signedIn } from "./fake.mjs"

let f
afterEach(() => f?.close())

const { SESSION } = _internal
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

async function ask(chat, { session = "", auth = signedIn(), hooks } = {}) {
  hooks ??= await TraeCNAuthPlugin({ client: {} })
  const out = { headers: {} }
  await hooks["chat.headers"]({ sessionID: session, model: { providerID: "trae-cn", id: "glm-5" }, provider: { info: { id: "trae-cn" } } }, out)
  const opts = await hooks.auth.loader(async () => auth)
  const res = await opts.fetch(opts.baseURL + "/chat/completions", {
    method: "POST",
    headers: new Headers(out.headers),
    body: JSON.stringify(chat),
  })
  return { res, sent: f.seen.filter((r) => r.path === "/api/agent/v3/llm_utils_chat") }
}

const chat = (t) => ({ model: "glm-5", stream: true, messages: [{ role: "user", content: t }] })
const refused = () => sse([["error", { code: 4011, message: "limited" }]])
const answered = () => sse([["output", { response: "ok" }], ["done", {}]])

test("a 4011 rotates the conversation_id and answers on the same account", async () => {
  f = fakeTrae()
  let n = 0
  f.route("POST /api/agent/v3/llm_utils_chat", () => (++n === 1 ? refused() : answered()))
  f.route("POST /api/agent/v3/create_agent_task", refused)
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const { res, sent } = await ask(chat("hello"), { session: "ses_rotate_1", hooks })
  expect(res.status).toBe(200)
  expect(sent).toHaveLength(2)
  expect(sent[0].json.session_id).toMatch(UUID)
  expect(sent[1].json.session_id).toMatch(UUID)
  expect(sent[1].json.session_id).not.toBe(sent[0].json.session_id)
  expect(sent[1].json.conversation_id).toBe(sent[1].json.session_id)
  // the account and its device stay the same; only the conversation id moves
  expect(sent[1].headers.get("x-device-id")).toBe(sent[0].headers.get("x-device-id"))
  expect(sent[1].headers.get(SESSION)).toBe(null)
  // later turns of the same chat keep the id that answered
  const again = await ask(chat("hello"), { session: "ses_rotate_1", hooks })
  expect(again.res.status).toBe(200)
  expect(again.sent.at(-1).json.session_id).toBe(sent[1].json.session_id)
})

test("two 4011s in a row stop with a 429 and no third ask", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", refused)
  f.route("POST /api/agent/v3/create_agent_task", refused)
  const { res, sent } = await ask(chat("hello"), { session: "ses_rotate_2" })
  expect(res.status).toBe(429)
  expect(sent).toHaveLength(2)
  expect(sent[1].json.session_id).not.toBe(sent[0].json.session_id)
})

test("a refusal that isn't 4011 doesn't rotate the conversation", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["error", { code: 4008, message: "quota exceeded" }]]))
  const { res, sent } = await ask(chat("hello"), { session: "ses_rotate_3" })
  expect(res.status).toBe(429)
  expect(sent).toHaveLength(1)
})
