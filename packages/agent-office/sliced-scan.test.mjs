// Without a checkpoint to read on from, the session files of two days can be
// gigabytes, and the plugin host has one thread for every plugin. These hold
// a scan to its slice, a sliced read to what a whole read gives, and the
// host to reading on from its checkpoints after an update.
import { afterAll, expect, test } from "bun:test"
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { deserialize, serialize } from "node:v8"
import { createScanner } from "./lib/scan.mjs"

const dir = import.meta.dir
const roots = []
const tmp = () => { const r = mkdtempSync(join(tmpdir(), "office-slice-")); roots.push(r); return r }
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

const now = Date.now()
const KB = 1024
const line = (r) => JSON.stringify({ timestamp: new Date(now).toISOString(), cwd: "/p", ...r }) + "\n"
const user = (text) => line({ type: "user", message: { role: "user", content: text } })
const reply = (id, text) => line({ type: "assistant", message: { id, role: "assistant", content: [{ type: "text", text }], usage: { input_tokens: 100, output_tokens: 3 }, stop_reason: "end_turn" } })
// n turns of about 1 KB each, no two the same
const talk = (name, n) => Array.from({ length: n }, (_, i) => user(`${name} asks ${i}`) + reply(`${name}-${i}`, `${name} answers ${i} é` + "y".repeat(600))).join("")
const src = (root) => [{ root, kind: "claude", agent: "claude", depth: 0, match: (name) => name.endsWith(".jsonl") }]
function counting() {
  const c = { bytes: 0, readSync: (fd, b, o, l, p) => { const n = readSync(fd, b, o, l, p); c.bytes += n; return n } }
  return c
}
const ids = (sessions) => sessions.map((s) => s.id || s.session).sort().join(",")
const SLICE = 256 * KB
// a block of 64 KB may end past the slice, and a file read on shows its ends
const MOST = SLICE + 64 * KB + 40 * 128

function three() {
  const root = tmp()
  writeFileSync(join(root, "small.jsonl"), talk("small", 50))
  writeFileSync(join(root, "middle.jsonl"), talk("middle", 700))
  writeFileSync(join(root, "big.jsonl"), talk("big", 3000))
  return root
}
const whole = (root) => createScanner({ sources: src(root) }).scan(now)
function readAll(sc, n) {
  let passes = 0
  while (sc.behind) {
    const was = n.bytes
    sc.readOn(now)
    expect(n.bytes - was).toBeLessThanOrEqual(MOST)
    if (++passes > 100) throw new Error("never done")
  }
  return passes
}

test("a scan reads a slice at a time, the shortest file first, and ends with what a whole read gives", () => {
  const root = three(), n = counting()
  const sc = createScanner({ sources: src(root), slice: SLICE, readSync: n.readSync })
  expect(ids(sc.scan(now))).toBe("small")
  expect(n.bytes).toBeLessThanOrEqual(MOST)
  expect(sc.behind).toBe(true)
  expect(readAll(sc, n)).toBeGreaterThan(8)
  const before = n.bytes
  expect(sc.scan(now)).toEqual(whole(root))
  expect(n.bytes).toBe(before)
  expect(sc.behind).toBe(false)
})

test("a session half-way through new lines stays as it was, and lines added meanwhile are read too", () => {
  const root = three(), n = counting(), path = join(root, "small.jsonl")
  const sc = createScanner({ sources: src(root), slice: SLICE, readSync: n.readSync })
  sc.scan(now); readAll(sc, n); sc.scan(now)
  appendFileSync(path, talk("more", 900))
  const half = sc.scan(now).find((s) => s.id === "small")
  expect(sc.behind).toBe(true)
  expect(half).toMatchObject({ turns: 50, query: "small asks 49" })
  appendFileSync(path, talk("last", 3))
  for (let i = 0; i < 50 && sc.scan(now) && sc.behind; i++) readAll(sc, n)
  expect(sc.scan(now)).toEqual(whole(root))
  expect(sc.files.get(path).session).toMatchObject({ turns: 953, query: "last asks 2" })
})

test("a file replaced while it is half read is read again from its first byte", () => {
  const root = three(), n = counting(), path = join(root, "big.jsonl")
  const sc = createScanner({ sources: src(root), slice: SLICE, readSync: n.readSync })
  sc.scan(now)
  while (!sc.files.get(path)?.behind) sc.readOn(now)
  writeFileSync(join(root, "other"), talk("other", 3200))
  renameSync(join(root, "other"), path)
  readAll(sc, n)
  for (let i = 0; i < 50 && sc.scan(now) && sc.behind; i++) readAll(sc, n)
  expect(sc.scan(now)).toEqual(whole(root))
  expect(sc.files.get(path).session).toMatchObject({ turns: 3200 })
})

test("a start cut short loses neither what it read nor the checkpoints it hadn't come to", () => {
  const root = three(), cp = join(tmp(), "cp")
  writeFileSync(join(root, "middle.jsonl"), talk("middle", 1800))
  const open = (n) => createScanner({ sources: src(root), slice: SLICE, readSync: n.readSync, checkpoint: cp, checkpointVersion: "v" })
  const one = open(counting())
  one.scan(now)
  // the middle file is done, the big one begun: the host ends here
  while (!one.files.get(join(root, "big.jsonl"))) one.readOn(now)
  expect([...deserialize(readFileSync(cp)).files.keys()]).toEqual([join(root, "middle.jsonl")])
  const two = open(counting())
  two.scan(now); while (two.behind) two.readOn(now)
  two.scan(now + 200e3)
  expect(deserialize(readFileSync(cp)).files.size).toBe(2)
  // both grew; the first is finished and saved before the other's turn
  appendFileSync(join(root, "middle.jsonl"), talk("a", 300))
  appendFileSync(join(root, "big.jsonl"), talk("b", 900))
  const three_ = open(counting())
  three_.scan(now); while (!three_.files.get(join(root, "big.jsonl"))) three_.readOn(now)
  expect(deserialize(readFileSync(cp)).files.size).toBe(2)
  const n = counting(), four = open(n)
  four.scan(now); while (four.behind) four.readOn(now)
  expect(four.scan(now)).toEqual(whole(root))
  expect(n.bytes).toBeLessThan(1500 * KB)
})

test("a checkpoint under any of the names given is read, and written under the first", () => {
  const root = tmp(), cp = join(tmp(), "cp")
  writeFileSync(join(root, "s.jsonl"), talk("s", 1800))
  const read = (checkpointVersion, at) => {
    const n = counting()
    createScanner({ sources: src(root), readSync: n.readSync, checkpoint: cp, checkpointVersion }).scan(at)
    return n.bytes
  }
  const all = read("old", now)
  expect(read(["new", "old"], now)).toBeLessThan(all / 100)
  appendFileSync(join(root, "s.jsonl"), talk("t", 10))
  expect(read(["new", "old"], now + 1)).toBeLessThan(all / 50)
  expect(deserialize(readFileSync(cp)).version).toBe("new")
  expect(read(["other", "old"], now + 2)).toBeGreaterThan(all)
})

// the package as it is installed, its host's home, and what a start of it shows
function install() {
  const root = tmp(), pkg = join(root, "pkg"), home = join(root, "home")
  mkdirSync(join(pkg, "page"), { recursive: true })
  cpSync(join(dir, "lib"), join(pkg, "lib"), { recursive: true })
  for (const f of ["office.hooks.mjs", "package.json"]) cpSync(join(dir, f), join(pkg, f))
  const project = join(home, ".claude", "projects", "-p")
  mkdirSync(project, { recursive: true })
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache") }
  delete env.MAGPIE_AGENT_OFFICE_PAGE
  // turns: how often this thread's other work had its turn before every
  // session showed
  const code = `
    import { readFileSync } from "node:fs"
    const live = ${JSON.stringify(join(pkg, "page", "live.js"))}
    const shown = () => JSON.parse(readFileSync(live, "utf8").replace(/^[^=]*= /, "").replace(/;\\s*$/, "")).sessions
    // neither a tick comes nor the jumper's update (200 ms after it): what is
    // shown, the start and its reading on have written. A page that is
    // stopped gets that update all the same
    globalThis.setInterval = () => ({ unref() {} })
    const later = globalThis.setTimeout
    globalThis.setTimeout = (f, ms, ...a) => ms === 200 && !process.env.STOP ? { unref() {} } : later(f, ms, ...a)
    const hook = await import(${JSON.stringify(pathToFileURL(join(pkg, "office.hooks.mjs")).href)})
    const first = shown().length
    if (process.env.STOP) { hook.stop(); await new Promise((r) => setTimeout(r, 1000)) }
    let turns = 0
    while (shown().length < Number(process.env.WANT)) { turns++; await new Promise((r) => setTimeout(r, 0)) }
    console.log(JSON.stringify({ first, turns, asked: shown().map((s) => s.turns) }))
    process.exit(0)
  `
  async function start(want, stop = "") {
    const child = Bun.spawn({ cmd: [process.execPath, "-e", code], cwd: pkg, env: { ...env, WANT: String(want), STOP: stop }, stdout: "pipe", stderr: "pipe", timeout: 25_000, killSignal: "SIGKILL" })
    const [exitCode, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()])
    expect(stderr).toBe("")
    expect(exitCode, stderr).toBe(0)
    return JSON.parse(stdout.trim())
  }
  return { pkg, project, cp: join(home, ".cache", "agent-office", "checkpoints.bin"), start }
}

test("the host's other work has its turns while gigabytes are read", async () => {
  const p = install()
  writeFileSync(join(p.project, "small.jsonl"), talk("small", 5))
  writeFileSync(join(p.project, "big.jsonl"), talk("big", 30_000)) // ~28 MB: four slices
  const got = await p.start(2)
  expect(got.first).toBe(1)
  expect(got.turns).toBeGreaterThanOrEqual(5)
  expect(got.asked.sort((a, b) => a - b)).toEqual([5, 30_000])
  // and a host that stops the page reads no more
  rmSync(p.cp, { force: true })
  rmSync(join(p.pkg, "page", "live.js"))
  expect((await p.start(1, "stop")).asked).toEqual([5])
}, 40_000)

test("an update reads on from the checkpoints while the readers are the same", async () => {
  const p = install()
  writeFileSync(join(p.project, "s.jsonl"), talk("s", 1800))
  expect((await p.start(1)).asked).toEqual([1800])
  expect(existsSync(p.cp)).toBe(true)
  // a count no reading of the file gives: shown, it came from the checkpoint
  const mark = (version) => {
    const got = deserialize(readFileSync(p.cp))
    for (const k of got.files.values()) k.snap.session.turns = 7
    writeFileSync(p.cp, serialize(version ? { ...got, version } : got))
  }
  const own = JSON.parse(readFileSync(join(p.pkg, "package.json"), "utf8"))
  writeFileSync(join(p.pkg, "package.json"), JSON.stringify({ ...own, version: "99.0.0" }))
  mark()
  expect((await p.start(1)).asked).toEqual([7])
  // readers that changed would read its state wrong: from the first byte
  appendFileSync(join(p.pkg, "lib", "readers.mjs"), "\n// changed\n")
  expect((await p.start(1)).asked).toEqual([1800])
  // and a version's name says nothing about them
  mark("0.3.27")
  expect((await p.start(1)).asked).toEqual([1800])
}, 60_000)

test("the checkpoints 0.3.27 left are read on from: its readers are these", async () => {
  // an instance of its own, loaded with a page folder set as a test's is, so
  // loading it starts no host here and takes no other file's instance
  const was = process.env.MAGPIE_AGENT_OFFICE_PAGE
  process.env.MAGPIE_AGENT_OFFICE_PAGE = tmp()
  let checkpointVersions
  try {
    ({ checkpointVersions } = await import("./office.hooks.mjs?sliced-scan-test"))
  } finally {
    if (was === undefined) delete process.env.MAGPIE_AGENT_OFFICE_PAGE
    else process.env.MAGPIE_AGENT_OFFICE_PAGE = was
  }
  const mine = checkpointVersions()
  expect(mine[0]).toMatch(/^[0-9a-f]{40}$/)
  expect(mine.slice(1)).toEqual(mine[0] === "27e9307e884a3749d61f77317272c957e2d3a231" ? ["0.3.27"] : [])
  // what a checkpoint holds is made by readers.mjs alone
  expect(readFileSync(join(dir, "lib/readers.mjs"), "utf8")).not.toMatch(/^\s*import\b|\bimport\(|\brequire\(/m)
})
