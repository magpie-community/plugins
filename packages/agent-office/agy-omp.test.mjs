// Antigravity CLI (agy) and omp (title, usage, depth-2 subagent) tests.
// Every fixture lives in a temporary HOME; no test reads a real agent folder.
import { afterAll, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import vm from "node:vm"
import { createScanner, sources } from "./lib/scan.mjs"
import { createSessionReader, readAgy, readPi } from "./lib/readers.mjs"

const tmps = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agent-office-agy-omp-")); tmps.push(d); return d }
afterAll(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }) })

const ENV_KEYS = ["HOME", "OMP_HOME", "AGY_APP_DATA_DIR", "AGY_HOME"]
function withEnv(vars, fn) {
  const saved = new Map()
  for (const k of ENV_KEYS) { saved.set(k, process.env[k]); delete process.env[k] }
  Object.assign(process.env, vars)
  try { return fn() } finally {
    for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  }
}

// Use child paths: a path with enough ".." segments may also resolve from /.
function withFixtureCwd(dir, fn) {
  const cwd = process.cwd()
  process.chdir(dir)
  try { return fn() } finally { process.chdir(cwd) }
}

const j = (o) => JSON.stringify(o)
const T = (base, n) => new Date(base + n * 1000).toISOString()
const write = (root, rel, body) => {
  const p = join(root, rel)
  mkdirSync(join(p, ".."), { recursive: true })
  writeFileSync(p, Array.isArray(body) ? body.map(j).join("\n") + "\n" : typeof body === "string" ? body : j(body))
  return p
}

test("agy: sources honour HOME and AGY_APP_DATA_DIR / AGY_HOME", () => {
  const h = tmp()
  withEnv({ HOME: h }, () => {
    const agy = sources().find((s) => s.agent === "agy")
    expect(agy.root).toBe(join(h, ".gemini", "antigravity-cli", "brain"))
    expect(agy.depth).toBe(3)
    expect(agy.match("transcript.jsonl", join(agy.root, "conv-1", ".system_generated", "logs", "transcript.jsonl"))).toBe(true)
    expect(agy.match("transcript_full.jsonl", join(agy.root, "conv-1", ".system_generated", "logs", "transcript_full.jsonl"))).toBe(false)
  })
  const alt = tmp()
  withEnv({ HOME: h, AGY_APP_DATA_DIR: alt }, () => {
    expect(sources().find((s) => s.agent === "agy").root).toBe(join(alt, "brain"))
  })
})

test("agy: transcript states, <USER_REQUEST>, ask_question, tokens, error, and incremental appends", () => {
  const base = Date.now() - 30_000
  const t = (n) => T(base, n)
  const r = createSessionReader("agy", "agy", "conv-1", { now: base + 10_000 })

  // 1. User request wrapped in <USER_REQUEST> + metadata
  r.update([
    j({
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: t(0),
      content: "<USER_REQUEST>\nFix the router bug\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nOS: mac\n</ADDITIONAL_METADATA>",
    }),
  ], { now: base + 1000 })
  expect(r.session.query).toBe("Fix the router bug")
  expect(r.session.title).toBe("Fix the router bug")
  expect(r.session.phase).toBe("thinking")
  expect(r.session.turnsToday).toBe(1)

  // 2. Planner calls run_command with JSON-quoted string args
  r.update([
    j({
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: t(2),
      model: "gemini-4-neon-high",
      input_tokens: 1200,
      cache_read_tokens: 300,
      output_tokens: 150,
      thinking: "Let me check tests.",
      tool_calls: [{ name: "run_command", args: { CommandLine: "\"bun test\"", toolSummary: "\"Run tests\"" } }],
    }),
  ], { now: base + 2000 })
  expect(r.session.model).toBe("gemini-4-neon-high")
  expect(r.session.phase).toBe("tool")
  expect(r.session.step).toBe("run_command · bun test")
  expect(r.session.context).toBe(1500)
  expect(r.session.tokensToday).toBe(1350)

  // 3. Tool finishes via GENERIC DONE
  r.update([
    j({ step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", created_at: t(3), content: "ok" }),
  ], { now: base + 3000 })
  expect(r.session.phase).toBe("thinking")
  expect(r.session.pending).toEqual([])

  // 4. ask_question sets phase to ask
  r.update([
    j({
      step_index: 3,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: t(4),
      tool_calls: [{ name: "ask_question", args: { questions: [{ question: "Proceed?" }] } }],
    }),
  ], { now: base + 4000 })
  expect(r.session.phase).toBe("ask")

  // 5. Final reply transitions to done
  r.update([
    j({ step_index: 4, source: "MODEL", type: "GENERIC", status: "DONE", created_at: t(5), content: "Yes" }),
    j({
      step_index: 5,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: t(6),
      model: "gemini-4-neon-high",
      input_tokens: 2000,
      cache_read_tokens: 0,
      output_tokens: 100,
      content: "All fixed and verified.",
    }),
  ], { now: base + 6000 })
  expect(r.session.phase).toBe("done")
  expect(r.session.reply).toBe("All fixed and verified.")
  expect(r.session.tokensToday).toBe(1350 + 2100)

  // 6. Error event transitions to error
  r.update([
    j({ step_index: 6, source: "SYSTEM", type: "ERROR_MESSAGE", status: "DONE", created_at: t(7), error: "429 quota exceeded" }),
  ], { now: base + 7000 })
  expect(r.session.phase).toBe("error")
  expect(r.session.error).toBe("429 quota exceeded")
})

test("agy: an empty final planner reply finishes the turn", () => {
  const base = Date.now() - 10_000
  const r = createSessionReader("agy", "agy", "empty-reply", { now: base + 8000 })
  const append = (n, event) => r.update([j({ step_index: n, created_at: T(base, n), ...event })])
  const planner = { source: "MODEL", type: "PLANNER_RESPONSE" }

  append(0, { source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "<USER_REQUEST>\nHi\n</USER_REQUEST>" })
  append(1, { ...planner, status: "RUNNING", content: "" })
  expect(r.session.phase).toBe("thinking")
  append(2, { ...planner, status: "DONE", thinking: "Working" })
  expect(r.session.phase).toBe("thinking")

  append(3, { ...planner, status: "DONE", tool_calls: [{ name: "run_command", args: { CommandLine: "\"pwd\"" } }] })
  append(4, { ...planner, status: "DONE", content: "" })
  expect(r.session.phase).toBe("tool")
  append(5, { source: "MODEL", type: "GENERIC", status: "DONE", content: "ok" })
  expect(r.session.phase).toBe("thinking")

  append(6, { ...planner, status: "DONE", content: "", tool_calls: [] })
  expect(r.session.phase).toBe("done")
  expect(r.session.reply).toBe("")
})

test("agy: SQLite conversation_summaries.db metadata and missing-DB fallback", () => {
  const h = tmp()
  const base = Date.now() - 20_000
  const t = (n) => T(base, n)
  const agyDir = join(h, ".gemini", "antigravity-cli")

  const pMain = write(agyDir, "brain/11111111-1111-1111-1111-111111111111/.system_generated/logs/transcript.jsonl", [
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: t(0), content: "<USER_REQUEST>\nHello\n</USER_REQUEST>" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: t(1), model: "gemini-4", content: "Hi!" },
  ])
  write(agyDir, "brain/22222222-2222-2222-2222-222222222222/.system_generated/logs/transcript.jsonl", [
    { step_index: 0, source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", created_at: t(2), content: "Subagent" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: t(3), model: "gemini-4", thinking: "Working" },
  ])

  // Without DB, scanner still reads transcript.jsonl cleanly
  let found = withEnv({ HOME: h }, () => createScanner({ days: 2, max: 20 }).scan(base + 5000))
  expect(found.length).toBe(2)
  const noDbMain = found.find((s) => s.id === "11111111-1111-1111-1111-111111111111")
  expect(noDbMain.title).toBe("Hello")
  expect(noDbMain.phase).toBe("done")

  // Create conversation_summaries.db
  const db = new Database(join(agyDir, "conversation_summaries.db"))
  db.exec("PRAGMA journal_mode=DELETE")
  db.exec(`CREATE TABLE conversation_summaries (
    conversation_id text PRIMARY KEY,
    title text NOT NULL DEFAULT "",
    workspace_uris text NOT NULL DEFAULT "[]",
    parent_conversation_id text NOT NULL DEFAULT "",
    nesting_depth integer NOT NULL DEFAULT 0,
    killed numeric NOT NULL DEFAULT 0
  );`)
  db.query("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)").run(
    "11111111-1111-1111-1111-111111111111",
    "Router Debug",
    JSON.stringify(["file:///Users/me/agent-workbench"]),
    "",
    0,
    0,
  )
  db.query("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)").run(
    "22222222-2222-2222-2222-222222222222",
    "",
    JSON.stringify(["file:///Users/me/agent-workbench"]),
    "11111111-1111-1111-1111-111111111111",
    1,
    1,
  )
  db.close()

  found = withEnv({ HOME: h }, () => createScanner({ days: 2, max: 20 }).scan(base + 6000))
  const main = found.find((s) => s.id === "11111111-1111-1111-1111-111111111111")
  const sub = found.find((s) => s.id === "22222222-2222-2222-2222-222222222222")
  expect(main.title).toBe("Router Debug")
  expect(main.cwd).toBe("/Users/me/agent-workbench")
  expect(main.project).toBe("agent-workbench")
  expect(main.subagent).toBe(false)
  expect(sub.subagent).toBe(true)
  expect(sub.parent).toBe("11111111-1111-1111-1111-111111111111")
  expect(sub.phase).toBe("aborted")

  const relativeMain = withFixtureCwd(h, () => withEnv({ HOME: h, AGY_APP_DATA_DIR: join(".gemini", "antigravity-cli") }, () =>
    createScanner({ days: 2, max: 20 }).scan(base + 6000))).find((s) => s.id === main.id)
  expect(relativeMain.title).toBe("Router Debug")
  expect(relativeMain.cwd).toBe("/Users/me/agent-workbench")

  // Append to transcript works incrementally
  appendFileSync(pMain, j({ step_index: 2, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: t(10), content: "<USER_REQUEST>\nNext\n</USER_REQUEST>" }) + "\n")
  const scanner = withEnv({ HOME: h }, () => createScanner({ days: 2, max: 20 }))
  const after = scanner.scan(base + 11_000).find((s) => s.id === "11111111-1111-1111-1111-111111111111")
  expect(after.turns).toBe(2)
  expect(after.phase).toBe("thinking")
})

test("agy: model.resume produces agy --resume command", () => {
  const ctx = { globalThis: {} }
  ctx.globalThis = ctx
  vm.runInNewContext(readFileSync(join(import.meta.dir, "page", "model.js"), "utf8"), ctx)
  const cmd = ctx.AgentOfficeModel.resume({ agent: "agy", session: "conv-123", cwd: "/Users/me/app" })
  expect(cmd).toBe("cd /Users/me/app && agy --resume conv-123")
})

test("layoutTags: prev hysteresis keeps overlapping labels disjoint and avoids slot flipping", () => {
  const ctx = { globalThis: {} }
  ctx.globalThis = ctx
  vm.runInNewContext(readFileSync(join(import.meta.dir, "page", "model.js"), "utf8"), ctx)
  const { layoutTags } = ctx.AgentOfficeModel
  const prev = new Map()
  const first = layoutTags([
    { key: "a", x: 300, y: 200, w: 120, h: 22 },
    { key: "b", x: 302, y: 201, w: 120, h: 22 },
  ], 800, 600, 8, prev)
  expect(first.length).toBe(2)
  for (const it of first) prev.set(it.key, { x: it.x, y: it.y })
  // Slight anchor jitter in the opposite direction should preserve each label's lane
  const second = layoutTags([
    { key: "a", x: 302, y: 201, w: 120, h: 22 },
    { key: "b", x: 300, y: 200, w: 120, h: 22 },
  ], 800, 600, 8, prev)
  expect(second.length).toBe(2)
  const a1 = first.find((it) => it.key === "a"), b1 = first.find((it) => it.key === "b")
  const a2 = second.find((it) => it.key === "a"), b2 = second.find((it) => it.key === "b")
  expect(Math.hypot(a2.x - a1.x, a2.y - a1.y)).toBeLessThan(8)
  expect(Math.hypot(b2.x - b1.x, b2.y - b1.y)).toBeLessThan(8)
  // Still disjoint
  expect(a2.x + a2.w / 2 <= b2.x - b2.w / 2 || b2.x + b2.w / 2 <= a2.x - a2.w / 2 || a2.y <= b2.y - b2.h || b2.y <= a2.y - a2.h).toBe(true)

  // 120-frame crossing simulation: 3 workers crossing smoothly must have 0 jumps > 15px
  const simPrev = new Map()
  let bigJumps = 0
  for (let f = 0; f < 120; f++) {
    const t = f / 60
    const res = layoutTags([
      { key: "a", x: 350 + Math.sin(t * 1.5) * 40, y: 260, w: 170, h: 22 },
      { key: "b", x: 220 + f * 2.2, y: 262, w: 170, h: 22 },
      { key: "c", x: 460 - f * 1.8, y: 258, w: 170, h: 22 },
    ], 900, 600, 8, simPrev)
    for (let i = 0; i < res.length; i++) {
      const it = res[i]
      const old = simPrev.get(it.key)
      if (old && Math.hypot(it.x - old.x, it.y - old.y) > 15) bigJumps++
      for (const q of res.slice(i + 1)) {
        expect(it.x + it.w / 2 <= q.x - q.w / 2 || q.x + q.w / 2 <= it.x - it.w / 2 || it.y <= q.y - q.h || q.y <= it.y - it.h).toBe(true)
      }
      simPrev.set(it.key, { x: it.x, y: it.y })
    }
  }
  expect(bigJumps).toBe(0)
})

test("omp: type=title, usage tokens/context, and depth-2 subagents excluding changes.jsonl", () => {
  const h = tmp()
  const base = Date.now() - 25_000
  const t = (n) => T(base, n)

  write(h, ".omp/agent/sessions/-Users-me-proj/2026-12-08T00-00-00-000Z_main-1.jsonl", [
    { type: "title", v: 1, title: "Build OMP Feature" },
    { type: "session", version: 3, id: "main-1", timestamp: t(0), cwd: "/Users/me/proj" },
    { type: "message", timestamp: t(1), message: { role: "user", content: [{ type: "text", text: "implement it" }] } },
    {
      type: "message",
      timestamp: t(2),
      message: {
        role: "assistant",
        model: "gpt-6.2-sol",
        usage: { input: 4000, cacheRead: 1000, cacheWrite: 0, output: 200, totalTokens: 5200 },
        content: [{ type: "text", text: "Done." }],
        stopReason: "stop",
      },
    },
  ])

  write(h, ".omp/agent/sessions/-Users-me-proj/2026-12-08T00-00-00-000Z_main-1/SiteAudit.jsonl", [
    { type: "title", v: 1, title: "" },
    {
      type: "session",
      version: 3,
      id: "sub-1",
      timestamp: t(3),
      cwd: "/Users/me/proj",
      parentSession: "/Users/me/.omp/agent/sessions/-Users-me-proj/2026-12-08T00-00-00-000Z_main-1.jsonl",
    },
    { type: "message", timestamp: t(4), message: { role: "user", content: [{ type: "text", text: "audit site" }] } },
  ])

  // Auxiliary changes.jsonl in the same subagent directory must be ignored
  write(h, ".omp/agent/sessions/-Users-me-proj/2026-12-08T00-00-00-000Z_main-1/changes.jsonl", [
    { type: "change", path: "a.js" },
  ])

  const found = withEnv({ HOME: h }, () => createScanner({ days: 2, max: 20 }).scan(base + 5000))
  expect(found.length).toBe(2)

  const main = found.find((s) => s.id === "main-1")
  const sub = found.find((s) => s.id === "sub-1")
  expect(main.title).toBe("Build OMP Feature")
  expect(main.tokensToday).toBe(4200)
  expect(main.context).toBe(5000)
  expect(main.subagent).toBe(false)

  expect(sub.subagent).toBe(true)
  expect(sub.parent).toBe("main-1")
  expect(sub.title).toBe("audit site")

  // Empty title does not overwrite prompt-derived title
  const pi = readPi([
    j({ type: "title", v: 1, title: "" }),
    j({ type: "session", id: "p1", cwd: "/Users/me/p", timestamp: t(0) }),
    j({ type: "message", timestamp: t(1), message: { role: "user", content: "hello" } }),
  ].join("\n"), "omp", "p1", { now: base + 1000 })
  expect(pi.title).toBe("hello")
})

test("agy/omp: tokensToday drops cache reads and keeps them in context", () => {
  const base = Date.now() - 10_000
  const t = (n) => T(base, n)
  const agy = createSessionReader("agy", "agy", "conv-cache", { now: base + 5000 })
  agy.update([
    j({
      step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: t(1),
      input_tokens: 2632, cache_read_tokens: 15472, output_tokens: 12, content: "ok",
    }),
  ], { now: base + 2000 })
  expect(agy.session.tokensToday).toBe(2644)
  expect(agy.session.context).toBe(2632 + 15472)

  const missing = createSessionReader("agy", "agy", "conv-missing", { now: base + 5000 })
  missing.update([
    j({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: t(1), output_tokens: 12, content: "ok" }),
    j({ step_index: 2, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: t(2), input_tokens: 10, output_tokens: 2, content: "ok" }),
    j({ step_index: 3, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: t(3), cache_read_tokens: 5, output_tokens: 2, content: "ok" }),
  ], { now: base + 4000 })
  expect(missing.session.tokensToday).toBe(12 + 12 + 2)
  expect(missing.session.context).toBe(5)

  const omp = createSessionReader("pi", "omp", "omp-cache", { now: base + 5000 })
  const assistant = (usage) => j({
    type: "message", timestamp: t(1),
    message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }], usage },
  })
  omp.update([assistant({ input: 13169, cacheRead: 12990, output: 970, totalTokens: 27129 })], { now: base + 2000 })
  expect(omp.session.tokensToday).toBe(14139)
  expect(omp.session.context).toBe(13169 + 12990)

  const keptWrite = createSessionReader("pi", "omp", "omp-write", { now: base + 5000 })
  keptWrite.update([assistant({ input: 100, cacheRead: 40, cacheWrite: 10, output: 5, totalTokens: 155 })], { now: base + 2000 })
  expect(keptWrite.session.tokensToday).toBe(115)
  expect(keptWrite.session.context).toBe(150)

  const parts = createSessionReader("pi", "omp", "omp-parts", { now: base + 5000 })
  parts.update([assistant({ input: 100, cacheRead: 80, cacheWrite: 15, output: 5 })], { now: base + 2000 })
  expect(parts.session.tokensToday).toBe(120)
  expect(parts.session.context).toBe(195)

  const noRead = createSessionReader("pi", "omp", "omp-noread", { now: base + 5000 })
  noRead.update([assistant({ input: 10, output: 2, totalTokens: 12, cacheRead: -5 })], { now: base + 2000 })
  expect(noRead.session.tokensToday).toBe(12)
  expect(noRead.session.context).toBe(10)
})

test("agy: a recovered planner step clears a retry error; a terminal error stays", () => {
  const base = Date.now() - 20_000
  const t = (n) => T(base, n)
  const ev = (n, extra) => j({ step_index: n, created_at: t(n), ...extra })
  const run = (events) => {
    const r = createSessionReader("agy", "agy", "retry", { now: base + 30_000 })
    r.update(events, { now: base + 30_000 })
    return r.session
  }
  const user = ev(0, { source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "<USER_REQUEST>\nGo\n</USER_REQUEST>" })
  const err = (n, error) => ev(n, { source: "SYSTEM", type: "ERROR_MESSAGE", status: "DONE", error })

  const recovered = run([
    user,
    err(1, "API error (attempt 1): 503 UNAVAILABLE"),
    err(2, "API error (attempt 2): 503 UNAVAILABLE"),
    ev(3, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "All done." }),
  ])
  expect(recovered.phase).toBe("done")
  expect(recovered.reply).toBe("All done.")
  expect(recovered.error).toBe("")

  const stuck = run([user, err(1, "429 quota exceeded")])
  expect(stuck.phase).toBe("error")
  expect(stuck.error).toBe("429 quota exceeded")

  const tool = run([
    user,
    err(1, "API error (attempt 1): 503 UNAVAILABLE"),
    ev(2, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "run_command", args: { CommandLine: "\"bun test\"" } }] }),
  ])
  expect(tool.phase).toBe("tool")
  expect(tool.step).toBe("run_command · bun test")
  expect(tool.error).toBe("")

  const ask = run([
    user,
    err(1, "API error (attempt 1): 503 UNAVAILABLE"),
    ev(2, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "ask_question", args: { questions: [{ question: "Proceed?" }] } }] }),
  ])
  expect(ask.phase).toBe("ask")
  expect(ask.error).toBe("")

  const after = run([
    user,
    ev(1, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "All done." }),
    err(2, "429 quota exceeded"),
  ])
  expect(after.phase).toBe("error")
  expect(after.error).toBe("429 quota exceeded")
  expect(after.reply).toBe("All done.")

  const empty = run([
    user,
    err(1, "429 quota exceeded"),
    ev(2, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "" }),
  ])
  expect(empty.phase).toBe("error")
  expect(empty.error).toBe("429 quota exceeded")

  const blankThinking = run([
    user,
    err(1, "429 quota exceeded"),
    ev(2, { source: "MODEL", type: "PLANNER_RESPONSE", status: "RUNNING", thinking: " \n " }),
    ev(3, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE" }),
  ])
  expect(blankThinking.phase).toBe("error")
  expect(blankThinking.error).toBe("429 quota exceeded")

  const thinking = run([
    user,
    err(1, "API error (attempt 1): 503 UNAVAILABLE"),
    ev(2, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", thinking: "Retrying the plan" }),
  ])
  expect(thinking.phase).toBe("thinking")
  expect(thinking.error).toBe("")
})

test.each([
  ["relative", "agy data"],
  ["absolute emoji", "agy data 🐦 #%"],
])("agy: %s summaries readable after exit and while a WAL is live", (kind, dir) => {
  const h = tmp()
  const alt = join(h, dir)
  const env = { HOME: h, AGY_APP_DATA_DIR: kind === "relative" ? dir : alt }
  const withAgy = (fn) => withFixtureCwd(h, () => withEnv(env, fn))
  const base = Date.now() - 20_000
  const t = (n) => T(base, n)
  const id = "11111111-1111-1111-1111-111111111111"
  write(alt, `brain/${id}/.system_generated/logs/transcript.jsonl`, [
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: t(0), content: "<USER_REQUEST>\nHello\n</USER_REQUEST>" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: t(1), content: "Hi!" },
  ])
  const dbPath = join(alt, "conversation_summaries.db")
  const db = new Database(dbPath)
  db.exec("PRAGMA journal_mode=WAL")
  db.exec(`CREATE TABLE conversation_summaries (
    conversation_id text PRIMARY KEY,
    title text NOT NULL DEFAULT "",
    workspace_uris text NOT NULL DEFAULT "[]",
    parent_conversation_id text NOT NULL DEFAULT "",
    nesting_depth integer NOT NULL DEFAULT 0,
    killed numeric NOT NULL DEFAULT 0
  )`)
  db.query("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)").run(
    id, "Checkpointed Title", JSON.stringify(["file:///Users/me/agent-workbench"]), "", 0, 0,
  )
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
  db.close()
  for (const ext of ["-wal", "-shm"]) if (existsSync(dbPath + ext)) rmSync(dbPath + ext)
  const header = readFileSync(dbPath)
  expect(header[18]).toBe(2)
  expect(header[19]).toBe(2)

  const scanner = withAgy(() => createScanner({ days: 2, max: 20 }))
  const scan = (now) => withAgy(() => scanner.scan(now)).find((s) => s.id === id)
  const closed = scan(base + 5000)
  expect(closed.title).toBe("Checkpointed Title")
  expect(closed.cwd).toBe("/Users/me/agent-workbench")
  expect(existsSync(dbPath + "-wal")).toBe(false)
  expect(existsSync(dbPath + "-shm")).toBe(false)

  writeFileSync(dbPath + "-wal", "")
  const emptyWal = scan(base + 6000)
  expect(emptyWal.title).toBe("Checkpointed Title")
  expect(emptyWal.cwd).toBe("/Users/me/agent-workbench")
  expect(statSync(dbPath + "-wal").size).toBe(0)
  expect(existsSync(dbPath + "-shm")).toBe(false)

  const live = new Database(dbPath)
  try {
    live.exec("PRAGMA wal_autocheckpoint=0")
    live.query("UPDATE conversation_summaries SET title = ? WHERE conversation_id = ?").run("Wal Only Title", id)
    expect(statSync(dbPath + "-wal").size).toBeGreaterThan(0)
    const running = scan(base + 7000)
    expect(running.title).toBe("Wal Only Title")
    expect(running.cwd).toBe("/Users/me/agent-workbench")
  } finally {
    live.close()
  }

  writeFileSync(dbPath, "not a database")
  for (const ext of ["-wal", "-shm"]) if (existsSync(dbPath + ext)) rmSync(dbPath + ext)
  const broken = withAgy(() => createScanner({ days: 2, max: 20 }).scan(base + 8000)).find((s) => s.id === id)
  expect(broken.title).toBe("Hello")
  expect(broken.phase).toBe("done")
})
