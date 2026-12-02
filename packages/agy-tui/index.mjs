import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { startLogin } from "./login.mjs"
import { writeDefaultAgentFiles } from "./default-agent.mjs"
import { agyTooOld, MIN_AGY_VERSION } from "./agy-version.mjs"
import { liveReply, callsAfter, usageOf } from "./live.mjs"
import { mcpToolsOf } from "./tools.mjs"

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
// about four times the quota from agy 1.5.17, plugins#1684), told to answer
// in text, with a tool gate that turns every one of agy's tools down. The
// caller's tools (a request's `tools`) are given to agy through magpie's
// tool server (`magpie mcp-helper`, started by tui-helper): a call the
// model makes ends the response with that tool call, and agy waits, its
// turn parked, until the request with the call's result answers it and
// the reply goes on (startTurn, park). A
// request's images and videos are written to the turn's folder and their
// paths pasted into the prompt before its text, which agy attaches as it
// does a file dragged onto its terminal; a file agy can't attach (a PDF,
// audio) is refused, never dropped.

export const PROVIDER_ID = "agy-tui"
const PROVIDER_NAME = "Antigravity (agy TUI)"
const NPM = "@ai-sdk/openai-compatible"
// what the session's AGENTS.md says; its tool gate allows nothing
const INSTRUCTIONS = "Answer in text. Every tool is turned off in this session."
const AGY_MANUAL = "https://antigravity.google/docs/cli"
// with the caller's tools: agy's own stay off, and the caller's come as
// functions agy names mcp_magpie_<name> (its MCP server's name and the
// tool's), each the tool the conversation calls <name>
const MCP_SERVER = "magpie"
const MCP_FUNCTIONS = `mcp_${MCP_SERVER}_*`
const TOOL_INSTRUCTIONS = `agy's own tools are turned off in this session. The user's tools are given to you as ${MCP_FUNCTIONS.slice(0, -1)}<name>: each is the tool the conversation calls <name>, run on the user's computer. Call them when the task needs one.`

// What agy 1.5's footer says: waiting for a message, and in a turn.
// the turns whose agy is on its way out, after their client had the end
const going = new Set()
const leaving = (p) => {
  going.add(p)
  return p.finally(() => going.delete(p))
}

// settled is when every turn's agy has gone and its files with it, the
// spares' too
export async function settled() {
  await closeSpares()
  while (going.size) await Promise.allSettled([...going])
}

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
// how long agy waits for a call of the caller's tool, which the client
// runs: as long as a turn waits for its result (parkTimeout) and more
const MCP_CALL_SECONDS = 3600
// agy lists the tools as it starts, before its prompt shows
const LISTED_MS = 20_000
// how many turns may wait on a call's result at once
const MAX_PARKED = 8
// how long a response's end waits for agy to write its calls' token counts
const USAGE_POLL_MS = 100
const USAGE_TRIES = 15

// how long a turn waits for the request with a call's result
function parkTimeout() {
  const n = Number(process.env.AGY_TUI_PARK_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : 10 * 60_000
}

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

// agy keeps the first 192,000 bytes of a message and puts
// "<truncated N bytes>" for the rest, so the model would see the head of a
// long paste and never its end, the newest message. What turnOf pastes is
// held under INPUT_BUDGET, the margin for what agy adds around it.
export const INPUT_BUDGET = 180_000
// the context the models say they have: what fits in INPUT_BUDGET, with
// agy's own instructions (about 10k tokens) on top, so an agent compacts
// its conversation before agy would cut it. Gemini's own window is larger,
// but agy takes no more than this in a message.
export const CONTEXT = 64_000
const bytes = (s) => Buffer.byteLength(s)

// turnOf is what goes into agy's prompt: the images and videos, attached in
// the order they came, and the text pasted after them, the last user
// message alone, or with the instructions and the conversation before it.
// The conversation's tool calls and results are written in, as what was
// done: a turn that carries on after a call is typed in whole when no agy
// waits on that call any more (parked).
// Held to budget bytes: the last message whole, then the instructions,
// then the conversation from its newest turn back, as much as fits; the
// oldest turns that don't are left out, with a line in their place that
// says so, and their images with them. A last message over budget alone
// is refused.
// A file magpie could only name in words (ATTACHMENT_NOTE) in the last
// user message is refused: the model would be told of a file it can't
// see. One in an earlier turn stays, as what was said then.
export function turnOf(messages, budget = INPUT_BUDGET) {
  if (!Array.isArray(messages) || !messages.length) throw refuse("no messages")
  // read once to weigh the turns, then again with only the kept ones, so
  // the images are numbered as they are attached
  const read = (list, media) => {
    const system = []
    const turns = []
    for (const m of list) {
      if (m?.role === "system" || m?.role === "developer") {
        const text = partsOf(m?.content, media).trim()
        if (text) system.push(text)
      } else if (m?.role === "user" || m?.role === "assistant") {
        const said = [partsOf(m?.content, media).trim()]
        if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
          for (const c of m.tool_calls) said.push(`[called ${c?.function?.name ?? "a tool"} ${c?.function?.arguments || "{}"} as ${c?.id ?? "a call"}]`)
        }
        const text = said.filter(Boolean).join("\n")
        if (text) turns.push({ role: m.role, text, m })
      } else if (m?.role === "tool") {
        turns.push({ role: "tool", text: `[result of ${m.tool_call_id ?? "a call"}]\n${partsOf(m?.content, media).trim()}`, m })
      }
    }
    return { system, turns }
  }
  let { system, turns } = read(messages, [])
  if (!turns.length || turns.at(-1).role === "assistant") throw refuse("the last message is not the user's or a tool's result")
  const note = ATTACHMENT_NOTE.exec(turns.at(-1).text)
  if (note) throw refuse(`${TAKES}; the message has ${named(note[1])}`)
  const said = (t) => `${{ user: "User", assistant: "Assistant", tool: "Tool" }[t.role]}: ${t.text}`
  // a user's message with nothing before it goes as it was written
  const bare = turns.length === 1 && turns[0].role === "user"
  const lastText = bare ? turns[0].text : said(turns.at(-1))
  if (bytes(lastText) > budget) {
    throw refuse(`the last message is ${bytes(lastText)} bytes, more than agy takes in one message (${budget}): send less of it at once`)
  }
  // what is left once the last message and the parts' blank lines are in
  const earlier = turns.slice(0, -1)
  const LEFT_OUT = 120
  let room = budget - bytes(lastText) - 8
  let instructions = system.join("\n\n")
  const cutInstructions = bytes(instructions) > room - (earlier.length ? LEFT_OUT : 0)
  if (cutInstructions) {
    const cut = `\n\n[the rest of the instructions, ${bytes(instructions)} bytes in all, is left out: the conversation is longer than one message takes]`
    const keep = Math.max(0, room - (earlier.length ? LEFT_OUT : 0) - bytes(cut))
    instructions = Buffer.from(instructions).subarray(0, keep).toString().replace(/\uFFFD+$/, "") + cut
  }
  room -= bytes(instructions)
  // the earlier turns, newest first, while they fit with the line that
  // says what was left out
  let from = earlier.length
  for (let used = 0; from > 0; from--) {
    const n = bytes(said(earlier[from - 1])) + 2
    if (used + n > room - (from > 1 ? LEFT_OUT : 0)) break
    used += n
  }
  const kept = new Set([...earlier.slice(from), turns.at(-1)].map((t) => t.m))
  const media = []
  ;({ system, turns } = read(messages.filter((m) => m?.role === "system" || m?.role === "developer" || kept.has(m)), media))
  if (bare && !system.length) return { prompt: turns[0].text, media }
  const parts = []
  if (system.length) parts.push(cutInstructions ? instructions : system.join("\n\n"))
  const before = turns.slice(0, -1).map(said)
  if (from > 0) before.unshift(`[${from} earlier message${from === 1 ? " is" : "s are"} left out here: the conversation is longer than one message takes]`)
  if (before.length) parts.push(before.join("\n\n"))
  parts.push(bare ? turns[0].text : said(turns.at(-1)))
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

// sessionHome makes dir the HOME of one turn that has the caller's tools:
// the account's home linked in, entry by entry, but for .gemini/config,
// which is the turn's own, so the MCP server in its mcp_config.json (which
// agy reads again when the file changes) is this turn's alone while other
// turns of the account run beside it. agy's sign-in, conversations and
// caches stay the account's, through the links. On Windows a folder is a
// junction and a file a copy (a symbolic link to a file needs a privilege).
// The links are made before the turn's terminal starts, the tool server's
// config (mcp_config.json, from mcpConfig) once it is known.
export function sessionHome(home, dir, platform = process.platform) {
  const link = (from, to) => {
    if (fs.existsSync(to)) return
    let folder
    try { folder = fs.statSync(from).isDirectory() } catch { return }
    if (platform === "win32" && !folder) return fs.copyFileSync(from, to)
    fs.symlinkSync(from, to, folder ? "junction" : "file")
  }
  const each = (from, to, skip) => {
    let names = []
    try { names = fs.readdirSync(from) } catch {}
    for (const name of names) if (name !== skip) link(path.join(from, name), path.join(to, name))
  }
  fs.mkdirSync(path.join(dir, ".gemini", "config"), { recursive: true, mode: 0o700 })
  each(home, dir, ".gemini")
  each(path.join(home, ".gemini"), path.join(dir, ".gemini"), "config")
  each(path.join(home, ".gemini", "config"), path.join(dir, ".gemini", "config"), "mcp_config.json")
}

// mcpConfig is agy's mcp_config.json for the tool server magpie started
// (`mcp`, from tui-helper): every tool eager, so the model has it as a
// function from the first message (a lazy one would have to be looked up
// through agy's own tools, which are off), and a call may wait as long as
// the client takes to run it.
export function mcpConfig(mcp, tools) {
  return {
    mcpServers: {
      [MCP_SERVER]: {
        command: mcp.command,
        args: mcp.args,
        disabled: false,
        env: {},
        timeoutSeconds: MCP_CALL_SECONDS,
        tools: Object.fromEntries(tools.map((t) => [t.name, { eager: true }])),
      },
    },
  }
}

// startTurn starts agy in its terminal and types the prompt; it resolves
// once agy has the message, with the turn: `next()` is what it comes to
// next, a call of one of the caller's tools ({call}), the end ({text}) or
// a failure ({error}); `live` is the reply as agy's model writes it, and
// `sent` what of it the client has had. A call is answered with
// `reply(id, content)`, and the turn goes on to its next stop. With tools
// (MCP tools: name, description, inputSchema), agy is given them through
// magpie's tool server, in a HOME of the turn's own (sessionHome), and its
// own tools stay off.
export async function startTurn({ agy, home, model, prompt, media = [], tools = [], signal, helper = process.env.MAGPIE_EXE }) {
  const opts = { agy, home, model, tools, helper }
  const key = spareKey(opts)
  let turn = null
  const spare = await takeSpare(key)
  if (spare) {
    try {
      turn = await spare.begin({ prompt, media, signal })
    } catch (error) {
      // a spare that died while it waited is started again; the
      // request's own failures are its own
      if (!error.boot || signal?.aborted) throw error
    }
  }
  if (!turn) turn = await (await launch(opts)).begin({ prompt, media, signal })
  // agy has the message: the next request's agy starts now
  leaveSpare(key, opts)
  return turn
}

// ---- spares
//
// agy takes seconds to start: signed in with Google, it asks Cloud Code for
// the account, its plan and its models before it takes a message (a median
// of 3.8s a start on a real account, 11s at worst). So each turn leaves an
// agy started for the next request with the same account, model and tools,
// which only types its message into it. One waits per kind, for
// SPARE_IDLE_MS at most.
const SPARE_IDLE_MS = 10 * 60_000
const MAX_SPARES = 3
const spares = new Map()

function spareKey({ agy, home, model, tools, helper }) {
  return createHash("sha256").update(JSON.stringify([agy, home, model ?? "", tools, helper ?? ""])).digest("hex")
}

async function takeSpare(key) {
  const s = spares.get(key)
  if (!s) return null
  spares.delete(key)
  clearTimeout(s.timer)
  const a = await s.started.catch(() => null)
  if (a?.alive()) return a
  a?.close()
  return null
}

function dropSpare(key) {
  const s = spares.get(key)
  if (!s) return
  spares.delete(key)
  clearTimeout(s.timer)
  s.started.then((a) => a.close(), () => {})
}

function leaveSpare(key, opts) {
  if (process.env.AGY_TUI_SPARES === "0" || spares.has(key)) return
  while (spares.size >= MAX_SPARES) dropSpare(spares.keys().next().value)
  const started = launch(opts)
  started.catch(() => {})
  const timer = setTimeout(() => dropSpare(key), SPARE_IDLE_MS)
  timer.unref?.()
  spares.set(key, { started, timer })
}

// closeSpares ends every agy that waits for a request
export async function closeSpares() {
  const all = [...spares.values()]
  spares.clear()
  await Promise.all(all.map(async (s) => {
    clearTimeout(s.timer)
    const a = await s.started.catch(() => null)
    await a?.close()
  }))
}

// launch starts agy for a turn, in a folder of its own, and resolves at
// once: begin({ prompt, media, signal }) waits until it is at its prompt,
// types the request in and resolves with the turn
async function launch({ agy, home, model, tools = [], helper = process.env.MAGPIE_EXE }) {
  if (!helper) throw new Failure(501, "this magpie has no tui-helper: update magpie")
  settleHome(home)
  const withTools = tools.length > 0
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-")))
  // agy's default agent, never --agent: the instructions in AGENTS.md, agy's
  // bundled skills left out, and a PreToolUse hook that denies every call of
  // agy's own tools (what the old agent's `tools: []` did); with tools, the
  // caller's are let through
  let hookEnv
  let ownHome = null
  try {
    hookEnv = await writeDefaultAgentFiles(ws, {
      instructions: withTools ? TOOL_INSTRUCTIONS : INSTRUCTIONS,
      allowed: withTools ? [MCP_FUNCTIONS] : [],
      geminiDir: path.join(home, ".gemini"),
    })
    if (withTools) {
      ownHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-home-")))
      sessionHome(home, ownHome)
    }
  } catch (error) {
    fs.rmSync(ws, { recursive: true, force: true })
    if (ownHome) fs.rmSync(ownHome, { recursive: true, force: true })
    throw new Failure(500, `agy-tui couldn't ready the turn's folder: ${error.message}`)
  }
  const brain = path.join(home, ".gemini", "antigravity-cli", "brain")
  // the message, once a request gives it (begin)
  let prompt = ""
  let before
  try { before = new Set(fs.readdirSync(brain)) } catch { before = new Set() }

  // the folder is trusted for this session only (never saved); the
  // caller's tools run without agy asking at its prompt
  const settings = { trustedWorkspaces: [ws] }
  if (withTools) settings.permissions = { allow: [`mcp(${MCP_SERVER}/*)`] }
  const args = ["--settings", JSON.stringify(settings)]
  // agy's own default customizations stay out, as the old agent's
  // inheritCustomizations: false kept them
  if ((await agyHelp(agy)).includes("--include-default-customizations")) args.push("--include-default-customizations=false")
  if (model) args.push("--model", model)
  const child = spawn(helper, ["tui-helper"], { env: { ...agyEnv(ownHome ?? home), ...hookEnv }, cwd: ws, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
  let screen = ""
  let ended = null
  let errorLine = ""
  let stderr = ""
  let mcp = null
  let listed = false
  const waiters = new Set()
  const poke = () => { for (const w of waiters) w() }

  // the turn's stops, in order, for next()
  const stops = []
  let wake = null
  const stop = (s) => {
    stops.push(s)
    const w = wake
    wake = null
    w?.()
  }
  // the calls agy waits on, by id; one it stopped waiting for can't be
  // answered
  const pending = new Set()
  let found = null
  const look = () => {
    found = answerOf(brain, before, prompt, found?.id)
    if (found?.id) claimed.add(found.id)
  }
  // what the model has said so far, its text and its thinking, from agy's
  // conversation store (live.mjs), for a stream to send as it comes
  const live = { text: "", thinking: "", listeners: new Set() }
  const publish = (reply) => {
    let grew = false
    for (const k of ["text", "thinking"]) {
      const v = reply?.[k]
      if (typeof v === "string" && v.length > live[k].length) { live[k] = v; grew = true }
    }
    if (grew) for (const fn of live.listeners) fn()
  }
  // the tokens the model calls since the last response took, as an OpenAI
  // usage, read from agy's store as each response ends (null when it has
  // none): agy writes a call's counts as the call ends, so a moment is
  // given for them
  let usageAt = null
  const spent = async () => {
    for (let i = 0; i < USAGE_TRIES; i++) {
      if (!found?.id) look()
      const got = found?.id ? callsAfter(home, found.id, usageAt) : null
      if (!got) return null
      if (got.calls.length) {
        usageAt = got.cursor
        return usageOf(got.calls)
      }
      await new Promise((r) => setTimeout(r, USAGE_POLL_MS))
    }
    return null
  }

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
      if (o.mcp) mcp = o.mcp
      if (o.listed) listed = true
      if (o.call?.id) {
        // what the model wrote before the call goes first
        pending.add(o.call.id)
        if (!found?.id) look()
        if (found?.id) publish(liveReply(home, found.id))
        const call = o.call
        spent().then((usage) => stop({ call, usage }))
      }
      if (o.dropped) pending.delete(o.dropped)
    }
    poke()
  })
  child.stderr.setEncoding("utf8").on("data", (d) => { stderr = (stderr + d).slice(-4000) })
  child.stdin.on("error", () => {})
  const closed = new Promise((resolve) => child.on("close", () => { ended ??= { code: -1, error: errorLine || lastLine(stderr) || "the terminal ended" }; poke(); resolve() }))
  child.on("error", (e) => { errorLine = e.message })
  const send = (v) => { try { child.stdin.write(JSON.stringify(v) + "\n") } catch {} }
  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    send({ stop: true })
    try { child.stdin.end() } catch {}
    const late = setTimeout(() => { try { child.kill("SIGKILL") } catch {} }, 5000)
    await closed
    clearTimeout(late)
    // the links in it go, never what they point to
    if (ownHome) fs.rmSync(ownHome, { recursive: true, force: true })
    if (process.env.AGY_TUI_KEEP) return
    fs.rmSync(ws, { recursive: true, force: true })
  }
  // the request the turn answers now: its end, before the turn's, ends it
  let sig = null
  const onAbort = () => { cleanup() }
  const watch = (s) => {
    sig?.removeEventListener?.("abort", onAbort)
    sig = s ?? null
    sig?.addEventListener?.("abort", onAbort, { once: true })
    if (sig?.aborted) onAbort()
  }

  // waitFor resolves once ok() holds; ms is how long it may take, or a
  // function giving the time it must hold by
  const waitFor = (what, ok, ms) => new Promise((resolve, reject) => {
    const end = typeof ms === "function" ? ms : ((at) => () => at)(Date.now() + ms)
    const secs = Math.round((typeof ms === "function" ? turnTimeout() : ms) / 1000)
    const check = () => {
      if (ok()) return done(resolve)
      if (sig?.aborted) return done(() => reject(new Failure(499, "the request was cancelled")))
      if (ended) return done(() => reject(new Failure(502, `agy ended ${what}: ${errorLine || ended.error || `exit ${ended.code}`}${screenTail(screen) ? `\n${screenTail(screen)}` : ""}`)))
      if (Date.now() > end()) return done(() => reject(new Failure(504, `agy: no ${what} in ${secs}s${screenTail(screen) ? `:\n${screenTail(screen)}` : ""}`)))
    }
    const tick = setInterval(check, 250)
    const done = (f) => { clearInterval(tick); waiters.delete(check); f() }
    waiters.add(check)
    check()
  })
  const ready = () => screen.includes(READY) && !screen.includes(BUSY)

  // agy started, at its prompt, with the tools listed: what a request
  // waits on before its message is typed (begin)
  const booted = (async () => {
    try {
      if (withTools) {
        // the tool server first: agy reads its config as it starts
        send({ tools })
        try {
          await waitFor("tool server", () => mcp, START_MS)
        } catch (error) {
          if (error.status === 499) throw error
          throw new Failure(501, `this magpie's terminal can't give agy tools (${errorLine || error.message}): update magpie`)
        }
        fs.writeFileSync(path.join(ownHome, ".gemini", "config", "mcp_config.json"), JSON.stringify(mcpConfig(mcp, tools)), { mode: 0o600 })
      }
      send({ start: { path: agy, args, dir: ws, replies: REPLIES } })
      await waitFor("prompt", ready, START_MS)
      // a message sent before agy listed the tools may find none of them
      if (withTools) await waitFor("tools listed", () => listed, LISTED_MS)
    } catch (error) {
      await cleanup()
      throw error
    }
  })()
  // told to the request that begins, not before
  booted.catch(() => {})

  // begin types a request into this agy, its files and then its message,
  // and resolves with the turn once agy has it
  const begin = async (req) => {
    prompt = req.prompt
    const media = req.media ?? []
    watch(req.signal)
    try {
      await booted
    } catch (error) {
      error.boot = true
      throw error
    }
    try {
      let files
      try {
        // the images and videos, in the turn's folder: agy copies each one
        // it attaches into the conversation's own (forget removes it), and
        // the folder goes with the turn
        files = writeMedia(path.join(ws, "attachments"), media)
      } catch (error) {
        throw new Failure(500, `agy-tui couldn't ready the turn's folder: ${error.message}`)
      }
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
      await waitFor("turn", () => screen.includes(BUSY) || Boolean(answerOf(brain, before, prompt)), SUBMIT_MS)
    } catch (error) {
      await cleanup()
      throw error
    }

    const turn = {
      live,
      // the reply's text and thinking the client has had, in the responses
      // before this one
      sent: "",
      thought: "",
      ended: false,
      next: async () => {
        while (!stops.length) await new Promise((r) => { wake = r })
        return stops.shift()
      },
      // reply answers a call agy waits on; false when it waits no more
      reply: (id, content, isError = false) => {
        if (!pending.delete(id)) return false
        send({ result: { id, content, isError } })
        return true
      },
      watch,
      close: () => cleanup(),
    }

    ;(async () => {
      let last
      let polled = 0
      // a turn waiting on the client's tool has no clock: the time is the
      // client's (a parked turn has its own, parkTimeout)
      let until = Date.now() + turnTimeout()
      try {
        // back at its prompt with nothing in the transcript for a while:
        // the turn failed, and what agy drew says why (a quota, a refusal)
        let idleSince = 0
        await waitFor("answer", () => {
          if (pending.size) {
            until = Date.now() + turnTimeout()
            idleSince = 0
            return false
          }
          if (!ready()) {
            idleSince = 0
            if (Date.now() - polled >= LIVE_POLL_MS) {
              polled = Date.now()
              if (!found?.id) look()
              if (found?.id) publish(liveReply(home, found.id))
            }
            return false
          }
          look()
          if (found?.answer) return true
          idleSince ||= Date.now()
          return Date.now() - idleSince > IDLE_MS
        }, () => until)
        if (!found?.answer) throw new Failure(502, `agy answered nothing${screenTail(screen) ? `:\n${screenTail(screen)}` : ""}`)
        // the whole of it, read before the conversation goes
        publish(liveReply(home, found.id))
        last = { text: found.answer, usage: await spent() }
      } catch (error) {
        last = { error }
      } finally {
        // the end is told at once: agy's exit can wait on its own network
        // (a telemetry flush on the way out), and the client needn't. The
        // turn's files go after, once agy has.
        turn.ended = true
        watch(null)
        stop(last)
        await leaving(cleanup().then(() => forget(brain, found?.id)))
      }
    })()
    return turn
  }
  return { begin, alive: () => !ended && !cleaned, close: () => cleanup() }
}

// ---- turns waiting on the client's tool

// A turn that stopped at a call waits, its agy running, for the request
// that brings the call's result (by the call's id). One left waiting past
// parkTimeout, or pushed out by newer ones past MAX_PARKED, ends; its
// result, when it comes, starts a turn of its own, with the conversation
// typed in as text.
const parked = new Map()

function park(id, turn) {
  const timer = setTimeout(() => {
    if (parked.get(id)?.turn !== turn) return
    parked.delete(id)
    turn.close()
  }, parkTimeout())
  timer.unref?.()
  parked.set(id, { turn, timer })
  while (parked.size > MAX_PARKED) {
    const [oldest, p] = parked.entries().next().value
    parked.delete(oldest)
    clearTimeout(p.timer)
    p.turn.close()
  }
}

function unpark(id) {
  const p = typeof id === "string" ? parked.get(id) : null
  if (!p) return null
  parked.delete(id)
  clearTimeout(p.timer)
  return p.turn
}

// toolContent is a tool message's content as the tool server answers it: a
// string, or MCP content blocks (text, and an image given as data).
export function toolContent(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return content == null ? "" : JSON.stringify(content)
  const blocks = []
  for (const part of content) {
    if (part?.type === "text" || part?.type === "input_text") blocks.push({ type: "text", text: part.text ?? "" })
    else if (part?.type === "image_url" || part?.type === "input_image") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url
      const m = /^data:([^;,]+);base64,(.*)$/s.exec(String(url ?? ""))
      if (!m) throw refuse("a tool result's image goes to agy as data, not a link")
      blocks.push({ type: "image", data: m[2], mimeType: m[1] })
    } else if (part?.type) throw refuse(`a tool result's ${part.type} part can't go to agy`)
  }
  return blocks.length === 1 && blocks[0].type === "text" ? blocks[0].text : blocks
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

const toolCallOf = (call, index) => ({ ...(index === undefined ? {} : { index }), id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) } })

// since is what of text is new to this response: past what the turn's
// earlier responses had (`had`, the text's by default), without the break
// before it
function since(turn, text, had = turn.sent) {
  return text.startsWith(had) ? text.slice(had.length).replace(/^\n+/, "") : ""
}

// stopped ends a response at a call: the turn waits for its result
function stopped(turn, call) {
  turn.watch(null)
  turn.sent = turn.live.text
  turn.thought = turn.live.thinking
  park(call.id, turn)
}

function completion(id, model, message, finish, usage = null) {
  return {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  }
}

// answered is the turn's next stop as one completion.
async function answered(id, model, turn) {
  const s = await turn.next()
  if (s.error) throw s.error
  const thinking = since(turn, turn.live.thinking, turn.thought)
  const reasoning = thinking ? { reasoning_content: thinking } : {}
  if (s.call) {
    const text = since(turn, turn.live.text)
    stopped(turn, s.call)
    return completion(id, model, { content: text || null, ...reasoning, tool_calls: [toolCallOf(s.call)] }, "tool_calls", s.usage)
  }
  return completion(id, model, { content: turn.sent ? since(turn, turn.live.text) || s.text : s.text, ...reasoning }, "stop", s.usage)
}

// streamOf sends the turn's reply up to its next stop as agy's model
// writes it (turn.live), each piece once; at the end, what the store has
// whole, or, with nothing read from it, the transcript's answer; at a call,
// the call.
export function streamOf(id, model, turn) {
  const { live } = turn
  const enc = new TextEncoder()
  const created = Math.floor(Date.now() / 1000)
  const chunk = (delta, finish = null, usage = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`
  let keep
  let listen
  let quiet = 0
  const halt = () => {
    clearInterval(keep)
    if (listen) live.listeners.delete(listen)
  }
  return new ReadableStream({
    async start(c) {
      let sent = ""
      let thought = ""
      // only what continues what was sent: agy writing a reply over is
      // left to the end. The thinking goes as it comes, as
      // reasoning_content, so a model that thinks a while before its first
      // word shows it from the first thought
      const send = () => {
        const think = since(turn, live.thinking, turn.thought)
        if (think.length > thought.length && think.startsWith(thought)) {
          try { c.enqueue(enc.encode(chunk({ reasoning_content: think.slice(thought.length) }))) } catch { return }
          thought = think
          quiet = Date.now()
        }
        const full = since(turn, live.text)
        if (full.length <= sent.length || !full.startsWith(sent)) return
        try { c.enqueue(enc.encode(chunk({ content: full.slice(sent.length) }))) } catch { return }
        sent = full
        quiet = Date.now()
      }
      c.enqueue(enc.encode(chunk({ role: "assistant", content: "" })))
      quiet = Date.now()
      listen = send
      live.listeners.add(listen)
      send()
      // the turn may take minutes before its first word: a comment now
      // and then keeps the connection from looking dead
      keep = setInterval(() => {
        if (Date.now() - quiet < 15_000) return
        try { c.enqueue(enc.encode(": working\n\n")) } catch {}
        quiet = Date.now()
      }, 5_000)
      try {
        const s = await turn.next()
        halt()
        if (s.error) throw s.error
        send()
        if (s.call) {
          stopped(turn, s.call)
          c.enqueue(enc.encode(chunk({ tool_calls: [toolCallOf(s.call, 0)] })))
          c.enqueue(enc.encode(chunk({}, "tool_calls", s.usage)))
        } else {
          if (!sent && s.text) c.enqueue(enc.encode(chunk({ content: s.text })))
          c.enqueue(enc.encode(chunk({}, "stop", s.usage)))
        }
      } catch (error) {
        c.enqueue(enc.encode(`data: ${JSON.stringify({ error: { message: error.message, type: "agy_tui_error" } })}\n\n`))
      } finally {
        halt()
      }
      c.enqueue(enc.encode("data: [DONE]\n\n"))
      c.close()
    },
    cancel() { halt() },
  })
}

function respond(id, model, turn, stream) {
  if (stream) return new Response(streamOf(id, model, turn), { status: 200, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } })
  return answered(id, model, turn).then(
    (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
    (error) => jsonError(error.status ?? 502, error.message),
  )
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
  const signal = init.signal ?? input?.signal
  const id = `chatcmpl-${randomBytes(12).toString("hex")}`
  const model = String(body.model ?? "")
  // the result of a call a turn waits on goes on with that turn
  const last = Array.isArray(body.messages) ? body.messages.at(-1) : null
  if (last?.role === "tool") {
    const waiting = unpark(last.tool_call_id)
    if (waiting && !waiting.ended) {
      let content
      try { content = toolContent(last.content) } catch (error) {
        waiting.close()
        return jsonError(error.status ?? 400, error.message)
      }
      if (waiting.reply(last.tool_call_id, content)) {
        waiting.watch(signal)
        return respond(id, model, waiting, body.stream)
      }
    }
    // agy no longer waits on it: a turn of its own, the conversation
    // typed in as text
    waiting?.close()
  }
  if (!home) return jsonError(401, "agy-tui: no account; sign in again", { "X-Magpie-Sign-In": "expired" })
  if (!fs.existsSync(tokenFile(home))) return jsonError(401, "agy-tui: the account's agy is signed out; sign in again", { "X-Magpie-Sign-In": "expired" })
  const agy = findAgy()
  if (!agy) return jsonError(503, `agy CLI not found on this machine: ${AGY_MANUAL}`)
  const refusal = await agyRefusal(agy)
  if (refusal) return jsonError(503, refusal)
  let turn
  try {
    const tools = mcpToolsOf(body)
    const { prompt, media } = turnOf(body.messages)
    // agy attaches a video for any model, but only Gemini's see one
    if (media.some((m) => kindOf(m.type) === "video") && !/^gemini-/.test(model)) throw refuse(`${model || "this model"} takes no video; a Gemini model does`)
    turn = await startTurn({ agy, home, model, prompt, media, tools, signal })
  } catch (error) {
    return jsonError(error.status ?? 502, error.message, error.headers)
  }
  return respond(id, model, turn, body.stream)
}

// ---- the plugin

export function modelEntry(m) {
  return {
    id: m.id,
    name: m.name,
    npm: NPM,
    api: { id: m.id, url: "agy-tui://local", npm: NPM },
    limit: { context: CONTEXT, output: 65_536 },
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
