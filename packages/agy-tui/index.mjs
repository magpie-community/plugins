import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { startLogin } from "./login.mjs"
import { writeDefaultAgentFiles } from "./default-agent.mjs"
import { agyHasUsageSubcommand, agyTooOld, MIN_AGY_VERSION, oldAgyError, USAGE_SUBCOMMAND_AGY_VERSION } from "./agy-version.mjs"
import { conversationDb, conversationWorkspace, liveReply, callsAfter, usageOf, lastStep } from "./live.mjs"
import { canSeed, chunks, experimented, mendStores, resumed, writeConversation } from "./seed.mjs"
import { MAX_SNAPSHOTS, dropSnapshot, dropStage, hasSnapshot, putBack, stageSnapshot, sweepSnapshots, takeSnapshot } from "./snapshot.mjs"
import { catalog, chatCatalogOf, unfit } from "./tools.mjs"
import { decodeMessages, legacyView } from "./messages-in.mjs"
import { identityKey, replyKey as visibleKey } from "./history-key.mjs"
import { encodeReply, errorResponse } from "./messages-out.mjs"
import { stageAssets } from "./messages-media.mjs"
import { ATTACHMENT_MARK, attachmentNoteOf, unreadableNote } from "./documents.mjs"
import { imageLimitsOf } from "./office.mjs"
import { turnPolicy } from "./read-policy.mjs"
import { refusalOfAgyFailure } from "./error-map.mjs"
import { continued, CONTINUE_NOTE } from "./continue.mjs"
export { continued }
import { KIND_BY_STATUS, Refusal, badRequest, shapeRefusal } from "./refusal.mjs"
import { usageEventOf } from "./live.mjs"
import { replaySteps } from "./seed.mjs"
import { approvalOf, declineState, declineStep } from "./decline.mjs"
import { spilledForTurn } from "./spilled.mjs"
import { nativeWebFetchEnabled, toolsWithWebFetch, buildHostedTool, filterWebFetchBatch, fetchSlots, isWebFetchCall, answerWebFetch, NATIVE_WEB_FETCH_OPTION, WEB_FETCH_TOOL_NAME } from "./web-fetch.mjs"
import { isDeepStrictEqual } from "node:util"
import { clientNames, MCP_SERVER, offered } from "./tool-names.mjs"
import { agyModelOf, foldModels } from "./efforts.mjs"
import { readUsage } from "./usage.mjs"
import { ACCOUNT_DISABLED_REFUSED, agyRefusal as googleRefusal, verifyLinkIn, verifyRefused } from "./usage-report.mjs"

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
const NPM = "@ai-sdk/anthropic"
// what the session's AGENTS.md says; its tool gate allows nothing
const INSTRUCTIONS = "Answer in text. Every tool is turned off in this session."
const AGY_MANUAL = "https://antigravity.google/docs/cli"
// with the caller's tools: agy's own stay off, and the caller's come as
// functions agy names mcp_magpie_<name> (its MCP server's name and the
// tool's), each the tool the conversation calls <name>
const MCP_FUNCTIONS = `mcp_${MCP_SERVER}_*`
const OFFICE_PATH_HINT = "For Office files in the user's workspace, use the client's exec_command with Python's zipfile to read the XML, or use pandoc if installed. For PDF paths in the user's workspace, use pdftotext if installed."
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
  for (const key of parked.keys()) leaving(takeParked(key).turn.close())
  for (const [key, entry] of dialogues) {
    dialogues.delete(key)
    clearTimeout(entry.timer)
    leaving(entry.terminal.close())
  }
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
// how long agy may take to draw what a key it was sent at its own prompt
// does (a question's next choice, its next question)
const KEY_MS = 5_000
// how long agy may sit at its prompt after a turn before the transcript has
// its answer
const IDLE_MS = 5_000
// how long after agy declined an approval at its prompt, back at it with
// no answer in the transcript, the turn ends with what it has
const DECLINED_IDLE_MS = 1_000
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
const DEFAULT_TIMEOUT_MS = 15 * 60_000
// Reject new tool waits at capacity without evicting someone else's turn.
const MAX_PARKED = 32
// how long a response's end waits for agy to write its calls' token counts
const USAGE_POLL_MS = 100
const USAGE_TRIES = 15

// handoffUsage is the usage of a response that hands over a call of a
// step already counted (magpie_usage_state "tool_handoff"). agy 1.5.23
// runs a step's MCP calls one at a time, each after the one before has
// its result, so every call after a step's first comes as a response of
// its own, with no model call behind it. Without counts a relay in front
// of magpie (new-api) takes it for a reply that gave none and bills the
// whole request body again as an uncached prompt (its ValidUsage and
// PromptTokens == 0 fallbacks): a handoff of a 250K conversation cost 15 to
// 28 times its step's real, cached call. One token, read from the cache,
// is a count such a relay keeps as it is; magpie books one cached token.
const handoffUsage = () => ({ prompt_tokens: 1, completion_tokens: 0, total_tokens: 1, prompt_tokens_details: { cached_tokens: 1 } })

// how long a turn waits for the request with a call's result
export function parkTimeout() {
  const n = Number(process.env.AGY_TUI_PARK_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS
}

// how long a turn's message waits for agy to have its experiments
// (experimented): agy fetches them a few seconds after it starts
function experimentsTimeout() {
  const n = Number(process.env.AGY_TUI_EXPERIMENTS_MS)
  return Number.isFinite(n) && n > 0 ? n : 10_000
}

function attachTimeout() {
  const n = Number(process.env.AGY_TUI_ATTACH_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : 15_000
}

export function turnTimeout() {
  const n = Number(process.env.AGY_TUI_TURN_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS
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

// agyHelp is what `agy --help` says, read once for each agy binary, as
// agyVersion is: an agy updated in place (agy update) is asked again, so a
// flag it gained is used without a restart.
const helps = new Map()
export async function agyHelp(agy) {
  let key = agy
  try {
    const st = fs.statSync(agy)
    key = `${agy}\0${st.size}\0${st.mtimeMs}`
  } catch {}
  if (!helps.has(key)) helps.set(key, run(agy, ["--help"], { env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } }).then((r) => r.stdout + r.stderr))
  return helps.get(key)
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
  mendHome(home)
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
const attachmentNotes = (text, inToolResult = false) => text.replace(ATTACHMENT_MARK, inToolResult
  ? (_, mediaType, name) => unreadableNote({ reason: "dropped", mediaType, name, inToolResult: true })
  : attachmentNoteOf)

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
  if (!m) throw unfit(`agy-tui takes images and videos sent inline (a data: URL), not a link to one`)
  let type = (m[1].trim() || String(mediaType ?? "").trim()).toLowerCase()
  type = SAME_TYPE[type] ?? type
  if (!MEDIA_TYPES[type]) throw unfit(`${TAKES}; the message has ${named(type)}`)
  const base64 = /;base64$/i.test(m[2])
  let data
  try {
    data = base64 ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]), "utf8")
  } catch {
    throw refuse(`the message has ${kindOf(type) === "video" ? "a video" : "an image"} that can't be read`)
  }
  if (!data.length) throw refuse(`the message has an empty ${kindOf(type)}`)
  if (data.length > maxBytes(type)) throw unfit(`${kindOf(type) === "video" ? "a video" : "an image"} is ${Math.ceil(data.length / MB)} MB; agy attaches up to ${maxBytes(type) / MB} MB of one`)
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
    throw unfit(`${TAKES}; the message has ${f.file_id ? "a file by its id" : named(type)}`)
  }
  if (src.startsWith("data:")) return mediaOf(src, type)
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(src)) {
    if (!MEDIA_TYPES[SAME_TYPE[type] ?? type]) throw unfit(`${TAKES}; the message has ${named(type)}`)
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
    else if (type === "input_audio" || type === "audio") throw unfit(`${TAKES}; the message has audio${part.input_audio?.format ? ` (${part.input_audio.format})` : ""}`)
    else if (type) throw unfit(`${TAKES}; the message has a ${type} part`)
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

// An earlier tool call is written into the turn of the tool's result, as
// a record of what the assistant did, never into the assistant's own turn
// (plugins#2023): a model shown its own turns calling tools as a line of
// text goes on to call its next tool the same way, as text, and the turn
// ends with no call. callsOf is the chat's calls by their id, and which of
// them a tool's result answers.
function callsOf(messages) {
  const byId = new Map()
  const answered = new Set()
  for (const m of messages) {
    if (m?.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls) if (c?.id != null) byId.set(c.id, c)
    } else if (m?.role === "tool" && m.tool_call_id != null) {
      answered.add(m.tool_call_id)
    }
  }
  return { byId, answered }
}

// what a call is called in the record
const callNamed = (c) => `${c?.function?.name ?? "a tool"} ${c?.function?.arguments || "{}"} (${c?.id ?? "no id"})`

function toolResultText(message, media, calls) {
  const status = message.is_error === true ? "error result" : "result"
  const c = calls?.byId.get(message.tool_call_id)
  const of = c ? `the assistant's call ${callNamed(c)}` : message.tool_call_id ?? "a call"
  return `[${status} of ${of}]\n${attachmentNotes(partsOf(message.content, media).trim(), true)}`
}

// endsOnAssistant is whether the chat's last turn is the assistant's (its
// calls written into the turn after it would otherwise look like one)
const endsOnAssistant = (messages) => messages.findLast((m) => m?.role !== "system" && m?.role !== "developer")?.role === "assistant"

// unanswered is the record of an assistant's calls no tool result in the
// chat answers, for the turn after it
function unanswered(m, calls) {
  if (!Array.isArray(m?.tool_calls)) return ""
  return m.tool_calls.filter((c) => !calls.answered.has(c?.id)).map((c) => `[the assistant's call ${callNamed(c)} has no result]`).join("\n")
}

// what a chat that ends on the assistant's own words (a client going on
// from a cut or finished reply) is typed with, as opencode-agy-cli-auth's
// continuation carrier says it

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
export function turnOf(messages, budget = INPUT_BUDGET, replay = true) {
  if (!Array.isArray(messages) || !messages.length) throw refuse("no messages")
  messages = continued(messages)
  // read once to weigh the turns, then again with only the kept ones, so
  // the images are numbered as they are attached
  const read = (list, media) => {
    const system = []
    const turns = []
    // the calls are the whole chat's, so a result whose call was left out
    // still names it
    const calls = callsOf(messages)
    // calls nobody answered, written at the start of the next turn
    let owed = ""
    const owing = (text) => {
      const out = owed ? `${owed}\n${text}` : text
      owed = ""
      return out
    }
    for (const m of list) {
      if (m?.role === "system" || m?.role === "developer") {
        const text = partsOf(m?.content, media).trim()
        if (text) system.push(text)
      } else if (m?.role === "user") {
        const text = attachmentNotes(partsOf(m?.content, media).trim())
        if (text || owed) turns.push({ role: m.role, text: owing(text).trim(), m })
      } else if (m?.role === "assistant") {
        const text = partsOf(m?.content, media).trim()
        if (text) turns.push({ role: m.role, text, m })
        const note = unanswered(m, calls)
        if (note) owed = owed ? `${owed}\n${note}` : note
      } else if (m?.role === "tool") {
        turns.push({ role: "tool", text: owing(toolResultText(m, media, calls)), m })
      }
    }
    return { system, turns }
  }
  let { system, turns } = read(messages, [])
  if (!turns.length || turns.at(-1).role === "assistant" || endsOnAssistant(messages)) throw refuse("the last message is not the user's or a tool's result")
  const said = (t) => `${{ user: "User", assistant: "Assistant", tool: "Tool" }[t.role]}: ${t.text}`
  // a user's message with nothing before it goes as it was written
  const bare = turns.length === 1 && turns[0].role === "user"
  const lastText = bare ? turns[0].text : said(turns.at(-1))
  if (bytes(lastText) > budget) {
    const error = unfit(`the last message is ${bytes(lastText)} bytes, more than agy takes in one message (${budget}): send less of it at once`)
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
  const outgoingTurns = replay ? replaySteps(turns) : turns
  const before = outgoingTurns.slice(0, -1).map(said)
  if (from > 0) before.unshift(`[${from} earlier message${from === 1 ? " is" : "s are"} left out here: the conversation is longer than one message takes]`)
  if (before.length) parts.push(before.join("\n\n"))
  parts.push(bare ? turns[0].text : said(outgoingTurns.at(-1)))
  const prompt = parts.join("\n\n")
  if (bytes(prompt) > budget) throw Object.assign(unfit("the rendered conversation exceeds the paste budget"), { long: true })
  return { prompt, media, cut }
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
  messages = continued(messages)
  const media = []
  const system = []
  const groups = []
  const add = (role, text) => {
    const g = groups.at(-1)
    if (g?.role === role) g.text += `\n\n${text}`
    else groups.push({ role, text })
  }
  const calls = callsOf(messages)
  for (const m of messages) {
    if (m?.role === "system" || m?.role === "developer") {
      const text = partsOf(m?.content, media).trim()
      if (text) system.push(text)
    } else if (m?.role === "user") {
      const text = attachmentNotes(partsOf(m?.content, media).trim())
      if (text) add("user", text)
    } else if (m?.role === "assistant") {
      // the model's words alone: its calls go with their results
      const text = partsOf(m?.content, media).trim()
      if (text) add("model", text)
      const note = unanswered(m, calls)
      if (note) add("user", note)
    } else if (m?.role === "tool") {
      add("user", toolResultText(m, media, calls))
    }
  }
  if (groups.at(-1)?.role !== "user" || endsOnAssistant(messages)) throw refuse("the last message is not the user's or a tool's result")
  const instructions = system.join("\n\n")
  if (instructions) {
    if (groups[0].role === "user") groups[0].text = `${instructions}\n\n${groups[0].text}`
    else groups.unshift({ role: "user", text: instructions })
  }
  const users = (text) => chunks(text, budget - bytes(GOES_ON)).map((c, i, all) => (i < all.length - 1 ? c + GOES_ON : c))
  const raw = replaySteps(groups)
  const newest = raw.pop()
  const steps = raw.flatMap((step) => step.role === "model" ? [step] : users(step.text).map((text) => ({ role: "user", text })))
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

// PASTE_LINES is the most lines one paste of paths may have: agy 1.5.24
// folds a paste of more into "[Pasted text #1 +21 lines]", text that
// attaches nothing (#2002), so more files go in pastes of this many.
export const PASTE_LINES = 20

// attachmentPastes is the pastes that attach the files, PASTE_LINES paths
// at most each, in order.
export function attachmentPastes(files, platform = process.platform) {
  const out = []
  for (let i = 0; i < files.length; i += PASTE_LINES) out.push(attachmentPaste(files.slice(i, i + PASTE_LINES), platform))
  return out
}

const WIN32_INPUT_BLOCK = 256

function win32KeyEvent(code, pad = 0) {
  const params = ["0", "0", String(code), "1", "0", "1"]
  const slots = [0, 1, 3, 4, 5]
  for (let i = 0; i < pad; i++) {
    const slot = slots[i % slots.length]
    params[slot] = "0" + params[slot]
  }
  return `\x1b[${params.join(";")}_`
}

export function attachmentPaste(files, platform = process.platform) {
  const paste = `\x1b[200~${pastedPaths(files, platform)}\x1b[201~`
  if (platform !== "win32") return paste
  // ConPTY drops the paste markers from ordinary VT input. Win32 input
  // mode carries the whole paste as Unicode key-down events, markers and all.
  // Each record is CSI Vk;Sc;Uc;Kd;Cs;Rc_, with Uc one UTF-16 code unit.
  // Older Windows ConPTY (e.g. Windows 11 22000 conhost) corrupts a Win32
  // input-mode sequence that straddles a 256-byte read boundary; leading
  // zeros on numeric parameters keep every record within one 256-byte block
  // so the whole paste still goes in a single write.
  let input = ""
  let block = 0
  for (let i = 0; i < paste.length; i++) {
    const code = paste.charCodeAt(i)
    const rec = win32KeyEvent(code)
    const nextLen = i + 1 < paste.length ? win32KeyEvent(paste.charCodeAt(i + 1)).length : 0
    if (nextLen && block + rec.length + nextLen > WIN32_INPUT_BLOCK) {
      input += win32KeyEvent(code, WIN32_INPUT_BLOCK - block - rec.length)
      block = 0
    } else {
      input += rec
      block = (block + rec.length) % WIN32_INPUT_BLOCK
    }
  }
  return input
}

// attached is how many files agy's prompt shows attached ("📎 2 media
// attached"), 0 for none.
export function attached(screen) {
  const m = /📎\s*(\d+)\s+media attached/.exec(String(screen ?? ""))
  return m ? Number(m[1]) : 0
}

// ---- one turn in agy's TUI

const claimed = new Set()
// holding is how many agys have each conversation open, and requests on
// their way to one (carriedOn's claim, until its agy has it): a
// conversation is put back as it was (restored) only when none has it
const holding = new Map()
function hold(id) {
  if (!id) return () => {}
  holding.set(id, (holding.get(id) ?? 0) + 1)
  let held = true
  return () => {
    if (!held) return
    held = false
    const n = (holding.get(id) ?? 1) - 1
    if (n > 0) holding.set(id, n)
    else holding.delete(id)
  }
}

// answerOf is the turn's answer in agy's transcript: a conversation agy
// started since `before`, whose user input is the prompt, and its last
// PLANNER_RESPONSE. The screen is not read for it: agy draws a refused
// call there too. A turn that carries a conversation on (`from`: its id
// and the transcript's length in lines before the turn) looks in that
// one alone, past those lines.
export function answerOf(brain, before, prompt, own = null, from = null, owns = null) {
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
    if (mine && (from || !owns || id === own || owns(id))) return { id, answer }
  }
  return null
}

const transcriptOf = (brain, id) => path.join(brain, id, ".system_generated", "logs", "transcript_full.jsonl")

// A completed planner row declares the full batch. The helper's callbacks
// alone cannot tell us if another call belongs to the same generation.
function toolBatchOf(brain, id, after, nativeFetch = false) {
  if (!id) return null
  let lines
  try { lines = fs.readFileSync(transcriptOf(brain, id), "utf8").trimEnd().split("\n") } catch { return null }
  for (const line of lines.reverse()) {
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row.type !== "PLANNER_RESPONSE") continue
    if (row.status !== "DONE" || !Number.isInteger(row.step_index) || row.step_index <= after || !row.tool_calls?.length) return null
    return filterWebFetchBatch({ step: row.step_index, calls: row.tool_calls.map((call) => toolIdentity(call.name, call.args)) }, { enabled: nativeFetch })
  }
  return null
}

function answerAfterLocal(brain, { id, line }) {
  try {
    const rows = fs.readFileSync(transcriptOf(brain, id), "utf8").trimEnd().split("\n")
    // After compaction, only the latest planner row can finish this turn.
    for (const raw of (rows.length < line ? rows : rows.slice(line)).reverse()) {
      let row
      try { row = JSON.parse(raw) } catch { continue }
      if ((row.type ?? row.Type) === "PLANNER_RESPONSE") return !!(row.content ?? row.Content) && !(row.tool_calls ?? row.toolCalls)?.length
    }
    return false
  } catch { return false }
}

function toolIdentity(name, args) {
  const sorted = (value) => {
    if (Array.isArray(value)) return value.map(sorted)
    if (!value || typeof value !== "object") return value
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
  }
  const { toolSummary, ...parameters } = args ?? {}
  return JSON.stringify([String(name ?? "").replace(/^mcp_magpie_/, ""), sorted(parameters)])
}

// transcriptLines is how many lines the conversation's transcript has
function transcriptLines(brain, id) {
  try { return fs.readFileSync(transcriptOf(brain, id), "utf8").split("\n").length - 1 } catch { return 0 }
}

// What agy's own permission rules deny, beside the PreToolUse hook
// (default-agent.mjs): its file, command and URL tools. The hook turns every
// such call down first; a call it gives no decision on (an empty answer)
// goes on to agy's own permission check, which, with no rule, asks at agy's
// prompt ("Allow access to this file?", "Run this command?") and waits for
// an approval nothing here gives. Each is a grant agy 1.5.23 takes, and
// turns the call down with "permission check failed"; edit_file is checked
// as write_file. mcp(…) is left out: the caller's tools are agy's MCP tools.
export const AGY_DENIED = ["read_file(*)", "write_file(*)", "command(*)", "execute_url(*)"]

// askingApproval is whether agy is asking at its prompt to approve one of its
// own tools: numbered choices from "1. Yes, …" to "N. No, deny …" or
// "N. No, cancel", as agy 1.5.23 draws them. Nothing here answers that.
export function askingApproval(screen) {
  return /^[ \t>]*1\.\s+Yes\b[^\n]*\n(?:[^\n]*\n){0,8}?[ \t>]*\d+\.\s+No, (?:deny|cancel)\b/m.test(String(screen ?? ""))
}

// promptKind is which prompt of its own agy stopped at, or "" when it
// isn't asking, as agy 1.5.23 and 1.5.24 draw them:
// - "approval": an approval of one of its own tools (askingApproval),
//   declined at once (decline in launch);
// - "question": its ask_question tool, which no permission rule covers:
//   "Question 1/2: …", numbered choices ending in "Write-in...",
//   "↑/↓ Navigate · … · esc Skip"; the turn ends with the question as its
//   reply and the next message answers it (answerQuestions);
// - "trust": the folder trust dialog, "Do you trust the contents of this
//   project?", which the launch settings' trustedWorkspaces keep away;
// - "choice": any other choice it draws in a turn, told by the "↑/↓
//   Navigate · …" hint at the foot of a screen that is busy (a reply's own
//   text that quotes the hint is above the prompt box, never at the foot).
//   The file and command pickers agy draws for a message's "@" or "/" ("…
//   · tab Complete") are agy reading the message, not asking.
// A screen back at agy's prompt asks nothing, whatever its text quotes.
export function promptKind(screen) {
  const s = String(screen ?? "")
  if (s.includes(READY)) return ""
  if (askingApproval(s)) return "approval"
  // a question or the trust dialog is asking while its own lines are at
  // the foot: the trust dialog stays drawn above agy's screen once it is
  // answered
  const foot = s.split("\n").filter((l) => l.trim()).slice(-4)
  if (/^[ \t]*Question \d+\/\d+:/m.test(s) && foot.some((l) => /esc (?:Skip|Back)/.test(l))) return "question"
  if (/Do you trust the contents of this project\?/.test(s) && foot.some((l) => /^[ \t>]*(?:Yes, I trust this folder|No, exit)\b/.test(l))) return "trust"
  if (!s.includes(BUSY)) return ""
  if (foot.some((l) => /^\s*↑\/↓ Navigate · /.test(l) && !l.includes("tab Complete"))) return "choice"
  return ""
}

const ASKED = {
  approval: "asked to approve one of its own tools",
  question: "asked a question of its own (its ask_question tool)",
  trust: "asked whether to trust the folder",
  choice: "asked the user to choose",
}

// waitingOnUser is what agy stopped to ask at its prompt, as an error says
// it ("asked …"), or "" when it isn't asking
export function waitingOnUser(screen) {
  return ASKED[promptKind(screen)] ?? ""
}

// choicesOf is the choices agy draws below the last line `from` matches
// (from it, `inclusive`, when it is the first choice), down to its "↑/↓
// Navigate" hint: each one's text, its number when it has one, and
// whether it is the one picked ("> ")
export function choicesOf(screen, from, inclusive = false, unnumbered = false) {
  const lines = String(screen ?? "").split("\n")
  const at = lines.findLastIndex((l) => from.test(l))
  if (at < 0) return []
  const out = []
  for (const l of lines.slice(inclusive ? at : at + 1)) {
    if (/↑\/↓ Navigate|^\s*enter (?:Submit|Confirm)/.test(l) || l.includes(BUSY) || l.includes(READY)) break
    const m = /^[ \t]*(>)?[ \t]*(?:(\d+)\.\s+)?(\S.*?)\s*$/.exec(l)
    if (m && (m[2] != null || unnumbered)) out.push({ n: m[2] ? Number(m[2]) : null, text: m[3], picked: Boolean(m[1]) })
  }
  return out
}

// questionsOf is what agy's ask_question asks, [{ question, options }]:
// the arguments of the conversation's last call of it in its transcript,
// as agy writes the call before it draws the question, else what the
// screen shows (each question, the options of the one shown)
export function questionsOf(brain, id, screen) {
  let rows = []
  try { rows = fs.readFileSync(transcriptOf(brain, id), "utf8").trimEnd().split("\n") } catch {}
  for (const line of rows.reverse()) {
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row.type !== "PLANNER_RESPONSE" || !Array.isArray(row.tool_calls)) continue
    const call = row.tool_calls.findLast((c) => c?.name === "ask_question")
    const qs = call?.args?.questions
    if (Array.isArray(qs) && qs.length && qs.every((q) => typeof q?.question === "string")) {
      return qs.map((q) => ({ question: q.question, options: Array.isArray(q.options) ? q.options.map(String) : [] }))
    }
    break
  }
  const s = String(screen ?? "")
  const shown = /^[ \t]*Question (\d+)\/\d+:\s*(.*)$/m.exec(s)
  const asked = s.split("\n").map((l) => /^\? (.+)$/.exec(l.trim())?.[1]).filter((q) => q && q !== "for shortcuts")
  const options = choicesOf(s, /^[ \t]*Question \d+\/\d+:/).filter((c) => c.n && !/^Write-in/.test(c.text)).map((c) => c.text)
  if (!asked.length && shown) asked.push(shown[2])
  return asked.map((question, i) => ({ question, options: shown && Number(shown[1]) === i + 1 ? options : [] }))
}

// questionText is agy's questions as a reply the client shows: one with
// its numbered options, several numbered, each with its options
export function questionText(qs) {
  if (qs.length === 1) return [qs[0].question, ...(qs[0].options.length ? ["", ...qs[0].options.map((o, i) => `${i + 1}. ${o}`)] : [])].join("\n")
  return [
    ...qs.map((q, i) => [`${i + 1}. ${q.question}`, ...q.options.map((o) => `   - ${o}`)].join("\n")),
    "Answer each on its own line, by its number: 1. …, 2. …",
  ].join("\n\n")
}

// answersOf splits a message into the answers to n questions: lines
// numbered 1 to n ("1. …", "2) …", "A2: …") are one each; a message that
// isn't numbered so answers the first, and each other one points to it
export function answersOf(text, n) {
  const t = String(text ?? "").trim()
  if (n <= 1) return [t]
  const mark = /^[ \t]*(?:[AQ])?(\d+)[ \t]*[.):：、][ \t]*/i
  const parts = []
  for (const line of t.split("\n")) {
    const m = mark.exec(line)
    if (m && Number(m[1]) === parts.length + 1) parts.push(line.slice(m[0].length))
    else if (parts.length) parts[parts.length - 1] += `\n${line}`
    else return [t, ...Array(n - 1).fill("See A1.")]
  }
  if (parts.length !== n) return [t, ...Array(n - 1).fill("See A1.")]
  return parts.map((p) => p.trim())
}

// declinedNote is a reply's word on the approvals agy asked for and was
// declined (decline), each with what agy asked
export function declinedNote(asked) {
  const which = asked.length === 1 ? "one of its own tools, and it was" : "its own tools, and each was"
  return [`agy asked for approval to run ${which} declined:`, ...asked.filter(Boolean)].join("\n\n")
}

// joined is a reply's words and what is added after them
export function joined(text, more) {
  return [text, more].filter(Boolean).join("\n\n")
}

// optionFor is the choice of agy's question an answer picks: an option
// by its number or its words (case and a closing stop aside), else
// "Write-in...", which takes the answer as it is
export function optionFor(answer, choices) {
  const plain = (s) => String(s).trim().toLowerCase().replace(/[.。!！]+$/, "")
  const a = plain(answer)
  const options = choices.filter((c) => c.n && !/^Write-in/.test(c.text))
  return (/^\d+$/.test(a) && options.find((c) => c.n === Number(a))) ||
    options.find((c) => plain(c.text) === a) ||
    choices.find((c) => c.n && /^Write-in/.test(c.text)) ||
    null
}

// agy's survey, drawn under its notice from agy 1.5.24 (sinsoul,
// plugins#2093): "How's the CLI experience so far? Help us improve:" and
// "[1] Good [2] Fine [3] Bad [0] Skip" under it. It is agy's ask, not what
// went wrong: in the tail, a client got it in the error's message, and no
// notice drawn above it was agy's ending.
const SURVEY_LINE = /^(?:How.s the CLI experience so far\?.*|(?:\[\d\]\s*[A-Za-z]+\s*){2,})$/

// screenTail is what agy drew last, for an error: its warning when it
// shows one ("⚠ …" up to the next rule), else the last lines; agy's
// survey left out.
export function screenTail(screen, n = 8) {
  const lines = String(screen ?? "").split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() && !l.includes(READY) && !SURVEY_LINE.test(l.trim()))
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

// agy's notice for an account Google disabled, drawn under the prompt when
// the turn's model call is refused: Google's sentence, with its status
// before it or (agy 1.5.10) without, and from agy 1.5.24 agy's own
// "Submit Appeal: https://…" line under it. Drawn with no answer, it was
// "agy answered nothing", which a stream told as a 200, and no other
// account was asked (plugins#2084, yumi233). Real agy draws the error's
// own id under the link too ("Error ID: 39886947-…-1"), and with that line
// the turn was still "agy answered nothing", a 502. The same notice, link
// and id lines agy-cli counts as agy's ending (its NOTICE_LINK_LINE and
// NOTICE_ID_LINE).
const DISABLED_NOTICE = /^⚠\s*(?:PERMISSION_DENIED \(code 403\):\s*)?This service has been disabled in this account for violation of Terms of Service\.\s*Please submit an appeal to continue using this product\.$/
const NOTICE_LINK_LINE = /^[A-Z][A-Za-z ]{0,40}: https:\/\/\S+$/
const NOTICE_ID_LINE = /^Error ID: [\w-]+$/
// agy's line under a notice of a model call it tried again and gave up on
// (#2097: "Output retries exhausted after 4 attempts")
const NOTICE_RETRIES_LINE = /^Output retries exhausted after \d+ attempts?\.?$/
const noticeEnd = (l) => NOTICE_LINK_LINE.test(l) || NOTICE_ID_LINE.test(l) || NOTICE_RETRIES_LINE.test(l)

// noticeIn is the notice what agy drew last (screenTail) is, its wrapped
// lines joined, when only agy's own lines (noticeEnd) follow it, else ""
function noticeIn(tail) {
  const lines = String(tail ?? "").split("\n").map((l) => l.trim()).filter(Boolean)
  const end = lines.findIndex(noticeEnd)
  if (end >= 0 && !lines.slice(end).every(noticeEnd)) return ""
  return (end < 0 ? lines : lines.slice(0, end)).join(" ").replace(/\s+/g, " ")
}

// disabledNotice says whether what agy drew last (screenTail) is that
// notice alone, wrapped or not, with only link and Error ID lines after it
export function disabledNotice(tail) {
  return DISABLED_NOTICE.test(noticeIn(tail))
}

// agy's notice for a model call Google's content safety filters refused,
// after agy tried it again (sinsoul, plugins#2097): "⚠ agent executor
// error: generating and executing: A response attempt was blocked by
// content safety filters: The model could not generate output because the
// input image violates Google's [Generative AI Prohibited Use policy](…)",
// then "Output retries exhausted after 4 attempts" and its Error ID. It
// was "agy answered nothing", a 502 another account was asked after,
// and the same request was refused again there.
const CONTENT_SAFETY_NOTICE = /^⚠\s*(?:agent executor error:\s*)?(?:generating and executing:\s*)?A response attempt was blocked by content safety filters\b/i
// agy's other endings, as agy-cli reads them (its QUOTA_CORES,
// CREDITS_CORE, VERIFY_CORE, BUSY_CORE, AUTH_CORES and STATUS_LINE), from
// plugins#2093. Each was "agy answered nothing", a 502, so magpie couldn't
// rest the account until its quota was back, or show Verify. Their words
// after the start vary and wrap with the terminal, so they are matched by
// their start, when agy is back at its prompt with no answer and only its
// own lines (noticeEnd) follow.
const QUOTA_NOTICE = /^⚠ (?:Individual|Third-party) quota reached\b/
const CREDITS_NOTICE = /^⚠ Your AI credits balance is too low to continue\b/
const VERIFY_NOTICE = /^⚠ Verification Required\.?$/
const BUSY_NOTICE = /^⚠ Our servers are experiencing high traffic right now\b/
const AUTH_NOTICE = /^⚠ Authentication expired\. Please log back in\.?$/
const STATUS_NOTICE = /^⚠ ([A-Z][A-Z0-9_]*) \(code (\d{3})\): ?(.*)$/
const QUOTA_DETAIL = /QUOTA_EXHAUSTED|RESOURCE_EXHAUSTED|MODEL_CAPACITY_EXHAUSTED|code 429\b/i

// resetSeconds is the time a quota notice says the quota is back ("Resets
// in 4h41m53s", Google's "Your quota will reset after 2h7m3.5s"), in whole
// seconds, as agy-cli's resetSeconds reads it
function resetSeconds(notice) {
  const m = /\b(?:Resets in|reset after) (?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)s)?/i.exec(notice || "")
  return m ? Math.ceil((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) : 0
}

// failed is a failure of the turn of the kind magpie reads (its error type)
function failed(status, kind, why) {
  return Object.assign(new Failure(status, `agy-tui: ${why}`), { kind })
}

// limited is a 429 with the reset the notice names: Retry-After, and
// resets_in_seconds on a stream's error, so magpie rests the account until
// then and asks the next one
function limited(why, notice) {
  const error = failed(429, "rate_limit_error", why)
  const reset = resetSeconds(notice)
  if (reset) Object.assign(error, { retryAfter: reset, headers: { "Retry-After": String(reset) } })
  return error
}

// noticeFailure is how the turn fails when what agy drew last (screenTail)
// is one of its ending notices alone, with agy's survey left out, or null.
export function noticeFailure(tail) {
  const notice = noticeIn(tail)
  if (!notice.startsWith("⚠")) return null
  const said = notice.replace(/^⚠\s*/, "")
  if (DISABLED_NOTICE.test(notice)) return refused(ACCOUNT_DISABLED_REFUSED)
  if (CONTENT_SAFETY_NOTICE.test(notice)) {
    // qoder's content_filter (plugins#1264): a 400 whose type magpie reads
    // as the request's refusal, so no account is rested for it
    return failed(400, "content_filter", `${said.replace(/^agent executor error:\s*(?:generating and executing:\s*)?/i, "")} — ` +
      "Google's content safety filters refused this request; sent again unchanged it is refused again, so change what was refused (an image or words in the conversation) or start a new conversation")
  }
  if (QUOTA_NOTICE.test(notice)) return limited(`Antigravity quota reached: ${said}`, said)
  if (CREDITS_NOTICE.test(notice)) return failed(429, "rate_limit_error", `Antigravity AI credits balance is too low to continue: ${said}`)
  if (VERIFY_NOTICE.test(notice)) return refused(verifyRefused(verifyLinkIn(tail), { request: true }))
  if (BUSY_NOTICE.test(notice)) return failed(503, "overloaded_error", `Antigravity has no capacity for this model now: ${said}`)
  if (AUTH_NOTICE.test(notice)) return failed(401, "authentication_error", `Antigravity authentication failed: ${said}`)
  const status = STATUS_NOTICE.exec(notice)
  if (!status) return null
  // the status Google answered, as agy-cli's #statusError gives it
  const code = Number(status[2])
  if (code === 429 || QUOTA_DETAIL.test(said)) return limited(`Antigravity quota or rate limit reached: ${said}`, said)
  if (code === 401) return failed(401, "authentication_error", `Antigravity authentication failed: ${said}`)
  if (code === 403) {
    const refusal = googleRefusal(said)
    if (refusal) return refused(refusal)
  }
  const kind = code === 403 ? "permission_error"
    : code === 404 ? "not_found_error"
    : code === 413 ? "request_too_large"
    : code === 503 || code === 529 ? "overloaded_error"
    : code >= 400 && code < 500 ? "invalid_request_error"
    : "api_error"
  // Google's region refusal (agy-cli #1416): said with what to do
  const region = /\bUser location is not supported\b/i.test(said)
    ? " — Antigravity isn't offered in every region: turn off a VPN or proxy that puts you in another one" : ""
  return failed(code >= 400 && code < 600 ? code : 502, kind, `agy stopped the turn because of an error: ${said}${region}`)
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

// Google refused the account itself: a 403 that no retry on it fixes, as
// agy-cli's refusedError says it, for magpie to ask another account
function refused(why) {
  return Object.assign(new Failure(403, `agy-tui: ${why}`, { "x-should-retry": "false" }), { kind: "permission_error", noRetry: true })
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
export async function startTurn({ agy, home, model, prompt, media = [], tools = [], signal, helper = process.env.MAGPIE_EXE, conversation = null, messages = null, place = null, scope = "", webFetch }) {
  const opts = { agy, home, model, tools, helper, conversation, place, scope, webFetch }
  const key = spareKey(opts)
  let turn = null
  const spare = await takeSpare(key)
  if (spare) {
    try {
      turn = await spare.begin({ prompt, media, signal, messages })
    } catch (error) {
      // a spare that died while it waited is started again; the
      // request's own failures are its own
      if (!error.boot || error.status === 401 || error.status === 500 || signal?.aborted) throw error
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
// which only types its message into it. A finished chat can also keep the
// terminal it just used. Both kinds share the same idle limit and pool.
const SPARE_IDLE_MS = DEFAULT_TIMEOUT_MS
const MAX_SPARES = 3
const spares = new Map()
const closingSpares = new Map()

function spareKey({ agy, home, model, tools, helper, conversation, scope = "", webFetch }) {
  return sha(JSON.stringify([agy, home, model ?? "", tools, helper ?? "", conversation ?? "", scope, webFetch ?? null]))
}

async function takeSpare(key) {
  const s = spares.get(key)
  if (!s) {
    await closingSpares.get(key)
    return null
  }
  spares.delete(key)
  clearTimeout(s.timer)
  const a = await s.started.catch((error) => { if (error?.status === 500) throw error; return null })
  if (a?.alive()) return a
  await a?.close()
  return null
}

// Track shutdown after removing the spare so a resumed chat can wait for
// the old terminal to finish with its conversation store.
function dropSpare(key) {
  const s = spares.get(key)
  if (!s) return closingSpares.get(key) ?? Promise.resolve()
  spares.delete(key)
  clearTimeout(s.timer)
  const closed = s.started.then((a) => a.close(), () => {})
  closingSpares.set(key, closed)
  const forget = () => { if (closingSpares.get(key) === closed) closingSpares.delete(key) }
  closed.then(forget, forget)
  return closed
}

function leaveSpare(key, opts, terminal, always = false) {
  if ((process.env.AGY_TUI_SPARES === "0" && !always) || spares.has(key)) return
  while (spares.size >= MAX_SPARES) dropSpare(spares.keys().next().value)
  const started = terminal ? Promise.resolve(terminal) : launch(opts)
  started.catch(() => {})
  const timer = setTimeout(() => dropSpare(key), SPARE_IDLE_MS)
  timer.unref?.()
  spares.set(key, { started, timer, conversation: opts.conversation ?? null })
  return true
}

// closeSpares ends every agy that waits for a request
export async function closeSpares() {
  await Promise.all([...closingSpares.values(), ...[...spares.keys()].map(dropSpare)])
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
async function launch({ agy, home, model, tools = [], helper = process.env.MAGPIE_EXE, conversation = null, place = null, scope = "", prepared, webFetch }) {
  if (!helper) throw new Failure(501, oldMagpie(TUI_HELPER_MAGPIE, "has a terminal for agy"))
  settleHome(home)
  mendHome(home)
  const withTools = tools.length > 0
  const clients = clientNames(tools)
  // the tools (by the name agy has them under) whose schema has a toolSummary
  const summarized = new Set(tools.filter((t) => t.inputSchema?.properties && Object.hasOwn(t.inputSchema.properties, "toolSummary")).map((t) => t.name))
  const ws = prepared?.ws ?? folderAt(place?.ws, "agy-tui-")
  let policy
  // agy's default agent, never --agent: the instructions in AGENTS.md, agy's
  // bundled skills left out, and a PreToolUse hook that denies every call of
  // agy's own tools (what the old agent's `tools: []` did); with tools, the
  // caller's are let through
  let hookEnv
  let ownHome = null
  try {
    policy = prepared?.policy ?? turnPolicy({ ws, readable: [], withTools })
    hookEnv = await writeDefaultAgentFiles(ws, {
      instructions: [policy.pdfMode ? policy.instructions : withTools ? TOOL_INSTRUCTIONS : INSTRUCTIONS,
        policy.pdfMode && withTools ? "The declared mcp_magpie_* tools remain available." : "",
        tools.some((tool) => !webFetch || !isWebFetchCall(tool.name)) ? OFFICE_PATH_HINT : ""].filter(Boolean).join("\n"),
      allowed: policy.hookAllowed,
      geminiDir: path.join(home, ".gemini"),
    })
    if (withTools) {
      ownHome = folderAt(place?.ownHome, "agy-tui-home-")
      sessionHome(home, ownHome)
    }
  } catch (error) {
    if (prepared) prepared.releaseWorkspace()
    else fs.rmSync(ws, { recursive: true, force: true })
    if (ownHome) fs.rmSync(ownHome, { recursive: true, force: true })
    if (error instanceof Refusal) throw error
    throw new Failure(500, `agy-tui couldn't ready the turn's folder: ${error.message}`)
  }
  const brain = path.join(home, ".gemini", "antigravity-cli", "brain")
  // the message, once a request gives it (begin)
  let prompt = ""
  let before
  try { before = new Set(fs.readdirSync(brain)) } catch { before = new Set() }
  // agy's logs from before it starts: its own is the one it adds
  let logsBefore
  try { logsBefore = new Set(fs.readdirSync(path.join(home, ".gemini", "antigravity-cli", "log"))) } catch { logsBefore = new Set() }

  // the folder is trusted for this session only (never saved); the
  // caller's tools run without agy asking at its prompt
  // agy's own tools denied by rule too (AGY_DENIED), so none waits at its
  // prompt for an approval
  const settings = policy.settings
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
  const [exe, ...prefix] = Array.isArray(helper) ? helper : [helper]
  const child = spawn(exe, [...prefix, "tui-helper"], { env: { ...agyEnv(ownHome ?? home), ...hookEnv }, cwd: ws, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
  // the conversations this agy has open, until it has ended
  const holds = new Map()
  let gone = false
  const opened = (id) => { if (id && !gone && !holds.has(id)) holds.set(id, hold(id)) }
  child.on("close", () => {
    gone = true
    for (const release of holds.values()) release()
    holds.clear()
  })
  opened(conversation)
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
  // whether stepBase is where this turn starts in the store (a carried-on
  // conversation's store that can't be read leaves it unknown)
  let storeBaselineKnown = true
  // A scoped terminal may run beside another one typing the same prompt.
  // The workspace in agy's store ties a new conversation to its terminal.
  const owns = (prepared ? prepared.callerScope : scope) ? (id) => {
    try {
      const dir = path.normalize(fileURLToPath(conversationWorkspace(home, id)))
      return process.platform === "win32" ? dir.toLowerCase() === ws.toLowerCase() : dir === ws
    } catch {
      return false
    }
  } : null
  const diagnostics = () => {
    let transcriptTail = ""
    if (found?.id) try {
      const rows = fs.readFileSync(transcriptOf(brain, found.id), "utf8").split("\n").slice(from?.line ?? 0)
      for (const raw of rows.slice(-12).reverse()) {
        if (!raw.trim()) continue
        const row = JSON.parse(raw)
        if ((row.type ?? row.Type) === "ERROR") transcriptTail = String(row.content ?? row.Content ?? "")
        break
      }
    } catch {}
    return { screen, transcriptTail, logTail: errorLine || ended?.error || stderr }
  }
  const look = () => {
    found = answerOf(brain, before, prompt, found?.id, from, owns) ?? (from ? { id: from.id, answer: "" } : null)
    if (found?.id) {
      claimed.add(found.id)
      opened(found.id)
    }
  }
  // what the model has said so far, its text and its thinking, from agy's
  // conversation store (live.mjs), for a stream to send as it comes
  let live
  let activeConversation = conversation
  let checkedResume = false
  // agy asked whether to trust the folder as it started (booted)
  let trustAsked = false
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
  let usageBaselineKnown = true
  const spent = async (tries = USAGE_TRIES, deferred = false) => {
    if (!usageBaselineKnown) return null
    for (let i = 0; i < tries; i++) {
      if (!found?.id) look()
      const got = found?.id ? callsAfter(home, found.id, usageAt) : null
      if (got?.calls.length) {
        usageAt = got.cursor
        if (prepared) return usageEventOf(got.calls)
        if (deferred) {
          return got.calls.reduce((total, call) => ({
            prompt_tokens: total.prompt_tokens + call.input + call.read + call.write,
            completion_tokens: total.completion_tokens + call.output,
            cached_tokens: total.cached_tokens + call.read,
            cache_write_tokens: total.cache_write_tokens + call.write,
          }), { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, cache_write_tokens: 0 })
        }
        return usageOf(got.calls)
      }
      if (i + 1 < tries) await new Promise((r) => setTimeout(r, USAGE_POLL_MS))
    }
    return null
  }

  let sawTool = false
  let localHold = null
  let localFetch = null
  const localCalls = new Map()
  const localLife = new AbortController()
  const omitLocal = (batch) => {
    if (!batch) return null
    const counts = new Map(localCalls)
    return { ...batch, calls: batch.calls.filter((key) => {
      const count = counts.get(key) ?? 0
      if (count) counts.set(key, count - 1)
      return !count
    }) }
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
        sawTool = true
        // what the model wrote before the call goes first
        pending.add(o.call.id)
        if (!found?.id) look()
        if (found?.id && storeBaselineKnown) publish(liveReply(home, found.id, stepBase))
        const call = o.call
        if (!tools.some((tool) => tool.name === call.name)) {
          pending.delete(call.id)
          send({ result: { id: call.id, content: "Tool was not offered.", isError: true } })
          continue
        }
        const fetchCall = localFetch && isWebFetchCall(call.name)
        const saved = !fetchCall && found?.id && spilledForTurn(home, tools, call, { conversationId: found.id, sessionHome: ownHome ?? home, transcriptLine: activeConversation || conversation ? from?.line : 0 })
        if (fetchCall || saved) {
          const identity = toolIdentity(call.name, call.arguments)
          if (!fetchCall) localCalls.set(identity, 1 + (localCalls.get(identity) ?? 0))
          if (found?.id) localHold = { id: found.id, line: transcriptLines(brain, found.id), text: found.answer ?? "" }
          const answer = fetchCall ? answerWebFetch(localFetch, call).then((response) => response.mcpResult) : Promise.resolve(saved)
          void answer.catch((error) => ({ content: [{ type: "text", text: error.message }], isError: true })).then((result) => {
            if (pending.delete(call.id) && !localLife.signal.aborted) {
              send({ result: { id: call.id, ...result } })
            }
            poke()
          })
        } else stop({ call })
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
  let cleaning
  const cleanup = () => cleaning ??= (async () => {
    localLife.abort()
    send({ stop: true })
    try { child.stdin.end() } catch {}
    const late = setTimeout(() => { try { child.kill("SIGKILL") } catch {} }, 5000)
    await closed
    clearTimeout(late)
    // the links in it go, never what they point to
    if (ownHome) fs.rmSync(ownHome, { recursive: true, force: true })
    if (prepared) prepared.releaseWorkspace()
    else if (!process.env.AGY_TUI_KEEP) fs.rmSync(ws, { recursive: true, force: true })
  })()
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
  // function giving the time it must hold by. agy stopping at a prompt of
  // its own ends the wait at once, its kind in the error's `asking` (the
  // answer's wait and the start's handle some), unless the wait is one
  // that answers a prompt (`answering`)
  const waitFor = (what, ok, ms, answering = false) => new Promise((resolve, reject) => {
    const end = typeof ms === "function" ? ms : ((at) => () => at)(Date.now() + ms)
    const secs = Math.round((typeof ms === "function" ? turnTimeout() : ms) / 1000)
    const check = () => {
      const kind = answering ? "" : promptKind(screen)
      if (kind) return done(() => reject(Object.assign(new Failure(502, `agy ${ASKED[kind]}, which this plugin can't answer:\n${screenTail(screen, 12)}`), { asking: kind })))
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
        send({ tools: offered(tools) })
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
      try {
        await waitFor("prompt", ready, START_MS)
      } catch (error) {
        // the settings trust the folder, so agy shouldn't ask; one that
        // does anyway waits there for the request, which asks the user
        // (begin)
        if (error.asking !== "trust") throw error
        trustAsked = true
        return
      }
      await settle()
    } catch (error) {
      const failed = classified(error, diagnostics())
      await cleanup()
      throw failed
    }
  })()
  // told to the request that begins, not before
  booted.catch(() => {})

  // what agy does after its prompt shows, before it takes a message
  async function settle() {
    // a message sent before agy listed the tools may find none of them
    if (withTools) await waitFor("tools listed", () => listed, LISTED_MS)
    // agy settles what a conversation takes of the workspace (the
    // AGENTS.md rule, the MCP servers, the hooks) by the experiments it
    // fetches once signed in, as the first message goes. One typed
    // sooner waits for them about 3s and goes without: the model has
    // agy's own tools and not the caller's, no hook turns them away, and
    // every call is refused by rule or waits at agy's prompt (agy 1.5.23,
    // measured). An agy started for a carried-on chat is at its prompt in
    // half a second, before them; its message waits, a bounded time, and
    // goes on without them if they don't come or agy couldn't fetch them.
    let fetched = false
    await waitFor("experiments", () => fetched ||= experimented(home, ws, logsBefore), experimentsTimeout()).catch((error) => {
      if (error.status !== 504) throw error
    })
  }

  // pick moves agy's highlight onto the choice `want` finds, of those
  // choicesOf reads below `from`, and presses enter
  const pick = async (what, from, want, inclusive = false) => {
    for (let i = 0; i < 16; i++) {
      const choices = choicesOf(screen, from, inclusive, what === "trust")
      const to = choices.findIndex((choice) => (what === "trust" || choice.n != null) && want(choice))
      const at = choices.findIndex((c) => c.picked)
      if (to < 0 || at < 0) throw new Failure(502, `agy's ${what} shows no choice to pick:\n${screenTail(screen, 12)}`)
      if (to === at) {
        send({ write: "\r" })
        return choices[to]
      }
      send({ write: to > at ? "\x1b[B" : "\x1b[A" })
      await waitFor(what, () => choicesOf(screen, from, inclusive, what === "trust").findIndex((c) => c.picked) !== at, KEY_MS, true)
    }
    throw new Failure(502, `agy's ${what}: the choice couldn't be reached:\n${screenTail(screen, 12)}`)
  }

  // answerQuestions answers agy's ask_question with a message: each
  // question by its option when the answer names one, else written in
  const answerQuestions = async (text) => {
    const shown = /^[ \t]*Question \d+\/(\d+):/m.exec(screen)
    const n = Number(shown?.[1]) || 1
    const answers = answersOf(text, n)
    const from = /^[ \t]*Question \d+\/\d+:/
    for (let i = 1; i <= n; i++) {
      const at = new RegExp(`^[ \\t]*Question ${i}/${n}:`, "m")
      await waitFor("question", () => at.test(screen), KEY_MS, true)
      const choice = optionFor(answers[i - 1], choicesOf(screen, from))
      if (!choice) throw new Failure(502, `agy's question takes none of its options as the answer:\n${screenTail(screen, 12)}`)
      await pick("question", from, (c) => c.n === choice.n)
      if (!/^Write-in/.test(choice.text)) continue
      await waitFor("question", () => /Your answer:/.test(screen), KEY_MS, true)
      send({ write: `\x1b[200~${answers[i - 1]}\x1b[201~` })
      await new Promise((r) => setTimeout(r, PASTE_SETTLE_MS))
      send({ write: "\r" })
    }
    await waitFor("answer to its question", () => promptKind(screen) !== "question", SUBMIT_MS, true)
  }

  // decline says no to agy's approval of one of its own tools ("No, deny
  // …", "No, cancel"), never yes: the caller's tools are the turn's, and
  // the hook (default-agent.mjs) turns agy's own down when it decides in
  // time. What agy asked, for the reply.
  const decline = async () => {
    const asked = approvalOf(screen)?.question
    if (!asked) throw new Failure(502, "agy's approval could not be identified")
    await pick("approval", /^[ \t>]*1\.\s+Yes\b/, (c) => c.n != null && /^No, (?:deny|cancel)\b/.test(c.text), true)
    await waitFor("approval declined", () => promptKind(screen) !== "approval", SUBMIT_MS, true)
    return asked
  }

  // begin types a request into this agy, its files and then its message,
  // and resolves with the turn once agy has it
  const begin = async (req) => {
    sawTool = false
    localHold = null
    localCalls.clear()
    localFetch = webFetch ? { webFetchConfig: webFetch, webFetchUses: 0, fetchSlots: fetchSlots(webFetch.limits.concurrency), get signal() { return sig ? AbortSignal.any([sig, localLife.signal]) : localLife.signal }, canReadSpilled: true } : null
    prompt = req.prompt
    const media = req.media ?? []
    live = { text: "", thinking: "", listeners: new Set() }
    watch(req.signal)
    try {
      await booted
      if (ended || cleaning) throw new Failure(502, "agy's waiting terminal has ended")
    } catch (error) {
      error.boot = true
      throw error
    }
    if (trustAsked) {
      // the request that met agy asking to trust the folder asks the user
      // in its reply, this agy waiting at the question (handle); the next
      // one, told yes, trusts it and types the first one's message
      if (!req.trust) throw Object.assign(new Failure(502, `agy ${ASKED.trust}`), { trusting: { terminal, ws, prompt: req.prompt, media } })
      try {
        await pick("trust", /Do you trust the contents of this project\?/, (c) => /^Yes, I trust this folder/.test(c.text))
        await waitFor("prompt", ready, START_MS, true)
        trustAsked = false
        await settle()
      } catch (error) {
        await cleanup()
        throw error
      }
    }
    if (conversation && !checkedResume) {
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
      checkedResume = true
    }
    if (activeConversation) {
      // what the conversation has already, before this turn's message
      from = { id: activeConversation, line: transcriptLines(brain, activeConversation) }
      // a store on disk that still can't be read leaves where this turn
      // starts unknown: nothing is streamed from it then (the transcript
      // gives the answer), never every earlier turn's reply from step 0
      const base = lastStep(home, activeConversation)
      const store = conversationDb(home, activeConversation)
      storeBaselineKnown = base !== null || !(store && fs.existsSync(store))
      stepBase = base ?? -1
      let baseline = callsAfter(home, activeConversation)
      for (let i = 0; baseline === null && i < 3; i++) {
        await new Promise((r) => setTimeout(r, USAGE_POLL_MS))
        baseline = callsAfter(home, activeConversation)
      }
      usageAt = baseline?.cursor ?? null
      usageBaselineKnown = baseline !== null
      found = { id: activeConversation, answer: "" }
      claimed.add(activeConversation)
      opened(activeConversation)
    }
    try {
      let files
      try {
        // the images and videos, in the turn's folder: agy copies each one
        // it attaches into the conversation's own (forget removes it), and
        // the folder goes with the turn
        files = req.pastes ?? writeMedia(path.join(ws, "attachments"), media)
      } catch (error) {
        throw new Failure(500, `agy-tui couldn't ready the turn's folder: ${error.message}`)
      }
      const answering = promptKind(screen) === "question"
      if (answering) {
        // agy waits at its own question, which the turn before gave the
        // user as its reply: the message is the answer. agy writes it to
        // its transcript as "A1: …", what the answer is found after. The
        // images and videos go to no question.
        prompt = "A1:"
        await answerQuestions(req.prompt)
      } else if (files.length) {
        // pasted alone, the paths are attached, as files dragged onto the
        // terminal are; the turn waits until agy shows every one attached,
        // so a path agy took for text is never sent as the message. More
        // than PASTE_LINES go in several pastes, each one waited for, as
        // agy folds a longer one into a placeholder (#2002)
        try {
          let sent = 0
          for (const paste of attachmentPastes(files)) {
            send({ write: paste })
            sent = Math.min(files.length, sent + PASTE_LINES)
            await waitFor("attachment", () => attached(screen) >= sent, attachTimeout())
          }
        } catch (error) {
          if (error.status !== 504) throw error
          throw new Failure(502, `agy didn't attach the ${files.length === 1 ? kindOf(media[0].type) : `${files.length} files`} (it shows ${attached(screen)})${screenTail(screen) ? `:\n${screenTail(screen)}` : ""}`)
        }
      }
      if (!answering) {
        send({ write: `\x1b[200~${prompt}\x1b[201~` })
        await new Promise((r) => setTimeout(r, PASTE_SETTLE_MS))
        send({ write: "\r" })
      }
      // agy has the message once it is in a turn, or its transcript has it
      // (a turn that failed at once may never draw "esc to cancel"); a
      // prompt of its own agy stops at is the answer's to meet
      await waitFor("turn", () => screen.includes(BUSY) || Boolean(answerOf(brain, before, prompt, null, from, owns)), SUBMIT_MS, true)
    } catch (error) {
      const failed = classified(error, diagnostics())
      await cleanup()
      throw failed
    }

    let until = Date.now() + turnTimeout()
    let batchStep = stepBase
    let previousCalls = []
    let usageMissing = false
    // agy takes toolSummary out of a call before it reaches the tool server
    // (tools.mjs leaves it out of required for that), so a client whose
    // tool declares one (Antigravity's run_command requires it) gets a
    // value back, as agy-cli gives one (#1174, #1990). One the call has
    // stays.
    const clientCall = (call) => {
      const name = clients.get(call.name) ?? call.name
      let args = call.arguments
      if (summarized.has(call.name) && args && typeof args === "object" && !Array.isArray(args) && !Object.hasOwn(args, "toolSummary")) {
        args = { ...args, toolSummary: name === "run_command" ? "Run command" : name }
      }
      return { ...call, name, arguments: args }
    }
    const toolStop = async (first, parallel) => {
      let batch
      let size = 1
      const identity = (call) => toolIdentity(call.name, call.arguments)
      // Give the transcript and the remaining callbacks a short chance
      // to arrive. The timeout itself is never evidence of a batch.
      for (let i = 0; i < 7; i++) {
        if (!found?.id) look()
        batch = omitLocal(toolBatchOf(brain, found?.id, batchStep, !!localFetch))
        if (batch && batch.calls.includes(identity(first))) {
          if (!parallel || batch.calls.length > MAX_PARKED || batch.calls.length === 1) break
          const queued = [first, ...stops.slice(0, batch.calls.length - 1).map((s) => s.call)]
          if (queued.length === batch.calls.length && queued.every(Boolean) &&
            JSON.stringify(queued.map(identity).sort()) === JSON.stringify([...batch.calls].sort())) {
            size = queued.length
            break
          }
        }
        if (i < 6) await new Promise((r) => setTimeout(r, USAGE_POLL_MS))
      }
      const calls = [first, ...stops.splice(0, size - 1).map((s) => s.call)]
      if (batch?.calls.includes(identity(first))) {
        batchStep = batch.step
        previousCalls = [...batch.calls]
        for (const call of calls) previousCalls.splice(previousCalls.indexOf(identity(call)), 1)
      }
      const usage = await spent()
      usageMissing = !usage
      return { calls: calls.map(clientCall), usage: usage ?? { magpie_usage_state: "unavailable" } }
    }
    const turn = {
      live,
      home,
      scope,
      // the request's chat, which the conversation is kept under once the
      // turn answers (handle gives each request's that goes on with it)
      messages: req.messages ?? null,
      binding: req.binding,
      usedTools: () => sawTool,
      chatPolicy: JSON.stringify([model, tools, webFetch]),
      // the reply's text and thinking the client has had, in the responses
      // before this one
      sent: "",
      thought: "",
      ended: false,
      next: async (parallel) => {
        while (!stops.length) await new Promise((r) => { wake = r })
        const next = stops.shift()
        if (!next.call) return next
        const position = previousCalls.indexOf(toolIdentity(next.call.name, next.call.arguments))
        const latest = position < 0 ? null : toolBatchOf(brain, found?.id, batchStep - 1, !!localFetch)
        if (latest?.step !== batchStep) {
          previousCalls = []
          return toolStop(next.call, parallel)
        }
        previousCalls.splice(position, 1)
        const late = usageMissing ? await spent(1, true) : null
        if (late) usageMissing = false
        const usage = prepared
          ? late ?? { kind: "usage", input: 0, cacheRead: 1, cacheWrite: 0, output: 0, state: "observed" }
          : { ...handoffUsage(), magpie_usage_state: "tool_handoff", ...(late ? { magpie_deferred: late } : {}) }
        return { calls: [clientCall(next.call)], usage }
      },
      // Validate the full batch before replying to any call.
      replyAll: (replies) => {
        if (!replies.every(({ id }) => pending.has(id))) return false
        until = Date.now() + turnTimeout()
        for (const result of replies) {
          pending.delete(result.id)
          send({ result })
        }
        return true
      },
      watch,
      conversation: () => found?.id,
      close: () => cleanup(),
    }

    ;(async () => {
      let last
      let polled = 0
      // a turn waiting on the client's tool has no clock: the time is the
      // client's (a parked turn has its own, parkTimeout)
      try {
        // back at its prompt with nothing in the transcript for a while:
        // the turn failed, and what agy drew says why (a quota, a refusal)
        let idleSince = 0
        // agy stopping at a prompt of its own would wait out the turn's
        // timeout, so waitFor ends the wait at once: an approval of one of
        // agy's own tools is declined and the turn goes on, its reply
        // saying so; its own question ends the turn with the question as
        // the reply, agy waiting at it for the answer (begin); any other
        // ends it with what agy drew
        const declined = []
        let flow = declineState({ withTools: tools.some((tool) => !webFetch || !isWebFetchCall(tool.name)), pdfMode: policy.pdfMode })
        let asked = false
        for (;;) try {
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
                if (found?.id && storeBaselineKnown) publish(liveReply(home, found.id, stepBase))
              }
              return false
            }
            look()
            if (found?.answer) {
              if (!localHold || answerAfterLocal(brain, localHold)) { localHold = null; return true }
              idleSince = 0
              return false
            }
            // agy's own ending notice (the account disabled, a quota, a
            // content filter…): nothing more comes
            if (noticeFailure(screenTail(screen))) return true
            idleSince ||= Date.now()
            // agy declined at its prompt calls the model no more
            return Date.now() - idleSince > (declined.length ? DECLINED_IDLE_MS : IDLE_MS)
          }, () => until)
          break
        } catch (error) {
          if (error.asking === "approval") {
            if (sig?.aborted) throw new Failure(499, "the request was cancelled")
            const approval = declineStep(flow, { kind: "approval", screen, streamed: !!(turn.sent || turn.live.text.trim()) })
            flow = approval.state
            if (approval.action?.kind === "wait") { await waitFor("approval change", () => promptKind(screen) !== "approval", KEY_MS, true); continue }
            if (approval.action?.kind === "finish") break
            if (approval.action?.kind !== "deny") throw new Failure(502, "unexpected approval state")
            declined.push(await decline())
            flow = declineStep(flow, { kind: "denied" }).state
            if (sig?.aborted) throw new Failure(499, "the request was cancelled")
            if (!flow.withTools || flow.streamed) break
            await waitFor("prompt", ready, START_MS, true)
            const decision = declineStep(flow, { kind: "ready", screen })
            flow = decision.state
            if (decision.action?.kind === "wait") continue
            if (decision.action?.kind === "finish") break
            if (decision.action?.kind !== "continue") throw new Failure(502, "unexpected continuation state")
            if (!found?.id) look()
            if (found?.id) {
              from = { id: found.id, line: transcriptLines(brain, found.id) }
              stepBase = lastStep(home, found.id) ?? stepBase
              found = { id: found.id, answer: "" }
            }
            prompt = decision.action.text
            send({ write: "\x1b[200~" + prompt + "\x1b[201~" })
            await new Promise((resolve) => setTimeout(resolve, PASTE_SETTLE_MS))
            if (sig?.aborted) throw new Failure(499, "the request was cancelled")
            send({ write: "\r" })
            idleSince = 0
            until = Date.now() + turnTimeout()
            continue
          }
          if (error.asking !== "question") throw error
          asked = true
          break
        }
        look()
        const ending = !found?.answer && !declined.length && !asked && (noticeFailure(screenTail(screen)) ?? refusalOfAgyFailure(diagnostics()))
        if (ending) throw ending
        if (!found?.answer && !declined.length && !asked) throw new Failure(502, `agy answered nothing${screenTail(screen) ? `:\n${screenTail(screen)}` : ""}`)
        // the whole of it, read before the conversation goes
        if (storeBaselineKnown && found?.id) publish(liveReply(home, found.id, stepBase))
        if (sig?.aborted) throw new Failure(499, "the request was cancelled")
        const qs = asked ? questionsOf(brain, found?.id, screen) : []
        const more = asked
          ? (qs.length ? questionText(qs) : screenTail(screen, 12))
          : declined.length && !(flow.retries && found?.answer) ? declinedNote(declined) : ""
        const base = found?.answer ?? ""
        last = { text: joined(base, more), base, more, usage: await spent() ?? { magpie_usage_state: "unavailable" } }
      } catch (error) {
        last = { error: classified(error, diagnostics()) }
      } finally {
        // The client can finish while agy waits for another message or
        // shuts down. Keep the live terminal only for this conversation.
        turn.ended = true
        if (parked.get(turn.parkedKey)?.turn === turn) takeParked(turn.parkedKey)
        watch(null)
        stop(last)
        const id = found?.id
        // A transcript-only answer can finish here before the encoder sees its stop sequence.
        const retain = !last.error && (!turn.binding?.retention || await turn.binding.retention.promise)
        const answered = Boolean(retain && resumable && last.text && CONVERSATION_ID.test(id ?? "") && turn.messages && carrying())
        if (retain && prepared && promptKind(screen) === "question" && last.text && !cleaning) {
          activeConversation = id
          holdDialogue(home, scope, turn.binding, last.text, { terminal, kind: "question" })
        } else if (answered && !policy.pdfMode) {
          activeConversation = id
          const next = { agy, home, model, tools, helper, conversation: id, scope, webFetch }
          const key = spareKey(next)
          // agy waiting at its question is kept for the answer, spares or
          // not: one started again has it cancelled
          const reused = !prepared && !ended && !cleaning && leaveSpare(key, next, terminal, promptKind(screen) === "question")
          keep(home, scope, turn.messages, id, [last.text, joined(since(turn, live.text), last.more)], prepared ? null : { ws, ownHome }, reused ? key : null, reused ? null : leaving(cleanup()), turn.binding?.history)
        } else {
          await leaving(cleanup().then(() => { if (!(last.error?.status === 401 && id === conversation)) forget(brain, id) }))
        }
      }
    })()
    return turn
  }
  const terminal = { begin, alive: () => !ended && !cleaning, close: cleanup }
  return terminal
}

// ---- turns waiting on the client's tool

// A turn that stopped at a call waits, its agy running, for the request
// that brings the call's result. A late result can still start a new turn
// using the supplied history.
const parked = new Map()

function parkedKey(home, scope, id) {
  return JSON.stringify([home, scope, id])
}

function park(calls, turn) {
  const ids = calls.map((call) => call.id)
  const key = parkedKey(turn.home, turn.scope, ids[0])
  if (parked.size >= MAX_PARKED || parked.has(key)) {
    turn.close()
    throw new Failure(503, "agy-tui cannot accept another waiting tool call")
  }
  const timer = setTimeout(() => {
    if (parked.get(key)?.turn !== turn) return
    takeParked(key)
    turn.close()
  }, parkTimeout())
  timer.unref?.()
  parked.set(key, { turn, timer, ids })
  turn.parkedKey = key
}

// The gateway can append reminders or tool images as user messages.
const NOTE_ROLES = new Set(["user", "system", "developer"])

export function resultOf(messages) {
  if (!Array.isArray(messages)) return null
  const assistant = messages.findLastIndex((m) => m?.role === "assistant")
  const start = assistant < 0 ? messages.findLastIndex((m) => m?.role !== "tool") : assistant
  const [tool, ...notes] = messages.slice(start + 1)
  if (tool?.role !== "tool") return null
  const calls = messages[assistant]?.tool_calls
  if (Array.isArray(calls) && !calls.some((call) => call?.id === tool.tool_call_id)) return null
  return { tool, notes }
}

// A parked turn holds agy's live history up to its waiting tool call; if the
// client compacted or edited the messages before that assistant message, the
// parked agy would keep serving the old history and report uncompacted usage.
export function parkedPrefixMatches(waitingMessages, messages) {
  if (!Array.isArray(waitingMessages) || !Array.isArray(messages)) return true
  const assistant = messages.findLastIndex((m) => m?.role === "assistant")
  if (assistant < 0) return false
  const prefixKey = chatKey(messages.slice(0, assistant))
  if (prefixKey === chatKey(waitingMessages)) return true
  const last = waitingMessages.at(-1)
  if (last?.role === "user" && last.content === CONTINUE_NOTE) {
    return prefixKey === chatKey(waitingMessages.slice(0, -1))
  }
  return false
}

function traceToolContinuation(request, outcome, reason, conversation) {
  if (process.env.AGY_TUI_TRACE_RESUME === "1") {
    console.error(JSON.stringify({ plugin: PROVIDER_ID, request, event: "tool_continuation", outcome, reason, conversation }))
  }
}

function takeParked(key) {
  const p = parked.get(key)
  if (!p) return null
  parked.delete(key)
  clearTimeout(p.timer)
  delete p.turn.parkedKey
  return p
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
      if (!m) throw unfit("a tool result's image goes to agy as data, not a link")
      blocks.push({ type: "image", data: m[2], mimeType: m[1] })
    } else if (part?.type) throw unfit(`a tool result's ${part.type} part can't go to agy`)
  }
  return blocks.length === 1 && blocks[0].type === "text" ? blocks[0].text : blocks
}

function contentBlocks(content) {
  return typeof content === "string" ? [{ type: "text", text: content }] : content
}

// The CLI helper replies to agy through MCP. Keep the tool's own output
// first and label the later user content as such in separate MCP blocks.
export function resultContent(tool, notes = []) {
  const raw = toolContent(tool.content)
  const content = typeof raw === "string"
    ? attachmentNotes(raw, true)
    : raw.map((block) => (block?.type === "text" ? { ...block, text: attachmentNotes(block.text ?? "", true) } : block))
  if (!notes.length) return content
  const blocks = [...contentBlocks(content)]
  for (const message of notes) {
    if (!NOTE_ROLES.has(message?.role) || (typeof message.content !== "string" && !Array.isArray(message.content))) {
      throw new Failure(400, "the tool result is followed by messages that need a new turn")
    }
    const role = message.role[0].toUpperCase() + message.role.slice(1)
    blocks.push({ type: "text", text: `[${role} message after the tool result]` }, ...contentBlocks(toolContent(message.content)))
  }
  return blocks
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

// mendHome takes out of the account's home, once a run before its first
// agy, the conversations an older seed wrote with a workspace agy can't
// parse (mendStores): from agy's lists, from the kept ones, and their
// files.
const mended = new Set()
function mendHome(home) {
  if (mended.has(home)) return
  mended.add(home)
  let ids = []
  try { ids = mendStores(home) } catch {}
  if (!ids.length) return
  const list = keptOf(home)
  let changed = false
  for (const [key, e] of list) {
    if (!ids.includes(e.id)) continue
    list.delete(key)
    changed = true
  }
  if (changed) saveKept(home, list)
  for (const id of ids) {
    dropSnapshot(home, id)
    forget(brainOf(home), id)
  }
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
// Its agy runs in the folders the turn before ran in (folderAt), so the
// model's instructions are the same each turn and its cache holds. Each is
// kept KEEP_MS from its last answer, MAX_KEPT an account (the oldest go
// first), and the list, hashes, ids and folder paths alone, is in the
// account's home, so a restart finds them.
//
// A checkpoint is lent, not taken (plugins#2014). A client can send the
// same chat twice: a side request (Hermes' background review, /btw) and
// then the chat's own next turn, or the chat after a /rewind. The one that
// carries the conversation on first has it in place; the checkpoint stays
// on the list, lent, with a snapshot of the conversation as it was then
// (snapshot.mjs). The last request to come back to it gets it: the
// conversation is put back as it was, under its own id and in its own
// folders, and carried on from there, its cache whole; the requests that
// went on from it since (the side request's) are taken off the list, so
// their next turn starts a conversation of its own. agy names the
// conversation's id and folders in the model's instructions, ahead of the
// chat, so a copy under another id (or agy's own /fork) would have no
// cache. A conversation is put back only when no agy has it open and no
// request is on its way to one; else the request starts its own, as
// before. A lent checkpoint goes once the conversation is carried on from
// the next one, with its snapshot; MAX_SNAPSHOTS an account (the oldest
// go first).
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

// chatKey is what a chat is kept under: each message's role, content,
// calls and the call it answers, nothing a client adds beside them
// (reasoning, cache marks)
export function chatKey(messages) {
  return sha(JSON.stringify(messages.map((m) => [
    m?.role === "developer" ? "system" : m?.role,
    contentKey(m?.content),
    (Array.isArray(m?.tool_calls) ? m.tool_calls : []).map((c) => [c?.id ?? "", c?.function?.name ?? "", argsKey(c?.function?.arguments)]),
    m?.tool_call_id ?? "",
  ])))
}

// replyKey is an answer as it is matched: its words, whitespace aside
const replyKey = (c) => {
  const k = contentKey(c)
  return sha((typeof k === "string" ? k : JSON.stringify(k)).replace(/\s+/g, " ").trim())
}

function saveKept(home, list) {
  const file = path.join(home, KEPT_FILE)
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify({ kept: [...list].map(([key, e]) => ({ key, id: e.id, replies: e.replies, at: e.at, place: e.place, ...(e.lent ? { lent: true } : {}) })) }), { mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch {
    try { fs.rmSync(tmp, { force: true }) } catch {}
  }
}

// dropKept ends a kept conversation, taken off the list: its snapshot, and
// once its turn's agy has gone, its spare, then its files, unless another
// on the list has them (a lent checkpoint and the turn that went on from
// it) or an agy has it open
function dropKept(home, list, e) {
  if (e.lent) dropSnapshot(home, e.id)
  const spare = e.spare
  e.spare = null
  leaving(Promise.resolve(e.ready).then(() => (spare ? dropSpare(spare) : null)).then(() => {
    if (holding.has(e.id) || [...list.values()].some((o) => o.id === e.id)) return
    forget(brainOf(home), e.id)
  }))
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
      // a lent checkpoint whose snapshot is gone has nothing to give
      if (e.lent === true && !hasSnapshot(home, e.id)) continue
      list.set(e.key, { id: e.id, replies: e.replies.filter((r) => typeof r === "string"), at: e.at, place, ...(e.lent === true ? { lent: true } : {}) })
      // never another turn's answer
      claimed.add(e.id)
    }
    const ids = new Set([...list.values()].map((e) => e.id))
    sweepSnapshots(home, new Set([...list.values()].filter((e) => e.lent).map((e) => e.id)))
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
    dropKept(home, list, e)
    changed = true
  }
  return changed
}

// keep puts an answered turn's conversation on the account's list, under
// the request's chat, with the words of the answer as the client may have
// had it, and its live terminal if there is one.
function keptKey(scope, messages) {
  const history = chatKey(messages)
  return scope ? sha(JSON.stringify([scope, history])) : history
}

function keep(home, scope, messages, id, replies, place, spare, gone, history) {
  const list = keptOf(home)
  const key = history ?? keptKey(scope, messages)
  const old = list.get(key)
  if (old) {
    list.delete(key)
    if (old.id !== id) dropKept(home, list, old)
    else if (old.lent) dropSnapshot(home, id)
  }
  const e = { id, replies: [...new Set(replies.filter(Boolean).map(replyKey))], at: Date.now(), place, spare, ready: Promise.resolve(gone).catch(() => {}) }
  list.set(key, e)
  prune(home, list)
  saveKept(home, list)
}

function carrying() {
  return process.env.AGY_TUI_CARRY !== "0"
}

// carriedOn is the kept conversation a request's chat carries on, and
// the prompt of its new messages ({ id, prompt, media, place, release }),
// or null: the chat, up to its last answer, is one a turn answered, the
// answer is the one that turn gave, and what comes after it is the user's
// alone and fits in one message. The conversation counts as open
// (holding) until release() is called, once its agy has it.
export async function carriedOn(home, messages, { agy, model, tools, scope = "", history, hint }) {
  if (!carrying() || !Array.isArray(messages)) return null
  const j = messages.findLastIndex((m) => m?.role === "assistant")
  if (j < 0) return null
  const answer = messages[j]
  const tail = messages.slice(j + 1)
  if (!tail.length || !tail.every((m) => m?.role === "user")) return null
  if (Array.isArray(answer.tool_calls) && answer.tool_calls.length) return null
  const list = keptOf(home)
  const key = history ?? keptKey(scope, messages.slice(0, j))
  const e = list.get(key)
  // one being claimed now is the other request's
  if (!e || e.claiming || !e.replies.includes(replyKey(answer.content))) return null
  const { prompt, media } = turnOf(hinted(tail, hint), Infinity)
  if (bytes(prompt) > INPUT_BUDGET) return null
  e.claiming = true
  try {
    const id = e.lent ? await restored(home, list, key, e) : await lent(home, list, key, e, { agy, model, tools, scope })
    // open from here, before anything else can come between
    return id ? { id, prompt, media, place: e.place ?? null, release: hold(id) } : null
  } finally {
    e.claiming = false
  }
}

// lent carries a kept conversation on in place, and keeps its checkpoint
// lent with a snapshot of it as it is (snapshot.mjs): its id, or null.
// The checkpoint lent before it, the one this conversation went on from,
// is the past now and goes. With no snapshot (too large, or one that
// couldn't be taken), the checkpoint is taken off the list, as before.
async function lent(home, list, key, e, { agy, model, tools, scope }) {
  for (const [k, o] of list) {
    if (k === key || o.id !== e.id || !o.lent) continue
    list.delete(k)
    dropKept(home, list, o)
  }
  // the agy of the turn that kept it gone, and its spare, when it isn't
  // one this request takes, before another agy opens the conversation
  await e.ready
  const spare = e.spare
  e.spare = null
  if (spare && spare !== spareKey({ agy, home, model, tools, helper: process.env.MAGPIE_EXE, conversation: e.id, scope })) await dropSpare(spare)
  if (!fs.existsSync(path.join(brainOf(home), e.id))) {
    if (list.get(key) === e) list.delete(key)
    saveKept(home, list)
    forget(brainOf(home), e.id)
    return null
  }
  if (list.get(key) === e && takeSnapshot(home, e.id)) {
    e.lent = true
    e.at = Date.now()
    // the oldest lent go past MAX_SNAPSHOTS
    const lentOnes = [...list].filter(([, o]) => o.lent && !o.claiming).sort((a, b) => a[1].at - b[1].at)
    for (const [k, o] of lentOnes.slice(0, Math.max(0, lentOnes.length + 1 - MAX_SNAPSHOTS))) {
      list.delete(k)
      dropKept(home, list, o)
    }
  } else if (list.get(key) === e) {
    list.delete(key)
  }
  saveKept(home, list)
  return e.id
}

// restored puts a lent checkpoint's conversation back as it was, under its
// own id, for the request that came back to it: its id, or null when it
// can't be (an agy has it open, a request is on its way to it, the
// snapshot is gone or couldn't be put back), the request then starting a
// conversation of its own as before. The turns that went on from the
// checkpoint since are taken off the list: their conversation is this one,
// as it was before them.
async function restored(home, list, key, e) {
  const id = e.id
  const since = () => [...list].filter(([k, o]) => k !== key && o.id === id)
  // their turns' agys gone first, all but the ones left waiting (spares)
  await Promise.all([e.ready, ...since().map(([, o]) => o.ready)])
  const stage = stageSnapshot(home, id)
  if (!stage) {
    if (list.get(key) === e) {
      list.delete(key)
      dropKept(home, list, e)
      saveKept(home, list)
    }
    return null
  }
  // only those spares may have it open; a turn that has it, or a request
  // on its way to it, leaves it as it is
  const waiting = [...spares].filter(([, s]) => s.conversation === id).map(([k]) => k)
  if (list.get(key) !== e || since().some(([, o]) => o.claiming) || (holding.get(id) ?? 0) > waiting.length) {
    dropStage(stage)
    return null
  }
  for (const [k, o] of since()) {
    list.delete(k)
    o.spare = null
    if (o.lent) dropSnapshot(home, o.id)
  }
  saveKept(home, list)
  await Promise.all(waiting.map(dropSpare))
  // one that still has it can't be told to let go: left as it is
  if (holding.has(id)) {
    dropStage(stage)
    return null
  }
  try {
    putBack(home, id, stage)
  } catch {
    // part way: in no state anything knows
    dropStage(stage)
    if (list.get(key) === e) list.delete(key)
    dropSnapshot(home, id)
    saveKept(home, list)
    forget(brainOf(home), id)
    return null
  }
  e.at = Date.now()
  saveKept(home, list)
  return id
}

// ---- OpenAI chat completions

function jsonError(status, message, headers = {}, type = "agy_tui_error") {
  return new Response(JSON.stringify({ error: { message, type } }), {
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
function stopped(turn, calls) {
  turn.watch(null)
  turn.sent = turn.live.text
  turn.thought = turn.live.thinking
  park(calls, turn)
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

// ---- a call written as text
//
// Until 0.1.33 a replayed chat wrote each earlier call into the model's
// own turn as "[called <name> <arguments> as <id>]" (plugins#2023), and a
// model shown many of them could write its next call the same way, as
// the end of its text, so the reply ended with no call and the client's
// agent loop stopped. Replays no longer write that, but a conversation
// seeded before keeps it for as long as it is carried on. A reply that
// ends in such lines, every one naming a tool the request offers with a
// JSON object for its arguments and an id of a call's characters, comes
// back as those calls, each with an id of its own: the one the model made
// up names no call. Anything else, a line in the middle of the text, a
// tool the request doesn't offer, arguments that aren't an object, stays
// text.
const CALLED = "[called "
const CALLED_LINE = /^\[called ([A-Za-z0-9_.:-]+) (\{.*\}) as [A-Za-z0-9_.:-]{1,128}\]$/

// offeredOf is the names of the tools a request offers the model, as the
// client calls them (mcpToolsOf's choice)
export function offeredOf(body) {
  const list = Array.isArray(body?.tools) ? body.tools : []
  const choice = body?.tool_choice
  if (choice === "none" || choice?.type === "none") return new Set()
  const selected = choice?.type === "function" ? choice.function?.name ?? choice.name : null
  return new Set(list.map((e) => (e?.function ?? e)?.name).filter((n) => typeof n === "string" && (!selected || n === selected)))
}

// textCalls is a reply that ends in calls written as text, as the text
// before them and the calls ({ text, calls }); null when it doesn't, or
// when one of those lines is not a call of an offered tool
export function textCalls(text, offered, parallel = true) {
  if (!offered?.size || typeof text !== "string") return null
  const lines = text.trimEnd().split("\n")
  const calls = []
  while (lines.length) {
    const m = CALLED_LINE.exec(lines.at(-1).replace(/\r$/, ""))
    if (!m) break
    if (!offered.has(m[1])) return null
    let args
    try { args = JSON.parse(m[2]) } catch { return null }
    if (!args || typeof args !== "object" || Array.isArray(args)) return null
    calls.unshift({ id: `call_${randomBytes(12).toString("hex")}`, name: m[1], arguments: args })
    lines.pop()
  }
  // a line before them that starts as one but isn't one leaves it all text
  if (!calls.length || lines.at(-1)?.startsWith(CALLED)) return null
  if (!parallel && calls.length > 1) return null
  return { text: lines.join("\n").trimEnd(), calls }
}

// heldFrom is where a streamed reply's text may be turning into calls
// written as text: the start of its last lines when each is one so far
// (the last one maybe still coming), with the space before them; held
// back until the reply is whole
export function heldFrom(text) {
  let at = text.length
  let end = text.length
  for (;;) {
    const start = text.lastIndexOf("\n", end - 1) + 1
    const line = text.slice(start, end)
    const maybe = end === text.length ? line.startsWith(CALLED) || CALLED.startsWith(line) : line.startsWith(CALLED)
    if (!maybe) break
    at = start
    if (start === 0) break
    end = start - 1
  }
  // and the blank space before them, which a call's text would lose
  while (at > 0 && /\s/.test(text[at - 1])) at--
  return at
}

// answered is the turn's next stop as one completion.
async function answered(id, model, turn, parallel, first, offered = new Set()) {
  const s = await (first ?? turn.next(parallel))
  if (s.error) throw s.error
  const thinking = since(turn, turn.live.thinking, turn.thought)
  const reasoning = thinking ? { reasoning_content: thinking } : {}
  if (s.calls) {
    const text = since(turn, turn.live.text)
    stopped(turn, s.calls)
    return completion(id, model, { content: text || null, ...reasoning, tool_calls: s.calls.map((call) => toolCallOf(call)) }, "tool_calls", s.usage)
  }
  const said = (turn.sent && since(turn, turn.live.text)) || (s.base ?? s.text)
  const written = s.more ? null : textCalls(said, offered, parallel)
  if (written) return completion(id, model, { content: written.text || null, ...reasoning, tool_calls: written.calls.map((call) => toolCallOf(call)) }, "tool_calls", s.usage)
  return completion(id, model, { content: s.more ? joined(said, s.more) : said, ...reasoning }, "stop", s.usage)
}

// streamOf sends the turn's reply up to its next stop as agy's model
// writes it (turn.live), each piece once; at the end, what the store has
// whole, or, with nothing read from it, the transcript's answer; at a call,
// the call.
export function streamOf(id, model, turn, parallel = true, first, offered = new Set()) {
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
      // what may be a call written as text waits for the reply's end
      // (textCalls), unless whole is said
      const send = (whole = false) => {
        const think = since(turn, live.thinking, turn.thought)
        if (think.length > thought.length && think.startsWith(thought)) {
          try { c.enqueue(enc.encode(chunk({ reasoning_content: think.slice(thought.length) }))) } catch { return }
          thought = think
          quiet = Date.now()
        }
        let full = since(turn, live.text)
        if (!whole && offered.size) full = full.slice(0, heldFrom(full))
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
        const s = await (first ?? turn.next(parallel))
        halt()
        if (s.error) throw s.error
        const written = s.calls || s.more ? null : textCalls(since(turn, live.text) || (s.base ?? s.text), offered, parallel)
        if (written) {
          // the words before the calls, what of them is still held back
          send()
          if (written.text.length > sent.length && written.text.startsWith(sent)) c.enqueue(enc.encode(chunk({ content: written.text.slice(sent.length) })))
          c.enqueue(enc.encode(chunk({ tool_calls: written.calls.map(toolCallOf) })))
          c.enqueue(enc.encode(chunk({}, "tool_calls", s.usage)))
        } else if (s.calls) {
          send(true)
          stopped(turn, s.calls)
          c.enqueue(enc.encode(chunk({ tool_calls: s.calls.map(toolCallOf) })))
          c.enqueue(enc.encode(chunk({}, "tool_calls", s.usage)))
        } else {
          send(true)
          // what agy asked or was declined goes after the words sent
          if (!sent && s.text) c.enqueue(enc.encode(chunk({ content: s.text })))
          else if (sent && s.more) c.enqueue(enc.encode(chunk({ content: `\n\n${s.more}` })))
          c.enqueue(enc.encode(chunk({}, "stop", s.usage)))
        }
        c.enqueue(enc.encode("data: [DONE]\n\n"))
      } catch (error) {
        const status = error.status ?? 502
        const kind = error.kind ?? KIND_BY_STATUS[status] ?? "api_error"
        // a failure of a kind magpie reads (the account refused, a quota
        // with its reset, a content filter) names its status, as agy-cli's
        // streamErrorOf does, for magpie to read it as that
        const refusal = { type: "agy_tui_error", kind, status, ...(error.noRetry ? { noRetry: true } : {}), ...(error.retryAfter ? { resets_in_seconds: error.retryAfter } : {}) }
        c.enqueue(enc.encode(`data: ${JSON.stringify({ error: { message: error.message, ...refusal } })}\n\n`))
      } finally {
        halt()
      }
      c.close()
    },
    cancel() { halt(); if (turn.parkedKey) takeParked(turn.parkedKey); return turn.close() },
  })
}

// ---- agy asking to trust its folder
//
// The settings agy starts with trust its folder (trustedWorkspaces), so it
// shouldn't ask. If it does anyway, the request's reply asks the user, agy
// waiting at its dialog, and the next message says: yes trusts the folder
// and types the first message in; anything else leaves it and sends
// nothing.
const trusting = new Map()
const MAX_TRUSTING = 8

// trustQuestion is the reply that asks
export function trustQuestion(ws) {
  return `agy asks whether to trust the folder it works in, ${ws}, before it reads your message. It is a new, empty folder of its own. Reply "yes" to trust it and send your message; anything else leaves it untrusted and sends nothing.`
}

export const NOT_TRUSTED = "The folder was left untrusted, and your message wasn't sent to agy."

// saysYes is whether a message says yes to trusting the folder
export function saysYes(text) {
  return /^\s*(?:1|y|yes|ok(?:ay)?|sure|trust(?: it)?|i trust(?: it| this folder)?|yes,? i trust this folder|是|是的|好|好的|可以|信任|确定)\s*[.!。！]?\s*$/i.test(String(text ?? ""))
}

function holdTrusting(home, scope, messages, t) {
  const key = JSON.stringify([home, keptKey(scope, messages)])
  trusting.get(key)?.terminal.close()
  trusting.delete(key)
  while (trusting.size >= MAX_TRUSTING) {
    const [oldest, e] = trusting.entries().next().value
    trusting.delete(oldest)
    clearTimeout(e.timer)
    e.terminal.close()
  }
  const text = trustQuestion(t.ws)
  const timer = setTimeout(() => {
    if (trusting.get(key)?.terminal !== t.terminal) return
    trusting.delete(key)
    t.terminal.close()
  }, SPARE_IDLE_MS)
  timer.unref?.()
  trusting.set(key, { ...t, reply: replyKey(text), timer })
  return text
}

// trustedNext is the waiting trust question a request's chat answers,
// taken off the list, with whether it said yes, or null
function trustedNext(home, scope, messages) {
  if (!trusting.size || !Array.isArray(messages)) return null
  const j = messages.findLastIndex((m) => m?.role === "assistant")
  const tail = messages.slice(j + 1)
  if (j < 0 || !tail.length || !tail.every((m) => m?.role === "user")) return null
  const key = JSON.stringify([home, keptKey(scope, messages.slice(0, j))])
  const e = trusting.get(key)
  if (!e || e.reply !== replyKey(messages[j].content)) return null
  trusting.delete(key)
  clearTimeout(e.timer)
  let text = ""
  try { text = turnOf(tail, Infinity).prompt } catch {}
  return { ...e, yes: saysYes(text) }
}

// told is a turn whose one stop is a reply agy didn't write
function told(text) {
  return {
    live: { text: "", thinking: "", listeners: new Set() },
    sent: "",
    thought: "",
    next: async () => ({ text, base: text, usage: { magpie_usage_state: "unavailable" } }),
    watch() {},
    close() {},
  }
}

function classified(error, diagnostics = error?.agyDiagnostics) {
  if (!diagnostics || error instanceof Refusal || (error.status != null && error.status !== 502) || error.asking || error.trusting) return error
  error.agyDiagnostics = diagnostics
  return refusalOfAgyFailure(diagnostics) ?? error
}

// The encoders share this first read; no HTTP success or SSE frame precedes it.
async function startWithFirstStop(start, parallel, signal, mayRetry, deliverThinking) {
  let authRetried = false
  for (;;) {
    let turn, listener, abort
    try {
      if (signal?.aborted) throw new Refusal(499, "the request was cancelled")
      turn = await start()
      const first = Promise.resolve(turn.next(parallel))
      const progress = new Promise((resolve, reject) => {
        listener = () => { if (since(turn, turn.live.text) || (deliverThinking && since(turn, turn.live.thinking, turn.thought))) resolve() }
        abort = () => reject(new Refusal(499, "the request was cancelled"))
        turn.live.listeners.add(listener)
        signal?.addEventListener("abort", abort, { once: true })
        if (signal?.aborted) abort()
        else listener()
      })
      const stop = await Promise.race([first, progress])
      if (stop?.error) throw stop.error
      return { turn, first }
    } catch (error) {
      const failure = classified(error)
      const retry = mayRetry && !authRetried && failure.status === 401 && !signal?.aborted &&
        !turn?.sent && !turn?.live.text && !(deliverThinking && turn?.live.thinking) && !turn?.usedTools?.()
      await turn?.close()
      if (!retry) throw failure
      authRetried = true
    } finally {
      if (listener) turn.live.listeners.delete(listener)
      if (abort) signal?.removeEventListener("abort", abort)
    }
  }
}

function respond(id, model, turn, body, first) {
  const parallel = body.parallel_tool_calls !== false
  const offered = offeredOf(body)
  if (body.stream) return new Response(streamOf(id, model, turn, parallel, first, offered), { status: 200, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } })
  return answered(id, model, turn, parallel, first, offered).then(
    (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
    (error) => jsonError(error.status ?? 502, error.message, error.headers, error.kind),
  )
}


const dialogues = new Map()

function holdDialogue(home, scope, binding, text, value) {
  const key = JSON.stringify([home, scope, binding.history, visibleKey(text)])
  const discard = (id) => {
    const entry = dialogues.get(id)
    if (!entry) return
    dialogues.delete(id)
    clearTimeout(entry.timer)
    leaving(entry.terminal.close())
  }
  discard(key)
  if (dialogues.size >= MAX_TRUSTING) discard(dialogues.keys().next().value)
  const timer = setTimeout(() => discard(key), parkTimeout())
  timer.unref?.()
  dialogues.set(key, { ...value, grants: binding.grants, origin: binding.origin, timer })
  return () => { if (dialogues.get(key)?.terminal === value.terminal) discard(key) }
}

function assistantPrefix(decoded, scope, text) {
  if (!text) return identityKey(decoded, { scope })
  const turns = [...decoded.turns]
  const last = turns.at(-1)
  const block = { type: "text", text }
  if (last?.role === "assistant") turns[turns.length - 1] = { ...last, blocks: [...last.blocks, block] }
  else turns.push({ role: "assistant", blocks: [block] })
  return identityKey({ ...decoded, turns }, { scope })
}

function messageSteps(turn, decoded, scope, first) {
  const { live } = turn
  const retention = turn.binding?.retention
  let wake
  const notify = () => { wake?.(); wake = null }
  let finished = false
  const events = async function* () {
    let final, text = "", thought = "", usageSent = false
    live.listeners.add(notify)
    void (first ?? turn.next(decoded.controls.parallel)).then((stop) => { final = stop; notify() }, (error) => { final = { error }; notify() })
    try {
      for (;;) {
        if (final?.error) throw final.error
        if (retention && !usageSent && final?.usage?.kind === "usage") {
          usageSent = true
          yield final.usage
        }
        const thinking = since(turn, live.thinking, turn.thought)
        if (decoded.controls.thinking?.type !== "disabled" && thinking.startsWith(thought) && thinking.length > thought.length) {
          const delta = thinking.slice(thought.length)
          thought = thinking
          yield { kind: "thinking", delta }
        }
        const raw = since(turn, live.text)
        const full = raw
        if (full.startsWith(text) && full.length > text.length) {
          const delta = full.slice(text.length)
          text = full
          yield { kind: "text", delta }
        }
        if (final) {
          if (final.error) throw final.error
          // A live update may have arrived while the consumer was pulling a delta.
          if (live.text !== turn.sent && since(turn, live.text).startsWith(raw) && since(turn, live.text).length > raw.length) continue
          break
        }
        if (since(turn, live.text) !== raw || since(turn, live.thinking, turn.thought) !== thinking) continue
        await new Promise((resolve) => { wake = resolve })
      }
      live.listeners.delete(notify)
      const tools = Boolean(final.calls?.length)
      if (tools) {
        const calls = final.calls.map((call) => ({ id: call.id, name: call.name, input: call.arguments ?? {} }))
        turn.binding.batch = calls
        turn.binding.prefix = assistantPrefix(decoded, scope, text)
        yield { kind: "tools", calls }
        stopped(turn, final.calls)
      } else {
        const suffix = !text ? (turn.sent && since(turn, live.text)) || final.text || "" : final.more ? "\n\n" + final.more : ""
        if (suffix) yield { kind: "text", delta: suffix }
      }
      if (!usageSent) yield final.usage?.kind === "usage" ? final.usage : usageEventOf(null)
      finished = true
      yield { kind: "end", stop: tools ? "tool_use" : "end_turn" }
    } finally {
      live.listeners.delete(notify)
      if (!finished) {
        if (turn.parkedKey) takeParked(turn.parkedKey)
        await turn.close()
      }
    }
  }()
  return {
    [Symbol.asyncIterator]() { return this },
    next: () => events.next(),
    return() {
      retention?.resolve(finished)
      if (!finished) { if (turn.parkedKey) takeParked(turn.parkedKey); void turn.close(); notify() }
      return events.return()
    },
  }
}

// Reconstruct the original wire user's grant, not the merged turn or the tool-result tail.
function sameGrants(decoded, messages, binding) {
  if (decoded.turns[binding.origin]?.role !== "user") return false
  let turn = -1, offset = 0, grants = []
  for (const [index, message] of messages.entries()) {
    if (message.role !== messages[index - 1]?.role) { turn++; offset = 0 }
    if (turn > binding.origin) break
    const count = Array.isArray(message.content) ? message.content.length : 1
    if (turn === binding.origin) {
      grants = decoded.turns[turn].blocks.slice(offset, offset + count)
        .filter((block) => block.type === "asset" && decoded.assets.get(block.ref).kind === "pdf")
        .map(({ ref }) => [ref, decoded.assets.get(ref).sha256])
    }
    offset += count
  }
  return isDeepStrictEqual(grants, binding.grants)
}

function requirements(forced, format) {
  const lines = []
  if (forced?.mode === "any") lines.push("Call one of the declared tools before answering.")
  if (forced?.mode === "tool") lines.push(`Call the declared tool ${forced.name} before answering.`)
  if (format) lines.push("Return only JSON matching this schema, without code fences:\n" + JSON.stringify(format.type === "json_schema" && format.schema ? format.schema : format))
  const hint = lines.join("\n")
  if (bytes(hint) > INPUT_BUDGET) throw badRequest("the turn instructions exceed the paste budget")
  return hint
}

function hinted(messages, hint) {
  if (!hint) return messages
  const last = messages.at(-1)
  const content = typeof last.content === "string" ? last.content + "\n\n" + hint : [...(last.content ?? []), { type: "text", text: hint }]
  return [...messages.slice(0, -1), { ...last, content }]
}

async function handleMessages(home, body, { agyModel, callerScope, id, signal, fetchEnabled, imageLimits, helper, agyPath }) {
  const decoded = decodeMessages(body)
  if (decoded.newUserTurn === null || body.messages.at(-1).content.length === 0) throw badRequest("a nonempty turn and a user message are required")
  const cat = catalog(decoded.tools, decoded.controls.toolChoice, decoded.controls.parallel, { hostedFetch: fetchEnabled })
  const client = cat.helper.map((tool) => ({ ...tool, client: cat.nameMap.toWire.get(tool.name) }))
  const hosted = cat.hostedFetchDeclared && decoded.controls.toolChoice.type !== "none" && decoded.tools
    .map((tool) => buildHostedTool(tool)?.config)
    .find((config) => config && (cat.forced?.mode !== "tool" || config.name === cat.forced.name))
  const { tools, config: webFetch } = toolsWithWebFetch(client, { enabled: !!hosted, toolChoice: decoded.controls.toolChoice })
  if (hosted && webFetch) {
    Object.assign(webFetch, hosted, { name: WEB_FETCH_TOOL_NAME, maxUses: Math.min(hosted.maxUses ?? Infinity, webFetch.limits.maxUses) })
  }
  const forced = cat.forced?.mode === "tool" ? { ...cat.forced, name: hosted ? WEB_FETCH_TOOL_NAME : cat.nameMap.toHelper.get(cat.forced.name) } : cat.forced
  const hint = requirements(forced, decoded.controls.format)
  const scope = "m1:" + sha(JSON.stringify([callerScope, decoded.model, agyModel, cat.policyKey, fetchEnabled, webFetch, imageLimits.perDoc, imageLimits.perTurn]))
  const binding = { history: identityKey(decoded, { scope }), origin: decoded.newUserTurn, grants: decoded.readablePdfIds.map((ref) => [ref, decoded.assets.get(ref).sha256]) }
  const stopSequences = decoded.controls.stopSequences
  if (stopSequences.length) binding.retention = Promise.withResolvers()
  const encode = (turn, first) => encodeReply({ id, model: decoded.model, stream: decoded.controls.stream, signal }, messageSteps(turn, decoded, scope, first),
    { stopSequences, onStopSequence: () => { binding.retention?.resolve(false); void turn.close() } })
  const assistant = decoded.turns.findLastIndex((turn) => turn.role === "assistant")
  const tail = decoded.turns.at(-1)
  const afterAssistant = assistant >= 0 && assistant === decoded.turns.length - 2 && tail.role === "user"
  const previous = afterAssistant ? identityKey(decoded, { scope, upTo: [assistant, 0] }) : null
  const previousBlocks = afterAssistant ? decoded.turns[assistant].blocks : []
  const results = afterAssistant ? tail.blocks.filter((block) => block.type === "tool_result") : []
  const firstCall = previousBlocks.findIndex((block) => block.type === "tool_use")
  const calls = previousBlocks.filter((block) => block.type === "tool_use").map(({ id, name, input }) => ({ id, name, input }))
  const key = results.map((block) => parkedKey(home, scope, block.toolUseId)).find((candidate) => parked.has(candidate))
  const waiting = key && parked.get(key)?.turn
  const compatible = !binding.grants.length && waiting && !waiting.ended && firstCall >= 0 && previousBlocks.slice(firstCall).every((block) => block.type === "tool_use") &&
    results.length === tail.blocks.length && calls.length === results.length && calls.every((call) => results.some((result) => result.toolUseId === call.id)) &&
    waiting.binding?.prefix === identityKey(decoded, { scope, upTo: [assistant, firstCall] }) &&
    isDeepStrictEqual(calls, waiting.binding.batch) && sameGrants(decoded, body.messages, waiting.binding)
  if (!/^gemini-/i.test(decoded.model) && [...decoded.assets.values()].some((asset) => asset.kind === "pdf")) throw shapeRefusal("only Gemini takes PDF documents")
  for (const asset of decoded.assets.values()) {
    if (asset.kind === "pdf" && !asset.bytes?.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw shapeRefusal("document data is not a PDF")
  }
  if (signal?.aborted) throw new Refusal(499, "the request was cancelled")
  const ws = folderAt(null, "agy-tui-")
  let handling = true, terminalHeld = false, carried
  const releaseWorkspace = () => {
    terminalHeld = false
    if (!handling) fs.rmSync(ws, { recursive: true, force: true })
  }
  try {
    const rendered = stageAssets(decoded, new Set(decoded.readablePdfIds), ws, { imagesPerDoc: imageLimits.perDoc, imagesPerTurn: imageLimits.perTurn })
    const readable = [...new Set(decoded.readablePdfIds.map((ref) => rendered.get(ref)?.readable))]
    const policy = turnPolicy({ ws, readable, withTools: tools.length > 0 })
    const messages = continued(legacyView(decoded, rendered))
    const promptMessages = hinted(messages, hint)
    let paste
    try { paste = turnOf(promptMessages, INPUT_BUDGET, true) } catch (error) { if (!error.long) throw error }
    if (waiting && parked.get(key)?.turn === waiting) {
      if (compatible && (!hint || paste)) {
        const { tool, notes } = resultOf(promptMessages)
        const replies = [tool, ...notes].map((message) => ({ id: message.tool_call_id, content: resultContent(message, []), isError: message.is_error === true }))
        takeParked(key)
        if (waiting.replyAll(replies)) {
          waiting.binding.history = binding.history
          waiting.binding.retention = binding.retention
          waiting.messages = messages
          waiting.watch(signal)
          return await encode(waiting)
        }
      } else takeParked(key)
      await waiting.close()
    }
    if (!policy.pdfMode && afterAssistant && previousBlocks.every((block) => ["text", "thinking"].includes(block.type)) && tail.blocks.length && tail.blocks.every((block) => block.type === "text")) {
      const question = previousBlocks.filter((block) => block.type === "text").map((block) => block.text).join("")
      const dialogueKey = JSON.stringify([home, scope, previous, visibleKey(question)])
      const entry = dialogues.get(dialogueKey)
      if (entry && sameGrants(decoded, body.messages, entry)) {
        dialogues.delete(dialogueKey)
        clearTimeout(entry.timer)
        const answer = tail.blocks.map((block) => block.text).join("\n")
        if (entry.kind === "trust" && !saysYes(answer)) {
          await entry.terminal.close()
          return await encode(told(NOT_TRUSTED))
        }
        binding.grants = entry.grants
        binding.origin = entry.origin
        return await encode(await entry.terminal.begin({ messages, signal, binding, prompt: entry.kind === "trust" ? entry.prompt : turnOf(hinted([{ role: "user", content: answer }], hint), INPUT_BUDGET).prompt,
          pastes: entry.pastes ?? [], media: entry.media ?? [], trust: entry.kind === "trust" }))
      }
    }
    const agy = agyPath ?? findAgy()
    if (!agy) throw new Refusal(503, "agy CLI not found on this machine")
    const refusal = await agyRefusal(agy)
    if (refusal) throw new Refusal(503, refusal)
    const resumable = (await agyHelp(agy)).includes("--conversation")
    if (!binding.grants.length && previous && resumable) carried = await carriedOn(home, messages, { agy, model: agyModel, tools, scope, history: previous, hint })
    if (!carried && (!paste || paste.cut) && resumable && process.env.AGY_TUI_SEED !== "0") carried = seedOf(home, promptMessages)
    paste = carried ?? paste ?? turnOf(promptMessages, INPUT_BUDGET, true)
    const paths = new Map()
    for (const [ref, asset] of rendered) {
      if (asset.paste) {
        const original = decoded.assets.get(ref)
        paths.set(original.mime + ":" + original.sha256, asset.paste)
      }
      for (const image of asset.images ?? []) paths.set(image.mime + ":" + image.sha256, image.file)
    }
    const pastes = paste.media.map(({ type, data }) => {
      const file = paths.get(type + ":" + sha(data))
      if (!file) throw new Refusal(500, "missing staged media")
      return file
    })
    const start = async () => {
      let terminal
      terminalHeld = true
      try {
        terminal = await launch({ agy, home, model: agyModel, tools, helper, scope, conversation: carried?.id, webFetch, prepared: { ws, policy, callerScope, releaseWorkspace } })
        return await terminal.begin({ prompt: paste.prompt, media: paste.media, pastes, messages, signal, binding })
      } catch (error) {
        if (terminal && error.trusting && !policy.pdfMode) {
          const question = trustQuestion(ws)
          const discard = holdDialogue(home, scope, binding, question, { terminal, kind: "trust", prompt: paste.prompt, pastes, media: paste.media })
          return { ...told(question), close: discard }
        }
        if (terminal) await terminal.close()
        else releaseWorkspace()
        throw error
      }
    }
    const { turn, first } = await startWithFirstStop(start, decoded.controls.parallel, signal, !results.length, decoded.controls.thinking?.type !== "disabled")
    return await encode(turn, first)
  } catch (error) {
    binding.retention?.resolve(false)
    throw classified(error)
  } finally {
    carried?.release?.()
    handling = false
    if (!terminalHeld) releaseWorkspace()
  }
}

export async function handle(home, input, init = {}, runtime = {}) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url || ""
  let pathname
  try { pathname = new URL(url, "agy-tui://local").pathname } catch {}
  const messagesRoute = pathname === "/messages" || pathname === "/v1/messages"
  if (!messagesRoute && pathname !== "/chat/completions" && pathname !== "/v1/chat/completions") return jsonError(404, "unknown agy-tui endpoint")
  const fail = (status, message, headers) => messagesRoute ? errorResponse(new Refusal(status, message, { headers })) : jsonError(status, message, headers)
  if ((init.method ?? input?.method ?? "POST").toUpperCase() !== "POST") return fail(405, "POST required")
  const signal = init.signal ?? input?.signal
  const id = (messagesRoute ? "msg_" : "chatcmpl-") + randomBytes(12).toString("hex")
  const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined) ?? {})
  const caller = headers.get("x-magpie-caller-id") ?? ""
  const session = headers.get("x-magpie-session") || headers.get("x-magpie-conversation") || ""
  const subagent = headers.get("x-magpie-subagent") ?? ""
  if (process.env.AGY_TUI_REQUIRE_CALLER === "1" && !caller) {
    return fail(403, "agy-tui shared mode requires an authenticated Magpie gateway caller key")
  }
  let scope = caller || session || subagent ? sha(JSON.stringify([caller, session, subagent])) : ""
  if (!home) return fail(401, "agy-tui: no account; sign in again", { "X-Magpie-Sign-In": "expired" })
  if (!fs.existsSync(tokenFile(home))) return fail(401, "agy-tui: the account's agy is signed out; sign in again", { "X-Magpie-Sign-In": "expired" })
  let body
  try {
    const raw = init.body != null ? (typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body)) : await input.text()
    body = JSON.parse(raw)
    if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("expected a request object")
  } catch { return fail(400, "expected a JSON request object") }
  const model = String(body.model ?? "")
  // the level of a model listed with its levels as variants, as the
  // agent asked (efforts.mjs); a level's own id is run as it is
  const said = headers.get("x-magpie-effort") ?? ""
  const agyModel = agyModelOf(model, (modelLists.get(home) ?? readModelList(home))?.list, body, said)
  const fetchEnabled = runtime.fetchEnabled ?? nativeWebFetchEnabled(process.env)
  if (messagesRoute) {
    try { return await handleMessages(home, body, { callerScope: scope, agyModel, id, signal, fetchEnabled, imageLimits: runtime.imageLimits ?? imageLimitsOf(), helper: runtime.helper, agyPath: runtime.agyPath }) }
    catch (error) { return errorResponse(error, { started: false }) }
  }
  if (fetchEnabled) scope = "chat-fetch:" + scope
  let tools, webFetch, hint
  try {
    if (!Array.isArray(body.messages) || !body.messages.some((message) => message.role === "user") || (Array.isArray(body.messages.at(-1)?.content) && !body.messages.at(-1).content.length)) throw badRequest("a nonempty turn and a user message are required")
    if (body.tools !== undefined && !Array.isArray(body.tools)) throw badRequest("tools must be an array")
    if (body.tools?.some((entry) => entry?.type && entry.type !== "function")) throw shapeRefusal("agy-tui offers function tools only")
    const { tools: client, forced } = chatCatalogOf(body)
    if (body.tool_choice?.type === "function" && !forced) throw badRequest("tool_choice names a tool the request doesn't declare")
    const options = toolsWithWebFetch(client, { enabled: fetchEnabled && !forced, toolChoice: body.tool_choice })
    hint = requirements(forced?.mode === "tool" ? { ...forced, name: client[0].name } : forced)
    if (forced) scope = "chat-choice:" + sha(JSON.stringify([scope, forced]))
    tools = options.tools
    webFetch = options.config
    const preview = turnOf(body.messages, Infinity)
    if (preview.media.some((media) => kindOf(media.type) === "video") && !model.startsWith("gemini-")) throw shapeRefusal("only Gemini takes video")
  } catch (error) { return fail(error.status ?? 400, error.message, error.headers) }
  // Chat translation can put a user message immediately after a tool result.
  const continuation = resultOf(hinted(body.messages, hint))
  if (continuation) {
    const { tool: result, notes } = continuation
    const noteAt = notes.findIndex((message) => message?.role !== "tool")
    const results = [result, ...(noteAt < 0 ? notes : notes.slice(0, noteAt))]
    const keys = results.map((message) => parkedKey(home, scope, message.tool_call_id))
    const key = keys.find((candidate) => parked.has(candidate))
    const entry = key && parked.get(key)
    const waiting = entry?.turn
    if (waiting && !waiting.ended && !waiting.binding && waiting.chatPolicy === JSON.stringify([agyModel, tools, webFetch])) {
      const prefixMatches = parkedPrefixMatches(waiting.messages, body.messages)
      let replies
      if (prefixMatches) {
        try {
          if (results.length === entry.ids.length && entry.ids.every((id) => results.some((message) => message.tool_call_id === id))) {
            const trailing = notes.slice(results.length - 1)
            replies = results.map((message, i) => ({
              id: message.tool_call_id,
              content: resultContent(message, i === results.length - 1 ? trailing : []),
              isError: message.is_error === true,
            }))
          }
        } catch {
          // A fresh prompt can carry content the MCP reply cannot, such as video.
        }
      }
      takeParked(key)
      if (replies && waiting.replyAll(replies)) {
        waiting.messages = body.messages
        waiting.watch(signal)
        traceToolContinuation(id, "resumed", undefined, waiting.conversation())
        return respond(id, model, waiting, body)
      }
      traceToolContinuation(
        id,
        "replay",
        !prefixMatches
          ? "history_changed"
          : replies
            ? "tool_call_no_longer_pending"
            : "unsupported_or_incomplete_tool_results",
      )
    } else {
      traceToolContinuation(id, "replay", "no_matching_parked_turn")
    }
    waiting?.close()
  }
  const agy = runtime.agyPath ?? findAgy()
  if (!agy) return jsonError(503, `agy CLI not found on this machine: ${AGY_MANUAL}`)
  const refusal = await agyRefusal(agy)
  if (refusal) return jsonError(503, refusal)
  let carried = null
  let messages = null
  let release = null
  try {
    // Chat tools have already passed the same pre-launch boundary.
    messages = continued(body.messages)
    const promptMessages = hinted(messages, hint)
    const trust = trustedNext(home, scope, messages)
    if (trust && !trust.yes) {
      trust.terminal.close()
      return respond(id, model, told(NOT_TRUSTED), body)
    }
    if (trust) return respond(id, model, await trust.terminal.begin({ prompt: trust.prompt, media: trust.media, signal, messages, trust: true }), body)
    const resumable = (await agyHelp(agy)).includes("--conversation")
    let paste = null
    const rebuild = () => {
      try {
        paste = turnOf(promptMessages, INPUT_BUDGET, true)
      } catch (error) {
        if (!error.long || !resumable || process.env.AGY_TUI_SEED === "0") throw error
      }
      if (resumable && (!paste || paste.cut) && process.env.AGY_TUI_SEED !== "0") {
        const seeded = seedOf(home, promptMessages)
        if (seeded) return seeded
      }
      paste ??= turnOf(promptMessages, INPUT_BUDGET, true)
      return null
    }
    const start = async (c) => {
      const { prompt, media } = c ?? paste
      // agy attaches a video for any model, but only Gemini's see one
      if (media.some((m) => kindOf(m.type) === "video") && !/^gemini-/.test(model)) throw unfit(`${model || "this model"} takes no video; a Gemini model does`)
      return startTurn({ agy, home, model: agyModel, prompt, media, tools, signal, helper: runtime.helper, conversation: c?.id ?? null, place: c?.place ?? null, messages, scope, webFetch })
    }
    // Local state is an optimization. A different worker can start from
    // the request history alone, even if agy has lost a retained session.
    carried = resumable ? await carriedOn(home, messages, { agy, model: agyModel, tools, scope, hint }) : null
    release = carried?.release ?? null
    carried ??= rebuild()
    for (;;) {
      try {
        const opened = await startWithFirstStop(() => start(carried), body.parallel_tool_calls !== false, signal, !continuation, true)
        return await respond(id, model, opened.turn, body, opened.first)
      } catch (error) {
        if (!carried || !error.ignored) throw error
        const previous = carried
        carried = null
        forget(brainOf(home), previous.id)
        // Rebuild once from the full request if the old session vanished.
        // If agy also ignores a newly seeded store, use the prompt it takes.
        if (!previous.seeded) carried = rebuild()
        else paste ??= turnOf(promptMessages, INPUT_BUDGET, true)
      }
    }
  } catch (error) {
    if (error.trusting) return respond(id, model, told(holdTrusting(home, scope, messages, error.trusting)), body)
    // a conversation taken for a turn that never began is in a state
    // nothing knows
    const failure = classified(error)
    if (carried && failure.status !== 401) forget(brainOf(home), carried.id)
    return jsonError(failure.status ?? 502, failure.message, failure.headers, failure.kind)
  } finally {
    // its agy has it open now, or never will
    release?.()
  }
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
    ...(/^(?:gemini-|claude-)/.test(m.id) ? { attachment: true, input: { text: true, image: true, video: m.id.startsWith("gemini-"), audio: false, pdf: m.id.startsWith("gemini-") }, output: { text: true } } : { input: { text: true, pdf: false } }),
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

export const AgyTuiPlugin = async (input = {}, pluginOptions = {}) => ({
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
        fetch: (url, init) => handle(home, url, init, {
          fetchEnabled: nativeWebFetchEnabled(process.env, { magpieOption: input.magpie?.option?.(PROVIDER_ID, NATIVE_WEB_FETCH_OPTION), pluginOptions }),
          imageLimits: imageLimitsOf(process.env, { magpieOptions: {
            office_images_per_doc: input.magpie?.option?.(PROVIDER_ID, "office_images_per_doc"),
            images_per_turn: input.magpie?.option?.(PROVIDER_ID, "images_per_turn"),
          }, pluginOptions }),
        }),
      }
    },
  },
  config: async (cfg) => {
    cfg.provider ??= {}
    const was = cfg.provider[PROVIDER_ID] ?? {}
    cfg.provider[PROVIDER_ID] = { ...was, npm: NPM, name: was.name || PROVIDER_NAME }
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
