import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { startLogin } from "./login.mjs"
import { writeDefaultAgentFiles } from "./default-agent.mjs"
import { agyTooOld, MIN_AGY_VERSION } from "./agy-version.mjs"
import { liveText, liveToolCalls } from "./live.mjs"
import { startMcpServer } from "./mcp-http.mjs"
import { instructionsForTools, MCP_PREFIX, MCP_SERVER, normalizeTools } from "./tools.mjs"

// agy-tui: Antigravity's models through agy's own interactive mode. Each
// request starts the real `agy` TUI in a terminal magpie gives it (`magpie
// tui-helper`, internal/tuihelper), types the conversation into its prompt
// as a person would paste it, and reads the answer from the transcript agy
// writes. Nothing here speaks to Google: agy does, as it does for anyone
// at its prompt.
//
// Each account has a home of its own (accountsDir), where agy keeps its
// sign-in as a file (SSH_CONNECTION, as in the agy-cli plugin), so the
// user's own ~/.gemini, skills and MCP servers are never used. agy runs
// on its default agent (default-agent.mjs; a custom agent's session costs
// about four times the quota from agy 1.5.17, plugins#1684), with a tool
// gate that denies all of agy's built-in tools. When the request declares
// tools, the turn spins up an ephemeral Streamable HTTP MCP server
// (mcp-http.mjs) in an isolated per-turn home (turnHome), allows only that
// server's tools (`mcp_t_*`), and terminates the invocation via a workspace
// PostInvocation plugin (post-stop.mjs) so agy never makes a second model
// call. A request's images and videos are written to the turn's folder and
// their paths pasted into the prompt before its text, which agy attaches as
// it does a file dragged onto its terminal; a file agy can't attach (a PDF,
// audio) is refused, never dropped.

export const PROVIDER_ID = "agy-tui"
const PROVIDER_NAME = "Antigravity (agy TUI)"
const NPM = "@ai-sdk/openai-compatible"
const AGY_MANUAL = "https://antigravity.google/docs/cli"
const POST_STOP_PATH = fileURLToPath(new URL("./post-stop.mjs", import.meta.url))

// What agy 1.5's footer says: waiting for a message, and in a turn.
export const READY = "? for shortcuts"
export const BUSY = "esc to cancel"

// What agy asks the terminal before it draws, answered as xterm does.
export const REPLIES = [
  { ask: "\x1b[>c", answer: "\x1b[>1;10;0c" },
  { ask: "\x1b]11;?\x07", answer: "\x1b]11;rgb:0000/0000/0000\x1b\\" },
  { ask: "\x1b]10;?\x07", answer: "\x1b]10;rgb:ffff/ffff/ffff\x1b\\" },
]

const START_MS = 90_000
const SUBMIT_MS = 60_000
const PASTE_SETTLE_MS = 300
// how long agy may sit at its prompt after a turn before the transcript has
// its answer
const IDLE_MS = 5_000
// how often a running turn's reply is read from agy's store (live.mjs)
const LIVE_POLL_MS = 100

function attachTimeout() {
  const n = Number(process.env.AGY_TUI_ATTACH_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : 15_000
}

function turnTimeout() {
  const n = Number(process.env.AGY_TUI_TURN_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : 15 * 60_000
}

// ---- accounts

const HOME_ID = /^[a-z0-9]{8,32}$/

export function accountsDir(env = process.env) {
  const base = env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(os.homedir(), ".local", "state")
  return path.join(base, "magpie-agy-tui", "accounts")
}

export function homeOf(id, env = process.env) {
  return typeof id === "string" && HOME_ID.test(id) ? path.join(accountsDir(env), id) : null
}

export function homeOfAuth(auth) {
  return homeOf(auth?.metadata?.agyHome) ?? homeOf(String(auth?.key ?? "").replace(/^agy-tui:/, ""))
}

function newHome() {
  const id = randomBytes(8).toString("hex")
  const home = homeOf(id)
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  return { id, home }
}

export function tokenFile(home) {
  return path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token")
}

// agyEnv is what an agy for the account at home runs with: the host's
// environment, the account's HOME, and its sign-in kept in tokenFile, not
// the keyring every account would share.
export function agyEnv(home, parent = process.env, platform = process.platform) {
  const env = { ...parent, HOME: home, SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0", TERM: "xterm-256color" }
  if (platform === "win32") env.USERPROFILE = home
  if (!Object.keys(parent).some((k) => k.toUpperCase() === "AGY_CLI_DISABLE_AUTO_UPDATE")) env.AGY_CLI_DISABLE_AUTO_UPDATE = "true"
  return env
}

// agy's first-run screens are the account home's own business: they were
// passed once its sign-in took. `agy models`, run to list the models before
// any turn, writes the file with every step not done, so a file that is
// there is brought up too; its other keys are kept.
export function settleHome(home) {
  const file = path.join(home, ".gemini", "antigravity-cli", "cache", "onboarding.json")
  let state = {}
  try {
    const read = JSON.parse(fs.readFileSync(file, "utf8"))
    if (read && typeof read === "object" && !Array.isArray(read)) state = read
  } catch {}
  if (state.consumerOnboardingComplete === true && state.onboardingComplete === true) return
  state = { ...state, consumerOnboardingComplete: true, onboardingComplete: true }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

// ---- agy

export function findAgy(env = process.env, platform = process.platform) {
  const windows = platform === "win32"
  const paths = windows ? path.win32 : path.posix
  const home = os.homedir()
  const names = windows ? ["agy.exe"] : ["agy"]
  const candidates = env.AGY_PATH ? [env.AGY_PATH] : []
  for (const dir of (env.PATH || env.Path || "").split(windows ? ";" : ":")) {
    if (dir) candidates.push(...names.map((n) => paths.join(dir.replace(/^"|"$/g, ""), n)))
  }
  const dirs = windows
    ? [paths.join(env.LOCALAPPDATA || paths.join(home, "AppData", "Local"), "agy", "bin"), paths.join(home, ".local", "bin"), paths.join(home, ".gemini", "bin")]
    : [paths.join(home, ".local", "bin"), paths.join(home, ".gemini", "bin"), "/usr/local/bin", "/opt/homebrew/bin"]
  for (const dir of dirs) candidates.push(...names.map((n) => paths.join(dir, n)))
  // the copy the agy-cli plugin installed, when the machine has no other
  const data = windows ? (env.LOCALAPPDATA || paths.join(home, "AppData", "Local")) : (env.XDG_DATA_HOME || paths.join(home, ".local", "share"))
  candidates.push(paths.join(data, "magpie-agy-cli", names[0]))
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK)
      return c
    } catch {}
  }
  return null
}

function run(file, args, { env, timeout = 30_000 } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(file, args, { env, cwd: os.tmpdir(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    } catch (error) {
      resolve({ code: -1, stdout: "", stderr: error.message })
      return
    }
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => child.kill(), timeout)
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d))
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d))
    child.on("error", (error) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: stderr + error.message }) })
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
  })
}

const helps = new Map()
async function agyHelp(agy) {
  if (!helps.has(agy)) helps.set(agy, run(agy, ["--help"], { env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } }).then((r) => r.stdout + r.stderr))
  return helps.get(agy)
}

// parseModels reads `agy models`: one "<id>  <name>" a line.
export function parseModels(stdout) {
  const out = []
  for (const raw of String(stdout ?? "").split("\n")) {
    const m = /^(\S+)\s+(.+)$/.exec(raw.trim())
    if (m && /^[a-z0-9][\w.-]*$/i.test(m[1])) out.push({ id: m[1], name: m[2].trim() })
  }
  return out
}

// agyVersion is what `agy --version` says, read once for each agy binary (a
// new one at the same path is read again); null when agy doesn't say.
const versions = new Map()
export async function agyVersion(agy) {
  let key = agy
  try {
    const st = fs.statSync(agy)
    key = `${agy}\0${st.size}\0${st.mtimeMs}`
  } catch {}
  if (!versions.has(key)) {
    versions.set(key, run(agy, ["--version"], { env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } }).then((r) => {
      const v = r.code === 0 ? /\b\d+\.\d+\.\d+\b/.exec(r.stdout)?.[0] ?? null : null
      if (!v) versions.delete(key)
      return v
    }))
  }
  return versions.get(key)
}

// agyRefusal is why this agy can't run a turn, or null. The default agent's
// instructions and tool gate were checked on agy 1.5.19; an agy that can't
// say its version isn't taken for one that can.
export async function agyRefusal(agy) {
  const version = await agyVersion(agy)
  if (!version) return `agy didn't say its version (agy --version), so it can't be checked against ${MIN_AGY_VERSION}, the oldest this plugin runs on. Update agy (agy update).`
  return agyTooOld(version)
}

async function listModels(agy, home) {
  // the account's provider, not a modelProvider a settings file names
  const args = (await agyHelp(agy)).includes("--settings") ? ["--settings", '{"modelProvider":""}', "models"] : ["models"]
  const r = await run(agy, args, { env: agyEnv(home) })
  const models = r.code === 0 ? parseModels(r.stdout) : []
  if (!models.length) throw new Error(`agy lists no models for this account${lastLine(r.stderr || r.stdout) ? `: ${lastLine(r.stderr || r.stdout)}` : ""}`)
  return models
}

function lastLine(text) {
  return String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? ""
}

// ---- the conversation, as typed

// What agy attaches when its path is pasted into the prompt, as a file
// dragged onto the terminal is: the types agy 1.5.19's mimeTypeFromPath
// knows, by extension (clipboard.go), and the most ReadMediaFile reads of
// each, 50 MB of a video and 10 MB of anything else. Any other file's path
// (a PDF, audio, text or code, a HEIC) stays text in the prompt.
export const MEDIA_TYPES = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/bmp": "bmp", "image/tiff": "tiff", "image/svg+xml": "svg",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/x-msvideo": "avi",
}
const SAME_TYPE = { "image/jpg": "image/jpeg", "image/tif": "image/tiff", "video/avi": "video/x-msvideo", "video/msvideo": "video/x-msvideo", "video/mov": "video/quicktime" }
const MB = 1024 * 1024
const maxBytes = (type) => (type.startsWith("video/") ? 50 : 10) * MB
const kindOf = (type) => (type.startsWith("video/") ? "video" : "image")
const TAKES = "agy's prompt attaches images (PNG, JPEG, GIF, WebP, BMP, TIFF, SVG) and videos (MP4, MOV, WebM, AVI) only"
// where an image or a video sat in the conversation, in the text pasted
// with it
const mediaMark = (kind, n) => `[${kind === "video" ? "Video" : "Image"} ${n}]`
const MEDIA_MARK = /\[(?:Image|Video) \d+\]/g
// what magpie's gateway puts in a message for a file it can't send on
// Chat (internal/gateway attachmentText): a PDF, a sound, a document
const ATTACHMENT_NOTE = /\[attachment ([^\]\s:]+)(?::[^\]]*)?\]/

const refuse = (message) => Object.assign(new Error(message), { status: 400 })

// what a type is called in a refusal
function named(type) {
  const t = String(type ?? "").toLowerCase()
  if (!t) return "a file of no type"
  if (t === "application/pdf") return "a PDF"
  if (t.startsWith("audio/")) return `audio (${t})`
  if (t.startsWith("image/")) return `an image of type ${t}`
  if (t.startsWith("video/")) return `a video of type ${t}`
  return `a file of type ${t}`
}

// mediaOf is a data: URL's image or video, or a refusal: agy is given a
// file, so a link elsewhere would have to be fetched for it.
function mediaOf(url, mediaType) {
  const m = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s.exec(String(url ?? ""))
  if (!m) throw refuse(`agy-tui takes images and videos sent inline (a data: URL), not a link to one`)
  let type = (m[1].trim() || String(mediaType ?? "").trim()).toLowerCase()
  type = SAME_TYPE[type] ?? type
  if (!MEDIA_TYPES[type]) throw refuse(`${TAKES}; the message has ${named(type)}`)
  const base64 = /;base64$/i.test(m[2])
  let data
  try {
    data = base64 ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]), "utf8")
  } catch {
    throw refuse(`the message has ${kindOf(type) === "video" ? "a video" : "an image"} that can't be read`)
  }
  if (!data.length) throw refuse(`the message has an empty ${kindOf(type)}`)
  if (data.length > maxBytes(type)) throw refuse(`${kindOf(type) === "video" ? "a video" : "an image"} is ${Math.ceil(data.length / MB)} MB; agy attaches up to ${maxBytes(type) / MB} MB of one`)
  return { type, data }
}

// the type agy gives a file of this name, as mimeTypeFromPath does
function typeByName(name) {
  const ext = path.extname(String(name ?? "")).slice(1).toLowerCase()
  if (!ext) return undefined
  return { jpeg: "image/jpeg", tif: "image/tiff" }[ext] ?? Object.keys(MEDIA_TYPES).find((t) => MEDIA_TYPES[t] === ext)
}

// the data: URL of a file part, in each shape a Chat body has one: Chat's
// {file: {file_data}}, Responses' input_file, the AI SDK's {data, mediaType}
function fileOf(part) {
  const f = part.type === "input_file" ? part : part.file ?? part
  const type = String(f.mediaType ?? f.media_type ?? f.mime_type ?? typeByName(f.filename) ?? "").toLowerCase()
  const src = f.file_data ?? f.data ?? f.file_url ?? f.url
  if (typeof src !== "string" || !src) {
    throw refuse(`${TAKES}; the message has ${f.file_id ? "a file by its id" : named(type)}`)
  }
  if (src.startsWith("data:")) return mediaOf(src, type)
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(src)) {
    if (!MEDIA_TYPES[SAME_TYPE[type] ?? type]) throw refuse(`${TAKES}; the message has ${named(type)}`)
    return mediaOf(src)
  }
  return mediaOf(`data:${type};base64,${src}`)
}

// partsOf is a message's text, each image or video in it marked where it
// was and added to media.
function partsOf(content, media) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const out = []
  const add = (m) => {
    media.push(m)
    out.push(mediaMark(kindOf(m.type), media.filter((x) => kindOf(x.type) === kindOf(m.type)).length))
  }
  for (const part of content) {
    const type = part?.type
    if (type === "text" || type === "input_text") out.push(part.text ?? "")
    else if (type === "image_url" || type === "input_image") add(mediaOf(typeof part.image_url === "string" ? part.image_url : part.image_url?.url))
    else if (type === "video_url" || type === "input_video") add(mediaOf(typeof part.video_url === "string" ? part.video_url : part.video_url?.url))
    else if (type === "file" || type === "input_file") add(fileOf(part))
    else if (type === "input_audio" || type === "audio") throw refuse(`${TAKES}; the message has audio${part.input_audio?.format ? ` (${part.input_audio.format})` : ""}`)
    else if (type) throw refuse(`${TAKES}; the message has a ${type} part`)
  }
  return out.join("\n")
}

// turnOf is what goes into agy's prompt: the images and videos, attached in
// the order they came, and the text pasted after them, the last user
// message alone, or with the instructions and the conversation before it.
// Assistant tool_calls and tool results are serialized as text turns so
// multi-turn tool loops work across stateless agy sessions.
// A file magpie could only name in words (ATTACHMENT_NOTE) in the last
// user message is refused: the model would be told of a file it can't
// see. One in an earlier turn stays, as what was said then.
export function turnOf(messages) {
  if (!Array.isArray(messages) || !messages.length) throw refuse("no messages")
  const system = []
  const turns = []
  const media = []
  const toolNamesById = new Map()
  for (const m of messages) {
    if (m?.role === "system" || m?.role === "developer") {
      const text = partsOf(m?.content, media).trim()
      if (text) system.push(text)
    } else if (m?.role === "user") {
      const text = partsOf(m?.content, media).trim()
      if (text) turns.push({ role: "user", text })
    } else if (m?.role === "assistant") {
      const text = partsOf(m?.content, media).trim()
      const callLines = []
      if (Array.isArray(m?.tool_calls)) {
        for (const tc of m.tool_calls) {
          const name = tc?.function?.name ?? tc?.name ?? "unknown"
          const id = typeof tc?.id === "string" ? tc.id : ""
          if (id && name) toolNamesById.set(id, name)
          const rawArgs = tc?.function?.arguments ?? tc?.arguments ?? "{}"
          const args = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs)
          callLines.push(id ? `[Tool call ${name} (id=${id}): ${args}]` : `[Tool call ${name}: ${args}]`)
        }
      }
      const combined = [text, ...callLines].filter(Boolean).join("\n")
      if (combined) turns.push({ role: "assistant", text: combined })
    } else if (m?.role === "tool") {
      const content = partsOf(m?.content, media).trim()
      const id = typeof m?.tool_call_id === "string" ? m.tool_call_id : ""
      const name = (typeof m?.name === "string" && m.name) ? m.name : (id ? toolNamesById.get(id) ?? "" : "")
      const meta = [name, id ? `id=${id}` : ""].filter(Boolean).join(", ")
      const header = meta ? `Tool result (${meta})` : "Tool result"
      turns.push({ role: "tool", text: `${header}: ${content}` })
    }
  }
  const last = turns.at(-1)
  if (!last || (last.role !== "user" && last.role !== "tool")) {
    throw refuse("the last message must be from the user or a tool")
  }
  if (last.role === "user") {
    const note = ATTACHMENT_NOTE.exec(last.text)
    if (note) throw refuse(`${TAKES}; the message has ${named(note[1])}`)
  }
  if (!system.length && turns.length === 1 && turns[0].role === "user") return { prompt: turns[0].text, media }
  const parts = []
  if (system.length) parts.push(system.join("\n\n"))
  if (turns.length === 1 && turns[0].role === "user") {
    parts.push(turns[0].text)
  } else {
    parts.push(turns.map((t) => (
      t.role === "user" ? `User: ${t.text}`
        : t.role === "assistant" ? `Assistant: ${t.text}`
          : t.text
    )).join("\n\n"))
  }
  return { prompt: parts.join("\n\n"), media }
}

// promptOf is the text turnOf pastes.
export function promptOf(messages) {
  return turnOf(messages).prompt
}

// writeMedia writes a turn's images and videos into dir, named in order
// (image-1.png, video-1.mp4), and gives their paths.
export function writeMedia(dir, media) {
  if (!media.length) return []
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const count = { image: 0, video: 0 }
  return media.map((m) => {
    const kind = kindOf(m.type)
    const file = path.join(dir, `${kind}-${++count[kind]}.${MEDIA_TYPES[m.type]}`)
    fs.writeFileSync(file, m.data, { mode: 0o600 })
    return file
  })
}

// pastedPaths is the paste that attaches the files: one path a line, each
// quoted as a terminal quotes a dragged file's when it has a space.
export function pastedPaths(files, platform = process.platform) {
  return files.map((f) => {
    if (!/[\s'"\\]/.test(f) || (platform === "win32" && !/[\s'"]/.test(f))) return f
    return platform === "win32" ? `"${f}"` : `'${f.replace(/'/g, `'\\''`)}'`
  }).join("\n")
}

// attached is how many files agy's prompt shows attached ("📎 2 media
// attached"), 0 for none.
export function attached(screen) {
  const m = /📎\s*(\d+)\s+media attached/.exec(String(screen ?? ""))
  return m ? Number(m[1]) : 0
}

// ---- one turn in agy's TUI

const claimed = new Set()

// answerOf is the turn's answer in agy's transcript: a conversation agy
// started since `before`, whose user input is the prompt, and its last
// PLANNER_RESPONSE. The screen is not read for it: agy draws a refused
// call there too.
export function answerOf(brain, before, prompt, own = null) {
  // its own words, not an image's or a video's mark, which other turns have too
  const lines = prompt.split("\n").map((l) => l.trim())
  const snip = (lines.find((l) => l.replace(MEDIA_MARK, "").trim()) ?? lines.find(Boolean))?.slice(0, 60) ?? ""
  let ids = []
  try { ids = fs.readdirSync(brain) } catch {}
  for (const id of ids) {
    // another turn's, of the same words, running beside this one
    if (before.has(id) || (claimed.has(id) && id !== own)) continue
    const file = path.join(brain, id, ".system_generated", "logs", "transcript_full.jsonl")
    let text
    try { text = fs.readFileSync(file, "utf8") } catch { continue }
    let mine = false
    let answer = ""
    for (const line of text.split("\n")) {
      let row
      try { row = JSON.parse(line) } catch { continue }
      const type = row.type ?? row.Type
      const content = row.content ?? row.Content
      if (type === "PLANNER_RESPONSE") {
        if (mine && typeof content === "string" && content) answer = content
      } else if (!mine && snip && Object.values(row).some((v) => typeof v === "string" && v.includes(snip))) {
        mine = true
      }
    }
    if (mine) return { id, answer }
  }
  return null
}

// screenTail is what agy drew last, for an error: its warning when it
// shows one ("⚠ …" up to the next rule), else the last lines.
export function screenTail(screen, n = 8) {
  const lines = String(screen ?? "").split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() && !l.includes(READY))
  const warn = lines.findLastIndex((l) => l.trimStart().startsWith("⚠"))
  if (warn >= 0) {
    const out = []
    for (const l of lines.slice(warn)) {
      if (/^\s*─{3,}/.test(l)) break
      out.push(l.trim())
    }
    return out.join("\n")
  }
  return lines.slice(-n).join("\n")
}

class Failure extends Error {
  constructor(status, message, headers) {
    super(message)
    this.status = status
    this.headers = headers
  }
}

// ---- per-turn MCP isolation & PostInvocation stop plugin

export function postStopCommand(markerPath, { execPath = process.execPath, hook = POST_STOP_PATH, platform = process.platform, wrapper } = {}) {
  if (platform === "win32") {
    if (!wrapper || /["\x00-\x1f\x7f%!&<>()@^|\uD800-\uDFFF]/u.test(wrapper)) throw new Error("invalid Windows post-stop wrapper path")
    return `"${wrapper}"`
  }
  const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`
  return [execPath, hook, markerPath].map(quote).join(" ")
}

function windowsPostStop(markerPath, { execPath = process.execPath, hook = POST_STOP_PATH } = {}) {
  const env = {}
  const quote = (value, variable) => {
    if (/["\x00-\x1f\x7f\uD800-\uDFFF]/u.test(value)) throw new Error("invalid Windows post-stop argument")
    const argument = value.replace(/\\+$/, "$&$&")
    if (/[^\x20-\x7e]/.test(value)) {
      if (!variable) throw new Error("invalid Windows post-stop argument")
      env[variable] = argument
      return `"%${variable}%"`
    }
    return `"${argument.replace(/%/g, "%%")}"`
  }
  const args = [
    quote(execPath, "MAGPIE_AGY_STOP_RUNTIME"),
    quote(hook, "MAGPIE_AGY_STOP_HOOK"),
    quote(markerPath, "MAGPIE_AGY_STOP_MARKER"),
  ]
  return { content: `@echo off\r\nsetlocal DisableDelayedExpansion\r\n${args.join(" ")}\r\n`, env }
}

// writePostStopPlugin registers PostInvocation in a dedicated workspace plugin
// (.agents/plugins/magpie-stop/) so agy merges it with .agents/hooks.json
// without modifying default-agent.mjs or tool-gate.mjs.
export function writePostStopPlugin(ws, markerPath, options = {}) {
  const pluginDir = path.join(ws, ".agents", "plugins", "magpie-stop")
  fs.mkdirSync(pluginDir, { recursive: true, mode: 0o700 })
  const platform = options.platform ?? process.platform
  const wrapper = path.join(pluginDir, "post-stop.cmd")
  const command = postStopCommand(markerPath, { ...options, platform, wrapper })
  const batch = platform === "win32" ? windowsPostStop(markerPath, options) : null
  if (batch) fs.writeFileSync(wrapper, batch.content, { mode: 0o600 })
  fs.writeFileSync(path.join(pluginDir, "plugin.json"), JSON.stringify({ name: "magpie-stop" }, null, 2) + "\n", { mode: 0o600 })
  fs.writeFileSync(
    path.join(pluginDir, "hooks.json"),
    JSON.stringify({
      "magpie-stop": {
        PostInvocation: [{ type: "command", command, timeout: 10 }],
      },
    }, null, 2) + "\n",
    { mode: 0o600 },
  )
  return batch?.env
}

function prepareTurnHome(accountHome, ws, mcpUrl) {
  const turnHome = path.join(ws, "home")
  const srcToken = tokenFile(accountHome)
  const dstToken = tokenFile(turnHome)
  fs.mkdirSync(path.dirname(dstToken), { recursive: true, mode: 0o700 })
  const initialToken = fs.readFileSync(srcToken)
  fs.writeFileSync(dstToken, initialToken, { mode: 0o600 })
  const srcSettings = path.join(accountHome, ".gemini", "antigravity-cli", "settings.json")
  if (fs.existsSync(srcSettings)) {
    const dstSettings = path.join(turnHome, ".gemini", "antigravity-cli", "settings.json")
    fs.copyFileSync(srcSettings, dstSettings)
    try { fs.chmodSync(dstSettings, 0o600) } catch {}
  }
  settleHome(turnHome)
  const mcpConfig = path.join(turnHome, ".gemini", "config", "mcp_config.json")
  fs.mkdirSync(path.dirname(mcpConfig), { recursive: true, mode: 0o700 })
  fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { [MCP_SERVER]: { url: mcpUrl } } }, null, 2) + "\n", { mode: 0o600 })
  return { turnHome, initialToken }
}

function syncRefreshedToken(turnHome, accountHome, initialToken) {
  if (!turnHome || !initialToken) return
  try {
    const current = fs.readFileSync(tokenFile(turnHome))
    if (!current.length || current.equals(initialToken)) return
    const dst = tokenFile(accountHome)
    fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 })
    const tmp = `${dst}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
    fs.writeFileSync(tmp, current, { mode: 0o600 })
    fs.renameSync(tmp, dst)
  } catch {}
}

function buildToolCalls(captured, dbCalls, toolSpec) {
  if (!captured?.length) return []
  const remaining = Array.isArray(dbCalls)
    ? dbCalls.filter((c) => typeof c?.name === "string" && c.name.startsWith(MCP_PREFIX))
    : []
  const used = new Set()
  return captured.map((call) => {
    const prefixed = `${MCP_PREFIX}${call.name}`
    let matched = null
    for (let i = 0; i < remaining.length; i++) {
      if (used.has(i)) continue
      if (remaining[i].name === prefixed || remaining[i].name === call.name) {
        used.add(i)
        matched = remaining[i]
        break
      }
    }
    const id = matched?.id || `call_${randomBytes(12).toString("hex")}`
    const originalName = toolSpec?.resolveOriginalName ? toolSpec.resolveOriginalName(call.name) : call.name
    let args = call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
      ? call.arguments
      : {}
    // agy consumes its internal toolSummary instead of forwarding it to MCP;
    // when the caller's own schema declared properties.toolSummary (e.g. an
    // outer agy), restore it from the DB step args or fall back to the name.
    if (toolSpec?.wantsToolSummary?.has(originalName) && !Object.hasOwn(args, "toolSummary")) {
      let summary = ""
      if (typeof matched?.arguments === "string" && matched.arguments) {
        try {
          const parsed = JSON.parse(matched.arguments)
          if (typeof parsed?.toolSummary === "string" && parsed.toolSummary) summary = parsed.toolSummary
        } catch {}
      }
      args = { ...args, toolSummary: summary || (originalName === "run_command" ? "Run command" : originalName) }
    }
    return {
      id,
      type: "function",
      function: {
        name: originalName,
        arguments: JSON.stringify(args),
      },
    }
  })
}

// startTurn starts agy in its terminal and types the prompt; it resolves
// once agy has the message, with `answer`, a promise of `{ text, toolCalls }`.
export async function startTurn({ agy, home, model, prompt, media = [], toolSpec = null, signal, helper = process.env.MAGPIE_EXE }) {
  if (!helper) throw new Failure(501, "this magpie has no tui-helper: update magpie")
  const hasTools = Boolean(toolSpec?.tools?.length)
  if (!hasTools) settleHome(home)
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-")))
  // agy's default agent, never --agent: the instructions in AGENTS.md, agy's
  // bundled skills left out, and a PreToolUse hook that denies every built-in
  // tool call (allowing only `mcp_t_*` when caller tools are active).
  let hookEnv
  let stopHookEnv
  let files
  let mcpServer = null
  let activeHome = home
  let turnHome = null
  let initialToken = null
  try {
    if (hasTools) {
      const markerPath = path.join(ws, ".agents", "mcp-called")
      mcpServer = await startMcpServer({ tools: toolSpec.tools, markerPath })
      const prepared = prepareTurnHome(home, ws, mcpServer.url)
      turnHome = prepared.turnHome
      initialToken = prepared.initialToken
      activeHome = turnHome
      stopHookEnv = writePostStopPlugin(ws, markerPath)
    }
    hookEnv = await writeDefaultAgentFiles(ws, {
      instructions: instructionsForTools(toolSpec),
      allowed: hasTools ? [`${MCP_PREFIX}*`] : [],
      geminiDir: path.join(activeHome, ".gemini"),
    })
    // the images and videos, in the turn's folder: agy copies each one it
    // attaches into the conversation's own (forget removes it), and the
    // folder goes with the turn
    files = writeMedia(path.join(ws, "attachments"), media)
  } catch (error) {
    await mcpServer?.close()
    fs.rmSync(ws, { recursive: true, force: true })
    throw new Failure(500, `agy-tui couldn't ready the turn's folder: ${error.message}`)
  }
  const brain = path.join(activeHome, ".gemini", "antigravity-cli", "brain")
  let before
  try { before = new Set(fs.readdirSync(brain)) } catch { before = new Set() }

  // the folder is trusted for this session only (never saved); when tools
  // are active, auto-approve only our ephemeral MCP server (`mcp(t/*)`).
  const settings = hasTools
    ? { trustedWorkspaces: [ws], permissions: { allow: [`mcp(${MCP_SERVER}/*)`] } }
    : { trustedWorkspaces: [ws] }
  const args = ["--settings", JSON.stringify(settings)]
  // agy's own default customizations stay out, as the old agent's
  // inheritCustomizations: false kept them
  if ((await agyHelp(agy)).includes("--include-default-customizations")) args.push("--include-default-customizations=false")
  if (model) args.push("--model", model)
  const child = spawn(helper, ["tui-helper"], { env: { ...agyEnv(activeHome), ...hookEnv, ...stopHookEnv }, cwd: ws, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
  let screen = ""
  let ended = null
  let errorLine = ""
  let stderr = ""
  const waiters = new Set()
  const poke = () => { for (const w of waiters) w() }
  let buf = ""
  child.stdout.setEncoding("utf8").on("data", (d) => {
    buf += d
    let i
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      let o
      try { o = JSON.parse(line) } catch { continue }
      if (typeof o.screen === "string") screen = o.screen
      if (o.error) errorLine = o.error
      if (o.exit) ended = o.exit
    }
    poke()
  })
  child.stderr.setEncoding("utf8").on("data", (d) => { stderr = (stderr + d).slice(-4000) })
  child.stdin.on("error", () => {})
  const closed = new Promise((resolve) => child.on("close", () => { ended ??= { code: -1, error: errorLine || lastLine(stderr) || "the terminal ended" }; poke(); resolve() }))
  child.on("error", (e) => { errorLine = e.message })
  const send = (v) => { try { child.stdin.write(JSON.stringify(v) + "\n") } catch {} }
  let cleanupPromise = null
  const onAbort = () => { cleanup() }
  const cleanup = () => {
    if (cleanupPromise) return cleanupPromise
    cleanupPromise = (async () => {
      signal?.removeEventListener?.("abort", onAbort)
      send({ stop: true })
      try { child.stdin.end() } catch {}
      const late = setTimeout(() => { try { child.kill("SIGKILL") } catch {} }, 5000)
      await closed
      clearTimeout(late)
      await mcpServer?.close()
      syncRefreshedToken(turnHome, home, initialToken)
      if (process.env.AGY_TUI_KEEP) return
      fs.rmSync(ws, { recursive: true, force: true })
    })()
    return cleanupPromise
  }
  signal?.addEventListener?.("abort", onAbort, { once: true })

  const waitFor = (what, ok, ms) => new Promise((resolve, reject) => {
    const check = () => {
      if (ok()) return done(resolve)
      if (signal?.aborted) return done(() => reject(new Failure(499, "the request was cancelled")))
      if (ended) return done(() => reject(new Failure(502, `agy ended ${what}: ${errorLine || ended.error || `exit ${ended.code}`}${screenTail(screen) ? `\n${screenTail(screen)}` : ""}`)))
    }
    const timer = setTimeout(() => done(() => reject(new Failure(504, `agy: no ${what} in ${Math.round(ms / 1000)}s${screenTail(screen) ? `:\n${screenTail(screen)}` : ""}`))), ms)
    const tick = setInterval(check, 250)
    const done = (f) => { clearTimeout(timer); clearInterval(tick); waiters.delete(check); f() }
    waiters.add(check)
    check()
  })
  const ready = () => screen.includes(READY) && !screen.includes(BUSY)

  try {
    send({ start: { path: agy, args, dir: ws, replies: REPLIES } })
    await waitFor("prompt", ready, START_MS)
    if (files.length) {
      // pasted alone, the paths are attached, as files dragged onto the
      // terminal are; the turn waits until agy shows every one attached,
      // so a path agy took for text is never sent as the message
      send({ write: `\x1b[200~${pastedPaths(files)}\x1b[201~` })
      try {
        await waitFor("attachment", () => attached(screen) >= files.length, attachTimeout())
      } catch (error) {
        if (error.status !== 504) throw error
        throw new Failure(502, `agy didn't attach the ${files.length === 1 ? kindOf(media[0].type) : `${files.length} files`} (it shows ${attached(screen)})${screenTail(screen) ? `:\n${screenTail(screen)}` : ""}`)
      }
    }
    send({ write: `\x1b[200~${prompt}\x1b[201~` })
    await new Promise((r) => setTimeout(r, PASTE_SETTLE_MS))
    send({ write: "\r" })
    // agy has the message once it is in a turn, or its transcript has it
    // (a turn that failed at once may never draw "esc to cancel")
    await waitFor("turn", () => screen.includes(BUSY) || Boolean(answerOf(brain, before, prompt)) || Boolean(mcpServer?.calls.length), SUBMIT_MS)
  } catch (error) {
    await cleanup()
    throw error
  }

  // what the model has said so far, from agy's conversation store
  // (live.mjs), for a stream to send as it comes
  const live = { text: "", listeners: new Set() }
  const publish = (text) => {
    if (typeof text !== "string" || text.length <= live.text.length) return
    live.text = text
    for (const fn of live.listeners) fn(text)
  }
  const answer = (async () => {
    let found = null
    let polled = 0
    const look = () => {
      found = answerOf(brain, before, prompt, found?.id)
      if (found?.id) claimed.add(found.id)
    }
    try {
      // back at its prompt with nothing in the transcript for a while:
      // the turn failed, and what agy drew says why (a quota, a refusal)
      let idleSince = 0
      await waitFor("answer", () => {
        if (!ready()) {
          idleSince = 0
          if (Date.now() - polled >= LIVE_POLL_MS) {
            polled = Date.now()
            if (!found?.id) look()
            if (found?.id) publish(liveText(activeHome, found.id))
          }
          return false
        }
        look()
        if (found?.answer) return true
        if (mcpServer?.calls.length && found?.id) return true
        idleSince ||= Date.now()
        return Date.now() - idleSince > IDLE_MS
      }, turnTimeout())
      // the whole of it, read before the conversation goes
      if (found?.id) publish(liveText(activeHome, found.id))
      const text = found?.answer || live.text || ""
      const dbCalls = found?.id ? liveToolCalls(activeHome, found.id) : null
      const toolCalls = buildToolCalls(mcpServer?.calls, dbCalls, toolSpec)
      if (!text && !toolCalls.length) throw new Failure(502, `agy answered nothing${screenTail(screen) ? `:\n${screenTail(screen)}` : ""}`)
      return { text, toolCalls }
    } finally {
      await cleanup()
      forget(brain, found?.id)
    }
  })()
  return { answer, live }
}

// forget removes the conversation agy kept for a turn from the account's
// home: each request is a conversation of its own.
function forget(brain, id) {
  if (!id) return
  claimed.delete(id)
  if (process.env.AGY_TUI_KEEP) return
  fs.rmSync(path.join(brain, id), { recursive: true, force: true })
  const conv = path.join(path.dirname(brain), "conversations")
  try {
    for (const name of fs.readdirSync(conv)) if (name.startsWith(id)) fs.rmSync(path.join(conv, name), { recursive: true, force: true })
  } catch {}
}

// ---- OpenAI chat completions

function jsonError(status, message, headers = {}) {
  return new Response(JSON.stringify({ error: { message, type: "agy_tui_error" } }), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  })
}

function completion(id, model, result) {
  const text = typeof result === "string" ? result : (result?.text ?? "")
  const toolCalls = typeof result === "string" ? [] : (result?.toolCalls ?? [])
  const hasCalls = toolCalls.length > 0
  return {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: hasCalls
        ? { role: "assistant", content: text || null, tool_calls: toolCalls }
        : { role: "assistant", content: text },
      finish_reason: hasCalls ? "tool_calls" : "stop",
    }],
  }
}

// streamOf sends the reply as agy's model writes it (turn.live), each
// piece once; at the end, what the store has whole, or, with nothing read
// from it, the transcript's answer, followed by any captured tool_calls.
export function streamOf(id, model, turn) {
  const { answer, live } = turn
  const enc = new TextEncoder()
  const created = Math.floor(Date.now() / 1000)
  const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  let keep
  let listen
  let quiet = 0
  const stop = () => {
    clearInterval(keep)
    if (listen) live?.listeners.delete(listen)
  }
  return new ReadableStream({
    async start(c) {
      let sent = ""
      // only what continues what was sent: agy writing a reply over is
      // left to the end
      const send = (text) => {
        if (typeof text !== "string" || text.length <= sent.length || !text.startsWith(sent)) return
        try { c.enqueue(enc.encode(chunk({ content: text.slice(sent.length) }))) } catch { return }
        sent = text
        quiet = Date.now()
      }
      c.enqueue(enc.encode(chunk({ role: "assistant", content: "" })))
      quiet = Date.now()
      if (live) {
        listen = send
        live.listeners.add(listen)
        send(live.text)
      }
      // the turn may take minutes before its first word: a comment now
      // and then keeps the connection from looking dead
      keep = setInterval(() => {
        if (Date.now() - quiet < 15_000) return
        try { c.enqueue(enc.encode(": working\n\n")) } catch {}
        quiet = Date.now()
      }, 5_000)
      try {
        const result = await answer
        stop()
        const text = typeof result === "string" ? result : (result?.text ?? "")
        const toolCalls = typeof result === "string" ? [] : (result?.toolCalls ?? [])
        const finalText = live?.text || text
        if (finalText) send(finalText)
        if (toolCalls.length) {
          for (let i = 0; i < toolCalls.length; i++) {
            const tc = toolCalls[i]
            c.enqueue(enc.encode(chunk({
              tool_calls: [{
                index: i,
                id: tc.id,
                type: "function",
                function: {
                  name: tc.function.name,
                  arguments: tc.function.arguments,
                },
              }],
            })))
          }
          c.enqueue(enc.encode(chunk({}, "tool_calls")))
        } else {
          c.enqueue(enc.encode(chunk({}, "stop")))
        }
      } catch (error) {
        c.enqueue(enc.encode(`data: ${JSON.stringify({ error: { message: error.message, type: "agy_tui_error" } })}\n\n`))
      } finally {
        stop()
      }
      c.enqueue(enc.encode("data: [DONE]\n\n"))
      c.close()
    },
    cancel() { stop() },
  })
}

export async function handle(home, input, init = {}) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url || ""
  if (!/\/chat\/completions(?:$|[?#])/.test(url)) return jsonError(404, `agy-tui serves chat completions, not ${url}`)
  let body
  try {
    const raw = init.body != null ? (typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body)) : await input.text()
    body = JSON.parse(raw)
  } catch {
    return jsonError(400, "the request is not JSON")
  }
  if (!home) return jsonError(401, "agy-tui: no account; sign in again", { "X-Magpie-Sign-In": "expired" })
  if (!fs.existsSync(tokenFile(home))) return jsonError(401, "agy-tui: the account's agy is signed out; sign in again", { "X-Magpie-Sign-In": "expired" })
  const agy = findAgy()
  if (!agy) return jsonError(503, `agy CLI not found on this machine: ${AGY_MANUAL}`)
  const refusal = await agyRefusal(agy)
  if (refusal) return jsonError(503, refusal)
  const signal = init.signal ?? input?.signal
  const id = `chatcmpl-${randomBytes(12).toString("hex")}`
  const model = String(body.model ?? "")
  let turn
  try {
    const { prompt, media } = turnOf(body.messages)
    const toolSpec = normalizeTools(body)
    // agy attaches a video for any model, but only Gemini's see one
    if (media.some((m) => kindOf(m.type) === "video") && !/^gemini-/.test(model)) throw refuse(`${model || "this model"} takes no video; a Gemini model does`)
    turn = await startTurn({ agy, home, model, prompt, media, toolSpec, signal })
  } catch (error) {
    return jsonError(error.status ?? 502, error.message, error.headers)
  }
  if (body.stream) {
    return new Response(streamOf(id, model, turn), { status: 200, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } })
  }
  try {
    return new Response(JSON.stringify(completion(id, model, await turn.answer)), { status: 200, headers: { "Content-Type": "application/json" } })
  } catch (error) {
    return jsonError(error.status ?? 502, error.message)
  }
}

// ---- the plugin

export function modelEntry(m) {
  return {
    id: m.id,
    name: m.name,
    npm: NPM,
    api: { id: m.id, url: "agy-tui://local", npm: NPM },
    limit: { context: 1_000_000, output: 65_536 },
    // Gemini's and Claude's see the images agy attaches, as agy-cli says,
    // and Gemini's the videos too
    ...(/^(?:gemini-|claude-)/.test(m.id) ? { capabilities: { attachment: true, input: { text: true, image: true, video: m.id.startsWith("gemini-"), audio: false, pdf: false }, output: { text: true } } } : {}),
  }
}

function signIn(agy) {
  let account
  try {
    account = newHome()
  } catch (error) {
    return { type: "failed", error: `couldn't make a folder for the account: ${error.message}` }
  }
  const fail = (error) => {
    fs.rmSync(account.home, { recursive: true, force: true })
    return { type: "failed", error }
  }
  return startLogin(agy, agyEnv(account.home)).then((login) => {
    if (login.error) return fail(login.error)
    return {
      url: login.url,
      instructions: "",
      method: "code",
      callback: async (code, opts = {}) => {
        const done = await login.finish(code, { signal: opts.signal })
        if (done.error) return fail(done.error)
        try {
          await listModels(agy, account.home)
        } catch (error) {
          return fail(`agy signed in, but ${error.message}`)
        }
        return { type: "success", key: `agy-tui:${account.id}`, metadata: { agyHome: account.id } }
      },
    }
  })
}

export const AgyTuiPlugin = async () => ({
  auth: {
    provider: PROVIDER_ID,
    methods: [
      {
        // agy's own Google sign-in (`agy acp --login`), in the account's
        // home: magpie opens its link and takes the code the page shows
        type: "oauth",
        label: "Sign in with Google",
        labels: { zh: "使用 Google 登录", "zh-TW": "使用 Google 登入", ja: "Google でサインイン" },
        authorize: async () => {
          const agy = findAgy()
          if (!agy) return { type: "failed", error: `agy CLI not found. Install Antigravity CLI: ${AGY_MANUAL}` }
          return signIn(agy)
        },
      },
    ],
    loader: async (getAuth) => {
      const auth = typeof getAuth === "function" ? await getAuth() : getAuth
      const home = homeOfAuth(auth)
      return {
        baseURL: "agy-tui://local",
        apiKey: "agy-tui",
        fetch: (input, init) => handle(home, input, init),
      }
    },
  },
  config: async (cfg) => {
    cfg.provider ??= {}
    const was = cfg.provider[PROVIDER_ID] ?? {}
    cfg.provider[PROVIDER_ID] = { npm: NPM, ...was, name: was.name || PROVIDER_NAME }
  },
  provider: {
    id: PROVIDER_ID,
    npm: NPM,
    models: async (_given, ctx) => {
      const home = homeOfAuth(ctx?.auth)
      const agy = findAgy()
      if (!home || !agy) return {}
      const out = {}
      for (const m of await listModels(agy, home)) out[m.id] = modelEntry(m)
      return out
    },
  },
})

export default { id: PROVIDER_ID, server: AgyTuiPlugin }
