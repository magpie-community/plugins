import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { startLogin } from "./login.mjs"
import { writeDefaultAgentFiles } from "./default-agent.mjs"
import { agyHasUsageSubcommand, agyTooOld, MIN_AGY_VERSION, oldAgyError, USAGE_SUBCOMMAND_AGY_VERSION } from "./agy-version.mjs"
import { liveReply, callsAfter, usageOf, lastStep, pendingToolCalls, conversationDb } from "./live.mjs"
import { canSeed, chunks, resumed, writeConversation } from "./seed.mjs"
import { mcpToolsOf } from "./tools.mjs"
import { agyModelOf, foldModels } from "./efforts.mjs"
import { readUsage } from "./usage.mjs"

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
// how many LIVE_POLL_MS a turn that starts with a conversation waits for
// agy's log to say whether it took it
const RESUME_TRIES = 20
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
// parallel tool calls emitted in one model step: when agy's store says how
// many MCP calls the step made, wait up to this cap for the rest (agy's
// safety monitor approves each MCP call in ~1-1.6s); otherwise use a short
// fallback window so calls arriving together still leave in one response.
const TOOL_BATCH_WINDOW_MS = 40
const TOOL_BATCH_PER_CALL_MS = 4_000
const TOOL_BATCH_MAX_MS = 12_000

function toolBatchWindowMs() {
  const n = Number(process.env.AGY_TUI_TOOL_BATCH_WINDOW_MS)
  return Number.isFinite(n) && n >= 0 ? n : TOOL_BATCH_WINDOW_MS
}

function toolBatchPerCallMs() {
  const n = Number(process.env.AGY_TUI_TOOL_BATCH_PER_CALL_MS)
  return Number.isFinite(n) && n > 0 ? n : TOOL_BATCH_PER_CALL_MS
}

function toolBatchMaxMs() {
  const n = Number(process.env.AGY_TUI_TOOL_BATCH_MAX_MS)
  return Number.isFinite(n) && n >= 0 ? n : TOOL_BATCH_MAX_MS
}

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

// The account's list, as `agy models` gave it last (Discord, 12-03: an
// Antigravity account was banned with no agent using it). An idle account
// sends Google nothing of its own, so the list is asked at the sign-in, on
// the user's refresh (ctx.refresh), or when there is none, and kept in the
// account's home across restarts (magpie-models.json, written to a temp
// file renamed over it). A file that can't be read keeps the last good read.
const MODELS_FILE = "magpie-models.json"
const modelLists = new Map()

function readModelList(home) {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(home, MODELS_FILE), "utf8"))
    const list = Array.isArray(saved?.list)
      ? saved.list.filter((m) => typeof m?.id === "string" && m.id && typeof m.name === "string").map(({ id, name }) => ({ id, name }))
      : []
    if (!list.length) return modelLists.get(home) ?? null
    const read = { list, fetchedAt: Number.isFinite(saved.fetchedAt) ? saved.fetchedAt : 0 }
    modelLists.set(home, read)
    return read
  } catch {
    return modelLists.get(home) ?? null
  }
}

function saveModelList(home, list) {
  const kept = { list, fetchedAt: Date.now() }
  modelLists.set(home, kept)
  const file = path.join(home, MODELS_FILE)
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
  try {
    fs.writeFileSync(temp, JSON.stringify({ version: 1, ...kept }) + "\n", { mode: 0o600 })
    fs.renameSync(temp, file)
  } catch {
    fs.rmSync(temp, { force: true })
  }
}

// cachedModels is the account's list: the one kept, unless refresh (or
// none is kept) asks agy. A refresh that fails gives the kept list.
export async function cachedModels(agy, home, { refresh = false } = {}) {
  const kept = modelLists.get(home) ?? readModelList(home)
  if (kept && !refresh) return kept.list
  try {
    const list = await listModels(agy, home)
    saveModelList(home, list)
    return list
  } catch (error) {
    if (kept) return kept.list
    throw error
  }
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
// the context a model says it has: its own window in agy (agy-cli's
// table, from Antigravity's own model list). A chat longer than one
// message takes goes to agy as a conversation of its own (seedOf), each
// turn whole, so the window is the model's, not one message's (64K until
// 0.1.16; baranwang on X).
export const CONTEXT = 1_048_576
export function contextOf(id) {
  const family = String(id ?? "").replace(/-(?:minimal|low|medium|high|xhigh|max)$/i, "")
  if (/^claude-(?:opus|sonnet)-4-6(?:-thinking)?$/i.test(family)) return 250_000
  if (/^claude-/i.test(family)) return 1_000_000
  if (/^gpt-oss-120b$/i.test(family)) return 131_072
  return CONTEXT
}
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
    const error = refuse(`the last message is ${bytes(lastText)} bytes, more than agy takes in one message (${budget}): send less of it at once`)
    // seedOf takes the chat as a conversation instead
    error.long = true
    throw error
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
  // cut: something of the chat is left out
  const cut = cutInstructions || from > 0
  if (bare && !system.length) return { prompt: turns[0].text, media, cut }
  const parts = []
  if (system.length) parts.push(cutInstructions ? instructions : system.join("\n\n"))
  const before = turns.slice(0, -1).map(said)
  if (from > 0) before.unshift(`[${from} earlier message${from === 1 ? " is" : "s are"} left out here: the conversation is longer than one message takes]`)
  if (before.length) parts.push(before.join("\n\n"))
  parts.push(bare ? turns[0].text : said(turns.at(-1)))
  return { prompt: parts.join("\n\n"), media, cut }
}

// promptOf is the text turnOf pastes.
export function promptOf(messages) {
  return turnOf(messages).prompt
}

// what ends a user's step a message too long for one goes on from
const GOES_ON = "\n\n[continued in the next message]"

// seedSteps is a chat as the steps of an agy conversation (seed.mjs) and
// the message typed into it: the instructions and the turns before the
// newest message as steps, the user's and the tool results in a row as
// one user's step, each assistant's words and calls (written in as turnOf
// writes them) as the model's; the newest message, the user's or the tool
// results after the last answer, typed. A user's step over budget goes as
// several in a row, each but the last saying the next goes on with it, a
// newest message over budget too, its last part typed. The images and
// videos are attached to the typed message, numbered in the order they
// came, as their marks in the steps say.
export function seedSteps(messages, budget = INPUT_BUDGET) {
  if (!Array.isArray(messages) || !messages.length) throw refuse("no messages")
  const media = []
  const system = []
  const groups = []
  const add = (role, text) => {
    const g = groups.at(-1)
    if (g?.role === role) g.text += `\n\n${text}`
    else groups.push({ role, text })
  }
  for (const m of messages) {
    if (m?.role === "system" || m?.role === "developer") {
      const text = partsOf(m?.content, media).trim()
      if (text) system.push(text)
    } else if (m?.role === "user") {
      const text = partsOf(m?.content, media).trim()
      if (text) add("user", text)
    } else if (m?.role === "assistant") {
      const said = [partsOf(m?.content, media).trim()]
      if (Array.isArray(m.tool_calls)) {
        for (const c of m.tool_calls) said.push(`[called ${c?.function?.name ?? "a tool"} ${c?.function?.arguments || "{}"} as ${c?.id ?? "a call"}]`)
      }
      const text = said.filter(Boolean).join("\n")
      if (text) add("model", text)
    } else if (m?.role === "tool") {
      add("user", `[result of ${m.tool_call_id ?? "a call"}]\n${partsOf(m?.content, media).trim()}`)
    }
  }
  if (groups.at(-1)?.role !== "user") throw refuse("the last message is not the user's or a tool's result")
  const instructions = system.join("\n\n")
  if (instructions) {
    if (groups[0].role === "user") groups[0].text = `${instructions}\n\n${groups[0].text}`
    else groups.unshift({ role: "user", text: instructions })
  }
  const users = (text) => chunks(text, budget - bytes(GOES_ON)).map((c, i, all) => (i < all.length - 1 ? c + GOES_ON : c))
  const steps = []
  const newest = groups.pop()
  for (const g of groups) {
    if (g.role === "model") steps.push(g)
    else for (const text of users(g.text)) steps.push({ role: "user", text })
  }
  const typed = users(newest.text)
  const prompt = typed.pop()
  for (const text of typed) steps.push({ role: "user", text })
  return { steps, prompt, media }
}

// seedOf is a chat too long for one message (turnOf would leave some of it
// out, or its newest message is longer than one) written as a conversation
// of the account's agy, for a turn to start with: { id, prompt, media,
// seeded }, or null when no store can be written here.
export function seedOf(home, messages) {
  if (!canSeed()) return null
  const { steps, prompt, media } = seedSteps(messages)
  const id = writeConversation(home, steps)
  return id ? { id, prompt, media, seeded: true } : null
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
// call there too. A turn that carries a conversation on (`from`: its id
// and the transcript's length in lines before the turn) looks in that
// one alone, past those lines.
export function answerOf(brain, before, prompt, own = null, from = null) {
  // its own words, not an image's or a video's mark, which other turns have too
  const lines = prompt.split("\n").map((l) => l.trim())
  const snip = (lines.find((l) => l.replace(MEDIA_MARK, "").trim()) ?? lines.find(Boolean))?.slice(0, 60) ?? ""
  let ids = []
  if (from) ids = [from.id]
  else try { ids = fs.readdirSync(brain) } catch {}
  for (const id of ids) {
    // another turn's, of the same words, running beside this one
    if (!from && (before.has(id) || (claimed.has(id) && id !== own))) continue
    let rows
    try { rows = fs.readFileSync(transcriptOf(brain, id), "utf8").split("\n") } catch { continue }
    // a transcript agy wrote again shorter (compacted) is read whole
    if (from && rows.length > from.line) rows = rows.slice(from.line)
    let mine = false
    let answer = ""
    for (const line of rows) {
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

const transcriptOf = (brain, id) => path.join(brain, id, ".system_generated", "logs", "transcript_full.jsonl")

// transcriptLines is how many lines the conversation's transcript has
function transcriptLines(brain, id) {
  try { return fs.readFileSync(transcriptOf(brain, id), "utf8").split("\n").length - 1 } catch { return 0 }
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

// The magpie each part of this plugin needs: tui-helper (and MAGPIE_EXE)
// came in 0.1.5027, its tools line in 0.1.5217 (package.json's
// engines.magpie). A magpie isn't updated with its plugins everywhere: a
// Docker image, or a server's `magpie serve`, keeps the version it was
// started with while plugins update every hour, so the message says which
// magpie and which version (earayu on X: a server reached as a Remote
// magpie, told only "update magpie").
const TUI_HELPER_MAGPIE = "0.1.5027"
const TOOLS_MAGPIE = "0.1.5217"

// noToolsHelper is whether what tui-helper said is a tui-helper from
// before its tools line: it asks for start first, and names no tools
export function noToolsHelper(said) {
  return typeof said === "string" && said.includes('the first line is {"start"') && !said.includes('"tools"')
}

// oldMagpie is the error for a magpie older than version, for what that
// version is the first to do
export function oldMagpie(version, what) {
  return `the magpie running this plugin is older than ${version}, the first that ${what}: update that magpie (on a server you reach as a Remote magpie, the server's own; in Docker, pull ghcr.io/yetone/magpie:latest and start the container again)`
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
// own tools stay off. With a conversation (an id agy kept, carried), agy
// starts with it and the prompt carries it on; `messages` is the request's
// whole chat, which the conversation is kept under when the turn answers.
export async function startTurn({ agy, home, model, prompt, media = [], tools = [], signal, helper = process.env.MAGPIE_EXE, conversation = null, messages = null, place = null }) {
  const opts = { agy, home, model, tools, helper, conversation, place }
  const key = spareKey(opts)
  let turn = null
  const spare = await takeSpare(key)
  if (spare) {
    try {
      turn = await spare.begin({ prompt, media, signal, messages })
    } catch (error) {
      // a spare that died while it waited is started again; the
      // request's own failures are its own
      if (!error.boot || signal?.aborted) throw error
    }
  }
  if (!turn) turn = await (await launch(opts)).begin({ prompt, media, signal, messages })
  // agy has the message: the next request's agy starts now (a chat carried
  // on has its own, left as its turn ends)
  if (!conversation) leaveSpare(key, { ...opts, conversation: null, place: null })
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

function spareKey({ agy, home, model, tools, helper, conversation }) {
  return createHash("sha256").update(JSON.stringify([agy, home, model ?? "", tools, helper ?? "", conversation ?? ""])).digest("hex")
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

// dropSpare ends the spare of key, if one waits; it resolves once its agy
// has gone
function dropSpare(key) {
  const s = spares.get(key)
  if (!s) return Promise.resolve()
  spares.delete(key)
  clearTimeout(s.timer)
  return s.started.then((a) => a.close(), () => {})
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

// folderAt is a new, empty folder for a turn: at `want`, the path the
// conversation it carries on ran in before, when that is one of ours (in
// the temp folder, named as ours are) and nothing has it now; else one of
// its own. agy writes the folder's path into the model's instructions
// (the workspace's AGENTS.md rule, its active workspaces, the command
// folder, with tools the HOME's app data folder), and a conversation
// started again in another adds it beside the last ones: the instructions
// would change every turn, and every token after them miss the model's
// cache (plugins#1963).
function folderAt(want, prefix) {
  const tmp = fs.realpathSync(os.tmpdir())
  if (typeof want === "string" && path.dirname(want) === tmp && new RegExp(`^${prefix}[A-Za-z0-9]{6}$`).test(path.basename(want))) {
    try {
      fs.mkdirSync(want, { mode: 0o700 })
      return fs.realpathSync(want)
    } catch {}
  }
  return fs.realpathSync(fs.mkdtempSync(path.join(tmp, prefix)))
}

// launch starts agy for a turn, in a folder of its own (with the
// conversation it carries on, if any, in the folders it ran in before,
// `place`), and resolves at once: begin({ prompt, media, signal, messages
// }) waits until it is at its prompt, types the request in and resolves
// with the turn
async function launch({ agy, home, model, tools = [], helper = process.env.MAGPIE_EXE, conversation = null, place = null }) {
  if (!helper) throw new Failure(501, oldMagpie(TUI_HELPER_MAGPIE, "has a terminal for agy"))
  settleHome(home)
  const withTools = tools.length > 0
  const ws = folderAt(place?.ws, "agy-tui-")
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
      ownHome = folderAt(place?.ownHome, "agy-tui-home-")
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
  const help = await agyHelp(agy)
  if (help.includes("--include-default-customizations")) args.push("--include-default-customizations=false")
  // an agy that can start with a conversation keeps the turn's
  const resumable = help.includes("--conversation")
  if (model) args.push("--model", model)
  if (conversation) args.push("--conversation", conversation)
  const startedAt = Date.now()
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
  // a conversation carried on: where this turn's part of it starts, in its
  // transcript (from) and its store (stepBase)
  let from = null
  let stepBase = -1
  const look = () => {
    found = answerOf(brain, before, prompt, found?.id, from) ?? (from ? { id: from.id, answer: "" } : null)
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
  let lastToolStepIdx = -1
  let awaitingUsage = true
  let turnEnded = false
  let activeBatch = null
  let stopChain = Promise.resolve()
  const enqueueStop = (fn) => { stopChain = stopChain.then(fn, fn) }
  const spent = async (final = false) => {
    for (let i = 0; i < USAGE_TRIES; i++) {
      if (!found?.id) look()
      const got = found?.id ? callsAfter(home, found.id, usageAt) : null
      if (got?.calls.length) {
        usageAt = got.cursor
        return usageOf(got.calls)
      }
      // At a finished turn's end (transcript already written), if no store
      // file exists at all there are no counts to wait on.
      if (final && !got && found?.id && !fs.existsSync(conversationDb(home, found.id) ?? "")) return null
      if (i + 1 < USAGE_TRIES) await new Promise((r) => setTimeout(r, USAGE_POLL_MS))
    }
    return null
  }

  const clearBatch = () => {
    if (!activeBatch) return
    clearTimeout(activeBatch.timer)
    activeBatch.flushed = true
    activeBatch = null
  }

  const flushBatch = () => {
    const b = activeBatch
    if (!b || b.flushed) return
    b.flushed = true
    clearTimeout(b.timer)
    activeBatch = null
    if (!b.calls.length) return
    if (b.stepIdx >= 0) lastToolStepIdx = Math.max(lastToolStepIdx, b.stepIdx)
    const calls = b.calls
    const wantUsage = awaitingUsage
    awaitingUsage = false
    enqueueStop(async () => {
      if (turnEnded) return
      if (!found?.id) look()
      if (found?.id) publish(liveReply(home, found.id, stepBase))
      const usage = wantUsage ? await spent() : null
      if (turnEnded) return
      stop({ calls, call: calls[0], usage })
    })
  }

  const checkBatch = () => {
    const b = activeBatch
    if (!b || b.flushed) return
    if (!found?.id) look()
    if (b.expected === 0 && found?.id) {
      const info = pendingToolCalls(home, found.id, lastToolStepIdx)
      if (info && info.count >= 1) {
        b.expected = info.count
        b.stepIdx = info.idx
      }
    }
    if (b.expected > 0 && b.calls.length >= b.expected) {
      flushBatch()
      return
    }
    const elapsed = Date.now() - b.startedAt
    const cap = toolBatchMaxMs()
    if (elapsed >= cap) {
      flushBatch()
      return
    }
    clearTimeout(b.timer)
    if (b.expected > b.calls.length) {
      const target = Math.min(cap, (b.expected - 1) * toolBatchPerCallMs())
      const wait = Math.max(0, target - elapsed)
      if (wait === 0) return flushBatch()
      b.timer = setTimeout(flushBatch, wait)
    } else {
      const windowMs = Math.min(cap, toolBatchWindowMs())
      const wait = Math.max(0, windowMs - elapsed)
      if (wait === 0) return flushBatch()
      b.timer = setTimeout(() => {
        const cur = activeBatch
        if (!cur || cur !== b || cur.flushed) return
        if (!found?.id) look()
        if (cur.expected === 0 && found?.id) {
          const info = pendingToolCalls(home, found.id, lastToolStepIdx)
          if (info && info.count > cur.calls.length) {
            cur.expected = info.count
            cur.stepIdx = info.idx
            const nowElapsed = Date.now() - cur.startedAt
            const waitMore = Math.max(0, Math.min(toolBatchMaxMs(), (cur.expected - 1) * toolBatchPerCallMs()) - nowElapsed)
            if (waitMore > 0) {
              cur.timer = setTimeout(flushBatch, waitMore)
              cur.timer.unref?.()
              return
            }
          }
        }
        flushBatch()
      }, wait)
    }
    b.timer.unref?.()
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
        // what the model wrote before the call goes first; parallel calls
        // from the same model step are collected into one batch response
        pending.add(o.call.id)
        if (!found?.id) look()
        if (found?.id) publish(liveReply(home, found.id, stepBase))
        if (!activeBatch || activeBatch.flushed) {
          activeBatch = { calls: [o.call], expected: 0, stepIdx: -1, startedAt: Date.now(), timer: null, flushed: false }
        } else if (!activeBatch.calls.some((c) => c.id === o.call.id)) {
          activeBatch.calls.push(o.call)
        }
        checkBatch()
      }
      if (o.dropped) {
        pending.delete(o.dropped)
        if (activeBatch && !activeBatch.flushed) {
          const at = activeBatch.calls.findIndex((c) => c.id === o.dropped)
          if (at >= 0) {
            activeBatch.calls.splice(at, 1)
            if (!activeBatch.calls.length) clearBatch()
          } else if (activeBatch.expected > 1) {
            activeBatch.expected--
            checkBatch()
          }
        }
      }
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
    clearBatch()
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
          // a tui-helper from before tools turns the tools line away as
          // not its first line: the magpie running this plugin is too old
          if (noToolsHelper(errorLine)) throw new Failure(501, oldMagpie(TOOLS_MAGPIE, "gives agy the agent's tools"))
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
    if (conversation) {
      // agy that ignored the conversation (its log says it found none) has
      // started one of its own, which the message would go to without the
      // chat: the request goes without it (handle). Its log says one or
      // the other as it starts; one that says neither is let go on.
      let took = resumed(home, conversation, startedAt)
      for (let i = 0; took === null && i < RESUME_TRIES; i++) {
        await new Promise((r) => setTimeout(r, LIVE_POLL_MS))
        took = resumed(home, conversation, startedAt)
      }
      if (took === false) {
        await cleanup()
        throw Object.assign(new Failure(502, `agy didn't start with conversation ${conversation}`), { ignored: true })
      }
      // what the conversation has already, before this turn's message
      from = { id: conversation, line: transcriptLines(brain, conversation) }
      stepBase = lastStep(home, conversation) ?? -1
      lastToolStepIdx = stepBase
      usageAt = callsAfter(home, conversation)?.cursor ?? null
      found = { id: conversation, answer: "" }
      claimed.add(conversation)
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
      await waitFor("turn", () => screen.includes(BUSY) || Boolean(answerOf(brain, before, prompt, null, from)), SUBMIT_MS)
    } catch (error) {
      await cleanup()
      throw error
    }

    const turn = {
      live,
      // the request's chat, which the conversation is kept under once the
      // turn answers (handle gives each request's that goes on with it)
      messages: req.messages ?? null,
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
        if (pending.size === 0) awaitingUsage = true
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
              if (found?.id) publish(liveReply(home, found.id, stepBase))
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
        publish(liveReply(home, found.id, stepBase))
        last = { text: found.answer, usage: await spent(true) }
      } catch (error) {
        last = { error }
      } finally {
        // the end is told at once: agy's exit can wait on its own network
        // (a telemetry flush on the way out), and the client needn't. The
        // turn's files go after, once agy has.
        clearBatch()
        turnEnded = true
        turn.ended = true
        watch(null)
        enqueueStop(() => stop(last))
        // an answered turn's conversation is kept for the chat's next
        // request, from now (that request can come before agy has gone,
        // and waits for it); any other goes
        const id = found?.id
        const answered = Boolean(resumable && last.text && id && turn.messages)
        const out = cleanup()
        if (answered) keep(home, turn.messages, id, [found.answer, since(turn, live.text)], { agy, home, model, tools, helper, place: { ws, ownHome } }, out)
        await leaving(out.then(() => {
          if (!answered) forget(brain, id)
        }))
      }
    })()
    return turn
  }
  return { begin, alive: () => !ended && !cleaned, close: () => cleanup() }
}

// ---- turns waiting on the client's tool

// A turn that stopped at one or more calls waits, its agy running, for the
// request that brings the calls' results (by their ids). One left waiting
// past parkTimeout, or pushed out by newer ones past MAX_PARKED, ends; its
// result, when it comes, starts a turn of its own, with the conversation
// typed in as text.
const parked = new Map()
const parkedTurns = new Set()

function removeParked(entry) {
  clearTimeout(entry.timer)
  parkedTurns.delete(entry)
  for (const id of entry.ids) {
    if (parked.get(id) === entry) parked.delete(id)
  }
}

function park(ids, turn) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter((id) => typeof id === "string" && id)
  if (!list.length) return
  const entry = { turn, ids: new Set(list), timer: null }
  entry.timer = setTimeout(() => {
    if (!parkedTurns.has(entry)) return
    removeParked(entry)
    turn.close()
  }, parkTimeout())
  entry.timer.unref?.()
  parkedTurns.add(entry)
  for (const id of entry.ids) parked.set(id, entry)
  while (parkedTurns.size > MAX_PARKED) {
    const oldest = parkedTurns.values().next().value
    removeParked(oldest)
    oldest.turn.close()
  }
}

function unparkBatch(ids) {
  const incoming = new Set((Array.isArray(ids) ? ids : [ids]).filter((id) => typeof id === "string" && id))
  if (!incoming.size) return null
  let entry = null
  for (const id of incoming) {
    const found = parked.get(id)
    if (!found) continue
    if (entry && entry !== found) {
      removeParked(entry)
      entry.turn.close()
      removeParked(found)
      found.turn.close()
      return null
    }
    entry = found
  }
  if (!entry) return null
  removeParked(entry)
  for (const id of entry.ids) {
    if (!incoming.has(id)) {
      // Partial tool results: agy would remain blocked on the unanswered
      // call(s), so close the parked turn cleanly and let handle() fall back.
      entry.turn.close()
      return null
    }
  }
  return { turn: entry.turn, ids: entry.ids }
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

// NOTE_ROLES are the messages a client sends after a tool's result that
// aren't the user's next turn: Claude Code's reminders beside a
// tool_result, a system note Claude Desktop puts after every one, and the
// images a tool returned, which magpie gives in a user message after the
// tool message (a tool message holds text only)
const NOTE_ROLES = new Set(["user", "system", "developer"])

// resultOf is the tool messages a request ends with that answer one or more
// calls, and the notes the client sent after them ({ tool, tools, notes }),
// or null: what came after the request's last assistant message is tool
// messages, then notes alone.
export function resultOf(messages) {
  if (!Array.isArray(messages)) return null
  const tail = messages.slice(messages.findLastIndex((m) => m?.role === "assistant") + 1)
  const k = tail.findLastIndex((m) => m?.role === "tool")
  if (k < 0 || !tail.slice(0, k).every((m) => m?.role === "tool")) return null
  const notes = tail.slice(k + 1)
  if (!notes.every((m) => NOTE_ROLES.has(m?.role))) return null
  return { tool: tail[k], tools: tail.slice(0, k + 1), notes }
}

// resultContent is what agy gets as a call's result: the tool's content,
// and the notes' text and images after it, so a parked turn goes on with
// them (a note it didn't get would make the chat look new, typed in whole
// into a new agy: a whole new prompt for the model's cache, every call,
// plugins#1963). A note's part a result can't carry throws.
export function resultContent(tool, notes = []) {
  const own = toolContent(tool.content)
  if (!notes.length) return own
  const blocks = typeof own === "string" ? (own ? [{ type: "text", text: own }] : []) : [...own]
  for (const n of notes) {
    const c = toolContent(n.content)
    if (typeof c === "string") { if (c.trim()) blocks.push({ type: "text", text: c }) } else blocks.push(...c)
  }
  return blocks.length === 1 && blocks[0].type === "text" ? blocks[0].text : blocks
}

// forget removes the conversation agy kept for a turn from the account's
// home.
function forget(brain, id) {
  if (!CONVERSATION_ID.test(String(id ?? ""))) return
  claimed.delete(id)
  if (process.env.AGY_TUI_KEEP) return
  fs.rmSync(path.join(brain, id), { recursive: true, force: true })
  const conv = path.join(path.dirname(brain), "conversations")
  try {
    for (const name of fs.readdirSync(conv)) if (name.startsWith(`${id}.`)) fs.rmSync(path.join(conv, name), { recursive: true, force: true })
  } catch {}
}

// ---- conversations carried on
//
// agy keeps each conversation, and starts with one again given its id
// (--conversation). A turn that answered keeps its conversation, under the
// request's chat: the chat's next request (the same messages, the answer,
// and the user's new ones) carries it on, typing in only the new
// messages, never the whole chat again, however long it is and however
// long it waited. The conversation is agy's own, so Gemini gets the turns
// as turns, and agy compacts it when it grows too long. Any other request
// (a new chat, one the client compacted or edited, an answer the client
// changed) starts a conversation of its own, the chat typed in as before.
// One carried on is taken off the list while its turn runs, so two
// requests never share it; a fork of the chat starts its own. Its agy
// runs in the folders the turn before ran in (folderAt), so the model's
// instructions are the same each turn and its cache holds. Each is kept
// KEEP_MS from its last answer, MAX_KEPT an account (the oldest go first),
// and the list, hashes, ids and folder paths alone, is in the account's
// home, so a restart finds them.
const KEEP_MS = 24 * 3600_000
const MAX_KEPT = 32
const KEPT_FILE = "agy-tui-conversations.json"
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const keptByHome = new Map()
const sha = (s) => createHash("sha256").update(s).digest("hex")
const brainOf = (home) => path.join(home, ".gemini", "antigravity-cli", "brain")

// what of a message's content says what was said: its words, and each
// file by its bytes' hash
function contentKey(c) {
  if (typeof c === "string") return c.trim()
  if (!Array.isArray(c)) return c == null ? "" : JSON.stringify(c)
  const text = (p) => p?.type === "text" || p?.type === "input_text"
  if (c.every(text)) return c.map((p) => String(p.text ?? "")).join("\n").trim()
  return c.map((p) => {
    if (text(p)) return String(p.text ?? "").trim()
    const { cache_control, ...rest } = p ?? {}
    return { [String(p?.type)]: sha(JSON.stringify(rest)) }
  })
}

const argsKey = (a) => { try { return JSON.stringify(JSON.parse(a)) } catch { return String(a ?? "") } }

function messageRow(m) {
  return [
    m?.role === "developer" ? "system" : m?.role,
    contentKey(m?.content),
    (Array.isArray(m?.tool_calls) ? m.tool_calls : []).map((c) => [c?.id ?? "", c?.function?.name ?? "", argsKey(c?.function?.arguments)]),
    m?.tool_call_id ?? "",
  ]
}

const rowHash = (row) => sha(JSON.stringify(row))

// chatKey is what a chat is kept under: each message's role, content,
// calls and the call it answers, nothing a client adds beside them
// (reasoning, cache marks)
export function chatKey(messages) {
  return sha(JSON.stringify(messages.map(messageRow)))
}

// ---- history tolerance (masking, ephemeral one-request blocks, trailing reply tags)
//
// Ported from opencode-agy-cli-auth's matchesHistory(): magpie masking can
// turn an earlier value into {{KIND_xxxxxxxx}} or a shaped key on a later
// request, hooks/clients can inject one-request blocks (<system-reminder>,
// <system_message>, [APA ...], [Context: <reminder>...]) that disappear on
// the next turn, and clients like Alma strip trailing control tags such as
// <alma_notification>...</alma_notification> from the stored assistant reply.

const PLACEHOLDER_SOURCE = String.raw`\{\{\s*[A-Za-z][A-Za-z0-9_]*_[A-Za-z2-7]{8}\s*\}\}|(?<![\p{L}\p{N}_])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_[a-z2-7]{8}(?![\p{L}\p{N}_])`
const PLACEHOLDER_IN_TEXT_RE = new RegExp(PLACEHOLDER_SOURCE, "u")
const PLACEHOLDERS_IN_TEXT_RE = new RegExp(PLACEHOLDER_SOURCE, "gu")
const MASK_TOKEN_RE = new RegExp(`${PLACEHOLDER_SOURCE}|[\\p{L}\\p{N}_](?:[\\p{L}\\p{N}_.-]*[\\p{L}\\p{N}_])?|\\s+|[^]`, "gu")
const MASKED_VALUE_MAX = 1024
const MASK_DIFF_MAX_EDITS = 256
const SHAPED_KEY_PREFIXES = ["sk-ant-api03-", "sk-ant-oat01-", "sk-ant-admin01-", "sk-proj-", "sk-svcacct-", "sk-or-v1-", "github_pat_"]

function shapedKeyHead(value) {
  const prefix = SHAPED_KEY_PREFIXES.find((head) => value.startsWith(head))
  if (prefix) return prefix
  if (value.startsWith("AKIA") || value.startsWith("ASIA")) return value.slice(0, 4)
  return /^[A-Za-z]{1,4}[-_]/.exec(value)?.[0] || ""
}

function charKind(ch) {
  return /[a-z]/.test(ch) ? "a" : /[A-Z]/.test(ch) ? "A" : /[0-9]/.test(ch) ? "0" : ch
}

function shapedKeyHunk(a, b) {
  if (a.length !== b.length || a.length < 8 || !/^[A-Za-z0-9_.-]+$/.test(a) || !/^[A-Za-z0-9_.-]+$/.test(b)) return false
  const head = shapedKeyHead(a)
  if (!head || head !== shapedKeyHead(b)) return false
  let made = 0
  for (let i = 0; i < a.length; i++) {
    if (charKind(a[i]) !== charKind(b[i])) return false
    if (a[i] !== b[i]) made++
  }
  return made >= 6
}

function maskingHunk(placeholders, value) {
  if (!placeholders.length || !value.length) return false
  const masked = placeholders.join("")
  const written = value.join("")
  const found = [...masked.matchAll(PLACEHOLDERS_IN_TEXT_RE)]
  if (!found.length) return false
  const start = found[0].index
  const end = found.at(-1).index + found.at(-1)[0].length
  if (masked.slice(start, end).replace(PLACEHOLDERS_IN_TEXT_RE, "").trim()) return false
  const before = masked.slice(0, start).trim() ? masked.slice(0, start) : ""
  const after = masked.slice(end).trim() ? masked.slice(end) : ""
  if (written.length <= before.length + after.length || !written.startsWith(before) || !written.endsWith(after)) return false
  return written.length - before.length - after.length <= MASKED_VALUE_MAX
}

function tokenHunks(a, b, maxEdits) {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const x0 = a.slice(start, endA)
  const y0 = b.slice(start, endB)
  const n = x0.length
  const m = y0.length
  if (!n && !m) return []
  const offset = maxEdits + 1
  const v = new Int32Array(2 * maxEdits + 3).fill(-1)
  v[offset + 1] = 0
  const trace = []
  let found = -1
  for (let d = 0; d <= maxEdits && found < 0; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1
      let y = x - k
      while (x < n && y < m && x0[x] === y0[y]) { x++; y++ }
      v[offset + k] = x
      if (x >= n && y >= m) { found = d; break }
    }
  }
  if (found < 0) return null
  const ops = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const prev = trace[d]
    const k = x - y
    const prevK = k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1]) ? k + 1 : k - 1
    const prevX = prev[offset + prevK]
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) { ops.push(0); x--; y-- }
    ops.push(x === prevX ? 1 : -1)
    x = prevX
    y = prevY
  }
  ops.reverse()
  const hunks = []
  let i = 0
  let j = 0
  let hunk = null
  for (const op of [...new Array(x).fill(0), ...ops]) {
    if (op === 0) { hunk = null; i++; j++; continue }
    if (!hunk) { hunk = { removed: [], added: [] }; hunks.push(hunk) }
    if (op < 0) hunk.removed.push(x0[i++])
    else hunk.added.push(y0[j++])
  }
  return hunks
}

export function sameTextUpToMasking(a, b) {
  if (a === b) return true
  if (typeof a !== "string" || typeof b !== "string") return false
  if (!PLACEHOLDER_IN_TEXT_RE.test(a) && !PLACEHOLDER_IN_TEXT_RE.test(b) && a.length !== b.length) return false
  const hunks = tokenHunks(a.match(MASK_TOKEN_RE) || [], b.match(MASK_TOKEN_RE) || [], MASK_DIFF_MAX_EDITS)
  return hunks != null && hunks.every(({ removed, added }) =>
    maskingHunk(removed, added) || maskingHunk(added, removed) || shapedKeyHunk(removed.join(""), added.join("")))
}

function sameUpToMasking(a, b) {
  if (a === b) return true
  if (typeof a === "string" || typeof b === "string") return typeof a === "string" && typeof b === "string" && sameTextUpToMasking(a, b)
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => sameUpToMasking(item, b[i]))
  }
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  const keysA = Object.keys(a).filter((k) => a[k] !== undefined).sort()
  const keysB = Object.keys(b).filter((k) => b[k] !== undefined).sort()
  return keysA.length === keysB.length && keysA.every((k, i) => k === keysB[i] && sameUpToMasking(a[k], b[k]))
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// Linear parser: true iff trimmed text is non-empty and consists solely of
// one or more well-formed <tag ...>...</tag> blocks.
function isWholeTagBlocks(text, allowedTagRe = null) {
  let rest = String(text ?? "").trim()
  if (!rest) return false
  while (rest) {
    const open = /^<([a-z][a-z0-9_:-]*)(?:\s[^>]*)?>/i.exec(rest)
    if (!open) return false
    const tag = open[1]
    if (allowedTagRe && !allowedTagRe.test(tag)) return false
    const lowerTag = tag.toLowerCase()
    const lowerRest = rest.toLowerCase()
    const closeTag = `</${lowerTag}`
    const closeRe = new RegExp(`^</${escapeRe(lowerTag)}\\s*>`)
    let at = open[0].length
    let closed = false
    for (;;) {
      at = lowerRest.indexOf(closeTag, at)
      if (at < 0) return false
      const end = lowerRest.indexOf(">", at)
      if (end < 0) return false
      if (closeRe.test(lowerRest.slice(at, end + 1))) {
        rest = rest.slice(end + 1).trimStart()
        closed = true
        break
      }
      at = end + 1
    }
    if (!closed) return false
  }
  return true
}

const HOOK_TAG_RE = /^(?:system-reminder|system_message)$/i
const TRAILING_CONTROL_TAG_RE = /^(?:alma_notification|system-reminder|system_message|[a-z][a-z0-9_-]*(?:_notification|-notification|_meta|-meta|_status|-status|_control|-control))$/i

function wholeHookBlocks(text) {
  return isWholeTagBlocks(text, HOOK_TAG_RE)
}

// Linearly strips closed <system-reminder>...</system-reminder> and
// <system_message>...</system_message> blocks from text.
function stripHookBlocks(text) {
  const s = String(text ?? "")
  const lower = s.toLowerCase()
  if (!lower.includes("<system-reminder") && !lower.includes("<system_message")) return s
  let out = ""
  let pos = 0
  while (pos < s.length) {
    const i1 = lower.indexOf("<system-reminder", pos)
    const i2 = lower.indexOf("<system_message", pos)
    const next = i1 < 0 ? i2 : i2 < 0 ? i1 : Math.min(i1, i2)
    if (next < 0) { out += s.slice(pos); break }
    const open = /^<(system-reminder|system_message)(?:\s[^>]*)?>/.exec(lower.slice(next))
    if (!open) { out += s.slice(pos, next + 1); pos = next + 1; continue }
    const closeTag = `</${open[1]}`
    const closeRe = new RegExp(`^</${open[1]}\\s*>`)
    let at = next + open[0].length
    let endPos = -1
    for (;;) {
      at = lower.indexOf(closeTag, at)
      if (at < 0) break
      const end = lower.indexOf(">", at)
      if (end < 0) break
      if (closeRe.test(lower.slice(at, end + 1))) { endPos = end + 1; break }
      at = end + 1
    }
    if (endPos < 0) { out += s.slice(pos); break }
    out += s.slice(pos, next)
    pos = endPos
  }
  return out.replace(/\n{3,}/g, "\n\n").trim()
}

// stripTrailingReplyTags removes trailing closed control/notification XML
// tag blocks (such as <alma_notification>...</alma_notification>) from the
// end of an assistant reply, keeping the original text if stripping would
// leave nothing.
export function stripTrailingReplyTags(text) {
  let s = String(text ?? "").trim()
  for (;;) {
    const close = /<\/([a-z][a-z0-9_:-]*)\s*>$/i.exec(s)
    if (!close || !TRAILING_CONTROL_TAG_RE.test(close[1])) break
    const tag = close[1].toLowerCase()
    const lower = s.toLowerCase()
    const openNeedle = `<${tag}`
    const openRe = new RegExp(`^<${escapeRe(tag)}(?:\\s[^>]*)?>`)
    let searchEnd = close.index
    let cut = -1
    while (searchEnd > 0) {
      const pos = lower.lastIndexOf(openNeedle, searchEnd - 1)
      if (pos < 0) break
      if (openRe.test(lower.slice(pos))) { cut = pos; break }
      searchEnd = pos
    }
    if (cut <= 0) break
    const next = s.slice(0, cut).trimEnd()
    if (!next) break
    s = next
  }
  return s
}

function isEphemeralBracketHeader(text) {
  const t = String(text ?? "").trimStart()
  return t.startsWith("[APA ") || t.startsWith("[Context: <reminder>") || t.startsWith("[How to talk here]")
}

// Strips known one-request ephemeral blocks from a user/tool message text
// (for disk-persisted altKeys and multi-block ephemeral fallback matching).
function stripEphemeralBlocks(text) {
  let s = stripHookBlocks(text)
  // [APA ...] injected either before \n\n[Message sent-at: ...] or at the tail
  s = s.replace(/(?:^|\n)\[APA [^\n]*\][\s\S]*?(?=\n\n\[Message sent-at:|$)/g, "\n")
  // trailing [Context: <reminder>...] block
  s = s.replace(/(?:^|\n\n)\[Context: <reminder>[\s\S]*$/g, "")
  return s.replace(/\n{3,}/g, "\n\n").trim()
}

// Whether `actual` equals `expected` after dropping only ephemeral
// one-request blocks (such as <system-reminder>, <system_message>,
// [APA 账本增量...], [Context: <reminder>...]), optionally with masking
// differences. Never allows text to grow or non-ephemeral text to vanish.
function droppedEphemeralText(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string") return false
  if (actual.length > expected.length) return false
  if (expected === actual) return true
  const checkSpan = (exp, act) => {
    if (act.length > exp.length) return false
    if (exp === act) return true
    let p = 0
    while (p < exp.length && p < act.length && exp[p] === act[p]) p++
    let s = 0
    while (s < exp.length - p && s < act.length - p && exp[exp.length - 1 - s] === act[act.length - 1 - s]) s++
    if (p + s !== act.length) return false
    // Align cut onto a line boundary when the dropped block and the
    // following text share a leading character (e.g. "[APA ...]\n\n[Message sent-at: ...]")
    while (p > 0 && exp[p - 1] === exp[exp.length - s - 1]) { p--; s++ }
    const removed = exp.slice(p, exp.length - s)
    const trimmed = removed.trim()
    if (!trimmed) return false
    const startsAtLine = p === 0 || exp[p - 1] === "\n" || removed.startsWith("\n")
    const endsAtLine = s === 0 || exp[exp.length - s] === "\n" || removed.endsWith("\n")
    if (!startsAtLine || !endsAtLine) return false
    return wholeHookBlocks(trimmed) || isEphemeralBracketHeader(trimmed)
  }
  if (checkSpan(expected, actual)) return true
  const withoutHooks = stripHookBlocks(expected)
  if (withoutHooks !== expected) {
    if (sameTextUpToMasking(withoutHooks, actual) || checkSpan(withoutHooks, actual)) return true
  }
  const stripped = stripEphemeralBlocks(expected)
  if (stripped !== expected && sameTextUpToMasking(stripped, actual)) return true
  return false
}

function droppedEphemeralContent(expected, actual) {
  if (typeof expected === "string" && typeof actual === "string") return droppedEphemeralText(expected, actual)
  if (!Array.isArray(expected) || !Array.isArray(actual) || actual.length > expected.length) return false
  let ei = 0
  let ai = 0
  while (ei < expected.length && ai < actual.length) {
    const e = expected[ei]
    const a = actual[ai]
    if (typeof e === "string" && typeof a === "string") {
      if (sameTextUpToMasking(e, a) || droppedEphemeralText(e, a)) { ei++; ai++; continue }
      if (wholeHookBlocks(e) || isEphemeralBracketHeader(e)) { ei++; continue }
      return false
    }
    if (sameUpToMasking(e, a)) { ei++; ai++; continue }
    if (typeof e === "string" && (wholeHookBlocks(e) || isEphemeralBracketHeader(e))) { ei++; continue }
    return false
  }
  if (ai !== actual.length) return false
  while (ei < expected.length) {
    const e = expected[ei++]
    if (typeof e !== "string" || (!wholeHookBlocks(e) && !isEphemeralBracketHeader(e))) return false
  }
  return true
}

// Start index of the most recent user turn in rows: walks back past any
// trailing tool loop (tool results, post-tool notes, assistant tool_calls)
// to the user message that started the turn.
function lastTurnStart(rows) {
  let i = rows.length - 1
  while (i >= 0) {
    const role = rows[i][0]
    if (role === "user") {
      if (i > 0 && rows[i - 1][0] === "tool") { i--; continue }
      return i
    }
    if (role === "tool" || role === "system") { i--; continue }
    if (role === "assistant" && rows[i][2].length > 0) { i--; continue }
    break
  }
  return Math.max(0, rows.length - 1)
}

function sameCallsUpToMasking(expCalls, actCalls) {
  if (expCalls.length !== actCalls.length) return false
  for (let i = 0; i < expCalls.length; i++) {
    if (expCalls[i][0] !== actCalls[i][0] || expCalls[i][1] !== actCalls[i][1]) return false
    if (!sameTextUpToMasking(expCalls[i][2], actCalls[i][2])) return false
  }
  return true
}

function sameRowUpToMasking(expRow, actRow) {
  return expRow[0] === actRow[0] &&
    expRow[3] === actRow[3] &&
    sameCallsUpToMasking(expRow[2], actRow[2]) &&
    sameUpToMasking(expRow[1], actRow[1])
}

function rowMatchesCurrentTurn(expRow, expHash, actRow, actHash) {
  if (expHash && actHash && expHash === actHash) return true
  if (expRow[0] !== actRow[0] || expRow[3] !== actRow[3]) return false
  if (!sameCallsUpToMasking(expRow[2], actRow[2])) return false
  if (sameUpToMasking(expRow[1], actRow[1])) return true
  if (expRow[0] === "user" || expRow[0] === "tool") return droppedEphemeralContent(expRow[1], actRow[1])
  return false
}

// A NOTE_ROLES row right after a tool row that was only injected for one
// request (e.g. a trailing <system-reminder> or proxy nudge after tool results).
function isDroppablePostToolNote(row, isLastRow) {
  if (!NOTE_ROLES.has(row[0]) || row[2].length || row[3]) return false
  if (typeof row[1] !== "string") return false
  return isLastRow || wholeHookBlocks(row[1]) || isEphemeralBracketHeader(row[1])
}

function matchesKeptRows(expectedRows, expectedHashes, actualRows, actualHashes) {
  if (!Array.isArray(expectedRows) || !Array.isArray(actualRows)) return false
  if (actualRows.length > expectedRows.length) return false
  const turnStart = lastTurnStart(expectedRows)
  if (actualRows.length < turnStart) return false
  // Earlier turns before the most recent user turn: strict 1-to-1 (exact or masking only)
  for (let i = 0; i < turnStart; i++) {
    if (expectedHashes?.[i] && actualHashes[i] && expectedHashes[i] === actualHashes[i]) continue
    if (!sameRowUpToMasking(expectedRows[i], actualRows[i])) return false
  }
  // Current turn window: allow ephemeral block stripping on user/tool rows
  // and dropped one-request note rows right after tool rows.
  let ei = turnStart
  let ai = turnStart
  while (ei < expectedRows.length && ai < actualRows.length) {
    if (rowMatchesCurrentTurn(expectedRows[ei], expectedHashes?.[ei], actualRows[ai], actualHashes[ai])) {
      ei++
      ai++
      continue
    }
    if (ei > 0 && expectedRows[ei - 1][0] === "tool" && isDroppablePostToolNote(expectedRows[ei], ei === expectedRows.length - 1)) {
      ei++
      continue
    }
    return false
  }
  if (ai !== actualRows.length) return false
  while (ei < expectedRows.length) {
    if (!(ei > 0 && expectedRows[ei - 1][0] === "tool" && isDroppablePostToolNote(expectedRows[ei], ei === expectedRows.length - 1))) return false
    ei++
  }
  return true
}

// Alternate full-chat SHA-256 keys (no raw words) with known ephemeral
// blocks stripped from the current turn, so disk-persisted entries still
// match across a plugin host restart.
function altKeysOf(rows, primaryKey) {
  const turnStart = lastTurnStart(rows)
  const stripRow = (row) => {
    if (row[0] !== "user" && row[0] !== "tool") return row
    if (typeof row[1] === "string") {
      const stripped = stripEphemeralBlocks(row[1])
      return stripped === row[1] ? row : [row[0], stripped, row[2], row[3]]
    }
    if (Array.isArray(row[1])) {
      const next = row[1].map((p) => (typeof p === "string" ? stripEphemeralBlocks(p) : p)).filter((p) => p !== "")
      return [row[0], next.length === 1 && typeof next[0] === "string" ? next[0] : next, row[2], row[3]]
    }
    return row
  }
  const strippedInline = rows.map((r, i) => (i >= turnStart ? stripRow(r) : r))
  const withoutNotes = []
  for (let i = 0; i < strippedInline.length; i++) {
    const r = strippedInline[i]
    if (i >= turnStart && i > 0 && rows[i - 1][0] === "tool" && isDroppablePostToolNote(rows[i], i === rows.length - 1)) continue
    withoutNotes.push(r)
  }
  const alts = new Set()
  for (const variant of [strippedInline, withoutNotes]) {
    const k = sha(JSON.stringify(variant))
    if (k !== primaryKey) alts.add(k)
  }
  return [...alts]
}

const replyText = (c) => {
  const k = contentKey(c)
  return (typeof k === "string" ? k : JSON.stringify(k)).replace(/\s+/g, " ").trim()
}

// replyKey is an answer as it is matched: its words, whitespace aside
const replyKey = (c) => sha(replyText(c))

function replyKeysOf(replies) {
  const keys = new Set()
  for (const r of replies) {
    if (!r) continue
    const norm = replyText(r)
    if (!norm) continue
    keys.add(sha(norm))
    const stripped = stripTrailingReplyTags(norm)
    if (stripped && stripped !== norm) keys.add(sha(stripped))
  }
  return [...keys]
}

function matchesReply(e, actualContent) {
  const actual = replyText(actualContent)
  if (!actual) return false
  if (e.replies.includes(sha(actual))) return true
  if (!Array.isArray(e.replyTexts)) return false
  for (const expected of e.replyTexts) {
    if (sameTextUpToMasking(expected, actual)) return true
    const stripped = stripTrailingReplyTags(expected)
    if (stripped && stripped !== expected && sameTextUpToMasking(stripped, actual)) return true
    // Non-empty prefix tolerance when the client stripped any well-formed
    // trailing XML control/notification tag block(s) from the reply.
    if (expected.startsWith(actual) && actual.length < expected.length) {
      const removed = expected.slice(actual.length).trim()
      if (isWholeTagBlocks(removed)) return true
    }
  }
  return false
}

function saveKept(home, list) {
  const file = path.join(home, KEPT_FILE)
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify({
      kept: [...list].map(([key, e]) => ({
        key,
        ...(e.altKeys?.length ? { altKeys: e.altKeys } : {}),
        id: e.id,
        replies: e.replies,
        at: e.at,
        place: e.place,
      })),
    }), { mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch {
    try { fs.rmSync(tmp, { force: true }) } catch {}
  }
}

// dropKept ends a kept conversation: once its turn's agy has gone, its
// spare, then its files
function dropKept(home, e) {
  leaving(Promise.resolve(e.ready).then(() => (e.spare ? dropSpare(e.spare) : null)).then(() => forget(brainOf(home), e.id)))
}

// keptOf is the account's list of kept conversations, by chatKey, oldest
// first, with those past KEEP_MS gone. Read from its file the first time,
// when a conversation left in the account's home by none on the list
// (from a run that ended before it could forget it) goes too, once it is
// older than KEEP_MS.
function keptOf(home) {
  let list = keptByHome.get(home)
  if (!list) {
    list = new Map()
    keptByHome.set(home, list)
    let saved = null
    try { saved = JSON.parse(fs.readFileSync(path.join(home, KEPT_FILE), "utf8")) } catch {}
    for (const e of Array.isArray(saved?.kept) ? saved.kept : []) {
      if (typeof e?.key !== "string" || !CONVERSATION_ID.test(String(e?.id ?? "")) || !Array.isArray(e.replies) || !Number.isFinite(e.at)) continue
      const place = { ws: typeof e.place?.ws === "string" ? e.place.ws : null, ownHome: typeof e.place?.ownHome === "string" ? e.place.ownHome : null }
      const altKeys = Array.isArray(e.altKeys) ? e.altKeys.filter((k) => typeof k === "string") : []
      list.set(e.key, { id: e.id, replies: e.replies.filter((r) => typeof r === "string"), altKeys, at: e.at, place })
      // never another turn's answer
      claimed.add(e.id)
    }
    const ids = new Set([...list.values()].map((e) => e.id))
    const ac = path.dirname(brainOf(home))
    for (const [dir, idOf] of [["brain", (n) => n], ["conversations", (n) => n.replace(/\.db(-wal|-shm)?$/, "")]]) {
      let names = []
      try { names = fs.readdirSync(path.join(ac, dir)) } catch {}
      for (const name of names) {
        const id = idOf(name)
        if (ids.has(id) || claimed.has(id) || !CONVERSATION_ID.test(id)) continue
        try {
          if (Date.now() - fs.statSync(path.join(ac, dir, name)).mtimeMs > KEEP_MS) forget(brainOf(home), id)
        } catch {}
      }
    }
  }
  if (prune(home, list)) saveKept(home, list)
  return list
}

// prune ends the conversations past KEEP_MS, and the oldest past MAX_KEPT;
// whether it ended any
function prune(home, list) {
  let changed = false
  for (const [key, e] of list) {
    if (Date.now() - e.at <= KEEP_MS && list.size <= MAX_KEPT) continue
    list.delete(key)
    dropKept(home, e)
    changed = true
  }
  return changed
}

// keep puts an answered turn's conversation on the account's list, under
// the request's chat, with the words of the answer (as the client may have
// had it, `replies`), and, once the turn's agy has gone (`gone`), starts an
// agy with it for the chat's next request (`opts`: the turn's own)
function keep(home, messages, id, replies, opts, gone) {
  if (!CONVERSATION_ID.test(String(id ?? "")) || !carrying()) return forget(brainOf(home), id)
  const list = keptOf(home)
  const rows = messages.map(messageRow)
  const key = sha(JSON.stringify(rows))
  const old = list.get(key)
  if (old) {
    list.delete(key)
    if (old.id !== id) dropKept(home, old)
  }
  const replyTexts = [...new Set(replies.filter(Boolean).map(replyText).filter(Boolean))]
  const e = {
    id,
    replies: replyKeysOf(replies),
    replyTexts,
    rows,
    rowHashes: rows.map(rowHash),
    altKeys: altKeysOf(rows, key),
    at: Date.now(),
    place: opts.place ?? null,
    ready: Promise.resolve(gone).catch(() => {}),
  }
  list.set(key, e)
  prune(home, list)
  saveKept(home, list)
  if (process.env.AGY_TUI_SPARES === "0") return
  e.ready.then(() => {
    // not when the chat went on, or the conversation went, first
    if (list.get(key) !== e) return
    const next = { ...opts, conversation: id }
    e.spare = spareKey(next)
    leaveSpare(e.spare, next)
  })
}

function carrying() {
  return process.env.AGY_TUI_CARRY !== "0"
}

// carriedOn is the kept conversation a request's chat carries on, taken
// off the list, and the prompt of its new messages ({ id, prompt, media }),
// or null: the chat, up to its last answer, is one a turn answered, the
// answer is the one that turn gave, and what comes after it is the user's
// alone and fits in one message.
export async function carriedOn(home, messages, { agy, model, tools }) {
  if (!carrying() || !Array.isArray(messages)) return null
  const j = messages.findLastIndex((m) => m?.role === "assistant")
  if (j < 0) return null
  const answer = messages[j]
  const tail = messages.slice(j + 1)
  if (!tail.length || !tail.every((m) => m?.role === "user")) return null
  if (Array.isArray(answer.tool_calls) && answer.tool_calls.length) return null
  const list = keptOf(home)
  const prefix = messages.slice(0, j)
  const key = chatKey(prefix)
  let matchedKey = null
  let e = null
  const exact = list.get(key)
  if (exact && matchesReply(exact, answer.content)) {
    matchedKey = key
    e = exact
  }
  if (!e) {
    // Newest kept entries first: check disk-persisted altKeys, then in-memory
    // structured per-message matching (masking + dropped ephemeral blocks).
    const entries = [...list.entries()].reverse()
    for (const [k, cand] of entries) {
      if (cand.altKeys?.includes(key) && matchesReply(cand, answer.content)) {
        matchedKey = k
        e = cand
        break
      }
    }
    if (!e) {
      const actualRows = prefix.map(messageRow)
      const actualHashes = actualRows.map(rowHash)
      for (const [k, cand] of entries) {
        if (!cand.rows || !matchesReply(cand, answer.content)) continue
        if (matchesKeptRows(cand.rows, cand.rowHashes, actualRows, actualHashes)) {
          matchedKey = k
          e = cand
          break
        }
      }
    }
  }
  if (!e) return null
  const { prompt, media } = turnOf(tail, Infinity)
  if (bytes(prompt) > INPUT_BUDGET) return null
  list.delete(matchedKey)
  saveKept(home, list)
  // the agy of the turn that kept it gone, and its spare, when it isn't
  // one this request takes, before another agy opens the conversation
  await e.ready
  if (e.spare && e.spare !== spareKey({ agy, home, model, tools, helper: process.env.MAGPIE_EXE, conversation: e.id })) await dropSpare(e.spare)
  if (!fs.existsSync(path.join(brainOf(home), e.id))) {
    forget(brainOf(home), e.id)
    return null
  }
  return { id: e.id, prompt, media, place: e.place ?? null }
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

// stopped ends a response at one or more calls: the turn waits for their results
function stopped(turn, calls) {
  const list = Array.isArray(calls) ? calls : [calls]
  turn.watch(null)
  turn.sent = turn.live.text
  turn.thought = turn.live.thinking
  park(list.map((c) => c.id), turn)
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
  const calls = s.calls ?? (s.call ? [s.call] : null)
  if (calls?.length) {
    const text = since(turn, turn.live.text)
    stopped(turn, calls)
    return completion(id, model, { content: text || null, ...reasoning, tool_calls: calls.map((call) => toolCallOf(call)) }, "tool_calls", s.usage)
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
        const calls = s.calls ?? (s.call ? [s.call] : null)
        if (calls?.length) {
          stopped(turn, calls)
          c.enqueue(enc.encode(chunk({ tool_calls: calls.map((call, index) => toolCallOf(call, index)) })))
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
  // the level of a model listed with its levels as variants, as the
  // agent asked (efforts.mjs); a level's own id is run as it is
  const said = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined) ?? {}).get("x-magpie-effort") ?? ""
  const agyModel = home ? agyModelOf(model, (modelLists.get(home) ?? readModelList(home))?.list, body, said) : model
  // the result(s) of a call batch a turn waits on go on with that turn,
  // with the notes the client sent after them
  const result = resultOf(body.messages)
  if (result) {
    const { tools: toolMsgs, notes } = result
    const matched = unparkBatch(toolMsgs.map((t) => t.tool_call_id))
    const waiting = matched?.turn ?? null
    if (waiting && !waiting.ended) {
      const byId = new Map()
      for (const t of toolMsgs) {
        if (typeof t.tool_call_id === "string") byId.set(t.tool_call_id, t)
      }
      const ordered = [...matched.ids].map((cid) => byId.get(cid)).filter(Boolean)
      const contents = []
      let badNote = false
      for (let i = 0; i < ordered.length; i++) {
        const t = ordered[i]
        let content
        try { content = toolContent(t.content) } catch (error) {
          waiting.close()
          return jsonError(error.status ?? 400, error.message)
        }
        if (i === ordered.length - 1 && notes.length) {
          // a note a result can't carry: the chat typed in, as before
          try { content = resultContent(t, notes) } catch { badNote = true; break }
        }
        contents.push([t.tool_call_id, content])
      }
      if (!badNote && contents.length === matched.ids.size) {
        waiting.messages = body.messages
        let allReplied = true
        for (const [cid, content] of contents) {
          if (!waiting.reply(cid, content)) { allReplied = false; break }
        }
        if (allReplied) {
          waiting.watch(signal)
          return respond(id, model, waiting, body.stream)
        }
      }
    }
    // agy no longer waits on it (or only part of the batch was answered):
    // a turn of its own, the conversation typed in as text
    waiting?.close()
  }
  if (!home) return jsonError(401, "agy-tui: no account; sign in again", { "X-Magpie-Sign-In": "expired" })
  if (!fs.existsSync(tokenFile(home))) return jsonError(401, "agy-tui: the account's agy is signed out; sign in again", { "X-Magpie-Sign-In": "expired" })
  const agy = findAgy()
  if (!agy) return jsonError(503, `agy CLI not found on this machine: ${AGY_MANUAL}`)
  const refusal = await agyRefusal(agy)
  if (refusal) return jsonError(503, refusal)
  let turn
  let carried = null
  try {
    const tools = mcpToolsOf(body)
    const resumable = (await agyHelp(agy)).includes("--conversation")
    // the chat's conversation, kept from its last answer, goes on with the
    // new messages alone; any other is typed in whole, and one too long
    // for one message is written into agy's store as a conversation
    // (seedOf) that the turn starts with, its newest message typed
    carried = resumable ? await carriedOn(home, body.messages, { agy, model: agyModel, tools }) : null
    let paste = null
    if (!carried) {
      try {
        paste = turnOf(body.messages)
      } catch (error) {
        if (!error.long || !resumable) throw error
      }
      if (resumable && (!paste || paste.cut) && process.env.AGY_TUI_SEED !== "0") carried = seedOf(home, body.messages)
      if (!carried && !paste) paste = turnOf(body.messages)
    }
    const start = async (c) => {
      const { prompt, media } = c ?? paste
      // agy attaches a video for any model, but only Gemini's see one
      if (media.some((m) => kindOf(m.type) === "video") && !/^gemini-/.test(model)) throw refuse(`${model || "this model"} takes no video; a Gemini model does`)
      return startTurn({ agy, home, model: agyModel, prompt, media, tools, signal, conversation: c?.id ?? null, place: c?.place ?? null, messages: body.messages })
    }
    try {
      turn = await start(carried)
    } catch (error) {
      if (!error.ignored) throw error
      // an agy that wouldn't start with the conversation: the chat typed
      // in, as much of it as one message takes
      forget(brainOf(home), carried.id)
      carried = null
      paste ??= turnOf(body.messages)
      turn = await start(null)
    }
  } catch (error) {
    // a conversation taken for a turn that never began is in a state
    // nothing knows
    if (carried) forget(brainOf(home), carried.id)
    return jsonError(error.status ?? 502, error.message, error.headers)
  }
  return respond(id, model, turn, body.stream)
}

// ---- the plugin

// modelEntry is a model of foldModels': one agy lists at several levels
// has them as its variants, and says the ids it was listed by before
// (former), so magpie keeps a pick, group or agent setting of one as the
// model's and still sends it here under that id. A variant sends its level
// as reasoning_effort, for OpenCode, which says no X-Magpie-Effort.
export function modelEntry(m) {
  const caps = {
    // a model with levels says it thinks in its capabilities, where the
    // host reads a models hook's: reasoning beside the variants alone read
    // as a model that doesn't, with no level to pick in the agent
    // (lijiho96940561 on X, dsh)
    ...(m.variants?.length ? { reasoning: true } : {}),
    // Gemini's and Claude's see the images agy attaches, as agy-cli says,
    // and Gemini's the videos too
    ...(/^(?:gemini-|claude-)/.test(m.id) ? { attachment: true, input: { text: true, image: true, video: m.id.startsWith("gemini-"), audio: false, pdf: false }, output: { text: true } } : {}),
  }
  return {
    id: m.id,
    name: m.name,
    npm: NPM,
    api: { id: m.id, url: "agy-tui://local", npm: NPM },
    limit: { context: contextOf(m.id), output: 65_536 },
    ...(m.variants?.length ? { reasoning: true, variants: Object.fromEntries(m.variants.map((e) => [e, { reasoningEffort: e }])), former: m.former ?? [] } : {}),
    ...(Object.keys(caps).length ? { capabilities: caps } : {}),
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
          saveModelList(account.home, await listModels(agy, account.home))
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
          // an agy too old for this plugin (one before 1.5.0 has no
          // `agy acp --login`) says what to run, not agy's own complaint
          // about the arguments (wangmaoning on X)
          const version = await agyVersion(agy)
          if (version && agyTooOld(version)) return { type: "failed", error: oldAgyError(version, agy) }
          return signIn(agy)
        },
      },
    ],
    // magpie's usage hook (OpenCode ignores it): the account's quota as
    // `agy usage` tells it, the agy-cli plugin's read (usage.mjs). magpie
    // asks it only when the user refreshes the account's card or row.
    usage: async (getAuth, _provider, { signal } = {}) => {
      const auth = typeof getAuth === "function" ? await getAuth() : getAuth
      const home = homeOfAuth(auth)
      if (!home || !fs.existsSync(tokenFile(home))) return { windows: [], error: "agy-tui: the account's agy is signed out; sign in again", signIn: "expired" }
      const agy = findAgy()
      if (!agy) return { windows: [], error: `agy CLI not found on this machine: ${AGY_MANUAL}`, signIn: "kept" }
      const version = await agyVersion(agy)
      if (!agyHasUsageSubcommand(version)) {
        return { windows: [], error: `${version ? `agy ${version}` : "this agy"} has no \`agy usage\`, which came in agy ${USAGE_SUBCOMMAND_AGY_VERSION} and is how the quota is read: update agy (agy update)`, signIn: "kept" }
      }
      return readUsage(agy, home, { env: agyEnv(home), list: (modelLists.get(home) ?? readModelList(home))?.list ?? [], signal })
    },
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
      for (const m of foldModels(await cachedModels(agy, home, { refresh: ctx?.refresh === true })).models) out[m.id] = modelEntry(m)
      return out
    },
  },
})

export default { id: PROVIDER_ID, server: AgyTuiPlugin }
