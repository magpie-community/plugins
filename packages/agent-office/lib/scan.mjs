// Finds each agent's session files. JSONL readers keep their parsing state
// and byte cursor: a normal tick reads only appended bytes. A replacement,
// truncation or same-size rewrite starts a fresh replay. Calendar-day usage
// is refreshed even when the log has not changed.
import { closeSync, existsSync, mkdirSync, openSync, fstatSync, readFileSync, readSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { StringDecoder } from "node:string_decoder"
import { pathToFileURL } from "node:url"
import { deserialize, serialize } from "node:v8"
import { Database, constants } from "bun:sqlite"
import { createSessionReader, finalizeUsage, readAgy, readClaude, readCodex, readCopilot, readCursor, readDsh, readGemini, readGrok, readKimi, readPi } from "./readers.mjs"
import { processExists } from "./proc.mjs"

const READ_CHUNK = 64 * 1024
const GUARD_BYTES = 64 // bounded prefix/end witnesses catch truncate-and-regrow between ticks
// A dsh session is one compressed file that is rewritten on every step, so
// decoding all of it each 1.5 s tick is wasteful while it is being written.
// The cap keeps a pathological file from stalling a tick, and an active one
// is decoded at most once every ZSTD_EVERY: its last facts stand meanwhile.
export const ZSTD_MAX = 64 * 1024 * 1024
const ZSTD_EVERY = 4000
const META_MAX = 256 * 1024 // state.json / summary.json remain small
const USAGE_MAX = 32 * 1024 * 1024 // usage.json grows with every recorded turn
// A file system stamps a write with a coarse clock (Linux: one kernel tick,
// some file systems a whole second or two), so a same-size rewrite inside one
// tick leaves size, mtime, ctime and inode as they were. A sidecar stamped
// this recently is told apart by a digest of its bytes as well; one older
// than this cannot be rewritten without its stamp moving.
const RACY_MS = 2500
// Checkpoints: a session file read this far has its reader's state and
// cursor kept on disk (opts.checkpoint), so the next process (a restart, an
// update, a recycled plugin host) reads on from there instead of replaying
// the file from its first byte. Long Claude Code sessions run to gigabytes:
// the files of the last two days held 25.5 GB on one Mac, read and parsed in
// 35 s of CPU at every start. A checkpoint is written at most every
// CP_EVERY, or at once after CP_BYTES more were read; a start replays at
// most what was read since. CP_FORMAT is raised when the cursor's own part
// of a checkpoint changes; the reader's part goes by opts.checkpointVersion,
// one name or several: all are read, the first is written.
const CP_FORMAT = 1
const CP_MIN = 1024 * 1024
const CP_EVERY = 120e3
const CP_BYTES = 64 * 1024 * 1024
// Claude Code keeps one file per running process, <config>/sessions/<pid>.json.
// A mid-turn session with no live process has stopped, even when the file
// ends before a turn-ending event: `claude -p` killed from another agent.
const GONE_AFTER = 10e3
const MIDTURN = new Set(["thinking", "tool", "approval", "ask"])
// The Cursor editor's transcripts have no end-of-turn line (cursor-agent's
// do): a chat whose last line is the agent's words, quiet this long, is done.
const CURSOR_QUIET = 30e3

function env(k) { return (process.env[k] || "").trim() }
function home(...p) { return join(env("HOME") || homedir(), ...p) }
function expand(p) { return p.startsWith("~/") ? home(p.slice(2)) : p }

// Use the agent's own home variable, without inventing CONFIG_DIR aliases.
function agentHome(homeVar, ...fallback) {
  if (env(homeVar)) return expand(env(homeVar))
  return home(...fallback)
}

// omp keeps a profile per working identity: <home>/profiles/<name>/agent/sessions
function ompProfiles(omp) {
  const out = []
  let names = []
  try { names = readdirSync(join(omp, "profiles"), { withFileTypes: true }) } catch { return out }
  for (const e of names) {
    if (!e.isDirectory()) continue
    const root = join(omp, "profiles", e.name, "agent", "sessions")
    out.push({ agent: "omp", kind: "pi", root, depth: 1, match: (n) => n.endsWith(".jsonl"), profile: e.name })
    out.push({ agent: "omp", kind: "pi", root, depth: 2, match: (n) => n.endsWith(".jsonl") && n !== "changes.jsonl", profile: e.name, subagent: true })
  }
  return out
}

// Cursor's CLI config folder, which keeps chats/<md5 of cwd>/<chat>/meta.json:
// $CURSOR_CONFIG_DIR, else cursor in $XDG_CONFIG_HOME, else ~/.cursor
function cursorConfig() {
  if (env("CURSOR_CONFIG_DIR")) return expand(env("CURSOR_CONFIG_DIR"))
  if (env("XDG_CONFIG_HOME")) return join(expand(env("XDG_CONFIG_HOME")), "cursor")
  return home(".cursor")
}

// a Cursor chat's meta.json, which only cursor-agent writes: found by the
// chat's id under chats/*/, the folders listed again at most every 5s while
// an id is missing (a chat's meta.json can come a moment after its transcript)
function cursorMetas(config) {
  const found = new Map()
  let listed = 0
  const missing = join(config, "chats", "-", "-", "meta.json")
  return (p) => {
    const id = cursorChat(p)
    if (found.has(id)) return found.get(id)
    if (Date.now() - listed >= 5000) {
      listed = Date.now()
      let dirs = []
      try { dirs = readdirSync(join(config, "chats"), { withFileTypes: true }) } catch {}
      for (const d of dirs) {
        if (!d.isDirectory()) continue
        let chats = []
        try { chats = readdirSync(join(config, "chats", d.name)) } catch { continue }
        for (const c of chats) if (!found.has(c) && existsSync(join(config, "chats", d.name, c, "meta.json"))) found.set(c, join(config, "chats", d.name, c, "meta.json"))
      }
    }
    return found.get(id) || missing
  }
}

// the chat a Cursor transcript is of: <chat>/<chat>.jsonl or <chat>.jsonl
function cursorChat(p) { return basename(p).replace(/\.jsonl$/, "") }

// A Cursor project folder is the cwd as a slug, every run of characters
// other than letters and digits one "-" (/Users/me/my app -> Users-me-my-app),
// which can't be read back alone: it is matched against the folders that
// exist, a few hundred looked at at most. Remembered per slug.
const SLUGS = new Map()
const slugOf = (name) => String(name).replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "")
export function cursorFolder(slug, root = "/") {
  if (SLUGS.has(slug)) return SLUGS.get(slug)
  let budget = 400
  const find = (dir, rest) => {
    if (--budget < 0) return ""
    let names = []
    try { names = readdirSync(dir, { withFileTypes: true }) } catch { return "" }
    for (const e of names) {
      if (!e.isDirectory() && !e.isSymbolicLink()) continue
      const sl = slugOf(e.name)
      if (!sl) continue
      if (rest === sl) return join(dir, e.name)
      if (rest.startsWith(sl + "-")) { const got = find(join(dir, e.name), rest.slice(sl.length + 1)); if (got) return got }
    }
    return ""
  }
  // Windows: C-Users-me-x is C:\Users\me\x
  const drive = process.platform === "win32" && /^[a-zA-Z]-/.test(slug) ? slug[0] + ":\\" : ""
  const got = drive ? find(drive, slug.slice(2)) : find(root, slug)
  SLUGS.set(slug, got)
  return got
}

// where each agent keeps its sessions: { agent, kind, root, depth, match }
// depth: how many folders down from root the files sit
export function sources() {
  // Vendor-documented: https://code.claude.com/docs/en/settings#find-or-create-your-settings-files
  const claude = agentHome("CLAUDE_CONFIG_DIR", ".claude")
  const codex = agentHome("CODEX_HOME", ".codex")
  const dsh = agentHome("DSH_HOME", ".dsh")
  const pi = env("PI_CODING_AGENT_DIR") ? expand(env("PI_CODING_AGENT_DIR")) : home(".pi", "agent")
  const omp = agentHome("OMP_HOME", ".omp")
  const agy = env("AGY_APP_DATA_DIR") ? expand(env("AGY_APP_DATA_DIR")) : env("AGY_HOME") ? expand(env("AGY_HOME")) : home(".gemini", "antigravity-cli")
  const kimi = agentHome("KIMI_CODE_HOME", ".kimi-code")
  const grok = agentHome("GROK_HOME", ".grok")
  const copilot = agentHome("COPILOT_HOME", ".copilot")
  const qoder = home(".qoder")
  const qodercn = home(".qoder-cn")
  const workbuddy = home(".workbuddy")
  // WorkBuddy AI, the overseas build, runs the same agent with its data in
  // ~/.workbuddy-ai (its cli/product.json's dataFolderName) (#2452)
  const workbuddyAi = home(".workbuddy-ai")
  const codebuddy = home(".codebuddy")
  const cursorData = agentHome("CURSOR_DATA_DIR", ".cursor")
  const cursorMeta = cursorMetas(cursorConfig())
  const jsonl = (n) => n.endsWith(".jsonl")
  const srcs = [
    { agent: "claude", kind: "claude", root: join(claude, "projects"), depth: 1, match: jsonl, live: join(claude, "sessions") },
    // a subagent's file sits project/<session>/subagents/<agent>.jsonl
    { agent: "claude", kind: "claude", root: join(claude, "projects"), depth: 3, dirs: { 2: "subagents" }, match: (n, p) => n.endsWith(".jsonl") && basename(dirname(p)) === "subagents", subagent: true },
    { agent: "codex", kind: "codex", root: join(codex, "sessions"), depth: 3, match: (n) => n.startsWith("rollout-") && n.endsWith(".jsonl") },
    { agent: "dsh", kind: "dsh", root: join(dsh, "sessions"), depth: 2, match: (n) => n === "session.v4.jsonl.zstd" || n === "session.v4.jsonl" },
    { agent: "gemini", kind: "gemini", root: home(".gemini", "tmp"), depth: 2, match: (n) => n.startsWith("session-") && (n.endsWith(".json") || n.endsWith(".jsonl")) },
    { agent: "qwen", kind: "gemini", root: home(".qwen", "tmp"), depth: 2, match: (n) => n.startsWith("session-") && (n.endsWith(".json") || n.endsWith(".jsonl")) },
    { agent: "pi", kind: "pi", root: join(pi, "sessions"), depth: 1, match: jsonl },
    { agent: "omp", kind: "pi", root: join(omp, "agent", "sessions"), depth: 1, match: jsonl },
    { agent: "omp", kind: "pi", root: join(omp, "agent", "sessions"), depth: 2, match: (n) => n.endsWith(".jsonl") && n !== "changes.jsonl", subagent: true },
    ...ompProfiles(omp),
    { agent: "agy", kind: "agy", root: join(agy, "brain"), depth: 3, dirs: { 1: ".system_generated", 2: "logs" }, match: (n, p) => n === "transcript.jsonl" && basename(dirname(p)) === "logs" && basename(dirname(dirname(p))) === ".system_generated", db: join(agy, "conversation_summaries.db") },
    { agent: "kimi", kind: "kimi", root: join(kimi, "sessions"), depth: 4, match: (n) => n === "wire.jsonl", meta: (p) => join(dirname(dirname(dirname(p))), "state.json") },
    { agent: "grok", kind: "grok", root: join(grok, "sessions"), depth: 2, match: (n) => n === "updates.jsonl", meta: (p) => join(dirname(p), "summary.json"), usage: (p) => join(dirname(p), "usage.json") },
    { agent: "copilot", kind: "copilot", root: join(copilot, "session-state"), depth: 1, match: (n) => n === "events.jsonl" },
    // Desktop / IDE builds of Qoder, WorkBuddy and CodeBuddy write transcripts
    // under projects/ without writing a <pid>.json into sessions/; stale CLI
    // process files left in sessions/ must not mark those running sessions
    // aborted after GONE_AFTER (#2444).
    { agent: "qoder", kind: "claude", root: join(qoder, "projects"), depth: 1, match: jsonl, live: join(qoder, "sessions"), livePartial: true },
    { agent: "qoder-cn", kind: "claude", root: join(qodercn, "projects"), depth: 1, match: jsonl, live: join(qodercn, "sessions"), livePartial: true },
    { agent: "workbuddy", kind: "claude", root: join(workbuddy, "projects"), depth: 1, match: jsonl, live: join(workbuddy, "sessions"), livePartial: true },
    { agent: "workbuddy", kind: "claude", root: join(workbuddyAi, "projects"), depth: 1, match: jsonl, live: join(workbuddyAi, "sessions"), livePartial: true },
    { agent: "codebuddy", kind: "claude", root: join(codebuddy, "projects"), depth: 1, match: jsonl, live: join(codebuddy, "sessions"), livePartial: true },
    // Cursor: the editor's chats ("cursor-app") and cursor-agent's ("cursor",
    // told by its meta.json) both write projects/<slug>/agent-transcripts/
    { agent: "cursor-app", kind: "cursor", root: join(cursorData, "projects"), depth: 3, dirs: { 1: "agent-transcripts" }, match: (n, p) => n.endsWith(".jsonl") && basename(dirname(p)) === n.slice(0, -6) && basename(dirname(dirname(p))) === "agent-transcripts", meta: cursorMeta },
    { agent: "cursor-app", kind: "cursor", root: join(cursorData, "projects"), depth: 2, dirs: { 1: "agent-transcripts" }, match: (n, p) => n.endsWith(".jsonl") && basename(dirname(p)) === "agent-transcripts", meta: cursorMeta },
  ]
  return srcs
}

// A full walk lists every folder and stats every session file under it:
// on a machine with months of Claude Code and Codex history that is
// thousands of folders and tens of thousands of files, every 1.5 s tick.
// Between full walks a folder whose mtime, ctime and inode are unchanged
// keeps its listing (a file added, removed or renamed in it moves its
// mtime), and a file older than the scan window at its last stat is not
// stat'ed again: only its subfolders and its recent files are kept. A file
// that old being appended to (a resumed session) is seen at the next full
// walk, at most FULL_EVERY later.
//
// A source whose files sit under a folder of one known name says so in
// `dirs`: the folder's level under root -> its name. It is gone into by that
// name and its siblings are never listed: Antigravity keeps a folder for
// every step beside the one transcript, and listing those was ~150,000 calls
// a walk on a machine with 1,900 conversations (#3131).
const FULL_EVERY = 30e3

function walker(stat = statSync, list = readdirSync, racyMs = RACY_MS) {
  // one map a source: Claude's and Cursor's sources share a root at
  // different depths, so a folder's listing means something else in each
  const bySource = new Map() // source -> folder -> { mtime, ctime, ino, racy, subs, hot }
  let fullAt = -Infinity

  function stamp(st) { return { mtime: st.mtimeMs, ctime: st.ctimeMs, ino: st.ino } }

  // the files under root, `level` folders below src.root, changed since
  // `since`
  function walk(folders, src, root, level, since, out, full) {
    const depth = src.depth - level
    const only = depth > 0 && src.dirs?.[level]
    if (only) return walk(folders, src, join(root, only), level + 1, since, out, full)
    let st
    // most of a source's folders have no folder of the name it goes into:
    // said without an error thrown for each
    try { st = stat(root, { throwIfNoEntry: false }) } catch {}
    if (!st) { folders.delete(root); return }
    const was = folders.get(root)
    const same = !full && was && !was.racy && was.mtime === st.mtimeMs && was.ctime === st.ctimeMs && was.ino === st.ino
    // a folder stamped within racyMs can take another entry without its
    // stamp moving, so its listing is not trusted on the next tick
    const next = { ...stamp(st), racy: Date.now() - Math.max(st.mtimeMs, st.ctimeMs) < racyMs, subs: [], hot: [] }
    if (same) {
      next.subs = was.subs
      for (const name of was.subs) walk(folders, src, join(root, name), level + 1, since, out, full)
      for (const name of was.hot) if (file(join(root, name), since, out)) next.hot.push(name)
    } else {
      let names
      try { names = list(root, { withFileTypes: true }) } catch { folders.delete(root); return }
      for (const e of names) {
        const p = join(root, e.name)
        if (depth > 0) {
          if (!e.isDirectory()) continue
          next.subs.push(e.name)
          walk(folders, src, p, level + 1, since, out, full)
        } else if (e.isFile() && src.match(e.name, p) && file(p, since, out)) next.hot.push(e.name)
      }
    }
    folders.set(root, next)
  }

  // a recent file goes to out; false means it is too old to stat again
  // before the next full walk. A failed stat is tried again next tick.
  function file(p, since, out) {
    let st
    try { st = stat(p) } catch { return true }
    if (st.mtimeMs < since) return false
    out.push({ path: p, size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs, dev: st.dev, ino: st.ino, birthtime: st.birthtimeMs })
    return true
  }

  return {
    // full is decided once a tick, for every source alike. An idle tick
    // (nobody has the page open) comes minutes apart, so each would be a
    // full one: it keeps the listings, and the first tick after the page
    // opens is full (#3131)
    tick(now, idle = false) {
      const full = (!idle && now - fullAt >= FULL_EVERY) || now < fullAt
      if (full) { fullAt = now; bySource.clear() }
      return full
    },
    walk(src, since, out, full) {
      let folders = bySource.get(src)
      if (!folders) bySource.set(src, folders = new Map())
      walk(folders, src, src.root, 0, since, out, full)
    },
    bySource,
  }
}

// A cursor buffers only the current unfinished line. StringDecoder carries
// an incomplete UTF-8 code point between chunks AND between scan ticks.
function framing() { return { started: false, quoted: false, escape: false, depth: 0, complete: false, invalid: false } }
function framePart(state, text) {
  for (const char of text) {
    if (state.invalid) return
    if (!state.started) {
      if (/\s/.test(char)) continue
      state.started = true
      if (char !== "{") { state.invalid = true; return }
      state.depth = 1
    } else if (state.complete) {
      if (!/\s/.test(char)) state.invalid = true
    } else if (state.quoted) {
      if (state.escape) state.escape = false
      else if (char === "\\") state.escape = true
      else if (char === '"') state.quoted = false
    } else if (char === '"') state.quoted = true
    else if (char === "{" || char === "[") state.depth++
    else if (char === "}" || char === "]") { state.depth--; if (state.depth === 0) state.complete = true }
  }
}
function cursor() {
  return { offset: 0, decoder: new StringDecoder("utf8"), parts: [], framedParts: 0, frame: framing(), committedTail: false, prefix: Buffer.alloc(0), tail: Buffer.alloc(0) }
}
// Size growth alone cannot distinguish append from truncate-and-regrow
// between ticks. Verify at most 128 old bytes without parsing any history.
function appendWitnessMatches(f, c, read) {
  const fd = openSync(f.path, "r")
  try {
    const st = fstatSync(fd)
    if (st.dev !== f.dev || st.ino !== f.ino || st.size < c.offset) return false
    const prefix = Buffer.alloc(c.prefix.length)
    if (prefix.length && (read(fd, prefix, 0, prefix.length, 0) !== prefix.length || !prefix.equals(c.prefix))) return false
    if (c.offset > prefix.length && c.tail.length) {
      const tail = Buffer.alloc(c.tail.length)
      if (read(fd, tail, 0, tail.length, c.offset - tail.length) !== tail.length || !tail.equals(c.tail)) return false
    }
    return true
  } finally { closeSync(fd) }
}
class ExtendedTail extends Error {}

// Reads f on from its cursor, for as long as budget.left (bytes) lasts.
// c.more says the budget ended first: the rest is still to be read.
function* readAppended(f, c, read, budget = { left: Infinity }) {
  c.more = false
  const fd = openSync(f.path, "r")
  const buf = Buffer.alloc(READ_CHUNK)
  try {
    const st = fstatSync(fd)
    // The path can rotate between walk() and open(). Retry next tick rather
    // than adding another file's bytes to the existing reader.
    if (st.dev !== f.dev || st.ino !== f.ino || st.size < c.offset) throw new Error("session file changed while opening")
    while (c.offset < f.size) {
      const n = read(fd, buf, 0, Math.min(buf.length, f.size - c.offset), c.offset)
      if (!n) break
      c.offset += n
      const block = buf.subarray(0, n)
      if (c.prefix.length < GUARD_BYTES) c.prefix = Buffer.concat([c.prefix, block.subarray(0, GUARD_BYTES - c.prefix.length)])
      c.tail = Buffer.from(n >= GUARD_BYTES ? block.subarray(n - GUARD_BYTES) : Buffer.concat([c.tail, block]).subarray(-GUARD_BYTES))
      const text = c.decoder.write(block)
      let start = 0
      while (start < text.length) {
        const end = text.indexOf("\n", start)
        const part = text.slice(start, end < 0 ? text.length : end)
        if (c.committedTail) {
          // A valid record at EOF was already applied. Its later newline
          // must not count it twice. Non-whitespace extending that record
          // instead invalidates the speculative EOF parse and needs replay.
          if (/\S/.test(part)) throw new ExtendedTail()
          if (end >= 0) c.committedTail = false
        } else if (end >= 0) {
          c.parts.push(part)
          const line = c.parts.join("")
          c.parts = []
          c.framedParts = 0
          c.frame = framing()
          yield line
        } else if (part) {
          c.parts.push(part)
        }
        if (end < 0) break
        start = end + 1
      }
      budget.left -= n
      if (budget.left <= 0 && c.offset < f.size) { c.more = true; return }
    }
    // Completed lines already went straight to the reader, even when they
    // span many read chunks. Only the unfinished EOF record needs lexical
    // framing; remember which fragments were framed on earlier ticks.
    for (; c.framedParts < c.parts.length; c.framedParts++) framePart(c.frame, c.parts[c.framedParts])
    // Some clients flush a complete JSON record before its newline. Accept
    // it once, but never repeatedly parse a growing base64/text fragment.
    if (!c.committedTail && c.frame.complete && !c.frame.invalid && !c.frame.quoted) {
      const tail = c.parts.join("")
      let complete = false
      try { const record = JSON.parse(tail); complete = !!record && typeof record === "object" && !Array.isArray(record) } catch { c.frame.invalid = true }
      if (complete) {
        c.parts = []
        c.framedParts = 0
        c.frame = framing()
        c.committedTail = true
        yield tail
      }
    }
  } finally { closeSync(fd) }
}

function zstd(path) {
  const raw = readFileSync(path)
  if (typeof Bun !== "undefined" && Bun.zstdDecompressSync) return new TextDecoder().decode(Bun.zstdDecompressSync(raw))
  throw new Error("no zstd here")
}

// whether a process with this pid exists: EPERM is someone else's, still
// running; only ESRCH says there is none
const pidAlive = processExists

// The sessions folder of a Claude-format agent: which session ids have a
// running process. null when it can't say: the folder has never held such a
// file (an agent/version that keeps none), or can't be read. Once it has
// held one, an empty folder means no process runs.
export function createProcesses() {
  const dirs = new Map()
  function read(dir) {
    let d = dirs.get(dir)
    if (!d) { d = { kept: false, files: new Map(), seenIds: new Set() }; dirs.set(dir, d) }
    let names
    try { names = readdirSync(dir) } catch { return null }
    const seen = new Set()
    for (const n of names) {
      if (!/^\d+\.json$/.test(n)) continue
      seen.add(n)
      const p = join(dir, n)
      let st
      try { st = statSync(p) } catch { continue }
      let f = d.files.get(n)
      if (!f || f.mtime !== st.mtimeMs) {
        let j
        try { j = JSON.parse(readFileSync(p, "utf8")) } catch { j = null }
        if (!j) { d.files.delete(n); return null } // half-written: unknown this time
        const here = !j.pidDomain || j.pidDomain === process.platform
        f = { mtime: st.mtimeMs, pid: Number(j.pid), id: String(j.sessionId || ""), here }
        d.files.set(n, f)
      }
      if (f.id && Number.isInteger(f.pid) && f.pid > 0) {
        d.kept = true
        d.seenIds.add(f.id)
      }
    }
    for (const n of d.files.keys()) if (!seen.has(n)) d.files.delete(n)
    if (!d.kept) return null
    const alive = new Set()
    for (const f of d.files.values()) if (f.id && (!f.here || pidAlive(f.pid))) alive.add(f.id)
    return { alive, seen: d.seenIds }
  }
  return {
    read,
    running(dir) { return read(dir)?.alive ?? null },
  }
}

function readerFor(kind, agent, src = {}) {
  switch (kind) {
    case "claude": return (t, id, meta, now) => readClaude(t, agent, id, { subagent: !!src.subagent, now })
    case "codex": return (t, id, meta, now) => readCodex(t, id, { now })
    case "dsh": return (t, id, meta, now) => readDsh(t, id, { now })
    case "gemini": return (t, id, meta, now) => readGemini(t, agent, id, { now })
    case "pi": return (t, id, meta, now) => readPi(t, agent, id, { now })
    case "copilot": return (t, id, meta, now) => readCopilot(t, id, { now })
    case "kimi": return (t, id, meta, now) => readKimi(t, id, meta, { now })
    case "grok": return (t, id, meta, now, usage) => readGrok(t, id, meta, { now, usage })
    case "cursor": return (t, id, meta, now) => readCursor(t, id, meta, { now })
    case "agy": return (t, id, meta, now) => readAgy(t, id, meta, { now })
  }
}

function idOf(src, path) {
  const name = basename(path)
  if (src.kind === "dsh") return basename(dirname(path))
  if (src.kind === "agy") return basename(dirname(dirname(dirname(path))))
  if (src.kind === "codex") { const m = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[^.]*)?\.jsonl$/i.exec(name); return m ? m[1] : name }
  // the session folder names the session: ~/.grok/sessions/<project>/<session>
  if (src.kind === "grok" || src.kind === "copilot") return basename(dirname(path))
  if (src.kind === "cursor") return cursorChat(path)
  if (src.kind === "kimi") {
    const child = basename(dirname(path)) // …/<session>/agents/<agent>/wire.jsonl
    const session = basename(dirname(dirname(dirname(path))))
    return child === "main" ? session : `${session}/${child}`
  }
  return name.replace(/\.jsonl?$/, "").replace(/^\d{4}-\d{2}-\d{2}T[^_]+_/, "")
}

// the parent a source's file layout implies, for a child session without one
function parentOf(src, path, id) {
  if (src.kind === "claude" && src.subagent) return basename(dirname(dirname(path))) // project/<session>/subagents/<agent>.jsonl
  const i = String(id || "").lastIndexOf("/")
  return i > 0 ? String(id).slice(0, i) : ""
}

// state.json / summary.json, bounded: a broken or huge one is simply ignored
function readMeta(src, path, field = "meta") {
  if (typeof src[field] !== "function") return null
  try {
    const file = src[field](path)
    const st = statSync(file)
    if (!st.isFile() || st.size > (field === "usage" ? USAGE_MAX : META_MAX)) return null
    return JSON.parse(readFileSync(file, "utf8"))
  } catch { return null }
}

// Each sidecar's revision, "size:mtime:ctime:ino", with "#digest" added
// while its stamp is too recent to tell a same-size rewrite apart.
function sidecars(src, path, stat = statSync) {
  return ["meta", "usage"].map((field) => {
    if (typeof src[field] !== "function") return ""
    try {
      const file = src[field](path), st = stat(file)
      const sig = `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`
      if (!st.isFile() || st.size > (field === "usage" ? USAGE_MAX : META_MAX)) return sig
      if (Date.now() - Math.max(st.mtimeMs, st.ctimeMs) >= RACY_MS) return sig
      return sig + "#" + createHash("sha1").update(readFileSync(file)).digest("hex")
    } catch { return "missing" }
  }).join("|")
}

// One sidecar revision is another when their stamps match and, where both
// carry a digest, the digests do. A stamp that has aged past RACY_MS drops
// its digest, which does not make it a new revision.
function sameSidecar(a, b) {
  if (a === b) return true
  if (a == null || b == null) return false
  const [sa, da] = a.split("#"), [sb, db] = b.split("#")
  return sa === sb && (!da || !db || da === db)
}
function sameSidecars(a, b) {
  if (a === b) return true
  if (a == null || b == null) return false
  const x = a.split("|"), y = b.split("|")
  return x.length === y.length && x.every((v, i) => sameSidecar(v, y[i]))
}

// Codex names a thread in session_index.jsonl ({id, thread_name}), the
// latest line for an id winning
function codexTitles(was, readBytes) {
  const dir = env("CODEX_HOME") ? expand(env("CODEX_HOME")) : home(".codex")
  const path = join(dir, "session_index.jsonl")
  let f
  try {
    const st = statSync(path)
    f = { path, size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs, dev: st.dev, ino: st.ino, birthtime: st.birthtimeMs }
  } catch { return { titles: new Map() } }
  const same = was?.path === path && was.dev === f.dev && was.ino === f.ino && was.birthtime === f.birthtime
  if (same && was.size === f.size && was.mtime === f.mtime && was.ctime === f.ctime) return was
  const reusable = same && was.cursor && f.size > was.size && f.size >= was.cursor.offset && appendWitnessMatches(f, was.cursor, readBytes)
  let c = reusable ? was : { cursor: cursor(), titles: new Map() }
  const consume = () => {
    for (const line of readAppended(f, c.cursor, readBytes)) {
      try { const d = JSON.parse(line); if (d.id && d.thread_name) c.titles.set(d.id, String(d.thread_name).trim()) } catch {}
    }
  }
  try { consume() }
  catch (error) {
    if (error instanceof ExtendedTail && reusable) { c = { cursor: cursor(), titles: new Map() }; consume() }
    else return was || { titles: new Map() }
  }
  return Object.assign(c, f)
}

function dbSig(path, stat = statSync) {
  try {
    const st = stat(path)
    if (!st.isFile()) return ""
    let wal = "missing"
    try {
      const wst = stat(path + "-wal")
      wal = `${wst.size}:${wst.mtimeMs}:${wst.ctimeMs}:${wst.ino}`
    } catch {}
    return `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}|${wal}`
  } catch { return "" }
}

function parseAgyWorkspace(raw) {
  if (!raw) return ""
  try {
    const uris = JSON.parse(raw)
    if (!Array.isArray(uris)) return ""
    for (const u of uris) {
      if (typeof u !== "string" || !u.startsWith("file://")) continue
      try {
        const p = decodeURIComponent(new URL(u).pathname)
        if (p) return process.platform === "win32" && /^\/[a-zA-Z]:/.test(p) ? p.slice(1) : p
      } catch {}
    }
  } catch {}
  return ""
}

// A clean agy exit checkpoints and deletes -wal/-shm. With no WAL frames
// (missing or empty -wal), immutable=1 reads the main file without creating
// sidecars. A live -wal can hold frames the main file does not, so that path
// stays on a normal readonly open.
function agyImmutableUri(dbPath) {
  const url = pathToFileURL(resolve(dbPath))
  url.searchParams.set("immutable", "1")
  return url.href
}
function openAgySummaries(dbPath, stat) {
  let wal = false
  try {
    const st = stat(dbPath + "-wal")
    wal = st.isFile() && st.size > 0
  } catch {}
  if (wal) return new Database(dbPath, { readonly: true })
  return new Database(agyImmutableUri(dbPath), constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI)
}

function agySummaries(was, dbPath, ids, stat = statSync) {
  if (!dbPath || !ids.length) return { path: dbPath || "", sig: "", map: new Map(), queried: new Set() }
  const sig = dbSig(dbPath, stat)
  if (!sig) return { path: dbPath, sig: "", map: new Map(), queried: new Set() }
  if (was && was.path === dbPath && was.sig === sig && ids.every((id) => was.queried.has(id))) return was
  const map = was && was.path === dbPath && was.sig === sig ? new Map(was.map) : new Map()
  const queried = was && was.path === dbPath && was.sig === sig ? new Set(was.queried) : new Set()
  const missing = ids.filter((id) => !queried.has(id))
  if (!missing.length) return { path: dbPath, sig, map, queried }
  let db = null
  try {
    db = openAgySummaries(dbPath, stat)
    const placeholders = missing.map(() => "?").join(",")
    const rows = db.query(`SELECT conversation_id, title, workspace_uris, parent_conversation_id, nesting_depth, killed FROM conversation_summaries WHERE conversation_id IN (${placeholders})`).all(...missing)
    for (const id of missing) queried.add(id)
    for (const r of rows) {
      const id = String(r.conversation_id || "")
      if (!id) continue
      map.set(id, {
        title: typeof r.title === "string" ? r.title.trim() : "",
        cwd: parseAgyWorkspace(r.workspace_uris),
        subagent: Boolean(r.parent_conversation_id || (Number(r.nesting_depth) > 0)),
        parent: typeof r.parent_conversation_id === "string" ? r.parent_conversation_id : "",
        killed: Boolean(r.killed),
      })
    }
  } catch {
    return was && was.path === dbPath ? was : { path: dbPath, sig, map, queried }
  } finally {
    try { db?.close() } catch {}
  }
  return { path: dbPath, sig, map, queried }
}

// The checkpoint file: one serialized Map, path -> the file's identity, the
// cursor's offset and witnesses, and the reader's snapshot. Written whole
// through a temp file and a rename; one that can't be read or is from
// another format or plugin version is ignored, and every file is replayed.
function checkpoints(path, version = "") {
  const versions = [version].flat()
  let stored = new Map()
  let savedAt = 0
  const saved = new Map() // path -> offset in the file on disk
  if (path) {
    try {
      const got = deserialize(readFileSync(path))
      if (got?.format === CP_FORMAT && versions.includes(got.version) && got.files instanceof Map) stored = got.files
    } catch {}
  }
  // a reader and cursor resumed at a checkpoint of this very file, or null
  function resume(f, id, read) {
    const k = stored.get(f.path)
    if (!k) return null
    stored.delete(f.path)
    if (k.dev !== f.dev || k.ino !== f.ino || k.birthtime !== f.birthtime || f.size < k.offset) return null
    if (k.kind !== f.src.kind || k.agent !== f.src.agent || k.subagent !== !!f.src.subagent || k.id !== id) return null
    const c = { ...cursor(), offset: k.offset, prefix: k.prefix, tail: k.tail }
    try { if (!appendWitnessMatches(f, c, read)) return null } catch { return null }
    let reader
    try { reader = createSessionReader(f.src.kind, f.src.agent, id, { subagent: !!f.src.subagent, restore: k.snap }) } catch { return null }
    saved.set(f.path, k.offset)
    return { reader, cursor: c }
  }
  function save(files, now, done) {
    if (!path) return
    // what the first scan didn't resume is not held for later; a file whose
    // turn is yet to come keeps its place in what is written till then
    if (done) stored.clear()
    let dirty = 0
    const keep = []
    for (const [p, c] of files) {
      const u = c.cursor
      // only at a line's end: nothing half-read in the cursor or decoder
      if (!c.reader?.snapshot || !u || u.offset < CP_MIN || u.parts.length || u.committedTail || u.tail[u.tail.length - 1] !== 0x0a) continue
      keep.push([p, c])
      dirty += Math.abs(u.offset - (saved.get(p) ?? 0))
    }
    for (const p of saved.keys()) if (!files.has(p)) { saved.delete(p); dirty++ }
    if (!dirty || (dirty < CP_BYTES && now - savedAt < CP_EVERY && now >= savedAt)) return
    savedAt = now
    const out = new Map(stored)
    for (const [p, c] of keep) {
      const r = c.reader
      out.set(p, { dev: c.dev, ino: c.ino, birthtime: c.birthtime, offset: c.cursor.offset, prefix: c.cursor.prefix, tail: c.cursor.tail,
        kind: r.kind, agent: r.agent, subagent: r.subagent, id: r.id, snap: r.snapshot() })
    }
    const tmp = `${path}.${process.pid}.tmp`
    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(tmp, serialize({ format: CP_FORMAT, version: versions[0], files: out }), { mode: 0o600 })
      renameSync(tmp, path)
      saved.clear()
      for (const [p, k] of out) saved.set(p, k.offset)
    } catch { try { unlinkSync(tmp) } catch {} }
  }
  return { resume, save, offset: (p) => stored.get(p)?.offset || 0 }
}

export function createScanner(opts = {}) {
  const o = { days: 2, max: 40, zstdMax: ZSTD_MAX, zstdEvery: ZSTD_EVERY, ...opts }
  const files = new Map() // path -> file identity, JSONL cursor/reader, published session
  const readBytes = typeof o.readSync === "function" ? o.readSync : readSync
  const statSidecar = typeof o.statSync === "function" ? o.statSync : statSync
  const procs = createProcesses()
  let srcs = o.sources || sources()
  let titleCache = null
  let agyCache = null
  const tree = walker(o.statPath, o.readdir, o.racyMs)
  const cp = checkpoints(o.checkpoint, o.checkpointVersion)
  // With opts.slice a pass reads at most about that many bytes and leaves the
  // rest here for readOn: gigabytes read in one go hold up whoever shares
  // this thread, and in the plugin host that is every other plugin.
  let left = []
  const ration = () => ({ left: o.slice || Infinity })

  // Brings one file's session up to date; false when the budget ended first.
  function read(f, now, budget) {
    const was = files.get(f.path)
    try {
      const c = readOne(f, was, now, budget)
      c.metadata = f.metadata
      files.set(f.path, c)
      return !c.behind
    } catch {
      // Keep valid facts/cursor progress through a transient read failure,
      // and the new metadata revision unconsumed: the next scan tries again.
      return true
    }
  }

  // Reads on in the files the last scan left unread, one slice more. True
  // while there is more to read.
  function readOn(now = Date.now()) {
    const budget = ration()
    while (left.length && budget.left > 0) {
      if (!read(left[0], now, budget)) break
      left.shift()
      // here no other file is half read, so none's checkpoint is missed
      cp.save(files, now, !left.length)
    }
    return left.length > 0
  }

  // One pass: append-only JSONL changes reuse reader state; latest sessions first.
  function scan(now = Date.now(), { idle = false } = {}) {
    const since = now - o.days * 86400e3
    const found = []
    const full = tree.tick(now, idle)
    for (const src of srcs) {
      if (!existsSync(src.root)) continue
      const got = []
      tree.walk(src, since, got, full)
      for (const f of got) found.push({ ...f, src })
    }
    found.sort((a, b) => b.mtime - a.mtime)
    const keep = found.slice(0, o.max)
    const live = new Set(keep.map((f) => f.path))
    for (const p of files.keys()) if (!live.has(p)) files.delete(p)
    const unread = []
    for (const f of keep) {
      const c = files.get(f.path)
      const metadata = sidecars(f.src, f.path, statSidecar)
      const changed = !c || c.size !== f.size || c.mtime !== f.mtime || c.ctime !== f.ctime || c.dev !== f.dev || c.ino !== f.ino || c.birthtime !== f.birthtime || !sameSidecars(c.metadata, metadata) || (c.cursor && c.cursor.offset < f.size)
      if (!changed && !c.behind) continue
      // Leave size/mtime at the last decoded revision while throttled, so
      // a final write is still decoded after the throttle interval elapses.
      if (f.path.endsWith(".zstd") && c?.session && now - (c.decodedAt || 0) < o.zstdEvery) c.session.touched = Math.max(c.session.touched || 0, f.mtime)
      else unread.push({ ...f, metadata, rest: f.size - (c?.cursor?.offset || cp.offset(f.path)) })
    }
    // the shortest first: one huge file doesn't keep the others off the page
    left = o.slice ? unread.sort((a, b) => a.rest - b.rest) : unread
    if (o.slice) readOn(now)
    else { for (const f of left) read(f, now, ration()); left = [] }
    const out = []
    const running = new Map() // a live-process folder, once per tick
    let titles = null
    for (const f of keep) {
      const c = files.get(f.path)
      if (!c?.session) continue
      // half-way through new lines: what it said before them stands
      if (c.behind) { out.push(c.session); continue }
      // Keep scanner-derived path/title/time fields out of the parser's
      // stable state, so they cannot override subsequent log events.
      const parsed = c.reader ? c.reader.session : c.session
      if (f.src.kind === "pi" && f.src.subagent && !parsed.cwd && !parsed.model && !parsed.phase && !parsed.turns) continue
      finalizeUsage(parsed, now)
      const s = c.reader ? finish({ ...parsed, path: f.path }, f) : c.session
      c.session = s
      if (s.agent === "codex") {
        if (!titles) { titleCache = codexTitles(titleCache, readBytes); titles = titleCache.titles }
        const t = titles.get(s.id)
        if (t) s.title = t.length > 48 ? t.slice(0, 47) + "…" : t
      }
      if (s.agent === "agy" && f.src.db) {
        const agyIds = keep.filter((k) => k.src.kind === "agy").map((k) => idOf(k.src, k.path))
        agyCache = agySummaries(agyCache, f.src.db, agyIds, statSidecar)
        const meta = agyCache.map.get(s.id)
        if (meta) {
          if (meta.cwd && !s.cwd) { s.cwd = meta.cwd; s.project = basename(meta.cwd) }
          if (meta.title) s.title = meta.title.length > 48 ? meta.title.slice(0, 47) + "…" : meta.title
          if (meta.subagent) s.subagent = true
          if (meta.parent && !s.parent) s.parent = meta.parent
          if (meta.killed && MIDTURN.has(s.phase)) { out.push({ ...s, phase: "aborted", pending: [] }); continue }
        }
      }
      if (f.src.live && MIDTURN.has(s.phase) && now - f.mtime >= GONE_AFTER) {
        if (!running.has(f.src.live)) running.set(f.src.live, procs.read(f.src.live))
        const state = running.get(f.src.live)
        if (state && !state.alive.has(s.id) && (!f.src.livePartial || state.seen.has(s.id))) {
          out.push({ ...s, phase: "aborted", pending: [], gone: true })
          continue
        }
      }
      if (f.src.kind === "cursor" && s.agent === "cursor-app" && !s.cursorEnds && s.cursorLast === "text" && s.phase === "thinking" && now - f.mtime >= CURSOR_QUIET) {
        out.push({ ...s, phase: "done" })
        continue
      }
      out.push(s)
    }
    cp.save(files, now, !left.length)
    return out
  }

  function readOne(f, was, now, budget) {
    const id = idOf(f.src, f.path)
    const sig = f.metadata.split("|")
    const before = was?.metadata?.split("|")
    const compressed = f.path.endsWith(".zstd")
    const document = f.src.kind === "gemini" && f.path.endsWith(".json")
    if (compressed || document) {
      // A rewritten compressed blob / JSON document has no append cursor.
      budget.left -= f.size
      if (compressed && f.size > o.zstdMax) return { ...f, session: was?.session || null, decodedAt: now }
      const text = compressed ? zstd(f.path) : readFileSync(f.path, "utf8")
      const s = readerFor(f.src.kind, f.src.agent, f.src)(text, id, readMeta(f.src, f.path), now, readMeta(f.src, f.path, "usage"))
      s.path = f.path
      return { size: f.size, mtime: f.mtime, ctime: f.ctime, dev: f.dev, ino: f.ino, birthtime: f.birthtime, session: finish(s, f), decodedAt: now }
    }
    const sameFile = was && was.dev === f.dev && was.ino === f.ino && was.birthtime === f.birthtime
    const rewritten = sameFile && f.size === was.size && (f.mtime !== was.mtime || f.ctime !== was.ctime)
    const reusable = sameFile && was.reader && was.cursor && f.size >= was.cursor.offset && !rewritten && (f.size === was.cursor.offset || appendWitnessMatches(f, was.cursor, readBytes))
    let c = reusable ? was : (!was && cp.resume(f, id, readBytes)) || {
      reader: createSessionReader(f.src.kind, f.src.agent, id, { subagent: !!f.src.subagent }),
      cursor: cursor(),
    }
    const changes = { now, mtime: f.mtime }
    // Do not retain a whole usage.json snapshot or re-aggregate it on each
    // append. The reader keeps its daily totals; re-read only a new revision.
    if (!reusable || !sameSidecar(before?.[0], sig[0])) changes.meta = readMeta(f.src, f.path)
    if (!reusable || !sameSidecar(before?.[1], sig[1])) changes.usage = readMeta(f.src, f.path, "usage")
    try { c.reader.update(readAppended(f, c.cursor, readBytes, budget), changes) }
    catch (error) {
      if (!(error instanceof ExtendedTail) || !reusable) throw error
      c = { reader: createSessionReader(f.src.kind, f.src.agent, id, { subagent: !!f.src.subagent }), cursor: cursor() }
      c.reader.update(readAppended(f, c.cursor, readBytes, budget), { meta: readMeta(f.src, f.path), usage: readMeta(f.src, f.path, "usage"), now, mtime: f.mtime })
    }
    Object.assign(c, { size: f.size, mtime: f.mtime, ctime: f.ctime, dev: f.dev, ino: f.ino, birthtime: f.birthtime, decodedAt: now })
    c.behind = c.cursor.more
    c.session = c.behind ? was?.session || null : finish({ ...c.reader.session, path: f.path }, f)
    return c
  }

  function finish(s, f) {
    if (!s.id) s.id = idOf(f.src, f.path)
    if (f.src.subagent) {
      s.subagent = true
      if (!s.parent) s.parent = parentOf(f.src, f.path, s.id)
    }
    if (f.src.kind === "kimi" && s.subagent && !s.parent) s.parent = parentOf(f.src, f.path, s.id)
    if (f.src.profile) s.profile = f.src.profile
    if (f.src.kind === "cursor" && !s.cwd) {
      // projects/<slug>/agent-transcripts/[<chat>/]<chat>.jsonl
      let d = dirname(f.path)
      if (basename(d) !== "agent-transcripts") d = dirname(d)
      const slug = basename(dirname(d))
      const cwd = cursorFolder(slug)
      if (cwd) { s.cwd = cwd; s.project = basename(cwd) }
      else s.project = slug.slice(slug.lastIndexOf("-") + 1)
    }
    if (!s.updated) s.updated = f.mtime
    // the file's own time: a line being written is the session at work
    s.touched = f.mtime
    s.key = `${s.agent}|${s.id}`
    return s
  }

  return { scan, readOn, files, get behind() { return left.length > 0 }, setSources: (x) => { srcs = x; files.clear(); left = []; titleCache = null; agyCache = null } }
}
