// plugins#550 (Windsland52, cursor-grok-4.6-xhigh, stateless path): after
// the step's one exec and its tool count, Cursor saved its blobs and a
// checkpoint and then sent only heartbeats for 240 s. The step had made
// three calls: two Cursor completed by itself (tool_call_completed with no
// tool_call_started and no exec) and the one it sent. 0.2.34 waited for the
// count's other two while Cursor waited for the one call's result.
//
// The frame sequence below is the reporter's wire trace in order (kinds and
// field numbers, which is all a trace keeps). The bytes are made up where
// the trace has only sizes: call ids, the tool's name, the count's value.
import "./nonet.mjs" // first: no request leaves this machine
import { afterEach, beforeEach, expect, test } from "bun:test"
import { _internal } from "./index.mjs"
import { NativeSessionPool, NATIVE_LIMITS, StepCalls, WireTrace, nativeFields, pendingCalls } from "./native-session.mjs"
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { bin, text, uint, message, envelope } from "./native-test-wire.mjs"

const { decode, fields, pb } = _internal

// the trace's 195 inbound frames, in order: H heartbeat, get/set a blob
// request (get_blob/set_blob), T thinking, 8 token_delta, D
// thinking_completed, x text, partial/completed/started the call updates
// 7/3/2 of call c<n>, exec the exec_server_message (McpArgs), count
// tool_requests_listed
const TRACE = `
H get get get get get get get get get get get get get get T T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8
T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 H T 8 T 8 T 8 T 8 T
8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 T 8 D x x
8 x x x 8 x x x 8 x x x 8 x x x 8 x x 8 8 partial:c1 completed:c1 8 8 partial:c2 completed:c2 8
8 partial:c3 started:c3 exec:c3 count set set set set set set set checkpoint H H H H H H H H H H
H H H H H H H H H H H H H H`.trim().split(/\s+/)

const MCP = 15 // ToolCall.mcp_tool_call
const SEARCH = 18 // ToolCall.web_search_tool_call: a kind Cursor runs itself
const span = bin(1, Buffer.alloc(16, 7))
const iu = (n, body) => bin(1, message(bin(n, body), uint(25, 0)))
const toolCall = (kind) => bin(kind, bin(1, text(1, "args")))
const callUpdate = (n, id, kind) => iu(n, message(text(1, id), bin(2, toolCall(kind))))
const mcpArgs = (rawID) => message(text(1, "magpie-read_file"), bin(2, message(text(1, "path"), bin(2, text(3, "a.txt")))), text(3, rawID), text(4, "magpie"), text(5, "read_file"), text(9, "magpie"))
// the trace's exec has no id (field 1): McpArgs, exec_id, span context, field 55
const execMessage = (rawID) => message(bin(11, mcpArgs(rawID)), text(15, "exec-" + rawID), bin(19, span), uint(55, 0))
const state = (pending) => message(...Array.from({ length: 12 }, (_, i) => bin(1, Buffer.alloc(32, i))), ...pending.map((p) => text(4, p)), bin(5, uint(1, 9)), bin(8, Buffer.alloc(32, 9)), uint(10, 0), text(22, "cli"), uint(26, 0), text(27, "UTC"), uint(39, 0))

function body(token, i, opts) {
  const [what, id] = token.split(":")
  const kind = id === "c3" ? MCP : SEARCH
  switch (what) {
    case "H": return bin(1, bin(13, Buffer.alloc(0)))
    // the trace's first get_blob has no request id
    case "get": return bin(4, message(...(i > 1 ? [uint(1, i)] : []), bin(2, bin(1, Buffer.alloc(32, i))), bin(4, span)))
    case "set": return bin(4, message(uint(1, i), bin(3, message(bin(1, Buffer.alloc(32, i % 250)), bin(2, text(1, "kept")))), bin(4, span)))
    case "T": return iu(4, text(1, "thought"))
    case "D": return iu(5, uint(1, 900))
    case "8": return bin(1, bin(8, uint(1, 2)))
    case "x": return iu(1, text(1, "words"))
    case "partial": return callUpdate(7, id, kind)
    case "completed": return opts.updates === false ? null : callUpdate(3, id, kind)
    case "started": return opts.updates === false ? null : callUpdate(2, id, kind)
    case "exec": return bin(2, execMessage(id))
    case "count": return bin(1, bin(27, uint(1, opts.count ?? 3)))
    case "checkpoint": return bin(3, state(opts.pending ?? ['{"call":"c3"}']))
  }
  throw new Error("fixture token " + token)
}
const wire = (opts = {}) => TRACE.map((t, i) => body(t, i, opts)).filter(Boolean)
// a stream that stays open after its frames, as Cursor's did
function open(list, onClose) {
  let i = 0, wake
  return {
    [Symbol.asyncIterator]() { return this },
    next: () => (i < list.length ? Promise.resolve({ value: list[i++], done: false }) : new Promise((r) => (wake = r))),
    return: () => (onClose?.(), wake?.({ done: true }), Promise.resolve({ done: true })),
  }
}
const readFile = [{ name: "read_file", description: "Read a file from disk", schema: { type: "object" }, schemaText: '{"type":"object"}' }]

async function stateless(list, extra = {}) {
  const events = [], notes = []
  const done = (async () => {
    for await (const e of decode(open(list.map((data) => ({ data }))), { send() {}, blobs: new Map(), tools: readFile, estimate: 1, note: (n) => notes.push(n), ...extra })) {
      events.push(e)
      if (e.stop || e.error) return
    }
  })()
  const timer = new Promise((r) => setTimeout(() => r("open"), 1000))
  return { how: await Promise.race([done.then(() => "ended"), timer]), events, notes }
}

test("stateless: the reporter's step ends on its one call once Cursor completed the other two (#550)", async () => {
  const { how, events, notes } = await stateless(wire())
  expect(how).toBe("ended")
  expect(events.filter((e) => e.tool).map((e) => [e.tool.name, JSON.parse(e.tool.args).path])).toEqual([["read_file", "a.txt"]])
  expect(events.at(-1).stop).toBe("tool_calls")
  // ended at the count, by the calls Cursor completed, before the checkpoint
  expect(notes).toEqual(["completed by Cursor", "completed by Cursor"])
})

test("stateless: with no call updates, the checkpoint waiting on the one call ends the step (#550)", async () => {
  const { how, events, notes } = await stateless(wire({ updates: false }))
  expect(how).toBe("ended")
  expect(events.filter((e) => e.tool)).toHaveLength(1)
  expect(events.at(-1).stop).toBe("tool_calls")
  expect(notes).toEqual(["waited on"])
})

test("stateless: a checkpoint waiting on more calls than came does not end the step (#550)", async () => {
  const { how } = await stateless(wire({ updates: false, pending: ["c3", "c4"] }))
  expect(how).toBe("open")
})

test("stateless: a quiet Run's error says what came of the step's calls (#550)", async () => {
  const list = wire({ updates: false, pending: ["c3", "c4"] }).map((data) => ({ data }))
  async function* quiet() {
    yield* list
    throw Object.assign(new Error("Cursor went quiet: 24 heartbeats and nothing else for 240 s (try again)"), { quiet: true, status: 502 })
  }
  const events = []
  for await (const e of decode(quiet(), { send() {}, blobs: new Map(), tools: readFile, estimate: 1 })) events.push(e)
  expect(events.at(-1).error.message).toBe("Cursor went quiet: 24 heartbeats and nothing else for 240 s; the step's tool count 3: 1 calls came, 0 answered here, 0 completed by Cursor (try again)")
})

test("StepCalls: a completion counts once, only for a call this step wrote and never started or sent", () => {
  const s = new StepCalls(nativeFields)
  const uf = (id) => nativeFields(text(1, id))
  // written, then completed: Cursor's own
  expect(s.update(7, uf("a"))).toBe(false)
  expect(s.update(3, uf("a"))).toBe(true)
  expect(s.update(3, uf("a"))).toBe(false)
  // started on the client: its completion is the result coming back
  s.update(7, uf("b"))
  s.update(2, uf("b"))
  expect(s.update(3, uf("b"))).toBe(false)
  // sent as an exec (its id among the exec's args), with no start
  s.update(7, uf("call-d"))
  s.exec(execMessage("call-d"))
  expect(s.update(3, uf("call-d"))).toBe(false)
  expect(s.completed).toBe(1)
  // an earlier step's call completing in this one is not counted again
  s.nextStep()
  expect(s.completed).toBe(0)
  expect(s.update(3, uf("e"))).toBe(false)
  expect(s.completed).toBe(0)
})

test("pendingCalls reads the checkpoint's pending_tool_calls", () => {
  expect(pendingCalls(state(["x"]))).toBe(1)
  expect(pendingCalls(state([]))).toBe(0)
  expect(pendingCalls(Buffer.from([0x0a, 0x05]))).toBe(null)
})

test("Wire trace: a trace keeps the count's number, each call update's kind, the checkpoint's pending count and why the Run was stateless (#550)", () => {
  const dir = mkdtempSync(join(tmpdir(), "cursor-trace-550-"))
  try {
    const trace = new WireTrace(dir, { path: "stateless", model: "synthetic-model", why: "retention capacity or reservation unavailable" })
    for (const data of wire()) if (!data.equals(bin(1, bin(13, Buffer.alloc(0))))) trace.frame("in", { data })
    trace.event("completed by Cursor")
    trace.write({ status: 502, message: "synthetic" })
    const body = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), "utf8"))
    expect(body.why).toBe("retention capacity or reservation unavailable")
    const kept = body.frames.filter((f) => f.count != null || f.tool || f.pending != null).map(({ count, tool, pending }) => ({ count, tool, pending }))
    expect(kept).toEqual([
      { tool: [SEARCH, 1] }, { tool: [SEARCH, 1] }, { tool: [SEARCH, 1] }, { tool: [SEARCH, 1] },
      { tool: [MCP, 1] }, { tool: [MCP, 1] },
      { count: 3 },
      { pending: 1 },
    ].map((e) => ({ count: undefined, tool: undefined, pending: undefined, ...e })))
    expect(body.frames.at(-1)).toMatchObject({ event: "completed by Cursor" })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// the native path, the same frames
const pools = []
afterEach(async () => { await Promise.all(pools.splice(0).map((p) => p.clear())) })

// these Runs send no count after a step's tool count: none is waited for
// (plugins#1615)
const usageWait = NATIVE_LIMITS.usageWait
beforeEach(() => { NATIVE_LIMITS.usageWait = 0 })
afterEach(() => { NATIVE_LIMITS.usageWait = usageWait })
function owner(overrides = {}, opts = {}) {
  const pool = new NativeSessionPool({ ...NATIVE_LIMITS, ...overrides })
  pools.push(pool)
  const prepared = pool.prepare("synthetic-token", { model: "synthetic-model", messages: [{ role: "user", content: "synthetic" }] }, "synthetic-session", readFile)
  const run = pool.create(prepared, { id: "synthetic-model", maxMode: false, params: [] }, _internal, opts)
  run.chatTools = readFile
  run.bind({ send() {}, close() {} }, new Map(), 11)
  return run
}
const until = async (predicate) => {
  const deadline = Date.now() + 5000
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("fixture did not reach its expected state")
    await new Promise((r) => setTimeout(r, 5))
  }
}
const nativeFrames = (opts) => wire(opts).map((b) => ({ data: envelope(b).subarray(5) }))

// Two real Hydrogen failures: the count follows a partial second call,
// but its exec arrives after a checkpoint waiting on only the first.
const partialBatch = (started) => [
  callUpdate(7, "c3", MCP),
  callUpdate(2, "c3", MCP),
  bin(2, execMessage("c3")),
  callUpdate(7, "c4", MCP),
  ...(started ? [callUpdate(2, "c4", MCP)] : []),
  bin(1, bin(27, uint(1, 2))),
  bin(3, state(['{"call":"c3"}'])),
  ...(!started ? [callUpdate(2, "c4", MCP)] : []),
  bin(2, message(uint(1, 8), text(15, "exec-c4"), bin(11, mcpArgs("c4")))),
]

for (const started of [false, true]) test(`native: a checkpoint after the count waits for a ${started ? "started" : "partial"} call's exec`, async () => {
  const run = owner()
  run.pump(open(partialBatch(started).map((data) => ({ data }))))
  await until(() => run.error || run.state === "awaiting-results")
  expect(run.error).toBeUndefined()
  expect(run.segment.events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file", "read_file"])
  expect(run.segment.events.at(-1).stop).toBe("tool_calls")
})

for (const started of [false, true]) test(`stateless: a checkpoint after the count waits for a ${started ? "started" : "partial"} call's exec`, async () => {
  const { how, events } = await stateless(partialBatch(started))
  expect(how).toBe("ended")
  expect(events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file", "read_file"])
  expect(events.at(-1).stop).toBe("tool_calls")
})

// pending: a checkpoint that waits on more than came, so only the calls
// Cursor completed can seal it
for (const [name, opts] of [["call updates", { pending: ["c3", "c9"] }], ["the checkpoint alone", { updates: false }]]) test(`native: the reporter's step seals on its one call, by ${name} (#550)`, async () => {
  const run = owner({ batchWait: 2000 })
  run.pump(open(nativeFrames(opts)))
  await until(() => run.error || run.state === "awaiting-results")
  expect(run.error).toBeUndefined()
  expect(run.segment.events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])
  expect(run.segment.events.at(-1).stop).toBe("tool_calls")
})

test("native: a step still short of its count fails batchWait, naming the calls Cursor completed (#550)", async () => {
  const run = owner({ batchWait: 200 })
  run.pump(open(nativeFrames({ count: 4, pending: ["c3", "c4"] })))
  await until(() => run.error)
  expect(run.error.message).toMatch(/^Cursor did not complete its declared native tool batch: 1 of 4 calls came, 0 answered here, 2 completed by Cursor/)
})

// plugins#550's fifth trace (Windsland52, 2026-10-31 19:44, stateless,
// cursor-grok-4.6-xhigh): 19 blob requests, thinking and token counts, the
// thinking's end, text, then two MCP calls (partial, started, exec each)
// 43 ms apart, no tool count, and only heartbeats until quiet ended it
// after 240 s. The kinds and order are the trace's; the bytes are made up
// where it has only sizes.
const TRACE5 = [
  "H", ...Array(19).fill("get"),
  ...Array(40).fill(0).flatMap((_, i) => (i % 3 === 0 ? ["T"] : ["T", "8"])), "D",
  ...Array(26).fill(0).flatMap((_, i) => (i % 3 === 0 ? ["x", "8"] : ["x"])),
  "8", "partial:c1", "started:c1", "exec:c1", "8", "partial:c2", "started:c2", "exec:c2",
  ...Array(24).fill("H"),
]
const wire5 = (extra = []) => [...TRACE5, ...extra].map((t, i) => {
  const [what, id] = t.split(":")
  if (what === "partial") return callUpdate(7, id, id === "c9" ? SEARCH : MCP)
  if (what === "started") return callUpdate(2, id, MCP)
  return body(t, i, {})
})
// a stream that goes on with a heartbeat every few ms after its frames, as
// Cursor's did every 10 s, until it is closed
function beating(list, every = 10) {
  let i = 0, closed = false
  return {
    [Symbol.asyncIterator]() { return this },
    next: () => closed ? Promise.resolve({ done: true }) : i < list.length
      ? Promise.resolve({ value: { data: list[i++] }, done: false })
      : new Promise((r) => setTimeout(() => r(closed ? { done: true } : { value: { data: bin(1, bin(13, Buffer.alloc(0))) }, done: false }), every)),
    return: () => ((closed = true), Promise.resolve({ done: true })),
  }
}
async function run5(stream, countWait, ms = 2000) {
  const events = [], notes = []
  const done = (async () => {
    for await (const e of decode(stream, { send() {}, blobs: new Map(), tools: readFile, estimate: 1, note: (n) => notes.push(n), countWait })) {
      events.push(e)
      if (e.stop || e.error) return
    }
  })()
  const timer = new Promise((r) => setTimeout(() => r("open"), ms))
  return { how: await Promise.race([done.then(() => "ended"), timer]), events, notes }
}

test("stateless: the fifth trace's two calls with no count go to the caller once only heartbeats follow (#550)", async () => {
  const { how, events, notes } = await run5(beating(wire5()), 200)
  expect(how).toBe("ended")
  expect(events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file", "read_file"])
  expect(events.at(-1).stop).toBe("tool_calls")
  expect(notes).toEqual(["no count"])
})

test("stateless: the count wait is from Cursor's last frame that isn't a heartbeat (#550)", async () => {
  const started = Date.now()
  const { how } = await run5(beating(wire5(), 20), 300)
  expect(how).toBe("ended")
  // heartbeats every 20 ms never moved the 300 ms deadline
  expect(Date.now() - started).toBeLessThan(1500)
})

test("stateless: a call Cursor is still running holds the step past the count wait (#550)", async () => {
  // c9 written and neither started nor completed: Cursor's own, running
  const { how } = await run5(beating(wire5(["partial:c9"])), 100, 800)
  expect(how).toBe("open")
})

test("stateless: a count that comes inside the wait ends the step on the count, as before (#550)", async () => {
  const list = wire5().slice(0, -24)
  const { how, events, notes } = await run5(open([...list, bin(1, bin(27, uint(1, 2)))].map((data) => ({ data }))), 60_000)
  expect(how).toBe("ended")
  expect(events.filter((e) => e.tool)).toHaveLength(2)
  expect(notes).toEqual([])
})

test("native: a checkpoint between parallel calls after count-before-calls waits for the remaining calls", async () => {
  const run = owner({ batchWait: 2000 })
  const second = bin(2, message(uint(1, 8), text(15, "exec-c4"), bin(11, mcpArgs("c4"))))
  const frames = [
    bin(1, bin(27, uint(1, 2))),
    callUpdate(7, "c3", MCP),
    callUpdate(2, "c3", MCP),
    bin(2, execMessage("c3")),
    bin(3, state(['{"call":"c3"}'])),
    callUpdate(7, "c4", MCP),
    callUpdate(2, "c4", MCP),
    second,
    bin(3, state(['{"call":"c3"}', '{"call":"c4"}'])),
  ].map((b) => ({ data: envelope(b).subarray(5) }))
  run.pump(open(frames))
  await until(() => run.error || run.state === "awaiting-results")
  expect(run.error).toBeUndefined()
  expect(run.segment.events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file", "read_file"])
  expect(run.segment.events.at(-1).stop).toBe("tool_calls")
})

test("stateless: a checkpoint between parallel calls after count-before-calls waits for the remaining calls", async () => {
  const second = bin(2, message(uint(1, 8), text(15, "exec-c4"), bin(11, mcpArgs("c4"))))
  const frames = [
    bin(1, bin(27, uint(1, 2))),
    callUpdate(7, "c3", MCP),
    callUpdate(2, "c3", MCP),
    bin(2, execMessage("c3")),
    bin(3, state(['{"call":"c3"}'])),
    callUpdate(7, "c4", MCP),
    callUpdate(2, "c4", MCP),
    second,
  ]
  const { how, events, notes } = await stateless(frames)
  expect(how).toBe("ended")
  expect(events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file", "read_file"])
  expect(events.at(-1).stop).toBe("tool_calls")
  expect(notes).toEqual([])
})

test("native and stateless: a checkpoint after count-between-calls waits when a call update follows the count", async () => {
  const second = bin(2, message(uint(1, 8), text(15, "exec-c4"), bin(11, mcpArgs("c4"))))
  const raw = [
    callUpdate(7, "c3", MCP),
    callUpdate(2, "c3", MCP),
    bin(2, execMessage("c3")),
    bin(1, bin(27, uint(1, 2))),
    callUpdate(7, "c4", MCP),
    bin(3, state(['{"call":"c3"}'])),
    callUpdate(2, "c4", MCP),
    second,
  ]
  const run = owner({ batchWait: 2000 })
  run.pump(open(raw.map((b) => ({ data: envelope(b).subarray(5) }))))
  await until(() => run.error || run.state === "awaiting-results")
  expect(run.error).toBeUndefined()
  expect(run.segment.events.filter((e) => e.tool)).toHaveLength(2)

  const { how, events, notes } = await stateless(raw)
  expect(how).toBe("ended")
  expect(events.filter((e) => e.tool)).toHaveLength(2)
  expect(notes).toEqual([])
})

test("StepCalls: an exec that arrives after its update #3 removes it from completedByCursor", () => {
  const s = new StepCalls(nativeFields)
  const uf = (id) => nativeFields(text(1, id))
  s.update(7, uf("c3"))
  expect(s.update(3, uf("c3"))).toBe(true)
  expect(s.completed).toBe(1)
  s.exec(execMessage("c3"))
  expect(s.completed).toBe(0)
})

// ---- plugins#635: get_mcp_tools (ToolCall 44) completed by Cursor after started ----
//
// Three real web-search test traces (aabbccgg, cursor-grok-4.6-xhigh and -high):
// Cursor completes get_mcp_tools_tool_call (ToolCall field 44) by itself after
// sending both partial_tool_call (7) and tool_call_started (2), with no exec;
// and when it does ask the bridge for the tool list, mcp_state_exec_args (exec
// field 36) is 0 bytes and carries no call_id. A step may mix both kinds.
const MCP_LIST = 44 // ToolCall.get_mcp_tools_tool_call
const ufOf = (id, kind) => nativeFields(message(text(1, id), bin(2, toolCall(kind))))
const mcpStateExec = (withId = false, payload = Buffer.alloc(0)) => message(
  ...(withId === true ? [uint(1, 0)] : typeof withId === "number" ? [uint(1, withId)] : []),
  bin(19, span),
  bin(36, payload),
  uint(55, 0),
)
const searchQuery = (id, callId, term = "q") => bin(7, message(uint(1, id), bin(2, bin(1, message(text(1, term), text(2, callId))))))
const writeExec = (id, callId = "ws1", path = "agent-tools/out.txt", content = "x".repeat(600), extra = []) => bin(2, message(
  ...(id != null ? [uint(1, id)] : []),
  bin(3, message(text(1, path), text(2, content), ...(callId ? [text(3, callId)] : []), ...extra)),
  bin(19, span),
  uint(55, 0),
))

test("StepCalls: get_mcp_tools (44) counts after started when no exec[36] answered it, in either arrival order (#635)", () => {
  const s = new StepCalls(nativeFields)
  // started, then completed with no exec: Cursor's own
  expect(s.update(7, ufOf("g1", MCP_LIST))).toBe(false)
  expect(s.update(2, ufOf("g1", MCP_LIST))).toBe(false)
  expect(s.update(3, ufOf("g1", MCP_LIST))).toBe(true)
  expect(s.update(3, ufOf("g1", MCP_LIST))).toBe(false)
  expect(s.completed).toBe(1)
  expect(s.writing).toBe(0)

  // partial -> completed with no started clears writing too
  s.nextStep()
  expect(s.update(7, ufOf("g0", MCP_LIST))).toBe(false)
  expect(s.writing).toBe(1)
  expect(s.update(3, ufOf("g0", MCP_LIST))).toBe(true)
  expect(s.writing).toBe(0)
  expect(s.completed).toBe(1)

  // exec[36] before completed(44): answered by the bridge, not counted again
  s.nextStep()
  s.update(7, ufOf("g2", MCP_LIST))
  s.update(2, ufOf("g2", MCP_LIST))
  s.exec(mcpStateExec(true))
  expect(s.update(3, ufOf("g2", MCP_LIST))).toBe(false)
  expect(s.completed).toBe(0)

  // completed(44) before exec[36]: transiently 1, then offset once exec[36] arrives
  s.nextStep()
  s.update(7, ufOf("g3", MCP_LIST))
  s.update(2, ufOf("g3", MCP_LIST))
  expect(s.update(3, ufOf("g3", MCP_LIST))).toBe(true)
  expect(s.completed).toBe(1)
  s.exec(mcpStateExec())
  expect(s.completed).toBe(0)

  // 492497.json step 4 order: un-exec'd 44 completes first, then exec'd 44 sends
  // exec[36] and completes last — the second completion raises completed from 0 to 1
  s.nextStep()
  s.update(7, ufOf("g4", MCP_LIST))
  s.update(2, ufOf("g4", MCP_LIST))
  expect(s.update(3, ufOf("g4", MCP_LIST))).toBe(true)
  expect(s.completed).toBe(1)
  s.update(7, ufOf("g5", MCP_LIST))
  s.update(2, ufOf("g5", MCP_LIST))
  s.exec(mcpStateExec(true))
  expect(s.completed).toBe(0)
  expect(s.update(3, ufOf("g5", MCP_LIST))).toBe(true)
  expect(s.completed).toBe(1)

  // 0b2165.json step 1 order: exec[36] arrives first, then both 44 completions
  s.nextStep()
  s.update(7, ufOf("g6", MCP_LIST))
  s.update(2, ufOf("g6", MCP_LIST))
  s.exec(mcpStateExec())
  s.update(7, ufOf("g7", MCP_LIST))
  s.update(2, ufOf("g7", MCP_LIST))
  expect(s.update(3, ufOf("g7", MCP_LIST))).toBe(false)
  expect(s.completed).toBe(0)
  expect(s.update(3, ufOf("g6", MCP_LIST))).toBe(true)
  expect(s.completed).toBe(1)

  // nextStep resets 44 and exec[36] state; late completion from earlier step is ignored
  s.nextStep()
  expect(s.completed).toBe(0)
  expect(s.update(3, ufOf("g6", MCP_LIST))).toBe(false)
  expect(s.completed).toBe(0)
  s.update(7, ufOf("g8", MCP_LIST))
  s.update(2, ufOf("g8", MCP_LIST))
  expect(s.update(3, ufOf("g8", MCP_LIST))).toBe(true)
  expect(s.completed).toBe(1)
})

// 2026-11-18T02-25-55-190Z-498524.json (native, cursor-grok-4.6-xhigh):
// steps 1 and 2 answer get_mcp_tools via exec[36]; step 3 completes get_mcp_tools
// on Cursor's side after started (count 1); step 4 emits web_search (18) + MCP
// tool (15) with count 2, where the recorded trace ended on 502 "inconsistent
// native tool count". The refused writeExec and completed(18) after count 2
// follow 2026-12-03's aafbd5.json search step so step 4 finishes its handoff.
test("native: 2026-11-18 trace seals a started get_mcp_tools step without exec before a 2-call step (#635)", async () => {
  const frames = [
    // step 1: 44 with exec[36], count 1
    callUpdate(7, "g1", MCP_LIST),
    callUpdate(2, "g1", MCP_LIST),
    bin(2, mcpStateExec()),
    callUpdate(3, "g1", MCP_LIST),
    bin(1, bin(27, uint(1, 1))),
    // step 2: 44 with exec[36], count 1
    callUpdate(7, "g2", MCP_LIST),
    callUpdate(2, "g2", MCP_LIST),
    bin(2, mcpStateExec(true)),
    callUpdate(3, "g2", MCP_LIST),
    bin(1, bin(27, uint(1, 1))),
    // step 3: 44 completed by Cursor after started (no exec), count 1, checkpoints
    callUpdate(7, "g3", MCP_LIST),
    callUpdate(2, "g3", MCP_LIST),
    callUpdate(3, "g3", MCP_LIST),
    bin(1, bin(27, uint(1, 1))),
    bin(3, state(["g3"])),
    iu(31, message(text(1, "mc3"), uint(2, 100), uint(3, 20))),
    bin(3, state([])),
    // step 4: web_search (18) + caller MCP call (15), count 2, then refused write exec
    callUpdate(7, "ws1", SEARCH),
    callUpdate(2, "ws1", SEARCH),
    searchQuery(0, "ws1"),
    callUpdate(7, "c1", MCP),
    callUpdate(2, "c1", MCP),
    bin(2, execMessage("c1")),
    bin(1, bin(27, uint(1, 2))),
    writeExec(1),
    callUpdate(3, "ws1", SEARCH),
  ].map((b) => ({ data: envelope(b).subarray(5) }))
  const run = owner({ batchWait: 2000 }, { search: true })
  run.pump(open(frames))
  await until(() => run.error || run.state === "awaiting-results")
  expect(run.error).toBeUndefined()
  expect(run.steps).toBe(4)
  expect(run.segment.events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])
  expect(run.segment.events.at(-1).stop).toBe("tool_calls")
})

// 2026-11-18T02-26-19-442Z-0b2165.json (stateless, cursor-grok-4.6-xhigh):
// step 1 makes two get_mcp_tools calls (count 2), only the first with exec[36];
// step 2 emits web_search (18) + MCP tool (15). Before: step 1 left listed=2,
// answered=1 behind, so step 2's MCP exec immediately sealed the step before
// step 2's own count or search completion arrived.
test("stateless: 2026-11-18 trace resets after mixed get_mcp_tools pair instead of sealing next step early (#635)", async () => {
  const step1AndPartialStep2 = [
    callUpdate(7, "g1", MCP_LIST),
    callUpdate(2, "g1", MCP_LIST),
    bin(2, mcpStateExec()),
    callUpdate(7, "g2", MCP_LIST),
    callUpdate(2, "g2", MCP_LIST),
    callUpdate(3, "g2", MCP_LIST),
    callUpdate(3, "g1", MCP_LIST),
    bin(1, bin(27, uint(1, 2))),
    bin(3, state(["g1"])),
    iu(31, message(text(1, "mc1"), uint(2, 100), uint(3, 20))),
    bin(3, state([])),
    // step 2 up to where 0b2165.json ended: no step-2 count and no search completion yet
    callUpdate(7, "ws1", SEARCH),
    callUpdate(2, "ws1", SEARCH),
    searchQuery(0, "ws1"),
    callUpdate(7, "c1", MCP),
    callUpdate(2, "c1", MCP),
    bin(2, execMessage("c1")),
  ]
  const early = await Promise.race([
    (async () => {
      for await (const e of decode(open(step1AndPartialStep2.map((data) => ({ data }))), { send() {}, blobs: new Map(), tools: readFile, estimate: 1, search: () => {}, countWait: 60_000 })) {
        if (e.stop || e.error) return "sealed-early"
      }
      return "closed"
    })(),
    new Promise((r) => setTimeout(() => r("waiting"), 150)),
  ])
  expect(early).toBe("waiting")

  // 0b2165.json ended at c1's exec above; append step 2's count (2) plus
  // aafbd5.json's refused writeExec + completed(18) shape to verify clean handoff
  const full = [
    ...step1AndPartialStep2,
    bin(1, bin(27, uint(1, 2))),
    writeExec(1),
    callUpdate(3, "ws1", SEARCH),
  ]
  const { how, events } = await stateless(full, { search: () => {} })
  expect(how).toBe("ended")
  expect(events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])
  expect(events.at(-1).stop).toBe("tool_calls")
})
// 2026-12-03T08-44-29-006Z-492497.json (cursor-grok-4.6-high):
// step 1: 1× 44 without exec (count 1); steps 2 & 3: web_search (count 1 each);
// step 4: 2× 44 where the un-exec'd 44 completes before the second 44's exec[36],
// then count 2, then the second 44 completes; step 5: web_search (count 1),
// where 492497.json ended on 502. Step 5's tail and step 6's final text/turn-end
// follow 2026-12-03's aafbd5.json so both native and stateless run to the end.
test("native and stateless: 2026-12-03 trace completes all 6 steps without 502 inconsistent native tool count (#635)", async () => {
  const raw = [
    // step 1: 44 without exec, count 1
    callUpdate(7, "g1", MCP_LIST),
    callUpdate(2, "g1", MCP_LIST),
    callUpdate(3, "g1", MCP_LIST),
    bin(1, bin(27, uint(1, 1))),
    bin(3, state(["g1"])),
    iu(31, message(text(1, "mc1"), uint(2, 100), uint(3, 10))),
    bin(3, state([])),
    // step 2: web_search, count 1, refused write exec
    callUpdate(7, "ws1", SEARCH),
    callUpdate(2, "ws1", SEARCH),
    searchQuery(0, "ws1"),
    bin(1, bin(27, uint(1, 1))),
    bin(3, state(["ws1"])),
    writeExec(),
    callUpdate(3, "ws1", SEARCH),
    iu(31, message(text(1, "mc2"), uint(2, 120), uint(3, 15))),
    bin(3, state([])),
    // step 3: web_search, count 1, spill write exec
    callUpdate(7, "ws2", SEARCH),
    callUpdate(2, "ws2", SEARCH),
    searchQuery(1, "ws2"),
    bin(1, bin(27, uint(1, 1))),
    bin(3, state(["ws2"])),
    writeExec(1, "ws2"),
    callUpdate(3, "ws2", SEARCH),
    iu(31, message(text(1, "mc3"), uint(2, 140), uint(3, 15))),
    bin(3, state([])),
    // step 4: 44 #1 completes before 44 #2's exec[36], count 2, then 44 #2 completes
    callUpdate(7, "g2", MCP_LIST),
    callUpdate(2, "g2", MCP_LIST),
    callUpdate(3, "g2", MCP_LIST),
    callUpdate(7, "g3", MCP_LIST),
    callUpdate(2, "g3", MCP_LIST),
    bin(2, mcpStateExec(true)),
    bin(1, bin(27, uint(1, 2))),
    callUpdate(3, "g3", MCP_LIST),
    bin(3, state(["g3"])),
    iu(31, message(text(1, "mc4"), uint(2, 160), uint(3, 12))),
    bin(3, state([])),
    // step 5: web_search, count 1, spill write exec
    callUpdate(7, "ws3", SEARCH),
    callUpdate(2, "ws3", SEARCH),
    searchQuery(2, "ws3"),
    bin(1, bin(27, uint(1, 1))),
    writeExec(2, "ws3"),
    callUpdate(3, "ws3", SEARCH),
    iu(31, message(text(1, "mc5"), uint(2, 180), uint(3, 15))),
    bin(3, state([])),
    // step 6: final text + turn end
    iu(1, text(1, "answered")),
    iu(31, message(text(1, "mc6"), uint(2, 200), uint(3, 25))),
    iu(14, message(uint(1, 900), uint(2, 92))),
  ]
  const nativeStream = [
    ...raw.map((b) => ({ data: envelope(b).subarray(5) })),
    { end: true, data: Buffer.from("{}") },
  ]
  const run = owner({ batchWait: 2000, drain: 10 }, { search: true })
  run.pump(open(nativeStream))
  await until(() => run.error || run.state === "complete")
  expect(run.error).toBeUndefined()
  expect(run.steps).toBe(6)
  expect(run.segment.content).toBe("answered")
  expect(run.segment.events.at(-1).stop).toBe("stop")

  const statelessStream = [...raw.map((data) => ({ data })), { end: true, data: Buffer.from("{}") }]
  const events = []
  for await (const e of decode(open(statelessStream), { send() {}, blobs: new Map(), tools: readFile, estimate: 1, search: () => {} })) events.push(e)
  expect(events.find((e) => e.error)).toBeUndefined()
  expect(events.filter((e) => e.text).map((e) => e.text).join("")).toBe("answered")
  expect(events.at(-1).stop).toBe("stop")
})

// ---- plugins#635 part 2: web_search spill write_args and completed(18) accounting ----

test("StepCalls.searchWrite matches any WriteArgs carrying a known web_search tool_call_id (#635)", () => {
  const s = new StepCalls(nativeFields)
  s.update(7, ufOf("ws1", SEARCH))
  s.update(2, ufOf("ws1", SEARCH))
  s.update(7, ufOf("c1", MCP))
  s.update(2, ufOf("c1", MCP))

  // Active search tool_call_id + empty exec_id matches regardless of path format,
  // even when ExecServerMessage carries an unknown future metadata field (uint(99, 1))
  const ok = s.searchWrite(message(uint(1, 3), bin(3, message(text(1, "agent-tools/p1.txt"), text(2, "line1\nline2"), text(3, "ws1"))), bin(19, span), uint(55, 0), uint(99, 1)))
  expect(ok).toEqual({ path: "agent-tools/p1.txt" })
  for (const otherPath of ["README.md", "/tmp/agent-tools/p1.txt", "agent-tools/sub/p1.txt", ""]) {
    expect(s.searchWrite(message(bin(3, message(text(1, otherPath), text(2, "x"), text(3, "ws1")))))).toEqual({ path: otherPath })
  }

  // Non-search tool_call_id, missing tool_call_id, non-empty exec_id, or MCP envelope -> null
  expect(s.searchWrite(message(bin(3, message(text(1, "agent-tools/p1.txt"), text(2, "x"), text(3, "c1")))))).toBeNull()
  expect(s.searchWrite(message(bin(3, message(text(1, "agent-tools/p1.txt"), text(2, "x"), text(3, "unknown")))))).toBeNull()
  expect(s.searchWrite(message(bin(3, message(text(1, "agent-tools/p1.txt"), text(2, "x")))))).toBeNull()
  expect(s.searchWrite(message(text(15, "exec-1"), bin(3, message(text(1, "agent-tools/p1.txt"), text(2, "x"), text(3, "ws1")))))).toBeNull()
  expect(s.searchWrite(message(bin(11, mcpArgs("c1")), bin(3, message(text(1, "agent-tools/p1.txt"), text(2, "x"), text(3, "ws1")))))).toBeNull()

  // Kept across nextStep so a late spill write after sealBatch doesn't count
  // against the next step, while a late completed(18) is still ignored via partial
  s.nextStep()
  expect(s.searchWrite(message(bin(3, message(text(1, "/abs/late.txt"), text(2, "x"), text(3, "ws1")))))).toEqual({ path: "/abs/late.txt" })
  expect(s.update(3, ufOf("ws1", SEARCH))).toBe(false)
})

test("native and stateless: 0-write web_search ('No results found') seals on completed(18) (#635)", async () => {
  const raw = [
    callUpdate(7, "ws0", SEARCH),
    callUpdate(2, "ws0", SEARCH),
    searchQuery(0, "ws0", "no-hits"),
    bin(1, bin(27, uint(1, 1))),
    callUpdate(3, "ws0", SEARCH),
    iu(31, message(text(1, "mc1"), uint(2, 100), uint(3, 10))),
    iu(1, text(1, "No matching posts found.")),
    iu(31, message(text(1, "mc2"), uint(2, 140), uint(3, 12))),
    iu(14, message(uint(1, 240), uint(2, 22))),
  ]
  const run = owner({ batchWait: 200, drain: 10 }, { search: true })
  run.pump(open([...raw.map((b) => ({ data: envelope(b).subarray(5) })), { end: true, data: Buffer.from("{}") }]))
  await until(() => run.error || run.state === "complete")
  expect(run.error).toBeUndefined()
  expect(run.steps).toBe(2)
  expect(run.segment.content).toBe("No matching posts found.")

  const events = []
  for await (const e of decode(open([...raw.map((data) => ({ data })), { end: true, data: Buffer.from("{}") }]), { send() {}, blobs: new Map(), tools: readFile, estimate: 1, search: () => {} })) events.push(e)
  expect(events.find((e) => e.error)).toBeUndefined()
  expect(events.filter((e) => e.text).map((e) => e.text).join("")).toBe("No matching posts found.")
  expect(events.at(-1).stop).toBe("stop")
})

test("native and stateless: single web_search with 2 spill writes answers WriteResult.rejected, resets batchWait, and counts once (#635)", async () => {
  const sentNative = []
  const pool = new NativeSessionPool({ ...NATIVE_LIMITS, batchWait: 120, drain: 10 })
  pools.push(pool)
  const prepared = pool.prepare("synthetic-token", { model: "synthetic-model", messages: [{ role: "user", content: "synthetic" }] }, "synthetic-session", readFile)
  const run = pool.create(prepared, { id: "synthetic-model", maxMode: false, params: [] }, _internal, { search: true })
  run.chatTools = readFile
  run.bind({ send(b) { sentNative.push(b) }, close() {} }, new Map(), 11)

  // Timed stream: count=1 arrives at t=0, write #1 at t=70ms, write #2 at t=140ms,
  // completed(18) at t=200ms — total 200ms > batchWait (120ms), proving each spill
  // write resets batchWait without exceeding expected=1.
  const head = [
    callUpdate(7, "ws1", SEARCH),
    callUpdate(2, "ws1", SEARCH),
    searchQuery(0, "ws1", "bun 1.4.5"),
    bin(1, bin(27, uint(1, 1))),
  ]
  const w1 = writeExec(0, "ws1", "agent-tools/a.txt", "alpha\nbeta")
  const w2 = writeExec(1, "ws1", "agent-tools/b.txt", "gamma\ndelta\nepsilon")
  const tail = [
    callUpdate(3, "ws1", SEARCH),
    iu(31, message(text(1, "mc1"), uint(2, 100), uint(3, 10))),
    iu(1, text(1, "Bun v1.4.5")),
    iu(31, message(text(1, "mc2"), uint(2, 200), uint(3, 15))),
    iu(14, message(uint(1, 300), uint(2, 25))),
  ]
  async function* timedNative() {
    for (const b of head) yield { data: envelope(b).subarray(5) }
    await new Promise((r) => setTimeout(r, 70))
    yield { data: envelope(w1).subarray(5) }
    await new Promise((r) => setTimeout(r, 70))
    yield { data: envelope(w2).subarray(5) }
    await new Promise((r) => setTimeout(r, 60))
    for (const b of tail) yield { data: envelope(b).subarray(5) }
    yield { end: true, data: Buffer.from("{}") }
  }
  run.pump(timedNative())
  await until(() => run.error || run.state === "complete")
  expect(run.error).toBeUndefined()
  expect(run.steps).toBe(2)
  expect(run.segment.content).toBe("Bun v1.4.5")
  // No unavailable refusals (AgentClientMessage field 5 -> field 2)
  const outFields = sentNative.map((b) => nativeFields(b))
  expect(outFields.some((fs) => fs.some((f) => f.num === 5 && nativeFields(f.data).some((c) => c.num === 2)))).toBe(false)
  // Two WriteResult.rejected replies (AgentClientMessage field 2 -> ExecClientMessage field 3 -> WriteResult field 6)
  const isRejectedWrite = (fs) => fs.some((f) => f.num === 2 && nativeFields(f.data).some((c) => c.num === 3 && nativeFields(c.data).some((r) => r.num === 6)))
  expect(outFields.filter(isRejectedWrite)).toHaveLength(2)

  const sentStateless = []
  const rawAll = [...head, w1, w2, ...tail]
  const events = []
  for await (const e of decode(open([...rawAll.map((data) => ({ data })), { end: true, data: Buffer.from("{}") }]), { send(b) { sentStateless.push(b) }, blobs: new Map(), tools: readFile, estimate: 1, search: () => {} })) events.push(e)
  expect(events.find((e) => e.error)).toBeUndefined()
  expect(events.filter((e) => e.text).map((e) => e.text).join("")).toBe("Bun v1.4.5")
  const slFields = sentStateless.map((b) => nativeFields(b))
  expect(slFields.filter(isRejectedWrite)).toHaveLength(2)
})

test("native and stateless: 3 parallel web_search calls finishing out of order seal only after all 3 complete (#635)", async () => {
  const raw = [
    callUpdate(7, "ws0", SEARCH), callUpdate(2, "ws0", SEARCH), searchQuery(0, "ws0", "bun"),
    callUpdate(7, "ws1", SEARCH), callUpdate(2, "ws1", SEARCH), searchQuery(1, "ws1", "deno"),
    callUpdate(7, "ws2", SEARCH), callUpdate(2, "ws2", SEARCH), searchQuery(2, "ws2", "rust"),
    bin(1, bin(27, uint(1, 3))),
    // Out-of-order completion: ws0 (2 spills), ws2 (0 spills), ws1 (1 spill)
    writeExec(0, "ws0", "agent-tools/bun-1.txt", "bun 1.4.5"),
    writeExec(1, "ws0", "agent-tools/bun-2.txt", "bun changelog"),
    callUpdate(3, "ws0", SEARCH),
    callUpdate(3, "ws2", SEARCH),
    writeExec(2, "ws1", "agent-tools/deno.txt", "deno 2.9.8"),
    callUpdate(3, "ws1", SEARCH),
    iu(31, message(text(1, "mc1"), uint(2, 300), uint(3, 30))),
    iu(1, text(1, "Bun, Deno, Rust")),
    iu(31, message(text(1, "mc2"), uint(2, 600), uint(3, 20))),
    iu(14, message(uint(1, 900), uint(2, 50))),
  ]
  const sentNative = []
  const pool = new NativeSessionPool({ ...NATIVE_LIMITS, batchWait: 2000, drain: 10 })
  pools.push(pool)
  const prepared = pool.prepare("synthetic-token", { model: "synthetic-model", messages: [{ role: "user", content: "synthetic" }] }, "synthetic-session", readFile)
  const run = pool.create(prepared, { id: "synthetic-model", maxMode: false, params: [] }, _internal, { search: true })
  run.chatTools = readFile
  run.bind({ send(b) { sentNative.push(b) }, close() {} }, new Map(), 11)
  run.pump(open([...raw.map((b) => ({ data: envelope(b).subarray(5) })), { end: true, data: Buffer.from("{}") }]))
  await until(() => run.error || run.state === "complete")
  expect(run.error).toBeUndefined()
  expect(run.steps).toBe(2)
  expect(run.segment.content).toBe("Bun, Deno, Rust")
  expect(sentNative.map((b) => nativeFields(b)).filter((fs) => fs.some((f) => f.num === 2 && nativeFields(f.data).some((c) => c.num === 3)))).toHaveLength(3)

  const sentStateless = []
  const events = []
  for await (const e of decode(open([...raw.map((data) => ({ data })), { end: true, data: Buffer.from("{}") }]), { send(b) { sentStateless.push(b) }, blobs: new Map(), tools: readFile, estimate: 1, search: () => {} })) events.push(e)
  expect(events.find((e) => e.error)).toBeUndefined()
  expect(events.filter((e) => e.text).map((e) => e.text).join("")).toBe("Bun, Deno, Rust")
  expect(sentStateless.map((b) => nativeFields(b)).filter((fs) => fs.some((f) => f.num === 2 && nativeFields(f.data).some((c) => c.num === 3)))).toHaveLength(3)
})

test("native and stateless: mixed web_search + caller MCP call waits past spill write for completed(18), and refuses non-search writes (#635)", async () => {
  const beforeComplete = [
    callUpdate(7, "ws1", SEARCH),
    callUpdate(2, "ws1", SEARCH),
    searchQuery(0, "ws1", "mixed"),
    callUpdate(7, "c1", MCP),
    callUpdate(2, "c1", MCP),
    bin(2, execMessage("c1")),
    bin(1, bin(27, uint(1, 2))),
    writeExec(0, "ws1", "agent-tools/mixed.txt", "spilled page"),
  ]
  // Stateless must NOT seal at writeExec before completed(18) arrives
  const early = await Promise.race([
    (async () => {
      for await (const e of decode(open(beforeComplete.map((data) => ({ data }))), { send() {}, blobs: new Map(), tools: readFile, estimate: 1, search: () => {} })) {
        if (e.stop || e.error) return "sealed-early"
      }
      return "closed"
    })(),
    new Promise((r) => setTimeout(() => r("waiting"), 120)),
  ])
  expect(early).toBe("waiting")

  // Native also stays running after writeExec, then seals once completed(18) arrives
  let releaseComplete
  const gate = new Promise((r) => { releaseComplete = r })
  async function* gatedNative() {
    for (const b of beforeComplete) yield { data: envelope(b).subarray(5) }
    await gate
    yield { data: envelope(callUpdate(3, "ws1", SEARCH)).subarray(5) }
    await new Promise(() => {})
  }
  const run = owner({ batchWait: 2000 }, { search: true })
  run.pump(gatedNative())
  await new Promise((r) => setTimeout(r, 80))
  expect(run.state).toBe("running")
  releaseComplete()
  await until(() => run.error || run.state === "awaiting-results")
  expect(run.error).toBeUndefined()
  expect(run.segment.events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])

  // Unrelated write (outside agent-tools/) is still refused as unavailable
  const sent = []
  const refusedFrames = [
    writeExec(7, "other", "README.md", "nope"),
    callUpdate(7, "c1", MCP),
    callUpdate(2, "c1", MCP),
    bin(2, execMessage("c1")),
    bin(1, bin(27, uint(1, 2))),
  ]
  const { how } = await stateless(refusedFrames, { send(b) { sent.push(b) }, search: () => {} })
  expect(how).toBe("ended")
  expect(sent.some((b) => nativeFields(b).some((f) => f.num === 5 && nativeFields(f.data).some((c) => c.num === 2)))).toBe(true)

  // With search off, even a matching agent-tools/ write is refused
  const offSent = []
  const offFrames = [
    callUpdate(7, "ws1", SEARCH),
    callUpdate(2, "ws1", SEARCH),
    writeExec(8, "ws1", "agent-tools/off.txt", "nope"),
    callUpdate(7, "c1", MCP),
    callUpdate(2, "c1", MCP),
    bin(2, execMessage("c1")),
    bin(1, bin(27, uint(1, 2))),
  ]
  const offRes = await stateless(offFrames, { send(b) { offSent.push(b) } })
  expect(offRes.how).toBe("ended")
  expect(offSent.some((b) => nativeFields(b).some((f) => f.num === 5 && nativeFields(f.data).some((c) => c.num === 2)))).toBe(true)
})

test("native and stateless: a late spill write from step 1 arriving during step 2's MCP call never exceeds step 2's declared count (#635)", async () => {
  const raw = [
    // step 1: web_search seals on count=1 + completed(18)
    callUpdate(7, "ws1", SEARCH),
    callUpdate(2, "ws1", SEARCH),
    searchQuery(0, "ws1", "late-spill"),
    bin(1, bin(27, uint(1, 1))),
    callUpdate(3, "ws1", SEARCH),
    // step 2: late spill write from step 1's ws1 arrives alongside caller MCP call (count=1)
    writeExec(0, "ws1", "agent-tools/late.txt", "late page"),
    callUpdate(7, "c1", MCP),
    callUpdate(2, "c1", MCP),
    bin(2, execMessage("c1")),
    bin(1, bin(27, uint(1, 1))),
  ]
  const run = owner({ batchWait: 2000 }, { search: true })
  run.pump(open(raw.map((b) => ({ data: envelope(b).subarray(5) }))))
  await until(() => run.error || run.state === "awaiting-results")
  expect(run.error).toBeUndefined()
  expect(run.steps).toBe(2)
  expect(run.segment.events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])

  const { how, events } = await stateless(raw, { search: () => {} })
  expect(how).toBe("ended")
  expect(events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])
})

test("StepCalls and exec ignore ExecServerMessage metadata (#55, #57-#59) alongside mcp_args (#11)", () => {
  const s = new StepCalls(fields)
  const mcpArgs = pb().str(1, "tools-read_file").str(3, "call_meta_1").str(4, "tools").str(5, "read_file").done()
  const execMsg = pb()
    .varint(1, 7)
    .str(15, "exec-meta-1")
    .varint(55, 1)
    .str(57, "machine-host-utf8-abc")
    .varint(58, 1)
    .varint(59, 1)
    .bytes(11, mcpArgs)
    .done()
  s.update(7, fields(pb().str(1, "call_meta_1").bytes(2, pb().bytes(15, pb().done()).done()).done()))
  s.exec(execMsg)
  expect(s.execs.has("call_meta_1")).toBe(true)
  expect(s.pendingMcp).toBe(0)

  const refused = new Map()
  const sent = []
  const call = _internal.exec(execMsg, [{ name: "read_file" }], (b) => sent.push(b), () => {}, refused)
  expect(call).toEqual({ id: "call_meta_1", name: "read_file", args: "{}" })
  expect(refused.size).toBe(0)
  expect(sent.length).toBe(0)

  const nativeCall = _internal.exec(execMsg, [{ name: "read_file" }], (b) => sent.push(b), () => {}, refused, true)
  expect(nativeCall).toEqual({ requestID: 7, execID: "exec-meta-1", nativeID: "call_meta_1", name: "read_file", args: "{}" })
  expect(refused.size).toBe(0)
})

test("StepCalls.writing stays non-zero for a started web_search so countWait does not cut the step early (#635)", async () => {
  const s = new StepCalls(nativeFields)
  // A caller MCP call leaves writing once started(2) arrives, whereas a started
  // web_search(18) keeps running on Cursor's side until completed(3).
  s.update(7, ufOf("c1", MCP))
  expect(s.writing).toBe(1)
  s.update(2, ufOf("c1", MCP))
  expect(s.writing).toBe(0)

  s.update(7, ufOf("ws1", SEARCH))
  expect(s.writing).toBe(1)
  s.update(2, ufOf("ws1", SEARCH))
  expect(s.writing).toBe(1)
  s.update(3, ufOf("ws1", SEARCH))
  expect(s.writing).toBe(0)

  // Stateless decode with short countWait: c1 is already out and ws1 is started(2)
  // with only heartbeats for > countWait before ws1 completes and count=2 arrives.
  const head = [
    callUpdate(7, "c1", MCP),
    callUpdate(2, "c1", MCP),
    bin(2, execMessage("c1")),
    callUpdate(7, "ws1", SEARCH),
    callUpdate(2, "ws1", SEARCH),
    searchQuery(0, "ws1", "still-running"),
  ]
  const beat = iu(13, Buffer.alloc(0))
  const tail = [
    callUpdate(3, "ws1", SEARCH),
    bin(1, bin(27, uint(1, 2))),
  ]
  let sawCompleted = false
  async function* slowSearch() {
    for (const data of head) yield { data }
    await new Promise((r) => setTimeout(r, 45))
    yield { data: beat }
    await new Promise((r) => setTimeout(r, 45))
    sawCompleted = true
    for (const data of tail) yield { data }
    await new Promise(() => {})
  }
  const events = []
  for await (const e of decode(slowSearch(), { send() {}, blobs: new Map(), tools: readFile, estimate: 1, search: () => {}, countWait: 50 })) events.push(e)
  expect(sawCompleted).toBe(true)
  expect(events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])
  expect(events.at(-1).stop).toBe("tool_calls")
})

test("native and stateless: writes carrying a search id outside agent-tools/ also answer WriteResult.rejected without counting twice or sealing early (#635)", async () => {
  const beforeComplete = [
    callUpdate(7, "ws1", SEARCH),
    callUpdate(2, "ws1", SEARCH),
    searchQuery(0, "ws1", "other-path"),
    callUpdate(7, "c1", MCP),
    callUpdate(2, "c1", MCP),
    bin(2, execMessage("c1")),
    bin(1, bin(27, uint(1, 2))),
    writeExec(0, "ws1", "/tmp/outside-agent-tools.txt", "spilled"),
  ]
  const isUnavailable = (b) => nativeFields(b).some((f) => f.num === 5 && nativeFields(f.data).some((c) => c.num === 2))
  const rejectedPath = (b) => {
    for (const f of nativeFields(b)) if (f.num === 2) {
      for (const c of nativeFields(f.data)) if (c.num === 3) {
        for (const r of nativeFields(c.data)) if (r.num === 6) {
          return nativeFields(r.data).find((p) => p.num === 1)?.data.toString("utf8") ?? null
        }
      }
    }
    return null
  }

  // Stateless: answers WriteResult.rejected echoing the path, waits for
  // completed(18) rather than sealing on the write, and counts the search once
  const sentStateless = []
  let releaseStateless
  const gateStateless = new Promise((r) => { releaseStateless = r })
  const slTask = (async () => {
    const out = []
    for await (const e of decode((async function* () {
      for (const data of beforeComplete) yield { data }
      await gateStateless
      yield { data: callUpdate(3, "ws1", SEARCH) }
      await new Promise(() => {})
    })(), { send(b) { sentStateless.push(b) }, blobs: new Map(), tools: readFile, estimate: 1, search: () => {} })) out.push(e)
    return out
  })()
  let slDone = false
  slTask.then(() => { slDone = true })
  await until(() => sentStateless.map(rejectedPath).filter((p) => p !== null).length === 1)
  expect(sentStateless.map(rejectedPath).filter((p) => p !== null)).toEqual(["/tmp/outside-agent-tools.txt"])
  expect(sentStateless.some(isUnavailable)).toBe(false)
  await new Promise((r) => setTimeout(r, 40))
  expect(slDone).toBe(false)
  releaseStateless()
  const slEvents = await slTask
  expect(slEvents.at(-1).stop).toBe("tool_calls")

  // Native: same single-search + late write across steps answers WriteResult.rejected
  // and never exceeds expected or seals before completed(18)
  const sentNative = []
  const pool = new NativeSessionPool({ ...NATIVE_LIMITS, batchWait: 2000 })
  pools.push(pool)
  const prepared = pool.prepare("synthetic-token", { model: "synthetic-model", messages: [{ role: "user", content: "synthetic" }] }, "synthetic-session", readFile)
  const run = pool.create(prepared, { id: "synthetic-model", maxMode: false, params: [] }, _internal, { search: true })
  run.chatTools = readFile
  run.bind({ send(b) { sentNative.push(b) }, close() {} }, new Map(), 11)
  let releaseNative
  const gateNative = new Promise((r) => { releaseNative = r })
  run.pump((async function* () {
    // step 1: search with arbitrary-path write + completed(18), count=1
    yield { data: envelope(callUpdate(7, "ws0", SEARCH)).subarray(5) }
    yield { data: envelope(callUpdate(2, "ws0", SEARCH)).subarray(5) }
    yield { data: envelope(searchQuery(0, "ws0", "step1")).subarray(5) }
    yield { data: envelope(bin(1, bin(27, uint(1, 1)))).subarray(5) }
    yield { data: envelope(writeExec(0, "ws0", "/abs/spill.txt", "data")).subarray(5) }
    yield { data: envelope(callUpdate(3, "ws0", SEARCH)).subarray(5) }
    // step 2: late write from ws0 + active ws1 write + caller MCP c1 (count=2)
    yield { data: envelope(writeExec(1, "ws0", "/abs/late.txt", "late")).subarray(5) }
    for (const b of beforeComplete) yield { data: envelope(b).subarray(5) }
    await gateNative
    yield { data: envelope(callUpdate(3, "ws1", SEARCH)).subarray(5) }
    await new Promise(() => {})
  })())
  await until(() => sentNative.map(rejectedPath).filter((p) => p !== null).length === 3)
  expect(sentNative.map(rejectedPath).filter((p) => p !== null)).toEqual(["/abs/spill.txt", "/abs/late.txt", "/tmp/outside-agent-tools.txt"])
  expect(sentNative.some(isUnavailable)).toBe(false)
  await new Promise((r) => setTimeout(r, 40))
  expect(run.state).toBe("running")
  releaseNative()
  await until(() => run.error || run.state === "awaiting-results")
  expect(run.error).toBeUndefined()
  expect(run.steps).toBe(2)
  expect(run.segment.events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])

  // 1 search + 2 caller tools (count = 3): c1, arbitrary-path write carrying
  // ws1's id, completed(18), then c2. Proves the write + completion never
  // double-count to seal the 3-call batch before c2 arrives.
  const threeCallFrames = [
    callUpdate(7, "ws1", SEARCH),
    callUpdate(2, "ws1", SEARCH),
    searchQuery(0, "ws1", "three-calls"),
    callUpdate(7, "c1", MCP),
    callUpdate(2, "c1", MCP),
    bin(2, message(uint(1, 10), bin(11, mcpArgs("c1")), text(15, "exec-c1"), bin(19, span), uint(55, 0))),
    bin(1, bin(27, uint(1, 3))),
    writeExec(11, "ws1", "/abs/refused.txt", "spilled"),
    callUpdate(3, "ws1", SEARCH),
    callUpdate(7, "c2", MCP),
    callUpdate(2, "c2", MCP),
    bin(2, message(uint(1, 12), bin(11, mcpArgs("c2")), text(15, "exec-c2"), bin(19, span), uint(55, 0))),
  ]
  const run3 = owner({ batchWait: 2000 }, { search: true })
  run3.pump(open(threeCallFrames.map((b) => ({ data: envelope(b).subarray(5) }))))
  await until(() => run3.error || run3.state === "awaiting-results")
  expect(run3.error).toBeUndefined()
  expect(run3.segment.calls.map((c) => c.nativeID)).toEqual(["c1", "c2"])

  const sl3 = await stateless(threeCallFrames, { search: () => {} })
  expect(sl3.how).toBe("ended")
  expect(sl3.events.filter((e) => e.tool).map((e) => e.tool.id)).toEqual(["c1", "c2"])
})

test("native and stateless: parallel web_search (18) + web_fetch (37) with spill writes approve both queries and count each completion once (#635)", async () => {
  const FETCH = 37
  const fetchQuery = (id, callId, url = "https://example.com") => bin(7, message(uint(1, id), bin(9, bin(1, message(text(1, url), text(2, callId))))))
  const raw = [
    callUpdate(7, "ws1", SEARCH), callUpdate(2, "ws1", SEARCH), searchQuery(0, "ws1", "bun 1.4.5"),
    callUpdate(7, "wf1", FETCH), callUpdate(2, "wf1", FETCH), fetchQuery(1, "wf1", "https://bun.com/blog/bun-v1.4.5"),
    bin(1, bin(27, uint(1, 2))),
    writeExec(0, "ws1", "agent-tools/search.txt", "search page"),
    writeExec(1, "wf1", "agent-tools/fetch.txt", "fetched page"),
    callUpdate(3, "wf1", FETCH),
    callUpdate(3, "ws1", SEARCH),
    iu(31, message(text(1, "mc1"), uint(2, 200), uint(3, 20))),
    iu(1, text(1, "Dylan Conway — Security")),
    iu(31, message(text(1, "mc2"), uint(2, 300), uint(3, 15))),
    iu(14, message(uint(1, 500), uint(2, 35))),
  ]
  const sentNative = []
  const pool = new NativeSessionPool({ ...NATIVE_LIMITS, batchWait: 2000, drain: 10 })
  pools.push(pool)
  const prepared = pool.prepare("synthetic-token", { model: "synthetic-model", messages: [{ role: "user", content: "synthetic" }] }, "synthetic-session", readFile)
  const run = pool.create(prepared, { id: "synthetic-model", maxMode: false, params: [] }, _internal, { search: true })
  run.chatTools = readFile
  run.bind({ send(b) { sentNative.push(b) }, close() {} }, new Map(), 11)
  run.pump(open([...raw.map((b) => ({ data: envelope(b).subarray(5) })), { end: true, data: Buffer.from("{}") }]))
  await until(() => run.error || run.state === "complete")
  expect(run.error).toBeUndefined()
  expect(run.steps).toBe(2)
  expect(run.segment.content).toBe("Dylan Conway — Security")
  const outNative = sentNative.map((b) => nativeFields(b))
  // 1 web_search_request_response (2), 1 web_fetch_request_response (9), 2 WriteResult.rejected
  expect(outNative.filter((fs) => fs.some((f) => f.num === 6 && nativeFields(f.data).some((c) => c.num === 2)))).toHaveLength(1)
  expect(outNative.filter((fs) => fs.some((f) => f.num === 6 && nativeFields(f.data).some((c) => c.num === 9)))).toHaveLength(1)
  expect(outNative.filter((fs) => fs.some((f) => f.num === 2 && nativeFields(f.data).some((c) => c.num === 3 && nativeFields(c.data).some((r) => r.num === 6))))).toHaveLength(2)

  const sentStateless = []
  const events = []
  for await (const e of decode(open([...raw.map((data) => ({ data })), { end: true, data: Buffer.from("{}") }]), { send(b) { sentStateless.push(b) }, blobs: new Map(), tools: readFile, estimate: 1, search: () => {} })) events.push(e)
  expect(events.find((e) => e.error)).toBeUndefined()
  expect(events.filter((e) => e.text).map((e) => e.text).join("")).toBe("Dylan Conway — Security")
  const outStateless = sentStateless.map((b) => nativeFields(b))
  expect(outStateless.filter((fs) => fs.some((f) => f.num === 6 && nativeFields(f.data).some((c) => c.num === 2)))).toHaveLength(1)
  expect(outStateless.filter((fs) => fs.some((f) => f.num === 6 && nativeFields(f.data).some((c) => c.num === 9)))).toHaveLength(1)
  expect(outStateless.filter((fs) => fs.some((f) => f.num === 2 && nativeFields(f.data).some((c) => c.num === 3 && nativeFields(c.data).some((r) => r.num === 6))))).toHaveLength(2)
})

test("native: NativeSession defaults to search off when options are omitted (#9027)", async () => {
  const frames = [
    callUpdate(7, "ws1", SEARCH),
    callUpdate(2, "ws1", SEARCH),
    searchQuery(0, "ws1", "unasked"),
  ].map((b) => ({ data: envelope(b).subarray(5) }))
  const run = owner({ batchWait: 2000 })
  expect(run.search).toBe(false)
  run.pump(open(frames))
  await until(() => run.error)
  expect(run.error.status).toBe(502)
  expect(run.error.message).toContain("unsupported native interaction query")
})

test("StepCalls: countedSearches holds re-announced search ids across steps (#9584)", () => {
  const FETCH = 37
  const s = new StepCalls(nativeFields)

  // One search id completed twice counts once; fetch (37) is excluded; drained count reads 0.
  s.update(7, ufOf("ws1", SEARCH))
  s.update(2, ufOf("ws1", SEARCH))
  expect(s.update(3, ufOf("ws1", SEARCH))).toBe(true)
  expect(s.update(3, ufOf("ws1", SEARCH))).toBe(false)
  s.update(7, ufOf("wf1", FETCH))
  s.update(2, ufOf("wf1", FETCH))
  expect(s.update(3, ufOf("wf1", FETCH))).toBe(true)
  expect(s.completed).toBe(2)
  expect(s.takeSearches()).toBe(1)
  expect(s.takeSearches()).toBe(0)

  // Re-announcing an already-counted search id (7, then 3) in a later step of the same Run does not count again.
  s.nextStep()
  s.update(7, ufOf("ws1", SEARCH))
  s.update(2, ufOf("ws1", SEARCH))
  expect(s.update(3, ufOf("ws1", SEARCH))).toBe(true)
  expect(s.takeSearches()).toBe(0)
  s.update(7, ufOf("ws2", SEARCH))
  expect(s.update(3, ufOf("ws2", SEARCH))).toBe(true)
  expect(s.takeSearches()).toBe(1)
})

test("StepCalls: rejectSearch skips searches whose query was rejected for missing arguments (#9584)", () => {
  const s = new StepCalls(nativeFields)

  // A search whose query was rejected for missing arguments still seals the step (byCursor) without counting.
  s.update(7, ufOf("ws_rej", SEARCH))
  s.update(2, ufOf("ws_rej", SEARCH))
  s.rejectSearch()
  expect(s.update(3, ufOf("ws_rej", SEARCH))).toBe(true)
  expect(s.completed).toBe(1)
  expect(s.takeSearches()).toBe(0)

  // Re-announcing that rejected search id in a later step still does not count; parallel 1 rejected + 1 approved counts 1.
  s.nextStep()
  s.update(7, ufOf("ws_rej", SEARCH))
  expect(s.update(3, ufOf("ws_rej", SEARCH))).toBe(true)
  expect(s.takeSearches()).toBe(0)
  s.update(7, ufOf("ws_p1", SEARCH))
  s.update(7, ufOf("ws_p2", SEARCH))
  s.rejectSearch()
  expect(s.update(3, ufOf("ws_p1", SEARCH))).toBe(true)
  expect(s.update(3, ufOf("ws_p2", SEARCH))).toBe(true)
  expect(s.takeSearches()).toBe(1)

  // An uncompleted rejection does not carry across nextStep() to subtract from a later step's valid search.
  s.rejectSearch()
  s.nextStep()
  s.update(7, ufOf("ws_after", SEARCH))
  expect(s.update(3, ufOf("ws_after", SEARCH))).toBe(true)
  // An exec carrying a previously rejected search id does not decrement a counted search's replySearches.
  s.exec(execMessage("ws_rej"))
  expect(s.takeSearches()).toBe(1)
})

// ---- Cursor search cards (magpie_search) -----------------------------------

const wsRef = ({ title = "", url = "", chunk = "" }) => message(
  ...(title ? [text(1, title)] : []),
  ...(url ? [text(2, url)] : []),
  ...(chunk ? [text(3, chunk)] : []),
)
const wsTool = ({ term, callId, refs, error, rejected, omitArgs = false, omitResult = false } = {}) => {
  const parts = []
  if (!omitArgs && (term != null || callId != null)) {
    parts.push(bin(1, message(...(term != null ? [text(1, term)] : []), ...(callId != null ? [text(2, callId)] : []))))
  }
  if (!omitResult) {
    if (error != null) parts.push(bin(2, bin(2, text(1, error))))
    else if (rejected != null) parts.push(bin(2, bin(3, text(1, rejected))))
    else if (refs != null) parts.push(bin(2, bin(1, message(...refs.map((r) => bin(1, wsRef(r)))))))
  }
  return bin(18, message(...parts))
}
const wsUpdate = (id, opts) => nativeFields(message(text(1, id), bin(2, wsTool(opts))))

test("StepCalls: extracts search card query, filtered hits, and 150-char cited_text from tool_call_completed (18)", () => {
  const s = new StepCalls(nativeFields)
  const longChunk = "  " + "中".repeat(160) + "  "
  s.update(7, wsUpdate("ws1", { term: "go 1.25", callId: "ws1", omitResult: true }))
  s.update(2, wsUpdate("ws1", { term: "go 1.25", callId: "ws1", omitResult: true }))
  expect(s.takeSearch()).toBeNull()
  expect(s.update(3, wsUpdate("ws1", {
    term: "go 1.25 release",
    callId: "ws1",
    refs: [
      { title: "Go 1.25", url: "https://go.dev/doc/go1.25", chunk: longChunk },
      { title: "No URL", url: "", chunk: "dropped" },
      { title: "Plain", url: "https://go.dev/dl/", chunk: "   " },
    ],
  }))).toBe(true)
  expect(s.takeSearches()).toBe(1)
  expect(s.takeSearch()).toEqual({
    query: "go 1.25 release",
    hits: [
      { title: "Go 1.25", url: "https://go.dev/doc/go1.25", cited_text: "中".repeat(150) },
      { title: "Plain", url: "https://go.dev/dl/" },
    ],
  })
  // Drained once read
  expect(s.takeSearch()).toBeNull()
})

test("StepCalls: falls back to search_term from partial/started (7/2) or InteractionQuery (7->2) when completed omits args", () => {
  const s = new StepCalls(nativeFields)

  // Fallback from partial (7)
  s.update(7, wsUpdate("ws_partial", { term: "from partial", callId: "ws_partial", omitResult: true }))
  expect(s.update(3, wsUpdate("ws_partial", {
    omitArgs: true,
    refs: [{ title: "T1", url: "https://t1.invalid" }],
  }))).toBe(true)
  expect(s.takeSearch()).toEqual({
    query: "from partial",
    hits: [{ title: "T1", url: "https://t1.invalid" }],
  })

  // Fallback from InteractionQuery (7->2) when partial/started/completed carry no args
  s.update(7, wsUpdate("ws_iq", { omitArgs: true, omitResult: true }))
  s.update(2, wsUpdate("ws_iq", { omitArgs: true, omitResult: true }))
  // Pass InteractionQuery payload (field 7's data)
  const iqPayload = message(uint(1, 5), bin(2, bin(1, message(text(1, "from interaction query"), text(2, "ws_iq")))))
  s.noteSearchQuery(iqPayload)
  expect(s.update(3, wsUpdate("ws_iq", {
    omitArgs: true,
    refs: [],
  }))).toBe(true)
  expect(s.takeSearch()).toEqual({
    query: "from interaction query",
    hits: [],
  })

  // Both query and hits empty -> still counts (omitted result / empty payload) but emits no card
  s.update(7, wsUpdate("ws_empty", { omitArgs: true, omitResult: true }))
  expect(s.update(3, wsUpdate("ws_empty", { omitArgs: true, omitResult: true }))).toBe(true)
  expect(s.takeSearch()).toBeNull()
  expect(s.takeSearches()).toBe(3)
})

test("StepCalls: WebSearchResult.error (2) and rejected (3) emit no card and do not increment replySearches; omitted result still counts", () => {
  const s = new StepCalls(nativeFields)

  // error (2): seals step, no card, no count
  s.update(7, wsUpdate("ws_err", { term: "broken", callId: "ws_err", omitResult: true }))
  s.update(2, wsUpdate("ws_err", { term: "broken", callId: "ws_err", omitResult: true }))
  expect(s.update(3, wsUpdate("ws_err", { term: "broken", callId: "ws_err", error: "upstream 500" }))).toBe(true)
  expect(s.completed).toBe(1)
  expect(s.takeSearch()).toBeNull()
  expect(s.takeSearches()).toBe(0)

  // rejected (3): seals step, no card, no count
  s.update(7, wsUpdate("ws_rej_res", { term: "denied", callId: "ws_rej_res", omitResult: true }))
  expect(s.update(3, wsUpdate("ws_rej_res", { term: "denied", callId: "ws_rej_res", rejected: "policy" }))).toBe(true)
  expect(s.completed).toBe(2)
  expect(s.takeSearch()).toBeNull()
  expect(s.takeSearches()).toBe(0)

  // omitted result (resultKind === 0): still counts as before; emits card with query and empty hits if query known
  s.update(7, wsUpdate("ws_omit", { term: "omitted result", callId: "ws_omit", omitResult: true }))
  expect(s.update(3, wsUpdate("ws_omit", { term: "omitted result", callId: "ws_omit", omitResult: true }))).toBe(true)
  expect(s.takeSearches()).toBe(1)
  expect(s.takeSearch()).toEqual({ query: "omitted result", hits: [] })

  // fetch (37) and re-announced search id emit no card
  const FETCH = 37
  s.update(7, ufOf("wf1", FETCH))
  expect(s.update(3, ufOf("wf1", FETCH))).toBe(true)
  expect(s.takeSearch()).toBeNull()
  s.nextStep()
  s.update(7, wsUpdate("ws_omit", { term: "omitted result", callId: "ws_omit", omitResult: true }))
  expect(s.update(3, wsUpdate("ws_omit", { term: "omitted result", callId: "ws_omit", refs: [{ title: "Dup", url: "https://dup.invalid" }] }))).toBe(true)
  expect(s.takeSearch()).toBeNull()
  expect(s.takeSearches()).toBe(0)
})

const SEARCH_FIXTURE_DIR = join(import.meta.dir, "fixtures", "web-search")
const loadSearchFixture = (n) => {
  const rawCompleted = Buffer.from(readFileSync(join(SEARCH_FIXTURE_DIR, `completed-${n}.b64`), "utf8").trim(), "base64")
  const chunk = readFileSync(join(SEARCH_FIXTURE_DIR, `chunk-${n}.txt`), "utf8")
  const uf = nativeFields(rawCompleted)
  const callId = uf.find((f) => f.num === 1).data.toString("utf8")
  return { rawCompleted, chunk, uf, callId }
}

const EXPECTED_REAL_CHUNKS = {
  1: {
    query: "Go programming language latest stable version",
    hits: [
      { title: "All releases - The Go Programming Language", url: "https://go.dev/dl/", prefix: "# All releases ... ## Featured downloads Microsoft WindowsWindows 10 o" },
      { title: "Release History - The Go Programming Language", url: "https://go.dev/doc/devel/release", prefix: "# Release History This page summarizes the changes between official st" },
      { title: "Tags · golang/go · GitHub", url: "https://github.com/golang/go/tags", prefix: "# Tags ## go1.27.5 ``` [release-branch.go1.27] go1.27.5 Change-Id: Iea" },
      { title: "Go | endoflife.date", url: "https://endoflife.date/go", prefix: "# Go 📅 Last updated on 09 December 2026 🤖 | Release | Released | Sup" },
      { title: "What is the latest Go version? (as of 2026-12-10) | LatestN", url: "https://latestn.com/version/go", prefix: "What is the latest Go version? (as of 2026-12-10) | LatestN # What is " },
    ],
  },
  2: {
    query: "Go language latest stable version",
    hits: [
      { title: "All releases - The Go Programming Language", url: "https://go.dev/dl/", prefix: "# All releases ... ## Featured downloads Microsoft WindowsWindows 10 o" },
      { title: "[security] Go 1.27.5 and Go 1.26.12 are released", url: "https://groups.google.com/g/golang-announce/c/m-SiZ8ZdQyI/m/aUSQXs10AQAJ", prefix: "[security] Go 1.27.5 and Go 1.26.12 are released [security] Go 1.27.5 " },
      { title: "Release History - The Go Programming Language", url: "https://go.dev/doc/devel/release", prefix: "Release History - The Go Programming Language # Release History This p" },
      { title: "Tags · golang/go · GitHub", url: "https://github.com/golang/go/tags", prefix: "# Tags ## go1.27.5 ``` [release-branch.go1.27] go1.27.5 Change-Id: Iea" },
      { title: "endoflife.date", url: "https://endoflife.date/api/v1/products/go/", prefix: "schema_version: 1.2.1 generated_at: 2026-12-10T15:17:33+00:00 last_mod" },
    ],
  },
  3: {
    query: "Go programming language latest stable version",
    hits: [
      { title: "All releases - The Go Programming Language", url: "https://go.dev/dl/", prefix: "# All releases ... ## Featured downloads Microsoft WindowsWindows 10 o" },
      { title: "Release History - The Go Programming Language", url: "https://go.dev/doc/devel/release", prefix: "# Release History This page summarizes the changes between official st" },
      { title: "Tags · golang/go · GitHub", url: "https://github.com/golang/go/tags", prefix: "# Tags ## go1.27.5 ``` [release-branch.go1.27] go1.27.5 Change-Id: Iea" },
      { title: "Go | endoflife.date", url: "https://endoflife.date/go", prefix: "# Go 📅 Last updated on 09 December 2026 🤖 | Release | Released | Sup" },
      { title: "What is the latest Go version? (as of 2026-12-10) | LatestN", url: "https://latestn.com/version/go", prefix: "What is the latest Go version? (as of 2026-12-10) | LatestN # What is " },
    ],
  },
  4: {
    query: "Go programming language latest stable version",
    hits: [
      { title: "All releases - The Go Programming Language", url: "https://go.dev/dl/", prefix: "# All releases ... ## Featured downloads Microsoft WindowsWindows 10 o" },
      { title: "Release History - The Go Programming Language", url: "https://go.dev/doc/devel/release", prefix: "# Release History This page summarizes the changes between official st" },
      { title: "Tags · golang/go · GitHub", url: "https://github.com/golang/go/tags", prefix: "# Tags ## go1.27.5 ``` [release-branch.go1.27] go1.27.5 Change-Id: Iea" },
      { title: "Go | endoflife.date", url: "https://endoflife.date/go", prefix: "# Go 📅 Last updated on 09 December 2026 🤖 | Release | Released | Sup" },
      { title: "What is the latest Go version? (as of 2026-12-10) | LatestN", url: "https://latestn.com/version/go", prefix: "What is the latest Go version? (as of 2026-12-10) | LatestN # What is " },
    ],
  },
}

test("StepCalls: parses Cursor summary-reference chunks from all 4 captured fixtures (#9732)", () => {
  for (const n of [1, 2, 3, 4]) {
    const fx = loadSearchFixture(n)
    const want = EXPECTED_REAL_CHUNKS[n]

    // Replay exact captured tool_call_completed (3) frame
    const s = new StepCalls(nativeFields)
    s.update(7, wsUpdate(fx.callId, { term: want.query, callId: fx.callId, omitResult: true }))
    s.update(2, wsUpdate(fx.callId, { term: want.query, callId: fx.callId, omitResult: true }))
    expect(s.update(3, fx.uf)).toBe(true)
    expect(s.takeSearches()).toBe(1)
    const card = s.takeSearch()
    expect(card).not.toBeNull()
    expect(card.query).toBe(want.query)
    expect(card.hits).toHaveLength(want.hits.length)
    expect(card.hits.some((h) => h.title === "Web search results" || !h.url)).toBe(false)
    for (const [i, exp] of want.hits.entries()) {
      const got = card.hits[i]
      expect(got.title).toBe(exp.title)
      expect(got.url).toBe(exp.url)
      expect(got.cited_text.startsWith(exp.prefix)).toBe(true)
      expect(Array.from(got.cited_text).length).toBe(150)
      expect(/\s{2,}|[\r\n\t]/.test(got.cited_text)).toBe(false)
    }

    // Also verify feeding chunk-N.txt directly inside a synthetic empty-url reference produces the exact same hits
    const s2 = new StepCalls(nativeFields)
    s2.update(7, wsUpdate("c" + n, { term: want.query, callId: "c" + n, omitResult: true }))
    expect(s2.update(3, wsUpdate("c" + n, {
      term: want.query,
      callId: "c" + n,
      refs: [{ title: "Web search results", url: "", chunk: fx.chunk }],
    }))).toBe(true)
    expect(s2.takeSearches()).toBe(1)
    expect(s2.takeSearch()).toEqual(card)
  }
})

test("StepCalls: summary-chunk parsing rules, fallbacks, filtering, dedupe, and direct-url compatibility (#9732)", () => {
  const runChunk = (chunk, refsExtra = []) => {
    const s = new StepCalls(nativeFields)
    s.update(7, wsUpdate("ws", { term: "q", callId: "ws", omitResult: true }))
    expect(s.update(3, wsUpdate("ws", {
      term: "q",
      callId: "ws",
      refs: [...refsExtra, { title: "Web search results", url: "", chunk }],
    }))).toBe(true)
    expect(s.takeSearches()).toBe(1)
    return s.takeSearch()
  }

  // 1. Links: order wins over <result> order; empty Links title uses <result><title>,
  //    both empty uses hostname; <result> URLs absent from Links: append after Links:;
  //    bracketed titles and URLs with parens survive; non-http(s) URLs are rejected;
  //    duplicate URLs keep first occurrence; <content> collapses whitespace and caps at 150 code points.
  const astral = "  first\n\n\tsecond   " + "🚀".repeat(160) + "  "
  const card = runChunk([
    "Links:",
    "1. [[v2] Second in results, first in Links](https://b.example/path_(one))",
    "2. [](https://a.example/from-result-title)",
    "3. [](https://c.example/host-only)",
    "4. [HTTP allowed](http://plain.example/ok)",
    "5. [FTP dropped](ftp://files.example/a)",
    "6. [JS dropped](javascript:alert(1))",
    "7. [File dropped](file:///etc/passwd)",
    "8. [Mailto dropped](mailto:a@b.example)",
    "9. [Relative dropped](/relative/path)",
    "10. [Duplicate of #1](https://b.example/path_(one))",
    "",
    "Synthesis:",
    "Summary prose.",
    "",
    "Highlights:",
    "<result id=\"1\">",
    "<title>Title From Result</title>",
    "<url>https://a.example/from-result-title</url>",
    `<content>${astral}</content>`,
    "</result>",
    "<result id=\"2\">",
    "<title>Result Title Ignored Because Links Has One</title>",
    "<url>https://b.example/path_(one)</url>",
    "<content>   hello\r\n   world  </content>",
    "</result>",
    "<result id=\"3\">",
    "<title></title>",
    "<url>https://c.example/host-only</url>",
    "<content>   \n\t  </content>",
    "</result>",
    "<result id=\"4\">",
    "<title>Extra Result Only</title>",
    "<url>https://extra.example/only-in-results</url>",
    "<content>Links:\n1. [Fake nested link](https://fake.example/must-not-parse)\nextra body</content>",
    "</result>",
    "<result id=\"5\">",
    "<title>Duplicate Extra Ignored</title>",
    "<url>https://extra.example/only-in-results</url>",
    "<content>second extra body</content>",
    "</result>",
    "<result id=\"6\">",
    "<title></title>",
    "<url>https://untitled-extra.example/page</url>",
    "<content>short</content>",
    "</result>",
    "<result id=\"7\">",
    "<title>Non-HTTP Result Dropped</title>",
    "<url>ftp://bad-result.example/x</url>",
    "<content>bad</content>",
    "</result>",
  ].join("\n"))
  expect(card.hits).toEqual([
    { title: "[v2] Second in results, first in Links", url: "https://b.example/path_(one)", cited_text: "hello world" },
    { title: "Title From Result", url: "https://a.example/from-result-title", cited_text: Array.from("first second " + "🚀".repeat(160)).slice(0, 150).join("") },
    { title: "c.example", url: "https://c.example/host-only" },
    { title: "HTTP allowed", url: "http://plain.example/ok" },
    { title: "Extra Result Only", url: "https://extra.example/only-in-results", cited_text: "Links: 1. [Fake nested link](https://fake.example/must-not-parse) extra body" },
    { title: "untitled-extra.example", url: "https://untitled-extra.example/page", cited_text: "short" },
  ])
  expect("cited_text" in card.hits[2]).toBe(false)
  expect("cited_text" in card.hits[3]).toBe(false)

  // 2. Only <result> blocks (no top-level Links: section; embedded "Links:" inside <content> must not be parsed as Links:)
  const resultOnly = runChunk([
    "<result id=\"1\">",
    "<title>Only Result</title>",
    "<url>https://only-result.example/1</url>",
    "<content>  line 1\n\nLinks:\n1. [Nested](https://nested-fake.example/x)\nline 2  </content>",
    "</result>",
  ].join("\n"))
  expect(resultOnly.hits).toEqual([
    { title: "Only Result", url: "https://only-result.example/1", cited_text: "line 1 Links: 1. [Nested](https://nested-fake.example/x) line 2" },
  ])

  // 3. Only Links: section (no <result> blocks), including bracketed title and empty title -> hostname
  const linksOnly = runChunk([
    "Links:",
    "1. [[a] bracketed [b]](https://links-only.example/1)",
    "2. [](https://bare.example/2)",
  ].join("\n"))
  expect(linksOnly.hits).toEqual([
    { title: "[a] bracketed [b]", url: "https://links-only.example/1" },
    { title: "bare.example", url: "https://bare.example/2" },
  ])
  expect("cited_text" in linksOnly.hits[0]).toBe(false)

  // 4. Unrecognized / malformed chunk -> hits empty, never throws
  expect(runChunk("Just some prose without Links or result tags.").hits).toEqual([])
  expect(runChunk("<result id=\"1\"><title>Unclosed</title><url>https://broken.example/x").hits).toEqual([])
  expect(runChunk("Links:\nnot a numbered link\n1. missing brackets").hits).toEqual([])
  // An unclosed <result> block: a "Links:" list inside its <content> is the
  // page's own, not the search's (#2343)
  const unclosed = runChunk([
    "Synthesis: x",
    "<result id=\"1\"><title>t</title><url>https://a.example/</url><content>page text",
    "Links:",
    "1. [in-page](https://in-page.example/)",
  ].join("\n"))
  expect(unclosed.hits).toEqual([])
  // With the block closed, the page is the search's source
  expect(runChunk([
    "Synthesis: x",
    "<result id=\"1\"><title>t</title><url>https://a.example/</url><content>page text",
    "Links:",
    "1. [in-page](https://in-page.example/)",
    "</content>",
    "</result>",
  ].join("\n")).hits).toEqual([
    { title: "t", url: "https://a.example/", cited_text: "page text Links: 1. [in-page](https://in-page.example/)" },
  ])

  // 5. Direct-URL reference keeps exact original trimCited behavior (newlines/multiple spaces NOT collapsed)
  const direct = runChunk("unrecognized summary", [
    { title: "Direct", url: "https://direct.example/a", chunk: "  line 1\n\n  line 2  " },
  ])
  expect(direct.hits).toEqual([
    { title: "Direct", url: "https://direct.example/a", cited_text: "line 1\n\n  line 2" },
  ])
})
test("StepCalls.mcpState keeps repeated mcp_state_exec_args (36) out of answered once ToolCall 44 is seen", () => {
  const s = new StepCalls(nativeFields)
  const first = mcpStateExec(false, text(1, "mcp__codex_app"))
  const retry = mcpStateExec(1, message(text(1, "mcp__codex_app"), uint(2, 1)))

  // Before any ToolCall 44 is announced, legacy captures without updates fall through
  expect(s.mcpState(first)).toBe(false)

  // Once ToolCall 44 is announced, empty and non-empty exec[36] frames match
  s.update(2, ufOf("g1", MCP_LIST))
  expect(s.mcpState(first)).toBe(true)
  expect(s.mcpState(retry)).toBe(true)
  expect(s.mcpState(mcpStateExec(true))).toBe(true)
  // Non-36 execs and envelopes carrying MCP or request_context stay false
  expect(s.mcpState(execMessage("c1"))).toBe(false)
  expect(s.mcpState(message(bin(10, Buffer.alloc(0)), bin(36, Buffer.alloc(0))))).toBe(false)
  expect(s.mcpState(message(bin(11, mcpArgs("c1")), bin(36, Buffer.alloc(0))))).toBe(false)
  // Started-only ToolCall 44 (without partial) still completes once
  expect(s.update(3, ufOf("g1", MCP_LIST))).toBe(true)
  expect(s.completed).toBe(1)

  // writing stays non-zero while a started ToolCall 44 awaits completed(3)
  s.update(7, ufOf("g2", MCP_LIST))
  s.update(2, ufOf("g2", MCP_LIST))
  expect(s.writing).toBe(1)
  expect(s.update(3, ufOf("g2", MCP_LIST))).toBe(true)
  expect(s.writing).toBe(0)

  // Kept across steps so a late or background exec[36] never counts in the next step
  s.nextStep()
  expect(s.mcpState(retry)).toBe(true)
  expect(s.update(3, ufOf("g1", MCP_LIST))).toBe(false)
})

// 2026-12-30T09-19-11-379Z-cec4ca.json: one get_mcp_tools_tool_call (44) emits
// two mcp_state_exec_args (36) queries (16 B server_identifiers, then 18 B
// refresh retry) before tool_call_completed (3) and count 1.
test("native and stateless: two exec[36] queries in one get_mcp_tools step do not exceed declared count 1", async () => {
  const first36 = mcpStateExec(false, text(1, "mcp__codex_app"))
  const second36 = mcpStateExec(1, message(text(1, "mcp__codex_app"), uint(2, 1)))
  const raw = [
    // step 1: one ToolCall 44 with two exec[36] queries and count 1
    callUpdate(7, "g1", MCP_LIST),
    callUpdate(2, "g1", MCP_LIST),
    bin(2, first36),
    bin(2, second36),
    callUpdate(3, "g1", MCP_LIST),
    bin(1, bin(27, uint(1, 1))),
    bin(3, state(["g1"])),
    iu(31, message(text(1, "mc1"), uint(2, 100), uint(3, 15))),
    bin(3, state([])),
    // step 2: caller MCP tool call with count 1
    callUpdate(7, "c1", MCP),
    callUpdate(2, "c1", MCP),
    bin(2, execMessage("c1", 2)),
    bin(1, bin(27, uint(1, 1))),
  ]
  const run = owner({ batchWait: 2000 })
  run.pump(open(raw.map((b) => ({ data: envelope(b).subarray(5) }))))
  await until(() => run.error || run.state === "awaiting-results")
  expect(run.error).toBeUndefined()
  expect(run.steps).toBe(2)
  expect(run.segment.events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])
  expect(run.segment.events.at(-1).stop).toBe("tool_calls")

  const { how, events } = await stateless(raw)
  expect(how).toBe("ended")
  expect(events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])
  expect(events.at(-1).stop).toBe("tool_calls")
})
// 2026-12-30T09-18-33-759Z-ee9fd9.json / 09-17-34-204Z-8b230a.json: count 1
// arrives between the two exec[36] queries and before tool_call_completed (44).
// Step 1 must wait for completed(44) instead of advancing early and leaking the
// second exec[36] into step 2's batch count.
test("native and stateless: count 1 between two exec[36] queries waits for completed(44) without leaking into step 2", async () => {
  const first36 = mcpStateExec(false, text(1, "mcp__codex_app"))
  const second36 = mcpStateExec(1, message(text(1, "mcp__codex_app"), uint(2, 1)))
  const raw = [
    callUpdate(7, "g1", MCP_LIST),
    callUpdate(2, "g1", MCP_LIST),
    bin(2, first36),
    bin(1, bin(27, uint(1, 1))),
    bin(2, second36),
    callUpdate(3, "g1", MCP_LIST),
    bin(3, state(["g1"])),
    iu(31, message(text(1, "mc1"), uint(2, 100), uint(3, 15))),
    bin(3, state([])),
    callUpdate(7, "c1", MCP),
    callUpdate(2, "c1", MCP),
    bin(2, execMessage("c1", 2)),
    bin(1, bin(27, uint(1, 1))),
  ]
  const run = owner({ batchWait: 2000 })
  run.pump(open(raw.map((b) => ({ data: envelope(b).subarray(5) }))))
  await until(() => run.error || run.state === "awaiting-results")
  expect(run.error).toBeUndefined()
  expect(run.steps).toBe(2)
  expect(run.segment.events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])
  expect(run.segment.events.at(-1).stop).toBe("tool_calls")

  const { how, events } = await stateless(raw)
  expect(how).toBe("ended")
  expect(events.filter((e) => e.tool).map((e) => e.tool.name)).toEqual(["read_file"])
  expect(events.at(-1).stop).toBe("tool_calls")
})
