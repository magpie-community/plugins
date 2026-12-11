import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { agent } from "./zycode.agent.js"

export const KEY_ENV = "MAGPIE_ZYCODE_API_KEY"
export const URL_ENV = "MAGPIE_ZYCODE_BASE_URL"
export const MODEL_ENV = agent.model
const MANAGED = ["provider", "id", "base_url", "api_key_env"]
// a refusal says why; any other error is logged without its text
const refuse = (why) => Object.assign(new Error(why), { refusal: true })

// magpie writes the three values to a file of this plugin's own
// (agent.config), outside zycode's home: the home can be ~/.zycode or
// ~/.pi-python, and making either folder would change which one zycode
// uses. `user` is the user's home folder, `env` the variables zycode's
// home rule reads.
export function pathsFor(user = os.homedir(), env = process.env) {
  const control = expandHome(agent.config, user)
  if (!path.isAbsolute(control)) throw new Error("agent.config must be an absolute or ~/ path")
  return { control, state: path.join(path.dirname(control), "state.json"), user, env }
}

// --- zycode's home -------------------------------------------------------
// zycode 1.3.0 finds its home with one rule (pi_agent_core/home.py, and
// tests/conformance/home-dir-vectors.json in zycode's repository):
// $ZYCODE_HOME, else $PI_HOME (trimmed, an empty value is ignored, a
// leading ~ is expanded); else ~/.zycode if it is there, else ~/.pi-python
// if it is there, else ~/.zycode.

export const ZYCODE_DIR = ".zycode"
export const LEGACY_DIR = ".pi-python"
const LEGACY_STATE = ".magpie-zycode.json" // where 0.1.0 kept its state, in the home

function expandHome(value, user) {
  if (value === "~") return user
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    const parts = value.slice(2).split(/[/\\]+/).filter(Boolean)
    return parts.length ? path.join(user, ...parts) : user
  }
  return value
}

export function zycodeHome(user = os.homedir(), env = process.env, exists = fs.existsSync) {
  for (const name of ["ZYCODE_HOME", "PI_HOME"]) {
    const raw = typeof env[name] === "string" ? env[name].trim() : ""
    if (!raw) continue
    const home = expandHome(raw, user)
    // zycode reads a relative one against its own working folder, which this
    // process does not know
    if (!path.isAbsolute(home)) throw refuse(`${name} is not an absolute path`)
    return { path: home, source: name }
  }
  const zycode = path.join(user, ZYCODE_DIR)
  const legacy = path.join(user, LEGACY_DIR)
  if (exists(zycode)) return { path: zycode, source: "default_zycode" }
  if (exists(legacy)) return { path: legacy, source: "legacy_pi_python" }
  return { path: zycode, source: "default_zycode" }
}

const isDir = (dir) => {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

// --- what magpie wrote ---------------------------------------------------

// One KEY=value line as zycode reads local.env: `export ` is dropped, the
// first line of a key counts, one pair of quotes is dropped.
function envLine(raw) {
  let line = raw.trim()
  if (!line || line.startsWith("#")) return null
  if (line.startsWith("export ")) line = line.slice(7).trim()
  const eq = line.indexOf("=")
  if (eq < 0) return null
  const name = line.slice(0, eq).trim()
  if (!name) return null
  let value = line.slice(eq + 1).trim()
  if (value.length >= 2 && value[0] === value.at(-1) && `"'`.includes(value[0])) value = value.slice(1, -1)
  return { name, value }
}

// What the control file says magpie wants. null while magpie is not
// connected (any of the three values missing).
export function wanted(envText) {
  const found = {}
  for (const raw of (envText ?? "").split(/\r?\n/)) {
    const kv = envLine(raw)
    if (!kv || ![MODEL_ENV, KEY_ENV, URL_ENV].includes(kv.name) || kv.name in found) continue
    found[kv.name] = kv.value
  }
  if (!found[MODEL_ENV] || !found[KEY_ENV] || !found[URL_ENV]) return null
  const model = found[MODEL_ENV]
  if (model.length > 200 || /[\u0000-\u001f\u007f]/.test(model)) throw refuse("Unusable model id from magpie")
  // the key goes into local.env as a bare value: printable, no space, no quote
  const key = found[KEY_ENV]
  if (key.length > 500 || !/^[\x21-\x7e]+$/.test(key) || /["'#]/.test(key)) throw refuse("Unusable gateway key from magpie")
  let url
  try { url = new URL(found[URL_ENV]) } catch { throw refuse("Unusable gateway URL from magpie") }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw refuse("Unusable gateway URL from magpie")
  return { model, url: found[URL_ENV], key }
}

// --- the key line of local.env ------------------------------------------
// zycode reads the key that [model] names (api_key_env) from local.env in
// its home. The bridge sets the first MAGPIE_ZYCODE_API_KEY line there, and
// keeps only that line (as it was, or that there was none) to put it back:
// local.env holds the user's other keys, which are not copied anywhere.

const lineOf = (text, name) => {
  const lines = (text ?? "").split(/(?<=\n)/)
  const i = lines.findIndex((l) => envLine(l)?.name === name)
  return { lines, i }
}
const bare = (line) => line.replace(/\r?\n$/, "")

export function applyKey(text, key) {
  const src = text ?? ""
  const eol = src.includes("\r\n") ? "\r\n" : "\n"
  const mine = `${KEY_ENV}=${key}`
  const { lines, i } = lineOf(src, KEY_ENV)
  if (i >= 0) {
    if (bare(lines[i]) === mine) return { text: src, line: bare(lines[i]), tail: false }
    lines[i] = mine + (/\r?\n$/.exec(lines[i])?.[0] ?? "")
    return { text: lines.join(""), line: bare(src.split(/(?<=\n)/)[i]), tail: false }
  }
  const tail = src !== "" && !src.endsWith("\n")
  return { text: src + (tail ? eol : "") + mine + eol, line: null, tail }
}

// Puts back the key line of text that holds the bridge's line: `env` is
// { line, wrote, created, tail } from the state. Text whose key line is
// not the bridge's any more is left as it is.
export function revertKey(text, env) {
  if (text === null) return null
  const { lines, i } = lineOf(text, KEY_ENV)
  if (i < 0 || bare(lines[i]) !== env.wrote) return text
  if (env.line !== null) {
    lines[i] = env.line + (/\r?\n$/.exec(lines[i])?.[0] ?? "")
  } else {
    lines.splice(i, 1)
    if (env.tail && i === lines.length && i > 0) lines[i - 1] = bare(lines[i - 1])
  }
  const out = lines.join("")
  return env.created && out.trim() === "" ? null : out
}

// --- the [model] table of agent.toml, edited as text -----------------------
// Only what is needed to find that one table: strings, comments and
// multi-line values are followed so that a "[model]" inside one is not
// taken for a header. Anything it cannot place safely is an error, and no
// file is written.

function scanLine(line, st) {
  let i = 0
  if (st.quote) {
    const close = st.quote
    let j = 0
    while (j < line.length && !line.startsWith(close, j)) j += close[0] === '"' && line[j] === "\\" ? 2 : 1
    if (j >= line.length) return
    i = j + 3
    st.quote = null
  }
  for (; i < line.length; i++) {
    const c = line[i]
    if (c === "#") return
    if (c === '"' || c === "'") {
      const triple = c.repeat(3)
      if (line.startsWith(triple, i)) {
        const end = line.indexOf(triple, i + 3)
        if (end < 0) { st.quote = triple; return }
        i = end + 2
        continue
      }
      for (i++; i < line.length && line[i] !== c; i++) if (c === '"' && line[i] === "\\") i++
      continue
    }
    if (c === "[" || c === "{") st.depth++
    else if (c === "]" || c === "}") st.depth = Math.max(0, st.depth - 1)
  }
}

const unquote = (s) => (/^(["']).*\1$/.test(s) ? s.slice(1, -1) : s)

function modelTable(text) {
  const lines = text.split(/(?<=\n)/)
  const st = { quote: null, depth: 0 }
  let owner = -1 // line of the open table's header, -1 before the first
  let header = -1
  let end = lines.length
  const keys = new Map()
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const atStart = !st.quote && st.depth === 0
    const t = line.trim()
    if (atStart && t.startsWith("[")) {
      const m = /^\[(\[)?\s*([^\]#]*?)\s*\]\]?\s*(#.*)?$/.exec(t)
      if (!m) throw refuse("A table header in agent.toml is not readable")
      const name = m[2].split(".").map((s) => unquote(s.trim())).join(".")
      if (owner === header && header >= 0 && end === lines.length) end = i
      owner = i
      if (name === "model" || name.startsWith("model.")) {
        if (m[1] || name !== "model" || header >= 0) throw refuse("agent.toml has a [model] layout this plugin does not edit")
        header = i
      }
      continue
    }
    let entry
    if (atStart) {
      if (owner === -1 && /^\s*(["']?)model\1\s*[.=]/.test(line)) throw refuse("agent.toml sets model outside a [model] table")
      const k = /^\s*(?:"([^"]*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*=/.exec(line)
      if (k && header >= 0 && owner === header) {
        const name = k[1] ?? k[2] ?? k[3]
        if (keys.has(name)) throw refuse("agent.toml repeats a key of [model]")
        entry = { i, line, multi: false }
        keys.set(name, entry)
      }
    }
    scanLine(line, st)
    if (entry) entry.multi = st.quote !== null || st.depth > 0
  }
  if (st.quote || st.depth) throw refuse("agent.toml ends inside a value")
  return { lines, header, end, keys }
}

const valueOf = (line) => {
  const m = /^[^=]*=\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*(?:#.*)?\r?\n?$/.exec(line)
  if (!m) return undefined
  try { return m[1][0] === "'" ? m[1].slice(1, -1) : JSON.parse(m[1]) } catch { return undefined }
}

export function applyModel(text, { model, url }) {
  const src = text ?? ""
  const eol = src.includes("\r\n") ? "\r\n" : "\n"
  const values = { provider: "openai", id: model, base_url: url, api_key_env: KEY_ENV }
  const table = modelTable(src)
  const make = (k, indent = "", nl = eol) => `${indent}${k} = ${JSON.stringify(values[k])}${nl}`
  if (table.header < 0) {
    const gap = src.trim() === "" ? "" : (src.endsWith("\n") ? "" : eol) + eol
    return src + gap + `[model]${eol}` + MANAGED.map((k) => make(k)).join("")
  }
  const lines = [...table.lines]
  const added = []
  for (const k of MANAGED) {
    const e = table.keys.get(k)
    if (!e) { added.push(make(k)); continue }
    if (e.multi) throw refuse(`[model] ${k} spans several lines`)
    if (valueOf(e.line) === values[k]) continue
    lines[e.i] = make(k, /^\s*/.exec(e.line)[0], /\r?\n$/.exec(e.line)?.[0] ?? "")
  }
  if (added.length) {
    if (!lines[table.header].endsWith("\n")) lines[table.header] += eol
    lines.splice(table.header + 1, 0, ...added)
  }
  return lines.join("")
}

// Takes magpie's lines out of text that was edited after the bridge wrote
// it: a line is put back, or removed, only while it still reads as the
// bridge wrote it. What the user changed since stays.
function revert(current, state) {
  const was = modelTable(state.original ?? "")
  const wrote = modelTable(state.last)
  const now = modelTable(current)
  if (now.header < 0) return current
  const lines = [...now.lines]
  const drop = new Set()
  for (const k of MANAGED) {
    const mine = now.keys.get(k)
    if (!mine || mine.line !== wrote.keys.get(k)?.line) continue
    const old = was.keys.get(k)
    if (old) lines[mine.i] = old.line.endsWith("\n") || !mine.line.endsWith("\n") ? old.line : old.line + (/\r\n$/.test(mine.line) ? "\r\n" : "\n")
    else drop.add(mine.i)
  }
  let next = lines.filter((_, i) => !drop.has(i))
  if (was.header < 0) {
    const left = modelTable(next.join(""))
    const body = left.lines.slice(left.header + 1, left.end).some((l) => l.trim() !== "")
    if (!body) next = next.filter((_, i) => i !== left.header && !(i > left.header && i < left.end))
  }
  const out = next.join("")
  if (state.original !== null && out.trimEnd() === state.original.trimEnd()) return state.original
  return out
}

// --- files ---------------------------------------------------------------

function read(file) {
  try {
    const st = fs.lstatSync(file)
    if (!st.isFile()) throw refuse("The bridge edits only regular files")
    return fs.readFileSync(file, "utf8")
  } catch (e) {
    if (e.code === "ENOENT") return null
    throw e
  }
}

function write(file, text, mode = 0o600) {
  if (text === null) { fs.rmSync(file, { force: true }); return }
  let keep = mode
  try { keep = fs.statSync(file).mode & 0o777 } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = path.join(path.dirname(file), `.magpie-${randomUUID()}.tmp`)
  try {
    fs.writeFileSync(temp, text, { mode: keep, flag: "wx" })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

export const filesIn = (home) => ({ toml: path.join(home, "agent.toml"), env: path.join(home, "local.env") })

// agent.toml without the bridge's lines: `st` is { original, last }. null
// for a file the bridge made and nobody added to.
function tomlWithout(text, st) {
  if (text === null) return null
  const back = text === st.last ? st.original : revert(text, st)
  return back === null || (st.original === null && back.trim() === "") ? null : back
}

// Takes the bridge's lines out of the home the state names.
function undo(state) {
  if (!isDir(state.home)) return
  const f = filesIn(state.home)
  const toml = read(f.toml)
  const backToml = tomlWithout(toml, state.toml)
  if (backToml !== toml) write(f.toml, backToml)
  const env = read(f.env)
  const backEnv = revertKey(env, state.env)
  if (backEnv !== env) write(f.env, backEnv)
}

// 0.1.0 had magpie write its three lines to ~/.pi-python/local.env and kept
// its state in the home as .magpie-zycode.json (zycode migrate-home copies
// it to ~/.zycode). Where one is found: agent.toml is put back as 0.1.0
// would have done, the three lines go, and so does that state.
function legacyDirs(p) {
  const dirs = [path.join(p.user, LEGACY_DIR), path.join(p.user, ZYCODE_DIR)]
  try { dirs.push(zycodeHome(p.user, p.env).path) } catch {}
  return [...new Set(dirs)].filter((d) => fs.existsSync(path.join(d, LEGACY_STATE)))
}

function dropLegacy(p) {
  for (const dir of legacyDirs(p)) {
    const file = path.join(dir, LEGACY_STATE)
    const old = JSON.parse(read(file))
    const f = filesIn(dir)
    const toml = read(f.toml)
    const backToml = tomlWithout(toml, { original: old.original ?? null, last: old.last ?? "" })
    if (backToml !== toml) write(f.toml, backToml)
    const env = read(f.env)
    if (env !== null) {
      const kept = env.split(/(?<=\n)/).filter((l) => ![MODEL_ENV, KEY_ENV, URL_ENV].includes(envLine(l)?.name)).join("")
      if (kept !== env) write(f.env, kept.trim() === "" ? null : kept)
    }
    fs.rmSync(file, { force: true })
  }
}

function readState(p) {
  const raw = read(p.state)
  if (raw === null) return null
  const state = JSON.parse(raw)
  if (state?.version !== 2 || typeof state.home !== "string" || !state.toml || !state.env) throw refuse("The bridge's state file is not one it knows")
  return state
}

// One pass: make zycode's home say what magpie asks, or put it back.
export function sync(p = pathsFor()) {
  dropLegacy(p)
  const want = wanted(read(p.control))
  const state = readState(p)
  if (!want && !state) return "disconnected"
  if (!want) {
    undo(state)
    fs.rmSync(p.state, { force: true })
    return "disconnected"
  }
  const home = zycodeHome(p.user, p.env).path
  // making the folder would choose zycode's home for it (and a new
  // ~/.zycode would hide an existing ~/.pi-python): zycode makes it
  if (!isDir(home)) throw refuse(`zycode's folder ${home} is not there yet: start zycode once`)
  const f = filesIn(home)
  const toml = read(f.toml)
  const env = read(f.env)
  // the home moved (migrate-home, or ZYCODE_HOME / PI_HOME set): what it
  // holds may be a copy of what the bridge wrote in the old one
  const moved = state && state.home !== home ? state : null
  const original = state && !moved ? state.toml.original : moved ? tomlWithout(toml, moved.toml) : toml
  const nextToml = applyModel(toml, want)
  const baseEnv = state ? revertKey(env, state.env) : env
  const key = applyKey(baseEnv, want.key)
  const next = {
    version: 2,
    home,
    toml: { original, last: nextToml },
    env: { line: key.line, wrote: `${KEY_ENV}=${want.key}`, created: baseEnv === null || Boolean(state?.env.created), tail: key.tail },
  }
  if (moved) undo(moved)
  if (JSON.stringify(state) !== JSON.stringify(next)) write(p.state, JSON.stringify(next))
  if (nextToml !== toml) write(f.toml, nextToml)
  if (key.text !== env) write(f.env, key.text)
  return "connected"
}

// What a pass depends on. A pass runs again only when this changes, so an
// edit the user makes to agent.toml while connected is not fought over.
function signature(p) {
  const want = wanted(read(p.control))
  let home = null
  try { home = zycodeHome(p.user, p.env).path } catch {}
  return JSON.stringify({
    want,
    home,
    there: home !== null && isDir(home),
    legacy: legacyDirs(p),
    undo: want === null && read(p.state) !== null,
  })
}

export function startBridge(p = pathsFor(), { interval = 1000, onError = (e) => console.error(`zycode bridge paused, zycode's files left as they are${e.refusal ? `: ${e.message}` : ""}`) } = {}) {
  let last
  let lastError = ""
  const tick = () => {
    try {
      const sig = signature(p)
      if (sig === last) return
      sync(p)
      last = sig
      lastError = ""
    } catch (error) {
      last = undefined
      if (error.message !== lastError) onError(error)
      lastError = error.message
    }
  }
  tick()
  const timer = setInterval(tick, interval)
  timer.unref?.()
  return () => clearInterval(timer)
}
