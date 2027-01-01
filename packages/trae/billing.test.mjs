// The settled charge of a turn is the only place Trae names what it actually
// spent, and the commercial record also names the cache the stream leaves at
// 0. That record is the conversation's (plugins#58), so a turn is read as its
// share of it: the record now, less the record last read for the conversation.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin, TraeGlobalAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, json, signedIn, sse } from "./fake.mjs"

let f
afterEach(() => f?.close())

// ask sends a chat as magpie's host does, with the conversation magpie names
// it by (a session header), and answers its response.
async function ask(chat, { session = "ses_billing", magpie } = {}) {
  const hooks = await TraeCNAuthPlugin({ client: {}, magpie })
  const out = { headers: {} }
  await hooks["chat.headers"]({ sessionID: session, model: { providerID: "trae-cn", id: "glm-5" }, provider: { info: { id: "trae-cn" } } }, out)
  const opts = await hooks.auth.loader(async () => signedIn())
  return opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", headers: new Headers(out.headers), body: JSON.stringify(chat) })
}

// a token_usage that names a cache of 0, as Trae sends while billing at its
// cache price: the plugin marks it unknown until the commercial record says
// what the cache really read
const ZERO_CACHE = { prompt_tokens: 12000, completion_tokens: 300, total_tokens: 12300, cache_read_input_tokens: 0 }

// the record a conversation of n settled turns has: Trae's own credits for
// them (credits_by_source, a string, where credits_float rounds a small
// charge to 0), its cache and token totals
const record = (n, read = 4096) => ({
  user_usage_group_by_session: {
    credits_float: 0,
    credits_by_source: { trae: (0.12 * n).toFixed(5) },
    extra_info: { cache_read_token: read * n, input_token: 12000 * n, output_token: 300 * n },
    usage_group_details: [{ group_key: "default", credits_by_source: { trae: (0.12 * n).toFixed(5) } }],
  },
})

// serve answers n turns of one conversation with a cut-free reply, and the
// record those turns come to
let seq = 0
function serve({ stream = false, cache = 0, read, session = "ses_" + ++seq } = {}) {
  f = fakeTrae()
  const turns = new Map()
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => {
    const id = r.json.session_id
    turns.set(id, (turns.get(id) ?? 0) + 1)
    return sse([["output", { response: "ok" }], ["token_usage", { ...ZERO_CACHE, ...(cache ? { cache_read_input_tokens: cache } : {}) }], ["done", { finish_reason: "stop" }]])
  })
  f.route("POST /api/v1/commercial/get_session_usage", (r) => {
    expect(r.headers.get("authorization")).toBe("Cloud-IDE-JWT jwt-1")
    return json(record(turns.get(r.json.session_id) ?? 1, read))
  })
  return { stream, session, turn: () => ask({ model: "glm-5", stream, messages: [{ role: "user", content: "hi" }] }, { session }) }
}

const usageOf = async (res) => {
  const body = await res.text()
  if (!body.includes("data: {")) return JSON.parse(body).usage
  return body.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6))).filter((x) => x.usage).at(-1)?.usage
}

for (const stream of [false, true]) {
  test(`a turn reports its own share of the conversation's record (${stream ? "streamed" : "one body"})`, async () => {
    const s = serve({ stream })
    // the conversation's first turn: a record holding just this turn's own
    // prompt and reply is its charge, and is reported as it is
    const first = await usageOf(await s.turn())
    expect(first.credit).toBe(0.12)
    expect(first.prompt_tokens_details.cached_tokens).toBe(4096)
    expect(first.magpie_cache_unknown).toBeUndefined()
    // its second turn: the record now less the reading above
    const usage = await usageOf(await s.turn())
    expect(usage.credit).toBe(0.12)
    expect(usage.prompt_tokens_details.cached_tokens).toBe(4096)
    expect(usage.magpie_cache_unknown).toBeUndefined()
  })
}

// Trae CN since 12-28: every settled turn counts 0 read, and is charged the
// cache price (plugins#3102: 536 of 540 turns of a day, all with credits)
for (const stream of [false, true]) {
  test(`a record that counts 0 read is charged, and its cache unknown (${stream ? "streamed" : "one body"})`, async () => {
    const s = serve({ stream, read: 0 })
    for (const turn of [1, 2]) {
      const usage = await usageOf(await s.turn())
      expect([turn, usage.credit]).toEqual([turn, 0.12])
      expect(usage.prompt_tokens_details?.cached_tokens).toBeUndefined()
      expect(usage.magpie_cache_unknown).toBe(true)
    }
  })
}

// Opt-in estimate: when Trae settles cache_read_token 0, invert its credits
// with the model's consumption rate, and mark the reading as estimated.
test("the opt-in cache_estimate option fills the cache read from credits and marks it estimated", async () => {
  f = fakeTrae()
  const model = {
    config_name: "estimate-probe", usage: "chat_completion",
    display_config: { display_name: "Estimate Probe" },
    display_contact_config: JSON.stringify({ consumption_rate: { enable: true, data: { rate: 0.06 } } }),
    context_window_tokens: { dev: 200000 },
    model_detail_list: [{ model_name: "estimate-probe__dev", max_tokens: 32000 }],
  }
  f.route("POST /api/ide/v1/batch_get_detail_param", () => json({ function_configs: [{ function: "solo_agent", config_info_list: [model] }] }))
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]]))
  f.route("POST /api/v1/commercial/get_session_usage", () => json(record(1, 0)))
  const res = await ask({ model: "estimate-probe", messages: [{ role: "user", content: "hi" }] }, { magpie: { option: (_p, key) => (key === "cache_estimate" ? true : undefined) } })
  const usage = await usageOf(res)
  expect(usage.credit).toBe(0.12)
  expect(usage.prompt_tokens_details).toEqual({ cached_tokens: 10570 })
  expect(usage.magpie_cache_unknown).toBeUndefined()
  expect(usage.magpie_cache_estimated).toBe(true)
})

test("a cache the stream named is not overwritten by the commercial record", async () => {
  const s = serve({ cache: 8192 })
  await s.turn()
  const usage = await usageOf(await s.turn())
  expect(usage.cache_read_input_tokens).toBe(8192)
  expect(usage.credit).toBe(0.12)
  // the record's count must not be written beside it: one cache read, not two
  expect(usage.prompt_tokens_details?.cached_tokens).toBeUndefined()
})

test("a commercial record that cannot be read leaves the answer alone", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]]))
  f.route("POST /api/v1/commercial/get_session_usage", () => json({ code: 40001, message: "invalid session" }))
  const usage = await usageOf(await ask({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }))
  expect(usage.credit).toBeUndefined()
  expect(usage.credits).toBeUndefined()
  expect(usage.magpie_cache_unknown).toBe(true)
})

test("a record that never answers does not hold the answer's end", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]]))
  // one that never answers: each read has a timeout of its own, and a
  // stream's end waits for them no longer than its wait
  f.route("POST /api/v1/commercial/get_session_usage", () => new Promise(() => {}))
  const at = Date.now()
  const usage = await usageOf(await ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }))
  const took = Date.now() - at
  expect(usage.credit).toBeUndefined()
  expect(usage.magpie_cache_unknown).toBe(true)
  expect(took).toBeLessThan(_internal.BILLING_WAIT.stream + 1500)
}, 15000)

// A record that lands on the second read after the answer (about 150 ms,
// well inside a stream's wait). Until it moves past the last reading it
// holds the earlier turns only: accepting it as this turn's would report
// before - before = 0, a 0% cache hit and no credits, the next turn taking
// both. So a reading that hasn't moved is one still being written.
test("a record that hasn't moved yet is not this turn's 0", async () => {
  f = fakeTrae()
  let turns = 0
  let asks = 0
  let settled = 0
  f.route("POST /api/agent/v3/llm_utils_chat", () => {
    turns++
    asks = 0
    return sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]])
  })
  f.route("POST /api/v1/commercial/get_session_usage", () => {
    asks++
    if (asks >= 2) settled = turns
    return json(record(settled))
  })
  const session = "ses_late"
  const turn = () => ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }, { session })
  // the first turn's own charge lands on the second read: it is reported as
  // it is once the record holds it
  const first = await usageOf(await turn())
  expect(first.credit).toBe(0.12)
  expect(first.magpie_cache_unknown).toBeUndefined()
  // its second turn: the record moved, so its share is the one turn's
  const second = await usageOf(await turn())
  expect(second.credit).toBe(0.12)
  expect(second.prompt_tokens_details.cached_tokens).toBe(4096)
  expect(second.magpie_cache_unknown).toBeUndefined()
})

// A caller that names no conversation gives each request a session of its
// own (chatBody's random one), so every turn is the first of its record. The
// record then holds just that turn, and reporting it is right: taking it for
// a baseline only would leave every such turn with no cache and no credits.
test("a turn whose session is its own still reports its charge", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]]))
  f.route("POST /api/v1/commercial/get_session_usage", () => json(record(1)))
  const one = await usageOf(await ask({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }, { session: "ses_turn_a" }))
  const two = await usageOf(await ask({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }, { session: "ses_turn_b" }))
  for (const usage of [one, two]) {
    expect(usage.credit).toBe(0.12)
    expect(usage.prompt_tokens_details.cached_tokens).toBe(4096)
    expect(usage.magpie_cache_unknown).toBeUndefined()
  }
})

// The other side of it: a conversation this plugin has not read yet (a plugin
// restarted mid-conversation) has a record holding several turns already, and
// must not be reported as this turn's charge.
test("a conversation this plugin hasn't read is a baseline, not this turn's", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]]))
  // five turns of it: its prompt is far more than this turn's own
  f.route("POST /api/v1/commercial/get_session_usage", () => json(record(5)))
  const usage = await usageOf(await ask({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }, { session: "ses_seen" }))
  expect(usage.credit).toBeUndefined()
  expect(usage.magpie_cache_unknown).toBe(true)
})

// The realm's own billing host: Trae CN has one, Trae Global has not been
// measured (api5-normal.trae.ai does not resolve), so a Global turn must not
// ask for a settlement at all.
test("a Trae Global turn reads no settlement: that realm has no billing host", async () => {
  f = fakeTrae("trae-global")
  f.route("POST /api/ide/v1/batch_get_detail_param", () => json({ function_configs: [{ function: "chat_v3", config_info_list: [{ config_name: "kimi-k2.5", usage: "chat_completion", is_preset: true }] }] }))
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]]))
  const hooks = await TraeGlobalAuthPlugin({ client: {} })
  await hooks.provider.models({ models: {} }, { auth: signedIn() })
  const opts = await hooks.auth.loader(async () => signedIn())
  const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "kimi-k2.5", stream: true, messages: [{ role: "user", content: "hi" }] }) })
  expect(res.status).toBe(200)
  await res.text()
  expect(f.seen.filter((r) => r.path === "/api/v1/commercial/get_session_usage").length).toBe(0)
})

// The second turn's charge lands only after that turn's wait is over (the
// fifth read of the test): the turn reports nothing - no credit, no
// cached_tokens, magpie_cache_unknown kept - rather than a false 0, and the
// third turn's share then covers both turns.
test("a record that lands after the wait is not reported as this turn's 0", async () => {
  f = fakeTrae()
  let turns = 0
  let reads = 0
  f.route("POST /api/agent/v3/llm_utils_chat", () => {
    turns++
    return sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]])
  })
  f.route("POST /api/v1/commercial/get_session_usage", () => {
    reads++
    // turn 1's charge is in the record by its own read; turn 2's never lands
    // during turn 2's wait, and turn 3's read sees all three turns
    return json(record(turns === 2 ? 1 : turns))
  })
  const session = "ses_late2"
  const turn = () => ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }, { session })
  const first = await usageOf(await turn())
  expect(first.credit).toBe(0.12) // its own charge, from its own record
  const second = await usageOf(await turn())
  expect(second.credit).toBeUndefined()
  expect(second.magpie_cache_unknown).toBe(true)
  const third = await usageOf(await turn())
  expect(third.credit).toBe(0.24) // both turns now that the record has moved
  expect(third.prompt_tokens_details.cached_tokens).toBe(8192)
  expect(third.magpie_cache_unknown).toBeUndefined()
})

// Its books going back is another record (a new period, a reset): the turn
// takes it as the baseline and reports nothing of it.
test("a record that went back is a new baseline, not this turn's charge", async () => {
  f = fakeTrae()
  let reads = 0
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]]))
  f.route("POST /api/v1/commercial/get_session_usage", () => {
    reads++
    const settled = reads <= 1 ? 5 : reads <= 3 ? 1 : 2
    return json(record(settled))
  })
  const session = "ses_back"
  const turn = () => ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }, { session })
  // five turns of the conversation, none of them this plugin's: a baseline
  const first = await usageOf(await turn())
  expect(first.credit).toBeUndefined()
  // the record went back to one turn: another record, reported as nothing
  const second = await usageOf(await turn())
  expect(second.credit).toBeUndefined()
  expect(second.magpie_cache_unknown).toBe(true)
  // and from that baseline the next turn's share is a turn's
  const third = await usageOf(await turn())
  expect(third.credit).toBe(0.12)
})

// Two accounts of one conversation are two conversations to Trae (#58), and
// each keeps its own last reading: one account's record must not be taken as
// the other's baseline.
test("two accounts of one session keep their own readings", async () => {
  f = fakeTrae()
  const calls = new Map()
  f.route("POST /api/v1/commercial/get_session_usage", (r) => {
    const token = String(r.headers.get("authorization") ?? "").replace("Cloud-IDE-JWT ", "")
    const n = (calls.get(token) ?? 0) + 1
    calls.set(token, n)
    return json(record(token === "jwt-a" ? n : 5))
  })
  const site = _internal.SITES["trae-cn"]
  const a = { token: "jwt-a", uid: "u-a" }
  const b = { token: "jwt-b", uid: "u-b" }
  const session = "ses_accounts"
  // a's first read is its own record: this plugin has no baseline, so it is one
  expect(await _internal.turnBilling(a, site, session, { wait: 400 })).toBeNull()
  // b's first read: b has no baseline of its own, and a's is not it
  expect(await _internal.turnBilling(b, site, session, { wait: 400 })).toBeNull()
  // a's next turn, from its own baseline
  const share = await _internal.turnBilling(a, site, session, { wait: 400 })
  expect(share.credits).toBe(0.12)
  expect(share.cacheRead).toBe(4096)
})

// A record Trae refuses (a 4xx, or a code in the envelope) will not settle
// during the turn: it is asked for once, not retried.
test("a record Trae refuses is asked for once", async () => {
  f = fakeTrae()
  let reads = 0
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]]))
  f.route("POST /api/v1/commercial/get_session_usage", () => {
    reads++
    return json({ code: 40001, message: "invalid session" })
  })
  const usage = await usageOf(await ask({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }, { session: "ses_refused" }))
  expect(reads).toBe(1)
  expect(usage.credit).toBeUndefined()
  expect(usage.magpie_cache_unknown).toBe(true)
})

// plugins#2565: a commercial record that settles >1 s after the answer ends
// (4th read, ~1 s in) still backfills on both stream and body paths.
for (const stream of [false, true]) {
  test(`a record settling past 1 s still backfills (${stream ? "streamed" : "one body"})`, async () => {
    f = fakeTrae()
    let turns = 0
    let asks = 0
    f.route("POST /api/agent/v3/llm_utils_chat", () => {
      turns++
      asks = 0
      return sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]])
    })
    f.route("POST /api/v1/commercial/get_session_usage", () => {
      asks++
      // turn 1 settles at once; turn 2 settles on its 4th read (~1000 ms in)
      const settled = turns === 1 ? 1 : asks >= 4 ? 2 : 1
      return json(record(settled))
    })
    const session = `ses_slow_${stream}`
    const turn = () => ask({ model: "glm-5", stream, messages: [{ role: "user", content: "hi" }] }, { session })
    const first = await usageOf(await turn())
    expect(first.credit).toBe(0.12)
    const second = await usageOf(await turn())
    expect(second.credit).toBe(0.12)
    expect(second.prompt_tokens_details.cached_tokens).toBe(4096)
    expect(second.magpie_cache_unknown).toBeUndefined()
  })
}

// plugins#2565: input_token can grow before cache_read_token and credits land.
// A half-settled record must not advance the baseline or report cached_tokens=0;
// once settled on a later poll (or on the next turn) the real cache is reported.
test("a half-settled record (input grew, cache/credits unchanged) does not dirty the baseline", async () => {
  f = fakeTrae()
  let turns = 0
  let asks = 0
  f.route("POST /api/agent/v3/llm_utils_chat", () => {
    turns++
    asks = 0
    return sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]])
  })
  f.route("POST /api/v1/commercial/get_session_usage", () => {
    asks++
    if (turns === 1) return json(record(1))
    if (turns === 2) {
      // input/output grew, but cache_read_token and credits are still at turn 1
      return json({
        user_usage_group_by_session: {
          credits_float: 0,
          credits_by_source: { trae: "0.12000" },
          extra_info: { cache_read_token: 4096, input_token: 24000, output_token: 600 },
        },
      })
    }
    return json(record(3))
  })
  const session = "ses_half_settled"
  const turn = () => ask({ model: "glm-5", stream: false, messages: [{ role: "user", content: "hi" }] }, { session })
  const first = await usageOf(await turn())
  expect(first.credit).toBe(0.12)
  expect(first.prompt_tokens_details.cached_tokens).toBe(4096)
  // turn 2 timed out while half-settled: stays unknown, never false cached_tokens=0
  const second = await usageOf(await turn())
  expect(second.credit).toBeUndefined()
  expect(second.prompt_tokens_details?.cached_tokens).toBeUndefined()
  expect(second.magpie_cache_unknown).toBe(true)
  // turn 3 settles: baseline stayed at turn 1 so both turns' cache & credits come through
  const third = await usageOf(await turn())
  expect(third.credit).toBe(0.24)
  expect(third.prompt_tokens_details.cached_tokens).toBe(8192)
  expect(third.magpie_cache_unknown).toBeUndefined()
})

// plugins#2565: a half-settled first turn (input present, cache and credits 0)
// keeps polling until cache/credits land instead of freezing a false 0.
test("a half-settled first turn waits for cache or credits before accepting", async () => {
  f = fakeTrae()
  let asks = 0
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]]))
  f.route("POST /api/v1/commercial/get_session_usage", () => {
    asks++
    if (asks === 1) {
      return json({
        user_usage_group_by_session: {
          credits_float: 0,
          extra_info: { cache_read_token: 0, input_token: 12000, output_token: 300 },
        },
      })
    }
    return json(record(1))
  })
  const first = await usageOf(await ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }, { session: "ses_half_first" }))
  expect(asks).toBe(2)
  expect(first.credit).toBe(0.12)
  expect(first.prompt_tokens_details.cached_tokens).toBe(4096)
  expect(first.magpie_cache_unknown).toBeUndefined()
})

// plugins#2565: when multiple unsettled turns pile up in the session record,
// clamp the carried cached_tokens share to this turn's prompt_tokens while
// keeping the settled credits intact.
test("a multi-turn cache pile-up is clamped to this turn's prompt_tokens", async () => {
  f = fakeTrae()
  let turns = 0
  const SMALL = { prompt_tokens: 6299, completion_tokens: 100, total_tokens: 6399, cache_read_input_tokens: 0 }
  f.route("POST /api/agent/v3/llm_utils_chat", () => {
    turns++
    return sse([["output", { response: "ok" }], ["token_usage", SMALL], ["done", { finish_reason: "stop" }]])
  })
  f.route("POST /api/v1/commercial/get_session_usage", () => {
    if (turns === 1) {
      return json({
        user_usage_group_by_session: {
          credits_by_source: { trae: "0.10000" },
          extra_info: { cache_read_token: 4000, input_token: 6299, output_token: 100 },
        },
      })
    }
    // 4 turns of cache landed at once (+25136 cache on a 6299-token prompt)
    return json({
      user_usage_group_by_session: {
        credits_by_source: { trae: "0.50000" },
        extra_info: { cache_read_token: 4000 + 25136, input_token: 6299 * 5, output_token: 500 },
      },
    })
  })
  const session = "ses_clamp"
  const turn = () => ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }, { session })
  const first = await usageOf(await turn())
  expect(first.prompt_tokens_details.cached_tokens).toBe(4000)
  const second = await usageOf(await turn())
  expect(second.credit).toBe(0.4)
  expect(second.prompt_tokens_details.cached_tokens).toBe(6299)
  expect(second.magpie_cache_unknown).toBeUndefined()
})

// plugins#2565: while a stream waits for commercial billing settlement, keep
// the SSE connection alive with : keepalive comments at tune.keepEvery.
test("a stream emits keepalive comments while waiting for billing settlement", async () => {
  const was = _internal.tune.keepEvery
  _internal.tune.keepEvery = 60
  try {
    f = fakeTrae()
    let asks = 0
    f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["token_usage", ZERO_CACHE], ["done", { finish_reason: "stop" }]]))
    f.route("POST /api/v1/commercial/get_session_usage", () => {
      asks++
      return json(asks >= 3 ? record(1) : { user_usage_group_by_session: {} })
    })
    const res = await ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }, { session: "ses_keepalive" })
    const raw = await res.text()
    expect(raw).toContain(": keepalive\n\n")
    const usage = raw.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6))).filter((x) => x.usage).at(-1)?.usage
    expect(usage.credit).toBe(0.12)
    expect(usage.prompt_tokens_details.cached_tokens).toBe(4096)
  } finally {
    _internal.tune.keepEvery = was
  }
})

// plugins#2565, after 0.2.75: what the wait still missed. These call
// turnBilling as a turn of one account would, against the fake record.
const site = () => _internal.SITES["trae-cn"]
let acct = 0
const account = () => ({ token: "jwt-1", uid: "u-gap-" + ++acct })
const halfFirst = { user_usage_group_by_session: { credits_float: 0, extra_info: { cache_read_token: 0, input_token: 12000, output_token: 300 } } }

// The list of pauses ended the reads at about 2.7 s of any wait, however long:
// the last pause repeats now, so a record settling at 2.8 s is read.
test("the reads go on to the end of the wait, past the list of pauses", async () => {
  const a = account()
  let from = 0
  f = fakeTrae()
  f.route("POST /api/v1/commercial/get_session_usage", () => json(record(from && Date.now() - from >= 2800 ? 2 : 1)))
  await _internal.turnBilling(a, site(), "ses_gap_long", { usage: ZERO_CACHE, wait: 400 })
  from = Date.now()
  const share = await _internal.turnBilling(a, site(), "ses_gap_long", { usage: ZERO_CACHE, wait: 4500 })
  expect(share?.cacheRead).toBe(4096)
  expect(share?.credits).toBeCloseTo(0.12, 6)
}, 15000)

// With real read times the pauses add up past the wait and the last read was
// asked at about 2.2 s of 3: the last read is kept for the wait's end now.
test("with slow reads the last one is still asked near the end of the wait", async () => {
  const a = account()
  let from = 0
  f = fakeTrae()
  f.route("POST /api/v1/commercial/get_session_usage", async () => {
    await new Promise((r) => setTimeout(r, 100))
    return json(record(from && Date.now() - from >= 2500 ? 2 : 1))
  })
  await _internal.turnBilling(a, site(), "ses_gap_slow", { usage: ZERO_CACHE, wait: 400 })
  from = Date.now()
  const share = await _internal.turnBilling(a, site(), "ses_gap_slow", { usage: ZERO_CACHE })
  expect(share?.cacheRead).toBe(4096)
  expect(share?.credits).toBeCloseTo(0.12, 6)
}, 15000)

// One read that timed out ended the turn's reads: a single slow answer is not
// a record that won't settle, and the next read, inside the wait, gets it.
test("a read that timed out is asked again within the wait", async () => {
  const a = account()
  let reads = 0
  f = fakeTrae()
  f.route("POST /api/v1/commercial/get_session_usage", () => {
    reads++
    if (reads === 2) return new Promise(() => {}) // this turn's first read hangs
    return json(record(reads === 1 ? 1 : 2))
  })
  await _internal.turnBilling(a, site(), "ses_gap_hang", { usage: ZERO_CACHE, wait: 400 })
  const share = await _internal.turnBilling(a, site(), "ses_gap_hang", { usage: ZERO_CACHE })
  expect(reads).toBeGreaterThanOrEqual(3)
  expect(share?.cacheRead).toBe(4096)
  expect(share?.credits).toBeCloseTo(0.12, 6)
}, 15000)

// A first turn whose record is still half-written when the wait is over
// reports nothing, and is the baseline: the next turn's share is taken from
// it, its own and what was still to come of the first one.
test("a first turn still half-written at the wait's end is the baseline", async () => {
  const a = account()
  const reads = [halfFirst]
  f = fakeTrae()
  f.route("POST /api/v1/commercial/get_session_usage", () => json(reads.at(-1)))
  expect(await _internal.turnBilling(a, site(), "ses_gap_first", { usage: ZERO_CACHE, wait: 400 })).toBeNull()
  reads.push(record(2))
  const second = await _internal.turnBilling(a, site(), "ses_gap_first", { usage: ZERO_CACHE, wait: 400 })
  expect(second?.cacheRead).toBe(8192)
  expect(second?.credits).toBeCloseTo(0.24, 6)
})

// The quiet was checked once a keepEvery, from the stream's start, so a
// comment came up to two keepEvery after the finish, and a 3 s billing wait
// could have none. It is checked a few times a keepEvery now. The finish
// comes 0.3 s into the stream and the usage frame about 2.7 s after it: the
// old check's first comment was at 3.6 s into the stream, after the usage
// frame; the new one is by 2.25 s after the finish.
test("a stream waiting on billing has a keepalive soon after keepEvery of quiet", async () => {
  const was = _internal.tune.keepEvery
  _internal.tune.keepEvery = 1800
  try {
    f = fakeTrae()
    const ev = (e, d) => new TextEncoder().encode(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`)
    f.route("POST /api/agent/v3/llm_utils_chat", () => new Response(new ReadableStream({
      start(c) {
        c.enqueue(ev("output", { response: "ok" }))
        setTimeout(() => {
          c.enqueue(ev("token_usage", ZERO_CACHE))
          c.enqueue(ev("done", { finish_reason: "stop" }))
          c.close()
        }, 300)
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } }))
    let from = 0
    // settled 2 s after the first read: the usage frame goes about 2.7 s
    // after the finish
    f.route("POST /api/v1/commercial/get_session_usage", () => {
      from ||= Date.now()
      return json(Date.now() - from >= 2000 ? record(1) : { user_usage_group_by_session: {} })
    })
    const raw = await (await ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }, { session: "ses_gap_keep" })).text()
    const finish = raw.indexOf('"finish_reason":"stop"')
    const kept = raw.indexOf(": keepalive\n\n", finish)
    expect(finish).toBeGreaterThan(0)
    expect(kept).toBeGreaterThan(finish)
    expect(raw.indexOf('"usage":', kept)).toBeGreaterThan(kept)
    expect((await usageOf(new Response(raw))).credit).toBe(0.12)
  } finally {
    _internal.tune.keepEvery = was
  }
}, 15000)

test("continued v5 turns share one user_message_id record and report each step's delta", async () => {
  f = fakeTrae()
  const billSessions = []
  const totals = [0.05, 0.11, 0.15]
  f.route("POST /api/agent/v5/generate", (r) => {
    const n = f.seen.filter((x) => x.path === "/api/agent/v5/generate").length
    return sse([
      ["context_config", { context_id: "ctx_v5_track" }],
      ["history", { history: { history_id: "hist_track_" + n } }],
      ["output_text_delta", { delta: "OK" }],
      ["token_usage", { prompt_tokens: 3000, completion_tokens: 20, total_tokens: 3020, cache_read_input_tokens: 0 }],
      ["request_completion", { status: "completed", finish_reason: "stop" }],
    ])
  })
  f.route("POST /api/v1/commercial/get_session_usage", (r) => {
    billSessions.push(r.json.session_id)
    const n = Math.min(billSessions.length, totals.length)
    const c = totals[n - 1].toFixed(5)
    return json({
      user_usage_group_by_session: {
        credits_float: totals[n - 1],
        credits_by_source: { trae: c },
        // v5 commercial input_token is well above stream prompt_tokens, so ownCharge() is false
        extra_info: { cache_read_token: 0, input_token: 9999 * n, output_token: 40 },
        usage_group_details: [{ group_key: "default", credits_by_source: { trae: c } }],
      },
    })
  })
  const u1 = { role: "user", content: "remember ZEBRA-9" }
  const conversations = [
    [u1],
    [u1, { role: "assistant", content: "OK" }, { role: "user", content: "next question 1" }],
    [u1, { role: "assistant", content: "OK" }, { role: "user", content: "next question 1" }, { role: "assistant", content: "OK" }, { role: "user", content: "next question 2" }],
  ]
  const credits = []
  for (const messages of conversations) {
    const usage = await usageOf(await ask({ model: "glm-5.3-flash", messages }, { session: "ses_v5_track_delta" }))
    credits.push(usage.credit)
  }
  // all three were continuations on one v5 user_message_id: one commercial record
  expect(billSessions.length).toBe(3)
  expect(new Set(billSessions).size).toBe(1)
  expect(credits[0]).toBeCloseTo(0.05, 6)
  expect(credits[1]).toBeCloseTo(0.06, 6)
  expect(credits[2]).toBeCloseTo(0.04, 6)
  expect(credits.reduce((a, b) => a + b, 0)).toBeCloseTo(0.15, 6)
})

test("a continuation Trae turns away is billed as the whole request asked in its place", async () => {
  f = fakeTrae()
  let asked = 0
  const billed = []
  f.route("POST /api/agent/v5/generate", () => {
    asked++
    // the first turn's context is gone when the second asks to go on from it
    if (asked === 2) return json({ code: 4000, message: "context not found" }, 400)
    return sse([
      ["context_config", { context_id: "ctx_gone_" + asked }],
      ["history", { history: { history_id: "hist_gone_" + asked } }],
      ["output_text_delta", { delta: "OK" }],
      ["token_usage", { prompt_tokens: 3000, completion_tokens: 20, total_tokens: 3020, cache_read_input_tokens: 0 }],
      ["request_completion", { status: "completed", finish_reason: "stop" }],
    ])
  })
  f.route("POST /api/v1/commercial/get_session_usage", (r) => {
    billed.push(r.json.session_id)
    // the first request's record keeps its 0.05; the one asked whole has its own
    const c = r.json.session_id === billed[0] ? 0.05 : 0.07
    return json({
      user_usage_group_by_session: {
        credits_float: c,
        credits_by_source: { trae: c.toFixed(5) },
        extra_info: { cache_read_token: 0, input_token: 9999, output_token: 40 },
        usage_group_details: [{ group_key: "default", credits_by_source: { trae: c.toFixed(5) } }],
      },
    })
  })
  const u1 = { role: "user", content: "remember ZEBRA-9" }
  const credits = []
  for (const messages of [[u1], [u1, { role: "assistant", content: "OK" }, { role: "user", content: "next question" }]]) {
    const usage = await usageOf(await ask({ model: "glm-5.3-flash", messages }, { session: "ses_v5_turned_away" }))
    credits.push(usage.credit)
  }
  // the first turn, the continuation turned away, the whole request
  expect(asked).toBe(3)
  expect(billed.length).toBe(2)
  expect(billed[1]).not.toBe(billed[0])
  expect(credits[0]).toBeCloseTo(0.05, 6)
  expect(credits[1]).toBeCloseTo(0.07, 6)
})
