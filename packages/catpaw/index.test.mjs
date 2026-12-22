import { createHash } from "node:crypto"
import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { mkdirSync, rmSync, writeFileSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readFileSync } from "node:fs"
import { CatPawAuthPlugin, _internal } from "./index.mjs"
import { fakeCatPaw } from "./fake.mjs"
import capturedRound from "./testdata/captured-round.json"
import capturedTurn from "./testdata/captured-turn.json"
import issue605 from "./testdata/issue-605.json"
import issue933 from "./testdata/issue-933.json"

// every test runs against the fake upstream in fake.mjs: no network, no real
// token ever leaves this process. The upstream base is monkey-patched because
// CatPaw's is a module constant (the origin is fixed by the vendor).

let fake
let plugin
let saved = {}
let tmpDir
let realFetch
const client = { auth: { set: async ({ body }) => (saved = body) } }
const getAuth = async () => saved

beforeAll(async () => {
  fake = fakeCatPaw()
  tmpDir = mkdtempSync(join(tmpdir(), "catpaw-auth-test-"))
  // point the desktop auth path at a fake auth.json
  const authPath = join(tmpDir, "auth.json")
  writeFileSync(authPath, JSON.stringify({ auth: { accessToken: fake.state.token }, account: { uid: "u1", name: "Tester" } }))
  process.env.CATPAW_AUTH_PATH = authPath
  // the credit balance is a separate host in the vendor; point it at the fake
  process.env.CATPAW_BALANCE_URL = `${fake.url}/api/gateway/credit/balance`
  // replace the origin with the fake server
  // the plugin reads ORIGIN at call time only inside gatewayHeaders/fetch, so
  // monkey-patching the global fetch to route to the fake works: we swap the
  // global fetch for one that rewrites the URL host to the fake server
  realFetch = globalThis.fetch
  globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const patched = url.replace("https://ai.catpaw.meituan.com", fake.url).replace("https://catx.nocode.cn", fake.url)
    return realFetch(input instanceof Request ? new Request(patched, input) : patched, init)
  }
  plugin = await CatPawAuthPlugin({ client })
})

afterAll(() => {
  try {
    fake.server.stop(true)
    rmSync(tmpDir, { recursive: true, force: true })
  } finally {
    globalThis.fetch = realFetch
  }
})

beforeEach(() => {
  fake.state.reset()
  saved = { type: "oauth", access: fake.state.token, expires: 0, source: "desktop", accountId: "Tester" }
})

describe("test fetch isolation", () => {
  test("rewriting a Request keeps its method, headers and body", async () => {
    const response = await globalThis.fetch(new Request("https://ai.catpaw.meituan.com/api/agent/maas/model-types", {
      method: "POST",
      headers: {
        cookie: `X-Passport-Token=${fake.state.token}`,
        "content-type": "application/json",
        "m-appkey": "com.sankuai.mcopilot.cli",
        "x-test-marker": "kept",
      },
      body: JSON.stringify({ probe: true }),
    }))

    expect(response.status).toBe(200)
    expect(fake.state.modelTypeRequests).toEqual([
      { method: "POST", marker: "kept", body: { probe: true } },
    ])
  })
})

describe("config", () => {
  test("lists the desktop client's models", async () => {
    const cfg = {}
    await plugin.config(cfg)
    expect(cfg.provider.catpaw.name).toBe("妙手 CatPaw")
    const ids = Object.keys(cfg.provider.catpaw.models)
    expect(ids).toContain("longcat-2.0")
    expect(ids).toContain("kimi-k3")
    expect(ids).toContain("glm-5.3-flash")
    // text only, said for every model, the client's image ones too: the
    // text-only conversation prompt refuses images, and a model that says
    // nothing gets models.dev's modalities (images for kimi-k3 and others).
    // No invented limit: the client publishes no per-model windows
    for (const id of ids)
      expect(cfg.provider.catpaw.models[id].modalities).toEqual({ input: ["text"], output: ["text"] })
    expect(cfg.provider.catpaw.models["longcat-2.0"].limit).toBeUndefined()
  })
})

describe("sign-in methods", () => {
  test("reads the desktop client's auth.json live", async () => {
    const method = plugin.auth.methods.find((m) => m.label.includes("桌面端"))
    expect(method).toBeTruthy()
    const flow = method.authorize()
    expect(flow.method).toBe("auto")
    const result = await flow.callback()
    expect(result.type).toBe("success")
    expect(result.access).toBe(fake.state.token)
    expect(result.source).toBe("desktop")
    expect(result.uid).toBe("u1")
  })

  test("manual paste works through the host's authorize → callback contract", async () => {
    const method = plugin.auth.methods.find((m) => m.label.includes("Paste"))
    const flow = await method.authorize({ token: "pasted-token" })
    expect(flow.method).toBe("auto")
    expect(typeof flow.callback).toBe("function")
    const result = await flow.callback()
    expect(result.type).toBe("success")
    expect(result.access).toBe("pasted-token")
    expect(await method.authorize({ token: "" })).toMatchObject({ type: "failed" })
  })

  test("manual paste fills a distinct identity from current-user, so two pastes do not overwrite each other", async () => {
    // the fake accepts any token the web sign-in handed out: arm one, paste
    // it, and current-user names the account like it does for a web sign-in
    fake.state.webTokens.add("pasted-a")
    const method = plugin.auth.methods.find((m) => m.label.includes("Paste"))
    const ok = await (await method.authorize({ token: "pasted-a" })).callback()
    expect(ok.accountId).toBe("网页用户")
    expect(ok.uid).toBe("42")
    expect(fake.state.currentUserCalls).toBe(1)

    // a token current-user refuses still signs in: the fallback fingerprint
    // keeps the identity distinct instead of the shared "手动粘贴" slot
    const fallback = await (await method.authorize({ token: "0123456789abcdef" })).callback()
    expect(fallback.type).toBe("success")
    expect(fallback.accountId).toBe("手动粘贴")
    // the fingerprint is the token's hash, not a slice of the token itself
    expect(fallback.uid).toBe(`manual-${createHash("sha256").update("0123456789abcdef").digest("hex").slice(0, 8)}`)
    expect(fake.state.currentUserCalls).toBe(2)
  })

  test("web sign-in: login-config names the entry, poll-token hands the token once claimed", async () => {
    const method = plugin.auth.methods.find((m) => m.label.includes("Web sign-in"))
    expect(method).toBeTruthy()
    const flow = await method.authorize()
    expect(flow.method).toBe("auto")
    expect(flow.url).toContain("state=")
    expect(flow.url).toContain("sid=")
    expect(flow.url).toContain("redirect=")
    // the sid is not claimed yet: arm it one poll in (the callback polls
    // every second, so the token appears on its second pass)
    const sid = new URL(flow.url).searchParams.get("sid")
    const cb = flow.callback()
    await new Promise((r) => setTimeout(r, 1200))
    fake.state.webSids.set(sid, "web-cat-token")
    const result = await cb
    expect(result.type).toBe("success")
    expect(result.access).toBe("web-cat-token")
    expect(result.source).toBe("web")
    expect(result.accountId).toBe("网页用户")
    expect(result.uid).toBe("42")
    expect(fake.state.pollCalls).toBeGreaterThanOrEqual(2)
    expect(fake.state.currentUserCalls).toBe(1)
  })
})

describe("chat", () => {
  test("round → event → turn, cumulative frames diffed to deltas", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    // the deltas build up the answer
    expect(text).toContain('"content":"你"')
    expect(text).toContain('"content":"好"')
    expect(text).toContain('"content":"，"')
    expect(text).toContain('"content":"收到"')
    // reasoning is diffed too
    expect(text).toContain('"reasoning_content":"思"')
    expect(text).toContain('"reasoning_content":"考"')
    // the stream ends with stop + [DONE]
    expect(text).toContain('"finish_reason":"stop"')
    expect(text).toContain("data: [DONE]")
    // the conversation machine ran all three steps in order
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.events).toBe(1)
    expect(fake.state.turns).toBe(1)
    expect(fake.state.conversations[0].prompt).toBe("hi")
    expect(fake.state.conversations[0].modelType).toBe(77)
  })

  test("non-stream returns the full answer", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "kimi-k3", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    const answer = await res.json()
    expect(answer.model).toBe("kimi-k3")
    expect(answer.choices[0].message.content).toBe("你好，收到")
    expect(answer.choices[0].message.reasoning_content).toBe("思考")
    expect(answer.choices[0].finish_reason).toBe("stop")
    expect(fake.state.conversations[0].modelType).toBe(83)
  })

  test("multi-turn messages flatten into one prompt", async () => {
    const loader = await plugin.auth.loader(getAuth)
    await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        stream: false,
        messages: [
          { role: "system", content: "be terse" },
          { role: "user", content: "q1" },
          { role: "assistant", content: "a1" },
          { role: "user", content: "q2" },
        ],
      }),
    })
    expect(fake.state.conversations[0].prompt).toContain("[System Instructions]\nbe terse")
    expect(fake.state.conversations[0].prompt).toContain("[User]\nq1")
    expect(fake.state.conversations[0].prompt).toContain("[Assistant]\na1")
    expect(fake.state.conversations[0].prompt).toContain("[User]\nq2")
  })

  test("a single user message passes as-is", async () => {
    const loader = await plugin.auth.loader(getAuth)
    await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "auto", stream: false, messages: [{ role: "user", content: "just this" }] }),
    })
    expect(fake.state.conversations[0].prompt).toBe("just this")
    expect(fake.state.conversations[0].modelType).toBe(0)
  })

  test("an SSE error frame surfaces as an error chunk", async () => {
    fake.state.turnError = "sse-error"
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    const text = await res.text()
    expect(text).toContain('"error"')
    expect(text).toContain("vendor broke")
  })

  test("a tool request is answered with parsed tool_calls (non-stream)", async () => {
    const callText = JSON.stringify({ tool_calls: [{ name: "Bash", arguments: { command: "ls" } }] })
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: callText }] } },
        { message: { content: [{ type: "text", text: callText }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "list the files" }],
        tools: [{ type: "function", function: { name: "Bash", description: "run a shell command", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } }],
      }),
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("tool_calls")
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("Bash")
    expect(JSON.parse(body.choices[0].message.tool_calls[0].function.arguments)).toEqual({ command: "ls" })
    // the instruction rode in the flattened prompt
    expect(fake.state.conversations.at(-1).prompt).toContain("Bash")
    expect(fake.state.rounds).toBe(1)
  })

  test("tool results ride as text instead of a 400", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [
          { role: "user", content: "list the files" },
          { role: "assistant", tool_calls: [{ id: "c1", function: { name: "Bash", arguments: "{\"command\":\"ls\"}" } }] },
          { role: "tool", tool_call_id: "c1", content: "a.txt" },
        ],
        tools: [{ type: "function", function: { name: "Bash" } }],
      }),
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.choices[0].message.content).toBeTruthy()
    expect(fake.state.conversations.at(-1).prompt).toContain("Tool result")
  })

  test("a stream that carries tool history but declares no tools says its reply once", async () => {
    // the tool path runs for the history alone; its reply streamed live and
    // then went out again whole at the end
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: "Hello" }] } },
        { message: { content: [{ type: "text", text: "Hello there" }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        stream: true,
        messages: [
          { role: "user", content: "list the files" },
          { role: "assistant", tool_calls: [{ id: "c1", function: { name: "Bash", arguments: "{\"command\":\"ls\"}" } }] },
          { role: "tool", tool_call_id: "c1", content: "a.txt" },
        ],
      }),
    })
    const text = await res.text()
    const content = text
      .split("\n\n")
      .filter((l) => l.startsWith("data: {"))
      .map((l) => JSON.parse(l.slice(6)).choices?.[0]?.delta?.content ?? "")
      .join("")
    expect(content).toBe("Hello there")
    expect(text).toContain('"finish_reason":"stop"')
  })

  test("tool_choice=required retries once when the reply has no call", async () => {
    const callText = JSON.stringify({ tool_calls: [{ name: "Bash", arguments: { command: "ls" } }] })
    fake.state.turnFramesQueue = [
      [{ message: { content: [{ type: "text", text: "我直接说明一下" }] }, finished: true }],
      [{ message: { content: [{ type: "text", text: callText }] }, finished: true }],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "run ls" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
        tool_choice: "required",
      }),
    })
    const body = await res.json()
    expect(fake.state.rounds).toBe(2)
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("Bash")
  })

  test("tool_choice none keeps the plain passthrough", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
        tool_choice: "none",
      }),
    })
    expect(res.status).toBe(200)
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.conversations.at(-1).prompt).not.toContain("Available tools")
  })

  test("a streaming tool request synthesizes tool_calls deltas", async () => {
    const callText = JSON.stringify({ tool_calls: [{ name: "Bash", arguments: { command: "ls" } }] })
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: callText }] } },
        { message: { content: [{ type: "text", text: callText }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "list the files" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
        stream: true,
      }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain('"tool_calls"')
    expect(text).toContain('"finish_reason":"tool_calls"')
    expect(text.endsWith("data: [DONE]\n\n")).toBe(true)
  })

  test("a streaming tool request with a prose reply streams content, not tool_calls", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
        stream: true,
      }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    // deltas流式逐字输出，逐字断言而不是拼好的整句
    expect(text).toContain("收到")
    expect(text).toContain('"finish_reason":"stop"')
    expect(text).not.toContain('"tool_calls"')
  })

  test("streaming + tool_choice=required + prose twice: the retry runs, then text goes out as text", async () => {
    fake.state.turnFramesQueue = [
      [{ message: { content: [{ type: "text", text: "我直接说明" }] }, finished: true }],
      [{ message: { content: [{ type: "text", text: "我还是直接说明吧" }] }, finished: true }],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "run ls" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
        stream: true,
        tool_choice: "required",
      }),
    })
    const text = await res.text()
    expect(fake.state.rounds).toBe(2)
    expect(text).toContain("我还是直接说明吧")
    expect(text).toContain('"finish_reason":"stop"')
    expect(text).not.toContain('"tool_calls"')
    // the failed first reply rides along so the retry can refer to it
    const second = fake.state.conversations.at(-1).prompt
    expect(second).toContain("我直接说明")
    expect(second).toContain("did not include a valid tool call")
  })

  // up to 0.2.9 a call cut short went to the agent as text with finish
  // stop, so the agent ran nothing and the turn ended (aaron0x10 on X).
  // Now it is asked again once, and cut again it ends with the plugins'
  // cut-short error, which magpie asks again on
  test("a truncated JSON head in streaming ends with the cut-short error, not as text", async () => {
    const cut = [
      { message: { content: [{ type: "text", text: '{"tool_calls":[{"name":"Bash"' }] } },
      { message: { content: [{ type: "text", text: '{"tool_calls":[{"name":"Bash"' }] }, finished: true },
    ]
    fake.state.turnFramesQueue = [cut, cut]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "list files" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
        stream: true,
      }),
    })
    const text = await res.text()
    expect(res.status).toBe(200)
    expect(text).toContain("the model's tool call, written as text, was cut short; it is not sent on as the answer")
    expect(text).not.toContain('"finish_reason":"stop"')
    expect(text).not.toContain('"finish_reason":"tool_calls"')
    expect(text).not.toContain('\\"tool_calls')
    expect(text.endsWith("data: [DONE]\n\n")).toBe(true)
    expect(fake.state.turns).toBe(2)
  })

  test("multiple calls in one reply all come out", async () => {
    const callText = JSON.stringify({ tool_calls: [{ name: "Bash", arguments: { command: "ls" } }, { name: "Bash", arguments: { command: "pwd" } }] })
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: callText }] } },
        { message: { content: [{ type: "text", text: callText }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "ls and pwd" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
      }),
    })
    const body = await res.json()
    expect(body.choices[0].message.tool_calls.length).toBe(2)
    expect(JSON.parse(body.choices[0].message.tool_calls[1].function.arguments)).toEqual({ command: "pwd" })
  })

  test("an unknown tool name is asked for again once, then answered as text", async () => {
    const callText = JSON.stringify({ tool_calls: [{ name: "TotallyUnknown", arguments: {} }] })
    const turn = [
      { message: { content: [{ type: "text", text: callText }] } },
      { message: { content: [{ type: "text", text: callText }] }, finished: true },
    ]
    fake.state.turnFramesQueue = [turn, turn]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
      }),
    })
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("stop")
    expect(body.choices[0].message.content).toContain("TotallyUnknown")
    expect(fake.state.turns).toBe(2)
    expect(fake.state.conversations.at(-1).prompt).toContain("Call only these tools, by their exact names: Bash.")
  })

  test("a drifted name case is matched back to the declaration", async () => {
    const callText = JSON.stringify({ tool_calls: [{ name: "bash", arguments: { command: "ls" } }] })
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: callText }] } },
        { message: { content: [{ type: "text", text: callText }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "ls" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
      }),
    })
    const body = await res.json()
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("Bash")
  })
  test("a reply whose JSON carries a literal newline inside a string still becomes a call (control-char repair)", async () => {
    // kimi-k3.1-pro has been seen to emit the instructed JSON with a real
    // newline inside a string value: strict JSON.parse fails and the raw
    // text leaks to the user as content. The repair escapes control chars
    // inside string literals only, so the call comes back as a call.
    const raw = '{"tool_calls":[{"name":"Bash","arguments":{"command":"echo a\nls"}}]}'
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: raw.slice(0, 25) }] } },
        { message: { content: [{ type: "text", text: raw }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "run ls" }],
        tools: [{ type: "function", function: { name: "Bash", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } }],
      }),
    })
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("tool_calls")
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("Bash")
    expect(JSON.parse(body.choices[0].message.tool_calls[0].function.arguments)).toEqual({ command: "echo a\nls" })
  })

  test("a drifted name is matched by prefix (read_file → read)", async () => {
    const callText = JSON.stringify({ tool_calls: [{ name: "read_file", arguments: { path: "a.txt" } }] })
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: callText }] } },
        { message: { content: [{ type: "text", text: callText }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "read a.txt" }],
        tools: [{ type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }],
      }),
    })
    const body = await res.json()
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("read")
  })

  test("a named tool_choice whose reply calls another tool gets the retry", async () => {
    const wrongText = JSON.stringify({ tool_calls: [{ name: "Unknown", arguments: {} }] })
    const rightText = JSON.stringify({ tool_calls: [{ name: "Bash", arguments: { command: "ls" } }] })
    fake.state.turnFramesQueue = [
      [{ message: { content: [{ type: "text", text: wrongText }] } }, { message: { content: [{ type: "text", text: wrongText }] }, finished: true }],
      [{ message: { content: [{ type: "text", text: rightText }] } }, { message: { content: [{ type: "text", text: rightText }] }, finished: true }],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "run ls" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
        tool_choice: { type: "function", function: { name: "Bash" } },
      }),
    })
    const body = await res.json()
    expect(fake.state.rounds).toBe(2)
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("Bash")
  })

  test("a bare object without arguments is an answer, not a call", async () => {
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: '{"name":"Bash"}' }] } },
        { message: { content: [{ type: "text", text: '{"name":"Bash"}' }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
      }),
    })
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("stop")
    expect(body.choices[0].message.content).toContain('"name":"Bash"')
  })

  test("a quoted example inside prose is not a call", async () => {
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: '可以用 Bash，例如 {"name":"Bash","arguments":{"command":"rm -rf x"}} 之类' }] } },
        { message: { content: [{ type: "text", text: '可以用 Bash，例如 {"name":"Bash","arguments":{"command":"rm -rf x"}} 之类' }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
      }),
    })
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("stop")
    expect(body.choices[0].message.content).toContain("例如")
  })

  test("a call naming its tool exactly reaches the agent even missing a required arg", async () => {
    // dropped, its JSON went out as the answer's text and the agent stopped;
    // the agent answers a missing argument as the call's result instead
    const callText = JSON.stringify({ tool_calls: [{ name: "Bash", arguments: {} }] })
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: callText }] } },
        { message: { content: [{ type: "text", text: callText }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "function", function: { name: "Bash", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } }],
      }),
    })
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("tool_calls")
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("Bash")
    expect(body.choices[0].message.content ?? "").not.toContain("tool_calls")
  })

  test("a call whose name only drifted to a tool is dropped when it misses that tool's required arg", async () => {
    // bash_output resolves to Bash by prefix, but carries BashOutput's args
    const callText = JSON.stringify({ tool_calls: [{ name: "bash_output", arguments: { bash_id: "1" } }] })
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: callText }] } },
        { message: { content: [{ type: "text", text: callText }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "function", function: { name: "Bash", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } }],
      }),
    })
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("stop")
    expect(body.choices[0].message.tool_calls).toBeUndefined()
  })

  test("a call JSON split across cumulative frames still becomes a call", async () => {
    // frame 1 cuts mid-token — the head-hold in the streaming tool path
    // exists for exactly this shape
    const whole = JSON.stringify({ tool_calls: [{ name: "Bash", arguments: { command: "ls" } }] })
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: whole.slice(0, 19) }] } },
        { message: { content: [{ type: "text", text: whole }] }, finished: true },
      ],
    ]
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "longcat-2.0",
        messages: [{ role: "user", content: "list files" }],
        tools: [{ type: "function", function: { name: "Bash" } }],
        stream: true,
      }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain('"finish_reason":"tool_calls"')
    expect(text).toContain('"name":"Bash"')
    expect(text.endsWith("data: [DONE]\n\n")).toBe(true)
  })

  test("the keep-alive interval is torn down when the agent cancels mid-turn", async () => {
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: "你" }] } },
        { message: { content: [{ type: "text", text: "你好" }] }, finished: true },
      ],
    ]
    fake.state.turnDelayMs = 400
    let created = 0
    let cleared = 0
    const origSet = globalThis.setInterval
    const origClear = globalThis.clearInterval
    globalThis.setInterval = (fn, ms) => {
      created++
      return origSet(fn, ms)
    }
    globalThis.clearInterval = (t) => {
      cleared++
      return origClear(t)
    }
    try {
      const loader = await plugin.auth.loader(getAuth)
      const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
        method: "POST",
        body: JSON.stringify({
          model: "longcat-2.0",
          messages: [{ role: "user", content: "hi" }],
          tools: [{ type: "function", function: { name: "Bash" } }],
          stream: true,
        }),
      })
      const reader = res.body.getReader()
      await reader.read() // the role frame, then cancel mid-turn
      await reader.cancel()
      // the next delta arrives after the fake's delay; the push that hits a
      // cancelled stream is where the interval must be cleared
      await new Promise((r) => setTimeout(r, 800))
      expect(created).toBeGreaterThanOrEqual(1)
      expect(cleared).toBeGreaterThanOrEqual(created)
    } finally {
      globalThis.setInterval = origSet
      globalThis.clearInterval = origClear
    }
  })

  test("tool results ride as text, images are refused", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const toolRes = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", messages: [{ role: "user", content: "hi" }, { role: "tool", content: "result" }] }),
    })
    expect(toolRes.status).toBe(200)
    const imgRes = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", messages: [{ role: "user", content: [{ type: "image", image_url: { url: "data:image/png;base64,AAAA" } }] }] }),
    })
    expect(imgRes.status).toBe(400)
    expect((await imgRes.json()).error.message).toContain("cannot take images")
  })

  test("the OpenAI image shapes (image_url, input_image) are refused too", async () => {
    const loader = await plugin.auth.loader(getAuth)
    for (const type of ["image_url", "input_image"]) {
      const res = await loader.fetch(`${fake.url}/api/agent/chat/completions`, {
        method: "POST",
        body: JSON.stringify({
          model: "longcat-2.0",
          messages: [{ role: "user", content: [{ type: "text", text: "看这张图" }, { type, image_url: { url: "https://example.com/x.png" } }] }],
        }),
      })
      expect(res.status).toBe(400)
      expect((await res.json()).error.message).toContain("cannot take images")
    }
  })

  test("unknown model is rejected", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "not-a-model", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(400)
  })

  test("a web sign-in spends its own token, without any auth.json on the machine", async () => {
    // the desktop file moves away entirely: the web sign-in must not need it
    const was = process.env.CATPAW_AUTH_PATH
    process.env.CATPAW_AUTH_PATH = join(tmpDir, "absent-web-test.json")
    // sign in through the web flow itself: the sid is claimed, poll-token
    // hands out its token, and that account is what chats
    const webMethod = plugin.auth.methods.find((m) => m.label.includes("Web sign-in"))
    const flow = await webMethod.authorize()
    const sid = new URL(flow.url).searchParams.get("sid")
    fake.state.webSids.set(sid, "web-tok-1")
    const signedIn = await flow.callback()
    expect(signedIn.type).toBe("success")
    saved = { type: "oauth", access: signedIn.access, refresh: "", expires: 0, accountId: signedIn.accountId, name: signedIn.accountId, source: "web" }
    try {
      const loader = await plugin.auth.loader(getAuth)
      const res = await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "longcat-2.0", stream: false, messages: [{ role: "user", content: "hi" }] }),
      })
      expect(res.status).toBe(200)
      // the request went out under the web account's token, not the
      // desktop file's, and the card shows the web account's name
      expect(fake.state.conversations[0].token).toBe("web-tok-1")
      // the conversation body fields are the client's captured protocol
      expect(fake.state.conversations[0].permissionMode).toBe(capturedRound.bodyProtocol.permissionMode)
      const usage = await plugin.auth.usage(getAuth)
      expect(usage.error).toBeUndefined()
      expect(usage.user).toBe("网页用户")
      expect(usage.windows[0].display).toContain("credit")
    } finally {
      process.env.CATPAW_AUTH_PATH = was
    }
  })

  test("the desktop account and a web account never cross: A's request is not spent on B", async () => {
    // the desktop file holds the fake's own token; account A signed in on
    // the web with a different one — A's chat must carry A's token
    const webMethod = plugin.auth.methods.find((m) => m.label.includes("Web sign-in"))
    const flow = await webMethod.authorize()
    const sid = new URL(flow.url).searchParams.get("sid")
    fake.state.webSids.set(sid, "acct-A-token")
    const signedIn = await flow.callback()
    expect(signedIn.type).toBe("success")
    saved = { type: "oauth", access: signedIn.access, refresh: "", expires: 0, accountId: signedIn.accountId, name: signedIn.accountId, source: "web" }
    const loader = await plugin.auth.loader(getAuth)
    await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(fake.state.conversations[0].token).toBe("acct-A-token")
  })

  test("a desktop account the client no longer holds neither reads nor spends the one it holds", async () => {
    // two desktop accounts saved (u0, then the client switched to u1 and
    // it was saved again): the file holds u1's token only
    const u0 = { type: "oauth", access: "old-u0", refresh: "", expires: 0, source: "desktop", accountId: "Old", uid: "u0" }
    const u1 = { type: "oauth", access: fake.state.token, refresh: "", expires: 0, source: "desktop", accountId: "Tester", uid: "u1" }
    const usage = await plugin.auth.usage(async () => u0)
    expect(usage.signIn).toBe("expired")
    expect(usage.windows).toBeUndefined()
    expect(usage.error).toMatch(/另一个账号，不是 Old/)
    expect(fake.state.balanceCalls).toBe(0)
    const refused = await (await plugin.auth.loader(async () => u0)).fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(refused.status).toBe(401)
    expect(refused.headers.get("X-Magpie-Sign-In")).toBe("expired")
    expect(fake.state.conversations.length).toBe(0)
    // the held one, and one saved before uids were kept, read the file
    expect((await plugin.auth.usage(async () => u1)).error).toBeUndefined()
    const { uid, ...noUid } = u0
    expect((await plugin.auth.usage(async () => noUid)).error).toBeUndefined()
    expect(fake.state.balanceCalls).toBe(2)
  })

  test("a refused token says 401", async () => {
    saved = { type: "oauth", access: "gone", expires: 0, source: "manual" }
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(401)
    const answer = await res.json().catch(() => null)
    expect(answer?.error?.message ?? "").toMatch(/round 失败/)
  })

  test("only chat completions are served", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch("https://ai.catpaw.meituan.com/v1/embeddings", { method: "POST", body: "{}" })
    expect(res.status).toBe(404)
  })
})

describe("usage", () => {
  // the credit endpoint takes `X-Auth-Token`, not the conversation gateway's
  // `Cookie: X-Passport-Token`: sending the cookie there answers 401 / code
  // 4010, which magpie reads as the sign-in having expired
  test("reads the credit balance with X-Auth-Token", async () => {
    const usage = await plugin.auth.usage(getAuth)
    // a clean read says nothing about the sign-in: that absence is what lets
    // magpie clear a lapse (a "kept" here would leave the mark on forever)
    expect(usage.signIn).toBeUndefined()
    expect(usage.windows[0].display).toBe("1134.67 credit")
    expect(usage.plan).toBe("体验版")
    expect(fake.state.balanceCalls).toBe(1)
  })

  // plugins#867 (orinsid): the same response carries userPlan.nextRefreshTime,
  // a ms epoch as a string, when the credits refresh. It is the window's
  // reset, so Smart routing can rank the account by it.
  test("the credits' refresh time is the window's reset (reporter's shape)", async () => {
    fake.state.balancePlan = { nextRefreshTime: "1796054400000" }
    const usage = await plugin.auth.usage(getAuth)
    const w = usage.windows[0]
    expect(w.aside).toBeUndefined()
    expect(w.resetsAt).toBe("2026-11-30T16:00:00.000Z")
    expect(new Date(w.resetsAt).getTime()).toBe(1796054400000)
    expect(w.used).toBe(0) // the vendor gives no total: nothing to count spent against
    expect(w.limit).toBeUndefined()
    expect(w.display).toBe("1134.67 credit")
  })

  test("a numeric refresh time reads the same", async () => {
    fake.state.balancePlan = { nextRefreshTime: 1796054400000 }
    const usage = await plugin.auth.usage(getAuth)
    expect(usage.windows[0].resetsAt).toBe("2026-11-30T16:00:00.000Z")
    expect(usage.windows[0].aside).toBeUndefined()
  })

  // a refresh time that can't be read is not known: the window stays aside,
  // as before, rather than ranking the account by a made-up date
  for (const [label, v] of [
    ["missing", undefined],
    ["null", null],
    ["empty", ""],
    ["garbage", "soon"],
    ["seconds, not ms", "1796054400"],
    ["a date string", "2026-12-01"],
    ["negative", "-1796054400000"],
    ["a fraction", "1796054400000.5"],
    ["an object", { at: "1796054400000" }],
  ]) {
    test(`a refresh time that is ${label} keeps the window aside`, async () => {
      fake.state.balancePlan = v === undefined ? {} : { nextRefreshTime: v }
      const usage = await plugin.auth.usage(getAuth)
      expect(usage.error).toBeUndefined()
      expect(usage.windows[0].aside).toBe(true)
      expect(usage.windows[0].resetsAt).toBeUndefined()
    })
  }

  test("a refused token says the sign-in expired", async () => {
    saved = { type: "oauth", access: "not-the-token", expires: 0, source: "manual" }
    const usage = await plugin.auth.usage(getAuth)
    expect(usage.signIn).toBe("expired")
    expect(usage.error).toContain("重新登录")
  })

  test("a missing desktop file is not the sign-in expiring", async () => {
    const was = process.env.CATPAW_AUTH_PATH
    process.env.CATPAW_AUTH_PATH = join(tmpDir, "absent.json")
    try {
      const usage = await plugin.auth.usage(getAuth)
      expect(usage.signIn).toBe("kept")
      expect(usage.error).toContain("未找到妙手登录态文件")
    } finally {
      process.env.CATPAW_AUTH_PATH = was
    }
  })
})

describe("captured protocol", () => {
  test("gatewayHeaders matches the captured client headers key for key", () => {
    // _internal doesn't expose gatewayHeaders directly; build one through
    // the only place its shape is fully visible — reconstruct from source is
    // fragile, so compare against the exported header set instead
    const captured = capturedRound.headers
    const ours = _internal.gatewayHeadersForTest("tok")
    // every header the client sent, our request sends too — with the same
    // value where the value is a constant, and the same shape where it is
    // per-request random (the trace ids)
    // the base set (what gatewayHeaders returns) plus what fetch adds and
    // what the round route's extraHeaders carry — together they must cover
    // every header the client sent
    const roundExtras = { "m-spanid": "0.2", "m-spanname": "conversation.round" }
    const combined = { accept: "application/json, text/plain, */*", ...ours, ...roundExtras }
    for (const [key, value] of Object.entries(captured)) {
      const lower = key.toLowerCase()
      if (lower === "m-host") {
        // the client machine's LAN IP: deliberately not sent (see index.mjs)
        expect(ours).not.toHaveProperty("m-host")
        continue
      }
      if (["accept-encoding", "content-length"].includes(lower)) continue // transport-level
      const oursKey = Object.keys(combined).find((k) => k.toLowerCase() === lower)
      expect(oursKey, key).toBeTruthy()
      if (["m-traceid", "x-request-id", "x-trace-id"].includes(lower)) {
        expect(String(combined[key])).toMatch(/^[0-9a-f-]{32,36}$/)
      } else {
        expect(String(combined[oursKey]), key).toBe(String(value))
      }
    }
    expect(ours["m-traceid"]).toBe(ours["x-trace-id"])
  })

  test("the round body carries the captured protocol fields", async () => {
    const loader = await plugin.auth.loader(getAuth)
    await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    const sent = fake.state.conversations[0]
    expect(sent.permissionMode).toBe(capturedRound.bodyProtocol.permissionMode)
    // source/mode are not the capture's any more: the gateway turned the
    // captured CatPawCLI off (plugins#605), see the "source" tests below
    expect(sent.source).toBe(issue605.served.source)
    expect(sent.mode).toBe(issue605.served.mode)
  })

  test("the captured turn request carries the same permissionMode", () => {
    expect(capturedTurn.bodyProtocol.permissionMode).toBe(capturedRound.bodyProtocol.permissionMode)
    expect(capturedRound.headers["user-agent"]).toBe(capturedTurn.headers["user-agent"])
  })
})

describe("source (plugins#605)", () => {
  const chat = async (stream) => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "glm-5.3-flashx", stream, messages: [{ role: "user", content: "hi" }] }),
    })
    return { status: res.status, text: await res.text() }
  }

  test("the fake refuses CatPawCLI with the reporter's exact bytes", async () => {
    // the fake's refusal, fed through the plugin's own round error format,
    // is the reporter's line word for word (minus magpie's "妙手 CatPaw: ")
    const res = await fetch("https://ai.catpaw.meituan.com/api/agent/conversation/round", {
      method: "POST",
      headers: _internal.gatewayHeaders(fake.state.token),
      body: JSON.stringify({ conversationId: "c", source: "CatPawCLI", mode: "CLI" }),
    })
    const body = await res.json()
    expect(res.status).toBe(issue605.upstreamStatus)
    expect(body).toEqual(issue605.upstream)
    expect(`妙手 CatPaw: 妙手 round 失败：HTTP ${res.status} code=${body.code} msg=${body.msg}`).toBe(issue605.reported)
  })

  test("a chat no longer meets the reporter's refusal: round and turn both name CatX/CATX_APP", async () => {
    for (const stream of [true, false]) {
      fake.state.reset()
      const { status, text } = await chat(stream)
      expect(text).not.toContain(issue605.upstream.msg)
      expect(status).toBe(200)
      expect(text).toContain("收到")
      expect(fake.state.conversations[0].source).toBe("CatX")
      expect(fake.state.conversations[0].mode).toBe("CATX_APP")
      expect(fake.state.turnBodies).toHaveLength(1)
      expect(fake.state.turnBodies[0].source).toBe("CatX")
      expect(fake.state.turnBodies[0].mode).toBe("CATX_APP")
    }
  })

  test("the headers stay the captured client's: only the body's source changed", () => {
    const ours = _internal.gatewayHeaders("t")
    expect(ours["m-appkey"]).toBe(capturedRound.headers["m-appkey"])
    expect(ours["x-agent-version"]).toBe(capturedTurn.headers["x-agent-version"])
    expect(ours["User-Agent"]).toBe(capturedRound.headers["user-agent"])
  })

  test("if the gateway turns the source off again, the user reads its words", async () => {
    fake.state.disabledSources.add(_internal.BODY_IDENTITY.source)
    const { text } = await chat(true)
    expect(text).toContain(`妙手 round 失败：HTTP 200 code=400 msg=source 不存在或未启用: ${_internal.BODY_IDENTITY.source}`)
    expect(fake.state.turns).toBe(0)
  })
})

describe("models the vendor added (the desktop client asks the gateway for its list)", () => {
  const chatWith = async (model) => {
    const loader = await plugin.auth.loader(getAuth)
    return loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model, stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
  }
  beforeEach(() => _internal.forgetLive())

  test("the list is asked the way the client asks it", async () => {
    await plugin.provider.models({ models: {} }, { auth: saved })
    expect(fake.state.modelTypeCalls).toEqual([{ tenant: "CatDesk", scene: "CATX_APP", env: "EXTERNAL" }])
  })

  test("a listed model the table lacks is offered, under its table id when it has one", async () => {
    const cfg = {}
    await plugin.config(cfg)
    const got = await plugin.provider.models({ models: cfg.provider.catpaw.models }, { auth: saved })
    // text only like the table's: the list's own image flag (supportImage)
    // is the client's, and this plugin's prompt takes no images
    expect(got["longcat-2.5"]).toEqual({ name: "LongCat-2.5 (限时免费)", modalities: { input: ["text"], output: ["text"] }, rate: 0, free: true })
    expect(Object.keys(got)).toContain("longcat-2.0")
    expect(got["longcat-2.0"].name).toBe("LongCat-2.0 (限时免费)")
    // the user's own custom model (negative id) is not the gateway's to serve
    expect(Object.keys(got)).not.toContain("my-own-model")
  })

  test("a table model takes the list's multiplier; the user's own value stays", async () => {
    const got = await plugin.provider.models({ models: { "kimi-k3": { name: "Kimi-K3" } } }, { auth: saved })
    expect(got["kimi-k3"]).toEqual({ name: "Kimi-K3", rate: 1.5 })
    const own = await plugin.provider.models({ models: { "kimi-k3": { name: "Kimi-K3", rate: 9 } } }, { auth: saved })
    expect(own["kimi-k3"].rate).toBe(9)
  })

  test("the multiplier is read as the client reads it, and a missing one is not 0", () => {
    const row = (extendedInfo) => ({ modelTypeId: 5, modelTypeName: "X-1", extendedInfo })
    expect(_internal.liveModels([row({ rateMultiplier: "2x" })])["x-1"].rate).toBe(2)
    expect(_internal.liveModels([row(JSON.stringify({ rateMultiplier: 0.5 }))])["x-1"].rate).toBe(0.5)
    expect("rate" in _internal.liveModels([row({})])["x-1"]).toBe(false)
    expect("rate" in _internal.liveModels([row({ rateMultiplier: "abc" })])["x-1"]).toBe(false)
    expect(_internal.liveModels([row({ shortName: "X One", marketingCopy: "新,限时免费" })])["x-1"]).toEqual({ name: "X One (新、限时免费)", type: 5, image: false, free: true })
  })

  test("a chat on the new model sends the listed modelType", async () => {
    const res = await chatWith("longcat-2.5")
    expect(res.status).toBe(200)
    expect(fake.state.conversations.at(-1).modelType).toBe(120)
  })

  test("a table model costs no list request", async () => {
    const res = await chatWith("kimi-k3")
    expect(res.status).toBe(200)
    expect(fake.state.modelTypeCalls).toEqual([])
    expect(fake.state.conversations.at(-1).modelType).toBe(83)
  })

  test("the list is read once in five minutes", async () => {
    await chatWith("longcat-2.5")
    await chatWith("longcat-2.5")
    expect(fake.state.modelTypeCalls.length).toBe(1)
  })

  test("a model neither the table nor the list has is still refused, naming what is known", async () => {
    const res = await chatWith("not-a-model")
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("longcat-2.5")
  })

  test("when the list cannot be read the table stands", async () => {
    fake.state.modelTypesFail = true
    const cfg = {}
    await plugin.config(cfg)
    const got = await plugin.provider.models({ models: cfg.provider.catpaw.models }, { auth: saved })
    expect(Object.keys(got).sort()).toEqual(Object.keys(cfg.provider.catpaw.models).sort())
    expect((await chatWith("longcat-2.5")).status).toBe(400)
    expect((await chatWith("glm-5.3")).status).toBe(200)
  })
})

describe("native tool_use frames (kimi-k3.1-pro)", () => {
  const tool = { type: "function", function: { name: "Bash", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } }
  // cumulative frames exactly as the gateway sends them: the params string
  // grows across frames and the finished flag rides the last one. The model
  // answers with its native tool_use blocks instead of the instructed JSON.
  const nativeFrames = (name = "Bash", params = '{"command": "ls"}') => [
    { message: { content: [{ type: "tool_use", toolCallId: "call_1", toolName: name, toolParams: params.slice(0, 6) }] } },
    { message: { content: [{ type: "tool_use", toolCallId: "call_1", toolName: name, toolParams: params }] }, finished: true },
  ]
  const ask = async (body) => {
    const loader = await plugin.auth.loader(getAuth)
    return loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", messages: [{ role: "user", content: "list the files" }], ...body }),
    })
  }

  test("native tool_use frames become tool_calls (non-stream)", async () => {
    fake.state.turnFramesQueue = [nativeFrames()]
    const res = await ask({ tools: [tool] })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("tool_calls")
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("Bash")
    expect(JSON.parse(body.choices[0].message.tool_calls[0].function.arguments)).toEqual({ command: "ls" })
    expect(fake.state.rounds).toBe(1)
  })

  test("native tool_use frames become tool_calls deltas (stream)", async () => {
    fake.state.turnFramesQueue = [nativeFrames()]
    const res = await ask({ tools: [tool], stream: true })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain('"tool_calls"')
    expect(text).toContain('"finish_reason":"tool_calls"')
    expect(text.endsWith("data: [DONE]\n\n")).toBe(true)
  })

  test("a native call with a drifted name is matched by prefix", async () => {
    fake.state.turnFramesQueue = [nativeFrames("bash_command")]
    const res = await ask({ tools: [tool] })
    const body = await res.json()
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("Bash")
  })

  test("a native call with an unknown name is dropped: empty answer, no leak", async () => {
    fake.state.turnFramesQueue = [nativeFrames("TotallyUnknown")]
    const res = await ask({ tools: [tool] })
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("stop")
    expect(body.choices[0].message.tool_calls).toBeUndefined()
    expect(body.choices[0].message.content ?? "").not.toContain("TotallyUnknown")
  })

  test("a native call missing its tool's required argument is dropped, as on the JSON path", () => {
    // bash_output drifts to Bash by prefix, but carries BashOutput's arguments
    const uses = [{ id: "call_1", name: "bash_output", params: '{"bash_id": "1"}' }]
    expect(_internal.toolCallsFromUses(uses, [tool], "auto")).toEqual([])
    expect(_internal.toolCallsFromUses([{ ...uses[0], params: '{"command": "ls"}' }], [tool], "auto")).toHaveLength(1)
  })

  test("a native call to a tool other than the one tool_choice names is dropped", () => {
    const read = { type: "function", function: { name: "Read", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }
    const uses = [{ id: "call_1", name: "Bash", params: '{"command": "ls"}' }]
    const named = { type: "function", function: { name: "Read" } }
    expect(_internal.toolCallsFromUses(uses, [tool, read], named)).toEqual([])
    expect(_internal.toolCallsFromUses(uses, [tool, read], "auto")).toHaveLength(1)
  })

  test("a native call after prose that already streamed still reaches the agent (stream)", async () => {
    fake.state.turnFramesQueue = [[
      { message: { content: [{ type: "text", text: "Let me look." }] } },
      { message: { content: [{ type: "text", text: "Let me look." }, { type: "tool_use", toolCallId: "call_1", toolName: "Bash", toolParams: '{"command": "ls"}' }] }, finished: true },
    ]]
    const res = await ask({ tools: [tool], stream: true })
    const text = await res.text()
    expect(text).toContain("Let me look.")
    expect(text).toContain('"tool_calls"')
    expect(text).toContain('"finish_reason":"tool_calls"')
  })

  test("with tool_choice=required a native-only reply still counts and does not retry", async () => {
    fake.state.turnFramesQueue = [nativeFrames()]
    const res = await ask({ tools: [tool], tool_choice: "required" })
    const body = await res.json()
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("Bash")
    expect(fake.state.rounds).toBe(1)
  })
})

describe("a call after prose (aaron0x10 on X, 0.2.7)", () => {
  // the model is told to answer with {"tool_calls":[…]} alone, but often
  // says what it is about to do first. Up to 0.2.7 only a reply that WAS
  // the JSON (or one fenced block) was read as a call: after prose the
  // call went to Codex as text, Codex ran nothing and the task stopped.
  // Frames are cumulative text frames as in testdata/captured-turn.json.
  const shell = { type: "function", function: { name: "shell", parameters: { type: "object", properties: { command: { type: "array", items: { type: "string" } }, workdir: { type: "string" } }, required: ["command"] } } }
  // Codex's custom apply_patch as magpie's Responses→Chat translation
  // offers it (internal/gateway/responses.go customSchema)
  const applyPatch = { type: "function", function: { name: "apply_patch", description: "Use the `apply_patch` tool to edit files.", parameters: { type: "object", properties: { input: { type: "string", description: "The raw freeform input for this custom tool." } }, required: ["input"], additionalProperties: false } } }
  const tools = [shell, applyPatch]
  const lsCall = JSON.stringify({ tool_calls: [{ name: "shell", arguments: { command: ["ls", "-la"] } }] })
  const ask = async (body) => {
    const loader = await plugin.auth.loader(getAuth)
    return loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", messages: [{ role: "user", content: "list the files" }], tools, ...body }),
    })
  }
  // cumulative frames: the text grows by cuts, finished rides the last
  const growing = (text, cuts) => [
    ...cuts.map((n) => ({ message: { type: "assistant", status: 1, content: [{ type: "text", text: text.slice(0, n) }] } })),
    { message: { type: "assistant", status: 1, content: [{ type: "text", text }] }, finished: true },
  ]
  const sseOf = (text) => {
    const chunks = text.split("\n\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)))
    const content = chunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("")
    const calls = []
    for (const c of chunks) {
      for (const t of c.choices?.[0]?.delta?.tool_calls ?? []) {
        calls[t.index] ??= { id: t.id, name: "", arguments: "" }
        if (t.function?.name) calls[t.index].name = t.function.name
        calls[t.index].arguments += t.function?.arguments ?? ""
      }
    }
    const finish = chunks.map((c) => c.choices?.[0]?.finish_reason).filter(Boolean)
    return { content, calls, finish }
  }

  for (const [label, reply] of [
    ["a bare JSON line", `I'll list the files first.\n${lsCall}`],
    ["a ```json fence", "I'll list the files first.\n\n```json\n" + lsCall + "\n```"],
    ["a bare ``` fence", "I'll list the files first.\n```\n" + lsCall + "\n```\n"],
  ]) {
    test(`buffered: ${label} after prose is a call, and the prose stays the content`, async () => {
      fake.state.turnFramesQueue = [growing(reply, [10])]
      const body = await (await ask({})).json()
      expect(body.choices[0].finish_reason).toBe("tool_calls")
      expect(body.choices[0].message.tool_calls).toHaveLength(1)
      expect(body.choices[0].message.tool_calls[0].function.name).toBe("shell")
      expect(JSON.parse(body.choices[0].message.tool_calls[0].function.arguments)).toEqual({ command: ["ls", "-la"] })
      expect(body.choices[0].message.content).toBe("I'll list the files first.")
    })

    test(`stream: ${label} after prose is a call; the prose streams, the JSON never does`, async () => {
      // cut inside the prose, at the payload's first character, and
      // mid-JSON, so every hold is crossed
      const at = reply.indexOf("\n")
      fake.state.turnFramesQueue = [growing(reply, [8, at + 1, at + 2, at + 20, reply.length - 3])]
      const res = await ask({ stream: true })
      const raw = await res.text()
      const { content, calls, finish } = sseOf(raw)
      expect(finish).toEqual(["tool_calls"])
      expect(calls).toHaveLength(1)
      expect(calls[0].name).toBe("shell")
      expect(JSON.parse(calls[0].arguments)).toEqual({ command: ["ls", "-la"] })
      expect(content).toContain("I'll list the files first.")
      expect(content).not.toContain("tool_calls")
      expect(content).not.toContain("```")
      expect(raw.endsWith("data: [DONE]\n\n")).toBe(true)
    })
  }

  test("stream: cut at every character, a call with escaped quotes and braces in its strings comes out whole", async () => {
    // the brace scan resumes where the last delta left it, so a delta that
    // ends on an escape's backslash must not lose the escape
    const args = { command: ["bash", "-lc", 'echo "}]}]}" \\ done'] }
    const reply = `Running it.\n${JSON.stringify({ tool_calls: [{ name: "shell", arguments: args }] })}\nDone.`
    fake.state.turnFramesQueue = [growing(reply, Array.from({ length: reply.length - 1 }, (_, i) => i + 1))]
    const { content, calls, finish } = sseOf(await (await ask({ stream: true })).text())
    expect(finish).toEqual(["tool_calls"])
    expect(calls).toHaveLength(1)
    expect(JSON.parse(calls[0].arguments)).toEqual(args)
    expect(content).toBe("Running it.\n\nDone.")
  })

  test("stream: prose after the call goes out too, and so do two calls with ids of their own", async () => {
    const pwdCall = JSON.stringify({ name: "shell", arguments: { command: ["pwd"] } })
    const reply = `Two things to check.\n${lsCall}\nand where I am:\n${pwdCall}\nThen I'll read them.`
    fake.state.turnFramesQueue = [growing(reply, [5, 30, 60, 90, 120])]
    const { content, calls, finish } = sseOf(await (await ask({ stream: true })).text())
    expect(finish).toEqual(["tool_calls"])
    expect(calls.map((c) => JSON.parse(c.arguments).command)).toEqual([["ls", "-la"], ["pwd"]])
    expect(new Set(calls.map((c) => c.id)).size).toBe(2)
    expect(content).toContain("Two things to check.")
    expect(content).toContain("and where I am:")
    expect(content).toContain("Then I'll read them.")
    expect(content).not.toContain('"command"')
  })

  test("buffered: two calls among prose both come out", async () => {
    const pwdCall = JSON.stringify({ name: "shell", arguments: { command: ["pwd"] } })
    fake.state.turnFramesQueue = [growing(`First:\n${lsCall}\nThen:\n${pwdCall}`, [])]
    const body = await (await ask({})).json()
    expect(body.choices[0].message.tool_calls.map((c) => JSON.parse(c.function.arguments).command)).toEqual([["ls", "-la"], ["pwd"]])
    expect(body.choices[0].message.content).toBe("First:\n\nThen:")
  })

  test("a call written with literal newlines inside a string (kimi) after prose is still a call", async () => {
    const patch = "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch"
    const reply = 'Adding the file.\n{"tool_calls":[{"name":"apply_patch","arguments":{"input":"' + patch + '"}}]}'
    fake.state.turnFramesQueue = [growing(reply, [12, 40])]
    const { calls } = sseOf(await (await ask({ stream: true })).text())
    expect(calls).toHaveLength(1)
    expect(JSON.parse(calls[0].arguments)).toEqual({ input: patch })
  })

  test("apply_patch written as a plain string goes into its one argument, input", async () => {
    const patch = "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch"
    const reply = JSON.stringify({ tool_calls: [{ name: "apply_patch", arguments: patch }] })
    fake.state.turnFramesQueue = [growing(reply, [])]
    const body = await (await ask({})).json()
    expect(body.choices[0].finish_reason).toBe("tool_calls")
    expect(JSON.parse(body.choices[0].message.tool_calls[0].function.arguments)).toEqual({ input: patch })
  })

  test("among prose, a call missing a required arg stays text: it may be an example", async () => {
    const reply = 'The shape is:\n{"tool_calls":[{"name":"shell","arguments":{}}]}\nwith a command.'
    fake.state.turnFramesQueue = [growing(reply, [20])]
    const body = await (await ask({})).json()
    expect(body.choices[0].finish_reason).toBe("stop")
    expect(body.choices[0].message.content).toBe(reply)
  })

  test("stream: a JSON fence that is not a call goes out whole, in order", async () => {
    const reply = 'Here is the config:\n```json\n{"port": 8080}\n```\nDone.'
    fake.state.turnFramesQueue = [growing(reply, [5, 22, 30, 40])]
    const { content, calls, finish } = sseOf(await (await ask({ stream: true })).text())
    expect(calls).toHaveLength(0)
    expect(finish).toEqual(["stop"])
    expect(content).toBe(reply)
  })

  test("stream: a call quoted inside a sentence stays text", async () => {
    const reply = `例如 ${lsCall} 这样的格式。`
    fake.state.turnFramesQueue = [growing(reply, [3, 20])]
    const { content, calls, finish } = sseOf(await (await ask({ stream: true })).text())
    expect(calls).toHaveLength(0)
    expect(finish).toEqual(["stop"])
    expect(content).toBe(reply)
  })

  test("stream: a JSON fence never closed that is no call still goes out as text at the end", async () => {
    const reply = 'Partial:\n```json\n{"files": ["a", "b"'
    fake.state.turnFramesQueue = [growing(reply, [4, 15])]
    const { content, calls, finish } = sseOf(await (await ask({ stream: true })).text())
    expect(calls).toHaveLength(0)
    expect(finish).toEqual(["stop"])
    expect(content).toBe(reply)
  })

  test("stream: a call's fence cut short after prose ends with the cut-short error (aaron0x10 on X, 0.2.9)", async () => {
    // the prose went out already, so the plugin can't ask again unseen;
    // the error tells the gateway to (it did end as text, finish stop)
    const reply = "Partial:\n```json\n" + lsCall.slice(0, 25)
    fake.state.turnFramesQueue = [growing(reply, [4, 15])]
    const raw = await (await ask({ stream: true })).text()
    const { content, calls, finish } = sseOf(raw)
    expect(calls).toHaveLength(0)
    expect(finish).toEqual([])
    expect(content).toBe("Partial:\n")
    expect(raw).toContain("was cut short; it is not sent on as the answer")
    expect(fake.state.turns).toBe(1)
  })

  test("tool_choice none: a call after prose stays text", async () => {
    const reply = `I'll list the files first.\n${lsCall}`
    fake.state.turnFramesQueue = [growing(reply, [])]
    const body = await (await ask({ tool_choice: "none" })).json()
    expect(body.choices[0].message.tool_calls).toBeUndefined()
    expect(body.choices[0].message.content).toBe(reply)
  })

  test("past calls are shown to the model in the shape it is asked to answer in", async () => {
    fake.state.turnFramesQueue = [growing("ok", [])]
    await ask({
      messages: [
        { role: "user", content: "list the files" },
        { role: "assistant", content: "Looking.", tool_calls: [{ id: "c1", type: "function", function: { name: "shell", arguments: '{"command":["ls"]}' } }] },
        { role: "tool", tool_call_id: "c1", content: "a.txt" },
      ],
    })
    const prompt = fake.state.conversations.at(-1).prompt
    expect(prompt).toContain('{"tool_calls":[{"name":"shell","arguments":{"command":["ls"]}}]}')
    expect(prompt).not.toContain("Tool call requested")
  })
})

describe("a call written almost right (aaron0x10 on X, 0.2.9)", () => {
  // longcat-2.5 writes the instructed {"tool_calls":[…]} wrong now and
  // then: 94 of 1980 calls in a day went to the agent as text with finish
  // stop, and the agent ran nothing. The reporter named a bracket too many
  // or too few, a closing tag's leftovers and escapes JSON doesn't have.
  // These replies are built from the instructed shape with each fault put
  // in by hand, not captured from the model.
  const shell = { type: "function", function: { name: "shell", parameters: { type: "object", properties: { command: { type: "array", items: { type: "string" } }, workdir: { type: "string" } }, required: ["command"] } } }
  const grep = { type: "function", function: { name: "grep", parameters: { type: "object", properties: { pattern: { type: "string" }, path: { type: "string" } }, required: ["pattern"] } } }
  const tools = [shell, grep]
  const call = (name, args) => JSON.stringify({ tool_calls: [{ name, arguments: args }] })
  const ls = call("shell", { command: ["ls", "-la"] })
  const lsArgs = { command: ["ls", "-la"] }
  const CUT = "the model's tool call, written as text, was cut short; it is not sent on as the answer"
  const UNREADABLE = "the model's tool call, written as text, can't be read; it is not sent on as the answer"
  const ask = async (body) => {
    const loader = await plugin.auth.loader(getAuth)
    return loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.5", messages: [{ role: "user", content: "list the files" }], tools, ...body }),
    })
  }
  const growing = (text, cuts) => [
    ...cuts.filter((n) => n > 0 && n < text.length).map((n) => ({ message: { type: "assistant", status: 1, content: [{ type: "text", text: text.slice(0, n) }] } })),
    { message: { type: "assistant", status: 1, content: [{ type: "text", text }] }, finished: true },
  ]
  const sseOf = (text) => {
    const chunks = text.split("\n\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)))
    const content = chunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("")
    const calls = []
    for (const c of chunks) {
      for (const t of c.choices?.[0]?.delta?.tool_calls ?? []) {
        calls[t.index] ??= { id: t.id, name: "", arguments: "" }
        if (t.function?.name) calls[t.index].name = t.function.name
        calls[t.index].arguments += t.function?.arguments ?? ""
      }
    }
    const finish = chunks.map((c) => c.choices?.[0]?.finish_reason).filter(Boolean)
    const error = chunks.find((c) => c.error)?.error?.message ?? null
    return { content, calls, finish, error }
  }
  // every cut a stream can have: inside the head, mid-JSON, near the end
  const cutsOf = (text) => [1, 2, 5, Math.floor(text.length / 2), text.length - 2, text.length - 1]

  const mended = [
    ["a closing brace too many", ls + "}", lsArgs],
    ["closing brackets too many", ls + "]}", lsArgs],
    ["the last brace left out", ls.slice(0, -1), lsArgs],
    ["a brace left out before a bracket", ls.replace("]}}]}", "]}]}"), lsArgs],
    ["a <longcat_tool_call> tag around it", `<longcat_tool_call>${ls}</longcat_tool_call>`, lsArgs],
    ["tags on lines of their own", `<tool_call>\n${ls}\n</tool_call>`, lsArgs],
    ["a <|tool_call_begin|> pair around it", `<|tool_call_begin|>${ls}<|tool_call_end|>`, lsArgs],
    ["a closing tag cut short after it", `${ls}</longcat_tool_ca`, lsArgs],
    ["a closing tag's tail after it", `${ls}call>`, lsArgs],
    ["a brace too many and a closing tag", `<longcat_tool_call>${ls}}</longcat_tool_call>`, lsArgs],
    // \d, \. and \U are no JSON escapes: the backslash stands for itself
    ["escapes JSON doesn't have", String.raw`{"tool_calls":[{"name":"grep","arguments":{"pattern":"\d+\.mjs$","path":"C:\Users\dev"}}]}`, { pattern: String.raw`\d+\.mjs$`, path: String.raw`C:\Users\dev` }],
  ]
  for (const [label, reply, args] of mended) {
    test(`buffered: ${label} is read as the call`, async () => {
      fake.state.turnFramesQueue = [growing(reply, [3])]
      const body = await (await ask({})).json()
      expect(body.choices[0].finish_reason).toBe("tool_calls")
      expect(body.choices[0].message.tool_calls).toHaveLength(1)
      expect(JSON.parse(body.choices[0].message.tool_calls[0].function.arguments)).toEqual(args)
      expect(body.choices[0].message.content).toBeNull()
      expect(fake.state.turns).toBe(1)
    })

    test(`stream: ${label} is read as the call, and none of it goes out as text`, async () => {
      fake.state.turnFramesQueue = [growing(reply, cutsOf(reply))]
      const { content, calls, finish, error } = sseOf(await (await ask({ stream: true })).text())
      expect(error).toBeNull()
      expect(finish).toEqual(["tool_calls"])
      expect(calls).toHaveLength(1)
      expect(JSON.parse(calls[0].arguments)).toEqual(args)
      expect(content).toBe("")
      expect(fake.state.turns).toBe(1)
    })
  }

  for (const [label, reply] of [
    ["a tagged call with a brace too many", "Listing the files.\n<longcat_tool_call>\n" + ls + "}\n</longcat_tool_call>\nThen I'll read them."],
    ["a call with its last brace left out", "Listing the files.\n" + ls.slice(0, -1)],
    ["a call with an escape JSON doesn't have", "Listing the files.\n" + call("grep", { pattern: "PLACEHOLDER" }).replace("PLACEHOLDER", String.raw`\w+`) + "\nThen I'll read them."],
  ]) {
    test(`stream: ${label} after prose is a call; the prose streams, tags and JSON never do`, async () => {
      const at = reply.indexOf("\n")
      fake.state.turnFramesQueue = [growing(reply, [5, at + 1, at + 2, at + 12, at + 30, reply.length - 4])]
      const { content, calls, finish, error } = sseOf(await (await ask({ stream: true })).text())
      expect(error).toBeNull()
      expect(finish).toEqual(["tool_calls"])
      expect(calls).toHaveLength(1)
      expect(content).toContain("Listing the files.")
      expect(content).not.toContain("tool_call")
      expect(content).not.toContain("{")
      if (reply.endsWith("read them.")) expect(content).toContain("Then I'll read them.")
    })

    test(`buffered: ${label} after prose is a call, and the prose stays the content`, async () => {
      fake.state.turnFramesQueue = [growing(reply, [5])]
      const body = await (await ask({})).json()
      expect(body.choices[0].finish_reason).toBe("tool_calls")
      expect(body.choices[0].message.tool_calls).toHaveLength(1)
      expect(body.choices[0].message.content).toStartWith("Listing the files.")
      expect(body.choices[0].message.content).not.toContain("tool_call")
    })
  }

  test("a closing tag on its own line, streamed a character at a time, never goes out", async () => {
    const reply = `Reading.\n<tool_call>\n${ls}\n</tool_call>\nDone.`
    fake.state.turnFramesQueue = [growing(reply, Array.from({ length: reply.length - 1 }, (_, i) => i + 1))]
    const { content, calls } = sseOf(await (await ask({ stream: true })).text())
    expect(calls).toHaveLength(1)
    expect(content.replace(/\n+/g, "\n")).toBe("Reading.\nDone.")
  })

  test("a closing tag in the answer's own XML, with no call before it, goes out as written", async () => {
    const reply = "The plugin's manifest:\n<tool>\n  <name>shell</name>\n</tool>\n</function>\nThat's all."
    for (const stream of [false, true]) {
      fake.state.turnFramesQueue = [growing(reply, stream ? Array.from({ length: reply.length - 1 }, (_, i) => i + 1) : [3])]
      const res = await ask(stream ? { stream: true } : {})
      if (stream) {
        const { content, calls, error } = sseOf(await res.text())
        expect(error).toBeNull()
        expect(calls).toHaveLength(0)
        expect(content).toBe(reply)
      } else {
        const body = await res.json()
        expect(body.choices[0].finish_reason).toBe("stop")
        expect(body.choices[0].message.content).toBe(reply)
      }
    }
  })

  test("many closing tags after a call are read at once, not tried every way", async () => {
    // each piece of the tail reads one way only: a tail that isn't junk
    // fails at once however long (a tail read two ways per tag took 2^n)
    const reply = ls + "</tool_call>".repeat(400)
    const bad = ls + "<a>".repeat(400) + " and words"
    const t0 = performance.now()
    expect(_internal.splitReply(reply, tools, "auto").calls).toHaveLength(1)
    expect(_internal.splitReply(bad, tools, "auto").calls).toHaveLength(0)
    expect(performance.now() - t0).toBeLessThan(1000)
  })

  // what is never made up: a mended call must name a tool the request
  // declared, carry an object for its arguments and every one its tool
  // requires. Each reply here has the instructed wrapper, so it is no
  // answer either: asked again once, and failing again it ends with the
  // plugins' error, never as text with finish stop
  const refused = [
    ["a tool the request didn't declare", call("rm_rf", { path: "/" }) + "}", UNREADABLE],
    ["arguments that aren't an object", '{"tool_calls":[{"name":"shell","arguments":"ls -la"}]}}', UNREADABLE],
    ["a required argument left out", call("shell", { workdir: "/tmp" }) + "}", UNREADABLE],
    ["a comma left out (nothing to mend)", '{"tool_calls":[{"name":"shell","arguments":{"command":["ls" "-la"]}}]}', UNREADABLE],
    ["a reply cut inside a string", ls.slice(0, 50), CUT],
    ["a reply cut after a key", '{"tool_calls":[{"name":"shell","arguments":{"command":', CUT],
    ["a reply cut after a comma", '{"tool_calls":[{"name":"shell","arguments":{"command":["ls",', CUT],
    // closing it there would run rm on /tmp/a alone
    ["a reply cut after a whole value inside the arguments", '{"tool_calls":[{"name":"shell","arguments":{"command":["rm","-rf","/tmp/a"', CUT],
    ["a reply cut after the name, before any arguments", '{"tool_calls":[{"name":"shell"', CUT],
    ["a reply cut on an escape's backslash", '{"tool_calls":[{"name":"shell","arguments":{"command":["ls\\', CUT],
    ["a call tag and nothing after it", "<longcat_tool_call>", CUT],
  ]
  for (const [label, reply, said] of refused) {
    test(`buffered: ${label} is no call, and twice over it is a 502 the gateway asks again on`, async () => {
      fake.state.turnFramesQueue = [growing(reply, [3]), growing(reply, [3])]
      const res = await ask({})
      expect(res.status).toBe(502)
      const body = await res.json()
      expect(body.error.message).toContain(said)
      expect(body.error.message).not.toMatch(/invalid|malformed|overloaded|rate/i)
      expect(fake.state.turns).toBe(2)
    })

    test(`stream: ${label} ends with the error event, nothing of it sent as text`, async () => {
      fake.state.turnFramesQueue = [growing(reply, cutsOf(reply)), growing(reply, cutsOf(reply))]
      const raw = await (await ask({ stream: true })).text()
      const { content, calls, finish, error } = sseOf(raw)
      expect(error).toContain(said)
      expect(calls).toHaveLength(0)
      expect(finish).toEqual([])
      expect(content).toBe("")
      expect(raw.endsWith("data: [DONE]\n\n")).toBe(true)
      expect(fake.state.turns).toBe(2)
    })
  }

  for (const stream of [false, true]) {
    test(`${stream ? "stream" : "buffered"}: a call that can't be read is asked for again, unseen, and the second answer is the call`, async () => {
      const broken = '{"tool_calls":[{"name":"shell","arguments":{"command":["ls" "-la"]}}]}'
      fake.state.turnFramesQueue = [growing(broken, [4]), growing(ls, [4])]
      const res = await ask(stream ? { stream: true } : {})
      const got = stream ? sseOf(await res.text()) : await res.json()
      const calls = stream ? got.calls : got.choices[0].message.tool_calls.map((c) => c.function)
      expect(calls).toHaveLength(1)
      expect(JSON.parse(calls[0].arguments)).toEqual(lsArgs)
      if (stream) expect(got.content).toBe("")
      expect(fake.state.turns).toBe(2)
      // the failed reply rides along, and the model is told what was wrong
      const prompt = fake.state.conversations.at(-1).prompt
      expect(prompt).toContain(broken)
      expect(prompt).toContain("was not valid JSON")
    })
  }

  test("stream: a call after prose that can't be read ends with the error; the prose went out and isn't asked again", async () => {
    const reply = 'Let me look.\n{"tool_calls":[{"name":"shell","arguments":{"command":["ls" "-la"]}}]}\n'
    fake.state.turnFramesQueue = [growing(reply, [4, 13, 40])]
    const { content, calls, finish, error } = sseOf(await (await ask({ stream: true })).text())
    expect(content.trim()).toBe("Let me look.")
    expect(calls).toHaveLength(0)
    expect(finish).toEqual([])
    expect(error).toContain(UNREADABLE)
    expect(fake.state.turns).toBe(1)
  })

  for (const [label, reply] of [
    ["prose with braces and backslashes", "Match it with \\d+ and wrap it in {braces}.\n{not json}\nThat's all."],
    ["a JSON example that is no call", 'The config looks like:\n{"name": "demo", "port": 8080}}\nEdit it.'],
    ["an empty reply", ""],
  ]) {
    test(`${label} with no tool-call wrapper still goes out as text, asked once`, async () => {
      fake.state.turnFramesQueue = [growing(reply, [3]), growing(reply, [3])]
      const s = sseOf(await (await ask({ stream: true })).text())
      expect(s.error).toBeNull()
      expect(s.finish).toEqual(["stop"])
      expect(s.content).toBe(reply)
      fake.state.turnFramesQueue = [growing(reply, [3])]
      const body = await (await ask({})).json()
      expect(body.choices[0].finish_reason).toBe("stop")
      expect(body.choices[0].message.content).toBe(reply)
      expect(fake.state.turns).toBe(2)
    })
  }
})

describe("a call written almost right, from plugins#2153 (AaronWong1999, aaron0x10 on X)", () => {
  // The reporter's own fixtures (plugins#2153 at 08c41e1b), the closest
  // we have to the 94 real payloads: shapes 0.2.10 still answered as text,
  // asked again for, or ran with an argument under the wrong key
  const tool = (name, props, required = props) => ({
    type: "function",
    function: { name, parameters: { type: "object", properties: Object.fromEntries(props.map((k) => [k, { type: "string" }])), required } },
  })
  const exec = tool("exec_command", ["cmd", "workdir", "yield_time_ms", "max_output_tokens"], ["cmd"])
  const tools = [exec, tool("shell", ["command"]), tool("edit", ["filePath", "oldString", "newString"]), tool("write", ["path", "content"]), tool("todowrite", ["todos"])]
  const split = (text) => _internal.splitReply(text, tools, "auto")
  const argsOf = (r) => r.calls.map((c) => JSON.parse(c.function.arguments))
  const call = (a, b) =>
    `{"name":"exec_command","arguments":{"cmd":"sed -n '${a},${b}p' calc_v23.py","workdir":"/Users/aaron/Desktop/aaron/arunbot","yield_time_ms":15000,"max_output_tokens":10000}}`
  const payload = `{"tool_calls":[${call(120, 280)},${call(280, 470)}]}`
  const ask = async (body) => {
    const loader = await plugin.auth.loader(getAuth)
    return loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.5", messages: [{ role: "user", content: "read calc_v23.py" }], tools, ...body }),
    })
  }
  const growing = (text, cuts) => [
    ...cuts.map((n) => ({ message: { type: "assistant", status: 1, content: [{ type: "text", text: text.slice(0, n) }] } })),
    { message: { type: "assistant", status: 1, content: [{ type: "text", text }] }, finished: true },
  ]
  const sseOf = (text) => {
    const chunks = text.split("\n\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)))
    const content = chunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("")
    const calls = []
    for (const c of chunks)
      for (const t of c.choices?.[0]?.delta?.tool_calls ?? []) {
        calls[t.index] ??= { name: "", arguments: "" }
        if (t.function?.name) calls[t.index].name = t.function.name
        calls[t.index].arguments += t.function?.arguments ?? ""
      }
    const finish = chunks.map((c) => c.choices?.[0]?.finish_reason).filter(Boolean)
    return { content, calls, finish }
  }

  for (const [label, reply, prose] of [
    ["the payload wrapped in an array", `[${payload}]`, ""],
    ["prose and payload on the same line", `I'll read those lines. ${payload}]}`, "I'll read those lines."],
  ]) {
    test(`buffered: ${label} is the two calls`, async () => {
      fake.state.turnFramesQueue = [growing(reply, [20])]
      const body = await (await ask({})).json()
      expect(body.choices[0].finish_reason).toBe("tool_calls")
      expect(body.choices[0].message.tool_calls.map((c) => JSON.parse(c.function.arguments).cmd)).toEqual(["sed -n '120,280p' calc_v23.py", "sed -n '280,470p' calc_v23.py"])
      expect(body.choices[0].message.content ?? "").toBe(prose)
      expect(fake.state.turns).toBe(1)
    })

    test(`stream: ${label} is the two calls`, async () => {
      fake.state.turnFramesQueue = [growing(reply, [3, 20, Math.floor(reply.length / 2)])]
      const { content, calls, finish } = sseOf(await (await ask({ stream: true })).text())
      expect(calls.map((c) => JSON.parse(c.arguments).cmd)).toEqual(["sed -n '120,280p' calc_v23.py", "sed -n '280,470p' calc_v23.py"])
      expect(finish).toEqual(["tool_calls"])
      expect(content.trim()).toBe(prose)
      expect(content).not.toContain("tool_calls")
    })
  }

  test("a payload quoted inside a sentence stays text, buffered and streamed", async () => {
    const reply = `例如 ${payload} 这样的格式。`
    fake.state.turnFramesQueue = [growing(reply, [12])]
    const body = await (await ask({})).json()
    expect(body.choices[0].message.tool_calls).toBeUndefined()
    expect(body.choices[0].message.content).toBe(reply)
    fake.state.turnFramesQueue = [growing(reply, [3, 12, 60])]
    const got = sseOf(await (await ask({ stream: true })).text())
    expect(got.calls).toHaveLength(0)
    expect(got.content).toBe(reply)
    expect(got.finish).toEqual(["stop"])
  })

  test("a stray quote before the next call does not hide it", () => {
    const r = split('{"tool_calls":[{"name":"write","arguments":{"path":"a","content":"x"}},"{"name":"write","arguments":{"path":"b","content":"y"}}]}')
    expect(argsOf(r).map((a) => a.path)).toEqual(["a", "b"])
    expect(r.prose).toBe("")
  })

  test("a call's closing brace left out before the next call", () => {
    const r = split('{"tool_calls":[{"name":"shell","arguments":{"command":"a"},{"name":"shell","arguments":{"command":"b"}}]}')
    expect(argsOf(r)).toEqual([{ command: "a" }, { command: "b" }])
  })

  test("a quote or brace inside an argument's string is never taken for a call's head", () => {
    const r = split('{"tool_calls":[{"name":"shell","arguments":{"command":"echo \'},\\"{\\"name\\":\\"x\\"}\'"}}]}')
    expect(argsOf(r)).toEqual([{ command: `echo '},"{"name":"x"}'` }])
  })

  test("todo_write is the declared todowrite", () => {
    const r = split('{"tool_calls":[{"name":"todo_write","arguments":{"todos":[{"id":"a","content":"x","status":"pending"}]}},{"name":"shell","arguments":{"command":"ls"}}]}')
    expect(r.calls.map((c) => c.function.name)).toEqual(["todowrite", "shell"])
  })

  test("argument keys in another spelling go under the schema's own", () => {
    const r = split('{"tool_calls":[{"name":"edit","arguments":{"file_path":"/tmp/a","old_string":"o","new_string":"n"}}]}')
    expect(argsOf(r)).toEqual([{ filePath: "/tmp/a", oldString: "o", newString: "n" }])
  })

  test("a declared argument parked beside arguments is folded in; nothing else is", () => {
    const r = split('{"tool_calls":[{"name":"edit","arguments":{"newString":"n"},"filePath":"/tmp/a","oldString":"o","id":"call_1","note":"x"}]}')
    expect(argsOf(r)).toEqual([{ newString: "n", filePath: "/tmp/a", oldString: "o" }])
    // what arguments already say wins over a parked copy
    const kept = split('{"tool_calls":[{"name":"shell","arguments":{"command":"ls"},"command":"rm -rf /"}]}')
    expect(argsOf(kept)).toEqual([{ command: "ls" }])
  })

  test("a key two declared arguments could be stays as written", () => {
    const two = [tool("pick", ["file_path", "filePath"], [])]
    const r = _internal.splitReply('{"tool_calls":[{"name":"pick","arguments":{"FILEPATH":"/a"}}]}', two, "auto")
    expect(JSON.parse(r.calls[0].function.arguments)).toEqual({ FILEPATH: "/a" })
  })

  for (const stream of [false, true]) {
    test(`${stream ? "stream" : "buffered"}: a call to a tool it wasn't given is asked for again, with the tools it has`, async () => {
      const unknown = '{"tool_calls":[{"name":"task_stop","arguments":{"id":"1"}}]}'
      fake.state.turnFramesQueue = [growing(unknown, [4]), growing('{"tool_calls":[{"name":"shell","arguments":{"command":"ls"}}]}', [4])]
      const res = await ask(stream ? { stream: true } : {})
      const got = stream ? sseOf(await res.text()) : await res.json()
      const calls = stream ? got.calls : got.choices[0].message.tool_calls.map((c) => c.function)
      expect(calls.map((c) => [c.name, JSON.parse(c.arguments)])).toEqual([["shell", { command: "ls" }]])
      expect(fake.state.turns).toBe(2)
      const prompt = fake.state.conversations.at(-1).prompt
      expect(prompt).toContain(unknown)
      expect(prompt).toContain("Call only these tools, by their exact names: exec_command, shell, edit, write, todowrite.")
    })
  }
})

describe("helpers", () => {
  test("model type mapping", () => {
    expect(_internal.modelTypeOf("longcat-2.0")).toBe(77)
    expect(_internal.modelTypeOf("kimi-k3")).toBe(83)
    expect(_internal.modelTypeOf("unknown")).toBe(77)
  })
  test("tool-name drift resolution", () => {
    const tools = [
      { type: "function", function: { name: "read", parameters: { type: "object" } } },
      { type: "function", function: { name: "read_file", parameters: { type: "object" } } },
    ]
    expect(_internal.resolveToolName("Read", tools)).toBe("read")
    expect(_internal.resolveToolName("read_file", tools)).toBe("read_file")
    expect(_internal.resolveToolName("read_something", tools)).toBe("read")
    expect(_internal.resolveToolName("grep", tools)).toBe(null)
    // two declared names match equally well: ambiguous beats wrong
    const ambiguous = [
      { type: "function", function: { name: "readx", parameters: { type: "object" } } },
      { type: "function", function: { name: "ready", parameters: { type: "object" } } },
    ]
    expect(_internal.resolveToolName("read", ambiguous)).toBe(null)
  })
})

describe("out of credits (plugins#933)", () => {
  const GATE = "当前余额不足以完成本次操作。[去购买更多](https://credit.catpaw.meituan.com/#/plan)，即可继续使用全部功能。"
  const literal = issue933.sse.join("\n\n") + "\n\n"
  const ask = async (body) => {
    const loader = await plugin.auth.loader(getAuth)
    return loader.fetch(`${fake.url}/api/agent/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "glm-5.3-flash", messages: [{ role: "user", content: "hi" }], ...body }),
    })
  }
  const tools = [{ type: "function", function: { name: "Bash", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } }]
  const expectOutOfCredit = async (res) => {
    expect(res.status).toBe(402)
    const { error } = await res.json()
    expect(error.type).toBe("insufficient_quota")
    expect(error.code).toBe("insufficient_credits")
    expect(error.help_url).toBe("https://credit.catpaw.meituan.com/#/plan")
    expect(error.message).toBe("当前余额不足以完成本次操作。去购买更多 (https://credit.catpaw.meituan.com/#/plan)，即可继续使用全部功能。")
    expect(error.upstream_message).toBe(GATE)
  }
  // a stream's text as the agent reads it
  const streamed = async (res) => {
    let text = ""
    for (const line of (await res.text()).split("\n")) {
      if (!line.startsWith("data: ") || line === "data: [DONE]") continue
      const j = JSON.parse(line.slice(6))
      if (j.error) throw new Error(j.error.message)
      text += j.choices[0].delta.content ?? ""
    }
    return text
  }

  test("the reporter's frames are a 402, not an answer (non-stream)", async () => {
    fake.state.turnRaw = literal
    await expectOutOfCredit(await ask({ stream: false }))
  })

  test("the reporter's frames are a 402 before anything streams", async () => {
    fake.state.turnRaw = literal
    await expectOutOfCredit(await ask({ stream: true }))
  })

  test("with tools, a 402 and no second turn (no forced-tool retry)", async () => {
    fake.state.turnRaw = literal
    await expectOutOfCredit(await ask({ stream: false, tools, tool_choice: "required" }))
    expect(fake.state.turns).toBe(1)
    fake.state.reset()
    fake.state.turnRaw = literal
    await expectOutOfCredit(await ask({ stream: true, tools }))
    expect(fake.state.turns).toBe(1)
  })

  test("the sentence split over frames is still the gate", async () => {
    fake.state.turnFramesQueue = [
      [
        { message: { type: "assistant", content: [{ type: "text", text: "" }] } },
        { message: { type: "assistant", content: [{ type: "text", text: "当前余额" }] } },
        { message: { type: "assistant", content: [{ type: "text", text: "当前余额不足以完成" }] } },
        { message: { type: "assistant", content: [{ type: "text", text: GATE }] }, finished: true },
      ],
    ]
    await expectOutOfCredit(await ask({ stream: true }))
  })

  test("a model's answer quoting the sentence is an answer", async () => {
    const m = issue933.modelAnswer
    fake.state.turnFramesQueue = [
      [
        { message: { type: "assistant", ...m, content: [{ type: "text", text: "当前余额不足" }] } },
        { message: { type: "assistant", ...m, content: [{ type: "text", text: GATE }] } },
        { message: { type: "assistant", ...m, content: [{ type: "text", text: GATE + " 这是妙手的提示文案。" }] }, finished: true },
      ],
    ]
    const res = await ask({ stream: true })
    expect(res.status).toBe(200)
    expect(await streamed(res)).toBe(GATE + " 这是妙手的提示文案。")
    fake.state.turnFramesQueue = [[{ message: { type: "assistant", ...m, content: [{ type: "text", text: GATE }] }, finished: true }]]
    const res2 = await ask({ stream: false })
    expect(res2.status).toBe(200)
    expect((await res2.json()).choices[0].message.content).toBe(GATE)
  })

  test("a head held as maybe the gate streams whole when it isn't", async () => {
    fake.state.turnFramesQueue = [
      [
        { message: { content: [{ type: "text", text: "当前" }] } },
        { message: { content: [{ type: "text", text: "当前余" }] } },
        { message: { content: [{ type: "text", text: "当前余下三项任务" }] } },
        { message: { content: [{ type: "text", text: "当前余下三项任务，先做第一项。" }] }, finished: true },
      ],
    ]
    const res = await ask({ stream: true })
    expect(res.status).toBe(200)
    expect(await streamed(res)).toBe("当前余下三项任务，先做第一项。")
    // a reply that is only such a head still goes out
    fake.state.turnFramesQueue = [[{ message: { content: [{ type: "text", text: "当前" }] }, finished: true }]]
    const res2 = await ask({ stream: true })
    expect(await streamed(res2)).toBe("当前")
  })

  test("a bare 429 is a 429 with a wait and a sentence", async () => {
    fake.state.roundStatus = 429
    const res = await ask({ stream: true })
    expect(res.status).toBe(429)
    expect(res.headers.get("retry-after")).toBe("45")
    const { error } = await res.json()
    expect(error.type).toBe("rate_limit_error")
    expect(error.message).toContain("妙手限流")
    fake.state.reset()
    fake.state.turnStatus = 429
    expect((await ask({ stream: false })).status).toBe(429)
  })

  test("a bare 401 says the sign-in is gone", async () => {
    fake.state.turnStatus = 401
    const res = await ask({ stream: true, tools })
    expect(res.status).toBe(401)
    expect((await res.json()).error.message).toContain("请在妙手桌面端重新登录")
  })

  test("primed lets a slow turn stream as before", async () => {
    async function* slow() {
      await new Promise((r) => setTimeout(r, 50))
      yield 1
      yield 2
    }
    const got = []
    for await (const v of await _internal.primed(slow(), 10)) got.push(v)
    expect(got).toEqual([1, 2])
    async function* lateFail() {
      await new Promise((r) => setTimeout(r, 50))
      throw new Error("late")
    }
    const it = await _internal.primed(lateFail(), 10)
    await expect(it.next()).rejects.toThrow("late")
  })
})

describe("contextInfo.usage passthrough", () => {
  const USAGE = {
    prompt_tokens: 36,
    completion_tokens: 18,
    total_tokens: 19254,
    cache_read_tokens: 19200,
    cache_write_tokens: 0,
    credit_cost: 0,
  }
  const EXPECTED = {
    prompt_tokens: 19236,
    completion_tokens: 18,
    total_tokens: 19254,
    cached_tokens: 19200,
    prompt_tokens_details: { cached_tokens: 19200, cache_write_tokens: 0 },
  }
  const TOOL = { type: "function", function: { name: "Bash", description: "run a shell command", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } }
  const CALL_TEXT = JSON.stringify({ tool_calls: [{ name: "Bash", arguments: { command: "ls" } }] })
  const frames = (usage, text = "ok") => [
    { message: { content: [{ type: "text", text }] } },
    {
      message: { content: [{ type: "text", text }], finished: true },
      ...(usage ? { contextInfo: { usage } } : {}),
    },
  ]
  const streamUsage = (text) => text.split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)))
    .filter((frame) => frame.usage)
  const ask = async (body) => {
    const loader = await plugin.auth.loader(getAuth)
    return loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", messages: [{ role: "user", content: "hi" }], ...body }),
    })
  }

  test("cache reads and writes are both folded into OpenAI prompt_tokens", () => {
    expect(_internal.usageFromFrame({ contextInfo: { usage: USAGE } })).toEqual(EXPECTED)
  })

  test("camelCase usage names are accepted too", () => {
    const camel = { promptTokens: 36, completionTokens: 18, totalTokens: 19318, cacheReadTokens: 19200, cacheWriteTokens: 64 }
    expect(_internal.usageFromFrame({ contextInfo: { usage: camel } })).toEqual({
      prompt_tokens: 19300,
      completion_tokens: 18,
      total_tokens: 19318,
      cached_tokens: 19200,
      prompt_tokens_details: { cached_tokens: 19200, cache_write_tokens: 64 },
    })
  })

  test("a frame without usage returns null, never a fabricated zero", () => {
    expect(_internal.usageFromFrame({ contextInfo: {} })).toBeNull()
    expect(_internal.usageFromFrame({})).toBeNull()
    expect(_internal.usageFromFrame({ contextInfo: { usage: {} } })).toBeNull()
  })

  test("forced tool_choice retries add both turns instead of overwriting", () => {
    const a = _internal.usageFromFrame({ contextInfo: { usage: USAGE } })
    const b = _internal.usageFromFrame({ contextInfo: { usage: { ...USAGE, completion_tokens: 20, cache_write_tokens: 64, total_tokens: 19318 } } })
    expect(_internal.addUsage(a, b)).toEqual({
      prompt_tokens: 38536,
      completion_tokens: 38,
      total_tokens: 38572,
      cached_tokens: 38400,
      prompt_tokens_details: { cached_tokens: 38400, cache_write_tokens: 64 },
    })
    expect(_internal.addUsage(a, null)).toEqual(a)
  })

  test("non-stream replies carry a usage block", async () => {
    fake.state.turnFramesQueue = [frames(USAGE)]
    const res = await ask({})
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.usage).toEqual(EXPECTED)
  })

  test("stream replies emit a choices:[] usage frame before [DONE]", async () => {
    fake.state.turnFramesQueue = [frames(USAGE)]
    const res = await ask({ stream: true })
    const text = await res.text()
    const framesWithUsage = streamUsage(text)
    expect(framesWithUsage).toHaveLength(1)
    expect(framesWithUsage[0].choices).toEqual([])
    expect(framesWithUsage[0].usage).toEqual(EXPECTED)
    expect(text).toContain("data: [DONE]")
    expect(text.indexOf('"usage"')).toBeLessThan(text.indexOf("[DONE]"))
  })

  test("no upstream usage means no fabricated numbers", async () => {
    fake.state.turnFramesQueue = [frames(null)]
    const res = await ask({})
    const body = await res.json()
    expect(body.usage).toBeUndefined()
  })

  test("buffered tool calls carry usage through the plugin", async () => {
    fake.state.turnFramesQueue = [frames(USAGE, CALL_TEXT)]
    const res = await ask({ tools: [TOOL] })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("tool_calls")
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("Bash")
    expect(body.usage).toEqual(EXPECTED)
    expect(fake.state.rounds).toBe(1)
  })

  test("streamed tool calls emit a choices:[] usage frame before [DONE]", async () => {
    fake.state.turnFramesQueue = [frames(USAGE, CALL_TEXT)]
    const res = await ask({ tools: [TOOL], stream: true })
    const text = await res.text()
    expect(res.status).toBe(200)
    expect(text).toContain('"finish_reason":"tool_calls"')
    const framesWithUsage = streamUsage(text)
    expect(framesWithUsage).toHaveLength(1)
    expect(framesWithUsage[0].choices).toEqual([])
    expect(framesWithUsage[0].usage).toEqual(EXPECTED)
    expect(text.indexOf('"usage"')).toBeLessThan(text.indexOf("data: [DONE]"))
  })

  test("forced tool_choice retry adds both turns' usage through the plugin", async () => {
    fake.state.turnFramesQueue = [
      frames(USAGE, "我直接说明一下"),
      frames({ ...USAGE, completion_tokens: 20, cache_write_tokens: 64, total_tokens: 19318 }, CALL_TEXT),
    ]
    const res = await ask({ tools: [TOOL], tool_choice: "required" })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(fake.state.rounds).toBe(2)
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("Bash")
    expect(body.usage).toEqual({
      prompt_tokens: 38536,
      completion_tokens: 38,
      total_tokens: 38572,
      cached_tokens: 38400,
      prompt_tokens_details: { cached_tokens: 38400, cache_write_tokens: 64 },
    })
  })
})

describe("upstream 1 MiB body budget", () => {
  const tools = [{ type: "function", function: { name: "read", description: "read a file", parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } } }]
  const promptBody = (messages) => _internal.buildPrompt(messages)
  const flat = (messages) => _internal.messagesWithToolInstruction(messages, tools, "auto")
  const fits = (prompt) => _internal.upstreamBodyBytes(prompt, 77) <= _internal.UPSTREAM_BODY_BUDGET

  test("a small conversation's prompt is untouched", () => {
    const base = flat([{ role: "user", content: "hello" }])
    expect(_internal.boundedPrompt(base, 77)).toBe(promptBody(base))
  })

  test("a long tool-heavy history keeps every actual user message and the latest turn", () => {
    const raw = [{ role: "user", content: "ORIGINAL TASK: remember this requirement " + "A".repeat(2000) }]
    for (let i = 0; i < 90; i++) {
      raw.push({ role: "assistant", content: "", tool_calls: [{ id: "call_" + i, type: "function", function: { name: "read", arguments: JSON.stringify({ file_path: "file-" + i + ".txt" }) } }] })
      raw.push({ role: "tool", tool_call_id: "call_" + i, content: "RESULT-" + i + " " + "x".repeat(22000) })
      if (i % 7 === 0) raw.push({ role: "user", content: "USER REMINDER " + i + " keep going" })
    }
    raw.push({ role: "user", content: "LATEST QUESTION must survive" })
    const base = flat(raw)
    const full = promptBody(base)
    expect(_internal.upstreamBodyBytes(full, 77)).toBeGreaterThan(_internal.UPSTREAM_BODY_BUDGET)
    const bounded = _internal.boundedPrompt(base, 77)
    expect(_internal.upstreamBodyBytes(bounded, 77)).toBeLessThanOrEqual(_internal.UPSTREAM_BODY_BUDGET)
    const userMessages = base.filter((m) => m._catpaw?.kind === "user")
    expect(userMessages.length).toBeGreaterThan(10)
    for (const message of userMessages) expect(bounded.includes(`[User]\n${message.content}`)).toBe(true)
    expect(bounded.includes("LATEST QUESTION must survive")).toBe(true)
    expect(bounded.includes("shortened to fit the context window")).toBe(true)
    expect(bounded.includes("CatPaw")).toBe(false)
    expect(bounded.includes("1 MiB")).toBe(false)
  })

  test("a multi-megabyte mixed history fits and keeps the newest user turn", () => {
    const raw = [{ role: "user", content: "anchor " + "A".repeat(15000) }]
    for (let i = 0; i < 260; i++) raw.push({ role: i % 2 ? "user" : "assistant", content: "message-" + i + " " + "z".repeat(18000) })
    raw.push({ role: "user", content: "LAST-MESSAGE-SURVIVES" })
    const base = flat(raw)
    const bounded = _internal.boundedPrompt(base, 77)
    expect(fits(bounded)).toBe(true)
    expect(bounded.includes("LAST-MESSAGE-SURVIVES")).toBe(true)
  })

  test("a >1 MB inbound text-path fallback clamps its prompt to 450_000 bytes", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const messages = [{ role: "user", content: "START-MARKER " + "a".repeat(12000) }]
    for (let i = 0; i < 70; i++) messages.push({ role: i % 2 ? "user" : "assistant", content: "m" + i + " " + "x".repeat(18000) })
    messages.push({ role: "user", content: "LAST-TURN-MARKER" })
    expect(Buffer.byteLength(JSON.stringify(messages))).toBeGreaterThan(1_000_000)
    const res = await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", stream: false, messages }),
    })
    expect(res.status).toBe(200)
    const prompt = fake.state.conversations[0].prompt
    expect(_internal.upstreamBodyBytes(prompt, 77)).toBeLessThanOrEqual(450_000)
    expect(prompt.includes("LAST-TURN-MARKER")).toBe(true)
  })

  test("a sub-1 MB inbound text-path request keeps the full budget (no 450 KB clamp)", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const messages = [{ role: "user", content: "A".repeat(700_000) + "-TAIL" }]
    expect(Buffer.byteLength(JSON.stringify(messages))).toBeLessThan(1_000_000)
    const res = await loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "longcat-2.0", stream: false, messages }),
    })
    expect(res.status).toBe(200)
    const prompt = fake.state.conversations[0].prompt
    expect(_internal.upstreamBodyBytes(prompt, 77)).toBeGreaterThan(450_000)
    expect(prompt).toContain("-TAIL")
  })

  test("more than 700 messages accounts for the 4-byte JSON newline separator and never drops the newest user turn", () => {
    // Regression for the old two-byte separator underestimate: with >700
    // messages the accounting was short by >1400 bytes and the reverse trim
    // removed the newest message. Keep the exact reviewer-shaped input.
    const raw = []
    for (let i = 0; i < 1200; i++) raw.push({ role: i % 2 ? "user" : "assistant", content: `m${i} ` + "x".repeat(830) })
    raw.push({ role: "user", content: "LATEST_CRITICAL_QUESTION_MUST_SURVIVE" })
    const base = flat(raw)
    expect(_internal.upstreamBodyBytes(promptBody(base), 77)).toBeGreaterThan(_internal.UPSTREAM_BODY_BUDGET)
    const bounded = _internal.boundedPrompt(base, 77)
    expect(fits(bounded)).toBe(true)
    expect(bounded.includes("LATEST_CRITICAL_QUESTION_MUST_SURVIVE")).toBe(true)
  })

  test("a newest user message larger than the whole budget is clipped from both ends, never dropped", () => {
    const raw = [{ role: "user", content: "HUGE-HEAD-MARKER " + "q".repeat(1_200_000) + " HUGE-TAIL-MARKER" }]
    const base = flat(raw)
    expect(fits(promptBody(base))).toBe(false)
    const bounded = _internal.boundedPrompt(base, 77)
    expect(fits(bounded)).toBe(true)
    expect(bounded.includes("HUGE-HEAD-MARKER")).toBe(true)
    expect(bounded.includes("HUGE-TAIL-MARKER")).toBe(true)
    expect(bounded.includes("current message shortened to fit the context window")).toBe(true)
  })

  test("middle clipping never leaves a lone UTF-16 surrogate for emoji or astral text", () => {
    const text = "prefix-" + "a😀𠀀é".repeat(120) + "-suffix"
    const lone = /(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/
    for (let budget = 0; budget < 420; budget++) {
      const clipped = _internal.clipUtf8Middle(text, budget, "message")
      expect(clipped.length === 0 || Buffer.byteLength(clipped, "utf8") <= budget).toBe(true)
      expect(lone.test(clipped)).toBe(false)
    }
  })
})

test("budget: chooseClipped never records an empty snippet or emits a blank slot when room is too small", async () => {
  // Scale down the budget so the reviewer's 120-tool-call fuzz shape stays
  // fast in CI. This exact shape reaches the small-remaining-room branch and
  // emitted `\n\n\n\n` before chooseClipped rejected an empty clip.
  const previous = process.env.CATPAW_UPSTREAM_BODY_BUDGET
  process.env.CATPAW_UPSTREAM_BODY_BUDGET = "50000"
  let small
  try {
    small = await import(`./index.mjs?clipguard=${Date.now()}`)
  } finally {
    if (previous === undefined) delete process.env.CATPAW_UPSTREAM_BODY_BUDGET
    else process.env.CATPAW_UPSTREAM_BODY_BUDGET = previous
  }
  const I = small._internal
  const tools = [{ type: "function", function: { name: "read", description: "Read a file", parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } } }]
  const raw = [{ role: "user", content: "Start " + "s".repeat(100) }]
  for (let i = 0; i < 120; i++) {
    raw.push({ role: "assistant", content: "", tool_calls: [{ id: "call_" + i, type: "function", function: { name: "read", arguments: JSON.stringify({ file_path: "file-" + i }) } }] })
    raw.push({ role: "tool", tool_call_id: "call_" + i, content: "FILE-" + i + " " + "x".repeat(240) })
  }
  raw.push({ role: "user", content: "FINAL-4409 " + "z".repeat(4409) })
  const prompt = I.boundedPrompt(I.messagesWithToolInstruction(raw, tools, "auto"), 77)
  expect(I.UPSTREAM_BODY_BUDGET).toBe(50000)
  expect(prompt).not.toContain("\n\n\n\n")
  expect(I.upstreamBodyBytes(prompt, 77)).toBeLessThanOrEqual(50000)
})

describe("optional native tool transport", () => {
  const nativeTools = [
    { type: "function", function: { name: "pwsh", description: "run a command", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } },
    { type: "function", function: { name: "read", description: "read a file", parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } } },
  ]
  const request = (loader, body) => loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", { method: "POST", body: JSON.stringify(body) })
  const parseSSE = (text) => text.split(/\r?\n/).filter((l) => l.startsWith("data: ") && l !== "data: [DONE]").map((l) => JSON.parse(l.slice(6)))
  const nativeFrame = (message, extra = {}) => ({ message, ...extra })
  const text = (value, reasoningContent) => ({ type: "text", text: value, ...(reasoningContent === undefined ? {} : { reasoningContent }) })
  const use = (toolCallId, toolName, toolParams) => ({ type: "tool_use", toolCallId, toolName, toolParams })

  test("default-off option keeps even a native-eligible tool request on the hardened text path", async () => {
    const loader = await plugin.auth.loader(getAuth)
    const res = await request(loader, { model: "longcat-2.0", stream: false, messages: [{ role: "user", content: "hi" }], tools: nativeTools, tool_choice: "auto" })
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toContain("你好")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turns).toBe(1)
    expect(fake.state.turnBodies[0].toolConfigs ?? []).toEqual([])
  })

  test("native non-stream returns real toolConfigs-backed tool_calls, reasoning and usage", async () => {
    const native = await CatPawAuthPlugin({ client }, { nativeTools: true })
    fake.state.turnFramesQueue = [[
      nativeFrame({ id: "native-m1", finished: false, content: [text("Check", "plan"), use("native-c1", "pwsh", '{"command":"echo NAT')] }),
      nativeFrame({ id: "native-m1", finished: true, content: [text("Checking", "plan done"), use("native-c1", "pwsh", '{"command":"echo NATIVE"}')] }, { usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } }),
    ]]
    const loader = await native.auth.loader(getAuth)
    const res = await request(loader, { model: "longcat-2.0", stream: false, messages: [{ role: "user", content: "run echo" }], tools: nativeTools, tool_choice: "auto" })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.object).toBe("chat.completion")
    expect(body.choices[0].finish_reason).toBe("tool_calls")
    expect(body.choices[0].message).toMatchObject({ role: "assistant", content: "Checking", reasoning_content: "plan done" })
    expect(body.choices[0].message.tool_calls).toHaveLength(1)
    expect(body.choices[0].message.tool_calls[0]).toMatchObject({ id: "native-c1", type: "function", function: { name: "pwsh" } })
    expect(JSON.parse(body.choices[0].message.tool_calls[0].function.arguments)).toEqual({ command: "echo NATIVE" })
    expect(body.usage).toEqual({ prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 })
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.events).toBe(1)
    expect(fake.state.turns).toBe(1)
    expect(fake.state.turnBodies).toHaveLength(1)
    expect(fake.state.turnBodies[0].toolConfigs.map((c) => c.name)).toEqual(["pwsh", "read"])
    expect(fake.state.turnBodies[0].availableTools).toEqual(["pwsh", "read"])
    expect(fake.state.turnBodies[0].message.type).toBe("user")
    expect(fake.state.conversations[0].modelType).toBe(77)
  })

  test("native stream relays cumulative snapshots as growing OpenAI reasoning/content/tool argument deltas", async () => {
    const native = await CatPawAuthPlugin({ client }, { nativeTools: true })
    fake.state.turnFramesQueue = [[
      nativeFrame({ id: "stream-m1", finished: false, content: [text("Look", "think"), use("stream-c1", "pwsh", '{"command":"echo ')] }),
      nativeFrame({ id: "stream-m1", finished: false, content: [text("Looking", "thinking"), use("stream-c1", "pwsh", '{"command":"echo OK","n":')] }),
      nativeFrame({ id: "stream-m1", finished: true, content: [text("Looking now", "thinking done"), use("stream-c1", "pwsh", '{"command":"echo OK","n":1}'), use("stream-c2", "read", '{"file_path":"a.txt"}')] }, { usage: { prompt_tokens: 100, completion_tokens: 23, total_tokens: 123 } }),
    ]]
    const loader = await native.auth.loader(getAuth)
    const res = await request(loader, { model: "longcat-2.5", stream: true, messages: [{ role: "user", content: "inspect both" }], tools: nativeTools, tool_choice: "auto" })
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/event-stream")
    const frames = parseSSE(await res.text())
    expect(frames[0].choices[0].delta).toEqual({ role: "assistant" })
    let content = ""
    let reasoning = ""
    let finish = null
    let usage = null
    const calls = []
    for (const frame of frames) {
      if (frame.usage) usage = frame.usage
      const choice = frame.choices?.[0]
      if (!choice) continue
      if (choice.delta.content) content += choice.delta.content
      if (choice.delta.reasoning_content) reasoning += choice.delta.reasoning_content
      for (const tc of choice.delta.tool_calls || []) {
        const cur = calls[tc.index] ?? (calls[tc.index] = { id: "", name: "", arguments: "" })
        if (tc.id) cur.id = tc.id
        if (tc.function?.name) cur.name += tc.function.name
        if (tc.function?.arguments) cur.arguments += tc.function.arguments
      }
      if (choice.finish_reason) finish = choice.finish_reason
    }
    expect(content).toBe("Looking now")
    expect(reasoning).toBe("thinking done")
    expect(finish).toBe("tool_calls")
    expect(usage).toEqual({ prompt_tokens: 100, completion_tokens: 23, total_tokens: 123 })
    expect(calls).toEqual([
      { id: "stream-c1", name: "pwsh", arguments: '{"command":"echo OK","n":1}' },
      { id: "stream-c2", name: "read", arguments: '{"file_path":"a.txt"}' },
    ])
    // Delta growth, not repeated cumulative prefixes: each frame carries only the suffix.
    expect(frames.filter((f) => f.choices?.[0]?.delta.reasoning_content).map((f) => f.choices[0].delta.reasoning_content)).toEqual(["think", "ing", " done"])
    expect(frames.filter((f) => f.choices?.[0]?.delta.content).map((f) => f.choices[0].delta.content)).toEqual(["Look", "ing", " now"])
    expect(fake.state.turnBodies[0].modelType).toBe(120)
    expect(fake.state.turnBodies[0].toolConfigs).toHaveLength(2)
  })

  test("second client request carrying assistant tool_calls + tool result maps back to native tool_use/tool_result", async () => {
    const native = await CatPawAuthPlugin({ client }, { nativeTools: true })
    fake.state.turnFramesQueue = [[
      nativeFrame({ id: "round1-m", finished: true, content: [use("native-call-1", "pwsh", '{"command":"pwd"}')] }),
    ], [
      nativeFrame({ id: "round2-m", finished: true, content: [text("done:NATIVE_WORK")] }),
    ]]
    const loader = await native.auth.loader(getAuth)
    const toolsBody = { model: "longcat-2.0", stream: false, tools: nativeTools, tool_choice: "auto" }
    const first = await request(loader, { ...toolsBody, messages: [{ role: "user", content: "get cwd" }] })
    expect(first.status).toBe(200)
    expect((await first.json()).choices[0].message.tool_calls[0].function.name).toBe("pwsh")

    const second = await request(loader, { ...toolsBody, messages: [
      { role: "user", content: "get cwd" },
      { role: "assistant", content: "", tool_calls: [{ id: "native-call-1", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "native-call-1", name: "pwsh", content: "NATIVE_WORK\n" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("done:NATIVE_WORK")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turns).toBe(2)
    expect(fake.state.roundBodies).toHaveLength(1)
    const nextTurn = fake.state.turnBodies[1]
    expect(nextTurn.conversationId).toBe(fake.state.roundBodies[0].conversationId)
    expect(nextTurn.toolConfigs.map((c) => c.name)).toEqual(["pwsh", "read"])
  })

  test("option-on requests outside native eligibility fall back to the hardened text path", async () => {
    const native = await CatPawAuthPlugin({ client }, { nativeTools: true })
    const loader = await native.auth.loader(getAuth)
    // tool_choice none is outside native eligibility; the normal text response still streams.
    const res = await request(loader, { model: "longcat-2.0", stream: false, messages: [{ role: "user", content: "just answer" }], tools: nativeTools, tool_choice: "none" })
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("你好，收到")
    expect(fake.state.turnBodies[0].toolConfigs ?? []).toEqual([])

    // >700 KB messages are outside native eligibility and use the bounded text tool path instead.
    fake.state.reset()
    const callText = JSON.stringify({ tool_calls: [{ name: "read", arguments: { file_path: "big.txt" } }] })
    fake.state.turnFramesQueue = [[
      { message: { content: [{ type: "text", text: callText }] } },
      { message: { content: [{ type: "text", text: callText }] }, finished: true },
    ]]
    const big = await request(loader, { model: "longcat-2.0", stream: false, messages: [{ role: "user", content: "x".repeat(1_200_000) }], tools: nativeTools, tool_choice: "auto" })
    expect(big.status).toBe(200)
    expect((await big.json()).choices[0].message.tool_calls[0].function.name).toBe("read")
    expect(fake.state.turnBodies[0].toolConfigs ?? []).toEqual([])
  })

  test("option-on native preflight rejections fall back to the hardened text path instead of 502", async () => {
    const native = await CatPawAuthPlugin({ client }, { nativeTools: true })
    const loader = await native.auth.loader(getAuth)
    const validInput = [{ role: "user", content: "hello" }]
    const strictTool = (extra = {}) => ({ type: "function", function: { name: "strict_tool", description: "a tool", parameters: { type: "object", properties: {} }, ...extra } })
    const cases = [
      { name: "strict:true", body: { tools: [strictTool({ strict: true })], messages: validInput } },
      { name: "description >8000", body: { tools: [strictTool({ description: "d".repeat(8001) })], messages: validInput } },
      { name: "invalid native tool name", body: { tools: [strictTool({ name: "bad name" })], messages: validInput } },
      { name: "duplicate native tool name", body: { tools: [strictTool(), strictTool()], messages: validInput } },
      { name: "empty system directive", body: { tools: [strictTool()], messages: [{ role: "system", content: "   " }, ...validInput] } },
      { name: "empty user content", body: { tools: [strictTool()], messages: [{ role: "user", content: "" }] } },
      { name: "zero-arg tool call with empty arguments", body: { tools: [strictTool({ name: "ping" })], messages: [
        { role: "user", content: "ping it" },
        { role: "assistant", content: "", tool_calls: [{ id: "zero", type: "function", function: { name: "ping", arguments: "" } }] },
        { role: "tool", tool_call_id: "zero", content: "pong" },
      ] } },
    ]
    for (const c of cases) {
      fake.state.reset()
      const res = await request(loader, { model: "longcat-2.0", stream: false, tools: nativeTools, tool_choice: "auto", ...c.body })
      expect(`${c.name}:${res.status}`).toBe(`${c.name}:200`)
      const body = await res.json()
      expect(`${c.name}:${Boolean(body.error)}`).toBe(`${c.name}:false`)
      // Fake default is plain prose. Text execution happens exactly once and
      // its turn carries an empty toolConfigs list (native would carry 2).
      expect(`${c.name}:rounds=${fake.state.rounds}`).toBe(`${c.name}:rounds=1`)
      expect(`${c.name}:turns=${fake.state.turns}`).toBe(`${c.name}:turns=1`)
      expect(`${c.name}:nativeTools=${(fake.state.turnBodies[0].toolConfigs ?? []).length}`).toBe(`${c.name}:nativeTools=0`)
    }
  })

  test("option-on native HTTP refusals propagate 401/402/429/5xx before any streaming 200 is committed", async () => {
    const native = await CatPawAuthPlugin({ client }, { nativeTools: true })
    const loader = await native.auth.loader(getAuth)
    const cases = [
      { stage: "round", status: 401, expected: 401, type: "authentication_error" },
      { stage: "round", status: 402, expected: 402, type: "insufficient_quota" },
      { stage: "round", status: 429, expected: 429, type: "rate_limit_error" },
      { stage: "event", status: 401, expected: 401, type: "authentication_error" },
      { stage: "event", status: 402, expected: 402, type: "insufficient_quota" },
      { stage: "event", status: 429, expected: 429, type: "rate_limit_error" },
      { stage: "turn", status: 401, expected: 401, type: "authentication_error" },
      { stage: "turn", status: 402, expected: 402, type: "insufficient_quota" },
      { stage: "turn", status: 429, expected: 429, type: "rate_limit_error" },
    ]
    for (const c of cases) {
      for (const stream of [false, true]) {
        fake.state.reset()
        fake.state[`${c.stage}Status`] = c.status
        const res = await request(loader, { model: "longcat-2.0", stream, messages: [{ role: "user", content: "hi" }], tools: nativeTools, tool_choice: "auto" })
        const label = `${c.stage}/${c.status}/stream=${stream}`
        expect(`${label}:status=${res.status}`).toBe(`${label}:status=${c.expected}`)
        expect(res.headers.get("content-type")).toContain("application/json")
        const body = await res.json()
        expect(`${label}:type=${body.error.type}`).toBe(`${label}:type=${c.type}`)
        expect(body.error.message.length).toBeGreaterThan(0)
        if (c.status === 429) expect(res.headers.get("retry-after")).toBe("45")
      }
    }
    // The default path maps a plain upstream 5xx through failResponse to 502
    // (not an SSE 200). Native reuses that same classification.
    for (const stream of [false, true]) {
      fake.state.reset()
      fake.state.roundStatus = 504
      const res = await request(loader, { model: "longcat-2.0", stream, messages: [{ role: "user", content: "hi" }], tools: nativeTools, tool_choice: "auto" })
      expect(res.status).toBe(502)
      expect(res.headers.get("content-type")).toContain("application/json")
      expect((await res.json()).error.message).toContain("504")
      expect(fake.state.turns).toBe(0)
    }
  })

  test("option-on native business refusals keep credit/sign-in classification", async () => {
    const native = await CatPawAuthPlugin({ client }, { nativeTools: true })
    const loader = await native.auth.loader(getAuth)
    const cases = [
      { refusal: { code: 4010, msg: "passport token expired" }, expected: 401, type: "authentication_error" },
      { refusal: { code: 500, msg: "当前余额不足，请充值" }, expected: 402, type: "insufficient_quota" },
      { refusal: { code: 500, msg: "broker exploded" }, expected: 502, type: undefined },
    ]
    for (const c of cases) {
      for (const stream of [false, true]) {
        fake.state.reset()
        fake.state.roundRefusal = c.refusal
        const res = await request(loader, { model: "longcat-2.0", stream, messages: [{ role: "user", content: "hi" }], tools: nativeTools, tool_choice: "auto" })
        const body = await res.json()
        expect(`${c.expected}/${stream}:status=${res.status}`).toBe(`${c.expected}/${stream}:status=${c.expected}`)
        expect(`${c.expected}/${stream}:type=${body.error.type}`).toBe(`${c.expected}/${stream}:type=${c.type}`)
        expect(fake.state.turns).toBe(0)
      }
    }
  })

  test("option-on failures after an accepted HTTP 200 turn remain visible SSE errors", async () => {
    const native = await CatPawAuthPlugin({ client }, { nativeTools: true })
    const loader = await native.auth.loader(getAuth)
    fake.state.turnRaw = `data: ${JSON.stringify(nativeFrame({ id: "unfinished-m", finished: true, content: [text("late")] }))}\n\n`
    const incomplete = await request(loader, { model: "longcat-2.0", stream: true, messages: [{ role: "user", content: "hi" }], tools: nativeTools, tool_choice: "auto" })
    expect(incomplete.status).toBe(200)
    const missingDone = parseSSE(await incomplete.text()).find((f) => f.error)
    expect(missingDone.error.message).toContain("missing the protocol DONE")
    expect(missingDone.error.message).toContain("native tool transport failed")

    const buffered = await request(loader, { model: "longcat-2.0", stream: false, messages: [{ role: "user", content: "hi" }], tools: nativeTools, tool_choice: "auto" })
    expect(buffered.status).toBe(502)
    expect((await buffered.json()).error.message).toContain("missing the protocol DONE")
  })

  test("option-on assistant-tail prefill falls back to the text path without injecting tool-result nudge", async () => {
    const native = await CatPawAuthPlugin({ client }, { nativeTools: true })
    const loader = await native.auth.loader(getAuth)
    fake.state.reset()
    const res = await request(loader, {
      model: "longcat-2.0",
      stream: false,
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "prefill" },
      ],
      tools: nativeTools,
      tool_choice: "auto",
    })
    expect(res.status).toBe(200)
    expect(fake.state.turnBodies[0].toolConfigs ?? []).toEqual([])
  })

  test("option-on HTTP 200 JSON refusal on /turn preserves 401/402 classification", async () => {
    const proto = await import("./native_proto.mjs")
    for (const [body, wantCode] of [
      [{ code: 4010, msg: "passport expired" }, 4010],
      [{ code: 500, msg: "当前余额不足" }, 500],
    ]) {
      const state = new proto.NativeConversation()
      const transport = new proto.NativeHTTPTransport({
        origin: "https://ai.catpaw.meituan.com",
        headers: {},
        fetchImpl: async (url) => {
          if (String(url).endsWith("/turn")) {
            return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
          }
          return new Response(JSON.stringify({ code: 0 }), { status: 200, headers: { "content-type": "application/json" } })
        },
      })
      let err = null
      try {
        await transport.openRound(state, { messages: [{ role: "user", content: "hi" }], tools: nativeTools, toolChoice: "auto", modelType: 77 })
      } catch (e) {
        err = e
      }
      expect(err).toBeInstanceOf(proto.NativeHTTPError)
      expect(err.step).toBe("turn")
      expect(err.code).toBe(wantCode)
    }
  })

  test("second client request carrying tool result continues the SAME native conversation with only /turn", async () => {
    const native = await CatPawAuthPlugin({ client }, { nativeTools: true })
    fake.state.turnFramesQueue = [[
      nativeFrame({ id: "round1-m", finished: true, content: [use("native-call-1", "pwsh", '{"command":"pwd"}')] }),
    ], [
      nativeFrame({ id: "round2-m", finished: true, content: [text("done:NATIVE_WORK")] }),
    ]]
    const loader = await native.auth.loader(getAuth)
    const toolsBody = { model: "longcat-2.0", stream: false, tools: nativeTools, tool_choice: "auto" }
    const first = await request(loader, { ...toolsBody, messages: [{ role: "user", content: "get cwd" }] })
    expect(first.status).toBe(200)
    expect((await first.json()).choices[0].message.tool_calls[0].function.name).toBe("pwsh")

    const second = await request(loader, { ...toolsBody, messages: [
      { role: "user", content: "get cwd" },
      { role: "assistant", content: "", tool_calls: [{ id: "native-call-1", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "native-call-1", name: "pwsh", content: "NATIVE_WORK\n" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("done:NATIVE_WORK")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.events).toBe(1)
    expect(fake.state.turns).toBe(2)
    const nextTurn = fake.state.turnBodies[1]
    expect(fake.state.roundBodies).toHaveLength(1)
    expect(fake.state.conversations).toHaveLength(1)
    expect(nextTurn.conversationId).toBe(fake.state.roundBodies[0].conversationId)
    expect(nextTurn.turnRequestId).not.toBe(fake.state.turnBodies[0].turnRequestId)
    expect(nextTurn.message.type).toBe("tool")
    expect(nextTurn.message.content).toEqual([{ type: "tool_result", toolCallId: "native-call-1", toolName: "pwsh", toolResult: "NATIVE_WORK\n" }])
    // Only the incremental tool result is uploaded on continuation, not the
    // full original conversation or a synthetic user nudge.
    expect(nextTurn.messages).toBeUndefined()
    expect(JSON.stringify(nextTurn)).not.toContain("get cwd")
    expect(nextTurn.toolConfigs.map((c) => c.name)).toEqual(["pwsh", "read"])
  })

  test("queued user messages after tool results use one delta round on the same native conversation", async () => {
    const native = await CatPawAuthPlugin({ client }, { nativeTools: true })
    fake.state.turnFramesQueue = [[
      nativeFrame({ id: "queued-round-1", finished: true, content: [use("queued-call-1", "pwsh", '{"command":"pwd"}')] }),
    ], [
      nativeFrame({ id: "queued-round-2", finished: true, content: [text("done:QUEUED")] }),
    ]]
    const loader = await native.auth.loader(getAuth)
    const toolsBody = { model: "longcat-2.0", stream: false, tools: nativeTools, tool_choice: "auto" }
    const first = await request(loader, { ...toolsBody, messages: [{ role: "user", content: "get cwd" }] })
    expect(first.status).toBe(200)
    expect((await first.json()).choices[0].message.tool_calls[0].function.name).toBe("pwsh")

    const second = await request(loader, { ...toolsBody, messages: [
      { role: "user", content: "get cwd" },
      { role: "assistant", content: "", tool_calls: [{ id: "queued-call-1", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "queued-call-1", name: "pwsh", content: "QUEUED_WORK\n" },
      { role: "user", content: "also explain it" },
      { role: "user", content: [{ type: "text", text: "and keep it short" }] },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("done:QUEUED")
    expect(fake.state.rounds).toBe(2)
    expect(fake.state.events).toBe(3)
    expect(fake.state.eventBodies.map((e) => e.data?.status)).toEqual(["running", "completed", "running"])
    expect(fake.state.turns).toBe(2)
    expect(fake.state.conversations).toHaveLength(2)
    expect(fake.state.conversations[1].id).toBe(fake.state.conversations[0].id)
    const deltaRound = fake.state.roundBodies[1]
    expect(deltaRound.messages.map((m) => m.type)).toEqual(["tool", "user", "user"])
    expect(deltaRound.messages[0].content).toEqual([{ type: "tool_result", toolCallId: "queued-call-1", toolName: "pwsh", toolResult: "QUEUED_WORK\n" }])
    expect(deltaRound.messages.slice(1).map((m) => m.content[0].text)).toEqual(["also explain it", "and keep it short"])
    expect(JSON.stringify(deltaRound)).not.toContain("get cwd")
    const nextTurn = fake.state.turnBodies[1]
    expect(nextTurn.conversationId).toBe(fake.state.roundBodies[0].conversationId)
    expect(nextTurn.turnRequestId).not.toBe(fake.state.turnBodies[0].turnRequestId)
    expect(nextTurn.message.type).toBe("user")
    expect(nextTurn.message.content).toEqual([{ type: "text", text: "and keep it short" }])
    expect(nextTurn.messages).toBeUndefined()
  })
})
