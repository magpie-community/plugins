import test from "node:test"
import assert from "node:assert/strict"
import os from "node:os"
import { clientOptions, createTurnState, inferenceHeaders } from "./client-profile.mjs"
import { _internal as x } from "./index.mjs"

const user = content => ({ role: "user", content })
const first = [user("Inspect this file")]
const continuation = [...first, { role: "assistant", content: "Checking" }, { role: "tool", tool_call_id: "a", content: "OK" }]
const session = "ses_0123456789ab0123456789ABcd"

test("turn identity survives tools/retries and inherits the earliest known conversation prefix", () => {
  const state = createTurnState("account-a")
  const a = state.resolve(first)
  assert.match(a.sessionId, /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
  assert.match(a.messageId, /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
  assert.match(a.traceId, /^[0-9a-f]{32}$/)
  assert.equal(state.resolve(continuation).messageId, a.messageId)
  assert.equal(state.resolve(first).traceId, a.traceId)
  // The intermediate user turn was never sent; search past it for a prefix.
  const b = state.resolve([...continuation, user("Unsent turn"), { role: "assistant", content: "OK" }, user("Next turn")])
  assert.equal(b.sessionId, a.sessionId)
  assert.notEqual(b.messageId, a.messageId)
  assert.notEqual(b.traceId, a.traceId)
  assert.notEqual(state.resolve([user("Independent conversation")]).sessionId, a.sessionId)
  assert.notEqual(createTurnState("account-b").resolve(first).sessionId, a.sessionId)
})

for (const [name, prompt] of [
  ["reminder", "<system-reminder>Host metadata</system-reminder>"],
  ["title", "Here is the first message of the conversation: Inspect this file. Reply with only the title."],
  ["compaction", "You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task."],
  ["summary", "Provide a detailed prompt for continuing our conversation above. The summary that you write will be used by another agent."],
]) {
  test(`synthetic ${name} messages do not start a user turn`, () => {
    const state = createTurnState(name)
    const a = state.resolve(first)
    const b = state.resolve([...continuation, user(prompt)])
    assert.equal(b.messageId, a.messageId)
    assert.equal(b.traceId, a.traceId)
    assert.equal(b.sessionId, a.sessionId)
    assert.notEqual(state.resolve([...continuation, user("A real new request")]).messageId, a.messageId)
  })
}

test("embedded nested reminders and transport metadata do not change the user prefix; user data does", () => {
  const state = createTurnState("normalization")
  const a = state.resolve([user("hello\nworld")])
  const b = state.resolve([{ ...user([{ type: "text", text: "hello\n<system-reminder>outer<system-reminder>inner</system-reminder>tail</system-reminder>\nworld" }]), providerOptions: { cache: true } }])
  assert.equal(b.messageId, a.messageId)
  assert.notEqual(state.resolve([user("hello\n  world")]).messageId, a.messageId)
  const calls = value => [...first, { role: "assistant", tool_calls: [{ id: "a", function: { name: "read", arguments: value } }] }, user("Next")]
  assert.notEqual(state.resolve(calls('{"input":"a"}')).messageId, state.resolve(calls('{"input":"b"}')).messageId)
  const structured = value => [...first, { role: "assistant", content: [{ type: "tool_use", input: { providerOptions: value } }] }, user("Next")]
  assert.notEqual(state.resolve(structured("a")).messageId, state.resolve(structured("b")).messageId)
})

for (const name of ["read", "read_file"]) {
  test(`adjacent ${name} image results reuse the turn only for the matching successful tool call`, () => {
    const state = createTurnState(name)
    const a = state.resolve(first)
    const image = user([{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }])
    const history = (id = "read-1", tool = name, content = "Image read successfully") => [...first,
      { role: "assistant", tool_calls: [{ id: "read-1", function: { name: tool, arguments: '{"path":"image.png"}' } }] },
      { role: "tool", tool_call_id: id, content }, image]
    assert.equal(state.resolve(history()).messageId, a.messageId)
    assert.notEqual(state.resolve(history("wrong-id")).messageId, a.messageId)
    assert.notEqual(state.resolve(history("read-1", "other_tool")).messageId, a.messageId)
    assert.notEqual(state.resolve(history("read-1", name, "Failed")).messageId, a.messageId)
    assert.notEqual(state.resolve([...first, image]).messageId, a.messageId)
  })
}

test("explicit ses headers take precedence and separate identical histories", () => {
  const state = createTurnState("explicit")
  const other = "ses_abcdef012345ABCDEFGHIJKLMN"
  assert.equal(state.resolve(first, new Headers({ "x-ot-session-id": session, "user-session-id": other })).sessionId, session)
  const a = state.resolve(first, new Headers({ "user-session-id": other }))
  assert.equal(a.sessionId, other)
  assert.notEqual(a.messageId, state.resolve(first, new Headers({ "user-session-id": session })).messageId)
})

test("invalid/legacy session IDs are ignored, including before a valid alternate header", () => {
  const state = createTurnState("legacy")
  const inferred = state.resolve(first)
  for (const invalid of ["0123456789abcdef0123456789abcdef", "ses_bad", "ses_ABCDEFGHIJKL0123456789ABcd"]) {
    assert.equal(state.resolve(first, new Headers({ "x-ot-session-id": invalid, "user-session-id": invalid })).messageId, inferred.messageId)
    assert.equal(state.resolve(first, new Headers({ "x-ot-session-id": invalid, "user-session-id": session })).sessionId, session)
    assert.equal(state.resolve(first, new Headers({ "x-ot-session-id": session, "user-session-id": invalid })).sessionId, session)
  }
})

test("cold miss walks many rewritten prefixes and still finds the stored first turn", () => {
  const state = createTurnState("long-miss")
  const a = state.resolve([user("start")])
  const history = [user("start")]
  for (let i = 0; i < 60; i++) history.push({ role: "assistant", content: `step ${i}` }, user(`unsent ${i}`))
  assert.equal(state.resolve([...history, user("final")]).sessionId, a.sessionId)
})

test("TTL expires exactly at the idle boundary and successful access extends it", () => {
  let now = 1000
  const state = createTurnState("ttl", { now: () => now, ttl: 10 })
  const a = state.resolve(first)
  now = 1009
  assert.equal(state.resolve(first).messageId, a.messageId)
  now = 1018
  assert.equal(state.resolve(first).messageId, a.messageId)
  now = 1028
  assert.notEqual(state.resolve(first).messageId, a.messageId)
})

test("LRU keeps the limit and evicts the least recently used entry after a cache hit", () => {
  const state = createTurnState("lru", { max: 2 })
  const bMessages = [user("B")], cMessages = [user("C")]
  const a = state.resolve(first), b = state.resolve(bMessages)
  assert.equal(state.resolve(first).messageId, a.messageId)
  state.resolve(cMessages)
  assert.equal(state.resolve(first).messageId, a.messageId)
  assert.notEqual(state.resolve(bMessages).messageId, b.messageId)
})

test("client IP selects the first external IPv4, falls back without one, and allows an override", () => {
  const original = os.networkInterfaces
  try {
    os.networkInterfaces = () => ({ lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
      eth0: [{ family: "IPv6", internal: false, address: "::1" }, { family: "IPv4", internal: false, address: "192.0.2.10" }],
      eth1: [{ family: "IPv4", internal: false, address: "192.0.2.11" }] })
    assert.equal(clientOptions().clientIp, "192.0.2.10")
    assert.equal(clientOptions({ clientIp: "198.51.100.7" }).clientIp, "198.51.100.7")
    os.networkInterfaces = () => ({ lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }] })
    assert.equal(clientOptions().clientIp, "127.0.0.1")
    os.networkInterfaces = () => ({})
    assert.equal(clientOptions().clientIp, "127.0.0.1")
  } finally {
    os.networkInterfaces = original
  }
})

test("invalid configuration falls back field by field and warns without logging values", () => {
  for (const [key, invalid] of [["clientType", "ide"], ["clientType", 1], ["language", "\r\nsecret"],
    ["language", "\0"], ["language", "中文"], ["language", "  "], ["language", null], ["clientIp", "secret"], ["clientIp", {}]]) {
    const warnings = []
    const expected = clientOptions()
    const actual = clientOptions({ [key]: invalid }, message => warnings.push(message))
    assert.deepEqual(actual, expected)
    assert.deepEqual(warnings, [`codearts: invalid ${key}; using default`])
  }
  assert.deepEqual(clientOptions({ clientType: "cli", language: " en-us ", clientIp: "192.0.2.5" }, () => assert.fail("valid options must not warn")),
    { clientType: "cli", language: "en-us", clientIp: "192.0.2.5" })
})

test("CLI identity has no fabricated IDE fields and passes through only nonempty host identity", () => {
  const turn = createTurnState("headers").resolve(first)
  const headers = inferenceHeaders(turn, { model: "m" }, [])
  assert.equal(headers["x-ot-client-type"], "CLI")
  assert.equal(headers["x-ot-client-version"], "26.11.21")
  assert.equal(headers["x-ot-function"], "agent-tui")
  assert.equal(headers["x-language"], "zh-cn")
  for (const key of ["ide-name", "ide-version", "plugin-name", "plugin-version", "user-agent"]) assert.equal(Object.hasOwn(headers, key), false)
  const supplied = { "ide-name": " Host IDE ", "ide-version": "1.2", "plugin-name": "host-plugin", "plugin-version": "3.4" }
  const identity = inferenceHeaders(turn, { model: "m" }, [], { identityHeaders: new Headers(supplied) })
  assert.equal(identity["ide-name"], "Host IDE")
  for (const key of ["ide-version", "plugin-name", "plugin-version"]) assert.equal(identity[key], supplied[key])
  const empty = inferenceHeaders(turn, { model: "m" }, [], { identityHeaders: new Headers({ "ide-name": "  ", "plugin-name": "" }) })
  assert.equal(Object.hasOwn(empty, "ide-name"), false)
  assert.equal(Object.hasOwn(empty, "plugin-name"), false)
})

test("model names are percent encoded exactly once, including unknown model IDs", () => {
  const turn = createTurnState("model").resolve(first)
  const encoded = "%E6%A8%A1%E5%9E%8B%20A%2FB"
  assert.equal(inferenceHeaders(turn, { model: "m" }, [{ id: "m", name: "模型 A/B" }])["model-name"], encoded)
  assert.equal(inferenceHeaders(turn, { model: "m" }, [{ id: "m", name: encoded }])["model-name"], encoded)
  assert.equal(inferenceHeaders(turn, { model: "unknown/model" }, [])["model-name"], "unknown%2Fmodel")
})

test("signer includes empty headers in GET and POST signatures against independent golden values", async () => {
  const extra = { "x-ot-parent-session-id": "", "user-msg-id": "", "created-time": "" }
  for (const [method, expected] of [["GET", "SDK-HMAC-SHA256 Access=AK,SignedHeaders=created-time;host;user-msg-id;x-ot-parent-session-id;x-sdk-content-sha256;x-sdk-date;x-security-token,Signature=375f72a597d2a740a0566c09fc493985f8e3257adf3ba41fd981387cd4bc60fc"], ["POST", "SDK-HMAC-SHA256 Access=AK,SignedHeaders=content-type;created-time;host;user-msg-id;x-ot-parent-session-id;x-sdk-content-sha256;x-sdk-date;x-security-token,Signature=a19749c3501e3174e32dc39e4392002db00907cdd74d03f443e5a82ab081cba0"]]) {
    const signed = await x.signRequestHuawei("AK", "SK", "ST", method, "https://example.com/path", new Uint8Array(), extra, "20260101T000000Z")
    assert.equal(signed.get("Authorization"), expected)
    for (const key of Object.keys(extra)) assert.equal(signed.get(key), "")
  }
})

test("a forgotten turn gives the same history a new message and trace id in the same session", () => {
  const state = createTurnState("ns")
  const first = [{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }]
  const before = state.resolve(first.slice(0, 1))
  const turn = state.resolve(first)
  assert.equal(state.resolve(first), turn)
  state.forget(turn)
  const next = state.resolve(first)
  assert.notEqual(next.messageId, turn.messageId)
  assert.notEqual(next.traceId, turn.traceId)
  assert.equal(next.sessionId, turn.sessionId)
  assert.equal(state.resolve(first.slice(0, 1)), before)
})
