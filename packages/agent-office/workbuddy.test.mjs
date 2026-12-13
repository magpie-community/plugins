// WorkBuddy and CodeBuddy keep Claude Code's folders and title records, but
// write messages and tool calls as OpenAI Agents items (#2444). The fixtures
// follow the records WorkBuddy 5.5 writes: the user's words inside
// <user_query> after a <system-reminder>, usage on providerData, and a stop
// as an incomplete assistant message.
//
// Every fixture lives in a fresh temporary HOME; no test reads a real agent's
// folder.
import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createScanner, sources } from "./lib/scan.mjs"
import { readClaude } from "./lib/readers.mjs"

// the page's model, as the page loads it
const scope = {}
new Function("globalThis", readFileSync(join(import.meta.dir, "page", "model.js"), "utf8"))(scope)
const M = scope.AgentOfficeModel

const tmps = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agent-office-buddy-")); tmps.push(d); return d }
afterAll(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }) })

const NOW = new Date(2026, 11, 13, 17, 0).getTime()
const SID = "ac189729-58d4-45b8-b973-667a852aa5cc"
const CWD = "/Users/me/WorkBuddy/2026-12-13-16-00-00"
const at = (n) => NOW - 600e3 + n * 1000
const common = (n) => ({ timestamp: at(n), sessionId: SID, cwd: CWD })
const pd = (msg, extra = {}) => ({ messageId: msg, model: "deepseek-v4-1-flash", conversationRequestId: "req-" + msg, agent: "cli",
  usage: { requests: 1, inputTokens: 33110, outputTokens: 222, totalTokens: 33332, inputTokensDetails: [{ cached_tokens: 10000 }], outputTokensDetails: [{ reasoning_tokens: 0 }] },
  rawUsage: { prompt_tokens: 33110, completion_tokens: 222, total_tokens: 33332 }, ...extra })

const user = (n, q) => ({ id: "u" + n, type: "message", role: "user", ...common(n),
  content: [{ type: "input_text", text: `<system-reminder data-role="user-context">\n<additional_data>\n<current_time>x</current_time>\n</additional_data>\n</system-reminder>\n<user_query>${q}</user_query>` }],
  __codebuddyLocal: { sensitiveUserInputReviewed: true }, providerData: { agent: "cli" } })
const snapshot = (n) => ({ id: "s" + n, timestamp: at(n), type: "file-history-snapshot", isSnapshotUpdate: false, snapshot: { messageId: "u" + n, trackedFileBackups: {} }, cwd: CWD })
const title = (n, t) => ({ id: "t" + n, type: "ai-title", aiTitle: t, ...common(n) })
const reasoning = (n, msg) => ({ id: "r" + n, type: "reasoning", ...common(n), providerData: pd(msg), content: [], rawContent: [{ type: "reasoning_text", text: "..." }] })
const call = (n, msg, callId, name, args) => ({ id: "c" + n, type: "function_call", ...common(n), callId, name, arguments: JSON.stringify(args), status: "completed", providerData: pd(msg) })
const result = (n, callId, name, status = "completed") => ({ id: "o" + n, type: "function_call_result", ...common(n), callId, name, status, output: { type: "text", text: "ok" } })
const reply = (n, msg, text, status = "completed", extra = {}) => ({ id: "a" + n, type: "message", role: "assistant", status, ...common(n),
  content: [{ type: "output_text", text, providerData: { annotations: [] } }], providerData: { ...pd(msg), ...extra }, message: { usage: {} } })

const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n"
const read = (rows) => readClaude(jl(rows), "workbuddy", SID, { now: NOW })

const start = [user(0, "将 Mailcraft 移植到鸿蒙系统"), snapshot(1), title(2, "将 Mailcraft 移植到鸿蒙系统"), reasoning(3, "m1")]

test("a WorkBuddy turn that is thinking is not done", () => {
  const s = read(start)
  expect(s.phase).toBe("thinking")
  expect(s.query).toBe("将 Mailcraft 移植到鸿蒙系统")
  expect(s.title).toBe("将 Mailcraft 移植到鸿蒙系统")
  expect(s.turns).toBe(1)
  expect(s.model).toBe("deepseek-v4-1-flash")
  expect(s.updated).toBe(at(3))
  expect(s.cwd).toBe(CWD)
})

test("a WorkBuddy tool call without its result is a tool at work, with the call's line", () => {
  const s = read([...start, reply(4, "m1", "先看看项目结构。"), call(5, "m1", "call_1", "Bash", { command: "ls -la" })])
  expect(s.phase).toBe("tool")
  expect(s.step).toBe("Bash · ls -la")
  expect(s.reply).toBe("先看看项目结构。")
  // a call written before the reply that goes with it keeps the turn running
  const before = read([...start, call(4, "m1", "call_1", "Bash", { command: "ls" }), reply(5, "m1", "先看看项目结构。")])
  expect(before.phase).toBe("tool")
})

test("a streaming tool result keeps the tool at work; its final result hands the word back", () => {
  const rows = [...start, call(4, "m1", "call_1", "Bash", { command: "npm test" }), result(5, "call_1", "Bash", "in_progress")]
  expect(read(rows).phase).toBe("tool")
  expect(read([...rows, result(6, "call_1", "Bash")]).phase).toBe("thinking")
})

test("a WorkBuddy reply with no call waiting ends the turn", () => {
  const s = read([...start, call(4, "m1", "call_1", "Read", { file_path: "a.ts" }), result(5, "call_1", "Read"),
    reasoning(6, "m2"), reply(7, "m2", "移植完成。")])
  expect(s.phase).toBe("done")
  expect(s.reply).toBe("移植完成。")
  expect(s.messages.map((m) => m.role)).toEqual(["user", "tool", "assistant"])
})

test("a stop and an error are told apart", () => {
  const stopped = read([...start, call(4, "m1", "call_1", "Bash", { command: "sleep 100" }), result(5, "call_1", "Bash", "incomplete"),
    reply(6, "m1", "Interrupted by user", "incomplete", { skipRun: true, error: { message: "Request was aborted." } })])
  expect(stopped.phase).toBe("aborted")
  expect(stopped.pending).toEqual([])
  const failed = read([...start, reply(4, "m1", "模型服务暂时不可用", "incomplete", { skipRun: true, error: { message: "429 rate limited" } })])
  expect(failed.phase).toBe("error")
  expect(failed.error).toBe("429 rate limited")
})

test("a new prompt after a finished turn starts a new turn; history put back runs nothing", () => {
  const done = [...start, reply(4, "m1", "好的。")]
  const again = read([...done, user(5, "继续")])
  expect(again.phase).toBe("thinking")
  expect(again.turns).toBe(2)
  const injected = { ...user(5, "旧的提问"), providerData: { skipRun: true } }
  const s = read([...done, injected])
  expect(s.phase).toBe("done")
  expect(s.turns).toBe(1)
})

test("the harness's own words keep the agent running without counting a turn", () => {
  const recovery = { ...user(5, "x"), content: [{ type: "input_text", text: '<system-reminder data-role="error-recovery">Error during tool execution. Please continue.</system-reminder>' }] }
  const s = read([...start, reply(4, "m1", "好的。"), recovery])
  expect(s.phase).toBe("thinking")
  expect(s.turns).toBe(1)
})

test("one response's usage is counted once, less its cached input", () => {
  const s = read([...start, reply(4, "m1", "看一下"), call(5, "m1", "call_1", "Bash", { command: "ls" })])
  expect(s.tokensToday).toBe(33110 - 10000 + 222)
  expect(s.context).toBe(33110 + 222)
})

test("Claude Code's own records still read as before beside the new ones", () => {
  const rows = [
    { type: "user", timestamp: new Date(at(0)).toISOString(), sessionId: "c", cwd: CWD, message: { role: "user", content: "hi" } },
    { type: "assistant", timestamp: new Date(at(1)).toISOString(), message: { role: "assistant", model: "claude-x", content: [{ type: "text", text: "hello" }], stop_reason: "end_turn" } },
  ]
  const s = readClaude(jl(rows), "claude", "c", { now: NOW })
  expect(s.phase).toBe("done")
  expect(s.model).toBe("claude-x")
})

test("the office shows a running WorkBuddy session as at work, not done", () => {
  const h = tmp()
  const root = join(h, ".workbuddy", "projects")
  const p = join(root, "Users-me-WorkBuddy-2026-12-13-16-00-00", SID + ".jsonl")
  mkdirSync(join(p, ".."), { recursive: true })
  writeFileSync(p, jl([...start, call(4, "m1", "call_1", "Bash", { command: "hvigorw assembleHap" })]))
  const t = new Date(NOW - 5000)
  utimesSync(p, t, t)
  const sc = createScanner({ sources: [{ agent: "workbuddy", kind: "claude", root, depth: 1, match: (n) => n.endsWith(".jsonl"), live: join(h, ".workbuddy", "sessions") }] })
  const [s] = sc.scan(NOW)
  expect(s.agent).toBe("workbuddy")
  expect(s.phase).toBe("tool")
  expect(s.title).toBe("将 Mailcraft 移植到鸿蒙系统")
})

// shaliuxin ports a batch of projects a day, one WorkBuddy folder and session
// each. Tasks finished this morning or yesterday are still in the host's
// two-day window, and the list shows them; only the office lets a finished
// agent leave after "Leave the office after" (6 hours unless set).
test("the list keeps every WorkBuddy task of the last two days; the office lets finished ones leave", () => {
  const h = tmp()
  const root = join(h, ".workbuddy", "projects")
  const tasks = [
    ["2026-12-13-16-00-00", "将 Mailcraft 移植到鸿蒙系统", 0.1, false],
    ["2026-12-13-09-12-41", "将 Pixelforge 移植到鸿蒙系统", 7, true],
    ["2026-12-12-20-03-17", "将 Inkwell 移植到鸿蒙系统", 20, true],
    ["2026-12-12-10-45-02", "将 Loomcraft 移植到鸿蒙系统", 30, true],
  ]
  tasks.forEach(([dir, q, hours, done], i) => {
    const id = "ac189729-58d4-45b8-b973-667a852aa5c" + i
    const cwd = "/Users/me/WorkBuddy/" + dir
    const mv = (r) => ({ ...r, sessionId: id, cwd, timestamp: r.timestamp - hours * 3600e3 })
    const rows = [user(0, q), snapshot(1), title(2, q), reasoning(3, "m1"), call(4, "m1", "call_1", "Bash", { command: "hvigorw assembleHap" })]
      .concat(done ? [result(5, "call_1", "Bash"), reply(6, "m1", "移植完成。")] : [])
    const p = join(root, "Users-me-WorkBuddy-" + dir, id + ".jsonl")
    mkdirSync(join(p, ".."), { recursive: true })
    writeFileSync(p, jl(rows.map(mv)))
    // WorkBuddy's own files beside the session are not sessions
    writeFileSync(join(p, "..", id + ".meta.json"), "{}")
    const t = new Date(NOW - hours * 3600e3)
    utimesSync(p, t, t)
  })
  const sc = createScanner({ sources: [{ agent: "workbuddy", kind: "claude", root, depth: 1, match: (n) => n.endsWith(".jsonl"), live: join(h, ".workbuddy", "sessions") }] })
  const snap = { sessions: sc.scan(NOW) }
  expect(snap.sessions.length).toBe(4)
  const titles = (list) => list.map((a) => a.title).sort()
  expect(titles(M.agents(snap, NOW, { mode: "list" }))).toEqual(tasks.map((t) => t[1]).sort())
  expect(titles(M.agents(snap, NOW, { mode: "list", hideAfter: "1h" }))).toEqual(tasks.map((t) => t[1]).sort())
  expect(titles(M.agents(snap, NOW, { mode: "office" }))).toEqual(["将 Mailcraft 移植到鸿蒙系统"])
  expect(titles(M.agents(snap, NOW, { mode: "office", hideAfter: "24h" })).length).toBe(3)
  expect(titles(M.agents(snap, NOW, { mode: "office", hideAfter: "never" })).length).toBe(4)
  // "show finished agents" off still hides them in both
  expect(titles(M.agents(snap, NOW, { mode: "list", showDone: false }))).toEqual(["将 Mailcraft 移植到鸿蒙系统"])
})

// WorkBuddy AI, the overseas build, keeps the same files in ~/.workbuddy-ai
// (#2452): its tasks show as WorkBuddy's do, from the agent's own sources()
test("a WorkBuddy AI task in ~/.workbuddy-ai shows, beside WorkBuddy's", () => {
  const h = tmp()
  for (const [dir, id, q] of [[".workbuddy", SID, "将 Mailcraft 移植到鸿蒙系统"], [".workbuddy-ai", "5b0f6c9e-2d1a-4f7e-9c3b-8a1d2e3f4a5b", "Port Pixelforge to HarmonyOS"]]) {
    const p = join(h, dir, "projects", "Users-me-WorkBuddy-2026-12-13-16-00-00", id + ".jsonl")
    mkdirSync(join(p, ".."), { recursive: true })
    writeFileSync(p, jl([user(0, q), snapshot(1), title(2, q), reasoning(3, "m1")].map((r) => ({ ...r, sessionId: id }))))
    const t = new Date(NOW - 5000)
    utimesSync(p, t, t)
  }
  const keep = {}
  for (const k of ["HOME", "WORKBUDDY_CONFIG_DIR", "CODEBUDDY_CONFIG_DIR", "CLAUDE_CONFIG_DIR"]) { keep[k] = process.env[k]; delete process.env[k] }
  process.env.HOME = h
  let srcs
  try { srcs = sources().filter((s) => s.agent === "workbuddy") } finally {
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  }
  const got = createScanner({ sources: srcs }).scan(NOW)
  expect(got.map((s) => s.title).sort()).toEqual(["Port Pixelforge to HarmonyOS", "将 Mailcraft 移植到鸿蒙系统"])
  expect(got.every((s) => s.agent === "workbuddy" && s.phase === "thinking")).toBe(true)
})
