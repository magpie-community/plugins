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

test("cancelling regeneration stops only its own message and discards the conversation", async () => {
  let started
  const pending = new Promise(resolve => { started = resolve })
  const { login, state, fetchMock } = statefulFixture({
    onStream: (_, st) => st.streamBodies.length === 1 ? editReply(brokenEdit) : new Response(new ReadableStream({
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
      method: "POST", signal: abort.signal, body: JSON.stringify(editRequest),
    })
    await pending
    await new Promise(resolve => setTimeout(resolve, 0))
    abort.abort()
    assert.equal((await task).status, 499)
    await deleted(state, 1)
    assert.deepEqual(state.stopped, ["repair"])
    assert.equal(state.streamBodies.length, 2)
  })
})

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
