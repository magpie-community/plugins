// The host side of Agent Office. magpie loads this module in its plugin host
// (a Bun process that lives while magpie runs), so it does two things there:
//
//  1. Every second and a half it reads the session files the agents write
//     themselves — Claude Code's, Codex's, DeepSeek Harness's, Gemini CLI's,
//     Qwen Code's, Pi's, omp's, Qoder's, WorkBuddy's, CodeBuddy's, Cursor's
//     (its editor and cursor-agent) — and so
//     knows what each one is really doing, whatever model it talks to:
//     thinking, running a tool, waiting for an approval or an answer, done,
//     stopped, failed (lib/scan.mjs, lib/readers.mjs).
//  2. As an asynchronous gateway hook it also sees the requests that pass
//     magpie, so an agent whose files it can't read (OpenCode,
//     Copilot, Kimi, …) still shows while it works through magpie
//     (lib/track.mjs). It returns no body: no request changes.
//
// It writes what it knows to page/live.js, beside the page, which the page
// loads again every second (the page has no network; its own files it may
// load). Only what changed is written. Nothing leaves this computer. While
// nobody reads live.js the files are read once in five minutes only
// (lib/watch.mjs).
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { zstdDecompressSync } from "node:zlib"
import { fileURLToPath } from "node:url"
import { createTracker } from "./lib/track.mjs"
import { createScanner } from "./lib/scan.mjs"
import { createJumper, judgeJump } from "./lib/jump.mjs"
import { createReadWatch, due } from "./lib/watch.mjs"
import { materializeAvatarImages } from "./lib/avatar-images.mjs"

const here = dirname(fileURLToPath(import.meta.url))
// the page's folder, where live.js goes; a test points this elsewhere so it
// never touches a real install's
const PAGE = process.env.MAGPIE_AGENT_OFFICE_PAGE || join(here, "page")
const LIVE = join(PAGE, "live.js")
const PREFIX = "globalThis.AgentOfficeLive = "
const EVERY = 1500
// with nobody reading live.js the files are read this often only, so the
// page opened later starts from a snapshot at most this old, and is
// current a tick after its first read (lib/watch.mjs)
const IDLE_EVERY = 300e3

// the package's own name, so plugins.json's spec is found however it was
// written: @magpie-community/page-agent-office, QingJ01/magpie-agent-office,
// a folder, or the short name alone
let packageName = ""
let packageOptions = {}
let packageVersion = ""
try {
  const own = JSON.parse(readFileSync(join(here, "package.json"), "utf8"))
  packageName = own.name || ""
  packageOptions = own.magpie?.options || {}
  packageVersion = String(own.version || "")
} catch {}
const ownDir = (() => { try { return realpathSync(here) } catch { return here } })()

let tracker = null
let scanner = null
let jumper = null
let timer = null
let ticking = null
let last = ""
let lastJumpAt = 0
let lastJumpPromise = null
// the standalone CLI answers /live.js from memory and tests point PAGE
// elsewhere: no file read to watch there, so every tick reads
let watch = process.env.MAGPIE_AGENT_OFFICE_PAGE ? null : createReadWatch(LIVE)
let scannedAt = -Infinity
let readAt = -Infinity
let peeking = null
// with nobody reading, live.js's times are looked at this often, so a page
// opened finds the files read within this of its first load
const PEEK = 500

// whether the page read live.js since the last tick (or that can't be told)
function reading(now) {
  if (!watch) return true
  const r = watch.seen()
  if (r) readAt = now
  return r
}

// between ticks, while nobody has read live.js lately: a read starts the
// files being read at once, not a tick later. While the page reads, the
// tick itself looks, and this leaves its reads to it.
export function peek(now = Date.now()) {
  if (!watch?.works || (now >= readAt && now - readAt < 3 * EVERY)) return
  if (watch.seen()) { readAt = now; write(now, true) }
}
// fail closed: until an install's options are read, or a request carries
// them, no prompt, reply or command is written
let options = { text: false }

function track(opts) {
  const o = { text: opts?.text !== false, remote: opts?.remote === true }
  if (tracker && tracker.options.text === o.text && tracker.options.remote === o.remote) return tracker
  const was = tracker
  tracker = createTracker({ text: o.text, remote: o.remote, dropped: !o.remote && was ? was.snapshot(0).dropped : 0 })
  if (was) for (const [k, s] of was.sessions) tracker.sessions.set(k, s)
  return tracker
}

// a session as the page wants it, from the agent's own files
function fromFiles(s, text) {
  return {
    key: s.key, source: "files", agent: s.agent, session: s.id, cwd: s.cwd, project: s.project,
    // with text off the title falls back to the folder and the step to the
    // tool's name: a prompt and a command line can both carry secrets
    title: text ? (s.title || s.project || "") : (s.project || ""),
    query: text ? s.query : "", model: s.model,
    started: s.started, updated: Math.max(s.updated || 0, s.touched || 0), touched: s.touched,
    phase: s.phase || "done", step: text ? s.step : (s.stepName || ""), reply: text ? s.reply : "", error: text ? s.error : "",
    pendingSince: s.pending?.[0]?.at || 0, turns: s.turns,
    // the workbench's extra facts: a child session, its recent words, and
    // what this session used today. Words are dropped with text off.
    subagent: s.subagent === true, parent: s.parent || "", profile: s.profile || "",
    messages: text && Array.isArray(s.messages) ? s.messages.slice(-8) : [],
    tokensToday: Number(s.tokensToday) || 0, turnsToday: Number(s.turnsToday) || 0,
    context: Number(s.context) || 0, contextWindow: Number(s.contextWindow) || 0,
    target: s.target || null,
    ...(options.interchat === true && Array.isArray(s.inter) ? { inter: s.inter.slice(-12).map((e) => ({ dir: e.dir, kind: e.kind, peer: e.peer, workRef: e.workRef, at: e.at, ...(e.peerKey ? { peerKey: e.peerKey } : {}), ...(e.fromKey ? { fromKey: e.fromKey } : {}), ...(e.toKey ? { toKey: e.toKey } : {}), ...(e.toName ? { toName: e.toName } : {}) })) } : {}),
  }
}


// Resolve a target session id from group route.to to its Bot display name.
// Host hooks layer only (readers.mjs stays pure): session directory index from directory names (no file I/O to build),
// then lazy per-frame zstd decompression stopping at the first session/title (titles are not in frame 1).
const targetTitleCache = new Map()
const sessionDirIndexes = new Map()
const TARGET_TITLE_POS_TTL = 600000
const TARGET_TITLE_NEG_TTL = 20000
const SESSION_INDEX_TTL = 60000
function botNameFromSessionTitle(title) {
  return String(title || "").replace(/\s+·\s+.*$/, "").trim().slice(0, 80)
}
function sessionDirFor(sid, roots) {
  if (typeof sid !== "string" || !/^session-[A-Za-z0-9-]{6,64}$/.test(sid)) return ""
  const now = Date.now()
  for (const root of roots || []) {
    if (!root) continue
    let idx = sessionDirIndexes.get(root)
    if (!idx || now - idx.at >= SESSION_INDEX_TTL) {
      const map = new Map()
      try {
        for (const entry of readdirSync(root, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          if (/^session-[A-Za-z0-9-]{6,64}$/.test(entry.name)) { map.set(entry.name, join(root, entry.name)); continue }
          // layout is <sessions>/<workspace-dir>/<session-id>/session.v4.jsonl.zstd
          try {
            for (const sub of readdirSync(join(root, entry.name), { withFileTypes: true })) {
              if (sub.isDirectory() && /^session-[A-Za-z0-9-]{6,64}$/.test(sub.name)) map.set(sub.name, join(root, entry.name, sub.name))
            }
          } catch {}
        }
      } catch {}
      idx = { at: now, map }
      if (sessionDirIndexes.size > 32) sessionDirIndexes.delete(sessionDirIndexes.keys().next().value)
      sessionDirIndexes.set(root, idx)
    }
    if (idx.map.has(sid)) return idx.map.get(sid)
  }
  return ""
}
function titleFromLines(text) {
  for (const line of text.split("\n")) {
    if (!line.includes("title")) continue
    let ev
    try { ev = JSON.parse(line) } catch { continue }
    const t = ev?.type === "session/title" ? ev?.data?.title : (ev?.type === "session" ? (ev?.data?.title || ev.title) : "")
    if (typeof t === "string" && t.trim()) return botNameFromSessionTitle(t)
  }
  return ""
}
function zstdDecompressOne(buf) {
  if (typeof Bun !== "undefined" && Bun.zstdDecompressSync) return Buffer.from(Bun.zstdDecompressSync(buf)).toString("utf8")
  return zstdDecompressSync(buf).toString("utf8")
}
export function readSessionTitle(file) {
  const raw = readFileSync(file)
  if (!file.endsWith(".zstd")) return titleFromLines(raw.subarray(0, 524288).toString("utf8"))
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  let off = raw.indexOf(magic, 0)
  let frames = 0
  while (off >= 0 && off < raw.length && frames < 12) {
    const next = raw.indexOf(magic, off + 4)
    const end = next > off ? next : raw.length
    const slice = raw.subarray(off, end)
    off = next
    frames++
    try {
      const name = titleFromLines(zstdDecompressOne(slice))
      if (name) return name
    } catch {}
  }
  return ""
}
function cachedTargetBotName(sid, roots) {
  if (typeof sid !== "string" || !/^session-[A-Za-z0-9-]{6,64}$/.test(sid)) return ""
  const now = Date.now()
  const hit = targetTitleCache.get(sid)
  if (hit && now - hit.at < (hit.botName ? TARGET_TITLE_POS_TTL : TARGET_TITLE_NEG_TTL)) return hit.botName
  let botName = ""
  try {
    const dirPath = sessionDirFor(sid, roots)
    if (dirPath) {
      const files = readdirSync(dirPath).filter((f) => /^session.*\.(jsonl|jsonl\.zstd)$/.test(f)).sort((a, b) => Number(b.endsWith(".zstd")) - Number(a.endsWith(".zstd")))
      if (files.length) botName = readSessionTitle(join(dirPath, files[0]))
    }
  } catch {}
  if (targetTitleCache.size > 2000) targetTitleCache.delete(targetTitleCache.keys().next().value)
  targetTitleCache.set(sid, { botName, at: now })
  return botName
}

export function snapshot(now = Date.now()) {
  const text = options.text !== false
  const sessions = []
  const seen = new Set()
  const fileAgents = new Set()
  const sessionRoots = []
  if (scanner) {
    for (const s of scanner.scan(now)) {
      fileAgents.add(s.agent)
      if (typeof s.path === "string" && s.path.includes("sessions")) {
        const sr = dirname(dirname(dirname(s.path)))
        if (!sessionRoots.includes(sr)) sessionRoots.push(sr)
      }
      if (seen.has(s.key)) continue
      seen.add(s.key)
      sessions.push(fromFiles(s, text))
    }
  }
  if (jumper) jumper.decorate(sessions, now, options.preferredJumpHost || "herdr-app")
  // what only the gateway saw: an agent whose files aren't read here
  const tracked = tracker ? track(options).snapshot(now) : null
  if (tracked) {
    for (const g of tracked.sessions) {
      if (seen.has(g.key) || fileAgents.has(g.agent)) continue
      seen.add(g.key)
      sessions.push({ ...g, source: "gateway" })
    }
  }
  const avatar = options.avatarEnabled === true && options.avatarMap && typeof options.avatarMap === "object" && !Array.isArray(options.avatarMap)
    ? { enabled: true, map: materializeAvatarImages(options.avatarMap, options.avatarImageRoots, PAGE) } : null
  for (const item of sessions) {
    if (!Array.isArray(item.inter)) continue
    for (const e of item.inter) if (e.toKey && !e.toName) { const tn = cachedTargetBotName(e.toKey, sessionRoots); if (tn) e.toName = tn }
  }
  return { v: 2, written: now, text, dropped: tracked ? tracked.dropped : 0, sessions, avatar }
}

export function write(now = Date.now(), read = false) {
  timer = null
  checkJumpOption()
  if (!due(now, scannedAt, read || reading(now), IDLE_EVERY)) return
  scannedAt = now
  let body
  try { body = JSON.stringify(snapshot(now)) } catch { return }
  // only a change is written; the time alone is no change
  const same = body.replace(/"written":\d+,/, "")
  if (same === last) return
  last = same
  try {
    mkdirSync(PAGE, { recursive: true })
    const tmp = LIVE + ".tmp"
    writeFileSync(tmp, PREFIX + body + ";\n")
    renameSync(tmp, LIVE)
    watch?.wrote()
  } catch {}
}

function soon() {
  if (timer) return
  timer = setTimeout(write, 200)
  timer.unref?.()
}

// the files are read from the moment the host loads this module
export function start(opts = {}) {
  options = { ...options, ...opts }
  // where each big session file was read to, so a new host (magpie's start
  // or update, a recycled host) reads on from there instead of from the
  // first byte; a page run on its own keeps no checkpoint
  const checkpoint = process.env.MAGPIE_AGENT_OFFICE_PAGE ? {} : { checkpoint: join(cacheDir(), "checkpoints.bin"), checkpointVersion: packageVersion }
  if (!scanner) scanner = createScanner({ days: 2, max: 40, ...checkpoint, ...(opts.scanner || {}) })
  if (!jumper && (opts.jumper || !process.env.MAGPIE_AGENT_OFFICE_PAGE)) {
    jumper = createJumper({ onUpdate: soon, ...(opts.jumper || {}) })
    void jumper.refreshState(Date.now(), options.preferredJumpHost || "herdr-app")
  }
  if (opts.jumpRequest) checkJumpOption(opts.jumpRequest)
  if (!ticking) {
    write()
    ticking = setInterval(write, EVERY)
    ticking.unref?.()
  }
  if (!peeking && watch) {
    peeking = setInterval(peek, PEEK)
    peeking.unref?.()
  }
}

export function jump(req) {
  return jumper ? jumper.jump(req) : Promise.resolve({ ok: false, steps: [] })
}

export function waitForJump() {
  return lastJumpPromise || Promise.resolve(null)
}

export function stop() {
  if (ticking) clearInterval(ticking)
  ticking = null
  if (peeking) clearInterval(peeking)
  peeking = null
}

export async function onRequest(body, ctx) {
  // keep the loaded options when a request carries none: text:false must
  // not turn back into text:true because a field was missing
  options = { ...options, ...(ctx.options || {}) }
  start()
  const t = track(options)
  const dropped = t.snapshot(0).dropped
  const key = t.request(body, ctx, Date.now())
  ctx.state.office = key
  if (key || t.snapshot(0).dropped !== dropped) soon()
  ctx.report?.("skipped")
  return undefined
}

export async function onResponse(reply, ctx) {
  if (!ctx.state?.office) return
  if (track(options).response(reply, ctx, Date.now(), ctx.success === true)) soon()
}

// a spec as magpie writes it, or a package name, or a path to this folder
function matchSpec(spec) {
  const raw = String(spec || "").trim()
  if (!raw) return false
  const pathLike = raw.startsWith("/") || raw.startsWith(".") || raw.startsWith("~") || raw.startsWith("file:")
  if (pathLike) {
    let p = raw.replace(/^file:\/\//, "").replace(/^file:/, "")
    if (p === "~" || p.startsWith("~/")) p = join(process.env.HOME || "", p === "~" ? "" : p.slice(2))
    try { return realpathSync(resolve(p)) === ownDir } catch { return false }
  }
  // an npm spec keeps a tag or version after its last @; a scheme's @ is
  // left alone
  let clean = raw.split("#")[0]
  if (!clean.includes("://")) {
    const at = clean.lastIndexOf("@")
    if (at > 0) clean = clean.slice(0, at)
  }
  const names = new Set([packageName, packageName.replace(/^@[^/]+\//, ""), "page-agent-office", "magpie-agent-office", "agent-office"].filter(Boolean))
  if (names.has(clean)) return true
  return names.has(clean.split(/[/:]/).filter(Boolean).pop() || "")
}

// plugins.json is read on every 1.5 s tick for a jump request; it is parsed
// again only when its stat moves. A file stamped within RACY_MS can be
// rewritten at the same size without its stamp moving, so it is read anyway.
const RACY_MS = 2500
let optionsRead = null // { file, sig, value }

function readOptions() {
  const cfg = process.env.XDG_CONFIG_HOME || join(process.env.HOME || "", ".config")
  // magpie starts the host in its config folder, which covers portable and
  // overridden installs; the XDG path stays as the fallback
  for (const file of [join(process.cwd(), "plugins.json"), join(cfg, "magpie", "plugins.json")]) {
    let st
    try { st = statSync(file) } catch { continue }
    const sig = [st.size, st.mtimeMs, st.ctimeMs, st.ino, st.dev].join("|")
    if (optionsRead?.file === file && optionsRead.sig === sig && Date.now() - Math.max(st.mtimeMs, st.ctimeMs) >= RACY_MS) return optionsRead.value
    let list
    try { list = JSON.parse(readFileSync(file, "utf8")) } catch { continue }
    const me = (list.plugins || []).find((p) => matchSpec(p?.spec))
    // the config this host runs with decides; a file without our entry is
    // not a reason to consult another magpie's
    const value = me ? { ...packageOptions, ...(me.options || {}) } : null
    optionsRead = { file, sig, value }
    return value
  }
  return null
}

function cacheDir() {
  const cache = process.env.XDG_CACHE_HOME || join(process.env.HOME || "", ".cache")
  return join(cache, "agent-office")
}

function jumpCacheFile() {
  return join(cacheDir(), "last-jump.json")
}

function readLastJumpAt() {
  try {
    const j = JSON.parse(readFileSync(jumpCacheFile(), "utf8"))
    const at = Number(j?.at)
    return Number.isFinite(at) && at > 0 ? at : 0
  } catch { return 0 }
}

function writeLastJumpAt(at) {
  try {
    const file = jumpCacheFile()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ at }) + "\n", { mode: 0o600 })
  } catch {}
}

function checkJumpOption(directReq) {
  if (!jumper) return
  const standalone = !!process.env.MAGPIE_AGENT_OFFICE_PAGE
  // Standalone CLI and tests set MAGPIE_AGENT_OFFICE_PAGE and pass jumpRequest
  // explicitly to start(); they must never read or act on magpie's plugins.json.
  if (standalone && !directReq) return
  const fresh = standalone ? null : readOptions()
  if (fresh && typeof fresh.preferredJumpHost === "string") options.preferredJumpHost = fresh.preferredJumpHost
  const req = directReq || fresh?.jumpRequest
  if (!req || typeof req !== "object") return
  const at = Number(req.at || 0)
  // magpie restarts the plugin host when options.set writes jumpRequest to
  // plugins.json. Keep the last handled timestamp in our own cache file (never
  // touching plugins.json) so the freshly started host acts on a ≤15s request
  // once and never replays it on later restarts. judgeJump keeps a time ahead
  // of the clock from blocking later requests (#583).
  const { fire, record } = judgeJump(at, lastJumpAt, Date.now())
  if (record) {
    lastJumpAt = at
    if (!standalone) writeLastJumpAt(at)
  }
  if (!fire) return
  lastJumpPromise = jumper.jump({
    key: String(req.key || ""),
    session: String(req.session || ""),
    preferredHostId: String(req.preferredHostId || options.preferredJumpHost || ""),
  })
}

// read what the plugin's options say about text, then start: a host that
// loads this module starts watching at once, before any request
const loaded = readOptions()
if (loaded) options = { text: false, ...loaded }
if (!process.env.MAGPIE_AGENT_OFFICE_PAGE) {
  lastJumpAt = readLastJumpAt()
  start()
}
