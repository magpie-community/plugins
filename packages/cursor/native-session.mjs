import { createHash, randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// Retention is process-local and optional. A lost owner rebuilds Chat history
// on a fresh Run; it never resubmits a result to an uncertain native exec.
// A checkpoint is no restart handle for an exec. With the Checkpoint resume
// option on (plugins#1402, on by default), a finished turn's last
// checkpoint is kept for the conversation's next user turn, which goes on
// from it only when its history is exactly what that checkpoint holds.
export const NATIVE_LIMITS = {
  // How long a retained Run waits for a tool batch's results. A tool of
  // more than two minutes (a build, a test run) cut the Run at 120 s, and
  // its results rebuilt the whole history uncached (plugins#1402). At most
  // the lifetime less continueReserve, past which no continuation could go
  // on anyway. It stayed 5 minutes when the lifetime grew (plugins#2105):
  // a Run waiting on results is never let go for another conversation's
  // (perAccount), and no tool of more than 5 minutes was reported.
  resultWait: 5 * 60_000,
  // A Run's absolute deadline from its start, never extended by activity.
  // It is this plugin's bound, not Cursor's: Cursor served a Run to the
  // 15 minutes it was in plugins#616, and its own client has an idle
  // deadline only. At 15 minutes, less continueReserve, a Run took results
  // for 5 minutes only, and every longer turn was rebuilt from its history
  // each 5 minutes (plugins#2105); 25 gives a Run 15 minutes of steps, about
  // the 14 it had before plugins#616.
  lifetime: 25 * 60_000,
  // How much of the lifetime a retained Run must have left to take a tool
  // batch's results and go on; with less, the step starts on a fresh
  // retained Run from the supplied history (plugins#2105). One step can be
  // a long answer: a Pi turn on
  // grok-4.7 went on with 494 s left and was still answering at the
  // deadline (plugins#616, yetone/magpie#4419). At most two thirds of the
  // lifetime, so a short one set in a test still has room to continue.
  continueReserve: 10 * 60_000,
  batchWait: 30_000,
  // How long a stateless step whose calls came waits for Cursor's count of
  // them (update 27) with nothing but heartbeats before it hands the calls
  // that came to the caller (plugins#550). A count comes within ms of the
  // step's last call; a Run that sent calls and then only heartbeats has
  // stopped, and the caller's next request goes on from the calls' results.
  countWait: 60_000,
  // How long a step whose calls are all in waits for Cursor's count of
  // that model call (ModelCallCompletedUpdate, 31) before handing the
  // calls over without it (plugins#1615). Cursor sends it a checkpoint
  // after the step's tool count, about 10 ms later in plugins#635's
  // traces; without it the step said 0 used, and a client or relay
  // reading the step's usage saw nothing spent.
  usageWait: 1000,
  drain: 6000,
  replayWait: 120_000,
  blobBytes: 64 << 20,
  outputBytes: 16 << 20,
  argumentBytes: 1 << 20,
  argumentFields: 100_000,
  argumentDepth: 64,
  outboundBytes: 16 << 20,
  outboundMessages: 256,
  // How long a KV reply waits for room in the outbound queue (Cursor's own
  // flow control taking the writes before it) before the Run fails.
  writeWait: 30_000,
  // How long a Run waits on Cursor before it ends as gone quiet
  // (yetone/magpie#2672): idle, with no message at all, as @cursor/sdk's
  // stall detector ends one (30 s there; Cursor's client retries, this one
  // can't once output went out); quiet, with heartbeats and nothing else,
  // under the 5 minutes magpie keeps a silent reply alive. Only time spent
  // waiting on Cursor counts, never a Run parked for the caller's results.
  idle: 60_000,
  quiet: 240_000,
  perAccount: 8,
  perProcess: 32,
  // A finished turn's checkpoint, kept for the conversation's next turn
  // (plugins#1402) and for a rewind or a fork of it (plugins#1735): at
  // most this many per conversation, per account and per process, this
  // many bytes of them in all (a blob two of them share counted once),
  // and for this long.
  savedPerConversation: 8,
  savedPerAccount: 32,
  savedPerProcess: 64,
  savedBytes: 128 << 20,
  savedTTL: 30 * 60_000,
}

const HANDLE = /^call_cursor_[a-f0-9]+_\d+_\d+$/
const hash = (s) => createHash("sha256").update(s).digest("hex")
const canonical = (v) => JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x)
const bytes = (v) => Buffer.byteLength(canonical(v))
const later = (fn, ms) => {
  const timer = setTimeout(fn, ms)
  timer.unref?.()
  return timer
}

export class NativeSessionError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
const invalid = (message, status = 409) => { throw new NativeSessionError(status, message) }
const failureOf = (e) => ({ status: e?.status ?? 502, message: e?.message ?? String(e) })

// kindOf is what a frame of AgentServerMessage is, for Quiet: a heartbeat
// alone, or what an error names as the last thing Cursor sent
// (names after cursor-agent's agent.v1 InteractionUpdate, 2026.10.01)
const UPDATES = {
  1: "text", 2: "tool call started", 3: "tool call completed", 4: "thinking", 5: "thinking done",
  6: "user message", 7: "partial tool call", 8: "token count", 9: "summary", 10: "summary started",
  11: "summary done", 12: "shell output", 14: "turn end", 15: "tool call delta", 16: "step started",
  17: "step done", 27: "tool count", 31: "model call completed",
}
const MESSAGES = { 2: "tool call", 3: "checkpoint", 4: "blob request" }
function kindOf(f) {
  if (f.end) return "stream end"
  try {
    const fs = nativeFields(f.data)
    const updates = fs.filter((m) => m.num === 1).flatMap((m) => nativeFields(m.data))
    if (fs.length && fs.every((m) => m.num === 1) && updates.length && updates.every((u) => u.num === 13)) return null
    const u = updates.find((u) => u.num !== 13)
    if (u) return UPDATES[u.num] ?? `update #${u.num}`
    return MESSAGES[fs[0]?.num] ?? `message #${fs[0]?.num}`
  } catch {
    return "malformed message"
  }
}

// Quiet ends a Run Cursor has stopped answering. Cursor can leave a Run's
// stream open after some thinking with nothing more to come, no text, call,
// count or TurnEnded, while the plugin's heartbeats keep it alive: the
// reply then waited until the agent gave up (305 s, yetone/magpie#2672).
// Only time spent waiting on Cursor's next frame counts: not this side
// handling one, not a slow reader of the reply, not a paused Run.
// meta names the Run for a wire trace (path, model); with the trace off it
// is unused.
export class Quiet {
  constructor(limits, stop, meta = {}) {
    this.limits = limits
    this.stop = stop
    this.heard = 0 // ms waited since Cursor's last frame that wasn't a heartbeat
    this.heartbeats = 0
    this.last = ""
    this.since = null
    this.paused = false
    this.waiting = false
    this.why = ""
    // what the error says of a checkpoint (plugins#550): its number in the
    // Run, which of its step's it was (step is 0 where the path doesn't
    // count steps), and the kinds of the frames before it, run-length
    this.checkpoints = 0
    this.step = 0
    this.stepCheckpoints = 0
    this.trail = []
    this.trace = WireTrace.open(meta)
  }
  arm() {
    clearTimeout(this.timer)
    if (this.paused || !this.waiting || this.why || this.done) return
    this.since = Date.now()
    this.timer = later(() => this.fire(), Math.max(0, Math.min(this.limits.idle, this.limits.quiet - this.heard)))
  }
  // waited stops the clock: Cursor answered, or the Run paused
  waited() {
    clearTimeout(this.timer)
    if (this.since != null) this.heard += Date.now() - this.since
    this.since = null
  }
  fire() {
    const gap = Date.now() - this.since
    const what = this.heard + gap >= this.limits.quiet ? `${this.heartbeats} heartbeats and nothing else for ${Math.round((this.heard + gap) / 1000)} s` : `no message for ${Math.round(gap / 1000)} s`
    // Pi classifies streamed errors by message after the HTTP status is lost.
    this.why = `Cursor went quiet: ${what}${this.last ? ", its last message " + this.lastSaid() : ""}; stream timed out (try again)`
    this.trace?.event("quiet", { heard: this.heard + gap, heartbeats: this.heartbeats })
    this.gone?.()
    this.stop({ status: 502, message: this.why })
    this.failed({ status: 502, message: this.why })
  }
  // lastSaid is the last frame's kind as the error names it; a checkpoint
  // with its number, its place in the step and what came before it
  lastSaid() {
    if (this.last !== "checkpoint") return this.last
    const row = this.trail.at(-1)?.[1] ?? 1
    const before = this.trail.slice(0, -1).map(([k, n]) => n > 1 ? `${k} ×${n}` : k).join(", ")
    const nth = this.stepCheckpoints === 1 ? "the first" : `number ${this.stepCheckpoints}`
    return `checkpoint #${this.checkpoints} of the Run`
      + (this.step ? `, ${nth} of step ${this.step}` : "")
      + (row > 1 ? `, ${row} in a row` : "")
      + `, after ${before || "nothing else"}`
  }
  // nextStep is the Run's next model call (NativeSession counts them)
  nextStep(n) {
    this.step = n
    this.stepCheckpoints = 0
    this.trace?.event("step", { n })
  }
  // failed is how the Run ended, when it failed: a wire trace, if on, is
  // written then (once)
  failed(error) {
    this.trace?.write(error, this)
  }
  // pause stops the clock while the Run waits on the caller's tool results;
  // resume starts it again from nothing, for Cursor's next model call
  pause() {
    this.waited()
    this.paused = true
    this.trace?.event("pause")
  }
  resume() {
    this.paused = false
    this.heard = 0
    this.heartbeats = 0
    this.trace?.event("resume")
    this.arm()
  }
  // frames passes on a Run's frames; once Cursor has gone quiet, the read
  // that was waiting ends in its error, whether or not the stream does
  async *frames(stream) {
    const it = (stream[Symbol.asyncIterator] ?? stream[Symbol.iterator]).call(stream)
    try {
      for (;;) {
        this.waiting = true
        this.arm()
        let r
        try {
          const next = Promise.resolve(it.next())
          next.catch(() => {}) // a read left behind by gone fails unheard
          // a wake of this read's own: one that lived as long as the stream
          // would hold every race's result, each frame, until it ended
          r = await Promise.race([next, new Promise((wake) => { this.gone = wake })])
        } catch (e) {
          if (!this.why) throw e
        } finally {
          this.gone = null
          this.waiting = false
          this.waited()
        }
        if (this.why) throw Object.assign(new NativeSessionError(502, this.why), { quiet: true })
        if (r.done) {
          this.trace?.event("eof")
          return
        }
        const kind = kindOf(r.value)
        this.trace?.frame("in", r.value, kind)
        if (kind == null) this.heartbeats++
        else {
          [this.heard, this.heartbeats, this.last] = [0, 0, kind]
          if (kind === "checkpoint") {
            this.checkpoints++
            this.stepCheckpoints++
          }
          if (this.trail.at(-1)?.[0] === kind) this.trail.at(-1)[1]++
          else {
            this.trail.push([kind, 1])
            if (this.trail.length > 4) this.trail.shift()
          }
        }
        yield r.value
      }
    } finally {
      this.done = true
      clearTimeout(this.timer)
      // not waited for: a read may still be pending on a stream that didn't
      // end, and the reader's error handling (a failed protocol check failing
      // the Run before a sealed batch is read) must not wait behind it
      Promise.resolve(it.return?.()).catch(() => {})
    }
  }
}

// The wire trace (plugins#550, off by default; the plugin's Wire trace
// option): a failed Run's frames, in and out, written to a JSON file for a
// bug report. A frame is kept as its kind, size, top-level field numbers
// with their wire types and sizes, and those fields' own field numbers and
// sizes one level down: the shape of the protocol, never its bytes. No
// text, thinking, tool name or argument, blob or blob id, checkpoint
// content, token, header, account or conversation id is read into it; the
// error's message is scrubbed of anything shaped like an email, id or
// token. traceDir is the folder, or "" while off, asked at each Run's start.
let traceDir = () => ""
export function setWireTrace(dir) {
  traceDir = typeof dir === "function" ? dir : () => dir || ""
}
// The checkpoint-resume switch (plugins#1402, on by default since 0.2.57;
// the plugin's "Checkpoint resume" option), asked at each request. On, a
// finished turn's checkpoint is kept and the conversation's next user turn
// goes on from it (NativeSessionPool.save, buildResume). Off, nothing is
// kept and every new user turn goes from the request's history, as in
// 0.2.55.
let resumeOn = () => true
export function setCheckpointResume(on) {
  resumeOn = typeof on === "function" ? on : () => !!on
}
function checkpointResume() {
  try {
    return resumeOn() === true
  } catch {
    return false
  }
}
// The estimate switch (plugins#1615, off by default; the plugin's "Estimate
// tool steps" option), asked as a step is handed over. On, a tool step
// Cursor sent no count for says its estimated prompt instead of 0, marked
// magpie_estimated, which magpie leaves out of what it records (the step's
// real count comes later, as magpie_deferred): a client that compacts by
// prompt_tokens (OpenCode) still sees how full the context is. Off, such a
// step says 0, as before.
let estimateOn = () => false
export function setEstimateSteps(on) {
  estimateOn = typeof on === "function" ? on : () => !!on
}
export function estimateSteps() {
  try {
    return estimateOn() === true
  } catch {
    return false
  }
}
// estimatedUsage is a tool step's usage when it says the estimate e of
// its prompt for want of Cursor's count
export function estimatedUsage(e, extra = {}) {
  return {
    prompt_tokens: e, completion_tokens: 0, total_tokens: e,
    prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
    ...extra,
    magpie_estimated: { prompt_tokens: e, completion_tokens: 0 },
  }
}
// StepScale is how far off the estimate is, per conversation (plugins#1615):
// Cursor's count of the last step it counted over the plugin's estimate of
// that step's prompt. The estimate is characters / 4, and Cursor's
// tokenizers count about 1.6 times that for code and JSON (more for CJK
// text), so a scaled estimate follows the model's own count. Only an
// estimate told under the switch is scaled; nothing booked is. A step whose
// estimate is under minEstimate is not learned from: there Cursor's own
// part of the prompt weighs more than the tokenizer. The factor is held to
// [min, max].
//
// A conversation not counted yet takes the last factor of its account and
// session, else of its account and model, else the plain estimate. An
// OpenCode compaction starts a new conversation as the plugin sees it (its
// first user message becomes a <conversation-checkpoint>), under the same
// session, and the ratio is the model's tokenizer more than the
// conversation's. Each of the three keeps at most `size` keys, the least
// recently counted going first.
export class StepScale {
  constructor({ size = 256, min = 0.5, max = 4, minEstimate = 1000 } = {}) {
    Object.assign(this, { size, min, max, minEstimate })
    this.factors = new Map()
    this.sessions = new Map()
    this.models = new Map()
  }
  // key is the account (a hash of its token) and the conversation: a
  // request without a conversation id has none, and learns nothing
  static key(tok, selector) {
    return tok && selector ? hash(String(tok)) + ":" + selector : ""
  }
  // scope is what a request learns under and is scaled by: its account's
  // conversation, session and model. Without a conversation it has none of
  // them, as before: it is never scaled and teaches nothing.
  static scope(tok, { conversation, session, model } = {}) {
    const conv = StepScale.key(tok, conversation)
    if (!conv) return { conv: "", session: "", model: "" }
    const account = hash(String(tok))
    return {
      conv,
      session: session ? account + ":" + hash("session\0" + session) : "",
      model: model ? account + ":" + hash("model\0" + model) : "",
    }
  }
  // a bare string is a conversation's key alone
  static of(scope) {
    if (typeof scope === "string") return { conv: scope, session: "", model: "" }
    return scope?.conv ? { conv: scope.conv, session: scope.session || "", model: scope.model || "" } : { conv: "", session: "", model: "" }
  }
  learn(scope, counted, estimate) {
    const s = StepScale.of(scope)
    if (!s.conv || !(estimate >= this.minEstimate) || !(counted > 0) || !Number.isFinite(counted)) return
    const f = Math.min(this.max, Math.max(this.min, counted / estimate))
    for (const [map, key] of [[this.factors, s.conv], [this.sessions, s.session], [this.models, s.model]]) {
      if (!key) continue
      map.delete(key)
      map.set(key, f)
      while (map.size > this.size) map.delete(map.keys().next().value)
    }
  }
  factor(scope) {
    const s = StepScale.of(scope)
    if (!s.conv) return 1
    for (const [map, key] of [[this.factors, s.conv], [this.sessions, s.session], [this.models, s.model]]) {
      const f = key ? map.get(key) : undefined
      if (f) return f
    }
    return 1
  }
  scaled(scope, estimate) {
    return Math.round(estimate * this.factor(scope))
  }
  clear() {
    this.factors.clear()
    this.sessions.clear()
    this.models.clear()
  }
}
export const stepScale = new StepScale()
// webSearchQuery reads an InteractionQuery (AgentServerMessage field 7):
// id (1, uint32) and the query, a oneof of which web_search_request_query
// is field 2 (WebSearchRequestQuery: args 1, WebSearchArgs of search_term 1
// and tool_call_id 2) and web_fetch_request_query is field 9
// (WebFetchRequestQuery: args 1, WebFetchArgs of url 1 and tool_call_id 2).
// It is {id, field, args} for a web search or fetch (args false when Cursor
// sent none), null for any other query or one that can't be read.
export function webSearchQuery(data, parse = nativeFields) {
  try {
    const fs = parse(data)
    const id = fs.find((f) => f.num === 1)
    if (id && (id.wire !== 0 || !Number.isInteger(id.n) || id.n < 0 || id.n > 0xffffffff)) return null
    // a oneof: the last of its fields is the query
    const q = fs.filter((f) => f.num !== 1).at(-1)
    if (!q || (q.num !== 2 && q.num !== 9) || q.wire !== 2) return null
    const args = parse(q.data).some((f) => f.num === 1 && f.wire === 2)
    return { id: id?.n ?? 0, field: q.num, args }
  } catch {
    return null
  }
}
// webSearchAnswer is the AgentClientMessage that answers it: interaction_response
// (6), an InteractionResponse of the query's id (1) and web_search_request_response
// (2) or web_fetch_request_response (9), approved (1, an empty message), or
// rejected (2, reason 1) when Cursor named nothing to search or fetch, as
// cursor-agent answers that
export function webSearchAnswer(pb, q) {
  const kind = q.field === 9 ? 9 : 2
  const missing = kind === 9 ? "Missing web fetch arguments" : "Missing web search arguments"
  const res = q.args ? pb().bytes(1, Buffer.alloc(0)) : pb().bytes(2, pb().str(1, missing))
  return pb().bytes(6, pb().varint(1, q.id).bytes(kind, res)).done()
}
const TRACE_HEAD = 2000 // the Run's first frames, kept
const TRACE_TAIL = 3000 // and its last, the ones in between counted only
const TRACE_FILES = 20 // the newest traces kept in the folder
// shape is a message's fields as [number, wire, size] (a varint's size 0),
// with children: the fields' own fields, for a field that is a message
function shape(data, children) {
  return nativeFields(data).map((f) => {
    const own = [f.num, f.wire, f.wire === 0 ? 0 : f.data.length]
    if (!children || f.wire !== 2) return own
    try {
      return [...own, nativeFields(f.data).map((c) => [c.num, c.wire, c.wire === 0 ? 0 : c.data.length])]
    } catch {
      return own
    }
  })
}
export function scrub(s) {
  return String(s ?? "")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    .replace(/(auth0|user|google-oauth2|github)\|[\w-]+/gi, "<account>")
    .replace(/[A-Za-z0-9_\-+/=.]{24,}/g, "<redacted>")
    .slice(0, 2000)
}
// detail is what a trace keeps of an inbound frame past its shape, all of
// it numbers of Cursor's protocol, never content (plugins#550): a tool
// count's number, the kind of call (ToolCall's field) a call update is
// of, and how many calls a checkpoint's state waits on
function detail(data) {
  const out = {}
  for (const m of nativeFields(data)) {
    if (m.num === 1) {
      for (const u of nativeFields(m.data)) {
        if (u.num === 27) out.count = num(nativeFields(u.data), 1)
        else if (u.num === 2 || u.num === 3 || u.num === 7) {
          const tc = field(nativeFields(u.data), 2)
          const kind = tc && nativeFields(tc.data)[0]
          if (kind) out.tool = kind.wire === 2 ? [kind.num, nativeFields(kind.data)[0]?.num ?? 0] : [kind.num]
        }
      }
    } else if (m.num === 3) out.pending = pendingCalls(m.data)
  }
  return out
}
export class WireTrace {
  static open(meta) {
    let dir = ""
    try { dir = traceDir() } catch {}
    return dir ? new WireTrace(dir, meta) : null
  }
  constructor(dir, meta = {}) {
    this.dir = dir
    this.meta = { path: String(meta.path ?? ""), model: String(meta.model ?? "") }
    // why a Run went stateless: the retention fallback's reason
    if (meta.why) this.meta.why = String(meta.why)
    this.started = Date.now()
    this.head = []
    this.tail = []
    this.dropped = 0
  }
  // searchAsked notes that Cursor asked to search or fetch, recorded in
  // a wire trace if the Run fails (plugins#635)
  searchAsked() {
    this.event("web search")
  }
  push(entry) {
    if (this.written) return
    if (this.head.length < TRACE_HEAD) return void this.head.push(entry)
    this.tail.push(entry)
    if (this.tail.length > TRACE_TAIL) {
      this.tail.shift()
      this.dropped++
    }
  }
  // frame is one frame of the Run: "in" from Cursor ({data} or {end, data}),
  // "out" a message this side sent
  frame(dir, f, kind) {
    const t = Date.now() - this.started
    const data = dir === "in" ? f.data : f
    const entry = { t, dir, size: data?.length ?? 0 }
    if (dir === "in") entry.kind = kind ?? "heartbeat"
    if (dir === "in" && f.end) entry.end = true
    else try { entry.fields = shape(data, true) } catch { entry.malformed = true }
    if (dir === "in" && !f.end) try { Object.assign(entry, detail(data)) } catch {}
    this.push(entry)
  }
  event(name, extra = {}) {
    this.push({ t: Date.now() - this.started, event: name, ...extra })
  }
  // write saves the trace once when the Run failed; a write that fails
  // leaves the Run's error as it was
  write(error, quiet) {
    if (this.written || !error) return
    this.written = true
    try {
      const at = new Date(this.started).toISOString().replace(/[:.]/g, "-")
      const body = {
        trace: 1,
        plugin: "@magpie-community/opencode-cursor-auth",
        version: version(),
        ...this.meta,
        started: new Date(this.started).toISOString(),
        ms: Date.now() - this.started,
        error: error ? { status: error?.status ?? 0, message: scrub(error?.message) } : undefined,
        quiet: quiet ? { last: quiet.last, checkpoints: quiet.checkpoints, step: quiet.step, stepCheckpoints: quiet.stepCheckpoints, heartbeats: quiet.heartbeats, heard: quiet.heard, trail: quiet.trail } : undefined,
        frames: [...this.head, ...(this.dropped ? [{ dropped: this.dropped }] : []), ...this.tail],
      }
      mkdirSync(this.dir, { recursive: true })
      const file = join(this.dir, `${at}-${randomBytes(3).toString("hex")}.json`)
      writeFileSync(file + ".tmp", JSON.stringify(body) + "\n", { mode: 0o600 })
      renameSync(file + ".tmp", file)
      this.file = file
      const old = readdirSync(this.dir).filter((n) => n.endsWith(".json")).sort()
      for (const n of old.slice(0, Math.max(0, old.length - TRACE_FILES))) rmSync(join(this.dir, n), { force: true })
    } catch {}
    this.head = this.tail = []
  }
}
// version is the package's, for a trace to say
function version() {
  try {
    return JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version ?? ""
  } catch {
    return ""
  }
}

// Unlike the compatibility codec, malformed protobuf tails must fail a live
// continuation. Dropping one could turn a truncated batch into a valid handoff.
export function nativeFields(input, maxFields = Infinity) {
  const b = Buffer.from(input)
  const out = []
  let at = 0
  const uv = () => {
    let n = 0
    let scale = 1
    for (let i = 0; i < 10 && at < b.length; i++) {
      const c = b[at++]
      n += (c & 127) * scale
      if (c < 128 && Number.isSafeInteger(n)) return n
      scale *= 128
    }
    invalid("malformed native protobuf", 502)
  }
  while (at < b.length) {
    const key = uv()
    const num = Math.floor(key / 8)
    const wire = key % 8
    if (!num || num > 0x1fffffff) invalid("malformed native protobuf field", 502)
    let n = 0
    let data = Buffer.alloc(0)
    if (wire === 0) n = uv()
    else if (wire === 2 || wire === 1 || wire === 5) {
      const size = wire === 2 ? uv() : wire === 1 ? 8 : 4
      if (at + size > b.length) invalid("truncated native protobuf", 502)
      data = b.subarray(at, at + size)
      at += size
    } else invalid("unsupported native protobuf wire type", 502)
    if (out.length >= maxFields) invalid("native protobuf field limit reached", 502)
    out.push({ num, wire, n, data })
  }
  return out
}
// Decode every known Value kind, including overwritten oneof/map fields, so
// corrupt bytes cannot become different, valid JSON through prefix decoding.
// Missing scalar/map values keep protobuf defaults; unknown fields are skipped
// only after their complete wire envelope has passed validation.
export function nativeMcpArgs(input, limits = NATIVE_LIMITS) {
  if (input.length > limits.argumentBytes) invalid("native MCP argument byte limit reached", 502)
  let remaining = limits.argumentFields
  const read = (b) => {
    const fs = nativeFields(b, remaining)
    remaining -= fs.length
    return fs
  }
  const typed = (f, wire) => {
    if (f.wire !== wire) invalid("invalid native MCP argument field type", 502)
  }
  const utf8 = (b) => {
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b) }
    catch { invalid("invalid UTF-8 in native MCP arguments", 502) }
  }
  function mapEntry(b, depth) {
    let key = "", value = null
    for (const f of read(b)) {
      if (f.num === 1) { typed(f, 2); key = utf8(f.data) }
      else if (f.num === 2) { typed(f, 2); value = decodeValue(f.data, depth) }
    }
    return [key, value]
  }
  function decodeStruct(b, depth) {
    const entries = []
    for (const f of read(b)) if (f.num === 1) {
      typed(f, 2)
      entries.push(mapEntry(f.data, depth))
    }
    return Object.fromEntries(entries)
  }
  function decodeValue(b, depth = 0) {
    if (depth > limits.argumentDepth) invalid("native MCP argument nesting limit reached", 502)
    let value = null
    for (const f of read(b)) {
      if (f.num < 1 || f.num > 6) continue
      typed(f, [0, 1, 2, 0, 2, 2][f.num - 1])
      switch (f.num) {
        case 1:
          if (f.n !== 0) invalid("invalid native protobuf NullValue", 502)
          value = null
          break
        case 2:
          value = f.data.readDoubleLE(0)
          if (!Number.isFinite(value)) invalid("nonfinite native MCP argument number", 502)
          break
        case 3: value = utf8(f.data); break
        case 4: value = f.n !== 0; break
        case 5: value = decodeStruct(f.data, depth + 1); break
        case 6:
          value = []
          for (const item of read(f.data)) if (item.num === 1) {
            typed(item, 2)
            value.push(decodeValue(item.data, depth + 1))
          }
          break
      }
    }
    return value
  }
  const fs = read(input), entries = []
  for (const f of fs) {
    if ([1, 3, 4, 5, 9].includes(f.num)) { typed(f, 2); utf8(f.data) }
    else if (f.num === 2) { typed(f, 2); entries.push(mapEntry(f.data, 0)) }
    else if (f.num === 6) typed(f, 2)
    else if (f.num === 7) typed(f, 0)
  }
  return { fields: fs, args: Object.fromEntries(entries) }
}

const field = (fs, n) => fs.find((f) => f.num === n)
const str = (fs, n) => field(fs, n)?.data.toString("utf8") ?? ""
const num = (fs, n) => field(fs, n)?.n ?? 0
// StepCalls is what Cursor says of a step's calls besides its execs
// (plugins#550). InteractionUpdate 2 (tool_call_started), 3
// (tool_call_completed) and 7 (partial_tool_call) each carry the call's
// call_id (field 1). A call Cursor completed by itself, never started on
// the client and never sent as an exec, is in tool_requests_listed's count
// all the same, and no exec of it will come: 0.2.34 waited for it while
// Cursor waited for the one call it had sent, 240 s, heartbeats only.
// parse is the path's field reader.
export const EXEC_META = new Set([1, 15, 19, 55, 57, 58, 59])

const CITED_TEXT_MAX = 150
function trimCited(s) {
  const t = String(s ?? "").trim()
  if (!t) return ""
  const chars = Array.from(t)
  return chars.length > CITED_TEXT_MAX ? chars.slice(0, CITED_TEXT_MAX).join("") : t
}
function collapseCited(s) {
  const t = String(s ?? "").trim().replace(/\s+/g, " ")
  if (!t) return ""
  const chars = Array.from(t)
  return chars.length > CITED_TEXT_MAX ? chars.slice(0, CITED_TEXT_MAX).join("") : t
}
function httpUrl(raw) {
  const s = String(raw ?? "").trim()
  if (!s || /\s/.test(s)) return null
  try {
    const u = new URL(s)
    if (u.protocol !== "http:" && u.protocol !== "https:") return null
    if (!u.hostname) return null
    return { url: s, host: u.hostname }
  } catch {
    return null
  }
}
// parseSearchChunk extracts individual source hits from Cursor's summary
// WebSearchReference (url === "", title === "Web search results"), whose chunk
// lists "Links:\n1. [title](url)..." followed by "<result id=\"N\">" blocks.
function parseSearchChunk(chunk) {
  const text = String(chunk ?? "")
  if (!text) return []
  const results = []
  const byUrl = new Map()
  const resultRe = /<result\b[^>]*>([\s\S]*?)<\/result>/g
  let m
  while ((m = resultRe.exec(text))) {
    const body = m[1]
    const parsed = httpUrl(/<url>([\s\S]*?)<\/url>/.exec(body)?.[1] ?? "")
    if (!parsed) continue
    const title = (/<title>([\s\S]*?)<\/title>/.exec(body)?.[1] ?? "").trim()
    const content = /<content>([\s\S]*)<\/content>/.exec(body)?.[1] ?? ""
    const cited = collapseCited(content)
    const entry = { url: parsed.url, host: parsed.host, title, cited }
    if (!byUrl.has(parsed.url)) {
      byUrl.set(parsed.url, entry)
      results.push(entry)
    }
  }
  const links = []
  // The list sits before the first <result>, in every capture so far. A block
  // that isn't closed yet stays in the text, so a "Links:" line found after
  // <result would be one a page's own <content> quotes, not the search's list.
  const firstResult = text.search(/<result\b/)
  const outside = firstResult < 0 ? text : text.slice(0, firstResult)
  let inLinks = false
  let sawLink = false
  for (const line of outside.split(/\r?\n/)) {
    if (!inLinks) {
      if (/^\s*Links:\s*$/.test(line)) inLinks = true
      continue
    }
    if (!line.trim()) {
      if (sawLink) break
      continue
    }
    const lead = /^\s*\d+\.\s+\[/.exec(line)
    if (!lead) break
    const trimmed = line.trimEnd()
    if (!trimmed.endsWith(")")) break
    const sep = trimmed.lastIndexOf("](")
    if (sep < lead[0].length) break
    sawLink = true
    const parsed = httpUrl(trimmed.slice(sep + 2, -1))
    if (!parsed) continue
    const title = trimmed.slice(lead[0].length, sep).trim()
    links.push({ url: parsed.url, host: parsed.host, title })
  }
  const hits = []
  const seen = new Set()
  for (const item of links) {
    if (seen.has(item.url)) continue
    seen.add(item.url)
    const res = byUrl.get(item.url)
    const title = item.title || res?.title || item.host
    const cited = res?.cited ?? ""
    hits.push(cited ? { title, url: item.url, cited_text: cited } : { title, url: item.url })
  }
  for (const res of results) {
    if (seen.has(res.url)) continue
    seen.add(res.url)
    const title = res.title || res.host
    hits.push(res.cited ? { title, url: res.url, cited_text: res.cited } : { title, url: res.url })
  }
  return hits
}
// readWebSearchCall reads a ToolCall.web_search_tool_call (18) payload:
// WebSearchToolCall { args (1): WebSearchArgs { search_term (1), tool_call_id (2) },
// result (2): WebSearchResult oneof { success (1): WebSearchSuccess { references (1):
// WebSearchReference { title (1), url (2), chunk (3) } }, error (2), rejected (3) } }.
// resultKind is 0 when result is omitted, 1 for success, 2 for error, 3 for rejected.
function readWebSearchCall(data, parse) {
  try {
    const wsf = parse(data)
    const args = field(wsf, 1)
    let query = ""
    if (args?.wire === 2) {
      try { query = str(parse(args.data), 1).trim() } catch {}
    }
    const res = field(wsf, 2)
    let resultKind = 0
    const hits = []
    if (res?.wire === 2) {
      try {
        const oneof = parse(res.data).findLast((f) => (f.num === 1 || f.num === 2 || f.num === 3) && f.wire === 2)
        if (oneof) {
          resultKind = oneof.num
          if (oneof.num === 1) {
            for (const r of parse(oneof.data)) {
              if (r.num !== 1 || r.wire !== 2) continue
              const rf = parse(r.data)
              const url = str(rf, 2)
              if (!url) {
                for (const h of parseSearchChunk(str(rf, 3))) hits.push(h)
                continue
              }
              const title = str(rf, 1)
              const cited = trimCited(str(rf, 3))
              hits.push(cited ? { title, url, cited_text: cited } : { title, url })
            }
          }
        }
      } catch {}
    }
    return { query, resultKind, hits }
  } catch {
    return null
  }
}

export class StepCalls {
  constructor(parse) {
    this.parse = parse
    this.started = new Set()
    this.execs = new Set() // the short strings of each exec's args: its tool_call_id among them
    this.partial = new Set() // calls the model is writing in this step
    this.mcp = new Set() // MCP calls announced by a partial or started update
    this.mcpList = new Set() // get_mcp_tools_tool_call (44) calls announced in this step
    this.sawMcpList = false // whether this Run announced get_mcp_tools_tool_call (44) updates
    this.searches = new Set() // web_search_tool_call (18) and web_fetch_tool_call (37) call_ids seen in this Run
    this.webSearches = new Set() // web_search_tool_call (18) call_ids seen in this Run
    this.searchTerms = new Map() // web_search_tool_call (18) search_term by call_id seen in this Run
    this.countedSearches = new Map() // web_search_tool_call (18) call_ids settled in this Run (1 counted, 0 rejected/error)
    this.rejectedSearches = 0 // web_search_request_query (2) calls rejected for missing arguments in this step
    this.replySearches = 0 // completed web_search_tool_call (18) calls awaiting this reply's usage
    this.lastSearch = null // {query, hits} from the latest completed web_search_tool_call (18)
    this.completed44 = new Set() // get_mcp_tools_tool_call (44) completions in this step
    this.exec36 = 0 // mcp_state_exec_args (36) execs in this step (0 bytes, no call_id)
    this.byCursor = new Set()
    this.listedAfter = false // whether tool_requests_listed came after the latest call/update
  }
  // update takes an InteractionUpdate's own field (num) and its fields; it
  // says whether a call was completed by Cursor: one this step wrote (7)
  // and completed (3) with no start on the client (2) and no exec, a
  // web_search_tool_call (18) or web_fetch_tool_call (37) Cursor ran on its own side after started (2),
  // or a get_mcp_tools_tool_call (44) Cursor completed after started (2)
  // without sending mcp_state_exec_args (36) (plugins#635). A completion of
  // an earlier step's call is never counted again.
  update(n, uf) {
    this.lastSearch = null
    if (n !== 2 && n !== 3 && n !== 7) return false
    this.listedAfter = false
    const id = str(uf, 1)
    if (!id) return false
    const call = n !== 3 ? field(uf, 2) : null
    const kinds = call ? this.parse(call.data) : null
    const ws18 = kinds ? field(kinds, 18) : null
    if (kinds?.some((f) => f.num === 15)) this.mcp.add(id)
    if (ws18) {
      this.webSearches.add(id)
      const ws = ws18.wire === 2 ? readWebSearchCall(ws18.data, this.parse) : null
      if (ws?.query) this.searchTerms.set(id, ws.query)
    }
    if (ws18 || kinds?.some((f) => f.num === 37)) this.searches.add(id)
    if (kinds?.some((f) => f.num === 44)) {
      this.mcpList.add(id)
      this.sawMcpList = true
    }
    if (n === 2) this.started.add(id)
    if (n === 7) this.partial.add(id)
    if (n !== 3) return false
    if (this.mcpList.has(id)) {
      if (this.completed44.has(id)) return false
      const before = this.completed
      this.completed44.add(id)
      return this.completed > before
    }
    const ownSearch = this.searches.has(id)
    if (!this.partial.has(id) || (!ownSearch && this.started.has(id)) || this.execs.has(id) || this.byCursor.has(id)) return false
    this.byCursor.add(id)
    if (this.webSearches.has(id) && !this.countedSearches.has(id)) {
      let ws = null
      try {
        const completed = field(uf, 2)
        if (completed?.wire === 2) {
          const c18 = field(this.parse(completed.data), 18)
          if (c18?.wire === 2) ws = readWebSearchCall(c18.data, this.parse)
        }
      } catch {}
      if (this.rejectedSearches > 0) {
        this.rejectedSearches--
        this.countedSearches.set(id, 0)
      } else if (ws && (ws.resultKind === 2 || ws.resultKind === 3)) {
        this.countedSearches.set(id, 0)
      } else {
        this.countedSearches.set(id, 1)
        this.replySearches++
        const query = ws?.query || this.searchTerms.get(id) || ""
        const hits = ws?.hits ?? []
        if (query || hits.length) this.lastSearch = { query, hits }
      }
    }
    return true
  }
  // noteSearchQuery remembers search_term (1) by tool_call_id (2) from an
  // InteractionQuery's web_search_request_query (2 -> 1) as fallback when
  // tool_call_completed (3) omits WebSearchArgs.
  noteSearchQuery(data) {
    try {
      const q = this.parse(data).filter((f) => f.num !== 1).at(-1)
      if (!q || q.num !== 2 || q.wire !== 2) return
      const args = field(this.parse(q.data), 1)
      if (!args || args.wire !== 2) return
      const af = this.parse(args.data)
      const term = str(af, 1).trim()
      const callId = str(af, 2)
      if (callId && term) this.searchTerms.set(callId, term)
    } catch {}
  }
  // takeSearch returns and clears the {query, hits} search card extracted by
  // the latest completed web_search_tool_call (18), or null when none.
  takeSearch() {
    const s = this.lastSearch
    this.lastSearch = null
    return s
  }
  // rejectSearch notes a web_search_request_query (2) rejected for missing
  // arguments so its subsequent tool_call_completed (3) still seals the step
  // without counting toward usage.magpie_searches.
  rejectSearch() {
    this.rejectedSearches++
  }
  // searchWrite reads an ExecServerMessage (2) whose WriteArgs (field 3:
  // path 1, tool_call_id 3) belongs to one of this Run's web_search_tool_call
  // (18) or web_fetch_tool_call (37) calls, with empty exec_id (15) and no MCP args (11). Every write
  // carrying a known search's tool_call_id is answered with WriteResult.rejected
  // (echoing its path) and stays out of execs/answered across steps so a late
  // write after sealBatch never counts against the next step and only
  // tool_call_completed (3) counts the search (plugins#635).
  searchWrite(data) {
    try {
      const es = this.parse(data)
      if (es.some((e) => e.num === 11 || (e.num === 15 && (e.wire !== 2 || e.data.length > 0)))) return null
      const w = es.findLast((e) => e.num === 3 && e.wire === 2)
      if (!w) return null
      const wf = this.parse(w.data)
      const callId = str(wf, 3)
      if (!callId || !this.searches.has(callId)) return null
      const path = str(wf, 1)
      this.listedAfter = false
      return { path }
    } catch {
      return null
    }
  }
  // mcpState reads an ExecServerMessage (2) carrying mcp_state_exec_args (36)
  // in a Run that announces get_mcp_tools_tool_call (44) updates: one 44 call
  // can trigger 0, 1 or multiple 36 queries, so 36 stays out of answered/execs
  // and tool_call_completed (3) counts the 44 call once.
  mcpState(data) {
    if (!this.sawMcpList) return false
    try {
      const es = this.parse(data)
      if (es.some((e) => e.num === 11 || e.num === 10)) return false
      if (!es.some((e) => e.wire === 2 && e.num === 36)) return false
      this.listedAfter = false
      return true
    } catch {
      return false
    }
  }
  // exec notes an exec's args, whatever its kind: each kind keeps its
  // tool_call_id at a field of its own (ShellArgs 4, ReadArgs 2, McpArgs 3),
  // except mcp_state_exec_args (36), which is empty and paired by count with
  // get_mcp_tools_tool_call (44) completions. If #3 came before its exec, it
  // was not completed by Cursor after all.
  exec(data) {
    this.listedAfter = false
    try {
      for (const e of this.parse(data)) {
        if (e.wire === 2 && e.num === 36) {
          this.exec36++
          continue
        }
        if (e.wire !== 2 || EXEC_META.has(e.num)) continue
        try {
          for (const a of this.parse(e.data)) if (a.wire === 2 && a.data.length && a.data.length <= 512) {
            const s = a.data.toString("utf8")
            this.execs.add(s)
            this.byCursor.delete(s)
            if (this.countedSearches.get(s) && this.replySearches > 0) this.replySearches--
            this.countedSearches.delete(s)
          }
        } catch {}
      }
    } catch {}
  }
  listed() {
    this.listedAfter = true
  }
  get completed() {
    return this.byCursor.size + Math.max(0, this.completed44.size - this.exec36)
  }
  // Announced MCP calls still awaiting an exec or a Cursor-side completion.
  // A checkpoint can omit them while their execs are still on the way.
  get pendingMcp() {
    let n = 0
    for (const id of this.mcp) if (!this.execs.has(id) && !this.byCursor.has(id)) n++
    return n
  }
  // writing is how many calls the step wrote (7) that are neither started
  // on the client, sent as an exec, nor completed by Cursor: a call of
  // Cursor's own still running, or one still to be sent
  get writing() {
    let n = 0
    for (const id of this.partial) if ((!this.started.has(id) || this.searches.has(id) || this.mcpList.has(id)) && !this.execs.has(id) && !this.byCursor.has(id) && !this.completed44.has(id)) n++
    return n
  }
  // takeSearches returns how many web_search_tool_call (18) calls Cursor
  // completed since the last reply of this Run, and resets the reply count;
  // web_fetch_tool_call (37) is excluded (yetone/magpie#9584).
  takeSearches() {
    const n = this.replySearches
    this.replySearches = 0
    return n
  }
  // nextStep starts the next step's count (searches stays for the whole Run
  // so a late spill write from an earlier search never counts against the
  // next step; partial.clear() keeps late completions out of completed)
  nextStep() {
    this.partial.clear()
    this.mcp.clear()
    this.mcpList.clear()
    this.completed44.clear()
    this.exec36 = 0
    this.rejectedSearches = 0
    this.lastSearch = null
    this.byCursor.clear()
    this.listedAfter = false
  }
}
// pendingCalls is how many calls a checkpoint (ConversationStateStructure)
// says Cursor waits on: its pending_tool_calls, field 4; null when it
// can't be read
export function pendingCalls(data, parse = nativeFields) {
  try {
    return parse(data).filter((f) => f.num === 4).length
  } catch {
    return null
  }
}

function argsOf(s) {
  try {
    const v = typeof s === "string" ? JSON.parse(s) : s
    if (v && typeof v === "object" && !Array.isArray(v)) return v
  } catch {}
  invalid("invalid tool arguments in native continuation", 400)
}
// These conversions only decide whether a retained exec can be continued.
// Unsupported parts make that request use the legacy history builder instead
// of imposing a new Chat request contract on all callers.
function assistantDisplay(message) {
  const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content ?? []
  if (!Array.isArray(parts) || parts.some((p) => !["text", "reasoning"].includes(p?.type) || typeof p.text !== "string")) invalid("unsupported native assistant display")
  const reasoning = [message.reasoning_content, message.reasoning, message.reasoning_text].find((v) => typeof v === "string" && v.trim()) ?? ""
  return {
    text: parts.filter((p) => p.type === "text").map((p) => p.text).join(""),
    reasoning: reasoning + parts.filter((p) => p.type === "reasoning").map((p) => p.text).join(""),
  }
}
function resultParts(message, limits) {
  const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content
  if (!Array.isArray(parts)) invalid("unsupported native tool result")
  let retained = 0
  return parts.map((part) => {
    if (part?.type === "text" && typeof part.text === "string") {
      retained += Buffer.byteLength(part.text)
      if (retained > limits.outputBytes) invalid("native tool result limit reached")
      return { text: part.text }
    }
    const url = part?.type === "image_url" ? (typeof part.image_url === "string" ? part.image_url : part.image_url?.url)
      : part?.type === "image" && part.source?.type === "base64" ? `data:${part.source.media_type};base64,${part.source.data}` : ""
    const image = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]*={0,2})$/.exec(url ?? "")
    if (!image) invalid("unsupported native tool result content")
    const data = Buffer.from(image[2], "base64")
    retained += data.length
    if (retained > limits.outputBytes) invalid("native tool result limit reached")
    if (!data.length || data.toString("base64").replace(/=+$/, "") !== image[2].replace(/=+$/, "")) invalid("invalid native result image")
    return { data, mimeType: image[1] }
  })
}
function normalizeMessage(m) {
  if (m?.role !== "assistant") return m
  const { text, reasoning } = assistantDisplay(m)
  const out = { ...m, content: text }
  delete out.reasoning
  delete out.reasoning_content
  delete out.reasoning_text
  if (reasoning) out.reasoning_content = reasoning
  if (m.tool_calls) out.tool_calls = m.tool_calls.map((c) => ({
    ...c, type: c.type ?? "function", function: { ...c.function, arguments: argsOf(c.function?.arguments ?? "{}") },
  }))
  return out
}
const historyDigest = (messages) => hash(canonical(messages.map(normalizeMessage)))
function controlsOf(chat, selector, tools) {
  const controls = { ...chat }
  for (const k of ["messages", "stream", "stream_options"]) delete controls[k]
  return hash(canonical({ selector, controls, tools }))
}
// A kept turn's controls are a live Run's without the conversation: a fork
// of it (plugins#1735) is another conversation, its prompt_cache_key a new
// session's, and goes on from the same checkpoint. The model, its
// parameters and the tools are still the turn's.
function keptControlsOf(chat, tools) {
  const { prompt_cache_key, ...rest } = chat
  return controlsOf(rest, "", tools)
}
// Where a request's kept turn would end: before the answer, the run of
// assistant messages before the request's last message (nextTurn).
function keptEnd(messages) {
  let at = Math.max(messages.length - 1, 0)
  while (at > 0 && messages[at - 1]?.role === "assistant") at--
  return at
}
const toolAttachment = (m) => m?.role === "user" && Array.isArray(m.content) && m.content.length > 1
  && m.content[0]?.type === "text" && m.content[0].text === "Attached image(s) from tool result:"
  && m.content.slice(1).every((p) => p?.type === "image_url")
// Claude Code's reminders beside a tool result (plugins#2062): the text
// blocks it puts in the results' own user message (a task reminder, the
// command permissions), which magpie's chat translation sends after the
// tool messages as one user message of their text, joined. Only a message
// that is nothing but <system-reminder> blocks is one: any other word in it
// is the user's, new input that starts a Run of its own as before (#706).
const REMINDERS = /^\s*(?:<system-reminder>(?:(?!<\/?system-reminder>)[\s\S])*<\/system-reminder>\s*)+$/
function remindersOnly(m) {
  if (m?.role !== "user" || Object.keys(m).some((k) => k !== "role" && k !== "content")) return false
  const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content
  if (!Array.isArray(parts) || !parts.length) return false
  if (!parts.every((p) => p?.type === "text" && typeof p.text === "string" && Object.keys(p).length === 2)) return false
  return REMINDERS.test(parts.map((p) => p.text).join(""))
}
// the reminders' words, each block as sent, for the tool result they go in
const reminderParts = (m) => (typeof m.content === "string" ? [m.content] : m.content.map((p) => p.text)).map((text) => ({ type: "text", text }))
// The images a tool returned, as magpie sends them (plugins#2200,
// jjaychen1e). A chat's tool message holds text alone, so magpie's gateway
// (chat.go buildChat's seeLater for a translated request such as Claude
// Code's, chat_text_parts.go toolImagesFollowToolMessages for a chat
// client's own body) ends each result that had images with a note of how
// many follow, and sends them in the user message right after the results:
// each result's images after a header naming its call, "[From the result
// of <tool> (tool call <id>):]" or "[From the result of tool call <id>:]",
// then what that user message carried itself (Claude Code's reminders).
const IMAGES_NOTE = /(?:\n\n)?\[The tool returned (?:an image; it follows|(\d+) images; they follow) in the next message\.\]$/
const FROM = "[From the result of "
const imagePart = (p) => p?.type === "image_url" && Object.keys(p).every((k) => k === "type" || k === "image_url")
// liftedImages reads user message m after the tool messages before it
// (results) as the images those results said follow. It is that only when
// every result saying so has its images, as many as it said, under its own
// call's header, and the rest of m is nothing or reminders alone
// (remindersOnly). The call ids give each image its result, so any number
// of results may share m. Anything else in m (a user's words, an image of
// their own, an image no result announced) is new input, a Run of its
// own, as before. Gives each result's images and text without the note,
// by call id, and the reminders, or null.
function liftedImages(results, m) {
  if (m?.role !== "user" || Object.keys(m).some((k) => k !== "role" && k !== "content") || !Array.isArray(m.content)) return null
  const owed = new Map()
  for (const r of results) {
    if (r?.role !== "tool" || typeof r.tool_call_id !== "string" || typeof r.content !== "string") continue
    const said = IMAGES_NOTE.exec(r.content)
    if (said) owed.set(r.tool_call_id, { n: said[1] ? Number(said[1]) : 1, text: r.content.slice(0, said.index) })
  }
  if (!owed.size) return null
  const images = new Map()
  const parts = m.content
  let i = 0
  while (typeof parts[i]?.text === "string" && parts[i].type === "text" && parts[i].text.startsWith(FROM)) {
    const head = parts[i].text
    const id = [...owed.keys()].find((id) => !images.has(id) && (head === `${FROM}tool call ${id}:]` || head.endsWith(` (tool call ${id}):]`)))
    if (!id) return null
    const got = parts.slice(i + 1, i + 1 + owed.get(id).n)
    if (got.length !== owed.get(id).n || !got.every(imagePart)) return null
    images.set(id, { text: owed.get(id).text, images: got })
    i += 1 + got.length
  }
  if (images.size !== owed.size) return null
  const rest = parts.slice(i)
  if (rest.length && !remindersOnly({ role: "user", content: rest })) return null
  return { images, reminders: rest }
}
// the tool messages right before messages[at], in order
function toolRun(messages, at) {
  let i = at
  while (i > 0 && messages[i - 1]?.role === "tool") i--
  return messages.slice(i, at)
}
// sameArgs is whether arguments a client gave back for a call (given) are
// the ones Cursor sent for it (sent), under the tool's schema. They are the
// same value, or differ only where a client rewrites a call it was given
// (plugins#2106, jjaychen1e):
//   - a field the model left out that the client filled in with the
//     default its schema declares (Claude Code's Edit gives back
//     replace_all: false, which its schema's Zod default adds);
//   - a string the schema asks for that the model wrote as a JSON object's
//     text, given back as that object (magpie sends a Gemini model an
//     object of any fields as a string of JSON text, and reads the string
//     back into the object for the client: gemini_free_objects.go).
// Anything else (another value, a field added without that default, one
// taken away, a string that isn't that object) is a changed call.
const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v)
function sameArgs(given, sent, schema, depth = 0) {
  if (canonical(given) === canonical(sent)) return true
  if (depth > NATIVE_LIMITS.argumentDepth) return false
  const s = plain(schema) ? schema : {}
  if (typeof sent === "string" && plain(given)) {
    if (s.type !== "string") return false
    try {
      const v = JSON.parse(sent)
      return plain(v) && canonical(v) === canonical(given)
    } catch { return false }
  }
  if (Array.isArray(given) && Array.isArray(sent))
    return given.length === sent.length && given.every((v, i) => sameArgs(v, sent[i], s.items, depth + 1))
  if (!plain(given) || !plain(sent)) return false
  const props = plain(s.properties) ? s.properties : {}
  const prop = (k) => Object.hasOwn(props, k) && plain(props[k]) ? props[k] : undefined
  for (const k of Object.keys(sent)) if (!Object.hasOwn(given, k)) return false
  for (const k of Object.keys(given)) {
    if (Object.hasOwn(sent, k)) {
      if (!sameArgs(given[k], sent[k], prop(k), depth + 1)) return false
      continue
    }
    const p = prop(k)
    if (!p || !Object.hasOwn(p, "default") || canonical(p.default) !== canonical(given[k])) return false
  }
  return true
}
// A complete result batch is validated before reserving or writing any exec.
// Only the current exported assistant may omit display reasoning. All earlier
// accepted history must match, including instruction order and attachments.
// tools are the request's (toolsOf), which are the owner's: its controls
// hash them.
function matchResults(batch, messages, tools = []) {
  if (historyDigest(messages.slice(0, batch.prefixLength)) !== batch.prefixDigest) invalid("native continuation history diverged")
  const suffix = messages.slice(batch.prefixLength)
  const assistants = []
  while (suffix[assistants.length]?.role === "assistant") assistants.push(suffix[assistants.length])
  if (!assistants.length) invalid("native continuation is missing its assistant tool calls", 400)
  let content = ""
  let reasoning = ""
  const calls = []
  for (const m of assistants) {
    const unknown = Object.keys(m).filter((k) => !["role", "content", "tool_calls", "reasoning", "reasoning_content", "reasoning_text"].includes(k))
    if (unknown.length) invalid("unsupported assistant fields in native continuation", 400)
    const display = assistantDisplay(m)
    content += display.text
    reasoning += display.reasoning
    for (const c of m.tool_calls ?? []) {
      if (c.type && c.type !== "function") invalid("unsupported native continuation tool call", 400)
      calls.push({ id: c.id, name: c.function?.name, args: argsOf(c.function?.arguments ?? "{}") })
    }
  }
  if (content !== batch.content || reasoning && reasoning !== batch.reasoning) invalid("native continuation assistant output changed")
  const expected = batch.calls.map((c) => ({ id: c.id, name: c.name, args: argsOf(c.args) }))
  const sorted = (v) => [...v].sort((a, b) => String(a.id).localeCompare(String(b.id)))
  const given = sorted(calls), sent = sorted(expected)
  const schemaOf = (name) => tools.find((t) => t?.name === name)?.schema
  if (given.length !== sent.length || given.some((c, i) => c.id !== sent[i].id || c.name !== sent[i].name || !sameArgs(c.args, sent[i].args, schemaOf(c.name))))
    invalid("native continuation tool calls changed")
  let results = suffix.slice(assistants.length)
  // Pi's exact image suffix has no call IDs. Only a single complete result
  // gives it unambiguous ownership; all other shapes rebuild legacy history.
  if (batch.calls.length === 1 && results.length === 2 && results[0]?.role === "tool" && toolAttachment(results[1])) {
    const [result, attachment] = results
    const content = typeof result.content === "string" ? [{ type: "text", text: result.content }] : result.content
    if (!Array.isArray(content)) invalid("unsupported native tool result")
    results = [{ ...result, content: [...content, ...attachment.content.slice(1)] }]
  }
  // magpie's do name their calls (liftedImages): each result's images go to
  // the model in that result, in a batch of any size, and the reminders
  // after them in the last result, as below. A new Run for them rebuilt the
  // whole history uncached on every image a tool returned (plugins#2200).
  // The request keeps them as sent, for the next step's history digest.
  const lifted = results.length > 1 && results.at(-2)?.role === "tool" ? liftedImages(results.slice(0, -1), results.at(-1)) : null
  if (lifted) {
    results = results.slice(0, -1).map((r) => {
      const own = lifted.images.get(r.tool_call_id)
      return own ? { ...r, content: [{ type: "text", text: own.text }, ...own.images] } : r
    })
    if (lifted.reminders.length) {
      const result = results.at(-1)
      const content = typeof result.content === "string" ? [{ type: "text", text: result.content }] : result.content
      if (!Array.isArray(content)) invalid("unsupported native tool result")
      results = [...results.slice(0, -1), { ...result, content: [...content, ...reminderParts({ content: lifted.reminders })] }]
    }
  }
  // Claude Code's reminders after the results go to the model in the last
  // result, after its own output: the live Run takes no user message
  // mid-turn, and a new Run for them rebuilt the whole history uncached
  // (plugins#2062). The request keeps them as sent, so the next step's
  // history and a kept turn's match it byte for byte.
  if (results.length > 1 && results.at(-2)?.role === "tool" && remindersOnly(results.at(-1))) {
    const result = results.at(-2)
    const content = typeof result.content === "string" ? [{ type: "text", text: result.content }] : result.content
    if (!Array.isArray(content)) invalid("unsupported native tool result")
    results = [...results.slice(0, -2), { ...result, content: [...content, ...reminderParts(results.at(-1))] }]
  }
  if (results.some((m) => m?.role !== "tool")) invalid("new input cannot be interleaved with pending native results")
  const ids = new Set()
  for (const m of results) {
    if (ids.has(m.tool_call_id)) invalid("duplicate native tool result", 400)
    ids.add(m.tool_call_id)
    if (!expected.some((c) => c.id === m.tool_call_id)) invalid("unknown native tool result", 400)
  }
  if (ids.size !== expected.length) invalid("all parallel native tool results must be submitted together", 400)
  return [...results].sort((a, b) => a.tool_call_id.localeCompare(b.tool_call_id))
}

// A finished turn's checkpoint, kept for the conversation's next user turn
// (plugins#1402). The next turn's Run starts from the checkpoint's bytes with
// the new user message appended (buildResume), so what the model sees of the
// earlier turns is what Cursor kept of them, its own tool-call ids and
// signed thinking included, and its prompt cache still holds. It is kept
// only when it holds exactly this Run's turn: no call still pending, the
// turns before it and this one, every blob it names, the user's words as
// they were sent, and the final answer as the caller was given it. Else
// finishedTurn says why not ({why}), for the next turn's diagnostic.
function finishedTurn(owner) {
  const cp = owner.checkpoint
  const sent = owner.sent
  if (!cp) return { why: "no-checkpoint" }
  if (!sent || cp.bytes.length + owner.blobSize > owner.limits.blobBytes) return { why: "size" }
  let state
  try { state = nativeFields(cp.bytes) } catch { return { why: "malformed" } }
  if (state.some((f) => f.num === 4)) return { why: "pending" } // pending_tool_calls
  const turns = state.filter((f) => f.num === 8)
  if (turns.length !== (owner.from?.entry.turns ?? 0) + 1) return { why: "turns" }
  const blob = (id) => owner.blobs.get(id.toString("hex"))
  // every blob the state names directly is here to be served again
  for (const f of state) if ([1, 3, 6, 7, 11, 13].includes(f.num) && f.data.length && !blob(f.data)) return { why: "blob" }
  try {
    let last
    for (const t of turns) {
      const turn = blob(t.data)
      if (!turn) return { why: "blob" }
      const tf = nativeFields(turn)
      const agent = field(tf, 1)
      if (!agent || tf.length !== 1) return { why: "turn-shape" }
      last = nativeFields(agent.data)
      const user = field(last, 1)
      if (!user || !blob(user.data)) return { why: "blob" }
      for (const step of last.filter((a) => a.num === 2)) if (!blob(step.data)) return { why: "blob" }
    }
    const user = nativeFields(blob(field(last, 1).data))
    if (str(user, 1) !== sent.text) return { why: "user" }
    if (field(user, 2) && str(user, 2) !== sent.id) return { why: "user" }
    if (field(last, 10) && str(last, 10) !== sent.id) return { why: "user" }
    // the answer: the assistant text after the turn's last tool call
    const said = []
    for (const step of last.filter((a) => a.num === 2).reverse()) {
      const sf = nativeFields(blob(step.data))
      if (sf.length !== 1) return { why: "turn-shape" }
      if (sf[0].num === 2) break
      if (sf[0].num === 1) said.unshift(str(nativeFields(sf[0].data), 1))
    }
    if (!said.length || said.join("") !== owner.segment.content) return { why: "answer" }
  } catch { return { why: "malformed" } }
  return { turns: turns.length }
}
// What the next request adds to a kept turn: the answer as the caller was
// given it, then exactly one new user message of text only. Anything else
// (an edit, a compaction, another answer, tool calls, an image, two user
// messages, a system message) is not the conversation the checkpoint
// holds, and the turn is rebuilt from the request's history as before.
function nextTurn(entry, messages, digest = historyDigest(messages.slice(0, entry.prefixLength))) {
  if (digest !== entry.prefixDigest) return null
  let at = entry.prefixLength
  let content = ""
  let reasoning = ""
  while (messages[at]?.role === "assistant") {
    const m = messages[at++]
    if (Object.keys(m).some((k) => !["role", "content", "reasoning", "reasoning_content", "reasoning_text"].includes(k))) return null
    const display = assistantDisplay(m)
    content += display.text
    reasoning += display.reasoning
  }
  if (at === entry.prefixLength || content !== entry.content || reasoning && reasoning !== entry.reasoning) return null
  const rest = messages.slice(at)
  if (rest.length !== 1) return null
  const [m] = rest
  if (m?.role !== "user" || Object.keys(m).some((k) => !["role", "content", "name"].includes(k))) return null
  const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content
  if (!Array.isArray(parts) || !parts.length) return null
  for (const p of parts) if (p?.type !== "text" || typeof p.text !== "string") return null
  return parts.some((p) => p.text.trim()) ? m : null
}

class Segment {
  constructor(owner, chat) {
    this.owner = owner
    this.prefixLength = chat.messages.length
    this.prefixDigest = historyDigest(chat.messages)
    this.events = []
    this.calls = []
    // answered: the step's execs the bridge answered itself (a refusal, or
    // the MCP tool list). Cursor's tool_requests_listed counts them too.
    this.answered = 0
    this.content = ""
    this.reasoning = ""
    this.expected = null
    this.closed = false
    this.clean = false
    this.waiters = new Set()
  }
  wake() {
    for (const wake of this.waiters) wake()
    this.waiters.clear()
  }
  emit(e) {
    this.owner.retain(bytes(e))
    if (e.text) this.content += e.text
    if (e.reasoning) this.reasoning += e.reasoning
    this.events.push(e)
    this.wake()
  }
  finish(stop) {
    for (const [index, c] of this.calls.entries()) {
      const e = { tool: { index, id: c.id, name: c.name, args: c.args } }
      this.owner.retain(bytes(e))
      this.events.push(e)
    }
    this.owner.retain(bytes(stop))
    this.events.push(stop)
    this.closed = true
    this.wake()
  }
  fail(error) {
    // Errors also override a sealed, as yet undelivered handoff.
    this.events = [{ error }]
    this.closed = true
    this.wake()
  }
  iterator({ replay = false } = {}) {
    const segment = this
    let at = 0
    let errorSent = false
    return {
      async next() {
        for (;;) {
          while (!segment.closed && at >= segment.events.length) await new Promise((r) => segment.waiters.add(r))
          if (!replay && segment.owner.error) {
            if (errorSent) return { done: true }
            errorSent = true
            return { value: { error: segment.owner.error }, done: false }
          }
          if (at < segment.events.length) {
            const event = segment.events[at++]
            if (replay && event.search) continue
            if (replay && event.stop) return { value: { ...event, usage: {
              prompt_tokens: 0, completion_tokens: 0, total_tokens: 0,
              prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
              magpie_native: { accounting: "replayed" },
            } }, done: false }
            return { value: event, done: false }
          }
          return { done: true }
        }
      },
      async return() {
        if (!replay) await segment.owner.cancel("the Chat response was cancelled")
        return { done: true }
      },
      [Symbol.asyncIterator]() { return this },
    }
  }
}

// What a Run cut at its absolute deadline says. It most often lands
// mid-answer, the 200 long sent, so the agent reads only these words; the
// conversation is not lost (asked again, the history goes on a fresh Run),
// and they say so in words agents retry on: "timed out" (Pi, magpie's
// passingSaid) and "retry your request" (plugins#616, yetone/magpie#4419).
// resumeSaid is what X-Magpie-Cursor-Continuity says of the Checkpoint
// resume option for a request: off, or on and, when its Run didn't go on
// from a kept checkpoint, why not (checkpoint=refused: Cursor failed the
// Run that did, before any output, and the request went from history).
// Without a prepared request (or with one that fell back before a Run
// was prepared), only the option.
export function resumeSaid(prepared = {}) {
  if (!("resuming" in prepared ? prepared.resuming : checkpointResume())) return "checkpoint-resume=off"
  const why = prepared.refused ? "refused" : prepared.from || !("resuming" in prepared) ? "" : prepared.keptWhy || "none"
  return "checkpoint-resume=on" + (why ? "; checkpoint=" + why : "")
}

export const LIFETIME_EXPIRED = "native Run lifetime expired: the Run timed out; retry your request"

export class NativeSessionPool {
  constructor(limits = NATIVE_LIMITS) {
    this.limits = limits
    this.entries = new Set()
    this.handles = new Map()
    this.selectors = new Map()
    // finished turns' checkpoints (finishedTurn), least recently used
    // first; the blobs they hold, by account and content hash; and why
    // the last turn of a conversation (account:selector) wasn't kept
    this.saved = new Map()
    this.blobPool = new Map()
    this.pooledBytes = 0
    this.unkept = new Map()
  }
  // selector is conversationID(chat, session): session/cache key AND first
  // user identity. Task subagents sharing a session must not own its parent.
  prepare(tok, chat, selector, tools) {
    const fallback = (reason) => ({ fallback: reason })
    if (!Array.isArray(chat.messages) || bytes(chat) > this.limits.outputBytes) return fallback("history retention limit")
    const account = hash(tok)
    const controls = controlsOf(chat, selector, tools)
    const trailing = []
    const last = chat.messages.at(-1)
    const reminded = chat.messages.at(-2)?.role === "tool" && remindersOnly(last)
    // magpie's images after the results, which may carry reminders too
    // (plugins#2200)
    const lifted = chat.messages.at(-2)?.role === "tool" && !!liftedImages(toolRun(chat.messages, chat.messages.length - 1), last)
    const end = chat.messages.length - (toolAttachment(last) || reminded || lifted ? 2 : 1)
    for (let i = end; i >= 0 && chat.messages[i]?.role === "tool"; i--) trailing.push(chat.messages[i].tool_call_id)
    const handles = trailing.filter((id) => typeof id === "string" && HANDLE.test(id))
    const goOn = () => {
      // Look up ownership before inspecting native history. Restarted callers
      // only need the same permissive history shape the stateless path accepts.
      const found = handles.map((id) => this.handles.get(id))
      if (found.some((v) => !v)) return fallback("owner unavailable")
      const { owner, batch } = found[0]
      if (found.some((v) => v.owner !== owner || v.batch !== batch)) return fallback("different native batches")
      if (owner.account !== account || owner.controls !== controls || owner.error) return fallback("owner incompatible or expired")
      try {
        const results = matchResults(batch, chat.messages, tools)
        // Encoding is pure for the entire batch before any reservation or write.
        const encoded = results.map((m) => owner.encodeResult(m))
        const digest = hash(canonical(results))
        if (batch.resultDigest) {
          // An uncertain or concurrent write is never submitted twice to this
          // exec. History reconstruction uses provided results as imported data.
          if (batch.resultDigest !== digest || !batch.next?.clean) return fallback("result already submitted or busy")
          return { owner, batch, replay: true, segment: batch.next }
        }
        if (owner.state !== "awaiting-results" || owner.segment !== batch || !batch.clean) return fallback("owner busy")
        // A retained Run's absolute timer spans all tool roundtrips. Rebuild
        // near its deadline before writing this batch: otherwise a new Chat
        // segment can lose its transport after already exposing output.
        // The step goes on a fresh retained Run from the supplied history,
        // its results imported, never written to the old exec. As a
        // stateless step (0.2.71 and before) it left the turn's later steps
        // nothing to go on in, each stateless again, and its end kept no
        // checkpoint for the next turn (plugins#2105, jjaychen1e).
        const reserve = Math.min(owner.limits.continueReserve, owner.limits.lifetime * 2 / 3)
        if (owner.expiresAt - Date.now() <= reserve) {
          owner.fail({ status: 410, message: "native Run retired before lifetime deadline" }, "expired")
          const key = account + ":" + selector
          return { account, selector, controls, keptControls: keptControlsOf(chat, tools), selected: !!selector && !this.selectors.has(key), chat, resuming: checkpointResume(), kept: null, keptWhy: "retired" }
        }
        return { owner, batch, results, encoded, digest, chat }
      } catch (e) {
        if (!(e instanceof NativeSessionError)) throw e
        return fallback("history incompatible with retained owner")
      }
    }
    if (handles.length) {
      const resumed = goOn()
      // Reminders the results' owner can't take (gone, busy, changed) are
      // new input past it, as they were before plugins#2062: below. So are
      // magpie's images after them (plugins#2200).
      if (!(reminded || lifted) || !resumed.fallback) return resumed
    }
    // Pending ancestors, new input, and terminal old handles are ordinary
    // imported history, even while a parent Run is still awaiting its results.
    // A fresh user turn whose old native calls all have results imports them
    // into a NEW owner; those results are never submitted to their old exec.
    const historical = chat.messages.flatMap((m) => (m?.tool_calls ?? []).filter((c) => HANDLE.test(c?.id ?? "")))
    if (historical.length) {
      const answered = new Set(chat.messages.filter((m) => m?.role === "tool").map((m) => m.tool_call_id))
      const freshTurn = last?.role === "user" && !toolAttachment(last)
      if (!freshTurn || historical.some((c) => !answered.has(c.id))) return fallback("historical native calls")
    }
    if (selector && this.selectors.has(account + ":" + selector)) {
      if (!historical.length) return fallback("owner busy")
      // New input after results the caller already gave its native calls
      // (words beside a tool result, which a chat request carries as a user
      // message after the tool message; Claude Code's reminders alone go on
      // the results' own Run when it can take them, plugins#2062). The
      // reservation's holder, a parent awaiting results, is left as it is:
      // this Run takes no reservation, and only its own calls resume it.
      if (!this.superseded(account + ":" + selector)) return { account, selector, controls, keptControls: keptControlsOf(chat, tools), selected: false, chat, resuming: checkpointResume() }
      // The holder waits on results the conversation gave a later Run, and
      // the conversation's latest Run has finished: none of it is live, so
      // the reservation goes, and this request takes it and may go on from
      // that Run's kept turn. Held, it skipped savedFor until resultWait
      // let the holder go (plugins#2062). The holder is not cancelled: its
      // own results still find it by their handles.
      this.selectors.delete(account + ":" + selector)
    }
    const resuming = checkpointResume()
    if (!resuming) this.dropAll()
    const keptControls = keptControlsOf(chat, tools)
    const found = resuming && selector ? this.savedFor(account, selector, keptControls, chat) : null
    return { account, selector, controls, keptControls, selected: !!selector, chat, resuming, kept: found?.entry ? found : null, keptWhy: found?.why ?? (resuming && !selector ? "no-session" : "") }
  }
  // savedFor is the kept turn this request goes on from, if its history is
  // exactly that turn's and then the user's new words (nextTurn): looked
  // up by the history's digest up to the answer, under this account and
  // with this model, its parameters and tools (plugins#1735). The turn may
  // be any of the conversation's kept ones, an earlier one when the user
  // went back and edited a later turn (a rewind). Another conversation's
  // (a fork, with a new session) is used only when its history holds tool
  // calls a native Run made, whose ids are 96 random bits: nobody else on
  // the account can send that history without having been given it, as a
  // short common opening ("hi") could be. The conversation's own kept
  // turn is taken first, then the newest.
  // Else {why}: expired, changed (tools, request fields, model), history
  // (none of this history, or an edited answer), unkept- and why the
  // conversation's last turn wasn't kept, or none kept.
  savedFor(account, selector, controls, chat) {
    const conv = account + ":" + selector
    const now = Date.now()
    const end = keptEnd(chat.messages)
    let digest
    const prefix = () => (digest ??= historyDigest(chat.messages.slice(0, end)))
    let expired = false
    for (const [k, e] of this.saved) {
      if (now - e.at <= this.limits.savedTTL) continue
      if (e.account === account && (e.conv === conv || e.prefixLength === end && e.prefixDigest === prefix())) expired = true
      this.drop(k)
    }
    const same = []
    for (const e of this.saved.values()) {
      if (e.account !== account || e.prefixLength !== end || !(e.conv === conv || e.forkable)) continue
      if (e.prefixDigest === prefix()) same.push(e)
    }
    const usable = same.filter((e) => e.controls === controls)
    // newest first, the conversation's own before a fork's
    usable.reverse().sort((a, b) => (b.conv === conv) - (a.conv === conv))
    for (const entry of usable) {
      try {
        const message = nextTurn(entry, chat.messages, digest)
        if (message) return { entry, message }
      } catch (e) {
        if (!(e instanceof NativeSessionError)) throw e
      }
    }
    if (same.length && !usable.length) return { why: "changed" }
    if (usable.length) return { why: "history" }
    if (expired) return { why: "expired" }
    if (this.unkept.has(conv)) return { why: "unkept-" + this.unkept.get(conv) }
    for (const e of this.saved.values()) if (e.conv === conv) return { why: e.controls === controls ? "history" : "changed" }
    return { why: "none" }
  }
  // save keeps a delivered final turn's checkpoint for the conversation's
  // next turn, beside its earlier ones (plugins#1735), so that a rewind to
  // one of them or a fork of it goes on from Cursor's state too. A blob
  // the kept turns share (the system prompt, the earlier turns' tool
  // results) is kept once per account, by its content's hash, and counted
  // once against savedBytes: a blob's id may not be its hash.
  save(owner) {
    if (!owner.resuming || !checkpointResume()) return
    if (!owner.selector || owner.error || owner.state !== "complete" || !owner.segment.clean) return
    const conv = owner.account + ":" + owner.selector
    const turn = finishedTurn(owner)
    if (!turn.turns) {
      // the turns kept before it stay: a rewind may still go on from them
      this.unkept.delete(conv)
      this.unkept.set(conv, turn.why)
      while (this.unkept.size > this.limits.savedPerProcess) this.unkept.delete(this.unkept.keys().next().value)
      return
    }
    this.unkept.delete(conv)
    const segment = owner.segment
    const controls = owner.keptControls
    if (!controls) return
    const key = [conv, controls, segment.prefixDigest, hash(segment.content + "\0" + segment.reasoning)].join(":")
    this.drop(key)
    const blobs = new Map()
    for (const [id, buf] of owner.blobs) {
      const at = owner.account + ":" + hash(buf)
      const pooled = this.blobPool.get(at)
      if (pooled) pooled.refs++
      else {
        this.blobPool.set(at, { buf, refs: 1 })
        this.pooledBytes += buf.length
      }
      blobs.set(id, at)
    }
    this.saved.set(key, {
      key,
      account: owner.account,
      selector: owner.selector,
      conv,
      controls,
      // a fork may go on from it: its history holds this Run's tool
      // calls, or the kept turn's it went on from
      forkable: owner.segments > 0 || !!owner.from?.entry.forkable,
      resolution: canonical(owner.resolution ?? null),
      prefixLength: segment.prefixLength,
      prefixDigest: segment.prefixDigest,
      content: segment.content,
      reasoning: segment.reasoning,
      state: Buffer.from(owner.checkpoint.bytes),
      blobs,
      known: new Set(owner.knownHashes),
      turns: turn.turns,
      at: Date.now(),
    })
    const now = Date.now()
    for (const [k, e] of this.saved) if (now - e.at > this.limits.savedTTL) this.drop(k)
    const count = (f) => { let n = 0; for (const e of this.saved.values()) if (f(e)) n++; return n }
    const bytes = () => { let n = this.pooledBytes; for (const e of this.saved.values()) n += e.state.length; return n }
    for (;;) {
      const conversationOver = count((e) => e.conv === conv) > this.limits.savedPerConversation
      const accountOver = count((e) => e.account === owner.account) > this.limits.savedPerAccount
      if (!conversationOver && !accountOver && this.saved.size <= this.limits.savedPerProcess && bytes() <= this.limits.savedBytes) break
      // the least recently used, of this conversation or account when it is
      // the one over
      const oldest = [...this.saved.values()].find((e) => conversationOver ? e.conv === conv : !accountOver || e.account === owner.account)
      if (!oldest) break
      this.drop(oldest.key)
    }
  }
  // drop lets a kept turn go, and every pooled blob only it held.
  drop(key) {
    const entry = this.saved.get(key)
    if (!entry) return
    this.saved.delete(key)
    for (const at of entry.blobs.values()) {
      const pooled = this.blobPool.get(at)
      if (!pooled || --pooled.refs > 0) continue
      this.blobPool.delete(at)
      this.pooledBytes -= pooled.buf.length
    }
  }
  // refused is a kept turn Cursor failed a Run of before any output
  // (stale, or naming what Cursor lost): it is not tried again.
  refused(lent) {
    if (lent?.kept && this.saved.get(lent.kept.key) === lent.kept) this.drop(lent.kept.key)
  }
  // take lends a kept turn to a Run that goes on from it, by the model and
  // parameters it was made with. The turn stays kept, read only, for the
  // next rewind or fork of it (plugins#1735), and is used again first.
  take(prepared, resolution) {
    const found = prepared.kept
    prepared.kept = null
    if (!found) return null
    const entry = this.saved.get(found.entry.key)
    if (entry !== found.entry) {
      prepared.keptWhy = "taken"
      return null
    }
    if (entry.resolution !== canonical(resolution ?? null)) {
      prepared.keptWhy = "model"
      return null
    }
    this.saved.delete(entry.key)
    entry.at = Date.now()
    this.saved.set(entry.key, entry)
    const blobs = new Map()
    for (const [id, at] of entry.blobs) blobs.set(id, this.blobPool.get(at).buf)
    return { entry: { ...entry, blobs, kept: entry }, message: found.message }
  }
  create(prepared, resolution, wire, opts) {
    if (prepared.fallback || prepared.selected && this.selectors.has(prepared.account + ":" + prepared.selector)) return null
    const crowded = () => this.entries.size >= this.limits.perProcess || [...this.entries].filter((e) => e.account === prepared.account).length >= this.limits.perAccount
    while (crowded()) {
      const accountFull = [...this.entries].filter((e) => e.account === prepared.account).length >= this.limits.perAccount
      const finished = [...this.entries].find((e) => ["complete", "failed", "cancelled", "expired"].includes(e.state) && (!accountFull || e.account === prepared.account))
      if (!finished) return null
      this.forget(finished)
    }
    const from = this.take(prepared, resolution)
    let owner
    try { owner = new NativeSession(this, prepared, resolution, wire, opts) }
    catch (e) {
      if (!(e instanceof NativeSessionError)) throw e
      return null
    }
    owner.from = from
    // A Run of this conversation still live may be abandoned after this one
    // starts: what it then owes is bounded before this start, so this Run's
    // own dashboard events are never collected as its debt.
    // One that waits on the caller's results owes its step now, for this
    // Run to collect, rather than when it is abandoned at resultWait.
    const at = Date.now()
    for (const e of this.entries) {
      if (e.account !== owner.account || !e.selector || e.selector !== owner.selector) continue
      e.laterRunAt ??= at
      if (e.state === "awaiting-results") e.accounting?.handover()
    }
    this.entries.add(owner)
    if (prepared.selected) this.selectors.set(owner.account + ":" + owner.selector, owner)
    return owner
  }
  // superseded: the reservation's holder waits on results, and a later Run
  // of its conversation began (with the results, past it) and has
  // finished, the conversation's latest. A holder still running, or any Run
  // of the conversation still at work (opening, running, writing results,
  // finishing), keeps it single-flight as before.
  superseded(key) {
    const holder = this.selectors.get(key)
    if (holder?.state !== "awaiting-results") return false
    const ended = new Set(["awaiting-results", "complete", "failed", "cancelled", "expired"])
    let latest
    for (const e of this.entries) {
      if (e.account + ":" + e.selector !== key) continue
      if (!ended.has(e.state)) return false
      latest = e
    }
    return latest !== holder && latest?.state === "complete"
  }
  release(owner) {
    const key = owner.account + ":" + owner.selector
    if (this.selectors.get(key) === owner) this.selectors.delete(key)
  }
  forget(owner) {
    owner.accounting?.abandon()
    clearTimeout(owner.replayTimer)
    this.release(owner)
    this.entries.delete(owner)
    for (const [id, h] of this.handles) if (h.owner === owner) this.handles.delete(id)
    owner.blobs.clear()
    owner.checkpoint = null
    owner.execs.clear()
    owner.nativeCalls.clear()
    owner.stepUsages.clear()
    owner.usageOrder = []
    owner.lastStepUsage = null
  }
  dropAll() {
    this.saved.clear()
    this.blobPool.clear()
    this.pooledBytes = 0
    this.unkept.clear()
  }
  async clear() {
    this.dropAll()
    await Promise.all([...this.entries].map((e) => e.cancel("native owner removed")))
    for (const e of this.entries) {
      clearTimeout(e.replayTimer)
      this.forget(e)
    }
  }
}

class NativeSession {
  constructor(pool, prepared, resolution, wire, { search = false, searchCards = false } = {}) {
    Object.assign(this, prepared)
    this.pool = pool
    this.limits = pool.limits
    this.resolution = resolution
    this.wire = wire
    this.identity = randomBytes(12).toString("hex")
    this.state = "opening"
    this.ac = new AbortController()
    this.execs = new Map()
    this.nativeCalls = new Map()
    // what Cursor said of the step's calls besides its execs (plugins#550)
    this.stepCalls = new StepCalls(nativeFields)
    this.blobs = new Map()
    this.knownHashes = new Set()
    this.blobSize = 0
    this.retainedBytes = 0
    this.sequence = 0
    this.segments = 0
    // the model calls of the turn so far, and what was said before the
    // latest one began: the last step's own share of the turn (#156)
    this.steps = 1
    this.stepSaid = 0
    this.stepUsages = new Map()
    this.usageOrder = []
    this.lastStepUsage = null
    this.said = 0
    this.wrote = 0
    this.terminal = false
    this.segment = new Segment(this, prepared.chat)
    this.retain(bytes(prepared.chat))
    this.expireIn(this.limits.lifetime)
    // whether this Run lets Cursor's own web search/fetch through
    // (plugins#635, yetone/magpie#9027); defaults to off when omitted
    this.search = !!search
    // whether the host reads magpie_search SSE chunks (magpie.searchCards)
    this.searchCards = !!searchCards
    this.quiet = new Quiet(this.limits, (e) => this.fail(e), { path: "native", model: resolution?.id })
    this.quiet.nextStep(this.steps)
  }
  // the account's conversation, session and model, for stepScale
  // (plugins#1615): answerOf sets scale; without it, the conversation alone
  get scaleKey() {
    return this.scale ?? (this.account && this.selector ? this.account + ":" + this.selector : "")
  }
  // expireIn sets the Run's absolute deadline ms from now: from its start,
  // the whole lifetime; a test brings it in after the first answer
  expireIn(ms) {
    clearTimeout(this.lifetimeTimer)
    this.expiresAt = Date.now() + ms
    this.lifetimeTimer = later(() => this.fail({ status: 410, message: LIFETIME_EXPIRED }, "expired"), ms)
  }
  retain(n) {
    if (this.retainedBytes + n > this.limits.outputBytes) invalid("native output/history retention limit reached", 503)
    this.retainedBytes += n
  }
  attach(signal, segment = this.segment) {
    if (signal?.aborted) {
      this.fail({ status: 410, message: "the Chat request was already cancelled" }, "cancelled")
      return
    }
    const abort = () => this.fail({ status: 410, message: "the Chat request was cancelled" }, "cancelled")
    signal?.addEventListener("abort", abort, { once: true })
    segment.detach = () => signal?.removeEventListener("abort", abort)
  }
  delivered(segment = this.segment) {
    if (this.error) return
    segment.clean = true
    segment.detach?.()
    if (this.state === "complete" && segment === this.segment) {
      this.accounting?.delivered()
      this.pool.save(this)
    }
  }
  closeTransport() {
    if (this.transportClosed) return
    this.transportClosed = true
    clearInterval(this.runHeartbeat)
    clearInterval(this.execHeartbeat)
    clearTimeout(this.batchTimer)
    clearTimeout(this.resultTimer)
    clearTimeout(this.drainTimer)
    clearTimeout(this.usageTimer)
    clearTimeout(this.lifetimeTimer)
    this.quiet.pause()
    this.ac.abort()
    this.transport?.close()
  }
  fail(error, state = "failed") {
    if (this.error || this.state === "complete") return
    this.error = error
    this.state = state
    // a cancelled Run is the caller's doing, not a failure to trace
    if (state !== "cancelled") this.quiet.failed(error)
    this.segment.fail(error)
    for (const segment of this.batches ?? []) segment.detach?.()
    this.segment.detach?.()
    this.closeTransport()
    // A failed transport has no reusable execs. Forget its handles immediately;
    // subsequent caller-supplied history takes the stateless path.
    this.pool.forget(this)
  }
  async cancel(message) {
    this.fail({ status: 410, message }, "cancelled")
    await this.pumpTask
  }
  bind(transport, blobs, estimate, known = blobs.keys()) {
    if (this.transportClosed || this.error) {
      transport.close()
      return
    }
    this.transport = transport
    this.estimate = estimate
    this.stepEstimate = estimate
    this.blobs = blobs
    this.knownHashes = new Set(known)
    this.blobSize = [...blobs.values()].reduce((n, b) => n + b.length, 0)
    if (this.blobSize > this.limits.blobBytes) invalid("native bootstrap blob limit reached", 503)
    if (this.error) return this.closeTransport()
    this.state = "running"
    const { pb } = this.wire
    const heartbeat = (message) => {
      try { this.send(message) } catch (e) { this.fail(failureOf(e)) }
    }
    this.runHeartbeat = setInterval(() => heartbeat(pb().bytes(7, Buffer.alloc(0)).done()), 5000)
    this.execHeartbeat = setInterval(() => {
      for (const c of this.execs.values()) if (!c.submitted) heartbeat(pb().bytes(5, pb().bytes(3, pb().varint(1, c.requestID))).done())
    }, 3000)
    this.runHeartbeat.unref?.()
    this.execHeartbeat.unref?.()
  }
  send(message) {
    if (this.error || this.transportClosed) invalid("native transport is no longer writable", 410)
    this.quiet.trace?.frame("out", message)
    this.transport.send(message)
  }
  // reply answers one of Cursor's KV requests once the outbound queue has
  // room. Cursor asks for every history blob at once, hundreds for a long
  // conversation, faster than a slow link takes the replies: the decoder
  // waits for the queue rather than failing the Run (#142).
  async reply(message) {
    await this.transport.room?.(message.length + 5)
    this.send(message)
  }
  execClose(id) {
    this.send(this.wire.pb().bytes(5, this.wire.pb().bytes(1, this.wire.pb().varint(1, id))).done())
  }
  encodeResult(message) {
    const { pb } = this.wire
    const success = pb()
    for (const item of resultParts(message, this.limits)) {
      if (item.text !== undefined) success.bytes(1, pb().bytes(1, pb().str(1, item.text)))
      else success.bytes(1, pb().bytes(2, pb().bytes(1, item.data).str(2, item.mimeType)))
    }
    if (message.is_error === true || message.isError === true) success.varint(2, 1)
    return pb().bytes(1, success).done() // McpResult.success, not stored McpToolResult
  }
  resume(prepared, signal) {
    if (prepared.replay) return this.response(prepared.segment, true)
    const batch = prepared.batch
    if (this.error || this.state !== "awaiting-results" || this.segment !== batch || batch.resultDigest) invalid("native continuation is already reserved")
    const next = new Segment(this, prepared.chat)
    this.attach(signal, next)
    if (this.error) invalid(this.error.message, this.error.status)
    // Reserve synchronously. Competing continuations cannot interleave writes.
    batch.resultDigest = prepared.digest
    batch.next = next
    this.segment = next
    this.state = "submitting"
    // a step owed at a later Run's start and not collected yet is this Run's
    // to count again, in its own final
    this.accounting?.resumed()
    clearTimeout(this.resultTimer)
    clearTimeout(this.batchTimer)
    this.batchTimer = null
    this.nextStep(prepared.estimate)
    try {
      for (let i = 0; i < prepared.results.length; i++) {
        const call = batch.calls.find((c) => c.id === prepared.results[i].tool_call_id)
        const elapsed = call.receivedAt ? Math.max(0, Math.min(0x7fffffff, Date.now() - call.receivedAt)) : 0
        const msg = this.wire.pb().varint(1, call.requestID)
        if (call.execID) msg.str(15, call.execID)
        msg.varint(39, elapsed)
        msg.bytes(11, prepared.encoded[i])
        this.resultSubmitted = true
        this.send(this.wire.pb().bytes(2, msg).done())
        call.submitted = true
        this.execClose(call.requestID)
      }
      this.state = "running"
      this.quiet.resume()
    } catch (e) {
      const error = failureOf(e)
      this.fail({ status: error.status, message: `${error.message}; native result submission failed; its outcome is uncertain and cannot be replayed` })
    }
    return this.response(next)
  }
  response(segment = this.segment, replay = false) {
    return {
      events: segment.iterator({ replay }),
      cancel: () => replay ? Promise.resolve() : this.cancel("the Chat response was cancelled"),
      resolution: this.resolution,
      delivered: () => replay || this.delivered(segment),
      diagnostic: `same-run; bootstrap=${this.from ? "checkpoint" : "imported-history"}; new-turn=${this.resuming ? "checkpoint" : "stateless"}; missing-owner=stateless; ${resumeSaid(this)}${replay ? "; replay=true" : ""}`,
    }
  }
  acceptCall(call) {
    if (!Number.isInteger(call.requestID)) invalid("native tool call is missing its exec request ID", 502)
    const prior = this.execs.get(call.requestID)
    const digest = hash(canonical({ requestID: call.requestID, execID: call.execID, nativeID: call.nativeID, name: call.name, args: argsOf(call.args) }))
    if (prior) {
      if (prior.digest !== digest) invalid("native exec identity changed during retransmission", 502)
      return
    }
    // A retransmission of the final exec can arrive after it sealed its batch.
    // Validate that identity first; only a new exec violates the sealed phase.
    if (this.terminal || this.state === "awaiting-results") invalid("native call arrived after its batch was sealed", 502)
    if (call.nativeID && this.nativeCalls.has(call.nativeID)) invalid("native tool-call ID was reused for another exec", 502)
    call.id = `call_cursor_${this.identity}_${this.segments}_${this.segment.calls.length}`
    call.digest = digest
    call.receivedAt = Date.now()
    this.execs.set(call.requestID, call)
    if (call.nativeID) this.nativeCalls.set(call.nativeID, call)
    this.segment.calls.push(call)
    this.retain(bytes(call))
    this.said += call.args.length
    this.waitForBatch()
    this.sealBatch()
  }
  // nextStep is Cursor's next model call in the same turn: after the
  // caller's results, or after a step whose calls were all answered here.
  nextStep(estimate) {
    this.steps++
    this.stepCalls.nextStep()
    this.quiet.nextStep(this.steps)
    this.stepSaid = this.said
    this.lastStepUsage = null
    if (estimate != null) this.stepEstimate = estimate
  }
  modelCallCompleted(fields) {
    const id = str(fields, 1)
    const entry = {
      usage: this.wire.usageOf(fields, 1),
      measuredInput: fields.some((f) => [2, 4, 5].includes(f.num)),
      measuredOutput: fields.some((f) => f.num === 3),
      hasReasoning: fields.some((f) => f.num === 6),
    }
    const key = id || `step:${this.steps}:${this.stepUsages.size}`
    if (!this.stepUsages.has(key)) this.usageOrder.push(entry)
    else this.usageOrder[this.usageOrder.indexOf(this.stepUsages.get(key))] = entry
    this.stepUsages.set(key, entry)
    this.lastStepUsage = entry
    // the count of the step whose calls wait to be handed over
    if (this.state === "awaiting-results" && this.segment.awaitingUsage && this.usageOrder.length >= this.steps) this.handOff(this.segment, entry)
  }
  // ownUsage is the count of the step being sealed when Cursor sent it
  // already: one count per model call, in order, so the step's (the
  // steps-th) is in once as many have come. A step whose calls were all
  // answered here has its count sent after the next step began, which is
  // why lastStepUsage can't tell.
  ownUsage() {
    const e = this.usageOrder.length >= this.steps ? this.usageOrder.at(-1) : null
    return e && !e.billed ? e : null
  }
  // billed is what the steps handed over with their own count
  // (ModelCallCompletedUpdate) already said: the final and a debt leave it
  // out. unbilled is what the other counts Cursor sent say.
  billed() {
    return this.sumOf([...this.stepUsages.values()].filter((e) => e.billed))
  }
  unbilled() {
    return this.sumOf([...this.stepUsages.values()].filter((e) => !e.billed))
  }
  sumOf(entries) {
    const u = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 }
    for (const e of entries) for (const k of Object.keys(u)) u[k] += e.usage[k] ?? 0
    return u
  }
  // handOff ends a sealed batch's segment: with its step's own count when
  // Cursor sent one (plugins#1615), else 0 and pending, the turn's final
  // or a later Run billing it.
  handOff(segment, entry) {
    clearTimeout(this.usageTimer)
    this.usageTimer = null
    segment.awaitingUsage = false
    if (segment.closed || this.error) return
    const searches = this.stepCalls.takeSearches()
    const searchUsage = searches > 0 ? { magpie_searches: searches } : {}
    const counted = entry && (entry.measuredInput || entry.measuredOutput)
    if (!counted) {
      const e = this.stepEstimate ?? 0
      segment.finish({ stop: "tool_calls", usage: e > 0 && estimateSteps()
        ? estimatedUsage(stepScale.scaled(this.scaleKey, e), { magpie_native: { accounting: "pending" }, ...searchUsage })
        : {
            prompt_tokens: 0, completion_tokens: 0, total_tokens: 0,
            prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
            magpie_native: { accounting: "pending" },
            ...searchUsage,
          } })
      return
    }
    entry.billed = true
    this.billedSteps = (this.billedSteps ?? 0) + 1
    const u = entry.usage
    const prompt = u.input + u.cacheRead + u.cacheWrite
    if (entry.measuredInput) stepScale.learn(this.scaleKey, prompt, this.stepEstimate ?? 0)
    segment.finish({ stop: "tool_calls", usage: {
      prompt_tokens: prompt, completion_tokens: u.output, total_tokens: prompt + u.output,
      prompt_tokens_details: { cached_tokens: u.cacheRead, cache_write_tokens: u.cacheWrite },
      ...(entry.hasReasoning ? { completion_tokens_details: { reasoning_tokens: u.reasoning } } : {}),
      ...searchUsage,
    } })
  }
  // waitForBatch gives the step batchWait from its latest call, answered
  // call, count, text or heartbeat, not from its first. Cursor sends each
  // call once the model has written its arguments, so a step of many long
  // calls arrives over longer than batchWait while never pausing that long
  // (#155), and one long call is written with only heartbeats meanwhile
  // (#377); a heartbeat-only stretch is bounded by quiet. The failure says
  // how much of the batch came, so a stall reads apart from a slow call.
  waitForBatch() {
    clearTimeout(this.batchTimer)
    const since = Date.now()
    this.batchTimer = later(() => {
      const s = this.segment
      if (s.expected == null && s.calls.length && !this.resultSubmitted) this.missingCount()
      else this.fail({ status: 502, message: `Cursor did not complete its declared native tool batch: ${s.calls.length} of ${s.expected ?? "?"} calls came, ${s.answered} answered here${this.stepCalls.completed ? `, ${this.stepCalls.completed} completed by Cursor` : ""}, none since ${Date.now() - since} ms` })
    }, this.limits.batchWait)
  }
  missingCount() {
    this.fail({ status: 502, message: "Cursor did not declare its native tool batch", retentionIneligible: !this.resultSubmitted })
  }
  // A call of the model's step the bridge answered itself: a refused tool (a
  // name it doesn't serve, Cursor's own tools) or get_mcp_tools. Cursor's
  // count is of every call the step made, so it counts toward the batch;
  // never handed to the caller (#142).
  answeredCall() {
    if (this.terminal || this.state === "awaiting-results") return
    this.segment.answered++
    if (this.batchTimer) this.waitForBatch()
    this.sealBatch()
  }
  // A call of the step Cursor completed by itself (plugins#550): in its
  // count, and never sent as an exec.
  completedByCursor() {
    if (this.terminal || this.state === "awaiting-results") return
    if (this.batchTimer) this.waitForBatch()
    this.sealBatch()
  }
  // A checkpoint whose state waits on just the calls handed to the caller,
  // after the step's count came at the end of the step's calls, is a step
  // Cursor has finished: what more the count says will not come (plugins#550).
  // When the count was sent before or between the step's calls, a mid-batch
  // checkpoint after an early call has only the calls sent so far in
  // pending_tool_calls and must not seal the batch early before the
  // remaining calls arrive. Even a count after a partial/started MCP update
  // can precede its exec: a checkpoint omitting that call must wait for it.
  waitedOn(data) {
    const s = this.segment
    if (this.terminal || this.state === "awaiting-results" || s.closed || s.expected == null || !s.calls.length || !this.stepCalls.listedAfter || this.stepCalls.pendingMcp) return
    if (pendingCalls(data) !== s.calls.length) return
    s.waitedOn = true
    this.sealBatch()
  }
  listed(count) {
    if (!Number.isSafeInteger(count) || count < 1) invalid("invalid native tool count", 502)
    if (this.segment.expected != null && this.segment.expected !== count) {
      // Conflicting counts leave the native step boundary ambiguous. Retire
      // this owner; Chat may rebuild from history only if no native result
      // was submitted to this Run.
      this.fail({ status: 502, message: "inconsistent native tool count", retentionIneligible: !this.resultSubmitted, continuityReason: "inconsistent-batch-count" })
      return
    }
    this.segment.expected = count
    this.stepCalls.listed()
    if (this.state === "awaiting-results") return // an identical retransmission
    this.waitForBatch()
    this.sealBatch()
  }
  sealBatch() {
    const segment = this.segment
    if (segment.expected == null) return
    const made = segment.calls.length + segment.answered
    if (made > segment.expected) invalid("native tool batch exceeded its declared count", 502)
    // the calls Cursor completed by itself make up the rest (plugins#550)
    if ((made + this.stepCalls.completed < segment.expected && !segment.waitedOn) || segment.closed) return
    if (!segment.calls.length) {
      // Every call of the step was answered here: Cursor goes on with the
      // turn by itself, and its next step lists a count of its own.
      segment.expected = null
      segment.answered = 0
      clearTimeout(this.batchTimer)
      this.batchTimer = null
      this.nextStep()
      return
    }
    clearTimeout(this.batchTimer)
    this.batchTimer = null
    this.state = "awaiting-results"
    // Cursor waits on the caller now: resultWait bounds the wait
    this.quiet.pause()
    this.batches ??= []
    this.batches.push(segment)
    for (const c of segment.calls) this.pool.handles.set(c.id, { owner: this, batch: segment })
    // The step's own count comes just after its tool count (plugins#1615):
    // the calls wait for it, up to usageWait. A Run that sent none in a
    // step's wait, and none at all, is not waited on again.
    const own = this.ownUsage()
    if (own) this.handOff(segment, own)
    else if (!(this.limits.usageWait > 0) || (this.noStepUsage && !this.stepUsages.size)) this.handOff(segment, null)
    else {
      segment.awaitingUsage = true
      this.usageTimer = later(() => {
        this.noStepUsage = true
        this.handOff(segment, null)
      }, this.limits.usageWait)
    }
    this.segments++
    this.resultTimer = later(() => this.fail({ status: 410, message: "native tool-result deadline expired" }, "expired"), this.limits.resultWait)
  }
  store(id, data) {
    if (!id.length) invalid("native blob ID is empty", 502)
    const key = id.toString("hex")
    if (this.knownHashes.has(key) && hash(data) !== key) invalid("native content-addressed bootstrap blob changed", 502)
    const size = this.blobSize - (this.blobs.get(key)?.length ?? 0) + data.length
    if (size + (this.checkpoint?.bytes.length ?? 0) > this.limits.blobBytes) invalid("native blob retention limit reached", 503)
    // Incoming IDs are opaque: a fixed-root ID need not be SHA-256(data).
    this.blobs.set(key, Buffer.from(data))
    this.blobSize = size
    this.validateCheckpoint()
  }
  checkpointReceived(data) {
    if (data.length + this.blobSize > this.limits.blobBytes) invalid("native checkpoint retention limit reached", 503)
    nativeFields(data)
    this.checkpoint = { bytes: Buffer.from(data), sequence: ++this.sequence, status: "incomplete", terminal: this.terminal }
    this.validateCheckpoint()
  }
  validateCheckpoint() {
    if (!this.checkpoint) return
    const state = nativeFields(this.checkpoint.bytes)
    const missing = new Set()
    let supported = true
    const get = (id) => {
      const key = id.toString("hex")
      const b = this.blobs.get(key)
      if (!b) missing.add(key)
      return b
    }
    const refs = new Set([1, 3, 6, 7, 11, 13])
    const known = new Set(Array.from({ length: 34 }, (_, i) => i + 1).filter((n) => n !== 2))
    // These shapes contain additional state/reference contracts which are not
    // implemented by the caller-MCP bridge. Preserve their bytes without
    // claiming reference closure or restart eligibility.
    const complex = new Set([3, 6, 7, 11, 12, 13, 15, 16, 20, 24, 29, 30, 31, 32])
    for (const f of state) {
      if (!known.has(f.num) || complex.has(f.num)) supported = false
      if (refs.has(f.num) && f.data.length) get(f.data)
      if (f.num !== 8) continue
      const turn = get(f.data)
      if (!turn) continue
      const tf = nativeFields(turn)
      const agent = field(tf, 1)
      if (!agent || tf.some((f) => f.num !== 1)) { supported = false; continue }
      const agentFields = nativeFields(agent.data)
      if (!field(agentFields, 1)?.data.length) supported = false
      for (const a of agentFields) {
        if (a.num === 1) {
          const user = get(a.data)
          if (user) nativeFields(user)
        } else if (a.num === 2) {
          const step = get(a.data)
          if (step) {
            const sf = nativeFields(step)
            if (sf.length !== 1 || ![1, 2, 3].includes(sf[0].num)) supported = false
            else {
              const stepFields = nativeFields(sf[0].data)
              if (sf[0].num === 2 && (stepFields.length !== 1 || stepFields[0].num !== 15)) supported = false
            }
          }
        } else if (![3, 4, 5, 6].includes(a.num)) supported = false
      }
    }
    this.checkpoint.missing = missing.size
    this.checkpoint.status = !supported ? "unsupported" : missing.size ? "incomplete" : "complete"
    this.checkpoint.terminal = this.terminal
  }
  terminalSeen(fields) {
    if (this.segment.calls.length) invalid("Cursor ended a turn with unresolved native tool calls", 502)
    this.terminal = true
    this.state = "finalizing"
    this.usageFields = fields
    if (this.checkpoint) this.checkpoint.terminal = true
    clearTimeout(this.batchTimer)
    this.drainTimer = later(() => {
      Promise.resolve().then(() => this.complete()).catch((e) => this.fail(failureOf(e)))
    }, this.limits.drain)
  }
  complete() {
    if (this.completionTask) return this.completionTask
    if (this.error || this.state === "complete") return
    if (!this.terminal) invalid("native Run ended before TurnEnded or a complete final answer", 502)
    const { usageOf } = this.wire
    const turnInput = this.usageFields?.some((f) => [1, 3, 4].includes(f.num))
    const turnOutput = this.usageFields?.some((f) => f.num === 2)
    const last = this.lastStepUsage
    const measuredInput = turnInput || !!last?.measuredInput
    const measuredOutput = turnOutput || !!last?.measuredOutput
    const u = usageOf(this.usageFields ?? [])
    if (!turnInput && last?.measuredInput) Object.assign(u, { input: last.usage.input, cacheRead: last.usage.cacheRead, cacheWrite: last.usage.cacheWrite })
    if (!turnOutput && last?.measuredOutput) Object.assign(u, { output: last.usage.output, reasoning: last.usage.reasoning })
    if (!measuredInput) u.input = this.estimate
    if (!measuredOutput) u.output = Math.floor((this.said + 3) / 4)
    // A turn of several model calls: TurnEndedUpdate counts them all, but a
    // client reads the last response's prompt as how full its context is
    // (Codex compacted a 61K context at 1.1M, #156). When Cursor emitted
    // ModelCallCompletedUpdate (31) for the last step, it keeps its exact
    // count; otherwise it keeps the larger of its prompt estimate and the
    // turn's mean per call. The rest is billed as magpie_deferred.
    let earlier = null
    if (this.steps > 1) {
      if (last && (last.measuredInput || last.measuredOutput)) {
        const prev = [...this.stepUsages.values()].filter((e) => e !== last && !e.billed)
        const sum = (k) => prev.reduce((s, e) => s + e.usage[k], 0)
        const whole = u.input + u.cacheRead + u.cacheWrite
        const share = (total, own) => total > 0 ? Math.min(1, Math.max(own, total / this.steps) / total) : 0
        const fi = share(whole, turnInput ? this.stepEstimate ?? 0 : whole)
        const fo = share(u.output, Math.floor((this.said - this.stepSaid + 3) / 4))
        const own = {
          input: last.measuredInput ? last.usage.input : Math.round(u.input * fi),
          cacheRead: last.measuredInput ? last.usage.cacheRead : Math.round(u.cacheRead * fi),
          cacheWrite: last.measuredInput ? last.usage.cacheWrite : Math.round(u.cacheWrite * fi),
          output: last.measuredOutput ? last.usage.output : Math.round(u.output * fo),
          reasoning: last.hasReasoning ? last.usage.reasoning : last.measuredOutput ? Math.min(u.reasoning, last.usage.output) : Math.round(u.reasoning * fo),
        }
        earlier = {
          input: turnInput ? Math.max(0, u.input - own.input) : sum("input"),
          cacheRead: turnInput ? Math.max(0, u.cacheRead - own.cacheRead) : sum("cacheRead"),
          cacheWrite: turnInput ? Math.max(0, u.cacheWrite - own.cacheWrite) : sum("cacheWrite"),
          output: turnOutput ? Math.max(0, u.output - own.output) : sum("output"),
        }
        Object.assign(u, own)
      } else {
        const whole = u.input + u.cacheRead + u.cacheWrite
        const share = (total, own) => total > 0 ? Math.min(1, Math.max(own, total / this.steps) / total) : 0
        const fi = share(whole, measuredInput ? this.stepEstimate ?? 0 : whole)
        const fo = share(u.output, Math.floor((this.said - this.stepSaid + 3) / 4))
        const own = {
          input: Math.round(u.input * fi), cacheRead: Math.round(u.cacheRead * fi), cacheWrite: Math.round(u.cacheWrite * fi),
          output: Math.round(u.output * fo), reasoning: Math.round(u.reasoning * fo),
        }
        earlier = { input: u.input - own.input, cacheRead: u.cacheRead - own.cacheRead, cacheWrite: u.cacheWrite - own.cacheWrite, output: u.output - own.output }
        Object.assign(u, own)
      }
      // The steps handed over with their own count were billed then
      // (plugins#1615): the turn's totals leave them out, so each counts
      // once. A sum of the counts left over has them out already.
      if (this.billedSteps) {
        const billed = this.billed()
        const fromTurn = { input: turnInput, cacheRead: turnInput, cacheWrite: turnInput, output: turnOutput }
        const summed = last && (last.measuredInput || last.measuredOutput)
        for (const k of Object.keys(earlier)) if (!summed || fromTurn[k]) earlier[k] = Math.max(0, earlier[k] - billed[k])
      }
    }
    // the last model call's prompt as Cursor counted it, against the
    // estimate of it, for the conversation's next estimated steps
    // (plugins#1615): one step's own count, never a share of the turn's
    if (this.steps > 1 ? last?.measuredInput : measuredInput) stepScale.learn(this.scaleKey, u.input + u.cacheRead + u.cacheWrite, this.stepEstimate ?? 0)
    // What a later Run collected of this Run's event while this one waited on
    // results (handover) is in the turn's totals too: it comes off them, from
    // the earlier steps' share first, so the event counts once.
    const counted = this.accounting?.counted?.()
    if (counted) for (const k of ["input", "cacheRead", "cacheWrite", "output"]) {
      const off = Math.min(earlier?.[k] ?? 0, counted[k] ?? 0)
      if (earlier) earlier[k] -= off
      u[k] = Math.max(0, u[k] - ((counted[k] ?? 0) - off))
    }
    const prompt = u.input + u.cacheRead + u.cacheWrite
    const searches = this.stepCalls.takeSearches()
    this.finalUsage = {
      prompt_tokens: prompt, completion_tokens: u.output, total_tokens: prompt + u.output,
      prompt_tokens_details: { cached_tokens: u.cacheRead, cache_write_tokens: u.cacheWrite },
      ...(this.usageFields?.some((f) => f.num === 5) || last?.hasReasoning ? { completion_tokens_details: { reasoning_tokens: u.reasoning } } : {}),
      ...(!measuredInput || !measuredOutput ? { magpie_native: { accounting: "estimated" } } : {}),
      ...(searches > 0 ? { magpie_searches: searches } : {}),
    }
    this.state = "finalizing"
    this.closeTransport()
    const finish = (settled) => {
      if (this.error) return
      const more = earlier && settled ? Object.fromEntries(Object.keys(earlier).map((k) => [k, earlier[k] + settled[k]])) : earlier ?? settled
      const deferred = more && more.input + more.output + more.cacheRead + more.cacheWrite > 0
      this.segment.finish({ stop: "stop", usage: {
        ...this.finalUsage,
        ...(deferred ? { magpie_deferred: {
          prompt_tokens: more.input + more.cacheRead + more.cacheWrite,
          completion_tokens: more.output,
          cached_tokens: more.cacheRead,
          cache_write_tokens: more.cacheWrite,
        } } : {}),
      } })
      this.state = "complete"
      this.pool.release(this)
      this.replayTimer = later(() => this.pool.forget(this), this.limits.replayWait)
    }
    if (!this.accounting) return finish(null)
    this.completionTask = this.accounting.settle().then(finish)
    return this.completionTask
  }
  async pump(stream) {
    const { pb, exec, failure } = this.wire
    try {
      for await (const f of this.quiet.frames(stream)) {
        if (this.error || this.state === "complete") return
        if (f.end) {
          const e = failure(200, f.data)
          if (e.status < 200 || e.status > 299) throw new NativeSessionError(e.status, e.message)
          if (this.segment.calls.length && this.segment.expected == null) { this.missingCount(); return }
          if (!this.terminal && !this.segment.calls.length && this.segment.content) this.terminalSeen([])
          await this.complete()
          return
        }
        for (const m of nativeFields(f.data)) {
          switch (m.num) {
            case 1:
              for (const u of nativeFields(m.data)) {
                const uf = nativeFields(u.data)
                if (u.num === 1 || u.num === 4) {
                  const text = str(uf, 1)
                  if (this.terminal || this.state === "awaiting-results") invalid("native output arrived outside a running Chat segment", 502)
                  if (text) {
                    this.said += text.length
                    if (u.num === 1) this.wrote += text.length
                    this.segment.emit(u.num === 1 ? { text } : { reasoning: text })
                    if (this.batchTimer) this.waitForBatch()
                  }
                } else if (u.num === 14) {
                  if (!this.segment.content && !this.segment.calls.length) invalid("an empty reply (Cursor ended the turn without text or a tool call)", 502)
                  this.terminalSeen(uf)
                } else if (u.num === 31) {
                  this.modelCallCompleted(uf)
                } else if (u.num === 27) {
                  this.listed(num(uf, 1))
                  if (this.error) return
                } else if (u.num === 13) {
                  if (this.batchTimer && !this.terminal && this.state !== "awaiting-results") this.waitForBatch()
                } else if ((u.num === 2 || u.num === 3 || u.num === 7) && this.stepCalls.update(u.num, uf)) {
                  const search = this.stepCalls.takeSearch()
                  if (search && this.searchCards) this.segment.emit({ search })
                  this.completedByCursor()
                  if (this.error) return
                }
              }
              break
            case 2: {
              const sw = this.search ? this.stepCalls.searchWrite(m.data) : null
              const ms = !sw && this.stepCalls.mcpState(m.data)
              if (!sw && !ms) this.stepCalls.exec(m.data)
              const c = exec(m.data, this.chatTools, (b) => this.send(b), (id) => this.execClose(id), null, true, sw)
              if (c) this.acceptCall(c)
              else if (sw || ms) { if (this.batchTimer) this.waitForBatch() }
              // request_context is Cursor asking for the environment, not a call
              else if (!nativeFields(m.data).some((e) => e.num === 10)) this.answeredCall()
              break
            }
            case 3:
              this.checkpointReceived(m.data)
              this.waitedOn(m.data)
              break
            case 4: {
              const kv = nativeFields(m.data)
              const id = num(kv, 1)
              for (const k of kv) {
                if (k.num === 2) {
                  const want = field(nativeFields(k.data), 1)?.data.toString("hex") ?? ""
                  const b = this.blobs.get(want)
                  const res = b ? pb().bytes(1, b) : pb().bytes(2, pb().str(1, "blob not found"))
                  await this.reply(pb().bytes(3, pb().varint(1, id).bytes(2, res)).done())
                } else if (k.num === 3) {
                  try {
                    const set = nativeFields(k.data)
                    this.store(field(set, 1)?.data ?? Buffer.alloc(0), field(set, 2)?.data ?? Buffer.alloc(0))
                  } catch (e) {
                    this.send(pb().bytes(3, pb().varint(1, id).bytes(3, pb().bytes(1, pb().str(1, "native blob could not be retained")))).done())
                    throw e
                  }
                  await this.reply(pb().bytes(3, pb().varint(1, id).bytes(3, Buffer.alloc(0))).done())
                }
              }
              break
            }
            case 5:
              for (const c of nativeFields(m.data)) if (c.num === 1) {
                const id = num(nativeFields(c.data), 1)
                const pending = this.execs.get(id)
                if (pending && !pending.submitted) invalid("Cursor cancelled a pending native tool exec; late results cannot be submitted", 410)
              }
              break
            case 7: {
              // interaction_query: Cursor's own web search or fetch, approved
              // when this Run allows search (plugins#635, yetone/magpie#9027);
              // anything else, or with search off, fails the Run as before
              const q = this.search ? webSearchQuery(m.data) : null
              if (!q) invalid("unsupported native interaction query", 502)
              if (q.field === 2 && !q.args) this.stepCalls.rejectSearch()
              else if (q.field === 2 && q.args) this.stepCalls.noteSearchQuery(m.data)
              this.quiet.trace?.searchAsked()
              if (this.batchTimer) this.waitForBatch()
              await this.reply(webSearchAnswer(pb, q))
              break
            }
            case 8:
              break
          }
        }
      }
      if (!this.error && this.state !== "complete") {
        if (this.terminal) await this.complete()
        else invalid("native reply broke off before completing its turn or tool batch: EOF", 502)
      }
    } catch (e) {
      if (!this.error && this.state !== "complete") this.fail(failureOf(e))
    }
  }
}

export const nativeSessions = new NativeSessionPool()
