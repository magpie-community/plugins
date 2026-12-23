import { afterAll, expect, test } from "bun:test"
import { appendFileSync, existsSync, mkdtempSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deserialize, serialize } from "node:v8"
import { createSessionReader, finalizeUsage, RESPONSES_KEPT } from "./lib/readers.mjs"
import { createScanner } from "./lib/scan.mjs"

const roots = []
const tmp = () => { const root = mkdtempSync(join(tmpdir(), "office-cp-")); roots.push(root); return root }
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }) })

const now = Date.now()
const iso = (t = now) => new Date(t).toISOString()
const j = JSON.stringify
const claude = (role, content, extra = {}, t = now) => ({ type: role, timestamp: iso(t), cwd: "/p", message: { role, content, ...extra } })
const codex = (type, payload, t = now) => ({ type, timestamp: iso(t), payload })
const dsh = (type, data = {}) => ({ type, time: iso(), data })
const pi = (role, content, extra = {}) => ({ type: "message", timestamp: iso(), message: { role, content, ...extra } })
const copilot = (type, data = {}) => ({ type, timestamp: iso(), data })

// state that lives outside the session object: a response's usage counted
// once across its blocks, a delegated work item shared by pending and inter,
// per-day buckets
const fixtures = {
  claude: [
    claude("user", "first"),
    claude("assistant", [{ type: "tool_use", id: "t", name: "delegate_work", input: { to: "bob", work: "W12" } }], { id: "r", usage: { input_tokens: 100, output_tokens: 2 } }),
    claude("user", [{ type: "tool_result", tool_use_id: "t", content: "queued #W99" }], {}, now + 1000),
    claude("assistant", [{ type: "text", text: "done" }], { id: "r", usage: { input_tokens: 100, output_tokens: 8 }, stop_reason: "end_turn" }),
    { type: "message", role: "assistant", providerData: { messageId: "m1", usage: { inputTokens: 10, outputTokens: 1 } }, timestamp: iso() },
    { type: "reasoning", providerData: { messageId: "m1", usage: { inputTokens: 10, outputTokens: 1 } }, timestamp: iso() },
    claude("user", "second", {}, now - 86400e3),
    claude("assistant", [{ type: "text", text: "second reply" }], { id: "r2", usage: { input_tokens: 50, output_tokens: 3 }, stop_reason: "end_turn" }),
  ],
  codex: [
    codex("event_msg", { type: "user_message", message: "first" }),
    codex("response_item", { type: "function_call", call_id: "t", name: "shell", arguments: { command: "echo" } }),
    codex("event_msg", { type: "exec_approval_request", command: "echo" }),
    codex("response_item", { type: "function_call_output", call_id: "t", output: "result" }),
    codex("event_msg", { type: "token_count", info: { last_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 8 }, model_context_window: 200000 } }),
    codex("event_msg", { type: "task_complete", last_agent_message: "done" }),
    codex("event_msg", { type: "user_message", message: "second" }),
  ],
  dsh: [
    dsh("user/message", { source: { kind: "user" }, content: "first" }),
    dsh("turn/start"),
    dsh("tool/call", { callId: "t", name: "delegate_work", arguments: { to: "bob", work: "W12" } }),
    dsh("approval/asked"),
    dsh("approval/decided"),
    dsh("tool/result", { message: { toolCallId: "t", content: "queued #W99" } }),
    dsh("assistant/message", { message: { content: [{ type: "text", text: "done" }] } }),
    dsh("turn/end", { reason: { kind: "completed" } }),
    dsh("user/message", { source: { kind: "user" }, content: "second" }),
  ],
  pi: [
    pi("user", "first"),
    pi("assistant", [{ type: "toolCall", id: "t", name: "shell", arguments: {} }], { stopReason: "toolUse" }),
    pi("toolResult", "result", { toolCallId: "t" }),
    pi("assistant", [{ type: "text", text: "done" }], { stopReason: "stop" }),
    pi("user", "second"),
  ],
  copilot: [
    copilot("session.start", { context: { cwd: "/project" }, selectedModel: "model" }),
    copilot("user.message", { content: "first" }),
    copilot("tool.execution_start", { toolCallId: "t", toolName: "shell" }),
    copilot("tool.execution_complete", { toolCallId: "t" }),
    copilot("assistant.message", { content: "done" }),
    copilot("user.message", { content: "second" }),
  ],
}

for (const [kind, events] of Object.entries(fixtures)) {
  test(`${kind}: a reader restored from a snapshot reads on exactly as one that never stopped`, () => {
    const rows = events.map(j)
    const whole = createSessionReader(kind, kind, "id", { now })
    whole.update(rows, { now })
    for (let k = 0; k <= rows.length; k++) {
      const first = createSessionReader(kind, kind, "id", { now })
      first.update(rows.slice(0, k), { now })
      // through bytes, as the checkpoint file carries it
      const snap = deserialize(serialize(first.snapshot()))
      const resumed = createSessionReader(kind, kind, "id", { now, restore: snap })
      resumed.update(rows.slice(k), { now })
      expect(resumed.session).toEqual(whole.session)
      finalizeUsage(resumed.session, now + 86400e3)
      finalizeUsage(whole.session, now + 86400e3)
      expect(resumed.session).toEqual(whole.session)
      finalizeUsage(whole.session, now)
      // and the restored reader still shares what the parser shares
      for (const more of [[], rows.slice(-2)]) {
        const a = createSessionReader(kind, kind, "id", { now }), b = createSessionReader(kind, kind, "id", { now, restore: deserialize(serialize((() => { const r = createSessionReader(kind, kind, "id", { now }); r.update(rows.slice(0, k), { now }); return r.snapshot() })())) })
        a.update(rows.slice(0, k), { now })
        a.update(more, { now }); b.update(more, { now })
        expect(b.session).toEqual(a.session)
      }
    }
  })
}

test("kinds with state outside the snapshot are never checkpointed", () => {
  for (const kind of ["kimi", "grok", "gemini", "agy"]) expect(createSessionReader(kind, kind, "id").snapshot).toBeNull()
})

const line = (record) => j(record) + "\n"
const pad = (n) => line({ type: "attachment", attachment: { content: "x".repeat(n) }, cwd: "/p" })
const src = (root) => [{ root, kind: "claude", agent: "claude", depth: 0, match: (name) => name.endsWith(".jsonl") }]
function counting() {
  const c = { bytes: 0, readSync: (fd, b, o, l, p) => { const n = readSync(fd, b, o, l, p); c.bytes += n; return n } }
  return c
}
// a session past CP_MIN, a turn finished, then a turn being worked on
function session(path) {
  writeFileSync(path, line(claude("user", "first")) + pad(1200 * 1024) +
    line(claude("assistant", [{ type: "text", text: "half" }], { id: "r", usage: { input_tokens: 100, output_tokens: 2 } })))
}

test("a new scanner reads on from the checkpoint, not from the file's first byte", () => {
  const root = tmp(), dir = tmp(), path = join(root, "s.jsonl"), cp = join(dir, "not yet", "cp")
  session(path)
  const one = createScanner({ sources: src(root), checkpoint: cp, checkpointVersion: "v" })
  one.scan(now)
  const more = line(claude("assistant", [{ type: "text", text: "done" }], { id: "r", usage: { input_tokens: 100, output_tokens: 8 }, stop_reason: "end_turn" })) + line(claude("user", "next"))
  appendFileSync(path, more)
  const n = counting()
  const two = createScanner({ sources: src(root), checkpoint: cp, checkpointVersion: "v", readSync: n.readSync })
  const resumed = two.scan(now)
  // the appended lines and the 128 witness bytes, not the 1.2 MB before them
  expect(n.bytes).toBeLessThan(more.length + 1024)
  const fresh = createScanner({ sources: src(root) }).scan(now)
  expect(resumed).toEqual(fresh)
  expect(resumed[0]).toMatchObject({ query: "next", turns: 2, phase: "thinking", tokensToday: 108 })
})

test("a checkpoint is not used for a replaced, rewritten or differently versioned file", () => {
  for (const change of ["replaced", "rewritten", "version", "corrupt"]) {
    const root = tmp(), dir = tmp(), path = join(root, "s.jsonl"), cp = join(dir, "cp")
    session(path)
    createScanner({ sources: src(root), checkpoint: cp, checkpointVersion: "v" }).scan(now)
    let version = "v"
    if (change === "replaced") { const other = join(root, "o.tmp"); writeFileSync(other, line(claude("user", "other")) + pad(1200 * 1024) + line(claude("user", "other end"))); renameSync(other, path) }
    if (change === "rewritten") { writeFileSync(path, line(claude("user", "FIRST")) + pad(1200 * 1024) + line(claude("user", "rewritten end")) + line(claude("user", "longer now"))) }
    if (change === "version") version = "w"
    if (change === "corrupt") writeFileSync(cp, "not a checkpoint")
    const n = counting()
    const got = createScanner({ sources: src(root), checkpoint: cp, checkpointVersion: version, readSync: n.readSync }).scan(now)
    expect(got).toEqual(createScanner({ sources: src(root) }).scan(now))
    expect(n.bytes).toBeGreaterThan(1200 * 1024)
  }
})

test("a small file or one stopped mid-line is not checkpointed", () => {
  const root = tmp(), dir = tmp(), cp = join(dir, "cp")
  writeFileSync(join(root, "small.jsonl"), line(claude("user", "small")))
  writeFileSync(join(root, "mid.jsonl"), line(claude("user", "mid")) + pad(1200 * 1024) + '{"type":"user","message":')
  createScanner({ sources: src(root), checkpoint: cp, checkpointVersion: "v" }).scan(now)
  expect(existsSync(cp)).toBe(false)
})

test("a long Claude session keeps the latest responses' usage only, and counts each once", () => {
  const reader = createSessionReader("claude", "claude", "id", { now })
  const rows = []
  for (let i = 0; i < 2000; i++) {
    rows.push(j(claude("assistant", [{ type: "tool_use", id: `t${i}`, name: "Bash", input: {} }], { id: `r${i}`, usage: { input_tokens: 10, output_tokens: 1 } })))
    rows.push(j(claude("assistant", [{ type: "text", text: "ok" }], { id: `r${i}`, usage: { input_tokens: 10, output_tokens: 2 } })))
  }
  reader.update(rows, { now })
  expect(reader.session.tokensToday).toBe(2000 * 12)
  expect(reader.snapshot().state.responseUsage.size).toBe(RESPONSES_KEPT)
})
