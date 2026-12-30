// The scan runs every 1.5 s. On a machine with months of history a full
// walk lists thousands of folders and stats tens of thousands of files, so
// between full walks an unchanged folder keeps its listing and a file older
// than the window is not stat'ed again. These hold the walk to that, and to
// still seeing every change it saw before.
import { afterAll, expect, test } from "bun:test"
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { createScanner, sources } from "./lib/scan.mjs"

const roots = []
const tmp = () => { const r = mkdtempSync(join(tmpdir(), "office-walk-")); roots.push(r); return r }
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

const now = Date.now()
const line = (text) => JSON.stringify({ type: "user", timestamp: new Date(now).toISOString(), message: { role: "user", content: text } }) + "\n"
const old = (p) => { const t = (now - 5 * 86400e3) / 1000; utimesSync(p, t, t) }

// a counting scanner over one Claude-style projects folder; racyMs -Infinity
// lets a folder made a moment ago keep its listing, as one made 3 s ago would
// (0 is not enough: a folder's ctime can be a fraction of a ms past Date.now())
function counted(root, extra = {}) {
  const calls = { list: 0, stat: new Map() }
  const sc = createScanner({
    racyMs: -Infinity, days: 2,
    sources: [{ root, kind: "claude", agent: "claude", depth: 1, match: (n) => n.endsWith(".jsonl") }],
    readdir(p, o) { calls.list++; return readdirSync(p, o) },
    statPath(p) { calls.stat.set(p, (calls.stat.get(p) || 0) + 1); return statSync(p) },
    ...extra,
  })
  return { sc, calls, reset() { calls.list = 0; calls.stat.clear() } }
}

// waits until the file system's clock is past every stamp of root and its
// folders. Linux stamps with a coarse clock (a jiffy, 4 to 10 ms), so an
// entry made in the same jiffy as the folder's last change leaves its mtime
// and ctime as they were, which is the racy case racyMs is for; a test of
// the stamp alone has to step past it first
function pastStamps(root) {
  const stamp = (p) => { const st = statSync(p); return Math.max(st.mtimeMs, st.ctimeMs) }
  let last = stamp(root)
  for (const e of readdirSync(root, { withFileTypes: true })) if (e.isDirectory()) last = Math.max(last, stamp(join(root, e.name)))
  const probe = join(tmp(), "tick")
  do writeFileSync(probe, "")
  while (stamp(probe) <= last)
}

function projects(n, oldPer) {
  const root = tmp()
  for (let i = 0; i < n; i++) {
    const d = join(root, "-proj-" + i)
    mkdirSync(d)
    for (let j = 0; j < oldPer; j++) { const f = join(d, `old-${j}.jsonl`); writeFileSync(f, line("old " + j)); old(f) }
  }
  return root
}

test("between full walks an unchanged folder is not listed and an old file is not stat'ed", () => {
  const root = projects(5, 20)
  const live = join(root, "-proj-0", "live.jsonl")
  writeFileSync(live, line("working"))
  const { sc, calls, reset } = counted(root)
  expect(sc.scan(now).map((s) => s.query)).toEqual(["working"])
  expect(calls.list).toBe(6)
  reset()
  appendFileSync(live, line("still working"))
  const got = sc.scan(now + 1500)
  expect(got).toHaveLength(1)
  expect(got[0].turns).toBe(2)
  expect(calls.list).toBe(0)
  // the root, its five folders and the one recent file
  expect(calls.stat.get(live)).toBe(1)
  expect([...calls.stat.keys()].filter((p) => p.includes("old-"))).toEqual([])
  expect(calls.stat.size).toBe(7)
})

test("a session file made in a listed folder is found on the next tick", () => {
  const root = projects(3, 4)
  const { sc } = counted(root)
  expect(sc.scan(now)).toEqual([])
  pastStamps(root)
  writeFileSync(join(root, "-proj-2", "new.jsonl"), line("fresh start"))
  expect(sc.scan(now + 1500).map((s) => s.query)).toEqual(["fresh start"])
  // and a new project folder too
  pastStamps(root)
  mkdirSync(join(root, "-proj-new"))
  writeFileSync(join(root, "-proj-new", "a.jsonl"), line("new project"))
  expect(sc.scan(now + 3000).map((s) => s.query).sort()).toEqual(["fresh start", "new project"])
})

test("an old session written to again is seen at the next full walk", () => {
  const root = projects(2, 3)
  const resumed = join(root, "-proj-1", "old-1.jsonl")
  const { sc } = counted(root)
  expect(sc.scan(now)).toEqual([])
  appendFileSync(resumed, line("resumed"))
  utimesSync(resumed, now / 1000, now / 1000)
  // not stat'ed again before the full walk: a cheap tick misses it
  expect(sc.scan(now + 1500)).toEqual([])
  const got = sc.scan(now + 31e3)
  expect(got.map((s) => s.path)).toEqual([resumed])
  expect(got[0].turns).toBe(2)
})

test("a folder stamped within the racy window is listed again", () => {
  const root = projects(1, 1)
  const { sc, calls, reset } = counted(root, { racyMs: 60e3 })
  sc.scan(now)
  reset()
  sc.scan(now + 1500)
  expect(calls.list).toBe(2)
})

test("two sources sharing a root at different depths keep their own listings", () => {
  const root = tmp()
  const session = join(root, "-proj")
  mkdirSync(join(session, "s1", "subagents"), { recursive: true })
  writeFileSync(join(session, "s1.jsonl"), line("main"))
  writeFileSync(join(session, "s1", "subagents", "agent-a.jsonl"), line("helper"))
  const sc = createScanner({
    racyMs: -Infinity, days: 2,
    sources: [
      { root, kind: "claude", agent: "claude", depth: 1, match: (n) => n.endsWith(".jsonl") },
      { root, kind: "claude", agent: "claude", depth: 3, match: (n, p) => n.endsWith(".jsonl") && basename(dirname(p)) === "subagents", subagent: true },
    ],
  })
  for (const t of [now, now + 1500, now + 3000]) {
    expect(sc.scan(t).map((s) => s.query).sort()).toEqual(["helper", "main"])
  }
})

// the real sources, with every agent's home under one temporary folder
function withHome(home, run) {
  const names = ["HOME", "CLAUDE_CONFIG_DIR", "AGY_APP_DATA_DIR", "AGY_HOME", "CURSOR_DATA_DIR", "CURSOR_CONFIG_DIR"]
  const was = names.map((k) => [k, process.env[k]])
  for (const k of names) delete process.env[k]
  process.env.HOME = home
  try { return run() } finally {
    for (const [k, v] of was) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}

test("a source whose files sit under a known folder lists none of its siblings (#3131)", () => {
  const home = tmp()
  const put = (...p) => { const f = join(home, ...p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, line("x")); return f }
  const want = []
  for (let i = 0; i < 3; i++) {
    const chat = [".gemini", "antigravity-cli", "brain", "chat-" + i]
    want.push(put(...chat, ".system_generated", "logs", "transcript.jsonl"))
    for (let j = 0; j < 4; j++) put(...chat, ".system_generated", "steps", String(j), "output.txt")
    put(...chat, "scratch", "deep", "transcript.jsonl")
    want.push(put(".claude", "projects", "-p", "s" + i, "subagents", "agent-a.jsonl"))
    put(".claude", "projects", "-p", "s" + i, "tool-results", "deep", "b.jsonl")
    want.push(put(".cursor", "projects", "p" + i, "agent-transcripts", "c" + i, `c${i}.jsonl`))
    want.push(put(".cursor", "projects", "p" + i, "agent-transcripts", `old${i}.jsonl`))
    put(".cursor", "projects", "p" + i, "terminals", "t", "t.jsonl")
  }
  // a conversation with no log yet, and a session that never had a subagent
  mkdirSync(join(home, ".gemini", "antigravity-cli", "brain", "empty"))
  mkdirSync(join(home, ".claude", "projects", "-p", "plain"))
  const srcs = withHome(home, () => sources()).filter((s) => s.dirs)
  expect(srcs.map((s) => s.agent)).toEqual(["claude", "agy", "cursor-app", "cursor-app"])
  const listed = []
  const statted = new Set()
  const sc = createScanner({
    racyMs: -Infinity, days: 2, max: 100, sources: srcs,
    readdir(p, o) { listed.push(p.slice(home.length + 1)); return readdirSync(p, o) },
    statPath(p, o) { statted.add(p); return statSync(p, o) },
  })
  sc.scan(now)
  // every transcript is still found …
  expect(want.filter((p) => !statted.has(p))).toEqual([])
  // … and nothing beside them is opened
  expect(listed.filter((p) => /steps|scratch|tool-results|terminals|chat-\d$|s\d$/.test(p))).toEqual([])
  // a log that starts later is seen on the next tick, with no full walk
  const late = put(".gemini", "antigravity-cli", "brain", "empty", ".system_generated", "logs", "transcript.jsonl")
  sc.scan(now + 1500)
  expect(statted.has(late)).toBe(true)
})

test("an idle tick keeps the listings, and the first tick after it is a full walk (#3131)", () => {
  const root = projects(5, 20)
  const resumed = join(root, "-proj-3", "old-7.jsonl")
  const { sc, calls, reset } = counted(root)
  sc.scan(now, { idle: true })
  expect(calls.list).toBe(6)
  reset()
  appendFileSync(resumed, line("resumed"))
  // five minutes on, nobody has the page open
  sc.scan(now + 300e3, { idle: true })
  expect(calls.list).toBe(0)
  expect(calls.stat.size).toBe(6)
  // a new session is seen all the same
  pastStamps(root)
  const fresh = join(root, "-proj-1", "fresh.jsonl")
  writeFileSync(fresh, line("fresh"))
  expect(sc.scan(now + 600e3, { idle: true }).map((s) => s.path)).toEqual([fresh])
  // the page opens: the old session that went on shows at once
  expect(sc.scan(now + 601e3).map((s) => s.path).sort()).toEqual([fresh, resumed].sort())
})

test("with no HOME, as on Windows, the cache folder is under the user's own (#3131)", () => {
  const cwd = tmp()
  const env = { ...process.env, MAGPIE_AGENT_OFFICE_PAGE: join(cwd, "page") }
  for (const k of ["HOME", "XDG_CACHE_HOME"]) delete env[k]
  const hooks = join(import.meta.dir, "office.hooks.mjs")
  const code = `const { homedir } = await import("node:os"); const { cacheDir } = await import(${JSON.stringify(hooks)}); console.log(JSON.stringify([cacheDir(), homedir()])); process.exit(0)`
  const ran = Bun.spawnSync([process.execPath, "-e", code], { cwd, env })
  const [dir, home] = JSON.parse(ran.stdout.toString())
  expect(dir).toBe(join(home, ".cache", "agent-office"))
})
