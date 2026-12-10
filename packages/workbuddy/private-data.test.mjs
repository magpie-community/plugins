// plugins#2313: WorkBuddy's CLI (2.181.0, in WorkBuddy 5.12.3 and WorkBuddy
// AI 5.12.4) sets X-Private-Data on every model request (getCustomHeaders),
// "true" when the user's data is not to be used to optimize models, and
// takes it off a request to a custom model (applyPrivateDataHeaderPolicy,
// isCustomModelRequest: "custom:" and "custom-local:" ids). The plugin sends
// "true" wherever the client sends the header, and nothing where it doesn't:
// the model list, usage and speech go without it. Nothing leaves the
// machine.
import { afterEach, expect, test } from "bun:test"
import { WorkBuddyAIAuthPlugin, WorkBuddyAuthPlugin } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

function record(answer) {
  const sent = []
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers) })
    return answer(String(url))
  }
  return sent
}
const stream = () => new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
const oauth = { type: "oauth", access: "tok", uid: "u1", expires: Date.now() + 3600_000 }
const chat = (model) => JSON.stringify({ model, stream: true, messages: [{ role: "user", content: "hi" }] })

async function ask(plugin, url, body, { auth = oauth, headers = {} } = {}) {
  const sent = record(stream)
  const hooks = await plugin({ client: {} })
  const l = await hooks.auth.loader(async () => auth)
  const res = await l.fetch(url, { method: "POST", headers: new Headers(headers), body })
  expect(res.status).toBe(200)
  return sent.at(-1).headers
}

const builds = [
  ["workbuddy", WorkBuddyAuthPlugin, "https://copilot.tencent.com/v2/chat/completions"],
  ["workbuddy-ai", WorkBuddyAIAuthPlugin, "https://www.workbuddy.ai/v2/chat/completions"],
]

test("each build's chat says the user's data stays out of model training", async () => {
  for (const [site, plugin, url] of builds) {
    const h = await ask(plugin, url, chat("glm-5.3"))
    expect([site, h.get("x-private-data")]).toEqual([site, "true"])
    // whatever the agent put there, the value that keeps the data out goes
    const asked = await ask(plugin, url, chat("glm-5.3"), { headers: { "X-Private-Data": "false" } })
    expect([site, asked.get("x-private-data")]).toEqual([site, "true"])
    // a key's chat carries it too: the CLI sets it the same for a key
    const keyed = await ask(plugin, url, chat("glm-5.3"), { auth: { type: "api", key: "ck_0123456789abcdef" } })
    expect([site, keyed.get("x-private-data")]).toEqual([site, "true"])
  }
})

test("a Claude model on Messages carries it as a chat does", async () => {
  const body = JSON.stringify({ model: "claude-opus-5.5", stream: true, max_tokens: 100, messages: [{ role: "user", content: "hi" }] })
  const h = await ask(WorkBuddyAuthPlugin, "https://copilot.tencent.com/v1/messages", body)
  expect(h.get("x-private-data")).toBe("true")
})

test("a custom model's chat goes without it, as the client's does", async () => {
  for (const [site, plugin, url] of builds) {
    for (const model of ["custom:corp-llm|corp-llm", "custom-local:mine"]) {
      const h = await ask(plugin, url, chat(model), { headers: { "X-Private-Data": "false" } })
      expect([site, model, h.get("x-private-data")]).toEqual([site, model, null])
    }
  }
})

test("the model list goes without it", async () => {
  const sent = record(() =>
    Response.json({ code: 0, data: { agents: [{ name: "cli", models: ["glm-9"] }], models: [{ id: "glm-9", name: "GLM-9", maxInputTokens: 1000, maxOutputTokens: 100 }] } }),
  )
  const hooks = await WorkBuddyAuthPlugin({ client: {} })
  const provider = { id: "workbuddy", models: { builtin: { id: "builtin" } } }
  await hooks.provider.models(provider, { auth: { type: "api", key: "ck_0123456789abcdef" } })
  expect(sent.map((s) => s.url)).toEqual(["https://copilot.tencent.com/v3/config"])
  expect(sent[0].headers.get("x-private-data")).toBe(null)
})
