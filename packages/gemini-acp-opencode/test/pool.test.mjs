import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { OpencodeAcpBridgePlugin, resetBridgeStateForTests } from "../index.mjs"
import { newProfile } from "../lib/accounts.mjs"
import { activeSessions, standbyPool, workerPool } from "../lib/acp-session.mjs"
import { getHttpMcpStats } from "../lib/mcp-http.mjs"
import { resetSessionLedgerForTests } from "../lib/session-ledger.mjs"
import { TurnQueue } from "../lib/turn-queue.mjs"
import { MOCK_ACP_PATH, readJsonl, waitFor, withEnv, withTempDir } from "./helpers/test-utils.mjs"

const limits = {
  OPENCODE_ACP_MAX_PROCS: 1,
  OPENCODE_ACP_MAX_TOTAL_PROCS: 2,
  OPENCODE_ACP_MAX_QUEUE: 4,
  OPENCODE_ACP_MAX_TOTAL_QUEUE: 8,
  OPENCODE_ACP_QUEUE_TIMEOUT_MS: 5_000,
}

test("admits in FIFO order, skipping saturated accounts and reserving grants before wakeup", () =>
  withEnv(limits, async () => {
    const queue = new TurnQueue()
    const a = queue.acquire("a", "a1", "neon")
    const b = queue.acquire("b", "b1", "neon")
    const a2 = queue.acquire("a", "a2", "neon")
    const c = queue.acquire("c", "c1", "neon")
    const a3 = queue.acquire("a", "a3", "neon")
    assert.ok(a2.wait && c.wait && a3.wait)
    b.release()
    b.release()
    const d = queue.acquire("d", "d1", "neon")
    assert.ok(d.wait)
    const releaseC = await c.wait
    a.release()
    const releaseA2 = await a2.wait
    releaseC()
    const releaseD = await d.wait
    releaseA2()
    const releaseA3 = await a3.wait
    releaseA3()
    releaseD()
    queue.acquire("a", "a4", "neon").release()
  }))

test("bounds the whole queue, cancels one account and allows an explicit smaller global cap", () =>
  withEnv({ ...limits, OPENCODE_ACP_MAX_PROCS: 3, OPENCODE_ACP_MAX_TOTAL_PROCS: 1, OPENCODE_ACP_MAX_TOTAL_QUEUE: 2 }, async () => {
    const queue = new TurnQueue()
    const first = queue.acquire("a", "first", "neon")
    const second = queue.acquire("a", "second", "neon")
    const third = queue.acquire("b", "third", "neon")
    assert.throws(() => queue.acquire("c", "fourth", "neon"), { statusCode: 503, code: "queue_full", retryAfter: 1 })
    queue.cancel("a")
    await assert.rejects(second.wait, { code: "startup_cancelled" })
    first.release()
    const release = await third.wait
    process.env.OPENCODE_ACP_MAX_QUEUE = "0"
    assert.throws(() => queue.acquire("d", "fifth", "neon"), { code: "queue_full" })
    release()
  }))

const user = content => ({ role: "user", content })
const hold = "[TEST:SLOW_HOLD]"
const tools = [{ name: "Read" }, { name: "Grep" }]
const send = (client, text, { signal, stream = false, scope = "shared", ...body } = {}) =>
  client.fetch("http://google-ai-plan.local/v1/messages", {
    method: "POST", signal, headers: { "x-magpie-session": scope },
    body: JSON.stringify({ model: "gemini-4-neon", stream, messages: [user(text)], ...body }),
  })

function poolTest(name, fn, env = {}, { warm = true } = {}) {
  test(name, { timeout: 20_000 }, () => withTempDir("oc-pool-", dir => {
    const log = path.join(dir, "acp.jsonl")
    return withEnv({
      ...limits,
      OPENCODE_ACP_STATE_DIR: path.join(dir, "state"),
      OPENCODE_ACP_ACCOUNTS_DIR: path.join(dir, "accounts"),
      OPENCODE_ACP_BIN: MOCK_ACP_PATH,
      OPENCODE_ACP_CATALOG_CACHE: path.join(dir, "catalog.json"),
      OPENCODE_ACP_STANDBY: "0",
      MOCK_ACP_HTTP_MCP: "1",
      MOCK_ACP_LOG: log,
      ...env,
    }, async () => {
      try {
        const plugin = await OpencodeAcpBridgePlugin()
        if (warm) await plugin.provider.models({}, { refresh: true })
        const client = await plugin.auth.loader()
        const events = event => readJsonl(log).filter(row => row.event === event)
        await fn({ plugin, client, events })
      } finally {
        await resetBridgeStateForTests()
        await resetSessionLedgerForTests()
        assert.equal(activeSessions.size, 0)
        assert.equal(standbyPool.size, 0)
        assert.equal(workerPool.size, 0)
        assert.equal(getHttpMcpStats().routes, 0)
      }
    })
  }))
}

function fakeProfile(email) {
  const { id, dir } = newProfile()
  const authDir = path.join(dir, "data", "opencode")
  fs.mkdirSync(authDir, { recursive: true })
  fs.writeFileSync(path.join(authDir, "mock-auth.json"), JSON.stringify([{
    id: "fake-" + id, value: { metadata: { email } },
  }]))
  return { metadata: { profileId: id, email } }
}

poolTest("a cold prompt starts just one worker, without a model discovery subprocess", async ({ client, events, plugin }) => {
  assert.equal((await send(client, "cold")).status, 200)
  assert.equal(plugin.provider.warming(), null)
  assert.equal(events("acp_initialize").length, 1)
  assert.equal(events("session_new").length, 1)
  assert.equal(events("session_prompt").length, 1)
  assert.equal(fs.existsSync(process.env.OPENCODE_ACP_CATALOG_CACHE), false)
}, {}, { warm: false })

poolTest("ignores non-RPC stdout and preserves UTF-8 split between ACP chunks", async ({ client, events }) => {
  const response = await send(client, "[TEST:SPLIT_UTF8]")
  assert.equal(response.status, 200)
  assert.equal((await response.json()).content[0].text, "分段测试 🧰")
  assert.equal(events("acp_initialize").length, 2, "catalog discovery and shared worker both initialized")
}, { MOCK_ACP_NOISY: "1" })

poolTest("local discovery never probes, refresh shares a per-account probe, cached lists stay isolated", async ({ plugin, events }) => {
  const auth = fakeProfile("alice@example.invalid")
  const other = fakeProfile("bob@example.invalid")
  const fallback = Symbol.for("magpie.fellBack")
  const models = options => plugin.provider.models({}, options)
  assert.equal(plugin.provider.localModels, true)
  assert.equal((await models({ local: true, auth }))[fallback], true)
  assert.equal(events("acp_initialize").length, 0)
  assert.equal((await models({ auth }))[fallback], true)
  assert.ok(plugin.provider.warming())
  const results = await Promise.all(Array.from({ length: 8 }, () => models({ auth, refresh: true })))
  for (const result of results) assert.ok(result["gemini-4-neon"])
  assert.equal(plugin.provider.warming(), null)
  await resetBridgeStateForTests()
  assert.deepEqual(await models({ local: true, auth }), results[0])
  assert.equal((await models({ local: true, auth: other }))[fallback], true)
  assert.equal((await models({ local: true, auth: { metadata: { profileId: "missing123" } } }))[fallback], true)
  assert.equal((await models({ local: true }))[fallback], true)
  assert.equal(events("acp_initialize").length, 1)
  assert.equal(events("auth_list").length, 0)
}, {}, { warm: false })

poolTest("a failed manual refresh returns fallback once without scheduling a duplicate probe", async ({ plugin, events }) => {
  const result = await plugin.provider.models({}, { refresh: true })
  assert.equal(result[Symbol.for("magpie.fellBack")], true)
  assert.equal(plugin.provider.warming(), null)
  assert.equal(events("acp_initialize").length, 1)
}, { MOCK_ACP_CATALOG_FAIL: "1" }, { warm: false })

poolTest("enforces a lower global concurrency cap across distinct isolated accounts", async ({ plugin, events }) => {
  const a = await plugin.auth.loader(fakeProfile("a@example.invalid"))
  const b = await plugin.auth.loader(fakeProfile("b@example.invalid"))
  const live = await send(a, hold, { stream: true })
  assert.equal(live.status, 200)
  const pending = send(b, "second")
  const duplicate = await send(b, "second")
  assert.equal((await duplicate.json()).error.code, "busy")
  assert.equal(events("session_new").length, 1)
  assert.equal(events("session_prompt").length, 1)
  await live.body.cancel()
  assert.equal((await pending).status, 200)
  const starts = events("session_new")
  assert.deepEqual(starts.map(row => row.accountEmail), ["a@example.invalid", "b@example.invalid"])
  assert.notEqual(starts[0].pid, starts[1].pid)
}, { OPENCODE_ACP_MAX_PROCS: 3, OPENCODE_ACP_MAX_TOTAL_PROCS: 1 }, { warm: false })

poolTest("opt-in adaptive reaping retains reused sessions for longer and respects explicit overrides", async ({ client }) => {
  async function warm(scope, count) {
    const messages = []
    const previous = new Set(activeSessions)
    for (let i = 0; i < count; i++) {
      messages.push(user(scope + i))
      const response = await send(client, "", { scope, messages })
      assert.equal(response.status, 200)
      messages.push({ role: "assistant", content: (await response.json()).content })
    }
    const added = [...activeSessions].filter(proc => !previous.has(proc))
    assert.equal(added.length, 1)
    assert.equal(added[0].completedTurns, count)
    return added[0]
  }
  const single = await warm("single", 1)
  const twice = await warm("twice", 2)
  const frequent = await warm("frequent", 5)
  single.lastUsedAt = twice.lastUsedAt = Date.now() - 90_000
  frequent.lastUsedAt = Date.now() - 600_000
  const trigger = () => send(client, "prune", { scope: "trigger" })
  assert.equal((await trigger()).status, 200)
  await waitFor(() => !activeSessions.has(single))
  assert.ok(activeSessions.has(twice) && activeSessions.has(frequent))
  twice.lastUsedAt = Date.now() - 310_000
  assert.equal((await trigger()).status, 200)
  await waitFor(() => !activeSessions.has(twice))
  assert.ok(activeSessions.has(frequent))
  process.env.OPENCODE_ACP_IDLE_TTL_MS = "15000"
  assert.equal((await trigger()).status, 200)
  await waitFor(() => !activeSessions.has(frequent))
}, { OPENCODE_ACP_IDLE_TTL_MS: "auto", OPENCODE_ACP_MAX_PROCS: 5, OPENCODE_ACP_MAX_TOTAL_PROCS: 5 }, { warm: false })

poolTest("timings are opt-in and expose only stage durations for new, reused and tool turns", async ({ plugin }) => {
  const client = await plugin.auth.loader(fakeProfile("secret@example.invalid"))
  const original = console.error
  const reports = []
  console.error = (...args) => {
    if (args[0] === "[google-ai-plan] timing") reports.push(JSON.parse(args[1]))
    else original(...args)
  }
  try {
    await send(client, "private")
    assert.equal(reports.length, 0)
    await withEnv({ OPENCODE_ACP_TIMINGS: "1" }, async () => {
      const first = await (await send(client, "secret", { tools })).json()
      const second = await send(client, "", { tools, messages: [user("secret"), { role: "assistant", content: first.content }, user("secret again")] })
      assert.equal(second.status, 200)
      const start = "[TEST:PARALLEL_TOOLS]"
      const request = await (await send(client, start, { tools })).json()
      const results = request.content.filter(b => b.type === "tool_use")
        .map(b => ({ type: "tool_result", tool_use_id: b.id, content: "private" }))
      const final = await send(client, "", { tools, messages: [user(start), { role: "assistant", content: request.content }, user(results)] })
      assert.equal(final.status, 200)
    })
  } finally {
    console.error = original
  }
  assert.deepEqual(reports.map(r => r.kind), ["spawn", "reuse", "spawn", "tool"])
  const allowed = new Set(["cli", "account", "catalogAndBody", "prepare", "worker", "initialize", "mcp", "session", "configure", "tools", "firstEvent", "total"])
  for (const report of reports) {
    assert.deepEqual(Object.keys(report), ["kind", "ms"])
    for (const [name, ms] of Object.entries(report.ms)) {
      assert.ok(allowed.has(name))
      assert.ok(Number.isFinite(ms) && ms >= 0)
    }
    assert.ok(report.ms.total >= report.ms.firstEvent)
  }
  assert.ok("tools" in reports.at(-1).ms)
}, { OPENCODE_ACP_TIMINGS: "0" }, { warm: false })

poolTest("keeps a streaming turn admitted, drops aborted and expired waiters, and drains in order", async ({ client, events }) => {
  const controller = new AbortController()
  const live = await send(client, hold, { signal: controller.signal, stream: true })
  assert.equal(live.status, 200)
  const abort = new AbortController()
  const first = send(client, "withdrawn", { signal: abort.signal })
  const duplicate = await send(client, "withdrawn")
  assert.equal((await duplicate.json()).error.code, "busy")
  const full = await send(client, "overflow")
  assert.equal(full.status, 503)
  assert.equal(full.headers.get("retry-after"), "1")
  assert.equal((await full.json()).error.code, "queue_full")
  abort.abort()
  const cancelled = await first
  assert.equal(cancelled.status, 499)
  assert.equal(cancelled.headers.get("x-magpie-no-retry"), "true")
  process.env.OPENCODE_ACP_QUEUE_TIMEOUT_MS = "40"
  const expired = await send(client, "expired")
  assert.equal(expired.status, 503)
  assert.equal(expired.headers.get("retry-after"), "1")
  assert.equal((await expired.json()).error.code, "queue_timeout")
  assert.equal(events("session_prompt").length, 1)
  process.env.OPENCODE_ACP_MAX_QUEUE = "2"
  process.env.OPENCODE_ACP_QUEUE_TIMEOUT_MS = "5000"
  const one = send(client, "first queued")
  const two = send(client, "second queued")
  assert.equal((await (await send(client, "still full")).json()).error.code, "queue_full")
  controller.abort()
  await live.text()
  assert.deepEqual((await Promise.all([one, two])).map(r => r.status), [200, 200])
  const prompts = events("session_prompt")
  assert.equal(prompts.length, 3)
  assert.match(prompts[1].promptText, /first queued/)
  assert.match(prompts[2].promptText, /second queued/)
}, { OPENCODE_ACP_MAX_QUEUE: 1 })

poolTest("lets tool results through a full queue in the same scope and rechecks a new cooldown on wake", async ({ client, events }) => {
  const start = "[TEST:PARALLEL_TOOLS]"
  const initial = await (await send(client, start, { tools })).json()
  assert.equal(initial.stop_reason, "tool_use")
  const monthly = send(client, "[TEST:MONTHLY_MID_STREAM]")
  const behind = send(client, "must not reach ACP", { model: "gemini-4-carbon" })
  assert.equal((await (await send(client, "overflow")).json()).error.code, "queue_full")
  const replies = initial.content.filter(b => b.type === "tool_use")
    .map(b => ({ type: "tool_result", tool_use_id: b.id, content: "done" }))
  const next = await send(client, "", { tools, messages: [user(start), { role: "assistant", content: initial.content }, user(replies)] })
  assert.equal(next.status, 200)
  assert.equal((await next.json()).stop_reason, "end_turn")
  assert.equal((await monthly).status, 429)
  const blocked = await behind
  assert.equal(blocked.status, 429)
  assert.match((await blocked.json()).error.message, /monthly account allowance exhausted/)
  assert.equal(events("session_prompt").length, 2)
}, { OPENCODE_ACP_MAX_QUEUE: 2 })

poolTest("an identical opening cannot displace a live tool round or execute tools twice", async ({ client, events }) => {
  const start = "[TEST:PARALLEL_TOOLS]"
  const initial = await (await send(client, start, { tools })).json()
  assert.equal(initial.stop_reason, "tool_use")
  const duplicate = await send(client, start, { tools })
  assert.equal(duplicate.status, 503)
  assert.equal((await duplicate.json()).error.code, "busy")
  assert.equal(duplicate.headers.get("x-magpie-no-retry"), "true")
  const replies = initial.content.filter(b => b.type === "tool_use")
    .map(b => ({ type: "tool_result", tool_use_id: b.id, content: "done" }))
  const next = await send(client, "", { tools, messages: [user(start), { role: "assistant", content: initial.content }, user(replies)] })
  assert.equal((await next.json()).stop_reason, "end_turn")
  assert.equal(events("session_prompt").length, 1)
  assert.equal(events("parallel_tool_results").length, 1)
}, { OPENCODE_ACP_MAX_QUEUE: 0 }, { warm: false })

poolTest("reserves one tool continuation during MCP refresh without blocking another conversation", async ({ client, events }) => {
  const start = "[TEST:PARALLEL_TOOLS]"
  const initial = await (await send(client, start, { tools })).json()
  const [owner] = activeSessions
  let resume
  const refresh = new Promise(resolve => { resume = resolve })
  let updates = 0
  owner.updateTools = async () => { updates++; await refresh }
  const replies = initial.content.filter(b => b.type === "tool_use")
    .map(b => ({ type: "tool_result", tool_use_id: b.id, content: "done" }))
  const submit = () => send(client, "", { tools, messages: [user(start), { role: "assistant", content: initial.content }, user(replies)] })
  const first = submit()
  try {
    await waitFor(() => updates === 1, { label: "tool refresh" })
    const duplicate = await submit()
    assert.equal(duplicate.status, 503)
    assert.equal(duplicate.headers.get("x-magpie-no-retry"), "true")
    assert.equal((await duplicate.json()).error.code, "busy")
    assert.equal((await send(client, "other")).status, 200)
    assert.equal(updates, 1)
  } finally {
    resume()
  }
  assert.equal((await (await first).json()).stop_reason, "end_turn")
  assert.equal(events("parallel_tool_results").length, 1)
  assert.equal(events("session_prompt").length, 2)
}, { OPENCODE_ACP_MAX_PROCS: 2 }, { warm: false })

poolTest("does not wait on an abandoned tool round and cancels pending requests on reset", async ({ client }) => {
  const start = "[TEST:PARALLEL_TOOLS]"
  assert.equal((await (await send(client, start, { tools })).json()).stop_reason, "tool_use")
  const replacement = await send(client, "", { messages: [user(start), { role: "assistant", content: "skip" }, user("move on")] })
  assert.equal(replacement.status, 200)
  const live = await send(client, hold, { stream: true })
  const pending = send(client, "waiting")
  assert.equal((await (await send(client, "waiting")).json()).error.code, "busy")
  await resetBridgeStateForTests()
  await live.text()
  const cancelled = await pending
  assert.equal((await cancelled.json()).error.code, "startup_cancelled")
  assert.equal((await send(client, "after reset")).status, 200)
})

poolTest("releases every holder on a shared worker crash and runs only queued work on the replacement", async ({ client, events }) => {
  const live = await send(client, hold, { stream: true, tools })
  const tool = await (await send(client, "[TEST:PARALLEL_TOOLS]", { tools })).json()
  assert.equal(tool.stop_reason, "tool_use")
  const [worker] = workerPool.values()
  assert.equal(workerPool.size, 1)
  assert.equal(worker.sessions.size, 2)
  assert.equal(getHttpMcpStats().routes, 2)
  const queued = send(client, "after crash")
  assert.equal((await (await send(client, "after crash")).json()).error.code, "busy")
  worker.child.kill("SIGKILL")
  assert.match(await live.text(), /event: error/)
  assert.equal((await queued).status, 200)
  assert.equal(worker.rpcWaiters.size, 0)
  assert.equal(worker.holders.size, 0)
  assert.equal(worker.sessions.size, 0)
  assert.equal(getHttpMcpStats().routes, 0)
  assert.equal(workerPool.size, 1)
  const prompts = events("session_prompt")
  assert.equal(prompts.length, 3, "no failed prompt or tool may be replayed")
  assert.equal(prompts[0].pid, prompts[1].pid)
  assert.notEqual(prompts[1].pid, prompts[2].pid)
}, { OPENCODE_ACP_MAX_PROCS: 2 })

poolTest("forgets a wedged prompt on cancellation without killing its healthy shared worker", async ({ client }) => {
  const controller = new AbortController()
  const live = await send(client, hold, { stream: true, signal: controller.signal, tools })
  assert.equal((await send(client, "keep worker warm")).status, 200)
  const [worker] = workerPool.values()
  controller.abort()
  await live.text()
  await waitFor(() => worker.holders.size === 1, { label: "cancelled holder released" })
  assert.equal(worker.rpcWaiters.size, 0, "a cancelled prompt must not wait for the 30-minute RPC timeout")
  assert.equal(getHttpMcpStats().routes, 0)
  assert.equal((await send(client, "still healthy")).status, 200)
  assert.equal([...workerPool.values()][0], worker)
}, { OPENCODE_ACP_MAX_PROCS: 2, MOCK_ACP_WEDGED_CANCEL: "1" })

poolTest("does not allow retries after handing off tools when the shared worker exits", async ({ client, events }) => {
  const start = "[TEST:PARALLEL_TOOLS] [TEST:EXIT_AFTER_TOOLS]"
  const request = await (await send(client, start, { tools })).json()
  const results = request.content.filter(b => b.type === "tool_use")
    .map(b => ({ type: "tool_result", tool_use_id: b.id, content: "already executed" }))
  const failed = await send(client, "", { tools, messages: [user(start), { role: "assistant", content: request.content }, user(results)] })
  assert.equal(failed.status, 502)
  assert.equal(failed.headers.get("x-magpie-no-retry"), "true")
  assert.equal((await failed.json()).error.code, "worker_exited")
  assert.equal(events("parallel_tool_results").length, 1)
  assert.equal(events("session_prompt").length, 1)
  assert.equal((await send(client, "recover")).status, 200)
})

poolTest("a hung warm model switch cannot block queue limits or a sibling's tool results", async ({ client, events }) => {
  const start = "[TEST:PARALLEL_TOOLS]"
  const initial = await (await send(client, start, { tools })).json()
  const first = await (await send(client, "warm")).json()
  const controller = new AbortController()
  const change = {
    model: "gemini-4-carbon",
    messages: [user("warm"), { role: "assistant", content: first.content }, user("change model")],
  }
  const stuck = send(client, "", { ...change, signal: controller.signal })
  try {
    await waitFor(() => events("model_hang").length === 1, { label: "warm model switch" })
    const signal = AbortSignal.timeout(3000)
    const pending = send(client, "queued", { signal })
    const overflow = await send(client, "overflow", { signal })
    assert.equal((await overflow.json()).error.code, "queue_full")
    const duplicate = await send(client, "", { ...change, signal })
    assert.equal((await duplicate.json()).error.code, "busy")
    assert.equal((await (await pending).json()).error.code, "queue_timeout")
    const replies = initial.content.filter(b => b.type === "tool_use")
      .map(b => ({ type: "tool_result", tool_use_id: b.id, content: "done" }))
    const next = await send(client, "", { signal, tools, messages: [user(start), { role: "assistant", content: initial.content }, user(replies)] })
    assert.equal((await next.json()).stop_reason, "end_turn")
    assert.equal((await send(client, "third", { signal })).status, 200)
    assert.equal(events("session_prompt").length, 3)
    assert.equal(events("model_hang").length, 1)
  } finally {
    controller.abort()
    await stuck
  }
  assert.equal((await stuck).status, 499)
  assert.equal(events("parallel_tool_results").length, 1)
}, { OPENCODE_ACP_MAX_PROCS: 2, OPENCODE_ACP_MAX_QUEUE: 1, OPENCODE_ACP_QUEUE_TIMEOUT_MS: 200, MOCK_ACP_HANG_MODEL: "gemini-4-carbon" }, { warm: false })

poolTest("cancels a queued request and a hung warm model switch without disturbing the next caller", async ({ client, events }) => {
  const first = await (await send(client, "warm")).json()
  const controller = new AbortController()
  const stuck = send(client, "", {
    model: "gemini-4-carbon", signal: controller.signal,
    messages: [user("warm"), { role: "assistant", content: first.content }, user("change model")],
  })
  await waitFor(() => events("model_hang").length === 1, { label: "warm model switch" })
  const waiting = new AbortController()
  const blocked = send(client, "also cancel", { signal: waiting.signal })
  await new Promise(resolve => setImmediate(resolve))
  waiting.abort()
  assert.equal((await blocked).status, 499)
  const next = send(client, "next")
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(events("session_prompt").length, 1)
  controller.abort()
  assert.equal((await stuck).status, 499)
  assert.equal((await next).status, 200)
  assert.equal(events("session_prompt").length, 2)
  await waitFor(() => activeSessions.size === 1)
  assert.equal([...workerPool.values()][0].rpcWaiters.size, 0)
}, { MOCK_ACP_HANG_MODEL: "gemini-4-carbon" }, { warm: false })

poolTest("cleans up a late session/new after abort while another session owns the same worker", async ({ client, events }) => {
  const live = await send(client, hold, { stream: true })
  const controller = new AbortController()
  const before = events("session_new").length
  const starting = send(client, "abort during session/new", { signal: controller.signal })
  const created = await waitFor(() => events("session_new")[before], { label: "second session/new" })
  controller.abort()
  assert.equal((await starting).status, 499)
  await waitFor(() => events("session_delete").some(row => row.sessionId === created.sessionId), { timeoutMs: 2500, label: "late remote session deletion" })
  assert.equal(events("session_prompt").length, 1)
  assert.equal((await send(client, "after abort")).status, 200)
  await live.body.cancel()
}, { OPENCODE_ACP_MAX_PROCS: 2, MOCK_ACP_START_DELAY_MS: "200" })

poolTest("an aborted session/new still counts against the limit until the shared worker replies", async ({ client, events }) => {
  const live = await send(client, hold, { stream: true })
  const [worker] = workerPool.values()
  const rpc = worker.rpc.bind(worker)
  let pendingId, resume
  const delayed = new Promise(resolve => { resume = resolve })
  worker.rpc = async (method, ...args) => {
    const reply = await rpc(method, ...args)
    if (method === "session/new" && !pendingId) {
      pendingId = reply.sessionId
      await delayed
    }
    return reply
  }
  const controller = new AbortController()
  const started = send(client, "cancel at startup", { signal: controller.signal })
  try {
    await waitFor(() => pendingId, { label: "delayed session/new reply" })
    controller.abort()
    assert.equal((await started).status, 499)
    const overflow = await send(client, "do not start a third session")
    assert.equal(overflow.status, 503)
    assert.equal((await overflow.json()).error.code, "queue_full")
    assert.equal(events("session_new").length, 2)
  } finally {
    resume()
  }
  await waitFor(() => events("session_delete").some(row => row.sessionId === pendingId), { label: "cleanup of late session" })
  await withEnv({ OPENCODE_ACP_MAX_QUEUE: 1 }, async () => {
    assert.equal((await send(client, "after cleanup")).status, 200)
  })
  assert.equal(events("session_prompt").length, 2)
  await live.body.cancel()
}, { OPENCODE_ACP_MAX_PROCS: 2, OPENCODE_ACP_MAX_QUEUE: 0 }, { warm: false })

poolTest("times out a shared initialize, backs off repeated failures and recovers on a new request", async ({ client, events }) => {
  await withEnv({ MOCK_ACP_INIT_HANG: "1", OPENCODE_ACP_INIT_TIMEOUT_MS: 750 }, async () => {
    const pair = await Promise.all([send(client, "stuck one"), send(client, "stuck two")])
    for (const result of pair) {
      assert.equal(result.status, 503)
      assert.equal((await result.json()).error.code, "worker_init_timeout")
    }
    assert.equal(events("init_hang").length, 1)
    assert.equal(workerPool.size, 0)
    assert.equal(activeSessions.size, 0)
    const second = await send(client, "second failure")
    assert.equal((await second.json()).error.code, "worker_init_timeout")
    const throttled = await send(client, "back off")
    assert.equal(throttled.status, 503)
    assert.equal(throttled.headers.get("retry-after"), "1")
    assert.equal((await throttled.json()).error.code, "worker_backoff")
    assert.equal(events("init_hang").length, 2)
  })
  await new Promise(resolve => setTimeout(resolve, 1050))
  assert.equal((await send(client, "recovered")).status, 200)
  assert.equal(events("session_prompt").length, 1)
}, { OPENCODE_ACP_MAX_PROCS: 2 })
