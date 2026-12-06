import test from "node:test"
import assert from "node:assert/strict"
import { createHash, createHmac } from "node:crypto"
import { CodeArtsAuthPlugin, _internal as x } from "./index.mjs"
import { CLIENT_PROFILES, createOpenCodeId, createTurnState, canonicalMessages } from "./client-profile.mjs"
import { auxiliaryPrompts, realUserPrompts, auxiliaryPreviews, dynamicTurnMessages } from "./test/auxiliary-prompts.mjs"
import { imagePart, imageReadResult, toolImageTurnRequests } from "./test/tool-image-turns.mjs"

const url = `${x.CHAT_API_BASE}/chat/completions`
const cred = { access_key_id: "OFFLINE_AK", secret_access_key: "OFFLINE_SK", security_token: "OFFLINE_ST", expires_at: "2099-01-01T00:00:00Z" }
const auth = { type: "oauth", access: JSON.stringify(cred) }
const first = [{ role: "system", content: "stable" }, { role: "user", content: "write a file" }]
const tool = [
  { role: "assistant", content: null, tool_calls: [{ id: "call1", type: "function", function: { name: "write_file", arguments: "{}" } }] },
  { role: "tool", tool_call_id: "call1", content: "ok" },
]
const sha = (value) => createHash("sha256").update(value).digest("hex")

// Independent verifier consumes only the bytes and headers captured by fetch.
// A stale/mutated signed header or a different serialized body must fail it.
function verify(init) {
  const headers = new Headers(init.headers)
  assert.equal(headers.get("x-sdk-content-sha256"), sha(init.body), "PayloadHash matches final wire bytes")
  const authorization = headers.get("authorization")
  const names = /SignedHeaders=([^,]+)/.exec(authorization)[1].split(";")
  assert.deepEqual(names, [...new Set(names)].sort())
  const canonical = names.map((key) => `${key}:${key === "host" ? new URL(url).host : headers.get(key)}`).join("\n") + "\n"
  const request = [init.method, "/api/v2/chat/completions/", "", canonical, names.join(";"), sha(init.body)].join("\n")
  const value = `SDK-HMAC-SHA256\n${headers.get("x-sdk-date")}\n${sha(request)}`
  const signature = createHmac("sha256", cred.secret_access_key).update(value).digest("hex")
  assert.equal(/Signature=([a-f0-9]+)/.exec(authorization)[1], signature)
  return { headers, names }
}

async function harness(clientType, extra = {}, provider) {
  const sent = []
  const plugin = await CodeArtsAuthPlugin({ client: {} }, {
    clientType, ...extra,
    fetch: async (_url, init) => {
      sent.push({ ...init, headers: new Headers(init.headers), body: Buffer.from(init.body) })
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  const loaded = await plugin.auth.loader(async () => auth, provider)
  const send = async (messages, headers, fields = {}) => {
    const response = await loaded.fetch(url, { method: "POST", headers, body: JSON.stringify({ model: "glm-5.3", messages, stream: true, ...fields }) })
    await response.text()
    assert.equal(response.status, 200)
    return sent.at(-1)
  }
  return { sent, send, plugin }
}

test("OpenCode IDs have 30 characters, inverted sessions and ascending messages", () => {
  const now = Date.now() + 100
  const a = createOpenCodeId("msg", now)
  const b = createOpenCodeId("msg", now)
  const c = createOpenCodeId("ses", now)
  for (const id of [a, b, c]) assert.match(id, /^(ses|msg)_[a-f0-9]{12}[a-zA-Z0-9]{14}$/)
  assert.equal(a.length, 30)
  const n = (id) => BigInt(`0x${id.slice(4, 16)}`)
  assert.equal(n(b) - n(a), 1n)
  assert.equal(((1n << 48n) - 1n) ^ n(c), n(b) + 1n)
  assert.ok(n(createOpenCodeId("msg", now - 1000)) > n(b), "clock rollback stays ordered")
  const ids = new Set(Array.from({ length: 5000 }, () => createOpenCodeId("msg", now)))
  assert.equal(ids.size, 5000)
})

test("canonical prefixes sort keys, preserve text and role boundaries, and retain no raw prompt", () => {
  assert.equal(canonicalMessages([{ role: "user", content: "a" }]), canonicalMessages([{ content: "a", role: "user" }]))
  const state = createTurnState("account1")
  const a = state.resolve(first)
  const b = state.resolve([...first, ...tool])
  assert.equal(a.messageId, b.messageId)
  assert.equal(a.traceId, b.traceId)
  const c = state.resolve([...first, ...tool, { role: "user", content: "next" }])
  assert.equal(c.sessionId, a.sessionId)
  assert.notEqual(c.messageId, a.messageId)
  assert.notEqual(c.traceId, a.traceId)
  assert.notEqual(createTurnState("account2").resolve(first).sessionId, a.sessionId)
  assert.equal(JSON.stringify(a).includes("write a file"), false)
})

test("explicit session IDs distinguish identical concurrent first prompts", () => {
  const state = createTurnState("account")
  const a = createOpenCodeId("ses"), b = createOpenCodeId("ses")
  const headers = (id) => new Headers({ "x-ot-session-id": id })
  assert.equal(state.resolve(first, headers(a)).sessionId, a)
  assert.equal(state.resolve(first, headers(b)).sessionId, b)
  assert.notEqual(state.resolve(first, headers(a)).messageId, state.resolve(first, headers(b)).messageId)
  assert.throws(() => state.resolve(first, headers("invalid")), /ses_/)
})

test("identical first prompts without a session merge, while new user turns advance IDs", () => {
  const state = createTurnState("identical-first-prompts")
  const a = state.resolve(first)
  assert.equal(state.resolve(structuredClone(first)).messageId, a.messageId,
    "content alone cannot distinguish concurrent identical first prompts")
  const next = state.resolve([...first, ...tool, { role: "user", content: "write a file" }])
  assert.notEqual(next.messageId, a.messageId, "repeating the text in a later turn still advances msg")
  assert.ok(next.messageId.slice(4, 16) > a.messageId.slice(4, 16))
  assert.equal(next.sessionId, a.sessionId)
})

test("history truncation and process restart require an explicit session to preserve ses", () => {
  const history = [...first, ...tool, { role: "user", content: "next task" }]
  const compacted = [{ role: "system", content: "summary of the old history" }, { role: "user", content: "next task" }]
  const state = createTurnState("compaction")
  const original = state.resolve(history)
  assert.notEqual(state.resolve(compacted).sessionId, original.sessionId)
  assert.notEqual(createTurnState("compaction").resolve(history).sessionId, original.sessionId)
  const headers = new Headers({ "user-session-id": createOpenCodeId("ses") })
  const explicit = state.resolve(history, headers)
  const after = state.resolve(compacted, headers)
  assert.equal(after.sessionId, explicit.sessionId)
  assert.notEqual(after.messageId, explicit.messageId)
  const restarted = createTurnState("compaction").resolve(compacted, headers)
  assert.equal(restarted.sessionId, explicit.sessionId)
  assert.notEqual(restarted.messageId, after.messageId)
})

test("turn hashing ignores only system/reminder/cache input, preserving real content and tool arguments", () => {
  const original = [{ role: "user", content: [{ type: "text", text: "implement feature" }, { type: "image_url", image_url: { url: "https://offline.invalid/one" } }] }]
  const changed = [
    { role: "system", content: "dynamic environment" },
    { role: "user", cache_control: { type: "ephemeral" }, content: [
      { type: "text", text: "<system-reminder>todo v2</system-reminder>", cache_control: { type: "ephemeral" } },
      { type: "text", text: "implement feature\n<system-reminder>time v2</system-reminder>", cacheControl: { ttl: 60 } },
      { type: "image_url", image_url: { url: "https://offline.invalid/one" } },
    ] },
    { role: "user", content: "<system-reminder>only injected state</system-reminder>" },
  ]
  const snapshot = structuredClone(changed)
  assert.equal(canonicalMessages(original), canonicalMessages(changed))
  assert.deepEqual(changed, snapshot)
  assert.notEqual(canonicalMessages(original), canonicalMessages([{ role: "user", content: "different task" }]))
  assert.notEqual(canonicalMessages(original), canonicalMessages([{ ...original[0], content: [{ type: "image_url", image_url: { url: "https://offline.invalid/two" } }] }]))
  const call = value => [{ role: "assistant", tool_calls: [{ id: "call1", function: { name: "write", arguments: value } }] }]
  assert.notEqual(canonicalMessages(call("<system-reminder>one</system-reminder>")), canonicalMessages(call("<system-reminder>two</system-reminder>")))
  assert.notEqual(canonicalMessages([{ ...original[0], name: "one" }]), canonicalMessages([{ ...original[0], name: "two" }]))
})

test("unmarked auxiliary-only requests keep content-specific IDs", () => {
  const state = createTurnState("auxiliary")
  const title = state.resolve([{ role: "user", content: auxiliaryPrompts[0] }])
  const summary = state.resolve([{ role: "user", content: auxiliaryPrompts[3] }])
  assert.notEqual(title.messageId, summary.messageId)
})

test("stable intent prefixes are byte-identical across five host representations", () => {
  const baseline = canonicalMessages(dynamicTurnMessages(0).slice(0, 2))
  for (let step = 1; step <= 5; step++) {
    assert.equal(canonicalMessages(dynamicTurnMessages(step).slice(0, 2)), baseline, `step ${step}`)
  }
})

test("intent normalization preserves ordinary whitespace, images, and metadata-shaped tool data", () => {
  const canonicalUser = text => canonicalMessages([{ role: "user", content: text }])
  assert.notEqual(canonicalUser("a  b"), canonicalUser("a b"))
  assert.notEqual(canonicalUser("code\n    indented"), canonicalUser("code\n  indented"))
  assert.equal(canonicalUser("write <system-reminder>one</system-reminder> a file"), canonicalUser("write a file"))
  assert.equal(canonicalUser([{ type: "text", text: "write <system-reminder>outer <SYSTEM-REMINDER>inner</SYSTEM-REMINDER> tail</system-reminder> a file" }]), canonicalUser("write a file"))
  const structuredCall = step => [{ role: "assistant", tool_calls: [{ id: "call1", function: { name: "write", arguments: { providerOptions: { step }, cache_control: step } } }] }]
  assert.notEqual(canonicalMessages(structuredCall(1)), canonicalMessages(structuredCall(2)))
  const image = { type: "image_url", image_url: { url: "https://offline.invalid/picture" } }
  assert.notEqual(canonicalUser([{ type: "text", text: "before" }, image, { type: "text", text: "after" }]), canonicalUser([{ type: "text", text: "beforeafter" }, image]))
})

test("turn state has TTL and LRU bounds", () => {
  let clock = Date.now()
  const state = createTurnState("bounded", { now: () => clock, ttl: 100, max: 2 })
  const messages = (content) => [{ role: "user", content }]
  const a = state.resolve(messages("a"))
  state.resolve(messages("b")); state.resolve(messages("c"))
  assert.notEqual(state.resolve(messages("a")).messageId, a.messageId)
  const c = state.resolve(messages("c"))
  clock += 101
  assert.notEqual(state.resolve(messages("c")).messageId, c.messageId)
})

test("idle TTL refreshes on use and LRU evicts the least recently used turn", () => {
  let clock = Date.now()
  const state = createTurnState("idle-lru", { now: () => clock, ttl: 100, max: 2 })
  const user = text => [{ role: "user", content: text }]
  const a = state.resolve(user("a")), b = state.resolve(user("b"))
  clock += 90
  assert.equal(state.resolve(user("a")).messageId, a.messageId)
  clock += 20
  state.resolve(user("c"))
  assert.equal(state.resolve(user("a")).messageId, a.messageId, "TTL measures idle time")
  assert.notEqual(state.resolve(user("b")).messageId, b.messageId)
  clock += 100
  assert.notEqual(state.resolve(user("a")).messageId, a.messageId, "expires at the TTL boundary")
  const lru = createTurnState("lru-only", { max: 2 })
  const oldest = lru.resolve(user("oldest")), recent = lru.resolve(user("recent"))
  lru.resolve(user("oldest")); lru.resolve(user("new"))
  assert.equal(lru.resolve(user("oldest")).messageId, oldest.messageId)
  assert.notEqual(lru.resolve(user("recent")).messageId, recent.messageId)
})

test("17 archived-shaped requests with four tool image returns remain one turn", () => {
  const state = createTurnState("tool-images")
  const requests = toolImageTurnRequests()
  const before = structuredClone(requests)
  const turns = requests.map(messages => state.resolve(messages))
  assert.equal(requests.length, 17)
  for (const key of ["sessionId", "messageId", "traceId", "at"]) {
    assert.equal(new Set(turns.map(turn => turn[key])).size, 1, key)
  }
  assert.deepEqual(requests, before, "classification never changes inference messages")
  const next = state.resolve([...requests.at(-1), { role: "user", content: "Change the animation." }])
  assert.notEqual(next.messageId, turns[0].messageId)
  assert.equal(next.sessionId, turns[0].sessionId)
})

test("real image questions remain boundaries unless a matching successful read precedes them", () => {
  const matching = imageReadResult(1)
  const cases = [
    [{ role: "user", content: [imagePart(1)] }],
    imageReadResult(1, { name: "shell" }),
    imageReadResult(1, { result: "Read failed" }),
    [matching[0], { ...matching[1], tool_call_id: "unrelated-call" }, matching[2]],
    [matching[0], matching[1], { role: "assistant", content: "Done." }, matching[2]],
    [matching[0], matching[1], { ...matching[2], content: [{ type: "text", text: "Explain this new image." }, imagePart(1)] }],
  ]
  for (const suffix of cases) {
    const state = createTurnState("real-images")
    const initial = state.resolve(first)
    const next = state.resolve([...first, ...suffix])
    assert.notEqual(next.messageId, initial.messageId)
    assert.equal(next.sessionId, initial.sessionId)
  }
  // Tool images stay significant in history when a genuine later user arrives.
  const history = [...first, ...matching, { role: "user", content: "Compare these." }]
  const changed = structuredClone(history)
  changed[4].content = [imagePart(2)]
  assert.notEqual(canonicalMessages(history), canonicalMessages(changed))
})

for (const clientType of ["cli", "ide"]) {
  test(`${clientType}: complete identity is signed, STS is retained, captured bytes verify`, async () => {
    const h = await harness(clientType)
    const request = await h.send(first)
    const { headers, names } = verify(request)
    for (const [name, value] of Object.entries(CLIENT_PROFILES[clientType])) {
      if (value === null) { assert.equal(headers.has(name), false); continue }
      assert.equal(headers.get(name), value)
      assert.ok(names.includes(name), name)
    }
    for (const name of ["x-ot-session-id", "user-session-id", "user-msg-id", "x-ot-trace-id", "x-ot-span-id", "x-snap-traceid", "created-time", "model-id", "model-name", "x-language", "client-ip", "x-security-token"]) assert.ok(names.includes(name), name)
    assert.match(headers.get("user-msg-id"), /^msg_[a-f0-9]{12}[A-Za-z0-9]{14}$/)
    assert.equal(headers.get("x-security-token"), cred.security_token)
    assert.equal(headers.has("x-ot-parent-session-id"), false)
    assert.throws(() => verify({ ...request, headers: { ...Object.fromEntries(headers), "model-name": "mutated" } }), assert.AssertionError)
    assert.throws(() => verify({ ...request, headers: { ...Object.fromEntries(headers), "user-agent": "mutated" } }), assert.AssertionError)
    assert.throws(() => verify({ ...request, body: Buffer.from("{}") }), assert.AssertionError)
  })

  test(`${clientType}: final signed payload includes the sanitized user_prompt`, async () => {
    const h = await harness(clientType)
    const messages = [{ role: "user", content: "\t需求\n描述<system-reminder>private context</system-reminder>\t" + "字".repeat(550) }]
    const request = await h.send(messages)
    const body = JSON.parse(request.body)
    assert.equal(body.user_prompt, ("需求 描述  " + "字".repeat(550)).slice(0, 500))
    assert.equal(body.user_prompt.length, 500)
    assert.deepEqual(body.messages, messages)
    verify(request) // Independent HMAC reconstructs PayloadHash from final wire bytes.
    const without = { ...body }; delete without.user_prompt
    assert.throws(() => verify({ ...request, body: Buffer.from(JSON.stringify(without)) }), assert.AssertionError)
    const child = await h.send(messages, { "x-ot-parent-session-id": "parent-session" })
    assert.equal(Object.hasOwn(JSON.parse(child.body), "user_prompt"), false)
    verify(child)
    const explicit = await h.send(messages, undefined, { user_prompt: "caller preview" })
    assert.equal(JSON.parse(explicit.body).user_prompt, "caller preview")
    verify(explicit)
  })

  test(`${clientType}: auxiliary labels are signed, unlabelled injections stay absent, real prompts resume`, async () => {
    const h = await harness(clientType)
    for (const [index, prompt] of auxiliaryPrompts.entries()) {
      const messages = [...first, ...tool, { role: "user", content: prompt }, ...tool]
      const request = await h.send(messages)
      const body = JSON.parse(request.body)
      assert.equal(body.user_prompt, auxiliaryPreviews[index] || undefined)
      assert.deepEqual(body.messages, messages)
      verify(request)
      assert.throws(() => verify({ ...request, body: Buffer.from(JSON.stringify({ ...body, user_prompt: "write a file" })) }), assert.AssertionError)
      const next = await h.send([...messages, { role: "user", content: "继续\n修复\t问题" }])
      assert.equal(JSON.parse(next.body).user_prompt, "继续 修复 问题")
      verify(next)
      if (auxiliaryPreviews[index]) {
        const marked = await h.send(messages, { "x-ot-parent-session-id": "parent" }, { background: true })
        assert.equal(JSON.parse(marked.body).user_prompt, auxiliaryPreviews[index])
        verify(marked)
      }
    }
    for (const content of realUserPrompts) {
      const request = await h.send([{ role: "user", content }])
      assert.equal(JSON.parse(request.body).user_prompt, content)
      verify(request)
    }
    const explicit = await h.send([{ role: "user", content: auxiliaryPrompts[0] }], undefined, { user_prompt: "caller preview" })
    assert.equal(JSON.parse(explicit.body).user_prompt, "caller preview")
    verify(explicit)
  })

  test(`${clientType}: tool chains and retries reuse msg/trace, a new user keeps ses`, async () => {
    const h = await harness(clientType)
    const snapshot = JSON.stringify(first)
    const a = (await h.send(first)).headers
    const b = (await h.send([...first, ...tool], undefined, { tools: [{ type: "function", function: { name: "x".repeat(90) } }] })).headers
    const c = (await h.send([...first, ...tool, ...tool])).headers
    const d = (await h.send([...first, ...tool, { role: "user", content: "next" }])).headers
    for (const current of [b, c]) {
      assert.equal(current.get("user-msg-id"), a.get("user-msg-id"))
      assert.equal(current.get("x-ot-trace-id"), a.get("x-ot-trace-id"))
      assert.equal(current.get("created-time"), a.get("created-time"))
      assert.notEqual(current.get("x-ot-span-id"), a.get("x-ot-span-id"))
    }
    assert.equal(d.get("x-ot-session-id"), a.get("x-ot-session-id"))
    assert.notEqual(d.get("user-msg-id"), a.get("user-msg-id"))
    assert.notEqual(d.get("x-ot-trace-id"), a.get("x-ot-trace-id"))
    assert.equal(JSON.stringify(first), snapshot)
    h.sent.forEach(verify)
    assert.deepEqual(h.sent.map((r) => JSON.parse(r.body).user_prompt), ["write a file", "write a file", "write a file", "next"])
  })

  test(`${clientType}: simultaneous continuations share the reserved turn`, async () => {
    const h = await harness(clientType)
    await Promise.all([h.send(first), h.send([...first, ...tool]), h.send(first)])
    assert.equal(new Set(h.sent.map((r) => r.headers.get("user-msg-id"))).size, 1)
    h.sent.forEach(verify)
  })

  test(`${clientType}: read-image continuations reuse signed IDs without dropping images`, async () => {
    const h = await harness(clientType)
    const requests = toolImageTurnRequests()
    const initial = await h.send(requests[0])
    for (const messages of requests.slice(1)) {
      const sent = await h.send(messages)
      for (const name of ["user-msg-id", "x-ot-trace-id", "x-ot-session-id", "created-time"]) {
        assert.equal(sent.headers.get(name), initial.headers.get(name), name)
      }
      const body = JSON.parse(sent.body)
      assert.deepEqual(body.messages, messages)
      assert.equal(body.user_prompt, "Create an animation.")
      verify(sent)
    }
    const nextMessages = [...requests.at(-1), { role: "user", content: [{ type: "text", text: "Explain this image." }, imagePart(99)] }]
    const next = await h.send(nextMessages)
    assert.notEqual(next.headers.get("user-msg-id"), initial.headers.get("user-msg-id"))
    assert.notEqual(next.headers.get("x-ot-trace-id"), initial.headers.get("x-ot-trace-id"))
    assert.equal(next.headers.get("x-ot-session-id"), initial.headers.get("x-ot-session-id"))
    assert.equal(JSON.parse(next.body).user_prompt, "Explain this image.")
    assert.deepEqual(JSON.parse(next.body).messages, nextMessages)
    verify(initial); verify(next)
  })

  test(`${clientType}: five tool steps with dynamic injections, content forms and providerOptions reuse msg and trace`, async () => {
    const h = await harness(clientType)
    let lastMessages
    const firstRequest = await h.send(dynamicTurnMessages(0))
    for (let step = 1; step <= 5; step++) {
      lastMessages = dynamicTurnMessages(step)
      const request = await h.send(lastMessages, undefined, { providerOptions: { host: { step } } })
      const expected = canonicalMessages(dynamicTurnMessages(0).slice(0, 2))
      assert.equal(canonicalMessages(lastMessages.slice(0, 2)), expected)
      assert.equal(sha(canonicalMessages(lastMessages.slice(0, 2))), sha(expected))
      for (const name of ["user-msg-id", "x-ot-trace-id", "x-ot-session-id", "created-time"]) {
        assert.equal(request.headers.get(name), firstRequest.headers.get(name), `${name}: step ${step}`)
      }
      // The latest user is a notification: preview must not borrow earlier text.
      assert.equal(Object.hasOwn(JSON.parse(request.body), "user_prompt"), false)
      assert.deepEqual(JSON.parse(request.body).messages, lastMessages)
      verify(request)
    }
    const next = await h.send([...lastMessages, { role: "user", content: "next real task" }])
    assert.notEqual(next.headers.get("user-msg-id"), firstRequest.headers.get("user-msg-id"))
    assert.notEqual(next.headers.get("x-ot-trace-id"), firstRequest.headers.get("x-ot-trace-id"))
    assert.equal(next.headers.get("x-ot-session-id"), firstRequest.headers.get("x-ot-session-id"))
    assert.equal(JSON.parse(next.body).user_prompt, "next real task")
    verify(firstRequest); verify(next)
  })

  test(`${clientType}: body fallback re-signs bytes without advancing the turn`, async () => {
    const sent = []
    const plugin = await CodeArtsAuthPlugin({}, { clientType, fetch: async (_url, init) => {
      sent.push({ ...init, headers: new Headers(init.headers), body: Buffer.from(init.body) })
      if (sent.length === 1) return new Response("thinking parameter rejected", { status: 400 })
      if (sent.length === 2) return new Response("tool_stream parameter rejected", { status: 400 })
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
    } })
    const loaded = await plugin.auth.loader(async () => auth)
    await (await loaded.fetch(url, { method: "POST", body: JSON.stringify({ model: "glm-5.3", messages: first, stream: true,
      tools: [{ type: "function", function: { name: "read_file" } }],
    }) })).text()
    assert.equal(sent.length, 3)
    assert.equal(new Set(sent.map((r) => r.headers.get("user-msg-id"))).size, 1)
    assert.equal(new Set(sent.map((r) => r.headers.get("x-ot-trace-id"))).size, 1)
    assert.equal(new Set(sent.map((r) => r.headers.get("authorization"))).size, 3)
    sent.forEach(verify)
  })
}

test("provider config can select IDE, invalid profile fails locally", async () => {
  const h = await harness(undefined, {}, { options: { clientType: "ide" } })
  assert.equal((await h.send(first)).headers.get("x-ot-client-type"), "IDE")
  await assert.rejects(CodeArtsAuthPlugin({}, { clientType: "unknown" }), /clientType/)
})

test("non-chat requests retain the existing unsigned User-Agent fallback", async () => {
  let sent
  const plugin = await CodeArtsAuthPlugin({}, { fetch: async (_url, init) => {
    sent = { ...init, headers: new Headers(init.headers), body: Buffer.from(init.body ?? []) }
    return new Response("{}", { headers: { "content-type": "application/json" } })
  } })
  const loaded = await plugin.auth.loader(async () => auth)
  await (await loaded.fetch(url, { method: "GET", headers: { "user-agent": "caller-agent" } })).text()
  const { headers, names } = verify(sent)
  assert.equal(headers.get("user-agent"), CLIENT_PROFILES.cli["user-agent"])
  assert.equal(names.includes("user-agent"), false)
  assert.equal(names.includes("x-security-token"), true)
  assert.equal(headers.has("user-msg-id"), false)
})

test("invalid plugin and provider profile options fail before auth reads or fetches", async () => {
  let reads = 0, fetches = 0
  const fetch = async () => { fetches++; throw new Error("unexpected upstream request") }
  const invalid = [
    { clientType: "unknown" }, { clientType: ["cli"] },
    { language: " " }, { language: 123 }, { language: "zh-cn\r\nx-other: injected" },
    { clientIp: "" }, { clientIp: {} },
  ]
  const plugin = await CodeArtsAuthPlugin({}, { fetch })
  for (const options of invalid) {
    await assert.rejects(CodeArtsAuthPlugin({}, { fetch, ...options }), TypeError)
    await assert.rejects(plugin.auth.loader(async () => { reads++; return auth }, { options }), TypeError)
  }
  assert.equal(reads, 0)
  assert.equal(fetches, 0)
})

test("provider profile overrides plugin defaults and custom identity values are signed", async () => {
  const h = await harness("ide", { language: "zh-cn", clientIp: "127.0.0.1" }, {
    options: { clientType: "cli", language: "en-us", clientIp: "192.0.2.10" },
  })
  const request = await h.send(first)
  const { headers, names } = verify(request)
  assert.equal(headers.get("x-ot-client-type"), "CLI")
  assert.equal(headers.get("x-language"), "en-us")
  assert.equal(headers.get("client-ip"), "192.0.2.10")
  assert.ok(names.includes("x-language") && names.includes("client-ip"))
  const defaults = await harness()
  assert.equal((await defaults.send(first)).headers.get("x-ot-client-type"), "CLI")
})

test("CLI signs optional identity fields supplied by the host", async () => {
  const h = await harness("cli")
  const identity = { "ide-name": "Host", "ide-version": "1.0", "plugin-name": "host_plugin", "plugin-version": "2.0" }
  const request = await h.send(first, { ...identity, "user-agent": "caller-agent" })
  const { names, headers } = verify(request)
  for (const [name, value] of Object.entries(identity)) {
    assert.equal(headers.get(name), value)
    assert.ok(names.includes(name))
  }
  assert.equal(headers.get("user-agent"), CLIENT_PROFILES.cli["user-agent"])
})

test("default catalog has exactly nine routes, rates, reasoning levels and limits", async () => {
  const h = await harness()
  const config = {}; await h.plugin.config(config)
  const models = config.provider.codearts.models
  assert.deepEqual(Object.keys(models), x.CATALOG.map((m) => m.id))
  assert.equal(Object.keys(models).length, 9)
  for (const row of x.CATALOG) {
    const model = models[row.id]
    assert.equal(model.name, row.name)
    assert.equal(model.rate, row.rate)
    assert.ok(Number.isFinite(model.rate) && model.rate > 0)
    assert.ok(Number.isSafeInteger(model.limit.context) && model.limit.context > 0)
    assert.equal(model.limit.output, row.output ?? 65536)
    assert.equal(model.reasoning, Object.keys(model.variants).length > 0)
  }
  assert.deepEqual(x.CATALOG.map((m) => m.rate), [0.18, 1.63, 2.38, 0.08, 0.79, 0.7, 0.7, 0.18, 0.07])
  assert.deepEqual(Object.keys(models["glm-5.3-flash"].variants), ["none", "low", "high", "max"])
  assert.equal("none" in models["kimi-k3"].variants, false)
  assert.equal(models["openpangu-2.1-pro"].reasoning, false)
  assert.equal(models["openpangu-2.1-pro"].limit.output, 65535)
  assert.equal(models["GLM-5.2"].limit.context, 202752)
  for (const row of x.CATALOG) {
    const result = x.prepareChatBody({ model: row.id, messages: first, max_tokens: 999999, max_completion_tokens: 999999 })
    assert.equal(result.body.max_tokens, row.output ?? 65536)
    assert.equal(result.body.max_completion_tokens, row.output ?? 65536)
  }
  for (const id of ["kimi-k3", "kimi-k3.1-pro", "openpangu-2.1-pro"]) {
    const result = x.prepareChatBody({ model: id, messages: first, reasoning_effort: "none" })
    assert.equal(result.body.reasoning_effort, undefined)
    assert.equal(result.body.thinking, undefined)
  }
  const request = await h.send(first, undefined, { model: "codearts/智速模式" })
  assert.equal(JSON.parse(request.body).model, "speed")
  assert.equal(request.headers.get("model-name"), encodeURIComponent("智速模式"))
  verify(request)
})

test("empty STS is omitted, mixed-case headers normalize before signing", async () => {
  const signed = await x.signRequestHuawei("AK", "SK", "", "POST", url, Buffer.from("{}"), { "X-Language": " zh-cn ", "X-Empty": "" }, "20261206T000000Z")
  assert.equal(signed.has("x-security-token"), false)
  assert.equal(signed.has("x-empty"), false)
  assert.equal(signed.get("x-language"), "zh-cn")
  assert.match(signed.get("Authorization"), /;x-language;/)
})
