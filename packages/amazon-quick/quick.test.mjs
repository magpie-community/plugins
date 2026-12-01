import { test, expect } from "bun:test"
import {
  normalizeTenant, normalizeIssuer, normalizeRegion, parseDiscovery, pkce,
  resolveModel, convertRequest, ToolStreamParser, StopFilter, EventStreamDecoder,
  decodeAidpEvent, crc32, parseQuota, planParts, errorResponse, redact,
  userMessageFrame, innerBytes, sseChunk, startSignIn, refreshAccess, _internal,
} from "./quick.mjs"

test("tenant and issuer addresses are allowlisted", () => {
  const tenant = "https://abc123.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev"
  expect(normalizeTenant(tenant)).toEqual({
    tenantUrl: tenant,
    region: "us-east-1",
    host: "abc123.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev",
  })
  for (const bad of [
    "http://abc.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev",
    "https://evil.example.com",
    "https://abc.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev.evil.com",
    "https://abc.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev:8443",
    "https://user:pw@abc.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev",
  ]) expect(() => normalizeTenant(bad)).toThrow()

  expect(normalizeIssuer("https://identitycenter.amazonaws.com/ssoins-abc123"))
    .toBe("https://identitycenter.amazonaws.com/ssoins-abc123")
  for (const bad of ["https://identitycenter.amazonaws.com/", "https://evil.example.com/ssoins-abc", "http://identitycenter.amazonaws.com/ssoins-abc"])
    expect(() => normalizeIssuer(bad)).toThrow()
  expect(() => normalizeRegion("us-east-1")).not.toThrow()
  expect(() => normalizeRegion("us-east-1/../x")).toThrow()
})

test("discovery callbacks in query, fragment, ws_host and direct tenant form", () => {
  const base = "http://127.0.0.1:18080/?tenant_url=https%3A%2F%2Fcell.dp.appintegrations.eu-west-1.prod.plato.ai.aws.dev&issuer_url=https%3A%2F%2Fidentitycenter.amazonaws.com%2Fssoins-xyz"
  expect(parseDiscovery(base)).toMatchObject({
    tenantUrl: "https://cell.dp.appintegrations.eu-west-1.prod.plato.ai.aws.dev",
    issuerUrl: "https://identitycenter.amazonaws.com/ssoins-xyz",
    region: "eu-west-1",
  })
  expect(parseDiscovery("?tenant_url=https%3A%2F%2Fcell.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev#idc_instance_id=ssoins-frag"))
    .toMatchObject({ issuerUrl: "https://identitycenter.amazonaws.com/ssoins-frag" })
  expect(parseDiscovery("http://127.0.0.1:18080/#/discovery/quicksight?tenant_url=https%3A%2F%2Fcell.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev"))
    .toMatchObject({ region: "us-east-1" })
  expect(() => parseDiscovery("http://127.0.0.1:18080/?error=access_denied&error_description=nope")).toThrow(/access_denied/)
  expect(parseDiscovery("http://127.0.0.1:18080/?ws_host=cell.dp.appintegrations.ap-south-1.prod.plato.ai.aws.dev"))
    .toMatchObject({ tenantUrl: "https://cell.dp.appintegrations.ap-south-1.prod.plato.ai.aws.dev", region: "ap-south-1" })
  expect(parseDiscovery("https://cell.dp.appintegrations.us-west-2.prod.plato.ai.aws.dev"))
    .toMatchObject({ region: "us-west-2" })
  expect(() => parseDiscovery("http://127.0.0.1:18080/?nothing=1")).toThrow()
})

test("PKCE is S256 with a 43-character verifier", () => {
  const { verifier, challenge } = pkce()
  expect(verifier.length).toBe(43)
  expect(challenge.length).toBe(43)
  expect(verifier).not.toBe(challenge)
})

test("models resolve by id, alias and suffix", () => {
  expect(resolveModel("quick-fast")).toMatchObject({ agentMode: "fast", effort: "off" })
  expect(resolveModel("quick-smart-thinking")).toMatchObject({ agentMode: "smart", effort: "high" })
  expect(resolveModel("quick-smart(medium)")).toMatchObject({ agentMode: "smart", effort: "medium" })
  expect(resolveModel("amazon-quick/quick-opus-max")).toMatchObject({ agentMode: "smart", effort: "max" })
  expect(resolveModel("quick-balanced", { reasoning_effort: "max" })).toMatchObject({ agentMode: "balanced", effort: "max" })
  expect(resolveModel("quick-balanced", { thinking: { type: "enabled", budget_tokens: 20000 } })).toMatchObject({ effort: "high" })
  expect(resolveModel("not-a-model")).toBeUndefined()
})

test("a single user turn keeps the system prompt in custom_prompt", () => {
  const got = convertRequest({
    messages: [
      { role: "system", content: "You are terse." },
      { role: "user", content: "Hello" },
    ],
  })
  expect(got.customPrompt).toContain("You are terse.")
  expect(got.customPrompt).toContain("built-in workspace, file, code, browser, memory, search and connector tools are disabled")
  expect(got.customPrompt).toContain("treat them as ordinary context")
  expect(got.text).toBe("Hello")
  expect(got.toolMode).toBe(false)
})

test("the multi-turn framing reads as a client transcript, not a smuggled wrapper", () => {
  const got = convertRequest({
    messages: [
      { role: "user", content: "read a" },
      { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "read", arguments: '{"p":"a"}' } }] },
      { role: "tool", tool_call_id: "c1", content: "contents" },
      { role: "user", content: "thanks" },
    ],
  })
  expect(got.text).toContain("language model behind a client application")
  expect(got.text).toContain("[user]")
  expect(got.text).toContain("[assistant]")
  expect(got.text).toContain('<quick_tool_call>{"id":"c1","name":"read","arguments":{"p":"a"}}</quick_tool_call>')
  expect(got.text).toContain("[tool result of read]")
  expect(got.text).toContain("Write the next [assistant] turn now")
  expect(got.text).not.toContain("<conversation>")
  expect(got.text).not.toContain("<turn role")
  expect(got.text).not.toContain("<system_note>")
  expect(got.text).not.toContain("Respond ONLY")
  expect(got.text).not.toContain("</turn>")
})

test("the custom prompt never talks about injection and never calls client content fake", () => {
  const cases = [
    { messages: [{ role: "user", content: "hi" }] },
    {
      messages: [
        { role: "user", content: "read a" },
        { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "read", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c1", content: "x" },
      ],
      tools: [{ type: "function", function: { name: "read", parameters: { type: "object" } } }],
    },
  ]
  for (const body of cases) {
    const got = convertRequest(body)
    for (const field of [got.customPrompt, got.text]) {
      expect(field).not.toMatch(/inject/i)
      expect(field).not.toMatch(/fake/i)
      expect(field).not.toMatch(/suspicious/i)
      expect(field).not.toMatch(/smuggl/i)
    }
  }
})

test("tool mode declares caller tools and refuses an image", () => {
  const got = convertRequest({
    messages: [{ role: "user", content: "weather?" }],
    tools: [{ type: "function", function: { name: "weather", description: "Look up", parameters: { type: "object" } } }],
    tool_choice: "required",
  })
  expect(got.toolMode).toBe(true)
  expect(got.customPrompt).toContain("Declared Caller Tools:")
  expect(got.customPrompt).toContain("Tool Choice = REQUIRED")
  expect(got.allowed).toEqual({ weather: true })
  expect(() => convertRequest({
    messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] }],
  })).toThrow(/does not send images/)
})

test("the tool parser holds a split tag and parses a call", () => {
  const p = new ToolStreamParser(true, { weather: true })
  expect(p.feed("reading <quick_tool").text).toBe("reading ")
  expect(p.feed("_call>{\"name\":\"weather\",\"arguments\":{\"city\":\"HK\"}}</quick_tool_call>").calls)
    .toMatchObject([{ name: "weather", arguments: '{"city":"HK"}' }])
  expect(p.flush()).toEqual({ text: "", calls: [] })
})

test("the tool parser refuses an undeclared tool and keeps the block as text", () => {
  const p = new ToolStreamParser(true, { weather: true })
  const got = p.feed('<quick_tool_call>{"name":"shell","arguments":{}}</quick_tool_call>')
  expect(got.calls).toEqual([])
  expect(got.text).toContain("<quick_tool_call>")
})

test("stop sequences cut the reply and never leak the stop text", () => {
  const f = new StopFilter(["END"])
  expect(f.feed("hello EN")).toBe("hello ")
  expect(f.feed("D more")).toBe("")
  expect(f.flush()).toBe("")
})

function eventStream(headers, payload) {
  const parts = []
  for (const [name, value] of Object.entries(headers)) {
    const n = Buffer.from(name)
    const v = Buffer.from(value)
    const h = Buffer.alloc(1 + n.length + 1 + 2 + v.length)
    h[0] = n.length
    n.copy(h, 1)
    h[1 + n.length] = 7
    h.writeUInt16BE(v.length, 2 + n.length)
    v.copy(h, 4 + n.length)
    parts.push(h)
  }
  const hb = Buffer.concat(parts)
  const body = Buffer.from(payload)
  const total = 12 + hb.length + body.length + 4
  const msg = Buffer.alloc(total)
  msg.writeUInt32BE(total, 0)
  msg.writeUInt32BE(hb.length, 4)
  msg.writeUInt32BE(crc32(msg.subarray(0, 8)), 8)
  hb.copy(msg, 12)
  body.copy(msg, 12 + hb.length)
  msg.writeUInt32BE(crc32(msg.subarray(0, total - 4)), total - 4)
  return msg
}

test("AWS EventStream frames decode across arbitrary chunks", () => {
  const inner = { type: "text_delta", thread_id: "t1", payload: { delta: "hi" } }
  const outer = Buffer.from(JSON.stringify({ payload: Buffer.from(JSON.stringify(inner)).toString("base64") }))
  const msg = eventStream({ ":message-type": "event", ":event-type": "rawOutputEvent" }, outer)
  const d = new EventStreamDecoder()
  expect(d.feed(msg.subarray(0, 7))).toEqual([])
  const got = d.feed(msg.subarray(7))
  expect(got.length).toBe(1)
  expect(decodeAidpEvent(got[0])).toEqual({ frame: inner })
})

test("an AWS EventStream error frame is an error, not a reply", () => {
  const msg = eventStream({ ":message-type": "error", ":error-code": "ThrottlingException", ":error-message": "slow down" }, "{}")
  const d = new EventStreamDecoder()
  const got = d.feed(msg)
  expect(decodeAidpEvent(got[0])).toEqual({ error: { code: "ThrottlingException", message: "slow down" } })
})

test("quota windows come from monthly, session and subscription", () => {
  const got = parseQuota({
    monthly: { used: 100, limit: 400, percent: 25, resets_at: 1780000000 },
    session: { used: 5, limit: 10, percent: 50, resets_at: 1777777777, resume_in_minutes: 12 },
    subscription: { subscription_type: "FREE_TRIAL", free_trial_metadata: { status: "ACTIVE" } },
  })
  expect(got.plan).toBe("Free Trial")
  expect(got.trial).toBe("ACTIVE")
  expect(got.windows).toMatchObject([
    { name: "Monthly", used: 25, amount: 100, limit: 400 },
    { name: "Session", used: 50, display: "Resumes in 12 min" },
  ])
  expect(got.windows[0].resetsAt).toMatch(/^2026-/)
})

test("a window with no server reset time reports none, not the epoch", () => {
  const got = parseQuota({
    monthly: { used: 0, limit: 600, percent: 0, resets_at: 1798761600 },
    session: { used: 0, limit: 100, percent: 0, resets_at: null },
  })
  expect(got.windows[0].resetsAt).toMatch(/^2027-/)
  expect(got.windows[1]).not.toHaveProperty("resetsAt")
})

test("a small turn is one frame, a large one is staged, an enormous one is refused", () => {
  const base = { surface: "QUICK_WORK_DESKTOP_MAC", agentMode: "balanced", effort: "off" }
  expect(planParts({ ...base, customPrompt: "You are terse.", text: "hi" })).toHaveLength(1)
  const big = planParts({ ...base, customPrompt: "Rules", text: "x".repeat(140_000) })
  expect(big.length).toBeGreaterThan(1)
  expect(big.at(-1).staging).toBe(false)
  expect(big.at(-1).text).toContain("conversation ends here")
  expect(() => planParts({ ...base, customPrompt: "Rules", text: "x".repeat(1_200_000) })).toThrow(/larger than Amazon Quick/)
})

test("every staged frame stays inside the 63 KB limit, escape-heavy text included", () => {
  const base = { surface: "QUICK_WORK_DESKTOP_MAC", agentMode: "balanced", effort: "off" }
  const cases = [
    // raw bytes fit 55 KB per chunk but JSON escaping doubles the frame
    { customPrompt: "Rules", text: '"\\'.repeat(30_000) },
    // a large system prompt and multibyte text
    { customPrompt: "系统的规则。".repeat(2_500), text: "中".repeat(60_000) },
    // plain large text
    { customPrompt: "Rules", text: "x".repeat(140_000) },
  ]
  for (const c of cases) {
    const parts = planParts({ ...base, ...c })
    expect(parts.length).toBeGreaterThan(1)
    for (const p of parts) {
      const frame = userMessageFrame("t", base.surface, base.agentMode, p.effort, p.customPrompt, p.text)
      expect(innerBytes(frame)).toBeLessThanOrEqual(_internal.MAX_FRAME_BYTES)
    }
    // the conversation reassembles exactly: staging parts + final minus the note
    const last = parts.at(-1)
    expect(last.text.endsWith(_internal.STAGING_FINAL)).toBe(true)
    const joined = parts.slice(0, -1).map((p) => p.text).join("") + last.text.slice(0, -_internal.STAGING_FINAL.length)
    expect(joined).toBe(c.text)
  }
})

test("staging carries the client's instructions once, on the last part only", () => {
  const base = { surface: "QUICK_WORK_DESKTOP_MAC", agentMode: "balanced", effort: "off" }
  const big = planParts({ ...base, customPrompt: "You are terse.", text: "y".repeat(140_000) })
  for (const part of big.slice(0, -1)) {
    expect(part.text).not.toMatch(/reply with 'OK'|Acknowledge/)
    expect(part.customPrompt).not.toMatch(/Acknowledge|OK and wait/)
    expect(part.customPrompt).toBe(_internal.STAGING_NOTE)
  }
  expect(big.at(-1).customPrompt).toBe("You are terse.")
})

test("tool mode declares the catalog once, not again in the last part", () => {
  const got = convertRequest({
    messages: [
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "weather?" },
    ],
    tools: [{ type: "function", function: { name: "weather", description: "Look up", parameters: { type: "object" } } }],
  })
  expect(got.customPrompt.match(/Declared Caller Tools:/g)).toHaveLength(1)
  expect(got).not.toHaveProperty("toolCatalog")
})

test("a user_message frame never claims to search or route by itself", () => {
  const f = userMessageFrame("t", "QUICK_WORK_DESKTOP_MAC", "balanced", "off", "sys", "hi")
  expect(f.payload.auto_routing).toBe(false)
  expect(f.payload.web_search_enabled).toBe(false)
  expect(f.payload.custom_prompt).toBe("sys")
  expect(innerBytes(f)).toBeGreaterThan(0)
})

test("errors leak no token and carry the right status", () => {
  const e = Object.assign(new Error("bad Bearer aoa_1234567890abcdef"), { status: 401, code: "expired", signIn: "expired" })
  expect(redact(e.message)).toBe("bad [redacted]")
  const res = errorResponse(e)
  expect(res.status).toBe(401)
  expect(res.headers.get("cache-control")).toBe("no-store")
})

test("SSE chunks keep the OpenAI shape", () => {
  expect(sseChunk({ id: "x", created: 1, model: "m", delta: { content: "a" } })).toEqual({
    id: "x", object: "chat.completion.chunk", created: 1, model: "m",
    choices: [{ index: 0, delta: { content: "a" }, finish_reason: null }],
  })
})

test("the sign-in loopback binds and hands a fragment callback back as a query", async () => {
  const s = await startSignIn()
  try {
    const surface = new URL(s.url).searchParams.get("qwSurface")
    const port = Number(surface.split(":")[2])
    expect(port).toBeGreaterThanOrEqual(18080)
    const html = await (await fetch(`http://127.0.0.1:${port}/`)).text()
    expect(html).toContain("location.replace")
    expect(html).toContain("/discovery?")
  } finally {
    await s.close()
  }
})

test("a refresh without a new refresh token keeps the old one", async () => {
  const real = globalThis.fetch
  globalThis.fetch = async () => Response.json({ accessToken: "aoa_newtoken123456", expiresIn: 3600 })
  try {
    const got = await refreshAccess({ region: "us-east-1", clientId: "c", clientSecret: "s", refresh: "aor_newtoken123456" })
    expect(got.access).toBe("aoa_newtoken123456")
    expect(got.refresh).toBe("aor_newtoken123456")
  } finally {
    globalThis.fetch = real
  }
})

test("an ISO reset time is kept, not dropped", () => {
  const got = parseQuota({ monthly: { used: 1, limit: 10, percent: 10, resets_at: "2026-12-31T00:00:00Z" } })
  expect(got.windows[0].resetsAt).toBe("2026-12-31T00:00:00.000Z")
})

test("escaped byte counting matches what JSON.stringify adds", () => {
  for (const s of ['plain', 'a"b\\c', 'new\nline\ttab', '\u0001\u001f', '中文', 'emoji 🙂']) {
    const frameA = JSON.stringify({ t: "" })
    const frameB = JSON.stringify({ t: s })
    expect(Buffer.byteLength(frameB) - Buffer.byteLength(frameA)).toBe(_internal.jsonBytes(s))
  }
})
