import { test, expect, afterEach } from "bun:test"
import http from "node:http"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _internal as I } from "./index.mjs"
import { BASE, KNOWN, tableOf } from "./aistudio.mjs"
import { creditHooks, nextAttempt, retryAt } from "./credits.mjs"

const servers = []
const dirs = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))))
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

// A Google API for the tests: the models list and the OpenAI-compatible
// chat endpoint are served over HTTP, so the plugin's own client,
// serialization and error mapping run against the wire format Google
// documents, not against a mock of the plugin's functions.
function google({ key = "test-key", models, chat } = {}) {
  const seen = []
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body })
      if (req.url.startsWith("/v1beta/models")) {
        if (req.headers["x-goog-api-key"] !== key) {
          res.writeHead(403, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { code: 403, message: "API key not valid" } }))
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify(models ?? { models: [] }))
        return
      }
      if (req.url === "/v1beta/openai/chat/completions" && req.method === "POST") {
        if (req.headers.authorization !== `Bearer ${key}`) {
          res.writeHead(401, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { message: "API key not valid", type: "invalid_request_error" } }))
          return
        }
        if (chat) return chat(res, JSON.parse(body))
        res.writeHead(200, { "content-type": "text/event-stream" })
        res.end(
          'data: {"id":"c1","object":"chat.completion.chunk","model":"gemini-4-carbon","choices":[{"index":0,"delta":{"role":"assistant","content":"package main"},"finish_reason":null}]}\n\n' +
            'data: {"id":"c1","object":"chat.completion.chunk","model":"gemini-4-carbon","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
            "data: [DONE]\n\n",
        )
        return
      }
      res.writeHead(404).end()
    })
  })
  servers.push(server)
  const listening = new Promise((r) => server.listen(0, "127.0.0.1", r))
  return listening.then(() => ({
    seen,
    api: `http://127.0.0.1:${server.address().port}/v1beta`,
    close: () => new Promise((r) => server.close(r)),
  }))
}

async function plugin(g) {
  const p = I.createAistudioPlugin({ api: g.api })
  const l = await p.auth.loader(async () => ({ type: "api", key: "test-key" }))
  const ask = (body) => l.fetch(BASE + "/chat/completions", { method: "POST", body: JSON.stringify(body) })
  return { p, ask }
}

test("an AI Studio key's chat is answered by Google's OpenAI-compatible endpoint and streamed back", async () => {
  const g = await google()
  const { ask } = await plugin(g)
  const res = await ask({ model: "ai-studio/gemini-4-carbon", stream: true, messages: [{ role: "user", content: "write main.go" }] })
  expect(res.headers.get("content-type")).toBe("text/event-stream")
  const text = await res.text()
  expect(text).toContain('"content":"package main"')
  expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true)
  const sent = g.seen.find((r) => r.url === "/v1beta/openai/chat/completions")
  expect(sent.headers.authorization).toBe("Bearer test-key")
  expect(JSON.parse(sent.body).model).toBe("gemini-4-carbon")
})

test("the model list is the account's own, without the models a chat provider can't serve", async () => {
  const g = await google({
    models: {
      models: [
        { name: "models/gemini-4-carbon", displayName: "Gemini 4 Carbon", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-4-neon", displayName: "Gemini 4 Neon", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-embedding-2", displayName: "Gemini Embedding 2", supportedGenerationMethods: ["embedContent"] },
        { name: "models/gemini-4-live", displayName: "Gemini 4 Live", supportedGenerationMethods: ["bidiGenerateContent"] },
      ],
    },
  })
  const { p } = await plugin(g)
  const list = await p.provider.models({}, { auth: { type: "api", key: "test-key" } })
  expect(Object.keys(list).sort()).toEqual(["gemini-4-carbon", "gemini-4-neon"])
  expect(list["gemini-4-carbon"].name).toBe("Gemini 4 Carbon")
  expect(list[Symbol.for("magpie.fellBack")]).toBeUndefined()
})

test("a list that can't be read falls back to the documented models and says why", async () => {
  const g = await google({ key: "another-key" })
  const { p } = await plugin(g)
  const list = await p.provider.models({}, { auth: { type: "api", key: "test-key" } })
  expect(Object.keys(list).filter((k) => typeof k === "string")).toEqual(Object.keys(KNOWN))
  expect(list[Symbol.for("magpie.fellBack")]).toBe(true)
  expect(String(list[Symbol.for("magpie.fellBackWhy")])).toContain("403")
})

test("without an API key the chat is refused before anything is sent", async () => {
  const g = await google()
  const p = I.createAistudioPlugin({ api: g.api })
  const l = await p.auth.loader(async () => ({ type: "api", key: "" }))
  const res = await l.fetch(BASE + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-4-carbon", messages: [] }) })
  expect(res.status).toBe(401)
  expect(g.seen.length).toBe(0)
})

test("tableOf keeps text models and drops the API's other model families", () => {
  const t = tableOf([
    { name: "models/gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-3.8-flash-tts", displayName: "TTS", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-nano-banana-3", displayName: "Nano Banana 3", supportedGenerationMethods: ["generateContent"] },
  ])
  expect(Object.keys(t)).toEqual(["gemini-4-hydrogen"])
})

test("the first look of the day claims, and the next looks wait out the random hours", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gemini-credits-"))
  dirs.push(dir)
  let clock = 1_790_000_000_000
  const calls = []
  const p = I.createPlugin({
    client: {},
    credits: {
      claimImpl: async () => (calls.push(Date.now()), { outcome: "claimed", message: "已领取本月的 Gemini API 抵扣金。" }),
      path: join(dir, "credits.json"),
      now: () => clock,
      random: () => 0.5,
    },
  })
  const auth = { access: JSON.stringify({ cookies: { __Secure_1PSID: "x" } }), refresh: "/profiles/a", accountId: "a@example.com" }
  const first = await p.auth.checkin(async () => auth)
  expect(first.outcome).toBe("claimed")
  expect(calls.length).toBe(1)

  clock += 60 * 60 * 1000
  const second = await p.auth.checkin(async () => auth)
  expect(second.outcome).toBe("inactive")
  expect(second.message).toContain("下次自动领取")
  expect(calls.length).toBe(1)

  // 24 hours plus half of the 0-6 hour spread
  clock += 26 * 60 * 60 * 1000
  const third = await p.auth.checkin(async () => auth)
  expect(third.outcome).toBe("claimed")
  expect(calls.length).toBe(2)
})

test("the random spread is hours, not days", () => {
  const now = 1_790_000_000_000
  expect(nextAttempt(now, () => 0)).toBe(now + 24 * 60 * 60 * 1000)
  const top = nextAttempt(now, () => 0.999999)
  expect(top - now).toBeGreaterThan(29 * 60 * 60 * 1000)
  expect(top - now).toBeLessThan(30 * 60 * 60 * 1000)
})

test("a visitor has no subscription credits to claim", async () => {
  const p = I.createPlugin({ client: {} })
  const r = await p.auth.checkin(async () => ({ access: "anonymous", refresh: "" }))
  expect(r.outcome).toBe("inactive")
  expect(r.message).toContain("Google 账号")
})

test("a claim window that landed on Google's sign-in asks for a new sign-in instead of claiming", async () => {
  const { pageState } = await import("./credits.mjs")
  expect(pageState({ host: "accounts.google.com", text: "Sign in to continue to AI Studio", label: null }).state).toBe("signin")
  expect(pageState({ host: "aistudio.google.com", text: "Claim monthly credits", label: "Redeem" }).action).toBe("click")
})

test("a failed look waits hours before starting another browser", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gemini-credits-"))
  dirs.push(dir)
  let clock = 1_790_000_000_000
  let calls = 0
  const p = I.createPlugin({
    client: {},
    credits: {
      claimImpl: async () => (calls++, { outcome: "failed", message: "Google 账号登录已失效。" }),
      path: join(dir, "credits.json"),
      now: () => clock,
      random: () => 0.5,
    },
  })
  const auth = { access: JSON.stringify({ cookies: { __Secure_1PSID: "x" } }), refresh: "/profiles/a", accountId: "a@example.com" }
  const first = await p.auth.checkin(async () => auth)
  expect(first.outcome).toBe("failed")
  expect(first.message).toContain("下次重试")
  expect(calls).toBe(1)

  clock += 60 * 60 * 1000
  const second = await p.auth.checkin(async () => auth)
  expect(second.outcome).toBe("inactive")
  expect(calls).toBe(1)

  // six hours plus half of the 0-6 hour spread
  clock += 8 * 60 * 60 * 1000
  await p.auth.checkin(async () => auth)
  expect(calls).toBe(2)
})

test("the claim opens the browser the sign-in used, not the first one installed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gemini-credits-"))
  dirs.push(dir)
  let seen
  const p = I.createPlugin({
    client: {},
    credits: {
      claimImpl: async (_profile, opts) => (seen = opts, { outcome: "inactive", message: "没有待领取的抵扣金。" }),
      path: join(dir, "credits.json"),
      now: () => 1_790_000_000_000,
      random: () => 0,
    },
  })
  const auth = {
    access: JSON.stringify({ cookies: { __Secure_1PSID: "x" } }),
    refresh: "/profiles/a",
    accountId: "a@example.com",
    metadata: { browser: "/usr/bin/microsoft-edge" },
  }
  await p.auth.checkin(async () => auth)
  expect(seen.browser).toBe("/usr/bin/microsoft-edge")
})

test("a failed look waits six hours plus the spread, not thirty minutes", () => {
  const now = 1_790_000_000_000
  expect(retryAt(now, () => 0)).toBe(now + 6 * 60 * 60 * 1000)
  expect(retryAt(now, () => 0.5)).toBe(now + 9 * 60 * 60 * 1000)
})
