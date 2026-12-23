import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import * as opencodeModule from "../opencode.mjs"
import * as pluginModule from "../index.mjs"
import { extractSakanaCookie } from "../src/auth.mjs"
import { PROVIDER_ID, isThinkingModel, resolveModelId, toUpstreamModelId } from "../src/constants.mjs"
import { deleteConversation } from "../src/sakana-client.mjs"
import { SakanaStreamParser, ThinkTagParser } from "../src/stream-parser.mjs"
import { StreamingToolParser } from "../src/tool-parser.mjs"

function startFakeSakanaServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r)),
      })
    })
  })
}

async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  return Buffer.concat(chunks).toString("utf8")
}

test("1. Export contract: index.mjs and opencode.mjs export ONLY plugin functions", () => {
  for (const mod of [pluginModule, opencodeModule]) {
    const keys = Object.keys(mod)
    assert.deepEqual(keys, ["SakanaBridgePlugin"])
    for (const k of keys) {
      assert.equal(typeof mod[k], "function")
    }
  }
})

test("2. Provider ID consistency, model signatures, and option key regex", async () => {
  const hooks = await pluginModule.SakanaBridgePlugin()
  const cfg = {}
  await hooks.config(cfg)

  assert.deepEqual(Object.keys(cfg.provider), [PROVIDER_ID])
  assert.equal(hooks.provider.id, PROVIDER_ID)
  assert.equal(hooks.auth.provider, PROVIDER_ID)

  assert.ok(Array.isArray(hooks.auth.options) && hooks.auth.options.length >= 3)
  for (const opt of hooks.auth.options) {
    assert.match(opt.key, /^[a-z0-9_-]{1,40}$/)
  }

  const modelsA = await hooks.provider.models(cfg.provider[PROVIDER_ID], { auth: {} })
  const modelsB = await hooks.provider.models(async () => ({}))
  assert.ok(modelsA["fugu-max"])
  assert.ok(modelsA["namazu-v6.3"])
  assert.ok(modelsA["namazu-v6.3-no-thinking"])
  assert.deepEqual(Object.keys(modelsA), Object.keys(modelsB))

  assert.equal(resolveModelId("sakana/fugu-max"), "fugu-max")
  assert.equal(toUpstreamModelId("sakana/fugu"), "fugu-max")
  assert.equal(toUpstreamModelId("sakana/namazu-v6.3"), "sakana-namazu")
  assert.equal(isThinkingModel("fugu-max"), false)
  assert.equal(isThinkingModel("namazu-v6.3"), true)
  assert.equal(isThinkingModel("namazu-v6.3-no-thinking"), false)
})

test("3. Cookie extraction supports UUID, Cookie header, and browser JSON export", () => {
  const uuid = "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
  assert.equal(extractSakanaCookie(uuid), uuid)
  assert.equal(extractSakanaCookie(`foo=1; sakana-chat=${uuid}; Path=/; Secure`), uuid)
  assert.equal(
    extractSakanaCookie(JSON.stringify([{ name: "other", value: "x" }, { name: "sakana-chat", value: uuid }])),
    uuid,
  )
  assert.equal(extractSakanaCookie("   "), "")
  assert.equal(extractSakanaCookie("not a valid cookie with spaces"), "")
})

test("4. Manual sign-in reports non-empty error on bad/anonymous/401 cookies and succeeds on valid user", async () => {
  const validCookie = "11111111-2222-3333-4444-555555555555"
  const anonCookie = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"

  const fake = await startFakeSakanaServer((req, res) => {
    const cookie = req.headers.cookie || ""
    if (req.url === "/api/user") {
      if (cookie.includes(validCookie)) {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ id: "u1", email: "alice@example.com", isAnonymous: false }))
        return
      }
      if (cookie.includes(anonCookie)) {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ id: "anon", isAnonymous: true }))
        return
      }
      res.writeHead(401, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ errorCode: "AUTH-LOGIN-001" }))
      return
    }
    res.writeHead(404)
    res.end()
  })

  try {
    const hooks = await pluginModule.SakanaBridgePlugin({}, { baseUrl: fake.baseUrl })
    const flow = await hooks.auth.methods[0].authorize()

    const emptyRes = await flow.callback("")
    assert.equal(emptyRes.type, "failed")
    assert.ok(emptyRes.error && emptyRes.error.length > 0)

    const anonRes = await flow.callback(anonCookie)
    assert.equal(anonRes.type, "failed")
    assert.match(anonRes.error, /匿名/)

    const badRes = await flow.callback("99999999-9999-9999-9999-999999999999")
    assert.equal(badRes.type, "failed")
    assert.ok(badRes.error && !badRes.error.includes("99999999-9999-9999-9999-999999999999"))

    const okRes = await flow.callback(`sakana-chat=${validCookie}; Path=/`)
    assert.equal(okRes.type, "success")
    assert.equal(okRes.access, validCookie)
    assert.equal(okRes.accountId, "alice@example.com")
  } finally {
    await fake.close()
  }
})

test("5. Credential isolation: ignores fake plugin-auth.json and isolates per-account usage cache", async () => {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "sakana-iso-"))
  fs.mkdirSync(path.join(tempHome, ".config", "magpie"), { recursive: true })
  fs.writeFileSync(
    path.join(tempHome, ".config", "magpie", "plugin-auth.json"),
    JSON.stringify({ sakana: { access: "00000000-0000-0000-0000-000000000000" } }),
  )

  const cookieA = "11111111-1111-1111-1111-111111111111"
  const cookieB = "22222222-2222-2222-2222-222222222222"

  const fake = await startFakeSakanaServer((req, res) => {
    const cookie = req.headers.cookie || ""
    res.writeHead(200, { "Content-Type": "application/json" })
    if (cookie.includes(cookieA)) {
      res.end(JSON.stringify({ id: "uA", email: "a@sakana.test", isAnonymous: false }))
    } else if (cookie.includes(cookieB)) {
      res.end(JSON.stringify({ id: "uB", email: "b@sakana.test", isAnonymous: false }))
    } else {
      res.writeHead(401)
      res.end("{}")
    }
  })

  const origHome = process.env.HOME
  process.env.HOME = tempHome
  try {
    const hooks = await pluginModule.SakanaBridgePlugin({}, { baseUrl: fake.baseUrl })
    const unauth = await hooks.auth.loader(async () => ({}))
    assert.deepEqual(unauth, {})

    const usageA = await hooks.auth.usage(async () => ({ type: "oauth", access: cookieA }))
    const usageB = await hooks.auth.usage(async () => ({ type: "oauth", access: cookieB }))
    assert.equal(usageA.user, "a@sakana.test")
    assert.equal(usageB.user, "b@sakana.test")
  } finally {
    process.env.HOME = origHome
    fs.rmSync(tempHome, { recursive: true, force: true })
    await fake.close()
  }
})

test("6. NDJSON null-padding stripping & ThinkTagParser split-tag boundaries", () => {
  const nd = new SakanaStreamParser()
  const evts = nd.parse(
    '{"type":"stream","token":"He\\u0000\\u0000\\u0000"}\n{"type":"reasoning","subtype":"stream","token":"th\\u0000\\u0000"}\n',
  )
  assert.equal(evts[0].token, "He")
  assert.equal(evts[1].kind, "reasoningToken")
  assert.equal(evts[1].token, "th")

  const tp = new ThinkTagParser()
  const chunks = ["Pre ", "<th", "ink>", "deep ", "thought", "</thi", "nk>", " Answer"]
  let content = ""
  let reasoning = ""
  for (const c of chunks) {
    const out = tp.feed(c)
    content += out.content
    reasoning += out.reasoning
  }
  const tail = tp.flush()
  content += tail.content
  reasoning += tail.reasoning

  assert.equal(reasoning, "deep thought")
  assert.equal(content, "Pre  Answer")
})

test("7. StreamingToolParser: split opening tag, plain a < b flush, JSON & Hermes XML formats", () => {
  const parser = new StreamingToolParser([])

  const plain = parser.feed("Check if a < b in math.")
  assert.equal(plain.text, "Check if a < b in math.")
  assert.equal(plain.toolCalls.length, 0)

  const parts = [
    "<to",
    "ol_ca",
    'll id="call_42" ',
    'name="get_weather">',
    '{"name":"get_weather","arguments":{"city":"Tokyo"}}',
    "</tool_",
    "call>",
  ]
  let leaked = ""
  const calls = []
  for (const p of parts) {
    const out = parser.feed(p)
    leaked += out.text
    calls.push(...out.toolCalls)
  }
  const fl = parser.flush()
  leaked += fl.text
  calls.push(...fl.toolCalls)

  assert.equal(leaked, "")
  assert.equal(calls.length, 1)
  assert.equal(calls[0].id, "call_42")
  assert.equal(calls[0].name, "get_weather")
  assert.deepEqual(calls[0].arguments, { city: "Tokyo" })

  const xmlParser = new StreamingToolParser([])
  const xmlOut = xmlParser.feed(
    '<tool_call name="read_file"><parameter name="path">/tmp/a.txt</parameter><parameter name="lines">10</parameter></tool_call>',
  )
  assert.equal(xmlOut.toolCalls.length, 1)
  assert.equal(xmlOut.toolCalls[0].name, "read_file")
  assert.deepEqual(xmlOut.toolCalls[0].arguments, { path: "/tmp/a.txt", lines: 10 })
})

test("8. Fake upstream E2E: stream & non-stream, dynamic option toggle, tool round-trip, auto-cleanup, and immediate error HTTP mapping", async () => {
  const cookie = "33333333-4444-5555-6666-777777777777"
  const captured = { creates: [], sends: [], deletes: [] }
  let mode = "normal"

  const fake = await startFakeSakanaServer(async (req, res) => {
    const body = await readBody(req)
    if (req.method === "POST" && req.url === "/api/conversation") {
      captured.creates.push(JSON.parse(body))
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ conversationId: "conv-1", systemMessageId: "sys-1" }))
      return
    }
    if (req.method === "POST" && req.url === "/api/conversation/conv-1") {
      captured.sends.push(body)
      res.writeHead(200, { "Content-Type": "application/x-ndjson" })
      if (mode === "immediate_error") {
        res.end('{"type":"status","status":"error","statusCode":503,"message":"model overloaded"}\n')
        return
      }
      if (mode === "tool_call") {
        res.write('{"type":"status","status":"started"}\n')
        res.write('{"type":"stream","token":"<tool_call>\\n"}\n')
        res.write('{"type":"stream","token":"{\\"name\\":\\"get_weather\\",\\"arguments\\":{\\"city\\":\\"Osaka\\"}}"}\n')
        res.write('{"type":"stream","token":"\\n</tool_call>"}\n')
        res.end()
        return
      }
      res.write('{"type":"status","status":"started"}\n')
      res.write('{"type":"reasoning","subtype":"stream","token":"plan\\u0000\\u0000"}\n')
      res.write('{"type":"stream","token":"Hello \\u0000\\u0000"}\n')
      res.write('{"type":"stream","token":"Sakana!"}\n')
      res.write('{"type":"finalAnswer","text":"Hello Sakana!","interrupted":false}\n')
      res.end()
      return
    }
    if (req.method === "DELETE" && req.url === "/api/v2/conversations/conv-1") {
      captured.deletes.push(req.url)
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end("{}")
      return
    }
    res.writeHead(404)
    res.end()
  })

  try {
    const optionState = { tool_bridge: true, web_search: false, auto_cleanup: true }
    const hooks = await pluginModule.SakanaBridgePlugin(
      { magpie: { option: (_pid, key) => optionState[key] } },
      { baseUrl: fake.baseUrl },
    )
    const loaded = await hooks.auth.loader(async () => ({ type: "oauth", access: cookie }))

    const nonStreamRes = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "fugu-max", messages: [{ role: "user", content: "hi" }], stream: false }),
    })
    assert.equal(nonStreamRes.status, 200)
    const nonStreamJson = await nonStreamRes.json()
    assert.equal(nonStreamJson.choices[0].message.content, "Hello Sakana!")
    assert.equal(nonStreamJson.choices[0].message.reasoning_content, "plan")
    assert.equal(nonStreamJson.choices[0].finish_reason, "stop")
    assert.equal(captured.creates[0].webSearchEnabled, false)

    optionState.web_search = true
    optionState.auto_cleanup = false
    const streamRes = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "sakana/namazu-v6.3",
        messages: [{ role: "user", content: "stream test" }],
        stream: true,
        stream_options: { include_usage: true },
      }),
    })
    assert.equal(streamRes.status, 200)
    const sseText = await streamRes.text()
    assert.ok(sseText.includes('"reasoning_content":"plan"'))
    assert.ok(sseText.includes('"content":"Hello "'))
    assert.ok(sseText.includes('"content":"Sakana!"'))
    assert.ok(sseText.includes("data: [DONE]"))
    assert.equal(captured.creates[1].webSearchEnabled, true)
    assert.equal(captured.creates[1].model, "sakana-namazu")
    assert.equal(captured.creates[1].enableThinking, true)

    mode = "tool_call"
    const toolRes = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "fugu-max",
        messages: [{ role: "user", content: "weather in Osaka?" }],
        tools: [{ type: "function", function: { name: "get_weather", parameters: { type: "object" } } }],
        stream: true,
      }),
    })
    assert.equal(toolRes.status, 200)
    const toolSse = await toolRes.text()
    assert.ok(toolSse.includes('"name":"get_weather"'))
    assert.ok(toolSse.includes('"finish_reason":"tool_calls"'))

    mode = "immediate_error"
    const errRes = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "fugu-max", messages: [{ role: "user", content: "fail" }], stream: true }),
    })
    assert.equal(errRes.status, 503)

    await new Promise((r) => setTimeout(r, 30))
    assert.equal(captured.deletes.length, 1)
  } finally {
    await fake.close()
  }
})

const fakeAccess = "test-only-sakana-account"
const getAuth = async () => ({ type: "oauth", access: fakeAccess })
const conversation = () => Response.json({ conversationId: "c1", systemMessageId: "s1" })

async function complete(fetchImpl) {
  const hooks = await pluginModule.SakanaBridgePlugin({ magpie: { option: () => false } }, { fetchImpl })
  const loaded = await hooks.auth.loader(getAuth)
  return loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "fugu-max", messages: [{ role: "user", content: "hi" }], stream: true }),
  })
}

test("authenticated requests reject redirects on primary and legacy routes", async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname
    seen.push([init.method, path, init.redirect])
    if (path === "/api/user") return Response.json({ id: "alice" })
    if (path.startsWith("/api/")) return new Response(null, { status: 404 })
    if (path === "/conversation") return conversation()
    return new Response('{"type":"stream","token":"ok"}\n')
  }
  const hooks = await pluginModule.SakanaBridgePlugin({}, { fetchImpl })
  await hooks.auth.usage(getAuth)
  await (await complete(fetchImpl)).text()
  await deleteConversation(fakeAccess, "c1", { fetchImpl })
  assert.deepEqual(seen, [
    ["GET", "/api/user", "error"],
    ["POST", "/api/conversation", "error"],
    ["POST", "/conversation", "error"],
    ["POST", "/api/conversation/c1", "error"],
    ["POST", "/conversation/c1", "error"],
    ["DELETE", "/api/v2/conversations/c1", "error"],
    ["DELETE", "/conversation/c1", "error"],
  ])
})

for (const status of [403, 503]) {
  test(`Cloudflare ${status} stops without retry or expired-account errors`, async () => {
    let attempts = 0
    const challenge = async () => {
      attempts++
      return new Response("<html>Cloudflare: Just a moment...</html>", {
        status, headers: { "Content-Type": "text/html" },
      })
    }
    const hooks = await pluginModule.SakanaBridgePlugin({}, { fetchImpl: challenge })
    const usage = await hooks.auth.usage(getAuth)
    assert.equal(usage.signIn, "kept")
    assert.match(usage.error, new RegExp(`Cloudflare.*${status}`))
    for (const fetchImpl of [challenge, async url => url.endsWith("/api/conversation") ? conversation() : challenge()]) {
      const res = await complete(fetchImpl)
      assert.equal(res.status, status)
      const { error } = await res.json()
      assert.match(error.message, new RegExp(`Cloudflare.*${status}`))
      assert.equal(error.code, "cloudflare_challenge")
      assert.notEqual(error.type, "authentication_error")
    }
    assert.equal(attempts, 3)
  })
}

for (const failure of ["status", "coalesced status", "exception"]) {
  test(`mid-stream ${failure} ends with a single SSE error, not assistant text or success`, async () => {
    const encoder = new TextEncoder()
    let first = true
    const res = await complete(async url => {
      if (url.endsWith("/api/conversation")) return conversation()
      const partial = '{"type":"stream","token":"partial"}\n'
      const message = `interrupted ${fakeAccess}`
      const errorLine = JSON.stringify({ type: "status", status: "error", statusCode: 503, message }) + "\n"
      if (failure === "coalesced status") return new Response(partial + errorLine)
      return new Response(new ReadableStream({
        pull(controller) {
          if (first) {
            first = false
            controller.enqueue(encoder.encode(partial))
            return
          }
          if (failure === "exception") throw new Error(message)
          controller.enqueue(encoder.encode(errorLine))
          controller.close()
        },
      }))
    })
    assert.equal(res.status, 200)
    const text = await res.text()
    assert.ok(!text.includes(fakeAccess))
    assert.doesNotMatch(text, /\[DONE\]|"finish_reason":"stop"|"usage"/)
    const frames = text.trim().split("\n\n").map(line => JSON.parse(line.slice(6)))
    assert.equal(frames.filter(frame => frame.error).length, 1)
    assert.equal(frames.at(-1).error.code, failure === "exception" ? "upstream_error" : "service_unavailable")
    assert.match(frames.at(-1).error.message, /interrupted/)
    assert.equal(frames.map(frame => frame.choices?.[0].delta.content).join(""), "partial")
  })
}

test("usage cache evicts the oldest account at capacity and expires stale entries", async () => {
  let calls = 0
  const fetchImpl = async () => Response.json({ id: `user-${++calls}` })
  const hooks = await pluginModule.SakanaBridgePlugin({}, { fetchImpl })
  const usage = (i) => hooks.auth.usage(async () => ({ type: "oauth", access: `${fakeAccess}-${i}` }))
  const now = Date.now
  try {
    for (let i = 0; i <= 64; i++) await usage(i)
    await usage(64)
    assert.equal(calls, 65)
    await usage(0)
    assert.equal(calls, 66)
    Date.now = () => now() + 31_000
    await usage(64)
    assert.equal(calls, 67)
  } finally {
    Date.now = now
  }
})

// A fresh /api/user read is the cookie requests send working now, so it says
// "renewed" and takes off a lapse magpie marked before (a request's 401), as
// agy-cli (plugins#2309) and agy-tui (0.1.96) do. It said "kept", which
// leaves magpie's mark as it is: the account stayed signed out while it read
// fine. A user read before (the 30-second cache) still says "kept", as does
// a failed read.
test("a fresh usage read says renewed, so magpie's signed-out mark goes; a cached or failed one keeps it", async () => {
  let answer = () => Response.json({ id: "u1", email: "a@sakana.test", isAnonymous: false })
  let calls = 0
  const fetchImpl = async () => (calls++, answer())
  const hooks = await pluginModule.SakanaBridgePlugin({}, { fetchImpl })
  const auth = (access) => async () => ({ type: "oauth", access })
  const first = await hooks.auth.usage(auth(`${fakeAccess}-fresh`))
  assert.equal(first.error, undefined)
  assert.equal(first.user, "a@sakana.test")
  assert.equal(first.signIn, "renewed")
  const cached = await hooks.auth.usage(auth(`${fakeAccess}-fresh`))
  assert.equal(calls, 1)
  assert.equal(cached.signIn, "kept")
  answer = () => new Response("busy", { status: 502 })
  const failed = await hooks.auth.usage(auth(`${fakeAccess}-other`))
  assert.match(failed.error, /502/)
  assert.equal(failed.signIn, "kept")
})
