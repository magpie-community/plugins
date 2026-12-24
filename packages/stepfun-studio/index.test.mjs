import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { _internal } from "./index.mjs"
import { wrapFetch } from "./opencode2.mjs"

const realFetch = globalThis.fetch
async function withHooks(hooks, fn) {
  _internal.setTestHooks(hooks)
  try {
    return await fn()
  } finally {
    _internal.setTestHooks({ fetch: realFetch, homedirPath: os.homedir(), readFile: undefined, now: undefined })
  }
}
function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } })
}
function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "stepfun-studio-test-"))
}

test("buildPrompt keeps system prompt and single user message", () => {
  const result = _internal.buildPrompt([
    { role: "system", content: "be brief" },
    { role: "user", content: "hi" },
  ])
  assert.equal(result.systemPrompt, "be brief")
  assert.equal(result.content, "hi")
  assert.equal(result.transcript, "")
  assert.equal(result.latestIsTool, false)
})

test("buildPrompt puts history in transcript and latest user message in content", () => {
  const result = _internal.buildPrompt([
    { role: "user", content: "q1" },
    { role: "assistant", content: "a1" },
    { role: "user", content: "q2" },
  ])
  assert.equal(result.content, "q2")
  assert.match(result.transcript, /\[USER\]\nq1/)
  assert.match(result.transcript, /\[ASSISTANT\]\na1/)
})

test("buildPrompt renders previous tool calls as JSON and results as TOOL RESULT", () => {
  const result = _internal.buildPrompt([
    { role: "user", content: "read a.txt" },
    {
      role: "assistant",
      content: "I will read it.",
      tool_calls: [{ id: "call_1", type: "function", function: { name: "Read", arguments: '{"file_path":"a.txt"}' } }],
    },
    { role: "tool", tool_call_id: "call_1", content: "hello from file" },
  ])
  assert.match(result.transcript, /"name":"Read","arguments":\{"file_path":"a.txt"\}/)
  assert.doesNotMatch(result.transcript, /<<<TOOL_CALL>>>/)
  assert.match(result.content, /^\[TOOL RESULT: Read\]\nhello from file/)
  assert.equal(result.latestIsTool, true)
})

test("studioChatFromRequest maps sampling and reasoning options", () => {
  const payload = _internal.studioChatFromRequest({
    model: "step-3.7-flash",
    messages: [{ role: "user", content: "hi" }],
    temperature: 2,
    top_p: 0.8,
    max_tokens: 999999,
    frequency_penalty: 5,
    reasoning_effort: "high",
  })
  assert.equal(payload.modelId, "step-3.7-flash")
  assert.deepEqual(payload.chat.model.config, {
    temperature: 1,
    top_p: 0.8,
    max_tokens: 64000,
    frequency_penalty: 2,
    thinking: true,
    effort: "high",
  })
  assert.equal(payload.chat.enable_web_search, false)
})

test("rowFromStudioModel exposes limits and tool capability", () => {
  const row = _internal.rowFromStudioModel({
    model: "step-5",
    display_name: "Step 5",
    config: [{ key: "max_tokens", max: 64000 }],
    thinking: { mode: 3 },
  })
  assert.equal(row.id, "step-5")
  assert.equal(row.name, "Step 5")
  assert.equal(row.limit.context, 1024000)
  assert.equal(row.limit.output, 64000)
  assert.equal(row.tool_call, true)
  assert.equal(row.capabilities.toolcall, true)
  assert.equal(row.capabilities.reasoning, true)
})

test("usageOf maps Studio token fields", () => {
  assert.deepEqual(_internal.usageOf({ tokens_in: "1443", tokens_out: "36", cached_tokens: "256" }), {
    prompt_tokens: 1443,
    completion_tokens: 36,
    total_tokens: 1479,
    prompt_tokens_details: { cached_tokens: 256 },
  })
})

test("parseSseLine reads Studio events and ignores DONE", () => {
  assert.deepEqual(_internal.parseSseLine('data: {"type":"text_delta","data":{"delta":"hi"}}'), {
    type: "text_delta",
    data: { delta: "hi" },
  })
  assert.equal(_internal.parseSseLine("data: [DONE]"), undefined)
  assert.equal(_internal.parseSseLine("event: ping"), undefined)
})

test("studioChatFromRequest injects a JSON tool bridge and keeps history in system prompt", () => {
  const payload = _internal.studioChatFromRequest({
    model: "step-5",
    messages: [
      { role: "system", content: "You are Claude Code." },
      { role: "user", content: "read package.json" },
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "Read", arguments: '{"file_path":"package.json"}' } }] },
      { role: "tool", tool_call_id: "c1", content: "file content" },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "Read",
          description: "Read a local file",
          parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] },
        },
      },
    ],
  })
  assert.equal(payload.hasTools, true)
  assert.match(payload.systemPrompt, /EXTERNAL TOOL BRIDGE/)
  assert.match(payload.systemPrompt, /- Read: Read a local file/)
  assert.match(payload.systemPrompt, /You are Claude Code\./)
  assert.match(payload.systemPrompt, /\{"name":"<工具名>","arguments":\{\.\.\.\}\}/)
  assert.doesNotMatch(payload.systemPrompt, /<<<TOOL_CALL>>>/)
  assert.doesNotMatch(payload.systemPrompt, /=== CONVERSATION SO FAR/)
  assert.doesNotMatch(payload.systemPrompt, /read package\.json/)
  assert.match(payload.content, /=== CONVERSATION SO FAR/)
  assert.match(payload.content, /\[USER\]\nread package\.json/)
  assert.match(payload.content, /"name":"Read","arguments":\{"file_path":"package\.json"\}/)
  assert.match(payload.content, /\[CURRENT MESSAGE\]\n\[TOOL RESULT: Read\]\nfile content/)
  assert.match(payload.content, /继续作为 assistant/)
})

test("studioChatFromRequest skips tools when tool_choice is none", () => {
  const payload = _internal.studioChatFromRequest({
    model: "step-5",
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "Read", description: "x", parameters: {} } }],
    tool_choice: "none",
  })
  assert.equal(payload.hasTools, false)
  assert.doesNotMatch(payload.systemPrompt, /EXTERNAL TOOL BRIDGE/)
})

function studioBodyBytes(payload) {
  return Buffer.byteLength(
    JSON.stringify({ conversation_id: "322135828559134720", kind: "chat", chat: payload.chat }),
  )
}

test("studioChatFromRequest trims old history to stay under Studio's 1 MiB body limit", () => {
  const messages = [
    { role: "system", content: "You are ZCode." },
    { role: "user", content: "OLDEST_MARKER " + "o".repeat(60000) },
  ]
  for (let i = 0; i < 30; i += 1) {
    messages.push({ role: "assistant", content: `ASSIST_${i} ` + "a".repeat(60000) })
    messages.push({ role: "user", content: `USER_${i} ` + "u".repeat(60000) })
  }
  messages.push({ role: "assistant", content: "NEWEST_HISTORY_MARKER " + "n".repeat(60000) })
  messages.push({ role: "user", content: "LATEST_MARKER" })
  const payload = _internal.studioChatFromRequest({ model: "step-5", messages })
  assert.ok(studioBodyBytes(payload) <= 1024 * 1024)
  assert.match(payload.content, /LATEST_MARKER$/)
  assert.match(payload.content, /NEWEST_HISTORY_MARKER/)
  assert.match(payload.content, /OLDER CONVERSATION OMITTED/)
  assert.doesNotMatch(payload.content, /OLDEST_MARKER/)
})

test("studioChatFromRequest truncates an oversized latest message by UTF-8 bytes", () => {
  const payload = _internal.studioChatFromRequest({
    model: "step-5",
    messages: [
      { role: "system", content: "be brief" },
      { role: "user", content: "BEGIN_MARK " + "中".repeat(400000) + " END_MARK" },
    ],
  })
  assert.ok(studioBodyBytes(payload) <= 1024 * 1024)
  assert.match(payload.content, /^BEGIN_MARK /)
  assert.match(payload.content, / END_MARK$/)
  assert.match(payload.content, /message truncated/)
})

test("parser reads a bare JSON tool call object", () => {
  const content = []
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    localToolNames: ["Read", "Bash"],
  })
  parser.push('{"name":"Read",')
  parser.push('"arguments":{"file_path":"a.txt"}}')
  parser.finish()
  assert.deepEqual(calls, [{ name: "Read", arguments: '{"file_path":"a.txt"}' }])
  assert.equal(content.join(""), "")
})

test("parser repairs Windows paths in bare JSON tool calls", () => {
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: () => {},
    onToolCall: (call) => calls.push(call),
    localToolNames: ["Read"],
  })
  const BS = String.fromCharCode(92)
  parser.push('{"name":"Read","arguments":{"file_path":"E:' + BS + 'code' + BS + 'x.md"}}')
  parser.finish()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "Read")
  assert.deepEqual(JSON.parse(calls[0].arguments), { file_path: "E:" + BS + "code" + BS + "x.md" })
})

test("parser keeps non-tool JSON and text as content", () => {
  const content = []
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    localToolNames: ["Read"],
  })
  parser.push('Here is data: {"x":1} and done.')
  parser.finish()
  assert.equal(calls.length, 0)
  assert.match(content.join(""), /Here is data: \{"x":1\} and done\./)
})

test("parser still accepts legacy markers, including split and malformed variants", () => {
  const content = []
  const calls = []
  let malformed = 0
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    onMalformed: () => malformed++,
    localToolNames: ["Read", "Bash"],
  })
  parser.push("Checking")
  parser.push(" now.\n<<<TOOL_")
  parser.push('CALL>>>{"name":"Read","arguments":{"file_path":"a.txt"}}<<<END_TOOL_')
  parser.push('CALL>>>\n<<<TOOL_CALL*>>> </parameter> </tool_call_24b82c79>\n')
  parser.push('<<<TOOL_CALL>>>{"name":"Bash","arguments":{"command":"ls"}}<<<END_TOOL_CALL>>>\n')
  parser.push("<<<END_TOOL_CALL>>> done")
  parser.finish()
  assert.deepEqual(calls, [
    { name: "Read", arguments: '{"file_path":"a.txt"}' },
    { name: "Bash", arguments: '{"command":"ls"}' },
  ])
  const joined = content.join("")
  assert.match(joined, /Checking now\./)
  assert.doesNotMatch(joined, /TOOL_CALL|tool_call_24b82c79|parameter/)
  assert.match(joined, /done$/)

  // A marker block with only garbage is dropped instead of shown as text.
  const badContent = []
  let badMalformed = 0
  const badParser = _internal.createToolCallStreamParser({
    onContent: (text) => badContent.push(text),
    onToolCall: () => {},
    onMalformed: () => badMalformed++,
    localToolNames: ["Read"],
  })
  badParser.push('<<<TOOL_CALL*>>> </parameter> </tool_call_24b82c79>')
  badParser.finish()
  assert.equal(badMalformed, 1)
  assert.equal(badContent.join(""), "")
})

test("parser reads fenced JSON tool calls", () => {
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: () => {},
    onToolCall: (call) => calls.push(call),
    localToolNames: ["Bash"],
  })
  parser.push('```json\n{"name":"Bash","arguments":{"command":"echo hi\\necho bye"}}\n```\n')
  parser.finish()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "Bash")
  assert.equal(JSON.parse(calls[0].arguments).command, "echo hi\necho bye")
})

test("parser converts Studio XML-style tool calls and hides the raw markup", () => {
  const content = []
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    localToolNames: ["Skill"],
  })
  parser.push("准备一下。\n<tool_call_24b82c79>\n<function=name>\nSkill\n</parameter>\n<parameter=arguments>\n")
  parser.push('{"skill": "meegle", "args": "查询长护险两个 Bug"}\n</parameter>\n</function>\n</tool_call_24b82c79>\n')
  parser.push("done")
  parser.finish()
  assert.deepEqual(calls, [{ name: "Skill", arguments: '{"skill":"meegle","args":"查询长护险两个 Bug"}' }])
  const joined = content.join("")
  assert.match(joined, /准备一下。/)
  assert.match(joined, /done$/)
  assert.doesNotMatch(joined, /tool_call_|function=|parameter/)
})

test("tool bridge prompt asks for one JSON tool per reply and forbids XML markers", () => {
  const prompt = _internal.buildToolBridgePrompt(
    [{ name: "Bash", description: "run", parameters: { type: "object", properties: {} } }],
    "auto",
  )
  assert.match(prompt, /每次回复最多调用一个本地工具/)
  assert.match(prompt, /\{"name":"<工具名>","arguments":\{\.\.\.\}\}/)
  assert.match(prompt, /multi_tool_use/)
  assert.match(prompt, /不要输出任何尖括号标记或 XML\/HTML 标签/)
})

test("estimated usage includes cached prompt prefix tokens", () => {
  const key = "cache-test-" + Math.random()
  const p1 = "system prompt\n\n[USER]\nhello world"
  _internal.rememberPrompt(key, p1)
  const p2 = "system prompt\n\n[USER]\nhello world\nmore"
  const cached = _internal.estimatePromptCache(key, p2)
  assert.ok(cached > 1024)
  const usage = _internal.estimateUsage(p2, ["hi"], cached)
  assert.ok(usage.prompt_tokens_details.cached_tokens > 0)
  assert.ok(usage.prompt_tokens_details.cached_tokens <= usage.prompt_tokens)
})


test("parser strips stray XML closing tags after a JSON tool call", () => {
  const content = []
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    localToolNames: ["bash"],
  })
  parser.push('{"name":"bash","arguments":{"command":"ls"}}\n</parameter>\n</function>\n</tool_call_24b82c79>\n')
  parser.push("next")
  parser.finish()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "bash")
  assert.match(content.join(""), /next$/)
  assert.doesNotMatch(content.join(""), /parameter|function|tool_call_/)
})

test("parseXmlToolCall handles function attribute form", () => {
  const raw = '<function=bash>\n<parameter=command>\n{"command":"ls"}\n</parameter>\n</function>'
  assert.deepEqual(_internal.parseXmlToolCall(raw), { name: "bash", arguments: '{"command":"ls"}' })
})


test("readLocalLogin handles missing, malformed, mismatched and valid StepCode files", async () => {
  const home = tempHome()
  try {
    await withHooks({ homedirPath: home }, async () => {
      assert.equal(_internal.readLocalLogin("cn"), undefined)
      const dir = path.join(home, ".stepcode")
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, "step-login.json"), "{not json")
      assert.equal(_internal.readLocalLogin("cn"), undefined)
      const valid = {
        version: 1,
        profile: "step_plan",
        appId: "10300",
        deviceId: "dev1",
        accessToken: "a1",
        refreshToken: "r1",
        accessExpiresAt: 100,
        refreshExpiresAt: 200,
      }
      fs.writeFileSync(path.join(dir, "step-login.json"), JSON.stringify(valid))
      fs.writeFileSync(path.join(dir, "auth.json"), JSON.stringify({ step: { uid: "uid-1" } }))
      const cn = _internal.readLocalLogin("cn")
      assert.equal(cn.login.accessToken, "a1")
      assert.equal(cn.login.refreshToken, "r1")
      assert.equal(cn.login.deviceId, "dev1")
      assert.equal(cn.login.appId, "10300")
      assert.equal(cn.uid, "uid-1")
      assert.equal(_internal.readLocalLogin("global"), undefined)
      fs.writeFileSync(path.join(dir, "step-login.json"), JSON.stringify({ ...valid, profile: "step_plan_oversea" }))
      assert.equal(_internal.readLocalLogin("cn"), undefined)
      assert.equal(_internal.readLocalLogin("global").login.refreshToken, "r1")
      fs.writeFileSync(path.join(dir, "step-login.json"), JSON.stringify({ ...valid, refreshToken: "" }))
      assert.equal(_internal.readLocalLogin("cn"), undefined)
    })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("studioHeaders builds the Oasis headers Studio expects", () => {
  const login = { accessToken: "acc", refreshToken: "ref", deviceId: "dev-1", appId: "10300" }
  const headers = _internal.studioHeaders("cn", login)
  assert.equal(headers["Oasis-Token"], "acc...ref")
  assert.ok(headers.cookie.includes("acc...ref"))
  assert.equal(headers["Oasis-appID"], "10300")
  assert.equal(headers["Oasis-Platform"], "web")
  assert.equal(headers["Oasis-Webid"], "dev-1")
  assert.equal(headers.origin, "https://studio.stepfun.com")
})

test("refreshLogin exchanges tokens through Passport and reports malformed replies", async () => {
  const calls = []
  const fetchMock = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return jsonResponse({ accessToken: { raw: "new-a", duration: 1800 }, refreshToken: { raw: "new-r" } })
  }
  await withHooks({ fetch: fetchMock, now: () => 1700000000000 }, async () => {
    const old = { accessToken: "old-a", refreshToken: "old-r", deviceId: "dev", appId: "10300" }
    const fresh = await _internal.refreshLogin("cn", old, AbortSignal.timeout(2000))
    assert.equal(fresh.accessToken, "new-a")
    assert.equal(fresh.refreshToken, "new-r")
    assert.equal(fresh.accessExpiresAt, 1700000000 + 1800)
    assert.match(calls[0].url, /PassportService\/RefreshToken$/)
    assert.equal(calls[0].init.method, "POST")
    assert.equal(calls[0].init.headers["Oasis-Token"], "old-a...old-r")
  })
  const badFetch = async () => jsonResponse({})
  await withHooks({ fetch: badFetch }, async () => {
    await assert.rejects(
      () => _internal.refreshLogin("cn", { accessToken: "a", refreshToken: "r", deviceId: "d", appId: "10300" }, AbortSignal.timeout(2000)),
      /没有返回新的 token/,
    )
  })
})

test("local StepCode login refreshes in memory without modifying the files", async () => {
  const home = tempHome()
  try {
    const dir = path.join(home, ".stepcode")
    fs.mkdirSync(dir, { recursive: true })
    const loginFile = path.join(dir, "step-login.json")
    const authFile = path.join(dir, "auth.json")
    const loginText = JSON.stringify({
      version: 1,
      profile: "step_plan",
      appId: "10300",
      deviceId: "dev1",
      accessToken: "old-access",
      refreshToken: "old-refresh",
      accessExpiresAt: 1,
      refreshExpiresAt: 2,
    })
    const authText = JSON.stringify({ step: { uid: "uid-1" } })
    fs.writeFileSync(loginFile, loginText)
    fs.writeFileSync(authFile, authText)
    let rateCalls = 0
    let refreshCalls = 0
    let persisted = 0
    const fetchMock = async (url) => {
      const u = String(url)
      if (u.includes("QueryStudioRateLimit")) {
        rateCalls += 1
        if (rateCalls === 1) return jsonResponse({ code: "unauthenticated", message: "auth failed: token is expired" }, 401)
        return jsonResponse({ free_rate: 0.9, credit_rate_limit: { subscription_credit_left_rate: 1, subscription_Credit_reset_time: "1798696800" } })
      }
      if (u.includes("PassportService/RefreshToken")) {
        refreshCalls += 1
        return jsonResponse({ accessToken: { raw: "new-access", duration: 1800 }, refreshToken: { raw: "new-refresh" } })
      }
      throw new Error("unexpected request " + u)
    }
    await withHooks({ homedirPath: home, fetch: fetchMock }, async () => {
      const plugin = _internal.createPlugin({ client: { auth: { set: async () => { persisted += 1 } } } })
      const method = plugin.auth.methods[0]
      const started = await method.authorize({}, { signal: AbortSignal.timeout(2000) })
      assert.equal(started.url, "")
      assert.match(started.instructions, /已读取本机 StepCode/)
      const out = await started.callback()
      assert.equal(out.type, "success")
      assert.equal(out.metadata.method, "local")
      assert.equal(out.metadata.site, "cn")
      assert.equal(out.metadata.login.accessToken, "new-access")
      assert.equal(out.metadata.login.refreshToken, "new-refresh")
      assert.equal(out.accountId, "uid-1")
      assert.equal(refreshCalls, 1)
      assert.equal(rateCalls, 2)
      assert.equal(persisted, 0)
      assert.equal(fs.readFileSync(loginFile, "utf8"), loginText)
      assert.equal(fs.readFileSync(authFile, "utf8"), authText)
    })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("missing local StepCode login falls back to browser cli-login init", async () => {
  const home = tempHome()
  try {
    let initBody
    const fetchMock = async (url, init = {}) => {
      const u = String(url)
      if (u.includes("/cli-login/init")) {
        initBody = JSON.parse(init.body)
        return jsonResponse({ flow_id: "flow123", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 60 })
      }
      throw new Error("unexpected request " + u)
    }
    await withHooks({ homedirPath: home, fetch: fetchMock }, async () => {
      const plugin = _internal.createPlugin({ client: { auth: { set: async () => {} } } })
      const res = await plugin.auth.methods[0].authorize({}, { signal: AbortSignal.timeout(2000) })
      assert.match(res.url, /cli-login-remote\?flow_id=flow123/)
      assert.equal(initBody.profile, "step_plan")
    })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("readEvents parses SSE events split across chunks and ignores noise", async () => {
  const enc = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode('event: ping\n\ndata: {"type":"text_delta","data":{"delta":"hi"}}\n\ndata: {"type":"fi'))
      controller.enqueue(enc.encode('nal","data":{"usage":{"tokens_in":"10","tokens_out":"2","cached_tokens":"1"}}}\n\ndata: [DONE]\n\n'))
      controller.close()
    },
  })
  const response = new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
  const events = []
  for await (const event of _internal.readEvents(response, undefined)) events.push(event)
  assert.deepEqual(events, [
    { type: "text_delta", data: { delta: "hi" } },
    { type: "final", data: { usage: { tokens_in: "10", tokens_out: "2", cached_tokens: "1" } } },
  ])
})

test("rateWindow and Studio error helpers normalize quota and errors", async () => {
  const window = _internal.rateWindow(0.25, "1798696800", "5 hours", 18000)
  assert.equal(window.used, 75)
  assert.equal(window.span, 18000)
  assert.equal(typeof window.resetsAt, "string")
  assert.equal(_internal.rateWindow(1, "0", "5 hours", 18000), undefined)
  assert.equal(_internal.studioErrorStatus(undefined, { biz_code: "STUDIO_RATE_LIMITED" }), 429)
  assert.equal(_internal.studioErrorStatus(undefined, { biz_code: "CONTEXT_LENGTH_EXCEEDED" }), 400)
  assert.equal(_internal.studioErrorStatus(undefined, { biz_code: "STUDIO_QUOTA_EXCEEDED" }), 429)
  assert.equal(_internal.studioErrorStatus(undefined, { biz_code: "OTHER" }), 502)
  assert.equal(_internal.studioErrorMessage({ message: "x" }), "x")
  const response = _internal.openAiErrorResponse(400, "bad", "CENSORED")
  assert.equal(response.status, 400)
  const body = await response.json()
  assert.equal(body.error.code, "CENSORED")
  assert.equal(body.error.type, "invalid_request_error")
})

test("auth.usage normalizes Studio quota windows and reports read errors", async () => {
  const login = { accessToken: "a", refreshToken: "r", deviceId: "d", appId: "10300" }
  const fetchMock = async (url) => {
    const u = String(url)
    if (u.includes("QueryStudioRateLimit")) {
      return jsonResponse({
        free_rate: 0.96,
        five_hour_usage_left_rate: 1,
        five_hour_usage_reset_time: "0",
        weekly_usage_left_rate: 1,
        weekly_usage_reset_time: "0",
        credit_rate_limit: { subscription_credit_left_rate: 0.75, subscription_Credit_reset_time: "1798696800" },
      })
    }
    if (u.includes("GetStepPlanStatus")) return jsonResponse({ subscription: { name: "Pro" } })
    throw new Error("unexpected request " + u)
  }
  await withHooks({ fetch: fetchMock }, async () => {
    const plugin = _internal.createPlugin({ client: { auth: { set: async () => {} } } })
    const out = await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { site: "cn", login } }))
    assert.equal(out.plan, "Step Plan Pro")
    assert.equal(out.windows[0].name, "Studio 创作额度")
    assert.equal(out.windows[0].used, 25)
    assert.ok(out.windows[0].resetsAt)
    assert.equal(out.windows[1].name, "Studio 免费额度")
    assert.equal(out.windows[1].used, 4)
  })
  await withHooks({ fetch: async () => { throw new Error("network down") } }, async () => {
    const plugin = _internal.createPlugin({ client: { auth: { set: async () => {} } } })
    const out = await plugin.auth.usage(async () => ({ type: "api", key: "k", metadata: { site: "cn", login } }))
    assert.match(out.error, /network down/)
    assert.deepEqual(out.windows, [])
  })
})

test("provider fetch retries CENSORED by moving system prompt into content", async () => {
  const login = { accessToken: "a", refreshToken: "r", deviceId: "d", appId: "10300" }
  const sse =
    'data: {"type":"message_start","data":{"message_id":"m1"}}\n\n' +
    'data: {"type":"text_delta","data":{"delta":"ok"}}\n\n' +
    'data: {"type":"message_stop","data":{"status":"MESSAGE_STATUS_SUCCESS"}}\n\n' +
    'data: {"type":"final","data":{"usage":{"tokens_in":"10","tokens_out":"2","cached_tokens":"0"}}}\n\n' +
    'data: {"type":"done","data":{"final_status":"MESSAGE_STATUS_SUCCESS"}}\n\n'
  const streamBodies = []
  const fetchMock = async (url, init = {}) => {
    const u = String(url)
    if (u.includes("CreateConversation")) return jsonResponse({ conversation: { conversation_id: "c1" } })
    if (u.includes("DeleteConversation")) return jsonResponse({})
    if (u.includes("/studio/stream")) {
      streamBodies.push(JSON.parse(init.body))
      if (streamBodies.length === 1) return jsonResponse({ biz_code: "CENSORED", message: "input did not pass safety review" }, 400)
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    throw new Error("unexpected request " + u)
  }
  await withHooks({ fetch: fetchMock }, async () => {
    const plugin = _internal.createPlugin({ client: { auth: { set: async () => {} } } })
    const auth = { type: "api", key: "test-key", metadata: { site: "cn", login } }
    const loader = await plugin.auth.loader(async () => auth)
    const res = await loader.fetch("https://studio.stepfun.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "step-5", stream: false, messages: [{ role: "system", content: "SYS RULES" }, { role: "user", content: "hi" }] }),
    })
    assert.equal(res.status, 200)
    const out = await res.json()
    assert.equal(out.choices[0].message.content, "ok")
    assert.equal(streamBodies.length, 2)
    assert.ok(streamBodies[0].chat.system_prompt.includes("SYS RULES"))
    assert.equal(streamBodies[1].chat.system_prompt, undefined)
    assert.match(streamBodies[1].chat.content, /SYS RULES/)
    assert.match(streamBodies[1].chat.content, /\[USER MESSAGE\]/)
  })
})

test("provider fetch retries safety review failures with a smaller payload", async () => {
  const login = { accessToken: "a", refreshToken: "r", deviceId: "d", appId: "10300" }
  const sse =
    'data: {"type":"message_start","data":{"message_id":"m1"}}\n\n' +
    'data: {"type":"text_delta","data":{"delta":"ok"}}\n\n' +
    'data: {"type":"message_stop","data":{"status":"MESSAGE_STATUS_SUCCESS"}}\n\n' +
    'data: {"type":"final","data":{"usage":{"tokens_in":"10","tokens_out":"2","cached_tokens":"0"}}}\n\n' +
    'data: {"type":"done","data":{"final_status":"MESSAGE_STATUS_SUCCESS"}}\n\n'
  const streamBodies = []
  const fetchMock = async (url, init = {}) => {
    const u = String(url)
    if (u.includes("CreateConversation")) return jsonResponse({ conversation: { conversation_id: "c1" } })
    if (u.includes("DeleteConversation")) return jsonResponse({})
    if (u.includes("/studio/stream")) {
      streamBodies.push(JSON.parse(init.body))
      if (streamBodies.length === 1) return jsonResponse({ biz_code: "INTERNAL", message: "safety review failed" }, 502)
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    throw new Error("unexpected request " + u)
  }
  const messages = [{ role: "system", content: "be brief" }]
  for (let i = 0; i < 20; i += 1) {
    messages.push({ role: "user", content: `OLD_${i} ` + "u".repeat(50000) })
    messages.push({ role: "assistant", content: `ASSIST_${i} ` + "a".repeat(50000) })
  }
  messages.push({ role: "user", content: "LATEST_SAFETY" })
  await withHooks({ fetch: fetchMock }, async () => {
    const plugin = _internal.createPlugin({ client: { auth: { set: async () => {} } } })
    const auth = { type: "api", key: "test-key", metadata: { site: "cn", login } }
    const loader = await plugin.auth.loader(async () => auth)
    const res = await loader.fetch("https://studio.stepfun.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "step-5", stream: false, messages }),
    })
    assert.equal(res.status, 200)
    const out = await res.json()
    assert.equal(out.choices[0].message.content, "ok")
    assert.equal(streamBodies.length, 2)
    const firstBytes = Buffer.byteLength(JSON.stringify(streamBodies[0]))
    const secondBytes = Buffer.byteLength(JSON.stringify(streamBodies[1]))
    assert.ok(firstBytes <= 1024 * 1024)
    assert.ok(secondBytes <= 256 * 1024)
    assert.ok(secondBytes < firstBytes)
    assert.match(streamBodies[1].chat.content, /LATEST_SAFETY$/)
    assert.match(streamBodies[1].chat.content, /OLDER CONVERSATION OMITTED/)
  })
})

function streamSse(deltas = ["ok"]) {
  let sse = 'data: {"type":"message_start","data":{"message_id":"m1"}}\n\n'
  for (const delta of deltas) sse += `data: ${JSON.stringify({ type: "text_delta", data: { delta } })}\n\n`
  sse += 'data: {"type":"final","data":{"usage":{"tokens_in":"10","tokens_out":"2","cached_tokens":"0"}}}\n\n'
  sse += 'data: {"type":"done","data":{"final_status":"MESSAGE_STATUS_SUCCESS"}}\n\n'
  return sse
}

// 以指定的 final_status 结束（status 为空则没有 done 事件）
function streamSseEnding(deltas, status) {
  let sse = 'data: {"type":"message_start","data":{"message_id":"m1"}}\n\n'
  for (const delta of deltas) sse += `data: ${JSON.stringify({ type: "text_delta", data: { delta } })}\n\n`
  if (status) sse += `data: ${JSON.stringify({ type: "done", data: { final_status: status } })}\n\n`
  return sse
}

function statefulFixture({ onStream } = {}) {
  const login = { accessToken: "a", refreshToken: "r", deviceId: "d", appId: "10300" }
  const state = { createCount: 0, deleteCount: 0, stopped: [], streamBodies: [] }
  const fetchMock = async (url, init = {}) => {
    const u = String(url)
    if (u.includes("CreateConversation")) {
      state.createCount += 1
      return jsonResponse({ conversation: { conversation_id: `c${state.createCount}` } })
    }
    if (u.includes("DeleteConversation")) {
      state.deleteCount += 1
      return jsonResponse({})
    }
    if (u.includes("StopRun")) {
      state.stopped.push(JSON.parse(init.body).message_id)
      return jsonResponse({})
    }
    if (u.includes("/studio/stream")) {
      const body = JSON.parse(init.body)
      state.streamBodies.push(body)
      if (onStream) {
        const custom = await onStream(body, state)
        if (custom) return custom
      }
      return new Response(streamSse(), { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    throw new Error("unexpected request " + u)
  }
  return { login, state, fetchMock }
}

// 停止和删除会话在回复之后做，等到它做完再数。
async function deleted(state, count) {
  for (let i = 0; i < 200 && state.deleteCount < count; i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(state.deleteCount, count)
}

async function callPluginFetch(login, fetchMock, body) {
  const plugin = _internal.createPlugin({ client: { auth: { set: async () => {} } } })
  const auth = { type: "api", key: "stateful-test-key", metadata: { site: "cn", login } }
  const loader = await plugin.auth.loader(async () => auth)
  const res = await loader.fetch("https://studio.stepfun.com/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, text }
}

const firstTurn = [{ role: "user", content: "q1" }]
const nextTurn = [...firstTurn, { role: "assistant", content: "ok" }, { role: "user", content: "q2" }]
const readTool = { type: "function", function: { name: "Read" } }

const editTool = { type: "function", function: { name: "Edit" } }
const brokenEdit = '{"name":"Edit","arguments":{"file_path":"a.js","new_string":"return "tea""}}'
const fixedEdit = { name: "Edit", arguments: { file_path: "a.js", new_string: 'return "tea"' } }
const editRequest = { model: "step-5", messages: firstTurn, tools: [readTool, editTool], max_tokens: 512 }
const editReply = (text, count = 60) => studioSuccessWithUsage(count, ["text_delta", { delta: text }])

const fence = "```"
const fileTool = {
  type: "function",
  function: {
    name: "Read",
    parameters: {
      type: "object", properties: { file_path: { type: "string" }, limit: { type: "integer" } },
      required: ["file_path"], additionalProperties: false,
    },
  },
}

async function toolResponse(stream, tools, replies) {
  const { login, state, fetchMock } = statefulFixture({
    onStream: (_, s) => replies[s.streamBodies.length - 1](),
  })
  return withHooks({ fetch: fetchMock }, async () => {
    const { text } = await callPluginFetch(login, fetchMock, { ...editRequest, tools, stream })
    const frames = stream
      ? text.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)))
      : [JSON.parse(text)]
    const calls = frames.flatMap(frame => {
      const choice = frame.choices?.[0]
      return (choice?.delta ?? choice?.message)?.tool_calls ?? []
    }).map(({ function: fn }) => ({ name: fn.name, args: JSON.parse(fn.arguments) }))
    assert.equal(state.streamBodies.length, replies.length)
    return { calls, text, usage: frames.at(-1)?.usage }
  })
}

for (const stream of [false, true]) {
  test("normalizes a wrapped Read next to an ordinary call, stream=" + stream, async () => {
    const a = { file_path: "src/main.js" }
    const b = { file_path: "C:\\test\\文件.js", limit: 3 }
    const { calls } = await toolResponse(stream, [fileTool], [() => studioSuccessWithUsage(43,
      ["tool_call_start", { block_index: 0, tool_name: "Read", arguments_json: JSON.stringify(a) }],
      ["tool_call_start", { block_index: 1, tool_name: "Read" }],
      ["tool_call_delta", { block_index: 1, delta: '{"arguments":' }],
      ["tool_call_delta", { block_index: 1, delta: JSON.stringify(JSON.stringify(b)) + "}" }],
    )])
    assert.deepEqual(calls, [{ name: "Read", args: a }, { name: "Read", args: b }])
  })

  test("unwraps one schema-backed layer from JSON and XML, stream=" + stream, async () => {
    const args = { file_path: "README.md" }
    for (const text of [
      JSON.stringify({ name: "Read", arguments: { arguments: args } }),
      JSON.stringify({ name: "Read", arguments: { arguments: JSON.stringify(args) } }),
      '<tool_call_a1><function=Read><parameter=arguments>{"arguments":{"file_path":"README.md"}}</parameter></function></tool_call_a1>',
    ]) {
      const { calls } = await toolResponse(stream, [fileTool], [() => editReply(text)])
      assert.deepEqual(calls, [{ name: "Read", args }])
    }
  })

  test("a literal markdown fence in file content never splits the tool, stream=" + stream, async () => {
    const args = { file_path: "example.md", new_string: "Example:\n~~~js\n1\n~~~\n".replaceAll("~~~", fence) }
    const raw = fence + "json\n" + JSON.stringify({ name: "Edit", arguments: args }) + "\n" + fence
    const { calls, text } = await toolResponse(stream, [editTool], [() => studioSuccessWithUsage(50,
      ...raw.match(/[\s\S]{1,3}/g).map(delta => ["text_delta", { delta }]),
    )])
    assert.deepEqual(calls, [{ name: "Edit", args }])
    assert.doesNotMatch(text, /studio_invalid_tool_call/)
  })

  test("one strict JSON repair may have a whole fence or encoded arguments, stream=" + stream, async () => {
    for (const reply of [
      fence + "json\r\n" + JSON.stringify(fixedEdit) + "\r\n" + fence,
      JSON.stringify({ name: "Edit", arguments: JSON.stringify(fixedEdit.arguments) }),
    ]) {
      const { calls, usage } = await toolResponse(stream, [editTool], [() => editReply(brokenEdit), () => editReply(reply)])
      assert.deepEqual(calls, [{ name: "Edit", args: fixedEdit.arguments }])
      assert.equal(usage.completion_tokens, 120)
    }
  })
}

test("does not reinterpret a tool's real arguments field or an undeclared schema", async () => {
  const args = { arguments: '{"file_path":"README.md"}' }
  for (const parameters of [
    undefined,
    { type: "object", properties: { arguments: { type: "string" } }, required: ["arguments"] },
    { type: "object", properties: { file_path: { type: "string" } } },
  ]) {
    const tool = { type: "function", function: { name: "Read", parameters } }
    const { calls } = await toolResponse(false, [tool], [() => editReply(JSON.stringify({ name: "Read", arguments: args }))])
    assert.deepEqual(calls, [{ name: "Read", args }])
  }
})

test("ambiguous or invalid nested arguments cannot become an executable Read", async () => {
  for (const value of [
    '{"file_path":"a","file_path":"b"}', '{"file_path":"a"} trailing', '{"file_path":"cut',
    { arguments: { file_path: "nested" } }, { file_path: 42 }, { file_path: "a", unknown: true },
    { file_path: "a", limit: "2" }, { limit: 5 }, null, [], "[]",
  ]) {
    const { calls, text } = await toolResponse(false, [fileTool], [
      () => editReply(JSON.stringify({ name: "Read", arguments: { arguments: value } })),
    ])
    assert.deepEqual(calls, [])
    assert.match(text, /studio_invalid_tool_call/)
  }
})

test("duplicate wrapper keys are not resolved by last-key-wins or a rewrite", async () => {
  for (const value of [
    '{"arguments":{"file_path":"a","file_path":"b"}}',
    '{"arguments":{"file_path":"a"},"arg\\u0075ments":{"file_path":"b"}}',
  ]) {
    const { text, calls } = await toolResponse(false, [fileTool], [
      () => editReply('{"name":"Read","arguments":' + value + '}'),
    ])
    assert.deepEqual(calls, [])
    assert.match(text, /studio_invalid_tool_call/)
  }
})

test("rejects conflicting XML parameter blocks instead of keeping the last path", async () => {
  const text = '<tool_call_c><function=Read>' +
    '<parameter=arguments>{"arguments":{"file_path":"a"}}</parameter>' +
    '<parameter=arguments>{"arguments":{"file_path":"b"}}</parameter>' +
    '</function></tool_call_c>'
  const result = await toolResponse(false, [fileTool], [() => editReply(text)])
  assert.deepEqual(result.calls, [])
  assert.match(result.text, /studio_invalid_tool_call/)
})

test("native argument names are decoded before checking for a wrapper", async () => {
  const { calls } = await toolResponse(true, [fileTool], [() => new Response(events(
    ["tool_call_start", { tool_name: "Read", arguments_json: '{"arg\\u0075ments":{"file_path":"a"}}' }],
    ["error", { message: "tool_unavailable" }],
  ))])
  assert.deepEqual(calls, [{ name: "Read", args: { file_path: "a" } }])
})

test("a nested call must obey selection and the output budget", async () => {
  const wrapped = JSON.stringify({ name: "Read", arguments: { arguments: { file_path: "a" } } })
  for (const [options, expected] of [
    [{ tool_choice: editTool }, /studio_invalid_tool_call/],
    [{ max_tokens: 60 }, /studio_output_limit/],
  ]) {
    const { login, state, fetchMock } = statefulFixture({ onStream: () => editReply(wrapped) })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, { ...editRequest, tools: [fileTool, editTool], ...options })
      assert.match(res.text, expected)
      assert.doesNotMatch(res.text, /"tool_calls"/)
      assert.equal(state.streamBodies.length, 1)
    })
  }
})

test("a repair must not accept prose, nested duplicates or partial fences", async () => {
  const good = JSON.stringify(fixedEdit)
  for (const result of [
    "see " + fence + "json\n" + good + "\n" + fence,
    fence + "json\n" + good, fence + "\n" + good + "\n" + fence + " trailing",
    fence + "\n" + good + "\n" + good + "\n" + fence,
    JSON.stringify({ name: "Edit", arguments: '{"a":"one","a":"two"}' }),
  ]) {
    const { calls, text } = await toolResponse(true, [editTool], [() => editReply(brokenEdit), () => editReply(result)])
    assert.deepEqual(calls, [])
    assert.match(text, /studio_invalid_tool_call/)
  }
})

for (const stream of [false, true]) {
  test('a malformed local Edit can be regenerated exactly once before dispatch, stream=' + stream, async () => {
    const { login, state, fetchMock } = statefulFixture({
      onStream: (_, st) => st.streamBodies.length === 1
        ? studioSuccessWithUsage(100, ["reasoning_delta", { delta: "editing" }], ["text_delta", { delta: brokenEdit }])
        : editReply(JSON.stringify(fixedEdit)),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, { ...editRequest, stream })
      assert.doesNotMatch(res.text, /studio_invalid_tool_call/)
      assert.equal(state.streamBodies.length, 2)
      const [first, retry] = state.streamBodies
      assert.equal(retry.conversation_id, first.conversation_id)
      assert.equal(retry.chat.model.config.max_tokens, 412)
      assert.match(retry.chat.content, /Edit/)
      assert.doesNotMatch(retry.chat.content, /tea/)
      assert.equal(state.deleteCount, 1)
      assert.equal(state.stopped.length, 0)
      const frames = stream
        ? res.text.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)))
        : [JSON.parse(res.text)]
      const calls = frames.flatMap(f => (f.choices[0]?.delta ?? f.choices[0]?.message)?.tool_calls ?? [])
      assert.equal(calls.length, 1)
      assert.equal(calls[0].function.name, "Edit")
      assert.deepEqual(JSON.parse(calls[0].function.arguments), fixedEdit.arguments)
      const usage = frames.at(-1).usage
      assert.equal(usage.completion_tokens, 160)
      assert.equal(usage.prompt_tokens, 4128)
      assert.equal(usage.total_tokens, 4288)
      assert.match(res.text, /"finish_reason":"tool_calls"/)
    })
  })
}

const writeTool = {
  type: "function",
  function: {
    name: "Write",
    parameters: {
      type: "object", properties: { file_path: { type: "string" }, content: { type: "string" } },
      required: ["file_path", "content"], additionalProperties: false,
    },
  },
}
const fileEditTool = {
  type: "function",
  function: {
    name: "Edit",
    parameters: {
      type: "object",
      properties: {
        file_path: { type: "string" }, old_string: { type: "string" },
        new_string: { type: "string" }, replace_all: { type: "boolean" },
      },
      required: ["file_path", "old_string", "new_string"], additionalProperties: false,
    },
  },
}

test("file tools do not impose an edit size or a multi-turn writing plan", () => {
  const req = {
    model: "step-5", tools: [fileTool, fileEditTool, writeTool],
    messages: [{ role: "user", content: "Implement the parser" }],
  }
  const initial = _internal.studioChatFromRequest(req)
  const next = _internal.studioChatFromRequest({
    ...req, messages: [{ role: "tool", name: "Bash", content: "not ok 6 - blank" }],
  }, { omitSystemPrompt: true })
  for (const text of [initial.systemPrompt, next.chat.content]) {
    assert.doesNotMatch(text, /20\s*行|小范围修改|分段添加|完整首段/)
    assert.match(text, /content_lines/)
  }
  assert.match(next.chat.content, /not ok 6 - blank/)
  assert.equal(next.chat.system_prompt, undefined)
})

const bashFileTool = {
  type: "function",
  function: {
    name: "Bash",
    parameters: {
      type: "object", properties: { command: { type: "string" }, description: { type: "string" } },
      required: ["command"], additionalProperties: false,
    },
  },
}
const editBase = { file_path: "a.js", old_string: "one" }
const completeCalls = [
  [fileEditTool, "string boolean", { ...editBase, new_string: "two", replace_all: "true" }],
  [fileEditTool, "absent new_string", editBase],
  [fileEditTool, "explicit deletion", { ...editBase, new_string: "" }],
  [fileTool, "path alias", { path: "a.js" }],
  [fileTool, "blank file_path", { file_path: "" }],
  [fileTool, "unexpected type", { file_path: 4 }],
  [fileTool, "missing file_path", { limit: 3 }],
  [bashFileTool, "repeated description", '{"command":"echo ok","description":"same","description":"same"}'],
  [bashFileTool, "last value wins", '{"command":"echo ok","description":"one","descrip\\u0074ion":"two"}'],
]

function nativeReply(name, args) {
  return studioSuccessWithUsage(45, ["tool_call_start", { tool_name: name, arguments_json: args }])
}

for (const stream of [false, true]) {
  for (const [tool, label, input] of completeCalls) {
    const name = tool.function.name
    test(name + " hands complete arguments to the client: " + label + ", stream=" + stream, async () => {
      const raw = typeof input === "string" ? input : JSON.stringify(input)
      for (const reply of [
        () => editReply('{"name":"' + name + '","arguments":' + raw + '}'),
        () => nativeReply(name, raw),
      ]) {
        const { calls, text } = await toolResponse(stream, [tool], [reply])
        assert.doesNotMatch(text, /studio_invalid_tool_call/)
        assert.deepEqual(calls, [{ name, args: JSON.parse(raw) }])
      }
    })
  }

  test("incomplete or mistyped fields still reject an unwrapped Edit, stream=" + stream, async () => {
    for (const args of [editBase, { ...editBase, new_string: "x", replace_all: "false" }]) {
      const wrapped = { arguments: args }
      for (const reply of [
        () => editReply(JSON.stringify({ name: "Edit", arguments: wrapped })),
        () => nativeReply("Edit", JSON.stringify(wrapped)),
      ]) {
        const { calls, text } = await toolResponse(stream, [fileEditTool], [reply])
        assert.deepEqual(calls, [])
        assert.match(text, /studio_invalid_tool_call/)
      }
    }
  })

  test("encoded arguments keep the distinction between original JSON and repairs, stream=" + stream, async () => {
    const args = '{"command":"echo ok","description":"one","description":"two"}'
    const text = JSON.stringify({ name: "Bash", arguments: args })
    const r = await toolResponse(stream, [bashFileTool], [() => editReply(text)])
    assert.deepEqual(r.calls, [{ name: "Bash", args: JSON.parse(args) }])
    for (const raw of [
      JSON.stringify({ name: "Read", arguments: '{"path":"a",}' }),
      '{"name":"Read","arguments":{"path":"a",}}',
      '{"name":"Read","arguments":{"file_path":"a","file_path":"b",}}',
      JSON.stringify({ name: "Read", arguments: '{"arguments":{"file_path":"a","file_path":"b"}}' }),
    ]) {
      const result = await toolResponse(stream, [fileTool], [() => editReply(raw)])
      assert.deepEqual(result.calls, [])
      assert.match(result.text, /studio_invalid_tool_call/)
    }
  })

  test("XML arguments preserve original keys but validate repaired JSON, stream=" + stream, async () => {
    const xml = (name, raw) => () => editReply('<tool_call_a><function=' + name + '><parameter=arguments>' +
      raw + '</parameter></function></tool_call_a>')
    const plain = await toolResponse(stream, [bashFileTool], [
      xml("Bash", '{"command":"echo ok","description":"one","description":"two"}'),
    ])
    assert.deepEqual(plain.calls, [{ name: "Bash", args: { command: "echo ok", description: "two" } }])
    const repaired = await toolResponse(stream, [fileTool], [xml("Read", '{"path":"a",}')])
    assert.deepEqual(repaired.calls, [])
    assert.match(repaired.text, /studio_invalid_tool_call/)
  })
}

const mixedWrite = '{"name":"Write","arguments":{"file_path":"test/a.mjs","content":"import test from "node:test"\n' +
  'test("first", () => {})\n\n</parameter>\n<parameter=mime_type>\ntext/javascript\n</parameter>\n</function>\n</tool_call_123a>'
const rewrittenWrite = { name: "Write", arguments: { file_path: "test/a.mjs", content_lines: ['import test from "node:test"', 'test("first", () => {})', ""] } }

const sourceLines = ["import test from 'node:test'", 'const mark = "\\n\\"x\\""','', 'console.log(mark)', '']
const lineWrite = { name: "Write", arguments: { file_path: "src/task.mjs", content: sourceLines } }
const xmlEnd = "\n</parameter>\n</function>\n</tool_call_24b82c79>"
const lineWithTail = JSON.stringify(lineWrite).slice(0, -1) + xmlEnd

const shortWrite = JSON.stringify(rewrittenWrite).slice(0, -1)
const emptyRead = '{"name":"Read","arguments":{}}'
const properRead = { name: "Read", arguments: { file_path: "src/真实 路径.mjs" } }

for (const stream of [false, true]) {
  test("r2 complete Write lines missing one outer brace survive chunking without a second request, stream=" + stream, async () => {
    for (const input of [shortWrite, fence + "json\n" + shortWrite + "\n" + fence]) {
      const { calls } = await toolResponse(stream, [writeTool], [
        () => studioSuccessWithUsage(55, ...Array.from(input, delta => ["text_delta", { delta }])),
      ])
      assert.deepEqual(calls, [{ name: "Write", args: {
        file_path: "test/a.mjs", content: rewrittenWrite.arguments.content_lines.join("\n"),
      } }])
    }
  })

  test("r2 one explicitly empty Read can be corrected once in the same conversation, stream=" + stream, async () => {
    const { login, state, fetchMock } = statefulFixture({
      onStream: (_, s) => s.streamBodies.length === 1 ? editReply(emptyRead, 42) : editReply(JSON.stringify(properRead), 33),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const messages = [{ role: "user", content: '请读取 "src/真实 路径.mjs"。' }]
      const res = await callPluginFetch(login, fetchMock, { ...editRequest, messages, tools: [fileTool], stream })
      assert.equal(state.streamBodies.length, 2)
      const [a, b] = state.streamBodies
      assert.equal(a.conversation_id, b.conversation_id)
      assert.equal(b.chat.model.config.max_tokens, 470)
      assert.match(b.chat.content, /file_path/)
      assert.match(res.text, /真实 路径/)
      assert.match(res.text, /"completion_tokens":75/)
      assert.doesNotMatch(res.text, /"arguments":"\{\}"/)
    })
  })

  test("failed empty Read correction returns the original call, stream=" + stream, async () => {
    for (const raw of [
      "null", emptyRead, '{"name":"TaskList","arguments":{}}', JSON.stringify(properRead) + emptyRead,
      '{"name":"Read","arguments":{"file_path":"   "}}',
      '{"name":"Read","arguments":{"file_path":"a","unknown":1}}',
      '{"name":"Read","arguments":{"file_path":"a","file_path":"b"}}',
    ]) {
      const result = await toolResponse(stream, [fileTool, noArgTool], [
        () => editReply(emptyRead), () => editReply(raw),
      ])
      assert.deepEqual(result.calls, [{ name: "Read", args: {} }])
      assert.doesNotMatch(result.text, /studio_invalid_tool_call/)
      assert.equal(result.usage.completion_tokens, 120)
    }
  })

  test("empty Read needs no extra request when correction is unavailable, stream=" + stream, async () => {
    for (const input of [
      () => editReply('<tool_call_a><function=Read></function></tool_call_a>'),
      () => editReply(emptyRead, 385),
      () => nativeReply("Read", "{}"),
      () => new Response(streamSseEnding([emptyRead], "MESSAGE_STATUS_SUCCESS")),
    ]) {
      const r = await toolResponse(stream, [fileTool], [input])
      assert.deepEqual(r.calls, [{ name: "Read", args: {} }])
    }
  })

  test("failed transport or empty reply during correction keeps Read without a third request, stream=" + stream, async () => {
    for (const [reply, tokens] of [
      [() => jsonResponse({ message: "unavailable" }, 502), 60],
      [() => studioSuccessWithUsage(15), 75],
      [() => editReply("cut", 452), 512],
    ]) {
      const result = await toolResponse(stream, [fileTool], [() => editReply(emptyRead), reply])
      assert.deepEqual(result.calls, [{ name: "Read", args: {} }])
      assert.equal(result.usage.completion_tokens, tokens)
    }
  })

  test("a batch keeps empty Read calls in order for client validation, stream=" + stream, async () => {
    const calls = [{ name: "Read", args: {} }, { name: "Read", args: properRead.arguments }, { name: "Read", args: {} }]
    const raw = emptyRead + JSON.stringify(properRead) + '{"arguments":{},"name":"Read"}'
    const r = await toolResponse(stream, [fileTool], [() => editReply(raw)])
    assert.deepEqual(r.calls, calls)
  })

  test("r2 keep a uniquely placed top-level Read file_path, stream=" + stream, async () => {
    const raw = JSON.stringify({ name: "Read", file_path: properRead.arguments.file_path })
    const { calls } = await toolResponse(stream, [fileTool], [() => editReply(raw)])
    assert.deepEqual(calls, [{ name: "Read", args: properRead.arguments }])
  })
}

test("r2 an empty Read correction cannot introduce a new path or borrow one from a tool result", async () => {
  for (const [user, path] of [
    ["read README.md", "unrelated.txt"],
    ["read ./lib/index.mjs", "index.mjs"],
    ["read ./index.mjs.bak", "./index.mjs"],
    ['read "src/真实 路径.mjs"', "路径.mjs"],
    ["read `src/完整 文件名.js`", "文件名.js"],
    ["读取“hello world.txt”", "world.txt"],
    ["read src/a[1].js", "src/a"],
    ["read src/a.js(bak)", "src/a.js"],
    ["read src/report,final.csv", "src/report"],
    ["read README.md", "实际路径"],
  ]) {
    const messages = [
      { role: "user", content: path },
      { role: "user", content: user },
      { role: "tool", content: path, name: "Bash" },
    ]
    const { login, state, fetchMock } = statefulFixture({ onStream: (_, s) => s.streamBodies.length === 1
      ? editReply(emptyRead) : editReply(JSON.stringify({ name: "Read", arguments: { file_path: path } })) })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, { ...editRequest, messages, tools: [fileTool] })
      assert.equal(state.streamBodies.length, 2)
      assert.doesNotMatch(state.streamBodies[1].chat.content, /实际路径/)
      const calls = JSON.parse(res.text).choices[0].message.tool_calls
      assert.deepEqual(calls.map(call => call.function), [{ name: "Read", arguments: "{}" }])
    })
  }
})

test("r2 verify complete unquoted Read paths including punctuation in a filename", async () => {
  for (const path of ["src/a[1].js", "src/a.js(bak)", "src/report,final.csv"]) {
    const { login, fetchMock } = statefulFixture({ onStream: (_, s) => s.streamBodies.length === 1
      ? editReply(emptyRead) : editReply(JSON.stringify({ name: "Read", arguments: { file_path: path } })) })
    await withHooks({ fetch: fetchMock }, async () => {
      const messages = [{ role: "user", content: "read " + path + " please" }]
      const res = await callPluginFetch(login, fetchMock, { ...editRequest, messages, tools: [fileTool] })
      assert.equal(res.status, 200)
      const [call] = JSON.parse(res.text).choices[0].message.tool_calls
      assert.deepEqual(JSON.parse(call.function.arguments), { file_path: path })
    })
  }
})

test("r2 top-level Read recovery requires one isolated call on a completed stream", async () => {
  const single = '{"name":"Read","file_path":"file.txt"}'
  for (const reply of [
    () => editReply("示例 " + single), () => editReply(single + " 仅供参考"),
    () => editReply(single + JSON.stringify(properRead)), () => editReply(single + single),
    () => studioSuccessWithUsage(23, ["text_delta", { delta: single }], ["tool_call_start", { tool_name: "Read", arguments_json: '{"file_path":"a"}' }]),
    () => new Response(streamSseEnding([single], "MESSAGE_STATUS_PARTIAL")),
    () => editReply(single, 512),
  ]) {
    const { calls } = await toolResponse(true, [fileTool], [reply])
    assert.deepEqual(calls, [])
  }
})

test("r2 missing Write braces are not guessed beyond a single outer brace", async () => {
  for (const reply of [
    () => editReply(shortWrite.slice(0, -1)), () => editReply(shortWrite.slice(0, -2)),
    () => editReply(shortWrite + " text"), () => editReply(shortWrite + shortWrite),
    () => editReply(shortWrite.replace('"file_path":', '"file_path":"b","file_path":')),
    () => editReply(shortWrite, 512),
    () => new Response(streamSseEnding([shortWrite], "MESSAGE_STATUS_PARTIAL")),
    () => new Response(streamSseEnding([shortWrite], "MESSAGE_STATUS_CENSORED")),
    () => new Response(streamSseEnding([shortWrite], undefined)),
  ]) {
    const r = await toolResponse(true, [writeTool], [reply])
    assert.deepEqual(r.calls, [])
  }
})

test("r2 native serialized Write lines tolerate only isolated JSON fences and one trailing comma", async () => {
  const lines = ['const text = "a,]"', "const fence = '```'", ""]
  const raw = JSON.stringify(lines)
  const withComma = raw.slice(0, -1) + ", \n]"
  const fenced = fence + "json\n" + raw + "\n" + fence
  const native = content_lines => () => studioSuccessWithUsage(63, ["tool_call_start", {
    tool_name: "Write", arguments_json: JSON.stringify({ file_path: "file.js", content_lines }),
  }])
  for (const content of [withComma, fenced]) {
    const { calls } = await toolResponse(true, [writeTool], [native(content)])
    assert.deepEqual(calls, [{ name: "Write", args: { file_path: "file.js", content: lines.join("\n") } }])
  }
  for (const content of [raw.slice(0, -1), raw + raw, '["a" "b"]', '["a",,]', "text " + fenced, fenced + " extra", fenced.slice(0, -1)]) {
    const { calls } = await toolResponse(true, [writeTool], [native(content)])
    assert.deepEqual(calls, [])
  }
})

test("r2 refusal with real usage cannot reformat an empty Read or complete a Write", async () => {
  for (const delta of [emptyRead, shortWrite]) {
    const reply = () => new Response(events(
      ["text_delta", { delta }],
      ["final", { usage: { tokens_in: "205", tokens_out: "48" } }],
      ["done", { final_status: "MESSAGE_STATUS_CENSORED" }],
    ))
    const { calls, text } = await toolResponse(false, [fileTool, writeTool], [reply])
    assert.deepEqual(calls, [])
    assert.match(text, /content_filter/)
  }
})

test("r2 no Read correction on non-success or with another tool selected", async () => {
  for (const status of ["MESSAGE_STATUS_CANCELLED", "MESSAGE_STATUS_FAILED", "MESSAGE_STATUS_PARTIAL", "MESSAGE_STATUS_CENSORED", undefined]) {
    const r = await toolResponse(false, [fileTool], [() => new Response(streamSseEnding([emptyRead], status))])
    assert.deepEqual(r.calls, [])
  }
  const r = await toolResponse(false, [writeTool], [() => editReply(emptyRead)])
  assert.deepEqual(r.calls, [])
})

for (const stream of [false, true]) {
  test("complete line array with Studio closing tags is delivered once on success, stream=" + stream, async () => {
    const { calls, usage } = await toolResponse(stream, [writeTool], [
      () => studioSuccessWithUsage(95, ...lineWithTail.match(/[\s\S]{1,2}/g).map(delta => ["text_delta", { delta }])),
    ])
    assert.deepEqual(calls, [{ name: "Write", args: { file_path: "src/task.mjs", content: sourceLines.join("\n") } }])
    assert.equal(usage.completion_tokens, 95)
  })
}

test("only the outer brace may be missing before a complete Studio trailer", async () => {
  for (const make of [
    () => editReply(lineWithTail.slice(0, -1)),
    () => editReply(JSON.stringify(lineWrite).slice(0, -2) + xmlEnd),
    () => editReply(lineWithTail.replace('"file_path":', '"file_path":"b","file_path":')),
    () => editReply(lineWithTail + " extra"),
    () => editReply(lineWithTail, 512),
    () => new Response(streamSseEnding([lineWithTail], "MESSAGE_STATUS_PARTIAL")),
    () => new Response(streamSseEnding([lineWithTail], undefined)),
  ]) {
    const { calls } = await toolResponse(false, [writeTool], [make])
    assert.deepEqual(calls, [])
  }
})

test("one same-path rewrite can also end in explicit Studio closing tags", async () => {
  const last = JSON.stringify(rewrittenWrite).slice(0, -1) + xmlEnd
  const { calls } = await toolResponse(false, [writeTool], [() => editReply(mixedWrite), () => editReply(last)])
  assert.deepEqual(calls, [{ name: "Write", args: { file_path: "test/a.mjs", content: rewrittenWrite.arguments.content_lines.join("\n") } }])
})

test("a pending XML-ended Write cannot be displaced by a later native call", async () => {
  const { calls, text } = await toolResponse(true, [writeTool, fileTool], [() => studioSuccessWithUsage(95,
    ["text_delta", { delta: lineWithTail }],
    ["tool_call_start", { tool_name: "Read", arguments_json: '{"file_path":"b.mjs"}' }],
  )])
  assert.deepEqual(calls, [])
  assert.match(text, /studio_invalid_tool_call/)
})

test("r3 an unfinished Edit cannot be displaced by a native Write", async () => {
  const head = '{"name":"Edit","arguments":{"file_path":"a","old_string":"foo","new_string":"part'
  const xml = "<tool_call_123a><function=Edit><parameter=file_path>a</parameter>"
  for (const cut of [
    head, fence + "json\n" + head, head.replace("Edit", "functions.Edit"),
    '{"arguments":{"file_path":"a"},"name":"Edit"', head.replace('"name"', '"tool_name"'),
    xml + "<parameter=old_string>foo", xml + "<parameter=arguments>{bad}</parameter>",
  ]) {
    const { calls, text } = await toolResponse(true, [fileEditTool, writeTool], [() => studioSuccessWithUsage(60,
      ["text_delta", { delta: cut }],
      ["tool_call_start", { tool_name: "Write", arguments_json: '{"file_path":"a","content":"other"}' }],
    )])
    assert.deepEqual(calls, [])
    assert.match(text, /studio_invalid_tool_call/)
  }
})

test("a Write repair using the original line-array schema is decoded just once", async () => {
  const args = { file_path: "test/a.mjs", content: sourceLines }
  for (const tail of ["", xmlEnd]) {
    const body = JSON.stringify({ name: "Write", arguments: args })
    const { calls } = await toolResponse(false, [writeTool], [
      () => editReply(mixedWrite), () => editReply(tail ? body.slice(0, -1) + tail : body),
    ])
    assert.deepEqual(calls, [{ name: "Write", args: { file_path: args.file_path, content: sourceLines.join("\n") } }])
  }
})

test("Write line transport preserves blank lines and does not change caller schema or other tools", async () => {
  const tool = structuredClone(writeTool)
  const content = ["const x = 1", "", "console.log(x)", ""]
  const args = { file_path: "a.js", content }
  const raw = JSON.stringify({ name: "Write", arguments: args })
  const result = await toolResponse(false, [tool], [() => editReply(raw)])
  assert.deepEqual(result.calls, [{ name: "Write", args: { file_path: "a.js", content: content.join("\n") } }])
  assert.deepEqual(tool, writeTool)
  const other = structuredClone(tool)
  other.function.parameters.properties.content = { type: "array", items: { type: "string" } }
  const nativeArray = await toolResponse(false, [other], [() => editReply(raw)])
  assert.deepEqual(nativeArray.calls, [{ name: "Write", args }])
})

test("after a tool result, remind only an enabled file Write to keep line arrays within the byte budget", () => {
  const req = {
    model: "step-5", tools: [fileTool, writeTool],
    messages: [{ role: "tool", name: "Read", content: "多行内容".repeat(8000) }],
  }
  const options = { omitSystemPrompt: true, maxBodyBytes: 4096 }
  const reply = _internal.studioChatFromRequest(req, options)
  assert.match(reply.content, /多行内容/)
  assert.match(reply.content, /Write 的 content_lines 用字符串数组/)
  const body = { conversation_id: "0".repeat(20), kind: "chat", chat: reply.chat }
  assert.ok(Buffer.byteLength(JSON.stringify(body)) <= options.maxBodyBytes)
  const custom = structuredClone(writeTool)
  custom.function.parameters.properties.arguments = { type: "string" }
  for (const patch of [
    { tools: [custom] },
    { tools: [fileTool] },
    { tool_choice: "none" },
    { tool_choice: { type: "function", function: { name: "Read" } } },
    { messages: [{ role: "user", content: "hello" }] },
  ]) {
    const other = _internal.studioChatFromRequest({ ...req, ...patch }, options)
    assert.doesNotMatch(other.content, /Write 的 content/)
  }
})

test("a short follow-up names only eligible tools and required fields, even without the system prompt", () => {
  const req = {
    model: "step-5", tools: [fileTool, writeTool],
    messages: [{ role: "tool", name: "Read", content: "abc" }],
  }
  const suffix = body => _internal.studioChatFromRequest({ ...req, ...body }, { omitSystemPrompt: true }).content
  assert.match(suffix({}), /Read\(file_path\).*Write\(file_path,content_lines\)/)
  assert.doesNotMatch(suffix({ tool_choice: { type: "function", function: { name: "Read" } } }), /Write|limit/)
  assert.doesNotMatch(suffix({ tool_choice: "none" }), /本轮可用/)
  assert.doesNotMatch(suffix({ tools: [{ name: "x\nrogue" }] }), /rogue/)
  assert.doesNotMatch(suffix({ tools: Array(100).fill(fileTool) }), /本轮可用/)
})

const noArgTool = { name: "TaskList", input_schema: { type: "object", properties: {}, additionalProperties: false } }

for (const stream of [false, true]) {
  test(`unwrap only a strict empty argument object for a closed zero-field tool (stream=${stream})`, async () => {
    for (const value of ["{}", {}]) {
      const args = { arguments: value }
      const native = () => studioSuccessWithUsage(30, ["tool_call_start", { tool_name: "TaskList", arguments_json: JSON.stringify(args) }])
      const bridged = () => editReply(JSON.stringify({ name: "TaskList", arguments: args }))
      for (const reply of [native, bridged]) {
        const { calls } = await toolResponse(stream, [noArgTool], [reply])
        assert.deepEqual(calls, [{ name: "TaskList", args: {} }])
      }
    }
  })
}

test("never discard parameters for open, optional, invalid or nonempty no-argument calls", async () => {
  const empty = noArgTool.input_schema
  for (const [schema, value] of [
    [empty, "[]"], [empty, "{} tail"], [empty, { x: 1 }], [empty, null],
    [{ ...empty, additionalProperties: true }, "{}"],
    [{ ...empty, properties: { arguments: { type: "string" } } }, "{}"],
    [{ ...empty, properties: { filter: { type: "string" } } }, "{}"],
    [{ ...empty, required: ["file_path"] }, "{}"],
  ]) {
    const args = { arguments: value }
    const tool = { name: "TaskList", input_schema: schema }
    const { calls } = await toolResponse(false, [tool], [() => editReply(JSON.stringify({ name: tool.name, arguments: args }))])
    assert.ok(!calls.length || Object.hasOwn(calls[0].args, "arguments"))
  }
})

test("a Write with its own arguments property keeps its original schema", () => {
  const custom = structuredClone(writeTool)
  custom.function.parameters.properties.arguments = { type: "string" }
  const { systemPrompt } = _internal.studioChatFromRequest({ ...editRequest, tools: [custom] })
  assert.doesNotMatch(systemPrompt, /多行 Write 示例/)
  assert.match(systemPrompt, /"content":\{"type":"string"\}/)
})

for (const stream of [false, true]) {
  test(`empty tool replies identify the phase without exposing the underlying content or retrying (stream=${stream})`, async () => {
    const reasoning = () => studioSuccessWithUsage(25, ["reasoning_delta", { delta: "only-thinking" }])
    const unavailable = () => studioSuccessWithUsage(25, ["tool_call_start", { tool_name: "unknown_tool" }])
    for (const [replies, phase] of [
      [[reasoning], /只返回了思考内容/],
      [[unavailable], /未匹配本地工具/],
      [[() => editReply(mixedWrite), reasoning], /格式重写时只返回了思考内容/],
    ]) {
      const { text, calls } = await toolResponse(stream, [writeTool], replies)
      const error = stream ? text.split("\n").find(line => line.startsWith('data: {"error"')) : text
      assert.match(error, /studio_empty_reply/)
      assert.match(error, phase)
      assert.doesNotMatch(error, /only-thinking|unknown_tool|test\/a\.mjs/)
      assert.deepEqual(calls, [])
    }
  })
}

test("the Studio Write schema gives line transport a distinct name without changing the caller", () => {
  const parameters = writeTool.function.parameters
  const { systemPrompt, toolSchemas } = _internal.studioChatFromRequest({ ...editRequest, tools: [writeTool] })
  const visible = JSON.parse(systemPrompt.match(/arguments JSON schema: (.+)/)[1])
  assert.deepEqual(visible.required, ["file_path", "content_lines"])
  assert.equal(visible.properties.content_lines.type, "array")
  assert.equal(visible.properties.content, undefined)
  assert.equal(toolSchemas.get("Write"), parameters)
  assert.equal(parameters.properties.content.type, "string")
})

for (const stream of [true, false]) {
  test(`only content_lines decodes a serialized array of source lines (stream=${stream})`, async () => {
    const body = JSON.stringify(sourceLines)
    const target = "src/main.mjs"
    const expected = [{ name: "Write", args: { file_path: target, content: sourceLines.join("\n") } }]
    const call = { name: "Write", arguments: { file_path: target, content_lines: body } }
    const xml = "<tool_call_abc><function=Write><parameter=file_path>" + target + "</parameter>" +
      "<parameter=content_lines>" + body + "</parameter></function></tool_call_abc>"
    for (const reply of [
      () => editReply(JSON.stringify(call)),
      () => editReply(xml),
      () => studioSuccessWithUsage(50, ["tool_call_start", { tool_name: "Write", arguments_json: JSON.stringify(call.arguments) }]),
      () => editReply(JSON.stringify({ name: "Write", arguments: { arguments: JSON.stringify(call.arguments) } })),
    ]) {
      assert.deepEqual((await toolResponse(stream, [writeTool], [reply])).calls, expected)
    }
    const literal = { file_path: target, content: body }
    const reply = () => editReply(JSON.stringify({ name: "Write", arguments: literal }))
    assert.deepEqual((await toolResponse(stream, [writeTool], [reply])).calls, [{ name: "Write", args: literal }])
  })
}

test("line transport preserves custom content_lines fields and rejects collisions and damaged lines", async () => {
  const custom = structuredClone(writeTool)
  custom.function.parameters.properties.content_lines = { type: "string" }
  const args = { file_path: "a", content: "literal", content_lines: '["a"]' }
  const reply = () => editReply(JSON.stringify({ name: "Write", arguments: args }))
  assert.deepEqual((await toolResponse(false, [custom], [reply])).calls, [{ name: "Write", args }])
  assert.deepEqual((await toolResponse(false, [writeTool], [reply])).calls, [])
  for (const value of ['["a",4]', '["a"] extra', '[]', null, { x: 1 }]) {
    const bad = () => editReply(JSON.stringify({ name: "Write", arguments: { file_path: "a", content_lines: value } }))
    assert.deepEqual((await toolResponse(false, [writeTool], [bad])).calls, [])
  }
})

test("Write line transport rejects non-string elements and missing paths", async () => {
  for (const args of [{ file_path: "a.js", content: [3] }, { content: ["abc"] }]) {
    const { calls } = await toolResponse(true, [writeTool], [() => editReply(JSON.stringify({ name: "Write", arguments: args }))])
    assert.deepEqual(calls, [])
  }
})

test("one wrapper around encoded Write lines is normalized in schema order", async () => {
  const source = JSON.stringify({ name: "Write", arguments: { arguments: JSON.stringify(lineWrite.arguments) } })
  const { calls } = await toolResponse(true, [writeTool], [() => editReply(source)])
  assert.deepEqual(calls, [{ name: "Write", args: { file_path: "src/task.mjs", content: sourceLines.join("\n") } }])
})

for (const stream of [true, false]) {
  test("a single mixed JSON/XML Write must come back as a complete same-path rewrite, stream=" + stream, async () => {
    const { calls, usage } = await toolResponse(stream, [writeTool], [
      () => studioSuccessWithUsage(90, ...mixedWrite.match(/[\s\S]{1,5}/g).map(delta => ["text_delta", { delta }])),
      () => editReply(JSON.stringify(rewrittenWrite)),
    ])
    assert.deepEqual(calls, [{ name: "Write", args: {
      file_path: "test/a.mjs", content: 'import test from "node:test"\ntest("first", () => {})\n',
    } }])
    assert.equal(usage.completion_tokens, 150)
  })
}

test("only the mixed Write format repair uses a non-thinking turn with the remaining budget", async () => {
  const { login, state, fetchMock } = statefulFixture({
    onStream: (_, st) => st.streamBodies.length === 1 ? editReply(mixedWrite, 122) : editReply(JSON.stringify(rewrittenWrite)),
  })
  await withHooks({ fetch: fetchMock }, async () => {
    const res = await callPluginFetch(login, fetchMock, { ...editRequest, tools: [writeTool], reasoning_effort: "high" })
    assert.equal(res.status, 200)
    assert.equal(state.streamBodies.length, 2)
    const [first, second] = state.streamBodies
    assert.equal(first.chat.model.config.thinking, true)
    assert.equal(first.conversation_id, second.conversation_id)
    assert.equal(second.chat.model.config.thinking, false)
    assert.equal(second.chat.model.config.effort, undefined)
    assert.equal(second.chat.model.config.max_tokens, 390)
    assert.doesNotMatch(second.chat.content, /test\/a\.mjs|node:test/)
  })
})

test("a truncated or ambiguous mixed Write cannot initiate a rewrite", async () => {
  for (const reply of [
    () => editReply(mixedWrite.slice(0, -3)),
    () => editReply(mixedWrite.replace('import test', '</parameter><function=Other>import test')),
    () => editReply(mixedWrite.replace('import test', '{"name":"Bash","arguments":{}}')),
    () => editReply(mixedWrite + mixedWrite),
    () => editReply(mixedWrite, 512),
    () => editReply(mixedWrite, 385),
    () => new Response(streamSseEnding([mixedWrite], "MESSAGE_STATUS_PARTIAL")),
    () => new Response(streamSseEnding([mixedWrite], "MESSAGE_STATUS_SUCCESS")),
  ]) {
    const result = await toolResponse(false, [writeTool], [reply])
    assert.deepEqual(result.calls, [])
    assert.doesNotMatch(result.text, /test\/a\.mjs|mime_type/)
  }
})

test("mixed Write guards apply even with trailing braces, escaped conflicts or another valid call", async () => {
  const previous = JSON.stringify({ name: "Read", arguments: { file_path: "b.mjs" } })
  for (const raw of [
    '{"name":"Write","arguments":{"file_path":"test/a.mjs","content":"x"</parameter></function></tool_call_a1>}}',
    '{"name":"Write","arguments":{"file_path":"test/a.mjs","content":"x","content_lines":["y"]}' + xmlEnd,
    '{"name":"Write","arguments":{"file_path":"test/a.mjs","content":"x","content_\\u006cines":["y"]}' + xmlEnd,
    mixedWrite.replace("import test", '"\\u0066ile_path":"b.mjs"'),
    previous + mixedWrite,
  ]) {
    const { calls, text } = await toolResponse(false, [fileTool, writeTool], [() => editReply(raw)])
    assert.deepEqual(calls, [])
    assert.match(text, /studio_invalid_tool_call/)
  }
})

test("a mixed Write rejects a different path, extra fields, non-string lines and a second malformed result", async () => {
  for (const args of [
    { ...rewrittenWrite.arguments, file_path: "b.mjs" },
    { ...rewrittenWrite.arguments, content: "also" },
    { file_path: "test/a.mjs", content_lines: [4] },
    { file_path: "test/a.mjs", content: "" },
    null,
  ]) {
    const reply = args ? JSON.stringify({ name: "Write", arguments: args }) : mixedWrite
    const { text, calls } = await toolResponse(true, [writeTool], [() => editReply(mixedWrite), () => editReply(reply)])
    assert.deepEqual(calls, [])
    assert.match(text, /studio_invalid_tool_call/)
    assert.doesNotMatch(text, /test\/a\.mjs|mime_type/)
  }
})

test("regeneration rejects changed names, duplicate keys, multiple calls, prose and invalid JSON", async () => {
  const good = JSON.stringify(fixedEdit)
  for (const text of [
    '{"name":"Read","arguments":{"file_path":"b.js"}}',
    '{"name":"Edit","arguments":{"file_path":"a","file_path":"b"}}',
    good + good, "ok " + good, brokenEdit, good.slice(0, -1), '{"name":"Edit"}',
  ]) {
    const { login, state, fetchMock } = statefulFixture({
      onStream: (_, st) => editReply(st.streamBodies.length === 1 ? brokenEdit : text),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, { ...editRequest, stream: true })
      assert.match(res.text, /studio_invalid_tool_call/)
      assert.doesNotMatch(res.text, /"tool_calls"|tea|b\.js/)
      assert.equal(state.streamBodies.length, 2)
      assert.equal(state.deleteCount, 1)
    })
  }
})

test("an incomplete, disallowed, mixed or ambiguous first response must not start regeneration", async () => {
  for (const makeReply of [
    () => editReply(brokenEdit.replace('"Edit"', '"Other"')),
    () => editReply(brokenEdit + brokenEdit),
    () => editReply("```json\n" + brokenEdit + "\n" + brokenEdit + "\n```"),
    () => editReply('{"name":"Edit","arguments":{},"function":{"name":"Other","arguments":{}}}'),
    () => editReply('{"name":"Edit","arguments":{"file_path":"a.js","new_string":"cut'),
    () => editReply('note ' + brokenEdit),
    () => editReply(brokenEdit, 512),
    () => editReply(brokenEdit, 385),
    () => editReply(brokenEdit, 0),
    () => new Response(streamSseEnding([brokenEdit], "MESSAGE_STATUS_SUCCESS")),
    () => new Response(streamSseEnding([brokenEdit], "MESSAGE_STATUS_PARTIAL")),
    () => new Response(streamSseEnding([brokenEdit], undefined)),
    () => studioSuccessWithUsage(40, ["tool_call_start", { tool_name: "remote" }], ["text_delta", { delta: brokenEdit }]),
  ]) {
    const { login, state, fetchMock } = statefulFixture({ onStream: makeReply })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, editRequest)
      assert.doesNotMatch(res.text, /"tool_calls"/)
      assert.equal(state.streamBodies.length, 1)
    })
  }
})

test("reports a specific safe reason when no tool rewrite can be attempted", async () => {
  for (const [raw, expected] of [
    [brokenEdit + brokenEdit, /多条/],
    ['{"name":"Edit","arguments":{"file_path":"secret-path', /不完整/],
    ['{"name":"Unknown","arguments":{}}', /工具选择|允许/],
  ]) {
    const result = await toolResponse(false, [editTool], [() => editReply(raw)])
    assert.match(result.text, /studio_invalid_tool_call/)
    assert.match(result.text, expected)
    assert.doesNotMatch(result.text, /secret-path|tea|Unknown/)
    assert.deepEqual(result.calls, [])
  }
})

test("regeneration with 128 tokens left disables default thinking but preserves explicit effort", async () => {
  for (const reasoning_effort of [undefined, "high"]) {
    const { login, state, fetchMock } = statefulFixture({
      onStream: (_, st) => st.streamBodies.length === 1 ? editReply(brokenEdit, 384) : editReply(JSON.stringify(fixedEdit)),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, { ...editRequest, reasoning_effort })
      assert.equal(res.status, 200)
      const config = state.streamBodies[1].chat.model.config
      assert.equal(config.max_tokens, 128)
      assert.equal(config.thinking, Boolean(reasoning_effort))
    })
  }
})

test("regeneration honors the remaining limit, native events, failures and HTTP status", async () => {
  const good = JSON.stringify(fixedEdit)
  for (const [reply, status, code] of [
    [() => editReply(good, 452), 502, "studio_invalid_tool_call"],
    [() => new Response(streamSseEnding([good], "MESSAGE_STATUS_SUCCESS")), 502, "studio_invalid_tool_call"],
    [() => new Response(streamSseEnding([good], "MESSAGE_STATUS_CANCELLED")), 502, "studio_stream_error"],
    [() => studioSuccessWithUsage(40, ["tool_call_start", { tool_name: "Edit" }], ["text_delta", { delta: good }]), 502, "studio_invalid_tool_call"],
    [() => jsonResponse({ biz_code: "STUDIO_RATE_LIMITED" }, 429), 429, "STUDIO_RATE_LIMITED"],
  ]) {
    const { login, state, fetchMock } = statefulFixture({
      onStream: (_, st) => st.streamBodies.length === 1 ? editReply(brokenEdit) : reply(),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, editRequest)
      assert.equal(res.status, status)
      assert.equal(JSON.parse(res.text).error.code, code)
      assert.equal(state.streamBodies.length, 2)
      assert.equal(state.deleteCount, 1)
    })
  }
})

for (const [name, original] of [["Edit", brokenEdit], ["Read", emptyRead]]) {
  test("cancelling regeneration discards the conversation without fallback for " + name, async () => {
    let started
    const pending = new Promise(resolve => { started = resolve })
    const { login, state, fetchMock } = statefulFixture({
      onStream: (_, st) => st.streamBodies.length === 1 ? editReply(original) : new Response(new ReadableStream({
        start(controller) {
          const chunk = events(["message_start", { message_id: "repair" }]) + "\n\n"
          controller.enqueue(new TextEncoder().encode(chunk))
        },
        pull() { started() },
      })),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const loader = await _internal.createPlugin().auth.loader(async () => ({ key: "cancel-repair", metadata: { login } }))
      const abort = new AbortController()
      const task = loader.fetch("https://example.test/v1/chat/completions", {
        method: "POST", signal: abort.signal, body: JSON.stringify({ ...editRequest, tools: [fileTool, editTool] }),
      })
      await Promise.race([pending, task.then(() => assert.fail("request ended without starting correction"))])
      await new Promise(resolve => setTimeout(resolve, 0))
      abort.abort()
      assert.equal((await task).status, 499)
      await deleted(state, 1)
      assert.deepEqual(state.stopped, ["repair"])
      assert.equal(state.streamBodies.length, 2)
    })
  })
}

function events(...items) {
  return items.map(([type, data]) => "data: " + JSON.stringify({ type, data })).join("\r\n\r\n")
}

// 实测 Studio 输出用满时，message_stop 与 done 两处仍可能回报 SUCCESS。
function studioSuccessWithUsage(outputTokens, ...chunks) {
  return new Response(events(
    ["message_start", { message_id: "m1" }],
    ...chunks,
    ["message_stop", { status: "MESSAGE_STATUS_SUCCESS" }],
    ["final", { usage: { tokens_in: "2064", tokens_out: String(outputTokens) } }],
    ["done", { final_status: "MESSAGE_STATUS_SUCCESS" }],
  ))
}

for (const stream of [false, true]) {
  const toolRequest = { model: "step-5", messages: firstTurn, tools: [readTool], max_tokens: 128, stream }

  test(`a capped SUCCESS reports length and is not reused (stream=${stream})`, async () => {
    const { login, state, fetchMock } = statefulFixture({
      onStream: (_, st) => st.streamBodies.length === 1 ? studioSuccessWithUsage(128, ["text_delta", { delta: "ok" }]) : undefined,
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const send = (messages) => callPluginFetch(login, fetchMock, {
        model: "step-5", max_tokens: 512, max_completion_tokens: 128, messages, stream,
      })
      const res = await send(firstTurn)
      assert.match(res.text, /"finish_reason":"length"/)
      assert.match(res.text, /"content":"ok"/)
      assert.match(res.text, /"completion_tokens":128/)
      assert.equal(state.stopped.length, 0)
      assert.equal(state.deleteCount, 1)
      await send(nextTurn)
      assert.equal(state.createCount, 2)
      assert.match(state.streamBodies[1].chat.content, /CONVERSATION SO FAR/)
    })
  })

  test(`a capped empty response explains the budget without replay or StopRun (stream=${stream})`, async () => {
    const { login, state, fetchMock } = statefulFixture({ onStream: () => studioSuccessWithUsage(64) })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, { model: "step-3.7-flash", messages: firstTurn, max_tokens: 64, stream })
      assert.equal(res.status, stream ? 200 : 400)
      assert.match(res.text, /studio_output_limit/)
      assert.match(res.text, /invalid_request_error/)
      assert.match(res.text, /64/)
      assert.doesNotMatch(res.text, /"finish_reason":"stop"/)
      assert.equal(state.streamBodies[0].chat.model.config.max_tokens, 64)
      assert.equal(state.streamBodies.length, 1)
      assert.equal(state.deleteCount, 1)
      assert.equal(state.stopped.length, 0)
    })
  })

  test(`hitting the budget never completes a tool call, including a native call (stream=${stream})`, async () => {
    for (const chunk of [
      ["text_delta", { delta: '{"name":"Read","arguments":{"file_path":"a"}' }],
      ["text_delta", { delta: '{"name":"Read","arguments":{"file_path":"a"}}' }],
      ["tool_call_start", { block_index: 1, tool_name: "Read", arguments_json: '{"file_path":"a"}' }],
    ]) {
      const { login, state, fetchMock } = statefulFixture({ onStream: () => studioSuccessWithUsage(128, chunk) })
      await withHooks({ fetch: fetchMock }, async () => {
        const res = await callPluginFetch(login, fetchMock, toolRequest)
        assert.match(res.text, /studio_output_limit/)
        assert.doesNotMatch(res.text, /"tool_calls"/)
        assert.equal(state.stopped.length, 0)
        assert.equal(state.deleteCount, 1)
      })
    }
  })

  test(`a native tool_unavailable event cannot override a reported output limit (stream=${stream})`, async () => {
    const final = ["final", { usage: { tokens_out: 128 } }]
    const unavailable = ["error", { code: "tool_unavailable" }]
    for (const ending of [[final, unavailable], [unavailable, final], [unavailable, final, ["done", { final_status: "MESSAGE_STATUS_SUCCESS" }]]]) {
      const { login, fetchMock } = statefulFixture({
        onStream: () => new Response(events(
          ["tool_call_start", { block_index: 1, tool_name: "Read", arguments_json: '{"file_path":"a"}' }],
          ...ending,
        )),
      })
      await withHooks({ fetch: fetchMock }, async () => {
        const res = await callPluginFetch(login, fetchMock, toolRequest)
        assert.match(res.text, /studio_output_limit/)
        assert.doesNotMatch(res.text, /"tool_calls"/)
      })
    }
  })

  test(`an unclosed tool fence cannot leak a partial call as text (stream=${stream})`, async () => {
    const { login, fetchMock } = statefulFixture({
      onStream: () => studioSuccessWithUsage(128, ["text_delta", { delta: '```json\n{"name":"Read","arguments":{"file_path":"a' }]),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, toolRequest)
      assert.match(res.text, /studio_output_limit/)
      assert.doesNotMatch(res.text, /"tool_calls"|file_path|```/)
    })
  })

  test(`an ordinary JSON value matching a tool name stays visible at the output limit (stream=${stream})`, async () => {
    const text = '```json\n{"name":"Alice","permissions":["Read"]'
    const { login, fetchMock } = statefulFixture({
      onStream: () => studioSuccessWithUsage(128, ["text_delta", { delta: text }]),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, toolRequest)
      assert.match(res.text, /"finish_reason":"length"/)
      assert.ok(res.text.includes(JSON.stringify(text)))
      assert.doesNotMatch(res.text, /"tool_calls"/)
    })
  })

  test(`a finished native call is forwarded without stopping a completed run (stream=${stream})`, async () => {
    const { login, state, fetchMock } = statefulFixture({
      onStream: () => studioSuccessWithUsage(127,
        ["tool_call_start", { block_index: 1, tool_name: "Read", arguments_json: "" }],
        ["tool_call_delta", { block_index: 1, delta: '{"file_path":"a"}' }],
        ["text_delta", { delta: "extra upstream text" }]),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, toolRequest)
      assert.match(res.text, /"finish_reason":"tool_calls"/)
      assert.doesNotMatch(res.text, /extra upstream text/)
      assert.equal(state.stopped.length, 0)
      assert.equal(state.deleteCount, 1)
    })
  })

  test(`UTF-8 split across packets and a final line without newline survive (stream=${stream})`, async () => {
    const bytes = new TextEncoder().encode(events(
      ["text_delta", { delta: "你好🪶" }], ["final", { usage: { tokens_in: 4, tokens_out: 3 } }],
      ["done", { final_status: "MESSAGE_STATUS_SUCCESS" }],
    ))
    const { login, state, fetchMock } = statefulFixture({
      onStream: () => new Response(new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
          controller.close()
        },
      })),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, { model: "step-5", messages: firstTurn, stream })
      assert.match(res.text, /你好🪶/)
      assert.match(res.text, /"total_tokens":7/)
      assert.match(res.text, /"finish_reason":"stop"/)
      await callPluginFetch(login, fetchMock, {
        model: "step-5", stream, messages: [firstTurn[0], { role: "assistant", content: "你好🪶" }, nextTurn[2]],
      })
      assert.equal(state.createCount, 1)
    })
  })

  test(`partial text returns length, failed generations never release tools (stream=${stream})`, async () => {
    const tool = '{"name":"Read","arguments":{"file_path":"a.txt"}}'
    for (const [status, expected] of [
      ["MESSAGE_STATUS_PARTIAL", /"finish_reason":"length"/],
      ["MESSAGE_STATUS_FAILED", /studio_stream_error/],
      ["MESSAGE_STATUS_CANCELLED", /studio_stream_error/],
      ["MESSAGE_STATUS_CENSORED", /"finish_reason":"content_filter"/],
      [undefined, /studio_incomplete_stream/],
    ]) {
      const { login, state, fetchMock } = statefulFixture({
        onStream: () => new Response(streamSseEnding(["partial text", tool], status)),
      })
      await withHooks({ fetch: fetchMock }, async () => {
        const res = await callPluginFetch(login, fetchMock, { model: "step-5", stream, tools: [readTool], messages: firstTurn })
        assert.match(res.text, expected)
        assert.doesNotMatch(res.text, /"tool_calls"|"finish_reason":"stop"/)
        if (stream) assert.equal(res.text.match(/data: \[DONE\]/g)?.length, 1)
        await deleted(state, 1)
      })
    }
  })

  test(`native calls need complete arguments and an unrelated upstream error wins (stream=${stream})`, async () => {
    for (const [args, reason, expected] of [
      ['{"file_path":', "tool_unavailable", /studio_invalid_tool_call/],
      ['{"file_path":"a"}', "upstream model timeout", /upstream model timeout/],
      ['{"file_path":"a"}', "tool_unavailable", /"finish_reason":"tool_calls"/],
    ]) {
      const { login, fetchMock } = statefulFixture({
        onStream: () => new Response(events(
          ["tool_call_start", { block_index: 1, tool_name: "Read", arguments_json: args }],
          ["error", { message: reason }],
        )),
      })
      await withHooks({ fetch: fetchMock }, async () => {
        const res = await callPluginFetch(login, fetchMock, { model: "step-5", messages: firstTurn, stream, tools: [readTool] })
        assert.match(res.text, expected)
        if (reason !== "tool_unavailable" || !args.endsWith("}")) assert.doesNotMatch(res.text, /"tool_calls"/)
      })
    }
  })

  test(`a native call without arguments goes out as {} only for a tool that requires none (stream=${stream})`, async () => {
    const list = { type: "function", function: { name: "TaskList", parameters: { type: "object", properties: {} } } }
    const read = {
      type: "function",
      function: { name: "Read", parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } },
    }
    for (const [name, expected] of [["TaskList", /"name":"TaskList","arguments":"{}"/], ["Read", /studio_invalid_tool_call/]]) {
      const { login, fetchMock } = statefulFixture({
        onStream: () => new Response(events(
          ["tool_call_start", { block_index: 0, tool_name: name }],
          ["error", { message: "tool_unavailable" }],
        )),
      })
      await withHooks({ fetch: fetchMock }, async () => {
        const res = await callPluginFetch(login, fetchMock, { model: "step-5", messages: firstTurn, stream, tools: [list, read] })
        assert.match(res.text, expected)
        if (name === "Read") assert.doesNotMatch(res.text, /"tool_calls"/)
      })
    }
  })

  test(`a tool call is not held back while its Studio run is stopped, and keeps its slot until then (stream=${stream})`, async () => {
    let letGo
    const stopping = new Promise((resolve) => { letGo = resolve })
    const { login, state, fetchMock } = statefulFixture({
      onStream: () => new Response(events(
        ["message_start", { message_id: "m1" }],
        ["tool_call_start", { block_index: 0, tool_name: "Read", arguments_json: '{"file_path":"a"}' }],
        ["error", { message: "tool_unavailable" }],
      )),
    })
    const slow = async (url, init) => {
      if (String(url).includes("StopRun")) await stopping
      return fetchMock(url, init)
    }
    await withHooks({ fetch: slow }, async () => {
      const ask = () => callPluginFetch(login, slow, { model: "step-5", messages: firstTurn, stream, tools: [readTool] })
      const replies = await Promise.all(Array.from({ length: 6 }, ask))
      for (const res of replies) assert.match(res.text, /"finish_reason":"tool_calls"/)
      assert.equal(state.deleteCount, 0)
      const queued = ask()
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(state.createCount, 6)
      letGo()
      assert.match((await queued).text, /"finish_reason":"tool_calls"/)
      await deleted(state, 7)
    })
  })

  test(`usage alone does not authorize native calls before a failed done event (stream=${stream})`, async () => {
    const { login, fetchMock } = statefulFixture({
      onStream: () => new Response(events(
        ["tool_call_start", { block_index: 0, tool_name: "Read", arguments_json: "{}" }],
        ["final", { usage: { tokens_out: 5 } }],
        ["done", { final_status: "MESSAGE_STATUS_FAILED" }],
      )),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, { model: "step-5", messages: firstTurn, stream, tools: [readTool] })
      assert.doesNotMatch(res.text, /"tool_calls"/)
      assert.match(res.text, /studio_stream_error/)
    })
  })

  test(`reasoning alone is not a successful reply or a reusable turn (stream=${stream})`, async () => {
    const { login, state, fetchMock } = statefulFixture({
      onStream: () => new Response(streamSse(["thinking"]).replace("text_delta", "reasoning_delta")),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, { model: "step-5", messages: firstTurn, stream, max_tokens: 16 })
      assert.match(res.text, /studio_empty_reply/)
      assert.doesNotMatch(res.text, /"finish_reason":"stop"/)
      assert.equal(res.status, stream ? 200 : 502)
      assert.equal(state.deleteCount, 1)
    })
  })

  test(`an interrupted answer cannot end as stop or enter the cache (stream=${stream})`, async () => {
    const { login, state, fetchMock } = statefulFixture({
      onStream: () => new Response(streamSseEnding(["ok"])),
    })
    await withHooks({ fetch: fetchMock }, async () => {
      const res = await callPluginFetch(login, fetchMock, { model: "step-5", stream, messages: firstTurn })
      assert.match(res.text, /studio_incomplete_stream/)
      assert.doesNotMatch(res.text, /"finish_reason":"stop"/)
      await callPluginFetch(login, fetchMock, { model: "step-5", stream, messages: nextTurn })
      assert.equal(state.createCount, 2)
    })
  })
}

test("system instructions and the assistant reply disambiguate otherwise identical histories", async () => {
  const { login, state, fetchMock } = statefulFixture()
  await withHooks({ fetch: fetchMock }, async () => {
    const send = (system, messages) => callPluginFetch(login, fetchMock, {
      model: "step-5", messages: [{ role: "system", content: system }, ...messages],
    })
    await send("project A", firstTurn)
    await send("project B", nextTurn)
    await send("project A", [firstTurn[0], { role: "assistant", content: "edited" }, nextTurn[2]])
    await send("project A", nextTurn)
    assert.deepEqual(state.streamBodies.map((p) => p.conversation_id), ["c1", "c2", "c3", "c1"])
  })
})

test("all tool syntaxes respect the supplied tools", () => {
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    localToolNames: ["Read"], onContent: () => {}, onToolCall: (call) => calls.push(call.name),
  })
  parser.push('<<<TOOL_CALL>>>{"name":"Other","arguments":{}}<<<END_TOOL_CALL>>>')
  parser.push('<tool_call_abcd><function=Other><parameter=x>1</parameter></function></tool_call_abcd>')
  parser.push('{"name":"Read","arguments":{}}')
  parser.finish()
  assert.deepEqual(calls, ["Read"])
})

test("every two-part split of a tool call preserves the surrounding text and one exact call", () => {
  const args = '{"file_path":"测试.md"}'
  const json = '{"name":"Read","arguments":' + args + '}'
  for (const wrapped of [
    json, "<<<TOOL_CALL>>>" + json + "<<<END_TOOL_CALL>>>", "```json\n" + json + "\n```",
    "<tool_call_abcd><function=Read><parameter=arguments>" + args + "</parameter></function></tool_call_abcd>",
  ]) {
    const sample = "intro\n" + wrapped + "\nend"
    for (let cut = 1; cut < sample.length; cut += 1) {
      const parts = []
      const calls = []
      const parser = _internal.createToolCallStreamParser({
        localToolNames: ["Read"], onContent: (s) => parts.push(s), onToolCall: (call) => calls.push(call),
      })
      parser.push(sample.slice(0, cut))
      parser.push(sample.slice(cut))
      parser.finish({ complete: true })
      assert.deepEqual(calls, [{ name: "Read", arguments: args }], "split at " + cut)
      assert.equal(parts.join(""), "intro\n\nend", "split at " + cut)
    }
  }
})

test("short replies leave room for text without overriding explicit reasoning settings", () => {
  const config = (options) => _internal.studioChatFromRequest({ model: "step-5", messages: firstTurn, ...options }).chat.model.config
  for (const max_tokens of [16, 64, 128]) {
    assert.deepEqual(config({ max_tokens }), { max_tokens, thinking: false })
  }
  assert.deepEqual(config({ max_tokens: 16, max_completion_tokens: 256 }), { max_tokens: 256 })
  assert.deepEqual(config({ max_tokens: 16, reasoning: { effort: "high" } }), { max_tokens: 16, thinking: true, effort: "high" })
  assert.deepEqual(config({ max_tokens: 64, reasoning_effort: "off" }), { max_tokens: 64, thinking: false })
})

test("OpenCode 2 preserves method and abort signal when a Request body is replaced", async () => {
  const req = new Request("https://example.test/v1/chat/completions", { method: "POST", body: "original" })
  const send = wrapFetch((url, init) => init, "", async () => ({}))
  const init = await send(req, { body: "replacement", cache: "no-cache" })
  assert.equal(init.method, "POST")
  assert.equal(init.signal, req.signal)
  assert.equal(init.cache, "no-cache")
  assert.equal(init.body, "replacement")
})

test("provider accepts a Request with a query string and propagates cancellation before dispatch", async () => {
  const { login, state, fetchMock } = statefulFixture()
  await withHooks({ fetch: fetchMock }, async () => {
    const loader = await _internal.createPlugin().auth.loader(async () => ({ key: "request-test", metadata: { login } }))
    const request = (signal) => new Request("https://example.test/v1/chat/completions/?foo=bar", {
      method: "POST", signal, body: JSON.stringify({ model: "step-5", messages: firstTurn }),
    })
    const res = await loader.fetch(request())
    assert.equal(res.status, 200)
    assert.equal((await res.json()).choices[0].message.content, "ok")
    assert.equal((await loader.fetch(request(AbortSignal.abort()))).status, 499)
    assert.equal(state.createCount, 1)
  })
})

test("oversized parallel tool results keep each result and the original question within budget", async () => {
  const calls = ["A", "B", "C"].map((name) => ({ id: name, type: "function", function: { name, arguments: "{}" } }))
  const tools = calls.map(({ function: { name } }) => ({ type: "function", function: { name } }))
  const history = [...firstTurn, { role: "assistant", content: "", tool_calls: calls }]
  const results = calls.map(({ id }) => ({
    role: "tool", tool_call_id: id, content: id === "B" ? "small result" : id + "开始" + "🧪".repeat(220000) + id + "结尾",
  }))
  const { login, state, fetchMock } = statefulFixture({
    onStream: (_, st) => st.streamBodies.length === 1
      ? new Response(streamSse(calls.map((call) => JSON.stringify({ name: call.id, arguments: {} })))) : undefined,
  })
  await withHooks({ fetch: fetchMock }, async () => {
    await callPluginFetch(login, fetchMock, { model: "step-5", messages: firstTurn, tools })
    await callPluginFetch(login, fetchMock, { model: "step-5", messages: [...history, ...results], tools })
    assert.equal(state.createCount, 1)
    const cold = _internal.studioChatFromRequest({ model: "step-5", messages: [...history, ...results], tools })
    assert.match(cold.content, /q1/)
    for (const chat of [state.streamBodies[1].chat, cold.chat]) {
      assert.ok(Buffer.byteLength(JSON.stringify(chat)) < 1024 * 1024)
      assert.match(chat.content, /A开始.*A结尾.*\[TOOL RESULT: B\]\nsmall result.*C开始.*C结尾/s)
      assert.equal(chat.content.isWellFormed(), true)
    }
  })
})

test("cancelling a stream tears down its reader, stops the run and releases its slot", async () => {
  let cancelled = 0
  const { login, state, fetchMock } = statefulFixture({
    onStream: () => new Response(new ReadableStream({
      start(controller) {
        const chunk = events(["message_start", { message_id: "m1" }], ["text_delta", { delta: "pending" }])
        controller.enqueue(new TextEncoder().encode(chunk + "\n\n"))
      },
      cancel() { cancelled += 1 },
    })),
  })
  await withHooks({ fetch: fetchMock }, async () => {
    const loader = await _internal.createPlugin().auth.loader(async () => ({ key: "cancel-test", metadata: { login } }))
    const send = (signal) => loader.fetch("https://example.test/v1/chat/completions", {
      method: "POST", signal, body: JSON.stringify({ model: "step-5", stream: true, messages: firstTurn }),
    })
    const readers = await Promise.all(Array.from({ length: 6 }, async () => {
      const reader = (await send()).body.getReader()
      await reader.read()
      assert.match(new TextDecoder().decode((await reader.read()).value), /pending/)
      return reader
    }))
    const abort = new AbortController()
    const queued = send(abort.signal)
    await new Promise((resolve) => setTimeout(resolve, 0))
    abort.abort()
    assert.equal((await queued).status, 499)
    assert.equal(state.createCount, 6)
    const next = send(AbortSignal.timeout(2000))
    await readers[0].cancel()
    const nextResponse = await next
    assert.equal(nextResponse.status, 200)
    assert.equal(state.deleteCount, 1)
    assert.deepEqual(state.stopped, ["m1"])
    assert.equal(cancelled, 1)
    await Promise.all([...readers.slice(1).map((reader) => reader.cancel()), nextResponse.body.cancel()])
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(cancelled, 7)
    assert.equal(state.deleteCount, 7)
  })
})

test("concurrency backoff is bounded and reuses the original session after the limit clears", async () => {
  let busy = true
  const { login, state, fetchMock } = statefulFixture({
    onStream: (_, st) => {
      if (busy && st.streamBodies.length > 1) {
        return jsonResponse({ message: "concurrency reached, current: 21, limit: 12" }, 502)
      }
    },
  })
  await withHooks({ fetch: fetchMock, retryDelayMs: 0 }, async () => {
    const send = (messages) => callPluginFetch(login, fetchMock, { model: "step-5", messages })
    await send(firstTurn)
    const limited = await send(nextTurn)
    assert.equal(limited.status, 429)
    assert.equal(JSON.parse(limited.text).error.type, "rate_limit_error")
    assert.equal(state.streamBodies.length, 10)
    assert.equal(state.createCount, 1)
    busy = false
    assert.equal((await send(nextTurn)).status, 200)
    assert.equal(state.streamBodies.at(-1).conversation_id, "c1")
  })
})

test("a bare HTTP 429 remains a rate limit and a depleted quota is not retried", async () => {
  for (const code of [undefined, "STUDIO_QUOTA_EXCEEDED"]) {
    const { login, state, fetchMock } = statefulFixture({ onStream: () => jsonResponse({ biz_code: code }, 429) })
    await withHooks({ fetch: fetchMock, retryDelayMs: 0 }, async () => {
      const res = await callPluginFetch(login, fetchMock, { model: "step-5", messages: firstTurn })
      assert.equal(res.status, 429)
      assert.equal(state.streamBodies.length, code ? 1 : 9)
      assert.equal(state.deleteCount, state.createCount)
    })
  }
})

test("a plain text concurrency limit retries without replaying history on a new conversation", async () => {
  const { login, state, fetchMock } = statefulFixture({
    onStream: (_, st) => st.streamBodies.length === 2
      ? new Response("concurrency reached, current: 21, limit: 12", { status: 502 }) : undefined,
  })
  await withHooks({ fetch: fetchMock, retryDelayMs: 0 }, async () => {
    await callPluginFetch(login, fetchMock, { model: "step-5", messages: firstTurn })
    const res = await callPluginFetch(login, fetchMock, { model: "step-5", messages: nextTurn })
    assert.equal(res.status, 200)
    assert.deepEqual(state.streamBodies.map((item) => item.conversation_id), ["c1", "c1", "c1"])
    assert.equal(state.streamBodies[2].chat.content, "q2")
  })
})

test("a rate limit thrown by the transport also stops without replaying a cached turn", async () => {
  const { login, state, fetchMock } = statefulFixture({
    onStream: (_, st) => {
      if (st.streamBodies.length > 1) throw Object.assign(new Error("too busy"), { httpStatus: 429 })
    },
  })
  await withHooks({ fetch: fetchMock, retryDelayMs: 0 }, async () => {
    await callPluginFetch(login, fetchMock, { model: "step-5", messages: firstTurn })
    const res = await callPluginFetch(login, fetchMock, { model: "step-5", messages: nextTurn })
    assert.equal(res.status, 429)
    assert.equal(state.streamBodies.length, 10)
    assert.equal(state.createCount, 1)
    assert.equal(state.deleteCount, 0)
  })
})

test("a changed tool definition does not inherit a previous project session", async () => {
  const { login, state, fetchMock } = statefulFixture()
  await withHooks({ fetch: fetchMock }, async () => {
    await callPluginFetch(login, fetchMock, { model: "step-5", messages: firstTurn, tools: [readTool] })
    await callPluginFetch(login, fetchMock, { model: "step-5", messages: nextTurn, tools: [readTool], tool_choice: "none" })
    assert.equal(state.createCount, 2)
    assert.match(state.streamBodies[1].chat.content, /CONVERSATION SO FAR/)
  })
})

test("no text is duplicated before a split code fence and ordinary code is preserved", () => {
  const parts = []
  const parser = _internal.createToolCallStreamParser({
    localToolNames: ["Read"], onContent: (s) => parts.push(s), onToolCall: () => assert.fail(),
  })
  parser.push("答案\n```js")
  parser.push("\nconst n = 42\n```\n")
  parser.finish()
  assert.equal(parts.join(""), "答案\n```js\nconst n = 42\n```\n")
})

test("malformed arguments cannot turn into an empty or synthetic local tool invocation", () => {
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    localToolNames: ["Read"], onContent: () => {}, onToolCall: (call) => calls.push(call),
  })
  parser.push('{"name":"Read","arguments":"invalid json"}')
  parser.push('{"name":"Read","arguments":[42]}')
  parser.push('<tool_call_a1><function=Read><parameter=arguments>{"bad"</parameter></function></tool_call_a1>')
  parser.finish({ complete: true })
  assert.deepEqual(calls, [])
})

test("a specifically selected tool is the only permitted local call, even after a preamble", async () => {
  const { login, fetchMock } = statefulFixture({
    onStream: () => new Response(streamSse(["我先检查一下。", '{"name":"Write","arguments":{}}'])),
  })
  await withHooks({ fetch: fetchMock }, async () => {
    const res = await callPluginFetch(login, fetchMock, {
      model: "step-5", messages: firstTurn, tools: [readTool, { type: "function", function: { name: "Write" } }],
      tool_choice: readTool,
    })
    assert.doesNotMatch(res.text, /"tool_calls"/)
    assert.match(res.text, /studio_invalid_tool_call/)
  })
})

test("stateful reuse sends only the new user message with the same conversation id", async () => {
  const { login, state, fetchMock } = statefulFixture()
  await withHooks({ fetch: fetchMock }, async () => {
    const first = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "q1" },
      ],
    })
    assert.equal(first.status, 200)
    assert.equal(state.createCount, 1)
    assert.equal(state.streamBodies.length, 1)
    assert.equal(state.streamBodies[0].conversation_id, "c1")
    assert.equal(state.streamBodies[0].chat.content, "q1")

    const second = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "q1" },
        { role: "assistant", content: "ok" },
        { role: "user", content: "q2" },
      ],
    })
    assert.equal(second.status, 200)
    assert.equal(state.createCount, 1)
    assert.equal(state.streamBodies.length, 2)
    assert.equal(state.streamBodies[1].conversation_id, "c1")
    assert.equal(state.streamBodies[1].chat.content, "q2")
    assert.match(state.streamBodies[1].chat.system_prompt, /SYSTEM RULES/)
    assert.doesNotMatch(state.streamBodies[1].chat.content, /q1/)
    assert.equal(state.deleteCount, 0)
  })
})

test("stateful reuse sends a tool result without resending history and keeps the tool name", async () => {
  const { login, state, fetchMock } = statefulFixture({
    onStream: (body, st) => {
      if (st.streamBodies.length === 1) {
        return new Response(streamSse(['{"name":"Read","arguments":{"file_path":"a.txt"}}']), {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        })
      }
      return undefined
    },
  })
  const tools = [
    {
      type: "function",
      function: {
        name: "Read",
        description: "Read a local file",
        parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] },
      },
    },
  ]
  await withHooks({ fetch: fetchMock }, async () => {
    const first = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      tools,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "read a.txt" },
      ],
    })
    assert.equal(first.status, 200)
    assert.match(first.text, /"name":"Read"/)
    assert.equal(state.createCount, 1)

    const second = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      tools,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "read a.txt" },
        {
          role: "assistant",
          content: "",
          tool_calls: [{ id: "call_1", type: "function", function: { name: "Read", arguments: '{"file_path":"a.txt"}' } }],
        },
        { role: "tool", tool_call_id: "call_1", content: "hello from file" },
      ],
    })
    assert.equal(second.status, 200)
    assert.equal(state.createCount, 1)
    assert.equal(state.streamBodies.length, 2)
    assert.equal(state.streamBodies[1].conversation_id, "c1")
    assert.match(state.streamBodies[1].chat.content, /^\[TOOL RESULT: Read\]\nhello from file/)
    assert.doesNotMatch(state.streamBodies[1].chat.content, /read a\.txt/)
    assert.match(state.streamBodies[1].chat.system_prompt, /- Read: Read a local file/)
  })
})

test("stateful reuse keeps the conversation when a turn calls several tools in parallel", async () => {
  const { login, state, fetchMock } = statefulFixture({
    onStream: (body, st) => {
      if (st.streamBodies.length === 1) {
        return new Response(
          streamSse(['{"name":"Read","arguments":{"file_path":"a.txt"}}\n{"name":"Bash","arguments":{"command":"ls"}}']),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        )
      }
      if (st.streamBodies.length === 2) {
        return new Response(streamSse(['{"name":"Bash","arguments":{"command":"pwd"}}']))
      }
      return undefined
    },
  })
  const tools = ["Read", "Bash"].map((name) => ({
    type: "function",
    function: {
      name,
      description: `${name} tool`,
      parameters: { type: "object", properties: { file_path: { type: "string" }, command: { type: "string" } } },
    },
  }))
  await withHooks({ fetch: fetchMock }, async () => {
    const first = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      tools,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "look at a.txt" },
      ],
    })
    assert.equal(first.status, 200)
    assert.match(first.text, /"name":"Read"/)
    assert.match(first.text, /"name":"Bash"/)
    assert.equal(state.createCount, 1)

    // 两个工具的结果是两条 tool 消息：仍然复用同一个会话，两条结果合成一条消息发出去
    const second = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      tools,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "look at a.txt" },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "Read", arguments: '{"file_path":"a.txt"}' } },
            { id: "call_2", type: "function", function: { name: "Bash", arguments: '{"command":"ls"}' } },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "hello from file" },
        { role: "tool", tool_call_id: "call_2", content: "a.txt\nb.txt" },
      ],
    })
    assert.equal(second.status, 200)
    assert.equal(state.createCount, 1)
    assert.equal(state.streamBodies.length, 2)
    assert.equal(state.streamBodies[1].conversation_id, "c1")
    assert.match(
      state.streamBodies[1].chat.content,
      /^\[TOOL RESULT: Read\]\nhello from file\n\n\[TOOL RESULT: Bash\]\na\.txt\nb\.txt\n\n继续作为 assistant/,
    )
    assert.doesNotMatch(state.streamBodies[1].chat.content, /look at a\.txt|CONVERSATION SO FAR|\[ASSISTANT\]/)

    // 会话继续：下一轮只有一条新的 tool 结果，照旧只发这一条
    const third = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      tools,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "look at a.txt" },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "Read", arguments: '{"file_path":"a.txt"}' } },
            { id: "call_2", type: "function", function: { name: "Bash", arguments: '{"command":"ls"}' } },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "hello from file" },
        { role: "tool", tool_call_id: "call_2", content: "a.txt\nb.txt" },
        { role: "assistant", content: "", tool_calls: [{ id: "call_3", type: "function", function: { name: "Bash", arguments: '{"command":"pwd"}' } }] },
        { role: "tool", tool_call_id: "call_3", content: "/tmp/project" },
      ],
    })
    assert.equal(third.status, 200)
    assert.equal(state.createCount, 1)
    assert.equal(state.streamBodies.length, 3)
    assert.equal(state.streamBodies[2].conversation_id, "c1")
    assert.match(state.streamBodies[2].chat.content, /^\[TOOL RESULT: Bash\]\n\/tmp\/project\n\n继续作为 assistant/)
  })
})

test("stateful reuse does not skip an assistant turn that was never sent", async () => {
  const { login, state, fetchMock } = statefulFixture({
    onStream: () =>
      new Response(streamSse(['{"name":"Read","arguments":{"file_path":"a.txt"}}']), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
  })
  const tools = [
    {
      type: "function",
      function: {
        name: "Read",
        description: "Read a local file",
        parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] },
      },
    },
  ]
  await withHooks({ fetch: fetchMock }, async () => {
    const base = [
      { role: "system", content: "SYSTEM RULES" },
      { role: "user", content: "read a.txt" },
    ]
    const first = await callPluginFetch(login, fetchMock, { model: "step-5", stream: true, tools, messages: base })
    assert.equal(first.status, 200)
    // 客户端一次补了两轮（assistant + tool，再 assistant + tool）：中间那条 assistant 没发过，不能当成续轮
    const second = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      tools,
      messages: [
        ...base,
        { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "Read", arguments: '{"file_path":"a.txt"}' } }] },
        { role: "tool", tool_call_id: "call_1", content: "hello from file" },
        { role: "assistant", content: "", tool_calls: [{ id: "call_2", type: "function", function: { name: "Read", arguments: '{"file_path":"b.txt"}' } }] },
        { role: "tool", tool_call_id: "call_2", content: "hello from b" },
      ],
    })
    assert.equal(second.status, 200)
    assert.equal(state.createCount, 2)
    assert.equal(state.streamBodies.length, 2)
  })
})

test("stateful reuse works for non-streaming requests too", async () => {
  const { login, state, fetchMock } = statefulFixture()
  await withHooks({ fetch: fetchMock }, async () => {
    const first = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: false,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "q1" },
      ],
    })
    assert.equal(first.status, 200)
    assert.equal(state.createCount, 1)

    const second = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: false,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "q1" },
        { role: "assistant", content: "ok" },
        { role: "user", content: "q2" },
      ],
    })
    assert.equal(second.status, 200)
    assert.equal(state.createCount, 1)
    assert.equal(state.streamBodies.length, 2)
    assert.equal(state.streamBodies[1].conversation_id, "c1")
    assert.equal(state.streamBodies[1].chat.content, "q2")
  })
})

test("stateful reuse does not persist a conversation after intercepting a native tool call", async () => {
  const { login, state, fetchMock } = statefulFixture({
    onStream: (body, st) => {
      if (st.streamBodies.length === 1) {
        const sse =
          'data: {"type":"message_start","data":{"message_id":"m1"}}\n\n' +
          'data: {"type":"tool_call_start","data":{"block_index":0,"tool_name":"Read","arguments_json":""}}\n\n' +
          'data: {"type":"tool_call_delta","data":{"block_index":0,"delta":"{\\"file_path\\":\\"a.txt\\"}"}}\n\n' +
          'data: {"type":"done","data":{"final_status":"MESSAGE_STATUS_SUCCESS"}}\n\n'
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      return undefined
    },
  })
  const tools = [
    {
      type: "function",
      function: { name: "Read", description: "Read a local file", parameters: { type: "object", properties: {} } },
    },
  ]
  await withHooks({ fetch: fetchMock }, async () => {
    const first = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      tools,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "read a.txt" },
      ],
    })
    assert.equal(first.status, 200)
    assert.match(first.text, /"name":"Read"/)
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(state.createCount, 1)
    assert.equal(state.deleteCount, 1)

    const second = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      tools,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "read a.txt" },
        {
          role: "assistant",
          content: "",
          tool_calls: [{ id: "call_1", type: "function", function: { name: "Read", arguments: '{"file_path":"a.txt"}' } }],
        },
        { role: "tool", tool_call_id: "call_1", content: "hello from file" },
      ],
    })
    assert.equal(second.status, 200)
    assert.equal(state.createCount, 2)
    assert.equal(state.streamBodies.length, 2)
    assert.equal(state.streamBodies[1].conversation_id, "c2")
    assert.match(state.streamBodies[1].chat.content, /CONVERSATION SO FAR/)
  })
})

test("stateful reuse falls back to a fresh conversation when the stored conversation is rejected", async () => {
  const { login, state, fetchMock } = statefulFixture({
    onStream: (body, st) => {
      if (st.streamBodies.length === 2) {
        return jsonResponse({ biz_code: "INVALID_REQUEST", message: "conversation not found" }, 400)
      }
      return undefined
    },
  })
  await withHooks({ fetch: fetchMock }, async () => {
    const first = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "q1" },
      ],
    })
    assert.equal(first.status, 200)
    const second = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "q1" },
        { role: "assistant", content: "ok" },
        { role: "user", content: "q2" },
      ],
    })
    assert.equal(second.status, 200)
    assert.equal(state.createCount, 2)
    assert.equal(state.streamBodies.length, 3)
    assert.equal(state.streamBodies[1].conversation_id, "c1")
    assert.equal(state.streamBodies[2].conversation_id, "c2")
    assert.match(state.streamBodies[2].chat.content, /CONVERSATION SO FAR/)
    assert.match(state.streamBodies[2].chat.content, /q1/)
    assert.match(state.streamBodies[2].chat.content, /q2/)
  })
})

test("stateful cache expires old conversations after the TTL", async () => {
  let current = 1_000_000
  const { login, state, fetchMock } = statefulFixture()
  await withHooks({ fetch: fetchMock, now: () => current }, async () => {
    const first = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "q1" },
      ],
    })
    assert.equal(first.status, 200)
    assert.equal(state.createCount, 1)

    current += 24 * 60 * 60 * 1000 + 1
    const second = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      messages: [
        { role: "system", content: "SYSTEM RULES" },
        { role: "user", content: "q1" },
        { role: "assistant", content: "ok" },
        { role: "user", content: "q2" },
      ],
    })
    assert.equal(second.status, 200)
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(state.createCount, 2)
    assert.equal(state.streamBodies[1].conversation_id, "c2")
    assert.match(state.streamBodies[1].chat.content, /CONVERSATION SO FAR/)
    assert.match(state.streamBodies[1].chat.content, /q1/)
    assert.match(state.streamBodies[1].chat.content, /q2/)
    assert.ok(state.deleteCount >= 1)
  })
})

test("a system prompt that triggered CENSORED is moved once and omitted from later stateful turns", async () => {
  const { login, state, fetchMock } = statefulFixture({
    onStream: (body, st) => {
      if (st.streamBodies.length === 1) {
        return jsonResponse({ biz_code: "CENSORED", message: "input did not pass safety review" }, 400)
      }
      return undefined
    },
  })
  await withHooks({ fetch: fetchMock }, async () => {
    const messages = [
      { role: "system", content: "SYS CENSORED RULES" },
      { role: "user", content: "q1" },
    ]
    const first = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      messages,
    })
    assert.equal(first.status, 200)
    assert.equal(state.streamBodies.length, 2)
    assert.match(state.streamBodies[0].chat.system_prompt, /SYS CENSORED RULES/)
    assert.equal(state.streamBodies[1].chat.system_prompt, undefined)
    assert.match(state.streamBodies[1].chat.content, /SYS CENSORED RULES/)
    const successCid = state.streamBodies[1].conversation_id

    const second = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      messages: [
        ...messages,
        { role: "assistant", content: "ok" },
        { role: "user", content: "q2" },
      ],
    })
    assert.equal(second.status, 200)
    assert.equal(state.streamBodies.length, 3)
    assert.equal(state.streamBodies[2].conversation_id, successCid)
    assert.equal(state.streamBodies[2].chat.system_prompt, undefined)
    assert.equal(state.streamBodies[2].chat.content, "q2")
  })
})

test("a tool call with a missing or trailing comma is repaired instead of dropped", () => {
  const local = ["Bash", "Glob", "Write"]
  const block = _internal.parseToolCallBlock
  const call = (text) => {
    const parsed = block(text, local)
    return parsed && { name: parsed.name, arguments: JSON.parse(parsed.arguments) }
  }
  assert.deepEqual(call('{"name":"Bash","arguments":{"command":"ls" "description":"x"}}'), {
    name: "Bash",
    arguments: { command: "ls", description: "x" },
  })
  assert.deepEqual(call('{"name":"Bash","arguments":{"command":"ls",}}'), { name: "Bash", arguments: { command: "ls" } })
  assert.deepEqual(call('{"name":"Bash","arguments":{"command":"ls"},}'), { name: "Bash", arguments: { command: "ls" } })
  assert.deepEqual(call('{"name":"Glob","arguments":{"limits":[1 2],}}'), { name: "Glob", arguments: { limits: [1, 2] } })
  assert.deepEqual(call('{"name":"Bash","arguments":{"command":"echo a b"\n"description":"x"}}'), {
    name: "Bash",
    arguments: { command: "echo a b", description: "x" },
  })
  assert.deepEqual(call('```json\n{"name":"Bash","arguments":{"command":"ls" "description":"x"}}\n```'), {
    name: "Bash",
    arguments: { command: "ls", description: "x" },
  })
})

test("a call missing its final bracket is completed only when the model finished normally", () => {
  const local = ["Bash", "Read", "Write"]
  const block = _internal.parseToolCallBlock
  const call = (text, options) => {
    const parsed = block(text, local, options)
    return parsed && { name: parsed.name, arguments: JSON.parse(parsed.arguments) }
  }
  // WorkBuddy 实测样本的形状：参数都写完、参数对象也闭合了，只差最外层的 }
  const missingFinal = '{"name":"Bash","arguments":{"command":"ls","description":"x"}'
  assert.equal(call(missingFinal), undefined)
  assert.equal(call(missingFinal, { complete: false }), undefined)
  assert.deepEqual(call(missingFinal, { complete: true }), { name: "Bash", arguments: { command: "ls", description: "x" } })
  assert.deepEqual(call('{"name":"Read","arguments":{"file_path":"a.txt"}', { complete: true }), {
    name: "Read",
    arguments: { file_path: "a.txt" },
  })
  assert.deepEqual(call('```json\n{"name":"Bash","arguments":{"command":"ls","description":"x"}\n```', { complete: true }), {
    name: "Bash",
    arguments: { command: "ls", description: "x" },
  })
  assert.deepEqual(call('{"name":"Bash","arguments":{"command":"ls" "description":"x",}', { complete: true }), {
    name: "Bash",
    arguments: { command: "ls", description: "x" },
  })
  // 参数对象没闭合就停了：就算模型说写完了也不补——分不清漏写还是被截断，补出来会少参数
  assert.equal(call('{"name":"Write","arguments":{"file_path":"a.txt"', { complete: true }), undefined)
  assert.equal(call('{"name":"Bash","arguments":{"command":"ls","description":"x"', { complete: true }), undefined)
  assert.equal(call('{"name":"Bash","arguments":{"command":"ls","description":"x",', { complete: true }), undefined)
  assert.equal(call('{"name":"Bash","arguments":{', { complete: true }), undefined)
  assert.equal(call('{"name":"Bash",', { complete: true }), undefined)
  assert.equal(call('{"name":"Bash","arguments":{"command":"ls","description":"li', { complete: true }), undefined)
  assert.equal(call('{"name":"Bash","arguments":{"command":"echo "hi there"","description":"x"}', { complete: true }), undefined)
  assert.equal(call('{"name":"Bash","arguments":{"command":"ls","command":"rm -rf /"}', { complete: true }), undefined)
  // 少的那个右括号不一定是最外层的：参数里有嵌套容器时，少内层的也会长成这个样子（后面的成员被并进去）
  assert.equal(
    call('{"name":"Bash","arguments":{"description":{"run.cmd":320,"content":"a"},"x_1":""}', { complete: true }),
    undefined,
  )
  assert.equal(call('{"name":"TaskCreate","arguments":{"meta":{"k":1}}', { complete: true }), undefined)
  assert.equal(call('{"name":"Glob","arguments":{"patterns":["a","b"]}', { complete: true }), undefined)
  // 截断在参数开始之前：补完是个没有参数的调用
  assert.equal(call('{"name":"Read"', { complete: true }), undefined)
  assert.equal(call('{"name":"Read","arguments"', { complete: true }), undefined)
})

test("a call missing its final bracket is delivered when the stream ends normally, and dropped otherwise", async () => {
  const text = '{"name":"Bash","arguments":{"command":"ls","description":"x"}'
  const tools = [
    {
      type: "function",
      function: {
        name: "Bash",
        description: "Run a command",
        parameters: { type: "object", properties: { command: { type: "string" }, description: { type: "string" } } },
      },
    },
  ]
  const messages = [{ role: "system", content: "SYSTEM RULES" }, { role: "user", content: "list files" }]
  const request = (stream) => ({ model: "step-5", stream, tools, messages })
  const endings = {
    "normal end (MESSAGE_STATUS_SUCCESS)": { sse: streamSseEnding([text], "MESSAGE_STATUS_SUCCESS"), delivered: true },
    "cut by the generation limit (MESSAGE_STATUS_PARTIAL)": { sse: streamSseEnding([text], "MESSAGE_STATUS_PARTIAL"), delivered: false },
    "stream ended without a done event": { sse: streamSseEnding([text], undefined), delivered: false },
  }
  for (const [label, ending] of Object.entries(endings)) {
    for (const stream of [true, false]) {
      const { login, state, fetchMock } = statefulFixture({
        onStream: () => new Response(ending.sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
      })
      await withHooks({ fetch: fetchMock }, async () => {
        const res = await callPluginFetch(login, fetchMock, request(stream))
        assert.equal(res.status, stream || ending.delivered ? 200 : 502, `${label}, stream=${stream}`)
        if (ending.delivered) {
          assert.match(res.text, /"name":"Bash"/, `${label}, stream=${stream}`)
          assert.match(res.text, /"command\\":\\"ls\\"/, `${label}, stream=${stream}`)
        } else {
          assert.doesNotMatch(res.text, /"name":"Bash"/, `${label}, stream=${stream}`)
          assert.match(res.text, /studio_invalid_tool_call|studio_incomplete_stream/)
        }
        assert.equal(state.streamBodies.length, 1)
      })
    }
  }
})

test("a tool call with ambiguous comma damage detected by the guards is dropped", () => {
  const local = ["Bash", "Read", "Write"]
  const block = (text) => _internal.parseToolCallBlock(text, local)
  // 字符串里没转义的引号：补逗号会得到"命令被截短 + 多出一个成员"的另一个调用
  assert.equal(block('{"name":"Bash","arguments":{"command":"grep "TODO" src" "description":"x"}}'), undefined)
  assert.equal(block('{"name":"Bash","arguments":{"command":"ls" description:"x"}}'), undefined)
  assert.equal(block('{"name":"Write","arguments":{"content":"say "hi"", "file_path":"a.js"}}'), undefined)
  assert.equal(block('{"name":"Write","arguments":{"content":"say "hi",}}'), undefined)
  assert.equal(block('{"name":"Write","arguments":{"content":"He said "done", then left"}}'), undefined)
  // 补完逗号后出现重复的键：是值里的引号被错当成了成员边界，不是真的漏逗号
  assert.equal(block('{"name":"Read","arguments":{"description":"","file_path":"a" "description":"x"}}'), undefined)
  assert.equal(block('{"name":"Read","arguments":{"description":"a" "file_path":"b" "file_path":"c"}}'), undefined)
  // 没说明模型有没有写完：结尾缺的右括号不补（见下一个测试）
  assert.equal(block('{"name":"Bash","arguments":{"command":"ls","description":"x"}'), undefined)
  assert.equal(block('{"name":"Write","arguments":{"file_path":"a.txt"'), undefined)
  // 单引号、没加引号、空成员、缺冒号
  // 数组里字符串挨着字符串：可能是漏逗号，也可能是 "q""q" 这样没转义的引号，分不清就不补
  assert.equal(block('{"name":"Write","arguments":{"file_path":["a" "b"],"content":"x"}}'), undefined)
  assert.equal(block('{"name":"Write","arguments":{"file_path":["line q\"q"]}}'), undefined)
  assert.equal(block('{"name":"Bash","arguments":{"command":\'ls\'}}'), undefined)
  assert.equal(block('{"name":"Bash","arguments":{"command":ls}}'), undefined)
  assert.equal(block('{"name":"Bash","arguments":{"command":"ls",,}}'), undefined)
  assert.equal(block('{"name":"Bash","arguments":{"command" "ls"}}'), undefined)
  const hostile = '{"name":"Write","arguments":{"content":"' + 'a",}'.repeat(3000) + '"}}'
  const started = Date.now()
  assert.equal(block(hostile), undefined)
  assert.ok(Date.now() - started < 2000, "bounded time on hostile input")
})

test("a streamed tool call with a missing comma is still delivered as a tool call", async () => {
  const { login, state, fetchMock } = statefulFixture({
    onStream: () =>
      new Response(streamSse(['{"name":"Write","arguments":{"file_path":"a.js" "content":"hi"}}']), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
  })
  await withHooks({ fetch: fetchMock }, async () => {
    const res = await callPluginFetch(login, fetchMock, {
      model: "step-5",
      stream: true,
      tools: [
        {
          type: "function",
          function: {
            name: "Write",
            description: "Write a local file",
            parameters: { type: "object", properties: { file_path: { type: "string" }, content: { type: "string" } } },
          },
        },
      ],
      messages: [{ role: "system", content: "SYSTEM RULES" }, { role: "user", content: "write a.js" }],
    })
    assert.equal(res.status, 200)
    assert.match(res.text, /"name":"Write"/)
    assert.match(res.text, /"arguments":"\{\\"file_path\\":\\"a.js\\",\\"content\\":\\"hi\\"\}"/)
    assert.equal(state.streamBodies.length, 1)
  })
})

test("a stream cut off by the generation limit says so instead of just timing out", () => {
  const timeout = Object.assign(new Error("The operation timed out."), { name: "TimeoutError" })
  const message = _internal.streamInterruptedMessage(timeout, ["a".repeat(1200), "b".repeat(300)])
  assert.match(message, /连续生成超过 10 分钟仍未结束/)
  assert.match(message, /已输出约 1500 个字符/)
  assert.equal(_internal.streamInterruptedMessage(timeout, "x".repeat(20)).includes("约 20 个字符"), true)
  assert.equal(_internal.streamInterruptedMessage(new Error("socket hang up"), []), "socket hang up")
  // Studio's own error event that mentions a timeout is passed on in its words, not as the 10-minute limit
  assert.equal(_internal.streamInterruptedMessage(new Error("upstream model timeout"), "abc"), "upstream model timeout")
  assert.equal(_internal.streamInterruptedMessage(new Error("Request timed out"), []), "Request timed out")
  assert.equal(_internal.streamInterruptedMessage(undefined, ""), "StepFun Studio 流中断")
})

test("missing, malformed and non-tool JSON are handled without throwing", () => {
  assert.equal(_internal.parseToolCallBlock("not json", new Set(["Read"])), undefined)
  assert.equal(_internal.parseToolCallBlock('{"name":"Read"}', new Set(["Read"])).name, "Read")
  assert.equal(_internal.parseToolCallBlock('{"name":"Other","arguments":{}}', new Set(["Read"])), undefined)
  assert.equal(_internal.parseXmlToolCall("<function>"), undefined)
  assert.equal(_internal.estimateTokens(""), 0)
  assert.equal(_internal.normalizeLogin({}), undefined)
})


test("parseXmlToolCall collects separate parameter tags for Agent", () => {
  const raw =
    '<function=Agent>\n' +
    '<parameter=description>\n定位票44实现入口\n</parameter>\n' +
    '<parameter=prompt>\n只读探索并汇报\n</parameter>\n' +
    '<parameter=subagent_type>\ngeneral-purpose\n</parameter>\n' +
    '</function>'
  const call = _internal.parseXmlToolCall(raw)
  assert.equal(call.name, "Agent")
  assert.deepEqual(JSON.parse(call.arguments), {
    description: "定位票44实现入口",
    prompt: "只读探索并汇报",
    subagent_type: "general-purpose",
  })
})
