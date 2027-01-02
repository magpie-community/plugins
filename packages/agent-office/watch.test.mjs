// Nobody has the office open most of the time, so the host reads the
// session files every 1.5 s only while the page reads live.js, which it
// sees by live.js's access time (lib/watch.mjs), and once in five minutes
// otherwise. These hold the watch to what a read shows, a disk that keeps
// no access times to the old every-tick reading, and the host to both.
import { afterAll, expect, test } from "bun:test"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { createReadWatch, due } from "./lib/watch.mjs"

const dir = import.meta.dir
const roots = []
const tmp = () => { const r = mkdtempSync(join(tmpdir(), "office-watch-")); roots.push(r); return r }
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

// a file of times only: a read moves atime to now, as APFS and relatime do
// when atime is not past mtime; keeps says whether the disk keeps atimes
function fakeFile(keeps = true) {
  const f = { exists: true, atimeMs: 1000, mtimeMs: 1000, now: 50_000, reads: 0, armed: 0 }
  const fs = {
    now: () => f.now,
    stat() { if (!f.exists) throw new Error("ENOENT"); return { atimeMs: f.atimeMs, mtimeMs: f.mtimeMs } },
    utimes(_p, a, m) { f.armed++; f.atimeMs = a * 1000; f.mtimeMs = m * 1000 },
    read() { f.reads++; if (keeps && f.atimeMs <= f.mtimeMs) f.atimeMs = (f.now += 10) },
  }
  return { f, fs, read: () => fs.read() }
}

test("a read of live.js shows once, and nothing shows without one", () => {
  const { f, fs, read } = fakeFile()
  const w = createReadWatch("live.js", fs)
  expect(w.works).toBe(null)
  expect(w.seen()).toBe(true) // the try itself: unknown until now
  expect(w.works).toBe(true)
  expect(f.reads).toBe(1)
  expect(w.seen()).toBe(false)
  expect(w.seen()).toBe(false)
  read()
  expect(w.seen()).toBe(true)
  expect(w.seen()).toBe(false) // set back behind mtime after the look
  read(); read()
  expect(w.seen()).toBe(true)
  // a new live.js (written and renamed in) has atime at mtime, and the host
  // arms it as it writes: unread
  f.atimeMs = f.mtimeMs = f.now
  w.wrote()
  expect(w.seen()).toBe(false)
  // a read in the same coarse tick as the write
  f.now -= 10
  read()
  expect(w.seen()).toBe(true)
  // a clock set back an hour: a read's time is behind the one set
  f.now -= 3600e3
  expect(w.seen()).toBe(true)
  expect(w.seen()).toBe(false)
  read()
  expect(w.seen()).toBe(true)
})

// magpie's file server (Go's http.ServeContent) for one address: a file
// whose modification time, in whole seconds, isn't past the one the page
// got last is "not modified", and isn't read
function fakePage(f, fs) {
  let got = -Infinity
  const page = { body: null, load() {
    const m = Math.floor(f.mtimeMs / 1000)
    if (m <= got) return 304
    fs.read(); got = m; page.body = f.body
    return 200
  } }
  return page
}

test("a page that asks for live.js at one address is seen on every look, and gets every write (plugins#3032)", () => {
  const { f, fs } = fakeFile()
  f.body = "a"
  const w = createReadWatch("live.js", fs)
  const page = fakePage(f, fs)
  w.seen()
  for (let i = 0; i < 20; i++) { // nothing changes: still looked at
    f.now += 1500
    page.load()
    expect(w.seen()).toBe(true)
  }
  // two writes in one second, the page loading after each
  for (const body of ["b", "c", "d", "e"]) {
    f.now += 100
    f.body = body
    f.atimeMs = f.mtimeMs = f.now // written and renamed in
    w.wrote()
    page.load()
    expect(page.body).toBe(body)
    expect(w.seen()).toBe(true)
  }
  // the time set is ahead of the clock by now, and reads still show
  expect(f.mtimeMs).toBeGreaterThan(f.now)
  page.load()
  expect(w.seen()).toBe(true)
  // closed: no read, not seen
  expect(w.seen()).toBe(false)
})

test("a new host's first write reaches a page the old one left open", () => {
  const { f, fs } = fakeFile()
  f.body = "a"
  f.mtimeMs = f.now + 60e3 // the old host's time was ahead of the clock
  const page = fakePage(f, fs)
  page.load()
  const w = createReadWatch("live.js", fs)
  f.body = "b"
  f.atimeMs = f.mtimeMs = f.now
  w.wrote() // before any look
  page.load()
  expect(page.body).toBe("b")
})

test("on a disk with coarse times the try still sees its own read", () => {
  const { f, fs } = fakeFile()
  f.now = f.mtimeMs - 10 // the read lands in the write's tick: atime = mtime
  const w = createReadWatch("live.js", fs)
  expect(w.seen()).toBe(true)
  expect(w.works).toBe(true)
  expect(w.seen()).toBe(false)
})

test("a disk that keeps no access times reads every tick, as before", () => {
  const { fs, read } = fakeFile(false)
  const w = createReadWatch("live.js", fs)
  expect(w.seen()).toBe(true)
  expect(w.works).toBe(false)
  for (let i = 0; i < 5; i++) expect(w.seen()).toBe(true)
  read()
  expect(w.seen()).toBe(true)
})

test("no live.js yet, or one that can't be touched, is unknown: read", () => {
  const { f, fs } = fakeFile()
  f.exists = false
  const w = createReadWatch("live.js", fs)
  expect(w.seen()).toBe(true)
  expect(w.works).toBe(null) // tried again once it is there
  f.exists = true
  expect(w.seen()).toBe(true)
  expect(w.works).toBe(true)
  expect(w.seen()).toBe(false)
  f.exists = false // gone, or no longer ours to stat
  expect(w.seen()).toBe(true)
})

test("on this disk a real read shows, if it keeps access times", () => {
  const live = join(tmp(), "live.js")
  writeFileSync(live, "globalThis.AgentOfficeLive = {};\n")
  const w = createReadWatch(live)
  expect(w.seen()).toBe(true)
  if (!w.works) return // noatime: reads every tick, held by the test above
  expect(w.seen()).toBe(false)
  readFileSync(live)
  expect(w.seen()).toBe(true)
  expect(w.seen()).toBe(false)
  writeFileSync(live + ".tmp", "globalThis.AgentOfficeLive = {a:1};\n")
  renameSync(live + ".tmp", live)
  w.wrote()
  expect(w.seen()).toBe(false)
  readFileSync(live)
  expect(w.seen()).toBe(true)
})

test("due: every tick while read, else once in five minutes, and at once on a clock set back", () => {
  expect(due(1000, 0, true, 300_000)).toBe(true)
  expect(due(1000, 0, false, 300_000)).toBe(false)
  expect(due(299_999, 0, false, 300_000)).toBe(false)
  expect(due(300_000, 0, false, 300_000)).toBe(true)
  expect(due(-1, 0, false, 300_000)).toBe(true)
  expect(due(0, -Infinity, false, 300_000)).toBe(true)
})

test("the host reads the session files while live.js is read, and not while it isn't", async () => {
  const root = tmp()
  const home = join(root, "home")
  const pkgDir = join(root, "pkg")
  mkdirSync(join(pkgDir, "page"), { recursive: true })
  cpSync(join(dir, "lib"), join(pkgDir, "lib"), { recursive: true })
  cpSync(join(dir, "office.hooks.mjs"), join(pkgDir, "office.hooks.mjs"))
  cpSync(join(dir, "package.json"), join(pkgDir, "package.json"))
  const project = join(home, ".claude", "projects", "-tmp-watch")
  mkdirSync(project, { recursive: true })
  const ts = new Date().toISOString()
  const session = (id) => writeFileSync(join(project, id + ".jsonl"), [
    JSON.stringify({ type: "user", sessionId: id, cwd: "/tmp/watch", timestamp: ts, message: { role: "user", content: "hello" } }),
    JSON.stringify({ type: "assistant", sessionId: id, cwd: "/tmp/watch", timestamp: ts, message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] } }),
  ].join("\n"))
  session("s1")
  const live = join(pkgDir, "page", "live.js")
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache") }
  delete env.MAGPIE_AGENT_OFFICE_PAGE
  // all in one synchronous run, so the host's own timers never fire between
  // the steps; each step says which sessions live.js holds after it
  const code = `
    import { readFileSync, statSync, utimesSync, writeFileSync } from "node:fs"
    import { join } from "node:path"
    const h = await import(${JSON.stringify(pathToFileURL(join(pkgDir, "office.hooks.mjs")).href)})
    h.stop()
    const live = ${JSON.stringify(live)}, project = ${JSON.stringify(project)}, ts = ${JSON.stringify(ts)}
    // the test's own look puts the times back, so only the page's read shows
    const peek = () => { const st = statSync(live); const b = readFileSync(live, "utf8"); utimesSync(live, st.atimeMs / 1000, st.mtimeMs / 1000); return b }
    const ids = () => JSON.parse(peek().replace(/^[^=]*= /, "").replace(/;\\s*$/, "")).sessions.map((s) => s.session).sort().join(",")
    const session = (id) => writeFileSync(join(project, id + ".jsonl"), JSON.stringify({ type: "user", sessionId: id, cwd: "/tmp/watch", timestamp: ts, message: { role: "user", content: "hi" } }) + "\\n")
    let t = Date.now() + 60_000
    const out = {}
    h.write(t += 1500)                     // the watch's own try: reads
    out.first = ids()
    session("s2"); h.write(t += 1500)      // nobody read live.js
    out.unread = ids()
    readFileSync(live); h.write(t += 1500) // the page's read
    out.read = ids()
    session("s3"); h.write(t += 1500)
    out.unreadAgain = ids()
    h.write(t += 300_000)                  // five minutes on
    out.idle = ids()
    session("s4"); h.peek(t += 500)        // between ticks, unread
    out.peekUnread = ids()
    readFileSync(live); h.peek(t += 500)   // the page opened: read at once
    out.peekRead = ids()
    session("s5"); readFileSync(live); h.peek(t += 500) // reading now: the tick's to look
    out.peekReading = ids()
    console.log(JSON.stringify(out))
  `
  // A cold Bun can take longer than the default test timeout (#2459, #2460).
  const child = Bun.spawn({ cmd: [process.execPath, "-e", code], cwd: pkgDir, env, stdout: "pipe", stderr: "pipe", timeout: 15_000, killSignal: "SIGKILL" })
  const [exitCode, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()])
  expect(stderr).toBe("")
  expect(exitCode, stderr).toBe(0)
  const out = JSON.parse(stdout.trim())
  // a disk without access times reads every tick: s2 and s3 at once
  const atimes = createReadWatch(live)
  atimes.seen()
  if (!atimes.works) {
    expect(out).toEqual({ first: "s1", unread: "s1,s2", read: "s1,s2", unreadAgain: "s1,s2,s3", idle: "s1,s2,s3", peekUnread: "s1,s2,s3", peekRead: "s1,s2,s3", peekReading: "s1,s2,s3" })
    return
  }
  expect(out).toEqual({ first: "s1", unread: "s1", read: "s1,s2", unreadAgain: "s1,s2", idle: "s1,s2,s3", peekUnread: "s1,s2,s3", peekRead: "s1,s2,s3,s4", peekReading: "s1,s2,s3,s4" })
}, 20_000)

// Two timers that fall due together still wake a resting host each, so one
// does both: a look every half second, and the tick at every third.
test("one timer looks for the page's read and ticks", async () => {
  const root = tmp()
  const home = join(root, "home")
  const pkgDir = join(root, "pkg")
  mkdirSync(join(pkgDir, "page"), { recursive: true })
  cpSync(join(dir, "lib"), join(pkgDir, "lib"), { recursive: true })
  cpSync(join(dir, "office.hooks.mjs"), join(pkgDir, "office.hooks.mjs"))
  cpSync(join(dir, "package.json"), join(pkgDir, "package.json"))
  const project = join(home, ".claude", "projects", "-tmp-watch")
  mkdirSync(project, { recursive: true })
  const live = join(pkgDir, "page", "live.js")
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache") }
  delete env.MAGPIE_AGENT_OFFICE_PAGE
  // the clock and the timers are the test's own: nothing here waits
  const code = `
    import { readFileSync, statSync, utimesSync, writeFileSync } from "node:fs"
    import { join } from "node:path"
    let now = Date.now()
    Date.now = () => now
    const timers = new Map()
    let made = 0
    globalThis.setInterval = (f, every) => { const t = { unref() {} }; made++; timers.set(t, { f, every, at: now + every }); return t }
    globalThis.clearInterval = (t) => { timers.delete(t) }
    const pass = (ms) => {
      for (const end = now + ms; now < end;) {
        now++
        for (const t of timers.values()) if (now >= t.at) { t.at += t.every; t.f() }
      }
    }
    const live = ${JSON.stringify(live)}, project = ${JSON.stringify(project)}, ts = new Date(now).toISOString()
    const h = await import(${JSON.stringify(pathToFileURL(join(pkgDir, "office.hooks.mjs")).href)})
    h.start()
    const out = { timers: [...timers.values()].map((t) => t.every) }
    const own = () => { const st = statSync(live); const b = readFileSync(live, "utf8"); utimesSync(live, st.atimeMs / 1000, st.mtimeMs / 1000); return b }
    const ids = () => JSON.parse(own().replace(/^[^=]*= /, "").replace(/;\\s*$/, "")).sessions.map((s) => s.session).sort().join(",")
    const session = (id) => writeFileSync(join(project, id + ".jsonl"), JSON.stringify({ type: "user", sessionId: id, cwd: "/tmp/watch", timestamp: ts, message: { role: "user", content: "hi" } }) + "\\n")
    pass(30_000)
    session("s1"); pass(6000)                 // nobody reads
    out.unread = ids()
    readFileSync(live); pass(500)             // the page opened
    out.opened = ids()
    h.stop()
    out.left = timers.size
    h.start()
    out.again = [...timers.values()].map((t) => t.every)
    console.log(JSON.stringify(out))
    process.exit(0)
  `
  // A cold Bun can take longer than the default test timeout (#2459, #2460).
  const child = Bun.spawn({ cmd: [process.execPath, "-e", code], cwd: pkgDir, env, stdout: "pipe", stderr: "pipe", timeout: 15_000, killSignal: "SIGKILL" })
  const [exitCode, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()])
  expect(stderr).toBe("")
  expect(exitCode, stderr).toBe(0)
  const out = JSON.parse(stdout.trim())
  const atimes = createReadWatch(live)
  atimes.seen()
  // a disk without access times reads at every tick
  expect(out).toEqual({ timers: [500], unread: atimes.works ? "" : "s1", opened: "s1", left: 0, again: [500] })
}, 20_000)
