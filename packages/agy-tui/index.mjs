import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { startLogin } from "./login.mjs"
import { writeDefaultAgentFiles } from "./default-agent.mjs"
import { agyHasUsageSubcommand, agyTooOld, MIN_AGY_VERSION, oldAgyError, USAGE_SUBCOMMAND_AGY_VERSION } from "./agy-version.mjs"
import { agyCandidates, agySpawnSpec } from "./platform.mjs"
import { AGY_MANUAL as AGY_INSTALL, freshenAgy, installAgy, keepAgyCurrent, outdatedAgy, pickAgy } from "./install.mjs"
import { conversationDb, conversationWorkspace, liveReply, callsAfter, usageOf, lastStep, modelStepStatus, finishedStep } from "./live.mjs"
import { canSeed, chunks, experimentsState, logMarks, mendStores, pruneSummaryStore, pruneSummaryStoreOffThread, resumed, turnLog, writeConversation } from "./seed.mjs"
import { RENEWAL_STALLED, stalledRenewal } from "./renewal.mjs"
import { MAX_SNAPSHOTS, dropSnapshot, dropStage, hasSnapshot, putBack, stageSnapshot, stageSnapshotOffThread, sweepSnapshots, takeSnapshot, takeSnapshotOffThread } from "./snapshot.mjs"
import { chatRequestsSearch, isHostedSearchTool, mcpToolsOf, unfit } from "./tools.mjs"
import { removeTempDir, sweepTempDirs } from "./tempdirs.mjs"
import { existingSteps, formatSearchCard, readSearchSteps } from "./search.mjs"
import { bareName, clientNames, MCP_SERVER, offered } from "./tool-names.mjs"
import { agyModelOf, foldModels } from "./efforts.mjs"
import { readUsage } from "./usage.mjs"
import { readTokenText, signedIn } from "./account.mjs"
import { ACCOUNT_DISABLED_REFUSED, agyRefusal as googleRefusal, isEligibilityRefusal, VERIFY_ADVICE, verifyLinkIn, verifyRefused } from "./usage-report.mjs"
import { IMAGE_MODEL_ID, handleImageFetch, imageModelEntry, imageRoute } from "./image.mjs"
import {
  cloakUser,
  DEFAULT_SLASH_COMMANDS,
  defuseSlashCommands,
  outgoing,
  restoreSlashCommands,
  REWORDED,
  TURNED_AWAY,
  turnsAway,
  USER_TURNED_AWAY,
} from "./cloak.mjs"
import { strangersPath } from "./unc.mjs"

export {
  IMAGE_MODEL_ID,
  imageModelEntry,
  imageRoute,
  cloakUser,
  DEFAULT_SLASH_COMMANDS,
  defuseSlashCommands,
  outgoing,
  restoreSlashCommands,
  REWORDED,
  TURNED_AWAY,
  turnsAway,
  USER_TURNED_AWAY,
}

// agy-tui: Antigravity's models through agy's own interactive mode. Each
// request starts the real `agy` TUI in a terminal magpie gives it (`magpie
// tui-helper`, internal/tuihelper), types the conversation into its prompt
// as a person would paste it, and reads the answer from the transcript agy
// writes. Nothing here speaks to Google: agy does, as it does for anyone
// at its prompt.
//
// Each account has a home of its own (accountsDir), where agy keeps its
// sign-in as a file (agyEnv's AGY_CLI_FORCE_FILE_TOKEN_STORAGE), so the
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
// with the caller's tools: agy's own stay off, and the caller's come as
// functions agy names mcp_tools_<name> (its MCP server's name and the
// tool's), each the tool the conversation calls <name>. This text goes to
// Google as a workspace rule, so it names nothing but agy and the tools.
const MCP_FUNCTIONS = `mcp_${MCP_SERVER}_*`
const TOOL_INSTRUCTIONS = `The user's tools are given to you as ${MCP_FUNCTIONS.slice(0, -1)}<name>: each is the tool the conversation calls <name>, run on the user's computer. Call them when the task needs one.`
// An agy started with a conversation that has anything in it (--conversation:
// a chat carried on, or a long one seeded) tells its model, before the
// message, "[Notice] All your subagents and background tasks have been
// stopped due to server restart ...". agy 1.5.32 goes by the conversation
// having steps, not by anything having run, so nothing left in its store
// keeps the notice away. It is about that agy alone: the user's tools, and
// the subagents and commands the model started with them, run on in the
// client. Models took it for theirs, and stopped or started again work that
// was going well (distinceeeee on X).
const RESTART_NOTE = "A notice that your subagents and background tasks have been stopped due to a server restart is about agy's own process only: the user's tools, and any work started with them, were not stopped by it, so don't stop or start any of that work again because of it."
const nativeSearchOn = () => !/^(?:0|false|off|no)$/i.test(process.env.AGY_TUI_NATIVE_SEARCH || "")

// noticeNote: false for a conversation that began before RESTART_NOTE was
// in this text, which goes on with the words it began with (launch).
export function sessionInstructions(withTools, pdfDir, noticeNote, search = false) {
  if (!withTools) {
    if (pdfDir && search) {
      return `Every tool is turned off in this session except read_file (enabled only to read the attached document files under ${pdfDir}) and search_web (which searches the web when the user's request needs it). Read any attached document with read_file before answering.`
    }
    if (search) {
      return "Every tool is turned off in this session except search_web, which searches the web when the user's request needs it."
    }
    return pdfDir
      ? `Answer in text. Every tool is turned off in this session except read_file, which is enabled only to read the attached document files under ${pdfDir}. Read any attached document with read_file before answering.`
      : INSTRUCTIONS
  }
  let own
  if (pdfDir && search) {
    own = `agy's own tools are turned off in this session except read_file (enabled only to read the attached document files under ${pdfDir}) and search_web (which searches the web when the user's request needs it). Read any attached document with read_file before answering.`
  } else if (search) {
    own = "agy's own tools are turned off in this session except search_web, which searches the web when the user's request needs it."
  } else if (pdfDir) {
    own = `agy's own tools are turned off in this session except read_file, which is enabled only to read the attached document files under ${pdfDir}. Read any attached document with read_file before answering.`
  } else {
    own = "agy's own tools are turned off in this session."
  }
  return [own, TOOL_INSTRUCTIONS, ...(noticeNote ? [RESTART_NOTE] : [])].join(" ")
}

// What agy 1.5's footer says: waiting for a message, and in a turn.
// the turns whose agy is on its way out, after their client had the end
const going = new Set()
const leaving = (p) => {
  going.add(p)
  return p.finally(() => going.delete(p))
}

// closing is the turns told to end (close) that haven't yet, by the
// conversation they have open. A call given up on, its room taken by
// another (park), leaves its agy with the conversation until it has gone;
// a message that comes back to the conversation meanwhile waits for it
// (restored), else it would find it open and start one of its own, the
// whole chat typed in again (plugins#2999).
const closing = new Map()
function closes(id, ends) {
  if (!id || !ends) return
  const turns = closing.get(id) ?? new Set()
  closing.set(id, turns)
  const done = Promise.resolve(ends).then(() => {}, () => {}).then(() => {
    turns.delete(done)
    if (!turns.size && closing.get(id) === turns) closing.delete(id)
  })
  turns.add(done)
}

// settled is when every turn's agy has gone and its files with it, the
// spares' too
export async function settled() {
  await closeSpares()
  while (going.size || pruning.size) await Promise.allSettled([...going, ...pruning.values()])
}

export const READY = "? for shortcuts"
export const BUSY = "esc to cancel"
// what agy 1.5 draws under a message sent while it is busy that it takes
// into the turn (its Queued Messages setting at Send Immediately), not
// one it holds until the turn ends ("Press up to edit queued messages")
export const SENDING = "Sending to agent..."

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
// how often, and at most how many times, Esc is sent to dismiss a startup
// announcement overlay (startupNotice) while waiting for agy's prompt
const STARTUP_DISMISS_MS = 1_000
const STARTUP_DISMISS_MAX = 5
// how long agy may sit at its prompt after a turn before the transcript has
// its answer
const IDLE_MS = 5_000
// how long after agy declined an approval at its prompt, back at it with
// no answer in the transcript, the turn ends with what it has
const DECLINED_IDLE_MS = 1_000
// how long a turn agy's transcript says is over waits for a screen that
// doesn't show agy back at its prompt (stillTimeout): magpie's terminal
// can draw agy's screen wrong after a long wrapped reply, losing "? for
// shortcuts" or keeping a stale "esc to cancel" (yetone/magpie#9557), and
// the turn would wait out its whole timeout (plugins#2234). agy at work
// redraws its spinner; this long with nothing drawn and nothing written
// after a step with no calls is agy done.
const STILL_MS = 10_000
// how often a running turn's reply is read from agy's store (live.mjs)
const LIVE_POLL_MS = 100
// how often a running turn reads what agy added to its log, for a try
// Antigravity refused with its 429 that agy is retrying (retryQuotaFailure)
const RETRY_LOG_POLL_MS = Math.max(50, Number(process.env.AGY_TUI_RETRY_LOG_POLL_MS) || 1000)
// how many LIVE_POLL_MS a turn that starts with a conversation waits for
// agy's log to say whether it took it
const RESUME_TRIES = 20
// how much longer agy waits for a call of the caller's tool, which the
// client runs, than the turn waits for its result (parkTimeout): the turn
// gives up first, never agy (mcpCallSeconds)
const MCP_CALL_MARGIN_SECONDS = 600
// agy lists the tools as it starts, before its prompt shows
const LISTED_MS = 20_000
const DEFAULT_TIMEOUT_MS = 15 * 60_000
// How long a turn may run with zero model progress (no text, thinking,
// transcript growth, or tool call) before failing with 504 instead of
// hanging until an upstream proxy (e.g. nginx 600s) drops the connection.
const DEFAULT_IDLE_TIMEOUT_MS = 4 * 60_000
// The same limit once the current step has already started streaming text
// or thinking. A step that writes a large tool call (a whole HTML, SVG or
// code file) or thinks long has nothing in agy's store for minutes at a
// time, and the 110s it had cut those healthy turns off mid-stream
// (plugins#2611: 28 such 504s in three hours, against none in 43,000
// requests before 0.1.77, which gave a step with no output at all the same
// four minutes). The stream keeps talking while it waits (a ": working"
// comment every 15s), so a downstream idle cutoff is no reason to fail a
// live turn sooner.
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 4 * 60_000
// How long agy's drawing alone keeps such a step alive. Its spinner and its
// tip move whether the model writes or its answer has stopped coming, so
// they can't be told apart, and a stalled step used to wait out the whole
// turn (plugins#3173: 15 minutes, four times). In a month of answered
// turns the longest went on for 7m37s after its first token, and the
// longest that wrote one tool call for 5m27s, 52,000 tokens of it.
const DEFAULT_DRAW_IDLE_TIMEOUT_MS = 8 * 60_000
// A turn waiting for its call's result keeps its agy, and with it the
// conversation's id and folders, which agy writes into the model's
// instructions ahead of the chat. A result that comes after the turn gave
// up starts a conversation of its own, typed or seeded in again under
// another id, so its first step reads the whole chat uncached. A client's
// sub-agent (Alma's, Claude Code's Task) can run past 15 minutes, which
// cost that whole chat each time. An hour is the longest the upstream
// keeps a prompt cache (Anthropic's 1-hour cache, Gemini's default cache
// TTL); a result later than that finds the cache gone either way, so the
// agy held for it (about 110 MB idle) would buy nothing.
const PARK_DEFAULT_MS = 60 * 60_000
// How many turns wait for a call's result at once, over every account
// (each holds an idle agy, about 110 MB). A turn reaches park only once
// its step is generated and its call is on the way to the client, so a
// full table never fails it: the oldest wait goes instead, and its
// result, when it comes, is answered from the client's history
// (plugins#2281). AGY_TUI_MAX_PARKED sets it; anything but a positive
// integer is the default.
const MAX_PARKED = 32
export function maxParked() {
  const n = Number(process.env.AGY_TUI_MAX_PARKED)
  return Number.isInteger(n) && n > 0 ? n : MAX_PARKED
}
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

// How long a parked turn's agy runs before it is held stopped. agy waiting
// on a call's result still redraws its spinner, ~2% of a core, and
// magpie's tui-helper ~0.6% reading it: 12 parked turns spent about 30%
// of a core waiting. Held stopped (tui-helper's pause, SIGSTOP; nothing on
// Windows or with a tui-helper before it), neither spends anything; the
// next line the turn sends (the result, a steer, its stop) lets agy run
// again first. A few seconds first, so a call answered at once costs no
// signals. AGY_TUI_PAUSE_AFTER_MS sets it, 0 never holds it; anything else
// but a number is the default.
const PAUSE_AFTER_MS = 5_000
export function pauseAfter() {
  const v = process.env.AGY_TUI_PAUSE_AFTER_MS
  const n = Number(v)
  return v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 ? n : PAUSE_AFTER_MS
}

// how long a turn waits for the request with a call's result
export function parkTimeout() {
  const n = Number(process.env.AGY_TUI_PARK_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : PARK_DEFAULT_MS
}

// A call the client takes as the caller's answer and never sends a result
// for: Claude Code ends a sub-agent on a StructuredOutput that passes its
// schema, so a turn parked on it held an idle agy for the whole hour
// (plugins#2690). One that fails the schema does get a result, at once, so
// such a turn still waits, for FINAL_GRACE_MS, as magpie's own Claude
// subscription does (finalGrace, finalTools). AGY_TUI_FINAL_GRACE_MS sets
// it; anything but a positive number is the default.
const FINAL_TOOLS = new Set(["StructuredOutput"])
const FINAL_GRACE_MS = 30_000
export function finalGrace() {
  const n = Number(process.env.AGY_TUI_FINAL_GRACE_MS)
  return Number.isFinite(n) && n > 0 ? n : FINAL_GRACE_MS
}
// how long a turn parked on these calls waits: the grace when every one
// ends the caller's turn, never longer than parkTimeout
export function parkWait(calls) {
  const wait = parkTimeout()
  return calls.length && calls.every((call) => FINAL_TOOLS.has(call?.name)) ? Math.min(finalGrace(), wait) : wait
}

// how long agy waits for a call of the caller's tool (its MCP
// timeoutSeconds): longer than the turn waits for its result, however
// long that is set to, so a result the turn still waits for is never one
// agy gave up on
export function mcpCallSeconds() {
  return Math.ceil(parkTimeout() / 1000) + MCP_CALL_MARGIN_SECONDS
}

// how long a turn's message waits for agy to have its experiments
// (experimented): agy fetches them a few seconds after it starts, 16s after
// at the slowest seen. A turn that fails without them (needsWorkspace) waits
// longer than one that goes on.
export function experimentsTimeout(needsWorkspace) {
  const n = Number(process.env.AGY_TUI_EXPERIMENTS_MS)
  return Number.isFinite(n) && n > 0 ? n : needsWorkspace ? 20_000 : 10_000
}

function attachTimeout() {
  const n = Number(process.env.AGY_TUI_ATTACH_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : 15_000
}

export function turnTimeout() {
  const n = Number(process.env.AGY_TUI_TURN_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS
}

export function idleTimeout() {
  const n = Number(process.env.AGY_TUI_IDLE_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_IDLE_TIMEOUT_MS
}

export function streamIdleTimeout() {
  const n = Number(process.env.AGY_TUI_STREAM_IDLE_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_STREAM_IDLE_TIMEOUT_MS
}

export function drawIdleTimeout() {
  const n = Number(process.env.AGY_TUI_DRAW_IDLE_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_DRAW_IDLE_TIMEOUT_MS
}

// stepIdleLimit is when a step is given up for idling, and the length of
// the limit it ran into. A step with nothing in it at all is judged on the
// progress it made. One that streamed and whose TUI keeps drawing is at
// work (plugins#2611), for as long as drawing alone may count
// (plugins#3173).
export function stepIdleLimit({ streamed, progressAt, drawnAt }) {
  if (!streamed) return { at: progressAt + idleTimeout(), ms: idleTimeout() }
  const idle = streamIdleTimeout()
  const drawing = Math.max(idle, drawIdleTimeout())
  const at = Math.max(progressAt, drawnAt) + idle
  return at > progressAt + drawing ? { at: progressAt + drawing, ms: drawing } : { at, ms: idle }
}

// How long agy may stay in an upstream retry countdown ("Model unavailable
// (attempt X/Y), retrying in Ns...") before the first model output arrives,
// as a fallback behind retryQuotaFailure for countdowns with no 429 in agy's
// log (e.g. 503 MODEL_CAPACITY_EXHAUSTED). Set AGY_TUI_RETRY_TIMEOUT_MS=0
// to disable early retry abort.
const DEFAULT_RETRY_TIMEOUT_MS = 20_000
// Cross-account bare-429 circuit breaker: when the same conversation hits
// bare RESOURCE_EXHAUSTED (429 with no reset time) on this many distinct
// accounts while a same-model healthy turn has started and succeeded since the
// first bare 429, reject with 400 prompt_turned_away so magpie stops sweeping
// and resting remaining accounts. Off unless AGY_TUI_POISON_ACCOUNTS is set:
// a bare 429 is also what an account's own rate limit answers, so in a busy
// pool two rate-limited accounts while a third answers another chat would
// read as a turned-away prompt and hold a good conversation at 400 for the
// TTL.
const DEFAULT_POISON_ACCOUNTS = 0
const DEFAULT_POISON_TTL_MS = 5 * 60_000
const MAX_POISON_ENTRIES = 256
const MAX_HEALTHY_MODELS = 64

export function retryTimeout() {
  const raw = process.env.AGY_TUI_RETRY_TIMEOUT_MS
  if (raw === undefined || raw === "") return DEFAULT_RETRY_TIMEOUT_MS
  const n = Number(raw)
  if (n === 0) return 0
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_RETRY_TIMEOUT_MS
}

// How long non-retry BUSY frames must persist after a retry countdown before
// assuming agy recovered into active thinking and clearing retryingSince.
function retryRecoverMs(retryMs) {
  return Math.min(3_000, Math.max(250, Math.floor(retryMs / 2)))
}

export function poisonAccounts() {
  const raw = process.env.AGY_TUI_POISON_ACCOUNTS
  if (raw === undefined || raw === "") return DEFAULT_POISON_ACCOUNTS
  const n = Number(raw)
  return Number.isInteger(n) && n >= 2 ? n : DEFAULT_POISON_ACCOUNTS
}

export function poisonTtl() {
  const n = Number(process.env.AGY_TUI_POISON_TTL_MS)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_POISON_TTL_MS
}

// ---- accounts

const HOME_ID = /^[a-z0-9]{8,32}$/

// The accounts' folder is STATE_DIR/accounts. agy puts the folder of a
// conversation's workspace, an account's home for a seeded one, and of
// its own store under it in what it sends Google, so the name says
// nothing of magpie: before 0.1.69 it was OLD_STATE_DIR, which agy sent
// with every seeded chat. The old folder is moved to the new name the
// first time this process asks for it, before any turn has a path in it;
// one that can't be moved (Windows, while an agy left from an older
// plugin still runs in it) is used where it is, and moved by a later
// start.
export const STATE_DIR = "agy-tui"
export const OLD_STATE_DIR = "magpie-agy-tui"
const stateDirs = new Map()

export function stateDir(base) {
  const dir = path.join(base, STATE_DIR)
  if (stateDirs.has(dir)) return stateDirs.get(dir)
  const old = path.join(base, OLD_STATE_DIR)
  let at = dir
  if (!fs.existsSync(dir) && fs.existsSync(old)) {
    try {
      fs.renameSync(old, dir)
    } catch {
      if (!fs.existsSync(dir)) at = old
    }
  }
  // the answer holds for the process either way: a folder moved while a
  // turn has paths in it would lose the turn
  stateDirs.set(dir, at)
  return at
}

export function accountsDir(env = process.env) {
  const base = env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(os.homedir(), ".local", "state")
  return path.join(stateDir(base), "accounts")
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

function cleanEmail(value) {
  if (typeof value !== "string") return ""
  const email = value.trim()
  return email.includes("@") && !/[\r\n]/.test(email) ? email.slice(0, 200) : ""
}

function jwtEmail(jwt) {
  if (typeof jwt !== "string") return ""
  const parts = jwt.split(".")
  if (parts.length < 2 || !parts[1]) return ""
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    return cleanEmail(payload?.email)
  } catch {
    return ""
  }
}

// storedEmail reads the Google email agy saved in the account's token
// file (id_token_email, else id_token's email claim), "" when it isn't
// there or can't be read. Local only: this plugin calls none of Google's
// endpoints.
export function storedEmail(home) {
  if (!home) return ""
  let raw
  try {
    raw = readTokenText(home)
  } catch {
    return ""
  }
  let text = raw.trim()
  if (text.startsWith("go-keyring-base64:")) {
    text = Buffer.from(text.slice("go-keyring-base64:".length), "base64").toString("utf8")
  } else if (text.startsWith("go-keyring-encoded:")) {
    text = Buffer.from(text.slice("go-keyring-encoded:".length), "hex").toString("utf8")
  }
  let stored
  try {
    stored = JSON.parse(text)
  } catch {
    return ""
  }
  return cleanEmail(stored?.id_token_email) || jwtEmail(stored?.id_token)
}

function emailOfAuth(auth) {
  for (const v of [auth?.accountId, auth?.metadata?.email, auth?.email]) {
    const email = cleanEmail(v)
    if (email) return email
  }
  return storedEmail(homeOfAuth(auth))
}

// toolHomes are the folders tool managers keep their tools in, where the
// user's own runs find them (plugins#2164). An account's agy runs with
// HOME in the account's home, and so does every program it starts. A
// shim of a manager that finds its folders from HOME (mise, asdf, volta,
// rustup, pyenv, rbenv, nodenv), agy itself or a tool agy runs, would
// look there, find no tools, and fail: "mise ERROR agy is not a valid
// shim". Each folder parent doesn't name already is named here, as the
// manager would find it from the real home or the XDG folder parent
// names. On Windows mise keeps its tools under LOCALAPPDATA and its cache
// under TEMP, neither of which an account changes, and volta, asdf and
// the *env managers have no Windows build that reads HOME.
export function toolHomes(parent = process.env, platform = process.platform) {
  const win = platform === "win32"
  const p = win ? path.win32 : path.posix
  const named = (name) => {
    const key = Object.keys(parent).find((k) => (win ? k.toUpperCase() === name : k === name))
    const value = key == null ? "" : parent[key]
    return typeof value === "string" ? value : ""
  }
  const home = named(win ? "USERPROFILE" : "HOME") || os.homedir()
  const xdg = (name, ...dflt) => named(name) || p.join(home, ...dflt)
  const out = {
    MISE_CONFIG_DIR: p.join(xdg("XDG_CONFIG_HOME", ".config"), "mise"),
    MISE_STATE_DIR: p.join(xdg("XDG_STATE_HOME", ".local", "state"), "mise"),
    RUSTUP_HOME: p.join(home, ".rustup"),
    CARGO_HOME: p.join(home, ".cargo"),
  }
  if (!win) Object.assign(out, {
    MISE_DATA_DIR: p.join(xdg("XDG_DATA_HOME", ".local", "share"), "mise"),
    MISE_CACHE_DIR: p.join(platform === "darwin" ? xdg("XDG_CACHE_HOME", "Library", "Caches") : xdg("XDG_CACHE_HOME", ".cache"), "mise"),
    // what mise expands ~/ to in its settings (age.key_file and the like)
    MISE_TILDE_HOME: home,
    ASDF_DATA_DIR: p.join(home, ".asdf"),
    ASDF_CONFIG_FILE: p.join(home, ".asdfrc"),
    VOLTA_HOME: p.join(home, ".volta"),
    PYENV_ROOT: p.join(home, ".pyenv"),
    RBENV_ROOT: p.join(home, ".rbenv"),
    NODENV_ROOT: p.join(home, ".nodenv"),
  })
  for (const name of Object.keys(out)) if (named(name)) delete out[name]
  return out
}

// agyEnv is what an agy for the account at home runs with: the host's
// environment, the account's HOME (with the tool managers' folders where
// they were, toolHomes), and its sign-in kept in tokenFile, not the
// keyring every account would share. agy keeps it in a file when told to
// (AGY_CLI_FORCE_FILE_TOKEN_STORAGE, which it checks first) or when it
// takes itself to be over SSH (SSH_CONNECTION). Both are set, so the file
// never rests on the SSH guess alone (`agy acp --login` still prints the
// link and reads the code back). An account's agy in the keyring would
// share it with the user's own agy and Antigravity app, and its sign-in or
// renewal would sign them in to that account. The host's own MAGPIE_*
// settings stay with the host: agy has no use for them, and what agy runs
// with names only agy's and the system's (the terminal and the tool server
// it starts, magpie's tui-helper and mcp-helper, read none of them either).
export function agyEnv(home, parent = process.env, platform = process.platform) {
  const own = Object.fromEntries(Object.entries(parent).filter(([k]) => !/^MAGPIE_/i.test(k)))
  const env = { ...own, ...toolHomes(parent, platform), HOME: home, SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0", AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1", TERM: "xterm-256color" }
  if (platform === "win32") env.USERPROFILE = home
  if (!Object.keys(parent).some((k) => k.toUpperCase() === "AGY_CLI_DISABLE_AUTO_UPDATE")) env.AGY_CLI_DISABLE_AUTO_UPDATE = "true"
  // agy's server-default auto-compaction fires early (256K on Claude 5.5,
  // 512K on Gemini 4), compacting behind 1M clients and busting prompt caches.
  // 100% scales safely to each model's raw capacity (agy 1.5.15+; MIN_AGY_VERSION
  // is 1.5.19) while keeping any user-set value, including "" for agy's default
  // (plugins#2761).
  if (!Object.keys(parent).some((k) => k.toUpperCase() === "AGY_CLI_AUTO_COMPACT_OVERRIDE")) env.AGY_CLI_AUTO_COMPACT_OVERRIDE = "100%"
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
  // the same places agy-cli looks in (platform.mjs): on Windows an agy.cmd
  // or agy.bat, the shims an npm install leaves, is one of them (#2602)
  const candidates = agyCandidates(env, os.homedir(), platform)
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK)
      return c
    } catch {}
  }
  return null
}

// What the plugin's hooks call to find agy. A test swaps it so the
// machine's own agy, which findAgy would find on PATH or in /usr/local/bin,
// is never run (#2581).
let lookForAgy = () => usableAgy()
// installOnNeed: a hook that finds no agy installs one (agyOrInstall). Off
// while a test's lookup stands in, so no test downloads agy by accident.
let installOnNeed = true
export function setAgyLookup(fn) {
  const was = lookForAgy
  lookForAgy = fn || (() => usableAgy())
  installOnNeed = !fn
  return was
}

// usableAgy is the agy findAgy found, or the plugin's own copy in its place
// when the one found is too old for this plugin and the copy isn't
// (pickAgy, install.mjs). The agy the user named in AGY_PATH is never
// swapped.
function usableAgy() {
  const found = findAgy()
  return namedAgy(found) ? found : pickAgy(found)
}

function namedAgy(file) {
  return Boolean(file && process.env.AGY_PATH && path.resolve(file) === path.resolve(process.env.AGY_PATH))
}

// agyOrInstall is the agy to run. On a machine with none (magpie in
// Docker, tmr11235 on X) it installs Antigravity CLI first, from
// Antigravity's own release manifest into the plugin's own folder
// (install.mjs), as magpie's sign-in does through auth.cli: an account
// synced or imported to such a machine, or a sign-in from OpenCode, which
// has no auth.cli, gets it too. Calls that meet no agy at once share one
// install. null with why when it couldn't.
let installing = null
async function agyOrInstall() {
  const found = lookForAgy()
  if (found || !installOnNeed) return { agy: found, why: found ? "" : `agy CLI not found on this machine. Install Antigravity CLI: ${AGY_INSTALL}` }
  installing ??= installAgy({}).finally(() => { installing = null })
  try {
    await installing
  } catch (error) {
    return { agy: null, why: `agy CLI not found on this machine, and installing it failed (${error?.message || error}). Install Antigravity CLI yourself: ${AGY_INSTALL}` }
  }
  const agy = lookForAgy()
  return { agy, why: agy ? "" : `agy was installed, but the plugin can't find it. Install Antigravity CLI yourself: ${AGY_INSTALL}` }
}

function run(file, args, { env, timeout = 30_000 } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      // a .cmd on Windows goes through cmd.exe, which refuses to spawn it
      // directly (EINVAL) (#2602)
      const spec = agySpawnSpec(file, args, process.platform, env ?? process.env)
      child = spawn(spec.file, spec.args, { env, cwd: os.tmpdir(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, ...spec.options })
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

const acpHelps = new Map()
async function acpHelp(agy) {
  let key = agy
  try {
    const st = fs.statSync(agy)
    key = `${agy}\0${st.size}\0${st.mtimeMs}`
  } catch {}
  if (!acpHelps.has(key)) {
    const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^MAGPIE_/i.test(k)))
    cleanEnv.AGY_CLI_DISABLE_AUTO_UPDATE = "true"
    acpHelps.set(key, run(agy, ["acp", "--help"], { env: cleanEnv }).then((r) => {
      const out = r.stdout + r.stderr
      if (r.code !== 0 || !out.trim()) {
        acpHelps.delete(key)
        return ""
      }
      return out
    }))
  }
  return acpHelps.get(key)
}

async function noDefaultCustomizationsArgs(agy) {
  return /--include-default-customizations\b/.test(await acpHelp(agy)) ? ["--include-default-customizations=false"] : []
}

async function telemetryArgs(agy, env = process.env) {
  if (/^(?:1|true|on|yes|enabled)$/i.test(env.AGY_TUI_TELEMETRY || "")) return []
  return /--disable[-_]telemetry\b/.test(await acpHelp(agy)) ? ["--disable-telemetry"] : []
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

function acpSelectValues(options) {
  const out = []
  for (const opt of Array.isArray(options) ? options : []) {
    if (typeof opt?.value === "string" && opt.value) out.push({ id: opt.value, name: typeof opt.name === "string" && opt.name ? opt.name : opt.value })
    else if (Array.isArray(opt?.options)) out.push(...acpSelectValues(opt.options))
  }
  return out
}

// TIER_PLANS, tierNameOf, tierPlan and servedIneligible mirror agy-cli
// (packages/agy-cli/index.mjs): agy's `agy usage` reports no plan name, so
// the account's plan comes from the tier `agy acp` session/new names
// (_meta.antigravity.tier), kept beside its model list in magpie-models.json.
export const TIER_PLANS = {
  "g1-ultra-tier": "Google AI Ultra",
  "g1-ultra-lite-tier": "Google AI Ultra",
  "g1-pro-tier": "Google AI Pro",
}

function tierNameOf(name) {
  if (typeof name !== "string") return null
  const one = name.replace(/\s+/g, " ").trim()
  return one ? one.slice(0, 80) : null
}

// tierPlan is the plan of a tier: TIER_PLANS' for one it lists (keeping
// agy's suffix such as "Google AI Pro · Trial"), else the name agy acp
// gave it, else none.
export function tierPlan(tier, name) {
  if (!tier) return undefined
  if (Object.hasOwn(TIER_PLANS, tier)) {
    const plan = TIER_PLANS[tier]
    const given = tierNameOf(name)
    if (given && given.startsWith(plan) && /^[^\p{L}\p{N}]/u.test(given.slice(plan.length))) return given
    return plan
  }
  return tierNameOf(name) ?? undefined
}

const INELIGIBLE_READ = "agy reports that this account is not eligible for Antigravity."

// servedIneligible words a usage read's eligibility refusal again for an
// account agy acp named a tier for (plugins#1824, #2258).
export function servedIneligible(plan) {
  return `agy's usage command reports that this account is not eligible for Antigravity, while agy acp names a tier for it${plan ? ` (${plan})` : ""}. ` +
    "magpie reads the quota only through agy's usage command and doesn't start agy's TUI for it (plugins#1824), so the card stays empty while that command refuses; /usage in agy's own TUI shows it. Chats don't go through that command."
}

// withTierPlan attaches the account's kept plan (and servedIneligible
// note) to a usage reading without spawning agy acp (plugins#1824).
export function withTierPlan(result, kept, fallbackPlan = "") {
  if (!result || result.notRead || result.signIn === "expired") return result
  const plan = tierPlan(kept?.tier, kept?.tierName) || (typeof fallbackPlan === "string" ? fallbackPlan.trim() : "")
  let out = result
  if (typeof out.error === "string" && out.error.startsWith(INELIGIBLE_READ) && kept?.tier) {
    out = { ...out, error: servedIneligible(plan) + out.error.slice(INELIGIBLE_READ.length) }
  }
  if (plan && !out.plan) out = { ...out, plan }
  return out
}

function parseAcpTier(session) {
  const t = session?._meta?.antigravity?.tier
  const id = typeof t?.id === "string" ? t.id.trim() : ""
  return id ? { tier: id, tierName: tierNameOf(t?.name) } : { tier: null, tierName: null }
}

// Same rule as agy-cli's servedDespite (plugins#1602, #2483): accept agy acp's
// model list only when agy acp names a serving tier for the account and offers
// at least one model.
function parseAcpOfferedModels(session) {
  const tier = session?._meta?.antigravity?.tier?.id
  if (typeof tier !== "string" || !tier.trim()) return []
  const byId = new Map()
  for (const opt of Array.isArray(session?.configOptions) ? session.configOptions : []) {
    if (opt?.category === "model" || opt?.id === "model") {
      for (const m of acpSelectValues(opt.options)) if (!byId.has(m.id)) byId.set(m.id, m.name)
    }
  }
  for (const m of Array.isArray(session?.models?.availableModels) ? session.models.availableModels : []) {
    const id = m?.modelId ?? m?.id
    if (typeof id === "string" && id && !byId.has(id)) byId.set(id, typeof m.name === "string" && m.name ? m.name : id)
  }
  return [...byId].map(([id, name]) => ({ id, name }))
}

const EMPTY_ACP_PROBE = { models: [], tier: null, tierName: null }

// The folders one-off agy left here before: a model check's, a usage read's.
const ONE_OFF_DIRS = ["agy-tui-models-", "agy-usage-"]
let oneOffsSwept = false
function sweepOneOffs() {
  if (oneOffsSwept) return
  oneOffsSwept = true
  sweepTempDirs(os.tmpdir(), ONE_OFF_DIRS).catch(() => {})
}

// Opens one short agy acp session to read its serving tier (_meta.antigravity.tier)
// and offered models: used on sign-in / model refresh to learn the account's plan,
// and on `agy models` eligibility refusals (plugins#2483).
function probeAcpSession(agy, home, { timeoutMs = 15_000, signal } = {}) {
  if (signal?.aborted) return Promise.resolve(EMPTY_ACP_PROBE)
  sweepOneOffs()
  return new Promise((resolve) => {
    let workspace = ""
    let child
    let done = false
    let buf = ""
    let canClose = false
    let pendingProbe = null
    let timer
    let closeTimer
    const onAbort = () => finish(pendingProbe ?? EMPTY_ACP_PROBE)
    const finish = (probe) => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(closeTimer)
      signal?.removeEventListener("abort", onAbort)
      try { child?.stdin?.end() } catch {}
      try { child?.kill() } catch {}
      removeTempDir(workspace, child)
      resolve(probe)
    }
    try {
      workspace = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-models-"))
      const env = agyEnv(home)
      const spec = agySpawnSpec(agy, ["acp"], process.platform, env)
      child = spawn(spec.file, spec.args, { env, cwd: workspace, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, ...spec.options })
    } catch {
      finish(EMPTY_ACP_PROBE)
      return
    }
    signal?.addEventListener("abort", onAbort, { once: true })
    timer = setTimeout(() => finish(pendingProbe ?? EMPTY_ACP_PROBE), timeoutMs)
    timer.unref?.()
    const send = (msg) => {
      try { child.stdin.write(JSON.stringify(msg) + "\n") } catch { finish(pendingProbe ?? EMPTY_ACP_PROBE) }
    }
    child.stdin?.on("error", () => {})
    child.on("error", () => finish(pendingProbe ?? EMPTY_ACP_PROBE))
    child.on("close", () => finish(pendingProbe ?? EMPTY_ACP_PROBE))
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk) => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line) continue
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        if (!msg || typeof msg !== "object") continue
        if (msg.id === 1) {
          if (msg.error) { finish(EMPTY_ACP_PROBE); return }
          const caps = msg.result?.agentCapabilities ?? {}
          canClose = Boolean(caps.sessionCapabilities?.close ?? caps.session_capabilities?.close)
          send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: workspace, mcpServers: [] } })
        } else if (msg.id === 2) {
          if (msg.error) { finish(EMPTY_ACP_PROBE); return }
          const { tier, tierName } = parseAcpTier(msg.result)
          const probe = { models: parseAcpOfferedModels(msg.result), tier, tierName }
          const sid = msg.result?.sessionId
          if (sid && canClose) {
            pendingProbe = probe
            send({ jsonrpc: "2.0", id: 3, method: "session/close", params: { sessionId: sid } })
            closeTimer = setTimeout(() => finish(probe), 250)
            closeTimer.unref?.()
            return
          }
          finish(probe)
          return
        } else if (msg.id === 3 && pendingProbe !== null) {
          finish(pendingProbe)
          return
        }
      }
    })
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientInfo: { name: "agy-tui", version: "1" },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      },
    })
  })
}

async function listModels(agy, home) {
  // the account's provider, not a modelProvider a settings file names
  const args = (await agyHelp(agy)).includes("--settings") ? ["--settings", '{"modelProvider":""}', "models"] : ["models"]
  mendHome(home)
  const r = await run(agy, args, { env: agyEnv(home) })
  const models = r.code === 0 ? parseModels(r.stdout) : []
  if (models.length) {
    // Best-effort tier probe so sign-in and manual model refresh learn the
    // account's plan without touching idle accounts on startup.
    const { tier, tierName } = await probeAcpSession(agy, home, { timeoutMs: 10_000 })
    return { list: models, tier, tierName }
  }
  const why = googleRefusal(`${r.stderr}\n${r.stdout}`)
  if (isEligibilityRefusal(why)) {
    const { models: offered, tier, tierName } = await probeAcpSession(agy, home)
    if (offered.length) return { list: offered, tier, tierName }
  }
  throw new Error(`agy lists no models for this account${lastLine(r.stderr || r.stdout) ? `: ${lastLine(r.stderr || r.stdout)}` : ""}`)
}

// The account's list, as `agy models` gave it last (Discord, 12-03: an
// Antigravity account was banned with no agent using it). An idle account
// sends Google nothing of its own, so the list is asked at the sign-in, on
// the user's refresh (ctx.refresh), or when there is none, and kept in the
// account's home across restarts (magpie-models.json, written to a temp
// file renamed over it), together with the tier agy acp last named for it.
// A file that can't be read keeps the last good read.
const MODELS_FILE = "magpie-models.json"
const modelLists = new Map()
const tierProbed = new Set()

function readModelList(home) {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(home, MODELS_FILE), "utf8"))
    const list = Array.isArray(saved?.list)
      ? saved.list.filter((m) => typeof m?.id === "string" && m.id && typeof m.name === "string").map(({ id, name }) => ({ id, name }))
      : []
    if (!list.length) return modelLists.get(home) ?? null
    const tier = typeof saved?.tier === "string" && saved.tier.trim() ? saved.tier.trim() : null
    const tierName = tier ? tierNameOf(saved?.tierName) : null
    const read = { list, fetchedAt: Number.isFinite(saved.fetchedAt) ? saved.fetchedAt : 0, ...(tier ? { tier, ...(tierName ? { tierName } : {}) } : {}) }
    modelLists.set(home, read)
    return read
  } catch (error) {
    // gone from the account's folder: no list, as after a restart
    if (error?.code === "ENOENT") {
      modelLists.delete(home)
      return null
    }
    return modelLists.get(home) ?? null
  }
}

function saveModelList(home, list, { tier = null, tierName = null } = {}) {
  const t = typeof tier === "string" && tier.trim() ? tier.trim() : null
  const tn = t ? tierNameOf(tierName) : null
  const kept = { list, fetchedAt: Date.now(), ...(t ? { tier: t, ...(tn ? { tierName: tn } : {}) } : {}) }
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
// none is kept) asks agy. When local is true, agy is never spawned: null
// is returned if no list is kept on disk or in memory. A refresh that
// fails gives the kept list.
export async function cachedModels(agy, home, { refresh = false, local = false } = {}) {
  const kept = modelLists.get(home) ?? readModelList(home)
  if (kept && !refresh) return kept.list
  if (local) return null
  try {
    const got = await listModels(agy, home)
    const tier = got.tier ?? kept?.tier ?? null
    const tierName = got.tier ? got.tierName : (kept?.tierName ?? null)
    saveModelList(home, got.list, { tier, tierName })
    return got.list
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
// (a PDF, text or code, a HEIC) stays text in the prompt; a PDF, Office
// document or sound is staged for read_file instead (stagePdfs).
export const MEDIA_TYPES = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/bmp": "bmp", "image/tiff": "tiff", "image/svg+xml": "svg",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/x-msvideo": "avi",
}
const SAME_TYPE = { "image/jpg": "image/jpeg", "image/tif": "image/tiff", "video/avi": "video/x-msvideo", "video/msvideo": "video/x-msvideo", "video/mov": "video/quicktime" }
export const PDF_TYPE = "application/pdf"
export const OFFICE_TYPES = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/msword": "doc",
  "application/vnd.ms-excel": "xls",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.oasis.opendocument.presentation": "odp",
}
const OFFICE_LABELS = {
  docx: "Word document",
  doc: "Word document",
  odt: "OpenDocument text file",
  xlsx: "Excel spreadsheet",
  xls: "Excel spreadsheet",
  ods: "OpenDocument spreadsheet",
  pptx: "PowerPoint presentation",
  ppt: "PowerPoint presentation",
  odp: "OpenDocument presentation",
}
// The sounds a Gemini model hears. agy's prompt attaches none, so a turn's
// is staged and opened with read_file, as a PDF is (agy 1.6.1 on: read_file
// with AudioOptions).
export const AUDIO_TYPES = {
  "audio/wav": "wav", "audio/mpeg": "mp3", "audio/aac": "aac", "audio/ogg": "ogg", "audio/opus": "opus", "audio/flac": "flac", "audio/mp4": "m4a",
}
const SAME_AUDIO = {
  "audio/wave": "audio/wav", "audio/x-wav": "audio/wav", "audio/vnd.wave": "audio/wav",
  "audio/mp3": "audio/mpeg", "audio/x-mp3": "audio/mpeg", "audio/mpga": "audio/mpeg", "audio/mpeg3": "audio/mpeg",
  "audio/x-aac": "audio/aac", "audio/x-flac": "audio/flac", "audio/m4a": "audio/mp4", "audio/x-m4a": "audio/mp4",
}
const AUDIO_EXTS = new Set(Object.values(AUDIO_TYPES))
const ZIP_OFFICE_EXTS = new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp"])
const OLE_OFFICE_EXTS = new Set(["doc", "xls", "ppt"])
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const MB = 1024 * 1024
export const PDF_MAX_BYTES = 20 * MB
export const PDF_MAX_COUNT = 10
const normType = (type) => String(type ?? "").split(";")[0].trim().toLowerCase()
const isPdfType = (type) => normType(type) === PDF_TYPE
const isOfficeType = (type) => Object.hasOwn(OFFICE_TYPES, normType(type))
const audioTypeOf = (type) => {
  const t = normType(type)
  return SAME_AUDIO[t] ?? (Object.hasOwn(AUDIO_TYPES, t) ? t : undefined)
}
const isAudioType = (type) => audioTypeOf(type) !== undefined
const isStagedDocType = (type) => isPdfType(type) || isOfficeType(type) || isAudioType(type)
const stagedExtOf = (type) => (isPdfType(type) ? "pdf" : AUDIO_TYPES[audioTypeOf(type)] ?? OFFICE_TYPES[normType(type)])
const maxBytes = (type) => (isStagedDocType(type) ? PDF_MAX_BYTES : (type.startsWith("video/") ? 50 : 10) * MB)
const kindOf = (type) => (isPdfType(type) ? "pdf" : isOfficeType(type) ? "office" : isAudioType(type) ? "audio" : type.startsWith("video/") ? "video" : "image")
const TAKES = "agy's prompt attaches images (PNG, JPEG, GIF, WebP, BMP, TIFF, SVG) and videos (MP4, MOV, WebM, AVI) only"
const sanitizePdfName = (name) => path.basename(String(name ?? "")).replace(/[\x00-\x1f\x7f[\]"'`\\]/g, "").replace(/\s+/g, " ").trim().slice(0, 80)
const isValidPdfBytes = (data) => Buffer.isBuffer(data) && data.length >= 5 && data.subarray(0, 1024).includes("%PDF-")
// what a staged document is called in a line of the prompt or a refusal
const STAGED_NAME = { pdf: "PDF", office: "Office document", audio: "audio file" }
// isValidAudioBytes is the data's first bytes being the container the type
// says: one that isn't fails every later turn of the session in agy.
function isValidAudioBytes(type, data) {
  if (!Buffer.isBuffer(data) || data.length < 4) return false
  const head = data.toString("latin1", 0, 12)
  switch (AUDIO_TYPES[audioTypeOf(type)]) {
    case "wav": return /^(?:RIFF|RF64)[\s\S]{4}WAVE$/.test(head)
    case "mp3": return head.startsWith("ID3") || (data[0] === 0xff && (data[1] & 0xe0) === 0xe0 && (data[1] & 0x06) !== 0)
    case "aac": return head.startsWith("ADIF") || head.startsWith("ID3") || (data[0] === 0xff && (data[1] & 0xf6) === 0xf0)
    case "ogg":
    case "opus": return head.startsWith("OggS")
    case "flac": return head.startsWith("fLaC")
    case "m4a": return head.slice(4, 8) === "ftyp"
  }
  return false
}
function isValidOfficeBytes(type, data) {
  if (!Buffer.isBuffer(data)) return false
  const ext = OFFICE_TYPES[normType(type)]
  if (ZIP_OFFICE_EXTS.has(ext)) {
    return data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04
  }
  if (OLE_OFFICE_EXTS.has(ext)) {
    return data.length >= 8 && data.subarray(0, 8).equals(OLE_MAGIC)
  }
  return false
}
// where an image or a video sat in the conversation, in the text pasted
// with it
const mediaMark = (kind, n) => `[${kind === "video" ? "Video" : "Image"} ${n}]`
const MEDIA_MARK = /\[(?:Image|Video) \d+\]/g
// what magpie's gateway puts in a message for a file it can't send on
// Chat (internal/gateway attachmentText): a PDF, a sound, a document, by
// its media type (type/subtype), with the parameters a data: URL gave it
// (text/plain;charset=utf-8). Words of the chat's own in brackets, such as
// "[attachment image]" or "[attachment kind=image/png]", are no such note.
const MIME_TOKEN = "[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*"
const ATTACHMENT_NOTE = new RegExp(`\\[attachment (${MIME_TOKEN}/${MIME_TOKEN}(?:;[^\\]\\s:]*)*)(?::[^\\]]*)?\\]`)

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

// mediaOf is a data: URL's image, video, or (when allowPdf is set, for file
// parts) PDF/Office document, or a refusal: agy is given a file, so a link
// elsewhere would have to be fetched for it.
function mediaOf(url, mediaType, { allowPdf = false, filename = "" } = {}) {
  const m = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s.exec(String(url ?? ""))
  if (!m) throw unfit(`agy-tui takes images and videos sent inline (a data: URL), not a link to one`)
  let type = (m[1].trim() || String(mediaType ?? "").trim()).split(";")[0].trim().toLowerCase()
  type = SAME_TYPE[type] ?? type
  const pdf = allowPdf && isPdfType(type)
  const office = allowPdf && isOfficeType(type)
  const audio = allowPdf && isAudioType(type)
  if (audio) type = audioTypeOf(type)
  const doc = pdf || office || audio
  if (!doc && !MEDIA_TYPES[type]) throw unfit(`${TAKES}; the message has ${named(type)}`)
  const base64 = /;base64$/i.test(m[2])
  const label = doc ? STAGED_NAME[kindOf(type)] : kindOf(type)
  const article = pdf ? "a PDF" : office ? "an Office document" : audio ? "an audio file" : kindOf(type) === "video" ? "a video" : "an image"
  let data
  try {
    data = base64 ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]), "utf8")
  } catch {
    throw refuse(`the message has ${article} that can't be read`)
  }
  if (!data.length) throw refuse(`the message has an empty ${label}`)
  if (pdf && !isValidPdfBytes(data)) throw refuse("the message has a PDF that can't be read")
  if (office && !isValidOfficeBytes(type, data)) throw refuse("the message has an Office document that can't be read")
  if (audio && !isValidAudioBytes(type, data)) throw refuse("the message has an audio file that can't be read")
  if (data.length > maxBytes(type)) throw unfit(`${article} is ${Math.ceil(data.length / MB)} MB; agy ${doc ? "takes" : "attaches"} up to ${maxBytes(type) / MB} MB of one`)
  return doc ? { type, ext: stagedExtOf(type), data, hash: createHash("sha256").update(data).digest("hex"), filename: sanitizePdfName(filename) } : { type, data }
}

// the type agy gives a file of this name, as mimeTypeFromPath does
function typeByName(name) {
  const ext = path.extname(String(name ?? "")).slice(1).toLowerCase()
  if (!ext) return undefined
  if (ext === "pdf") return PDF_TYPE
  const officeMime = Object.keys(OFFICE_TYPES).find((t) => OFFICE_TYPES[t] === ext)
  if (officeMime) return officeMime
  const audioMime = Object.keys(AUDIO_TYPES).find((t) => AUDIO_TYPES[t] === ext)
  if (audioMime) return audioMime
  return { jpeg: "image/jpeg", tif: "image/tiff" }[ext] ?? Object.keys(MEDIA_TYPES).find((t) => MEDIA_TYPES[t] === ext)
}

// the data: URL of a file part, in each shape a Chat body has one: Chat's
// {file: {file_data}}, Responses' input_file, the AI SDK's {data, mediaType}
function fileOf(part) {
  const f = part.type === "input_file" ? part : part.file ?? part
  const type = String(f.mediaType ?? f.media_type ?? f.mime_type ?? typeByName(f.filename) ?? "").split(";")[0].trim().toLowerCase()
  const src = f.file_data ?? f.data ?? f.file_url ?? f.url
  const filename = typeof f.filename === "string" ? f.filename : ""
  if (typeof src !== "string" || !src) {
    throw unfit(`${TAKES}; the message has ${f.file_id ? "a file by its id" : named(type)}`)
  }
  if (src.startsWith("data:")) return mediaOf(src, type, { allowPdf: true, filename })
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(src)) {
    if (!isStagedDocType(type) && !MEDIA_TYPES[SAME_TYPE[type] ?? type]) throw unfit(`${TAKES}; the message has ${named(type)}`)
    if (isPdfType(type)) throw unfit(`agy-tui takes PDFs sent inline (base64 data: URL), not a link to one`)
    if (isOfficeType(type)) throw unfit(`agy-tui takes Office documents sent inline (base64 data: URL), not a link to one`)
    if (isAudioType(type)) throw unfit(`agy-tui takes audio sent inline (base64), not a link to it`)
    return mediaOf(src)
  }
  return mediaOf(`data:${type};base64,${src}`, type, { allowPdf: true, filename })
}

// the sound of an audio part: Chat's {input_audio: {data, format}}, the data
// bare base64 or a data: URL, or Responses' {audio_url}
const isAudioPart = (part) => part?.type === "input_audio" || part?.type === "audio" || part?.type === "audio_url"

function audioSource(part) {
  const a = part.input_audio ?? part.audio ?? part
  const src = typeof a === "string" ? a : a?.data ?? a?.audio_url?.url ?? a?.audio_url ?? a?.url
  const format = String(a?.format ?? "").trim().toLowerCase()
  const type = format ? (format.startsWith("audio/") ? format : AUDIO_TYPES[audioTypeOf(`audio/${format}`)] ? `audio/${format}` : typeByName(`a.${format}`) ?? `audio/${format}`) : ""
  return { src: typeof src === "string" ? src.trim() : "", type, format }
}

function audioOf(part) {
  const { src, type, format } = audioSource(part)
  if (!src) throw refuse("the message has an empty audio file")
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(src)) throw unfit(`agy-tui takes audio sent inline (base64), not a link to it`)
  // "data:;base64,…" (DashScope's) names no type: the format does
  const m = /^data:([^;,]*)(?:;[^;,]*)*,/i.exec(src)
  const said = m?.[1].trim() || type || "audio/wav"
  if (!isAudioType(said)) throw unfit(`agy-tui takes audio as WAV, MP3, AAC, OGG, Opus, FLAC or M4A; the message has audio (${format || said})`)
  return mediaOf(m ? src : `data:${said};base64,${src}`, said, { allowPdf: true })
}

// stagedDocKindOf identifies a PDF or Office file part from metadata/header
// alone, without decoding base64 or validating bytes, so older turns'
// malformed/oversized/URL-only documents can be skipped cleanly in
// earlierMedia without poisoning future turns or wasting CPU.
function stagedDocKindOf(part) {
  if (isAudioPart(part)) return "audio"
  if (!part || (part.type !== "file" && part.type !== "input_file")) return null
  const f = part.type === "input_file" ? part : part.file ?? part
  const declared = normType(f.mediaType ?? f.media_type ?? f.mime_type ?? typeByName(f.filename) ?? "")
  if (isPdfType(declared)) return "pdf"
  if (isOfficeType(declared)) return "office"
  if (isAudioType(declared)) return "audio"
  const src = f.file_data ?? f.data ?? f.file_url ?? f.url
  if (typeof src === "string") {
    const dm = /^data:\s*([^;,\s]+)/i.exec(src.trim())
    if (dm) {
      const dataType = normType(dm[1])
      if (isPdfType(dataType)) return "pdf"
      if (isOfficeType(dataType)) return "office"
      if (isAudioType(dataType)) return "audio"
    }
  }
  return null
}

function currentStagedDocKind(messages) {
  if (!Array.isArray(messages)) return null
  const last = messages.findLastIndex((m) => m?.role === "assistant")
  let sawPdf = false
  let sawOffice = false
  let sawAudio = false
  for (let i = last + 1; i < messages.length; i++) {
    const m = messages[i]
    if (m?.role !== "user" && m?.role !== "tool") continue
    if (!Array.isArray(m.content)) continue
    for (const part of m.content) {
      const k = stagedDocKindOf(part)
      if (k === "pdf") sawPdf = true
      else if (k === "office") sawOffice = true
      else if (k === "audio") sawAudio = true
    }
  }
  if (sawOffice && !sawPdf) return "office"
  if (sawPdf) return "pdf"
  if (sawAudio) return "audio"
  return null
}

// mediaPart is the image or video a message's part is, or null for a part
// that is none
function mediaPart(part) {
  const type = part?.type
  if (type === "image_url" || type === "input_image") return mediaOf(typeof part.image_url === "string" ? part.image_url : part.image_url?.url)
  if (type === "video_url" || type === "input_video") return mediaOf(typeof part.video_url === "string" ? part.video_url : part.video_url?.url)
  if (type === "file" || type === "input_file") return fileOf(part)
  if (isAudioPart(part)) return audioOf(part)
  return null
}

// A chat typed into a new agy (turnOf, seedSteps) attaches the images and
// videos of its newest message, the user's or the tool results after the
// last answer, every one, and of the turns before it only the newest few:
// RECENT_MEDIA at most, RECENT_MEDIA_BYTES in all. Each older one is a
// line that says it was there (EARLIER_MEDIA). All of them go on the one
// message typed, so a chat whose tools return a screenshot a turn would
// otherwise send each one again, every time it is typed in, as new input
// (the cache is of the agy before), and push the conversation agy had
// compacted back over its size (mayne_wong on X: 20 to 40 images, 12 to
// 16 MB a request).
export const RECENT_MEDIA = 3
export const RECENT_MEDIA_BYTES = 4 * MB
const EARLIER_MEDIA = (kind) => `[an earlier ${kind}, not attached again]`

// The images agy said it can't decode (invalidPromptFailure), by the digest
// of their bytes: each later prompt has a note in the place of one, as
// agy-cli leaves them out (plugins#2249/#2250), so one bad image doesn't end
// a conversation that goes on carrying it. 256 kept, the newest last.
const undecodableImages = new Map()
const UNDECODABLE_KEPT = 256
const imageDigest = (data) => createHash("sha256").update(data).digest("hex")
const UNDECODABLE_NOTE = (type) => `[An image (${type}) was here; agy could not decode it, so it was left out]`

function rememberUndecodable(image) {
  const key = imageDigest(image.data)
  undecodableImages.delete(key)
  undecodableImages.set(key, true)
  while (undecodableImages.size > UNDECODABLE_KEPT) undecodableImages.delete(undecodableImages.keys().next().value)
}

const undecodable = (m) => kindOf(m.type) === "image" && undecodableImages.size > 0 && undecodableImages.has(imageDigest(m.data))

// A Codex compaction's summary starts with this, Codex's own words
// (codex-rs SUMMARY_PREFIX, and magpie's codexsummary.Prefix for the
// compactions it answers)
const COMPACTION_SUMMARY = "Another language model started to solve this problem and produced a summary of its thinking process."

// isCompactionSummary is whether a user message's text, or one of its
// parts, is a Codex compaction's summary
function isCompactionSummary(value) {
  const text = typeof value === "string" ? value : value?.type === "text" ? value.text : ""
  return typeof text === "string" && text.trimStart().startsWith(COMPACTION_SUMMARY)
}

// earlierMedia is the parts of the chat's media that go as EARLIER_MEDIA:
// before the newest message, past the newest RECENT_MEDIA or
// RECENT_MEDIA_BYTES, and every one older than the first that doesn't fit.
// Each is the part's kind by the part itself. One that can't be read is
// left to partsOf to refuse while it would be attached, and goes as a line
// past that.
//
// After a Codex compaction the chat has no answer at all: the user messages
// Codex kept, with their media, then its summary, then the new message,
// which magpie hands over as one user message. What comes before the
// summary is earlier too; with no answer to count back from, every kept
// screenshot went again, 17 images of 32 MB (GoldenLoaf12h on X).
export function earlierMedia(messages) {
  const skip = new Map()
  let last = messages.findLastIndex((m) => m?.role === "assistant")
  // the parts of messages[last] before `end` are earlier ones
  let end = Infinity
  for (let i = messages.length - 1; i > last; i--) {
    const content = messages[i]?.role === "user" ? messages[i].content : null
    const at = typeof content === "string" ? (isCompactionSummary(content) ? 0 : -1)
      : Array.isArray(content) ? content.findLastIndex(isCompactionSummary) : -1
    if (at >= 0) {
      last = i
      end = at
      break
    }
  }
  let n = 0
  let size = 0
  let full = false
  for (let i = last; i >= 0; i--) {
    const parts = Array.isArray(messages[i]?.content) ? messages[i].content : []
    for (let j = Math.min(parts.length, i === last ? end : Infinity) - 1; j >= 0; j--) {
      // Older turns' PDFs and Office documents are always skipped by metadata
      // alone (never decoded or re-staged), so a malformed, oversized, or
      // URL-only document in an earlier turn never poisons later turns and
      // read_file stays least-privilege.
      const earlierDoc = stagedDocKindOf(parts[j])
      if (earlierDoc) {
        skip.set(parts[j], STAGED_NAME[earlierDoc])
        continue
      }
      let m
      try {
        m = mediaPart(parts[j])
      } catch {
        if (full) skip.set(parts[j], /video/.test(parts[j]?.type) ? "video" : "image")
        continue
      }
      if (!m) continue
      // an image agy can't decode never takes a recent slot; partsOf leaves a note
      if (undecodable(m)) continue
      if (isStagedDocType(m.type)) {
        skip.set(parts[j], STAGED_NAME[kindOf(m.type)])
        continue
      }
      if (!full && n < RECENT_MEDIA && size + m.data.length <= RECENT_MEDIA_BYTES) {
        n++
        size += m.data.length
        continue
      }
      full = true
      skip.set(parts[j], kindOf(m.type))
    }
  }
  return skip
}

// media is a list partsOf adds a chat's media to, those in skip
// (earlierMedia) left out; pdfs collects staged PDFs separately so they
// are never pasted into agy's image/video attachment prompt.
const mediaList = (skip = new Map()) => Object.assign([], { skip, pdfs: [], pdfNonce: randomBytes(8).toString("hex") })

// partsOf is a message's text, each image or video in it marked where it
// was and added to media, or, one media.skip has, a line that it was there.
function partsOf(content, media, { allowPdf = true } = {}) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const out = []
  const add = (m) => {
    const k = kindOf(m.type)
    if (k === "pdf" || k === "office" || k === "audio") {
      if (!allowPdf) throw unfit(`${TAKES}; the message has ${k === "pdf" ? "a PDF" : named(m.type)}`)
      if (media.pdfs.length >= PDF_MAX_COUNT) {
        const kinds = new Set([k, ...media.pdfs.map((d) => kindOf(d.type))])
        const what = kinds.has("office") ? "documents" : !kinds.has("audio") ? "PDFs" : kinds.size > 1 ? "attached files" : "audio files"
        throw unfit(`too many ${what} in one message (max ${PDF_MAX_COUNT})`)
      }
      const placeholder = `__MAGPIE_PDF_${media.pdfNonce}_${media.pdfs.length}__`
      media.pdfs.push({ ...m, placeholder })
      out.push(placeholder)
      return
    }
    if (undecodable(m)) {
      out.push(UNDECODABLE_NOTE(m.type))
      return
    }
    media.push(m)
    out.push(mediaMark(k, media.filter((x) => kindOf(x.type) === k).length))
  }
  for (const part of content) {
    const type = part?.type
    if (media.skip?.has(part)) {
      out.push(EARLIER_MEDIA(media.skip.get(part)))
      continue
    }
    if (type === "text" || type === "input_text") out.push(part.text ?? "")
    else if (type === "image_url" || type === "input_image") add(mediaOf(typeof part.image_url === "string" ? part.image_url : part.image_url?.url))
    else if (type === "video_url" || type === "input_video") add(mediaOf(typeof part.video_url === "string" ? part.video_url : part.video_url?.url))
    else if (type === "file" || type === "input_file") add(fileOf(part))
    else if (isAudioPart(part)) add(audioOf(part))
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
function compactOverride(env = process.env) {
  const key = Object.keys(env || {}).find((k) => k.toUpperCase() === "AGY_CLI_AUTO_COMPACT_OVERRIDE")
  return key === undefined ? "100%" : String(env[key] ?? "").trim()
}
export function contextOf(id, env = process.env) {
  const family = String(id ?? "").replace(/-(?:minimal|low|medium|high|xhigh|max)$/i, "")
  if (/^claude-(?:opus|sonnet)-4-6(?:-thinking)?$/i.test(family)) return 250_000
  if (/^claude-/i.test(family)) return 1_000_000
  if (/^gpt-oss-120b$/i.test(family)) return 131_072
  // Gemini 4 Neon's server-default auto-compaction in agy is 512K (#2576),
  // while its raw window is 1M when AGY_CLI_AUTO_COMPACT_OVERRIDE is active
  // (default "100%" in agyEnv, plugins#2761). If the user explicitly clears
  // AGY_CLI_AUTO_COMPACT_OVERRIDE="", keep 512K so clients compact before agy.
  if (/^gemini-4-neon$/i.test(family) && !compactOverride(env)) return 524_288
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
  return `[${status} of ${of}]\n${partsOf(message.content, media).trim()}`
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

// what a conversation whose last step was cut off is typed when its request
// comes again with nothing new (stoppedAt): agy sends the model nothing
// until it is given a message
export const GO_ON_NOTE = "(system note: your last step was cut off before it was done. Go on from there.)"
// what a chat that ends on the assistant's own words (a client going on
// from a cut or finished reply) is typed with, as opencode-agy-cli-auth's
// continuation carrier says it
const CONTINUE_NOTE = "(system note: the last message above is part of your own reply; continue exactly from where it stops, and do not repeat it.)"

// continued is the chat with the user's note after a last message of the
// assistant's that is words alone, so it ends on a message agy can answer.
// A last message with calls nobody answered, or with no words, or a chat
// in which the user never spoke, is left as it is, for the caller to
// refuse.
export function continued(messages) {
  const last = Array.isArray(messages) ? messages.at(-1) : null
  if (last?.role !== "assistant" || (Array.isArray(last.tool_calls) && last.tool_calls.length)) return messages
  if (!partsOf(last.content, []).trim()) return messages
  if (!messages.some((m) => m?.role === "user")) return messages
  return [...messages, { role: "user", content: CONTINUE_NOTE }]
}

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
// is refused. Of the earlier turns' images and videos only the newest few
// are attached again (earlierMedia).
// A file magpie could only name in words (ATTACHMENT_NOTE) in the last
// user message is refused: the model would be told of a file it can't
// see. One in an earlier turn stays, as what was said then.
export function turnOf(messages, budget = INPUT_BUDGET) {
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
        const text = outgoing(partsOf(m?.content, media, { allowPdf: false }).trim()).trim()
        if (text) system.push(text)
      } else if (m?.role === "user") {
        const text = partsOf(m?.content, media).trim()
        if (text || owed) turns.push({ role: m.role, text: cloakUser(owing(text).trim()), m })
      } else if (m?.role === "assistant") {
        // Everything turnOf builds is typed into agy as one user message, so
        // replayed Assistant turns sit inside a user turn upstream and need
        // cloakUser too (plugins#1874).
        const text = cloakUser(partsOf(m?.content, media).trim())
        if (text) turns.push({ role: m.role, text, m })
        const note = unanswered(m, calls)
        if (note) owed = owed ? `${owed}\n${note}` : note
      } else if (m?.role === "tool") {
        turns.push({ role: "tool", text: cloakUser(owing(toolResultText(m, media, calls))), m })
      }
    }
    return { system, turns }
  }
  const skip = earlierMedia(messages)
  let { system, turns } = read(messages, mediaList(skip))
  if (!turns.length || turns.at(-1).role === "assistant" || endsOnAssistant(messages)) throw refuse("the last message is not the user's or a tool's result")
  const note = ATTACHMENT_NOTE.exec(turns.at(-1).text)
  if (note) throw unfit(`${TAKES}; the message has ${named(note[1])}`)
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
  const media = mediaList(skip)
  ;({ system, turns } = read(messages.filter((m) => m?.role === "system" || m?.role === "developer" || kept.has(m)), media))
  // cut: something of the chat is left out
  const cut = cutInstructions || from > 0
  const pdfField = media.pdfs.length ? { pdfs: [...media.pdfs] } : {}
  if (bare && !system.length) return { prompt: turns[0].text, media: [...media], ...pdfField, cut }
  const parts = []
  if (system.length) parts.push(cutInstructions ? instructions : system.join("\n\n"))
  const before = turns.slice(0, -1).map(said)
  if (from > 0) before.unshift(`[${from} earlier message${from === 1 ? " is" : "s are"} left out here: the conversation is longer than one message takes]`)
  if (before.length) parts.push(before.join("\n\n"))
  parts.push(bare ? turns[0].text : said(turns.at(-1)))
  return { prompt: parts.join("\n\n"), media: [...media], ...pdfField, cut }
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
// came, as their marks in the steps say: the newest message's, and of the
// steps' only the newest few (earlierMedia), the rest a line in the step.
export function seedSteps(messages, budget = INPUT_BUDGET) {
  if (!Array.isArray(messages) || !messages.length) throw refuse("no messages")
  messages = continued(messages)
  const media = mediaList(earlierMedia(messages))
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
      const text = outgoing(partsOf(m?.content, media, { allowPdf: false }).trim()).trim()
      if (text) system.push(text)
    } else if (m?.role === "user") {
      const text = cloakUser(partsOf(m?.content, media).trim())
      if (text) add("user", text)
    } else if (m?.role === "assistant") {
      // the model's words alone: seeded as a real model turn (kept as written),
      // while unanswered call notes are written as a user step and need cloakUser
      const text = partsOf(m?.content, media).trim()
      if (text) add("model", text)
      const note = unanswered(m, calls)
      if (note) add("user", cloakUser(note))
    } else if (m?.role === "tool") {
      add("user", cloakUser(toolResultText(m, media, calls)))
    }
  }
  if (groups.at(-1)?.role !== "user" || endsOnAssistant(messages)) throw refuse("the last message is not the user's or a tool's result")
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
  // Never write internal document placeholders into the persisted conversation DB:
  // stagePdfs() prepends the real staged paths into `prompt` for any PDF/Office
  // file whose placeholder landed in an earlier chunked step.
  if (media.pdfs.length) {
    for (const step of steps) {
      if (typeof step.text !== "string") continue
      for (const doc of media.pdfs) {
        if (step.text.includes(doc.placeholder)) {
          const what = { pdf: "PDF", audio: "audio file" }[kindOf(doc.type)] ?? "document"
          step.text = step.text.replaceAll(doc.placeholder, () => `[an attached ${what}, provided in the current message]`)
        }
      }
    }
  }
  return { steps, prompt, media: [...media], ...(media.pdfs.length ? { pdfs: [...media.pdfs] } : {}) }
}

// seedOf is a chat too long for one message (turnOf would leave some of it
// out, or its newest message is longer than one) written as a conversation
// of the account's agy, for a turn to start with: { id, prompt, media, pdfs,
// seeded }, or null when no store can be written here.
export function seedOf(home, messages) {
  if (!canSeed()) return null
  const { steps, prompt, media, pdfs } = seedSteps(messages)
  const id = writeConversation(home, steps)
  if (id) made.add(id)
  return id ? { id, prompt, media, ...(pdfs?.length ? { pdfs } : {}), seeded: true } : null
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

// stagePdfs writes a turn's PDF and Office documents atomically into dir as
// <sha256>.<ext> (never following symlinks) and replaces each placeholder in
// prompt with an explicit read_file instruction pointing at the staged file.
export function stagePdfs(dir, pdfs, prompt) {
  if (!pdfs?.length) return prompt
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const dirStat = fs.lstatSync(dir)
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error("attachments directory is not a regular directory")
  }
  const realDir = fs.realpathSync(dir)
  let out = prompt
  const extra = []
  for (const doc of pdfs) {
    const ext = doc.ext ?? stagedExtOf(doc.type)
    if (!/^[0-9a-f]{64}$/.test(String(doc.hash ?? "")) || (ext !== "pdf" && !AUDIO_EXTS.has(ext) && !Object.hasOwn(OFFICE_LABELS, ext))) {
      throw new Error("invalid staged document metadata")
    }
    const file = path.join(realDir, `${doc.hash}.${ext}`)
    if (fs.existsSync(file)) {
      const st = fs.lstatSync(file)
      if (st.isSymbolicLink() || !st.isFile()) throw new Error("staged document path is not a regular file")
    } else {
      const part = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.part`
      let fd
      try {
        fd = fs.openSync(part, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600)
        fs.writeFileSync(fd, doc.data)
        fs.closeSync(fd)
        fd = undefined
        fs.renameSync(part, file)
      } catch (err) {
        if (fd !== undefined) try { fs.closeSync(fd) } catch {}
        try { fs.unlinkSync(part) } catch {}
        throw err
      }
    }
    const label = doc.filename ? ` (${doc.filename})` : ""
    const kindText = ext === "pdf" ? "a PDF" : AUDIO_EXTS.has(ext) ? "an audio file" : `a${/^[aeiou]/i.test(OFFICE_LABELS[ext]) ? "n" : ""} ${OFFICE_LABELS[ext]}`
    const note = `[The user attached ${kindText}${label}: ${file}. Read it with read_file before answering.]`
    if (doc.placeholder && out.includes(doc.placeholder)) {
      out = out.replaceAll(doc.placeholder, () => note)
    } else {
      extra.push(note)
    }
  }
  return extra.length ? `${extra.join("\n")}\n\n${out}` : out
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
  return platform === "win32" ? win32Input(paste) : paste
}

// win32Input is a paste as Windows' pseudo console takes it whole.
// ConPTY drops the paste markers from ordinary VT input (Windows 10's), and
// turns its text into key events of the keyboard layout: a character that
// is neither on the layout, a letter nor wide (—, “ ”, …, →, ™, every
// emoji) goes as Alt+numpad keys whose character comes only as Alt is
// let go, and agy (bubbletea, which reads key presses) never gets it:
// "ask — a" reached agy as "ask  a" (plugins#2406). Win32 input mode
// carries the whole paste as Unicode key-down events, markers and all.
// Each record is CSI Vk;Sc;Uc;Kd;Cs;Rc_, with Uc one UTF-16 code unit.
// Older Windows ConPTY (e.g. Windows 11 22000 conhost) corrupts a Win32
// input-mode sequence that straddles a 256-byte read boundary; leading
// zeros on numeric parameters keep every record within one 256-byte block
// so the whole paste still goes in a single write. A paste of tens of
// thousands of characters can still reach agy with a stretch out of order,
// as raw text can: its reader hands on a buffer it then writes the next
// read into (charmbracelet/ultraviolet#241).
function win32Input(paste) {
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

const JOINER = "\u2060"

// keyless is text without the control characters a terminal takes for keys,
// its line breaks as "\n". The words typed into agy's prompt are a caller's,
// or a file's or a page's a tool read: "\x1b[201~" in them ended the paste,
// and what followed reached agy as keys, Enter and "!" (its shell mode)
// among them, so a message could run a command on this computer. Only a tab
// and a line break stay; without ESC no end of a paste can be put together
// again from its pieces.
export function keyless(text) {
  return String(text ?? "").replace(/\r\n?|[\v\f\u0085]/g, "\n").replace(/[\0-\x08\x0e-\x1f\x7f-\x9f]/g, "")
}

// typable is text as it can be typed into agy's prompt and stay a message:
// - keyless.
// - a message that is one of agy's own commands, or the start of one
//   ("/logou": Enter takes the first the list offers), was run, not sent:
//   a word joiner before the "/" keeps it a message. A path, "/usr/bin", is
//   none.
// - an "@" word at the very end leaves agy's file list open, which looks
//   the path up on this computer, and Enter takes a file from it, not the
//   message: a space after it closes the list. An email address opens none.
export function typable(text) {
  let t = keyless(text)
  const command = /^([\s\p{Cf}]*)\/(?!\u2060)[^\s/]*(?=\s|$)/u.exec(t)
  if (command && !command[1].endsWith(JOINER)) t = command[1] + JOINER + t.slice(command[1].length)
  const end = t.trimEnd()
  const last = /\S*$/.exec(end)[0]
  return last.includes("@") && !/^[^\s@]*[\p{L}\p{N}]@[\p{L}\p{N}.-]+$/u.test(last) ? `${end} ` : t
}

// textPastes is the bracketed pastes that type text into agy's prompt.
// agy 1.5.29 takes a paste that names only files that are there (one path
// or several, quoted or not, a newline after or not) for attachments, not
// text: pi sent a screenshot's quoted path as the whole message, agy
// attached it and left the prompt empty, Enter sent nothing, and the turn
// ended in "no turn in 60s". Such text goes in two pastes, cut before the
// first path's last character, so neither names a file and agy types
// both as one message. Paths are read against cwd, agy's folder. On
// Windows each goes as key events (win32Input), as an attachment does.
// Nothing visible to type is no paste at all: a terminal sends an empty one
// when only an image is copied, for the program to read the clipboard.
export function textPastes(text, cwd = process.cwd(), platform = process.platform, exists = fs.existsSync) {
  const words = typable(text)
  if (!words.trim()) return []
  const pastes = bracketed(words, cwd, platform, exists)
  return platform === "win32" ? pastes.map(win32Input) : pastes
}

function bracketed(text, cwd, platform, exists) {
  const pieces = (cut) => [text.slice(0, cut), text.slice(cut)].filter(Boolean).map((t) => `\x1b[200~${t}\x1b[201~`)
  const names = (f) => namesFile(f, cwd, platform, exists)
  let first = 0
  let from = 0
  for (const line of text.split("\n")) {
    const at = from
    from += line.length + 1
    const bare = line.trim()
    if (!bare) continue
    // a line's paths: the whole line when it names a file (a bare path with
    // spaces), else its words when every word does
    const whole = names(bare)
    const words = whole ? [] : [...line.matchAll(/"[^"]*"|'[^']*'|(?:\\.|[^\s"'])+/g)]
    const paths = whole ? [{ 0: bare, index: line.indexOf(bare), named: whole }] : words
    for (const p of paths) {
      const named = p.named ?? names(p[0])
      if (named === AWAY) return pieces(at + p.index + awayCut(p[0]))
      if (!named) return [pieces(text.length)[0]]
      first ||= at + p.index + p[0].length
    }
    if (!whole && (!words.length || line.replace(/"[^"]*"|'[^']*'|(?:\\.|[^\s"'])+/g, "").trim())) return [pieces(text.length)[0]]
  }
  return first ? pieces(Math.max(1, first - 1)) : [pieces(text.length)[0]]
}

// AWAY is what namesFile says of a path on a stranger's computer
// (strangersPath): not looked at, by agy either. \\host\share\x.png goes to
// agy as "\\" and "host\share\x.png", which name nothing outside this computer.
const AWAY = "away"
const awayCut = (token) => /^[^\\/]*(?:[\\/]{2,}|[\\/])/.exec(token)?.[0].length ?? 1

function namesFile(token, cwd, platform, exists) {
  let f = /^(["']).*\1$/s.test(token) ? token.slice(1, -1) : platform === "win32" ? token : token.replace(/\\(.)/g, "$1")
  if (/^file:\/\//i.test(f)) {
    try {
      const { hostname } = new URL(f)
      if (hostname && strangersPath(`//${hostname}/share`, { platform })) return AWAY
      f = fileURLToPath(f)
    } catch { return false }
  }
  if (f === "~" || f.startsWith("~/") || (platform === "win32" && f.startsWith("~\\"))) f = path.join(os.homedir(), f.slice(1))
  if (strangersPath(f, { platform })) return AWAY
  return f !== "" && exists(path.resolve(cwd, f))
}

// attached is how many files agy's prompt shows attached ("📎 2 media
// attached"), 0 for none.
export function attached(screen) {
  const m = /📎\s*(\d+)\s+media attached/.exec(String(screen ?? ""))
  return m ? Number(m[1]) : 0
}

// queuedCount is how many steered messages agy shows right above its input
// box's "⎿  Sending to agent..." line (0 when none is being sent). Scoped to
// the status area immediately above the input box so echoed tool output
// mentioning "Sending to agent..." is never mistaken for a queued steer.
export function queuedCount(screen) {
  const lines = String(screen ?? "").split("\n")
  let end = lines.length
  let rules = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^[─━]{4,}/.test(lines[i].trim())) {
      end = i
      if (++rules === 2) break
    }
  }
  let at = end - 1
  while (at >= 0 && (!lines[at].trim() || lines[at].trim() === "Press up to edit queued messages")) at--
  if (at < 0 || !/^⎿\s+Sending to agent\.\.\.$/.test(lines[at].trim())) return 0
  let count = 0
  for (let i = at - 1; i >= 0; i--) {
    const t = lines[i].trim()
    if (t.startsWith("▸ ")) count++
    else if (!t || /^[─━]{4,}|Working\.\.\.|^[●○]/.test(t)) break
    else if (!/^\s{2,}/.test(lines[i])) break
  }
  return count
}

function promptHasInput(screen) {
  const lines = String(screen ?? "").split("\n")
  let last = -1
  let prev = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^[─━]{4,}/.test(lines[i].trim())) {
      if (last < 0) last = i
      else {
        prev = i
        break
      }
    }
  }
  if (prev < 0) return false
  return lines.slice(prev + 1, last).some((l) => /^>\s*\S/.test(l.trim()))
}

const SPINNER_PREFIX = /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]\s/
const RETRYING_SPINNER = /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]\s+.*\bretrying in (?:\d+(?:\.\d+)?(?:h|ms|m|s|µs|us|ns))+/i

// retryingDraw is whether agy's active status area right above the prompt box
// is drawing an upstream retry countdown (e.g. "⣯ Model unavailable (attempt
// 4/9), retrying in 17s..." or "retrying in 1m4s..."). Its spinner and ticking
// countdown redraw the screen continuously while BUSY stays on the footer,
// which must not advance drawnAt as model progress and defeat streamIdleTimeout().
export function retryingDraw(screen) {
  const lines = String(screen ?? "").split("\n")
  let end = lines.length
  let rules = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^[─━]{4,}/.test(lines[i].trim())) {
      end = i
      if (++rules === 2) break
    }
  }
  if (rules < 2) {
    const busyAt = lines.findLastIndex((l) => l.includes(BUSY))
    if (busyAt >= 0) end = busyAt
  }
  let pending = []
  let scanned = 0
  for (let i = end - 1; i >= 0 && scanned < 16; i--) {
    const raw = lines[i]
    const t = raw.trim()
    if (!t) {
      if (pending.length) break
      continue
    }
    scanned++
    if (/^└\s*Tip:/i.test(t) || t === "Press up to edit queued messages" || /^⎿\s+Sending to agent\.\.\.$/.test(t) || t.startsWith("▸ ")) {
      pending = []
      continue
    }
    if (SPINNER_PREFIX.test(t)) {
      const status = pending.length ? `${t} ${pending.join(" ")}` : t
      return RETRYING_SPINNER.test(status)
    }
    if (/^\s{2,}/.test(raw) && pending.length < 4) {
      pending.unshift(t)
      continue
    }
    return false
  }
  return false
}

// ---- one turn in agy's TUI

const claimed = new Set()
// made is the conversations this process's own turns created (new turns or
// seeded stores, never resumed ones): sweepHome forgets one of them ORPHAN_MS
// after its last write once no list has it and no agy here holds it. Any other
// id may belong to another magpie process on the same account home (in its own
// memory after this process saved over KEPT_FILE, or held by its waiting agy up
// to PARK_DEFAULT_MS) and is forgotten only past KEEP_MS.
const made = new Set()
// holding is how many agys have each conversation open, and requests on
// their way to one (carriedOn's claim, until its agy has it): a
// conversation is put back as it was (restored) only when none has it
const holding = new Map()
// pendingForget records conversations evicted from the kept list while an agy
// still held them open; once the last hold releases, forget() runs unless the
// conversation was kept again in the meantime.
const pendingForget = new Map()
export function hold(id) {
  if (!id) return () => {}
  holding.set(id, (holding.get(id) ?? 0) + 1)
  let held = true
  return () => {
    if (!held) return
    held = false
    const n = (holding.get(id) ?? 1) - 1
    if (n > 0) holding.set(id, n)
    else {
      holding.delete(id)
      const pendingHome = pendingForget.get(id)
      if (pendingHome) {
        pendingForget.delete(id)
        const list = keptByHome.get(pendingHome)
        if (!list || ![...list.values()].some((o) => o.id === id)) forget(brainOf(pendingHome), id)
      }
    }
  }
}

// answerOf is the turn's answer in agy's transcript: a conversation agy
// started since `before`, whose user input is the prompt, and its last
// PLANNER_RESPONSE. The screen is not read for it: agy draws a refused
// call there too. A turn that carries a conversation on (`from`: its id
// and the transcript's length in lines before the turn) looks in that
// one alone, past those lines.
//
// The input agy wrote may not be the prompt to the character: a paste can
// lose some (Windows' ConPTY dropped —, “ ” and … before agy had them,
// plugins#2406), so the words are also found by their letters and digits
// alone (lettersOf), and a carried-on conversation's first user input
// past those lines is the turn's.
export function answerOf(brain, before, prompt, own = null, from = null, owns = null) {
  // its own words, not an image's or a video's mark, which other turns have too
  const lines = prompt.split("\n").map((l) => l.trim())
  const snip = (lines.find((l) => l.replace(MEDIA_MARK, "").trim()) ?? lines.find(Boolean))?.slice(0, 60) ?? ""
  const letters = lettersOf(snip)
  const has = (v) => typeof v === "string" && (v.includes(snip) || (letters !== "" && lettersOf(v).includes(letters)))
  let ids = []
  if (from) ids = [from.id]
  else try { ids = fs.readdirSync(brain) } catch {}
  for (const id of ids) {
    // another turn's, of the same words, running beside this one
    if (!from && (before.has(id) || (claimed.has(id) && id !== own))) continue
    let rows
    try { rows = fs.readFileSync(transcriptOf(brain, id), "utf8").split("\n") } catch { continue }
    // a transcript agy wrote again shorter (compacted) is read whole. Past
    // the lines it had before the turn, when it had some, every row is the
    // turn's, as finalOf counts them
    const past = Boolean(from) && from.line > 0 && rows.length > from.line
    if (from && rows.length > from.line) rows = rows.slice(from.line)
    else if (from?.afterTool) rows = []
    let mine = Boolean(from?.afterTool)
    let answer = ""
    for (const line of rows) {
      let row
      try { row = JSON.parse(line) } catch { continue }
      const type = row.type ?? row.Type
      const content = row.content ?? row.Content
      if (type === "PLANNER_RESPONSE") {
        if (mine && typeof content === "string" && content) answer = content
      } else if (!mine && ((past && type === "USER_INPUT") || (snip && Object.values(row).some(has)))) {
        mine = true
      }
    }
    if (mine && (from || !owns || id === own || owns(id))) return { id, answer }
  }
  return null
}

// lettersOf is text's ASCII letters and digits and its letters from U+3000
// to U+FFFF (中, か, 한), with nothing between them: what a raw paste kept
// on every Windows it was seen on, where U+0080 to U+2FFF (—, “ ”, é on a
// layout without it) and every emoji were lost (plugins#2406). A turn's
// words are matched on it when they aren't found as they are.
export const lettersOf = (s) => String(s ?? "").replace(/[^A-Za-z0-9\u3000-\uFFFF]|[^\p{L}0-9]/gu, "")

const transcriptOf = (brain, id) => path.join(brain, id, ".system_generated", "logs", "transcript_full.jsonl")

// finalOf is the turn's answer when agy's transcript says the turn is
// over, "" when it doesn't: its last row a PLANNER_RESPONSE agy marked
// DONE, with text and no tool calls (a step with calls goes on once they
// have their results). A turn that carries a conversation on (`from`)
// counts only the rows past the transcript's length before it; a
// transcript no longer than that has none of this turn's.
export function finalOf(brain, id, from = null) {
  if (!id) return ""
  let rows
  try { rows = fs.readFileSync(transcriptOf(brain, id), "utf8").split("\n") } catch { return "" }
  if (from) rows = rows.length > from.line ? rows.slice(from.line) : []
  for (let i = rows.length - 1; i >= 0; i--) {
    let row
    try { row = JSON.parse(rows[i]) } catch { continue }
    const content = row.content ?? row.Content
    const calls = row.tool_calls ?? row.toolCalls
    if ((row.type ?? row.Type) !== "PLANNER_RESPONSE" || (row.status ?? row.Status) !== "DONE") return ""
    if (typeof content !== "string" || !content.trim() || (Array.isArray(calls) && calls.length)) return ""
    return content
  }
  return ""
}

// how long agy's screen and transcript stay as they are, the transcript
// saying the turn is over, before the turn ends though the screen never
// showed agy back at its prompt (finalOf, plugins#2234)
function stillTimeout() {
  const n = Number(process.env.AGY_TUI_STILL_MS)
  return Number.isFinite(n) && n > 0 ? n : STILL_MS
}

// Parameters agy treats as its own tool-call metadata and strips before
// calling the MCP server: toolSummary on every agy (including 1.5.30), and
// explanation, toolAction and waitForPreviousTools on agy <= 1.5.29.
// agy still writes the model's full args into transcript_full.jsonl.
const AGY_STRIPPED_ARGS = ["toolSummary", "explanation", "toolAction", "waitForPreviousTools"]
const AGY_STRIPPED_SET = new Set(AGY_STRIPPED_ARGS)

// A completed planner row declares the full batch. The helper's callbacks
// alone cannot tell us if another call belongs to the same generation.
// Each entry keeps both its normalized identity and the raw transcript args
// so clientCall can restore model-supplied values agy stripped before MCP.
export function toolBatchOf(brain, id, after) {
  if (!id) return null
  let lines
  try { lines = fs.readFileSync(transcriptOf(brain, id), "utf8").trimEnd().split("\n") } catch { return null }
  for (const line of lines.reverse()) {
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row.type !== "PLANNER_RESPONSE") continue
    if (row.status !== "DONE" || !Number.isInteger(row.step_index) || row.step_index <= after || !row.tool_calls?.length) return null
    const clientCalls = row.tool_calls.filter((call) => call?.name !== "read_file" && call?.name !== "view_file" && call?.name !== "search_web")
    if (!clientCalls.length) return null
    return {
      step: row.step_index,
      calls: clientCalls.map((call) => ({
        id: toolIdentity(call.name, call.args),
        args: call.args && typeof call.args === "object" && !Array.isArray(call.args) ? call.args : {},
      })),
    }
  }
  return null
}

function toolIdentity(name, args) {
  const sorted = (value) => {
    if (Array.isArray(value)) return value.map(sorted)
    if (!value || typeof value !== "object") return value
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
  }
  const parameters = {}
  if (args && typeof args === "object" && !Array.isArray(args)) {
    for (const [key, value] of Object.entries(args)) {
      if (!AGY_STRIPPED_SET.has(key)) parameters[key] = value
    }
  }
  return JSON.stringify([bareName(name), sorted(parameters)])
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
// When a Gemini turn carries staged PDFs, read_file(*) is removed from deny
// (agy evaluates deny before allow). Because workspace PreToolUse hooks fail
// open if they crash/timeout (Antigravity hooks.md), pdfDenyRules() layers
// recursive read_file(<dir>) deny rules over .agents, AGENTS.md, account
// homes, the host user's home, and sensitive system roots (excluding any
// ancestor of pdfDir) as defense-in-depth alongside tool-gate.mjs.
export const AGY_DENIED_WITH_PDF = ["write_file(*)", "command(*)", "execute_url(*)"]

function permPath(p, platform = process.platform) {
  let s = String(p ?? "")
  if (platform === "win32") s = s.replace(/^[A-Za-z]:/, "").replace(/\\/g, "/")
  return s.replace(/\/+$/, "") || "/"
}

function isAncestorPath(candidate, target, pathMod = path) {
  const rel = pathMod.relative(pathMod.resolve(candidate), pathMod.resolve(target))
  return rel === "" || (!rel.startsWith("..") && !pathMod.isAbsolute(rel))
}

const HOME_SENSITIVE_SUBDIRS = [".ssh", ".aws", ".gnupg", ".config", ".gemini", "Documents", "Desktop", "Downloads"]
const WIN_HOME_SENSITIVE_SUBDIRS = [...HOME_SENSITIVE_SUBDIRS, "AppData\\Roaming"]
const MAX_SIBLING_DENY = 128

export function pdfDenyRules(ws, pdfDir, home, ownHome = null, platform = process.platform, hostHome = null) {
  const pathMod = platform === "win32" ? path.win32 : path.posix
  let realPdfDir = pathMod.resolve(pdfDir)
  if (platform === process.platform) {
    try { realPdfDir = fs.realpathSync(pdfDir) } catch {}
  }
  const rules = [...AGY_DENIED_WITH_PDF]
  const seen = new Set(rules)
  const pushRule = (v) => {
    if (isAncestorPath(v, realPdfDir, pathMod) || isAncestorPath(v, pdfDir, pathMod)) return
    const rule = `read_file(${permPath(v, platform)})`
    if (!seen.has(rule)) {
      seen.add(rule)
      rules.push(rule)
    }
  }
  // When a sensitive root (such as the user's home on Windows, where %TEMP%
  // lives under %USERPROFILE%\AppData\Local\Temp) is an ancestor of pdfDir,
  // walk down the path toward pdfDir and deny every sibling entry at each
  // level so only the narrow corridor to pdfDir stays open.
  const denyCorridorSiblings = (ancestorDir) => {
    if (platform !== process.platform) return
    let cur = ancestorDir
    try { cur = fs.realpathSync(ancestorDir) } catch { return }
    const rel = pathMod.relative(cur, realPdfDir)
    if (!rel || rel.startsWith("..") || pathMod.isAbsolute(rel)) return
    const segs = rel.split(pathMod.sep).filter(Boolean)
    for (const nextSeg of segs) {
      let entries
      try { entries = fs.readdirSync(cur) } catch { break }
      let added = 0
      for (const name of entries) {
        if (platform === "win32" ? name.toLowerCase() === nextSeg.toLowerCase() : name === nextSeg) continue
        if (added >= MAX_SIBLING_DENY) break
        pushRule(pathMod.join(cur, name))
        added++
      }
      cur = pathMod.join(cur, nextSeg)
    }
  }
  const addDir = (p, { expandAncestor = false, fallbackSubdirs = [] } = {}) => {
    if (!p) return
    const variants = [pathMod.resolve(p)]
    if (platform === process.platform) {
      try {
        const r = fs.realpathSync(p)
        if (r !== variants[0]) variants.push(r)
      } catch {}
    }
    for (const v of variants) {
      if (isAncestorPath(v, realPdfDir, pathMod) || isAncestorPath(v, pdfDir, pathMod)) {
        if (expandAncestor) {
          for (const sub of fallbackSubdirs) pushRule(pathMod.join(v, sub))
          denyCorridorSiblings(v)
        }
        continue
      }
      pushRule(v)
    }
  }
  addDir(pathMod.join(ws, ".agents"))
  addDir(pathMod.join(ws, "AGENTS.md"))
  addDir(home)
  if (ownHome) addDir(ownHome)
  const resolvedHostHome = hostHome ?? (platform === process.platform ? os.homedir() : null)
  if (resolvedHostHome) {
    addDir(resolvedHostHome, {
      expandAncestor: true,
      fallbackSubdirs: platform === "win32" ? WIN_HOME_SENSITIVE_SUBDIRS : HOME_SENSITIVE_SUBDIRS,
    })
  }
  if (platform === "win32") {
    for (const winDir of ["C:\\Windows", "C:\\ProgramData"]) addDir(winDir)
  } else {
    for (const sysDir of ["/etc", "/private/etc", "/root", "/home", "/Users", "/proc", "/sys", "/run", "/opt", "/srv", "/mnt", "/media"]) {
      addDir(sysDir)
    }
  }
  return rules
}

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

// startupNotice is whether agy drew a dismissible startup announcement
// overlay over its prompt (mayne_wong on X: "Auto is now the default
// agent mode"), hiding READY ("? for shortcuts") until Esc closes it.
// Never matches once agy is at its prompt or busy with a turn.
export function startupNotice(screen) {
  const s = String(screen ?? "")
  if (s.includes(READY) || s.includes(BUSY)) return false
  return /Auto is now the default agent mode/i.test(s)
}

// choicesOf is the choices agy draws below the last line `from` matches
// (from it, `inclusive`, when it is the first choice), down to its "↑/↓
// Navigate" hint: each one's text, its number when it has one, and
// whether it is the one picked ("> ")
export function choicesOf(screen, from, inclusive = false) {
  const lines = String(screen ?? "").split("\n")
  const at = lines.findLastIndex((l) => from.test(l))
  if (at < 0) return []
  const out = []
  for (const l of lines.slice(inclusive ? at : at + 1)) {
    if (/↑\/↓ Navigate|^\s*enter (?:Submit|Confirm)/.test(l) || l.includes(BUSY) || l.includes(READY)) break
    const m = /^[ \t]*(>)?[ \t]*(?:(\d+)\.\s+)?(\S.*?)\s*$/.exec(l)
    if (m) out.push({ n: m[2] ? Number(m[2]) : null, text: m[3], picked: Boolean(m[1]) })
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
  const warn = lines.findLastIndex((l) => l.trimStart().startsWith("⚠") || INVALID_PROMPT_START.test(l.trim()))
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
const NOTICE_LINK_LINE = /^[A-Z][A-Za-z0-9 ]{0,40}: https:\/\/\S+$/
// agy 1.6.0 draws the upgrade link under its quota notice across two lines:
// "Upgrade to AI Ultra:\nhttps://antigravity.google/g1-upgrade?…"
const NOTICE_LINK_LABEL = /^[A-Z][A-Za-z0-9 ]{0,40}:$/
const NOTICE_LINK_URL = /^https:\/\/\S+$/
const NOTICE_ID_LINE = /^Error ID: [\w-]+$/
const hasNoticeId = (tail) => String(tail ?? "").split("\n").some((l) => NOTICE_ID_LINE.test(l.trim()))
// agy's line under a notice of a model call it tried again and gave up on
// (#2097: "Output retries exhausted after 4 attempts")
const NOTICE_RETRIES_LINE = /^Output retries exhausted after \d+ attempts?\.?$/
const noticeEnd = (l) => NOTICE_LINK_LINE.test(l) || NOTICE_ID_LINE.test(l) || NOTICE_RETRIES_LINE.test(l)

// noticeIn is the notice what agy drew last (screenTail) is, its wrapped
// lines joined, when only agy's own lines (noticeEnd, including wrapped
// URL continuation lines) follow it, else ""
function noticeIn(tail) {
  const raw = String(tail ?? "").split("\n").map((l) => l.trim()).filter(Boolean)
  const lines = []
  let linking = false
  for (const l of raw) {
    if (linking && LINK_PIECE.test(l) && !noticeEnd(l)) {
      lines[lines.length - 1] += l
      continue
    }
    if (lines.length && NOTICE_LINK_LABEL.test(lines[lines.length - 1]) && NOTICE_LINK_URL.test(l)) {
      lines[lines.length - 1] += " " + l
      linking = NOTICE_LINK_LINE.test(lines[lines.length - 1])
      continue
    }
    lines.push(l)
    linking = NOTICE_LINK_LINE.test(l)
  }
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
// agy's newer wording of the third-party one, "⚠ 5-hour third-party usage
// limit reached. Switch to Gemini models or wait for your limit to reset.
// Resets in 4h46m34s." (yowynn, plugins#2371), names its window, so it is
// matched by its shape, "⚠ N-hour … usage limit reached", as agy-cli's
// LIMIT_LINE is.
// agy 1.6.0 reworded the plan quota notice to "⚠ You've reached your
// Google AI Pro quota limit. Resets Dec 20 at 4:34 AM." followed by a
// two-line "Upgrade to AI Ultra:\nhttps://…" link and an Error ID.
// A Google Workspace seat's (Gemini Teams Premium) is worded by Google's
// server, with no reset: "⚠ Your usage limit has been reached. Contact
// your administrator to enable overages." (plugins#2857).
const QUOTA_NOTICE = /^⚠ (?:(?:Individual|Third-party) quota|(?:Usage|Quota) limit|\d+-(?:hour|day|week|month) (?:[A-Za-z-]+ ){0,3}usage limit) reached\b|^⚠ You(?:(?:'ve| have) reached your (?:[A-Za-z0-9.+_-]+ ){0,6}(?:quota|usage) limit|r (?:[A-Za-z0-9.+_-]+ ){0,6}(?:quota|usage) limit has been reached)\b/i
const CREDITS_NOTICE = /^⚠ Your AI credits balance is too low to continue\b/
const VERIFY_NOTICE = /^⚠ Verification Required\.?$/
const BUSY_NOTICE = /^⚠ Our servers are experiencing high traffic right now\b/
const AUTH_NOTICE = /^⚠ Authentication expired\. Please log back in\.?$/
const STATUS_NOTICE = /^⚠ ([A-Z][A-Z0-9_]*) \(code (\d{3})\): ?(.*)$/
const QUOTA_DETAIL = /QUOTA_EXHAUSTED|RESOURCE_EXHAUSTED|MODEL_CAPACITY_EXHAUSTED|code 429\b/i
const EXECUTOR_PREFIX = /^(?:agent executor error:\s*)?(?:generating and executing:\s*)?/i
const LOG_QUOTA_SIGNAL = /(?:RESOURCE_EXHAUSTED|QUOTA_EXHAUSTED|MODEL_CAPACITY_EXHAUSTED)[^\n]*(?:code 429|exhausted your capacity|quota will reset|usage limit)|\b(?:5-hour (?:third-party )?usage limit|Individual quota|Third-party quota|Usage limit|Quota limit) reached\b|\bYou(?:(?:'ve| have) reached your (?:[A-Za-z0-9.+_-]+ ){0,6}(?:quota|usage) limit|r (?:[A-Za-z0-9.+_-]+ ){0,6}(?:quota|usage) limit has been reached)\b/i

const RESET_MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 }

// resetSeconds is the time a quota notice says the quota is back ("Resets
// in 4h41m53s", Google's "Your quota will reset after 2h7m3.5s", or agy
// 1.6.0's local timestamp "Resets Dec 20 at 4:34 AM."), in whole seconds.
// A reset later the same day drops the "at": "Resets 4:26 AM." (sinsoul,
// plugins#2728).
export function resetSeconds(notice, now = Date.now()) {
  const text = notice || ""
  const m = /\b(?:Resets in|reset after) (?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)s)?/i.exec(text)
  if (m && (m[1] || m[2] || m[3] || m[4])) {
    return Math.ceil((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0))
  }
  const abs = /\bResets (?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2})(?:,\s*(\d{4}))? |(today|tomorrow) )?(?:at )?(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/i.exec(text)
  if (!abs) return 0
  let hour = Number(abs[5])
  const minute = Number(abs[6])
  const ampm = abs[7]?.toUpperCase()
  if (ampm) {
    if (hour < 1 || hour > 12) return 0
    if (ampm === "PM" && hour < 12) hour += 12
    else if (ampm === "AM" && hour === 12) hour = 0
  } else if (hour > 23) {
    return 0
  }
  if (minute > 59) return 0
  const cur = new Date(now)
  let target
  if (abs[1]) {
    const month = RESET_MONTHS[abs[1].slice(0, 3).toLowerCase()]
    const day = Number(abs[2])
    const year = abs[3] ? Number(abs[3]) : cur.getFullYear()
    target = new Date(year, month, day, hour, minute, 0, 0)
    if (!abs[3] && target.getTime() <= now) {
      target = new Date(year + 1, month, day, hour, minute, 0, 0)
    }
  } else {
    const dayOffset = abs[4]?.toLowerCase() === "tomorrow" ? 1 : 0
    target = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + dayOffset, hour, minute, 0, 0)
    if (!abs[4] && target.getTime() <= now) {
      target = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1, hour, minute, 0, 0)
    }
  }
  const secs = Math.ceil((target.getTime() - now) / 1000)
  return secs > 0 && secs <= 366 * 86400 ? secs : 0
}

// failed is a failure of the turn of the kind magpie reads (its error type)
function failed(status, kind, why) {
  return Object.assign(new Failure(status, `agy-tui: ${why}`), { kind })
}

// limited is a 429 with the reset the notice names: Retry-After, and
// resets_in_seconds on a stream's error, so magpie rests the account until
// then and asks the next one. Magpie rests one model of a Google sign-in,
// not the account, only when the body says "third-party quota reached" or
// "individual quota reached". agy's "5-hour third-party usage limit
// reached. Switch to Gemini models…" is the Claude and GPT pool, and
// those words say neither, so the whole account rested and Gemini was
// blocked for the reset (plugins#2678). The phrase is named beside that
// notice.
// The notice stays, so "Switch to Gemini models" and "Resets in …" are
// still there. A Gemini "Individual quota reached" notice is left as it is.
function limited(why, notice) {
  const error = failed(429, "rate_limit_error", thirdPartyWhy(why, notice))
  const reset = resetSeconds(notice)
  if (reset) Object.assign(error, { retryAfter: reset, headers: { "Retry-After": String(reset) } })
  return error
}

// thirdPartyWhy is why, with "third-party quota reached" named after it
// when the notice is the Claude and GPT pool and doesn't already say it.
// Gemini's "Individual quota reached" is not that pool, and is not
// touched. The words are added, never swapped in for "Antigravity quota
// reached:": magpie hosts before 0.1.6659 rest only the model on "third-
// party quota reached" (antigravityPoolQuota), and a relay's magpie
// (agyBridgeQuota) wants "agy-tui: Antigravity quota reached".
//
// agy 1.6.0's plan banner, "You've reached your Google AI Ultra quota
// limit. Resets …", is drawn for either pool: sinsoul saw it with only
// the Claude pool spent and Gemini left (plugins#2728). Its words name no
// pool, so a magpie before 0.1.6659 rested the whole sign-in on it and
// Gemini waited out the Claude reset, up to days. It is named "individual
// quota reached" (the model's own pool), which magpie from 0.1.6659 reads
// the same as the bare banner: the model rests, the other pool is asked.
const PLAN_BANNER = /\bYou(?:(?:'ve| have) reached your (?:[A-Za-z0-9.+_-]+ ){0,6}(?:quota|usage) limit|r (?:[A-Za-z0-9.+_-]+ ){0,6}(?:quota|usage) limit has been reached)\b/i
function thirdPartyWhy(why, notice) {
  if (/\bthird-party quota reached\b/i.test(why)) return why
  const text = `${why}\n${notice ?? ""}`
  const pool = /\b5-hour third-party usage limit\b/i.test(text) || /\bthird-party quota\b/i.test(text) || /\bswitch to gemini models\b/i.test(text)
  if (!pool && PLAN_BANNER.test(text) && !/\bindividual quota reached\b/i.test(text)) return `${why} (individual quota reached)`
  if (!pool || (/\bindividual quota reached\b/i.test(text) && !/\bthird-party\b/i.test(text))) return why
  return `${why} (third-party quota reached)`
}

// bareRateLimited builds a 429 for a bare RESOURCE_EXHAUSTED refusal with no
// reset duration. Its wording intentionally avoids "quota" / "limit reached"
// so magpie classifies it as failRate (short rest; scoped to the model's pool
// since magpie v0.1.6746, yetone/magpie#10633) instead of a 15-minute
// failQuota rest, and tags bare429 for the opt-in cross-account poison breaker.
// Callers must never pass raw upstream detail text (which often includes
// "(e.g. check quota)") into safeNote.
function bareRateLimited(safeNote = "") {
  const note = safeNote ? ` (${safeNote})` : ""
  const err = failed(429, "rate_limit_error", `Antigravity rate limited (RESOURCE_EXHAUSTED, no reset given)${note}`)
  err.bare429 = true
  return err
}

function isBareResourceExhausted(text) {
  const s = String(text ?? "")
  return (/\bRESOURCE_EXHAUSTED\b/i.test(s) || /\bcode 429\b/i.test(s)) &&
    !/\b(?:QUOTA_EXHAUSTED|MODEL_CAPACITY_EXHAUSTED)\b/i.test(s) &&
    !/\bexhausted\s+your\s+capacity\b/i.test(s) &&
    !/\b(?:Individual|Third-party)\s+quota\b|\b(?:usage|quota)\s+limit\s+reached\b|\bswitch to gemini models\b/i.test(s) &&
    !PLAN_BANNER.test(s)
}

// agy's eligibility notice (agy 1.5.29, char1es_lu on X): agy asks Google
// whether the account may use Antigravity as it starts, and draws a
// refusal above its prompt as
//   ⚠ Eligibility Check
//     ⎿  Eligibility check failed: Verify your account to continue.
//        Please verify your account in your browser to continue:
//        https://accounts.google.com/signin/continue?…&plt=
//        AKgnsbt…&flowName=GlifWebSignIn
// its link wrapped with the terminal. A message typed then draws it again,
// and agy is back at its prompt: never busy, nothing in its transcript, no
// model asked. The turn waited for it to 504 ("agy: no turn in 60s"), the
// link cut at its first wrap, so magpie never rested the account as
// "verify" and showed no Verify.
const ELIGIBILITY_NOTICE = /^⚠ Eligibility Check$/
// agy 1.5.30 draws the same notice as it starts for an account it then
// serves (slideslide, plugins#2483, Windows: Google's "not currently
// available in your location", while `agy usage` is refused), "then clears
// it and proceeds normally to the interactive prompt", and its chats work.
// The turn failed on it at once, so every chat of that account failed. A
// notice is agy's refusal once it has stayed this long, agy at its prompt
// or not, or agy ended with it drawn: the turn fails with it then. One
// cleared sooner fails nothing.
const ELIGIBILITY_KEPT_MS = 8_000
const ELIGIBILITY_MARK = "⚠ Eligibility Check"
// a line that is only more of a link: no spaces, a URL's characters
const LINK_PIECE = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/

// eligibilityText is the eligibility notice what agy drew last
// (screenTail, or the screen) holds, a line each, with "⎿" left out and
// its wrapped link joined whole, or ""
export function eligibilityText(tail) {
  const lines = String(tail ?? "").split("\n").map((l) => l.trim())
  const at = lines.findLastIndex((l) => ELIGIBILITY_NOTICE.test(l))
  if (at < 0) return ""
  const out = []
  let linking = false
  for (const line of lines.slice(at + 1)) {
    const l = line.replace(/^⎿\s*/, "")
    if (/^─{3,}/.test(l) || l.includes(READY)) break
    if (!l) {
      linking = false
      continue
    }
    if (linking && LINK_PIECE.test(l)) {
      out[out.length - 1] += l
      continue
    }
    out.push(l)
    linking = /\bhttps:\/\/\S*$/.test(l)
  }
  return out.join("\n")
}

// eligibilityFailure is how the turn fails on that notice: Google wants
// the account verified (a 403 with the whole link, which magpie rests the
// account on as "verify" and shows Verify for) or turns it away, as
// agy-cli's agyRefusal reads agy's words. A check that failed on the
// network ("Eligibility check failed: EOF"), which agy tries again, fails
// nothing: null.
export function eligibilityFailure(tail) {
  const said = eligibilityText(tail)
  const refusal = said ? googleRefusal(said) : ""
  if (!refusal) return null
  if (!refusal.includes(VERIFY_ADVICE)) return refused(refusal)
  return refused(verifyRefused(verifyLinkIn(said), { google: said.split("\n")[0] })
    .replace('(agy: "Verification Required"', '(agy: "Eligibility Check"'))
}

// agy's TUI turns away a prompt it can't take as sent before any model
// call, drawing "Invalid prompt: <what> (editor contents)" (the agy
// binary's string; the same refusal agy-cli reads from ACP, plugins#2249).
// #2250 is its sibling: the prompt's fault, the same on every account and
// every model, so a 400 invalid_request_error no retry gets past, not a
// wait that times out or a 502 magpie asks another account after.
const INVALID_PROMPT_START = /^Invalid prompt: /
const INVALID_PROMPT = /^Invalid prompt: (.+) \(editor contents\)$/
const UNDECODABLE_IMAGE = /\b(?:prompt\[\d+\]: )?image: invalid (image\/[\w.+-]+) payload\b/

// invalidPromptIn is what agy's "Invalid prompt: … (editor contents)" line
// says, its wrapped lines joined, when only its prompt frame follows it
// (never an answer after), else ""
function invalidPromptIn(tail) {
  const lines = String(tail ?? "").split("\n").map((l) => l.trim())
  const at = lines.findLastIndex((l) => INVALID_PROMPT_START.test(l))
  if (at < 0) return ""
  let said = ""
  let end = -1
  for (let i = at; i < lines.length; i++) {
    const l = lines[i]
    if (i > at && (!l || /^─{3,}$/.test(l) || l === ">")) break
    said = said ? `${said} ${l}` : l
    const m = INVALID_PROMPT.exec(said)
    if (m) {
      end = i
      said = m[1].trim()
      break
    }
  }
  if (end < 0) return ""
  for (const l of lines.slice(end + 1)) {
    if (l && !/^─{3,}$/.test(l) && l !== ">" && !l.includes(READY)) return ""
  }
  return said
}

// invalidPromptFailure is how the turn fails on that refusal. When it names
// an image agy can't decode, the turn's one image of that type is
// remembered by its digest so later prompts leave it out with a note in its
// place, and the message says so. Its wording avoids magpie's gateway
// retry words (no quota, limit, credit, model…), so no other account is
// asked and the request is not tried again.
function invalidPromptFailure(said, media) {
  const named = UNDECODABLE_IMAGE.exec(said)
  let image = null
  if (named && Array.isArray(media)) {
    const ofType = media.filter((m) => m?.type === named[1] && m.data)
    if (ofType.length === 1) image = ofType[0]
  }
  if (image) rememberUndecodable(image)
  const why = `agy turned this request away as sent (Invalid prompt: ${said}): ` + (image
    ? `agy can't decode that ${named[1]} image, so sent again unchanged the request is turned away again: from the next request on, the image is left out, with a note in its place. Send the request again to go on without it, or send the image again saved another way (as a PNG, say)`
    : "sent again unchanged it is turned away again: change what it names, or start a new conversation")
  return Object.assign(failed(400, "invalid_request_error", why), { headers: { "x-should-retry": "false" }, noRetry: true })
}

// noticeFailure is how the turn fails when what agy drew last (screenTail)
// is one of its ending notices alone, with agy's survey left out, or null.
export function noticeFailure(tail, media = null) {
  if (ELIGIBILITY_NOTICE.test(String(tail ?? "").trimStart().split("\n")[0].trim())) return eligibilityFailure(tail)
  const invalid = invalidPromptIn(tail)
  if (invalid) return invalidPromptFailure(invalid, media)
  const notice = noticeIn(tail)
  if (!notice.startsWith("⚠")) return null
  const said = notice.replace(/^⚠\s*/, "")
  const core = said.replace(EXECUTOR_PREFIX, "")
  const wrapped = `⚠ ${core}`
  if (DISABLED_NOTICE.test(wrapped)) return refused(ACCOUNT_DISABLED_REFUSED)
  if (CONTENT_SAFETY_NOTICE.test(notice)) {
    // qoder's content_filter (plugins#1264): a 400 whose type magpie reads
    // as the request's refusal, so no account is rested for it
    return failed(400, "content_filter", `${core} — ` +
      "Google's content safety filters refused this request; sent again unchanged it is refused again, so change what was refused (an image or words in the conversation) or start a new conversation")
  }
  if (QUOTA_NOTICE.test(wrapped)) return limited(`Antigravity quota reached: ${core}`, core)
  if (CREDITS_NOTICE.test(wrapped)) return failed(429, "rate_limit_error", `Antigravity AI credits balance is too low to continue: ${core}`)
  if (VERIFY_NOTICE.test(wrapped)) return refused(verifyRefused(verifyLinkIn(tail), { request: true }))
  if (BUSY_NOTICE.test(wrapped)) return failed(503, "overloaded_error", `Antigravity has no capacity for this model now: ${core}`)
  if (AUTH_NOTICE.test(wrapped)) return failed(401, "authentication_error", `Antigravity authentication failed: ${core}`)
  const status = STATUS_NOTICE.exec(wrapped)
  if (!status) return null
  // the status Google answered, as agy-cli's #statusError gives it
  const code = Number(status[2])
  if (code === 429 || QUOTA_DETAIL.test(core)) {
    const reset = resetSeconds(core)
    if (!reset && isBareResourceExhausted(core)) return bareRateLimited()
    return limited(`Antigravity quota or rate limit reached: ${core}`, core)
  }
  if (code === 401) return failed(401, "authentication_error", `Antigravity authentication failed: ${core}`)
  if (code === 403) {
    const refusal = googleRefusal(core)
    if (refusal) return refused(refusal)
  }
  const kind = code === 403 ? "permission_error"
    : code === 404 ? "not_found_error"
    : code === 413 ? "request_too_large"
    : code === 503 || code === 529 ? "overloaded_error"
    : code >= 400 && code < 500 ? "invalid_request_error"
    : "api_error"
  // Google's region refusal (agy-cli #1416): said with what to do
  const region = /\bUser location is not supported\b/i.test(core)
    ? " — Antigravity isn't offered in every region, and Google goes by where the request reaches it from: send agy through a VPN or proxy in a region Google serves, or turn off one that puts you in a region it doesn't" : ""
  return failed(code >= 400 && code < 600 ? code : 502, kind, `agy stopped the turn because of an error: ${core}${region}`)
}

// When agy finishes a failed step with a generic or unrecognized screen
// warning (e.g. "⚠ agent executor error: ... Output retries exhausted" on
// agy <= 1.5.29, or a future reworded quota banner with an Error ID),
// inspect agy's turn log so quota exhaustion is still classified as 429.
export function logQuotaFailure(tail, logText) {
  const notice = noticeIn(tail)
  const fallback = !notice && String(tail ?? "").trimStart().startsWith("⚠") && hasNoticeId(tail)
    ? String(tail ?? "").trimStart().split("\n")[0].trim()
    : ""
  const text = notice || fallback
  if (!text.startsWith("⚠")) return null
  const recent = String(logText ?? "").slice(-16 * 1024)
  if (!LOG_QUOTA_SIGNAL.test(recent)) return null
  const combined = `${tail}\n${recent}`
  if (!resetSeconds(combined) && isBareResourceExhausted(recent)) return bareRateLimited()
  const said = text.replace(/^⚠\s*/, "")
  return limited(`Antigravity quota or rate limit reached: ${said}`, combined)
}

// agy's log line for a try of the model call that failed and that agy
// tries again: "Run: attempt 1 failed (RESOURCE_EXHAUSTED (code 429):
// Resource has been exhausted (e.g. check quota).), retrying in 4s", as
// agy-cli's agentErrorsIn reads it
const RETRY_ATTEMPT = /\] (?:Run|CallWithRetry): attempt \d+ failed \((.+)\), retrying in /
// a glog line's head, "E1214 14:29:10.000 1 client.go:1] "
const LOG_HEAD = /^[IWEF]\d{4} [\d:.]+ +\d+ [^\]]*\] /

// retryQuotaFailure is how a turn agy is still retrying fails, given what
// agy added to its log in the turn: a try Antigravity answered with its
// 429 (a quota spent, its rate limit, or the bare 429), or, while agy draws
// its retry countdown ("Model unavailable (attempt 3/9), retrying in 17s"),
// the 429 in any line it logged. agy retries it for minutes with nothing
// drawn but the countdown, and the turn waited out its idle timeout (4
// minutes): the client gave up first, and magpie asked no other account
// for a model the account had no quota left for (CNYellowMaster on X,
// Gemini through agy-tui 0.1.86: 499s, and a 504 after 248s). agy-cli
// ends its turn on the same log line (#watchRetries). Or null.
// For a bare 429 with no reset duration, route through bareRateLimited()
// (without "quota" wording) so magpie classifies it as failRate (short rest,
// scoped to the model's pool since magpie v0.1.6746) instead of a 15-minute
// failQuota rest.
export function retryQuotaFailure(logText, retrying = false) {
  const lines = String(logText ?? "").split("\n")
  let detail = ""
  for (const line of lines) {
    const m = RETRY_ATTEMPT.exec(line)
    if (m && QUOTA_DETAIL.test(m[1])) detail = m[1]
  }
  if (!detail && retrying) detail = lines.findLast((line) => LOG_QUOTA_SIGNAL.test(line))?.replace(LOG_HEAD, "") ?? ""
  detail = detail.trim().slice(0, 1000)
  if (!detail) return null
  if (!resetSeconds(detail) && isBareResourceExhausted(detail)) return bareRateLimited()
  return limited(`Antigravity quota or rate limit reached: ${detail}`, detail)
}

// Classify an attempt aborted after agy spent retryTimeout() stuck in an
// upstream retry countdown before first output without a 429 already caught
// by retryQuotaFailure (e.g. 503 MODEL_CAPACITY_EXHAUSTED or an unrecognized
// retry log line). Only inspect this step's incremental turn log and an
// explicit ⚠ notice line (never arbitrary model output in screenTail), and
// say why with those alone too, the log first: what agy drew last while it
// counts down is the end of the chat it was given, or a notice about
// something else, which the 503 quoted in place of Antigravity's reason.
export function retryAbortFailure(tail, stepLog, secs) {
  const recent = String(stepLog ?? "").slice(-16 * 1024)
  const notice = noticeIn(tail)
  const signalText = `${notice.startsWith("⚠") ? notice : ""}\n${recent}`
  if (LOG_QUOTA_SIGNAL.test(recent) || QUOTA_DETAIL.test(signalText)) {
    const reset = resetSeconds(signalText)
    if (reset) {
      return limited(`Antigravity quota or rate limit reached (aborted upstream retry after ${secs}s)`, signalText)
    }
    if (isBareResourceExhausted(signalText)) {
      return bareRateLimited(`aborted upstream retry after ${secs}s`)
    }
    return limited(`Antigravity quota or rate limit reached (aborted upstream retry after ${secs}s)`, signalText)
  }
  const why = recent.split("\n").map((l) => RETRY_ATTEMPT.exec(l)?.[1]).findLast(Boolean)?.trim() ?? (notice.startsWith("⚠") ? notice : "")
  return failed(503, "overloaded_error", `Antigravity upstream unavailable (aborted retry after ${secs}s)${why ? `: ${why.slice(0, 500)}` : ""}`)
}

const bare429Entries = new Map()
// model -> latest turn start timestamp (ms) of a turn that completed cleanly
const lastHealthyStartByModel = new Map()

export function resetPoisonState() {
  bare429Entries.clear()
  lastHealthyStartByModel.clear()
}

// Stream the full text of system instructions and the opening user message into
// sha256 (skipping binary/image payloads as "[type]" so multi-MB base64 images
// are never hashed, while long boilerplate prefixes like Claude Code's
// <system-reminder> never collide different sessions in the same project).
function updateHashWithContent(hash, content) {
  if (typeof content === "string") {
    hash.update(content)
    return content.length > 0
  }
  if (!Array.isArray(content)) return false
  let wrote = false
  for (const part of content) {
    if (typeof part === "string") {
      hash.update(part)
      if (part.length) wrote = true
    } else if (part && typeof part.text === "string") {
      hash.update(part.text)
      if (part.text.length) wrote = true
    } else if (part && typeof part.type === "string") {
      hash.update(`[${part.type}]`)
      wrote = true
    }
    hash.update("\0")
  }
  return wrote
}

export function poisonKey(model, messages) {
  if (!Array.isArray(messages) || !messages.length) return ""
  const hash = createHash("sha256")
  hash.update(String(model ?? ""))
  hash.update("\x1e")
  let hasAny = false
  for (const m of messages) {
    if (!m || typeof m !== "object") continue
    if (m.role === "system" || m.role === "developer") {
      hash.update("S:")
      if (updateHashWithContent(hash, m.content)) hasAny = true
      hash.update("\x1f")
    } else if (m.role === "user") {
      hash.update("U:")
      if (updateHashWithContent(hash, m.content)) hasAny = true
      hash.update("\x1f")
      break
    }
  }
  return hasAny ? hash.digest("hex") : ""
}

function prunePoisonEntries(now) {
  const ttl = poisonTtl()
  for (const [k, e] of bare429Entries) {
    const ref = e.trippedAt || e.lastAt
    if (now - ref > ttl) bare429Entries.delete(k)
  }
  while (bare429Entries.size > MAX_POISON_ENTRIES) {
    const oldest = bare429Entries.keys().next().value
    bare429Entries.delete(oldest)
  }
}

// Return 400 prompt_turned_away whose wording avoids retryable/quota keywords
// (magpie's fallback.go retryable(400) returns false and routing.go failure()
// returns failOther, so magpie stops cross-account failover and rests zero
// remaining accounts). x-should-retry: false tells downstream SDKs not to retry.
export function poisonedRequestError(accounts) {
  const error = failed(
    400,
    "prompt_turned_away",
    `Antigravity turned this request away across ${accounts} different accounts; retrying unchanged will keep failing. Remove the triggering content or start a new conversation.`,
  )
  error.headers = { "x-should-retry": "false" }
  error.noRetry = true
  return error
}

export function recordHealthyTurn(model, startedAt, key = "") {
  const m = String(model ?? "")
  if (m && Number.isFinite(startedAt) && startedAt > 0) {
    const prev = lastHealthyStartByModel.get(m) ?? 0
    if (startedAt > prev) {
      lastHealthyStartByModel.delete(m)
      lastHealthyStartByModel.set(m, startedAt)
      while (lastHealthyStartByModel.size > MAX_HEALTHY_MODELS) {
        const oldest = lastHealthyStartByModel.keys().next().value
        lastHealthyStartByModel.delete(oldest)
      }
    }
  }
  if (key && bare429Entries.size) bare429Entries.delete(key)
}

export function checkPoisonedRequest(model, messages, now = Date.now()) {
  if (!bare429Entries.size || !poisonAccounts()) return null
  const key = poisonKey(model, messages)
  if (!key) return null
  prunePoisonEntries(now)
  const entry = bare429Entries.get(key)
  if (!entry || !entry.trippedAt) return null
  if (now - entry.trippedAt > poisonTtl()) {
    bare429Entries.delete(key)
    return null
  }
  return poisonedRequestError(entry.homes.size)
}

export function maybeTripPoisonedRequest(key, model, home, error, now = Date.now()) {
  const threshold = poisonAccounts()
  if (!key || !home || !threshold || !error || error.status !== 429 || !error.bare429 || error.retryAfter) return error
  prunePoisonEntries(now)
  let entry = bare429Entries.get(key)
  if (!entry) {
    entry = { homes: new Set(), firstAt: now, lastAt: now, trippedAt: 0 }
  } else {
    bare429Entries.delete(key)
  }
  bare429Entries.set(key, entry)
  entry.homes.add(home)
  entry.lastAt = now
  if (entry.trippedAt) return poisonedRequestError(entry.homes.size)
  if (entry.homes.size >= threshold) {
    // Require positive same-model health evidence: another turn for the same
    // model that STARTED after this conversation's first bare 429 must have
    // completed cleanly. Without positive evidence (e.g. single-user server
    // during a real global outage), keep returning 429 instead of 400.
    const healthyStart = lastHealthyStartByModel.get(String(model ?? "")) ?? 0
    if (healthyStart > entry.firstAt) {
      entry.trippedAt = now
      return poisonedRequestError(entry.homes.size)
    }
  }
  return error
}

// The magpie each part of this plugin needs: tui-helper (and MAGPIE_EXE)
// came in 0.1.5027, its tools line in 0.1.5217 (package.json's
// engines.magpie). A magpie isn't updated with its plugins everywhere: a
// Docker image, or a server's `magpie serve`, keeps the version it was
// started with while plugins update every hour, so the message says which
// magpie and which version (earayu on X: a server reached as a Remote
// magpie, told only "update magpie").
const TUI_HELPER_MAGPIE = "0.1.5027"

// magpieHelper is the program tui-helper is started as: the small one a
// magpie release carries for its two helpers (MAGPIE_HELPER_EXE, written
// under the temporary folder; magpie 0.1.6987 and newer) while it is
// there, which starts in half the time of the whole magpie and takes
// ~2.5 MB less a turn, else magpie itself (MAGPIE_EXE), as before.
export function magpieHelper(env = process.env) {
  const small = env.MAGPIE_HELPER_EXE
  if (small && fs.existsSync(small)) return small
  return env.MAGPIE_EXE
}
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

// signInKept is how a turn that ended on agy's sign-in (a 401, which
// magpie reads as the sign-in gone) fails when what agy said (`said`, its
// log of the turn and what it drew) shows its renewal of the sign-in never
// reached Google (a proxy's 502, a timeout, a slow keyring) and Google
// refused nothing: a 503 that keeps the sign-in, as agy-cli's does
// (plugins#2304, #2305). Any other failure is as it was.
export function signInKept(failure, said, home) {
  if (failure?.status !== 401 || !stalledRenewal(said, home)) return failure
  return Object.assign(new Failure(503, `agy-tui: ${RENEWAL_STALLED} Retry shortly.`, { "X-Magpie-Sign-In": "kept" }), { kind: "api_error" })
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

// ---- a model the account doesn't have
//
// agy started on a model (--model) it can't run for the account runs
// another, and says so only on its screen and in its log: a model it
// doesn't know ("⎿ model X is not recognized as a known model or custom
// model in settings. Using "Y" instead." drawn above its prompt, "Failed to
// resolve model flag X" logged; agy 1.6.1, tried), and one the account's
// plan doesn't serve ("Static model X is unavailable; falling back to
// default model Y", "Inherited model …" for a chat carried on; agy 1.6.1's
// strings). Its reply is the other model's and a 200 (CNYellowMaster on X:
// a free and a Pro trial account tested Claude and Neon green, answered by
// Gemini). So a model missing from the account's own list (`agy models`,
// kept per account) is turned away before agy starts, and a turn whose agy
// says it swapped the model fails, in the words magpie takes for a model
// this account doesn't serve (provider.ModelUnserved): that model is
// rested on this account alone and the request goes to another.
//
// Each is read where agy itself writes it: the screen's as agy's own
// notice (⎿), the log's after its line's head (LOG_HEAD), so a message
// that quotes them, on the screen or in the log, is not taken for agy's
// word.
const MODEL_UNRECOGNIZED = /⎿ model (\S+) is not recognized as a known model or custom model in settings\. Using "([^"]+)" instead/
const MODEL_UNAVAILABLE = new RegExp(`${LOG_HEAD.source}((?:Static|Inherited) model (.+?) is unavailable; falling back to default model ([^\\n]+))`, "m")
const MODEL_FLAG_UNRESOLVED = new RegExp(`${LOG_HEAD.source}(Failed to resolve model flag (\\S+?):[^\\n]*)`, "m")
// the model agy settles on, by its name, once it has the account's models
// (agy 1.6.1, a known model and an unknown one alike)
const MODEL_SETTLED = new RegExp(`${LOG_HEAD.source}Propagating selected model override to backend: label="([^"\\n]+)"`, "gm")
// agy's fetch of the account's models (the loadCodeAssist call) and the
// network trouble it ended in: agy has no models then, so it resolves no
// model flag and says so as it starts (plugins#2926)
const MODEL_FETCH_FAILED = new RegExp(`${LOG_HEAD.source}[^\\n]*loadCodeAssist[^\\n]*`, "gm")
const NETWORK_FAILED = /(EOF|connection reset|connection refused|i\/o timeout|deadline exceeded|no such host|TLS handshake|UNAVAILABLE|50[234]\b)/i
const sameName = (a, b) => String(a ?? "").replace(/\s+/g, " ").trim().toLowerCase() === String(b ?? "").replace(/\s+/g, " ").trim().toLowerCase()

// namesModel is whether agy's label for a model ("Gemini Neon (High)") can
// be the model id asked for: every word of it is one of the id's. It is
// asked only where the account's list isn't kept, so its name isn't known.
export function namesModel(label, id) {
  const words = (x) => String(x ?? "").toLowerCase().match(/[a-z0-9.]+/g) ?? []
  const own = new Set([...words(id), ...words(String(id ?? "").replace(/(\d)-(?=\d)/g, "$1."))])
  const said = words(label)
  return said.length > 0 && said.every((w) => own.has(w))
}

// modelFetchFailed is whether agy's log says its fetch of the account's
// models (the loadCodeAssist call) failed on the network: agy has no
// models then, and resolves no model flag (plugins#2926)
export function modelFetchFailed(log) {
  return [...String(log ?? "").matchAll(MODEL_FETCH_FAILED)].some((m) => NETWORK_FAILED.test(m[0]))
}

// modelSwapOf is what agy, started on a model whose name (in the account's
// list) is name, says it runs instead: { asked, used, said } or null. The
// screen's line is read with its wrapping undone. A log's warning is let
// go when agy's last word on the model, later in the log, is the model
// asked for: what agy logs before it has the account's models is not
// what it runs.
//
// A flag agy could not resolve, with no model it settled on after it, is
// no swap but agy's own trouble at the start of a turn: it had not the
// account's models (their fetch failed, plugins#2926). It is told apart
// as transient, and the turn is worth retrying. listed says the
// account's own list names the model: it does serve it, so a flag agy
// could not resolve is not the account's answer either.
export function modelSwapOf(screen, log, name = "", listed = false) {
  const drawn = MODEL_UNRECOGNIZED.exec(String(screen ?? "").replace(/\s+/g, " "))
  if (drawn) return { asked: drawn[1], used: drawn[2], said: drawn[0].slice(2) }
  const text = String(log ?? "")
  const unavailable = MODEL_UNAVAILABLE.exec(text)
  const flag = unavailable ? null : MODEL_FLAG_UNRESOLVED.exec(text)
  const gone = unavailable ?? flag
  if (!gone) return null
  const settled = [...text.slice(gone.index).matchAll(MODEL_SETTLED)].at(-1)?.[1] ?? ""
  if (settled && (name ? sameName(settled, name) : namesModel(settled, gone[2]))) return null
  if (flag && !settled && (listed || modelFetchFailed(text))) return { asked: flag[2].trim(), used: "", said: flag[1].trim(), transient: true }
  return { asked: gone[2].trim(), used: (gone[3] ?? settled).trim(), said: gone[1].trim() }
}

// modelUnserved is the 400 for a model this account doesn't have: why is
// what says so
export function modelUnserved(model, why) {
  return Object.assign(new Failure(400, `agy-tui: model ${model} is not available to this agy account: ${why}`), { kind: "invalid_request_error" })
}

// modelUnresolved is the failure of a turn whose agy could not resolve the
// model it was started on: agy's own trouble at the start of the turn (it
// had not the account's models), not an account that cannot serve the
// model. It is worth retrying, so magpie asks again instead of resting
// this account for the model for a day (plugins#2926).
export function modelUnresolved(model, why) {
  return Object.assign(new Failure(503, `agy-tui: model ${model} could not be resolved by agy: ${why}; retry shortly.`), { kind: "api_error" })
}

// modelFailureOf is the failure of a turn whose agy did not run the model
// asked (modelSwapOf): the 400 for a model this account doesn't serve, or
// the retryable error for a model flag agy could not resolve (plugins#2926).
// settling says agy hasn't named the model it runs yet: it may still
// settle on the one asked.
export function modelFailureOf(model, swap) {
  if (!swap) return null
  const failure = swap.transient
    ? modelUnresolved(model, swap.said)
    : modelUnserved(model, `agy runs ${swap.used ? `"${swap.used}"` : "its default model"} instead (agy: ${swap.said})`)
  return Object.assign(failure, { settling: !swap.used })
}

// unlistedModel is why the account's kept list (cachedModels) rules out
// agy's model for the request, or "": a list kept and not naming it. With
// no list kept, agy is asked.
export function unlistedModel(agyModel, kept) {
  const list = Array.isArray(kept?.list) ? kept.list : null
  if (!agyModel || !list?.length || list.some((m) => m?.id === agyModel)) return ""
  return `this account's models (agy models) don't include it; fetch the account's models again if that has changed`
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
        timeoutSeconds: mcpCallSeconds(),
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
function raceAbort(promise, signal) {
  // it waits for what `await` would: a value that isn't a promise (a kept
  // conversation's `ready` read back from the file before it had one,
  // plugins#2589) is one already settled
  if (!signal) return Promise.resolve(promise)
  if (signal.aborted) return Promise.reject(new Failure(499, "the request was cancelled"))
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Failure(499, "the request was cancelled"))
    signal.addEventListener("abort", onAbort, { once: true })
    Promise.resolve(promise).then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value) },
      (error) => { signal.removeEventListener("abort", onAbort); reject(error) },
    )
  })
}

export async function startTurn({ agy, home, model, prompt, media = [], pdfs = [], tools = [], search = false, signal, helper = magpieHelper(), conversation = null, messages = null, place = null, cleared = 0, scope = "" }) {
  const readPdf = Boolean(pdfs?.length)
  const opts = { agy, home, model, tools, search: Boolean(search), helper, conversation, place, scope, readPdf }
  const key = spareKey(opts)
  let turn = null
  const spare = readPdf ? null : await takeSpare(key, signal)
  if (spare) {
    try {
      turn = await spare.begin({ prompt, media, pdfs, signal, messages, cleared })
    } catch (error) {
      // a spare that died while it waited is started again; the
      // request's own failures are its own
      if (!error.boot || signal?.aborted) throw error
    }
  }
  if (!turn) turn = await (await launch(opts)).begin({ prompt, media, pdfs, signal, messages, cleared })
  // agy has the message: the next request's agy starts now (a chat carried
  // on has its own, left as its turn ends). Never cache a spare with
  // read_file enabled for PDF turns.
  if (!conversation && !readPdf) leaveSpare(key, { ...opts, conversation: null, place: null, readPdf: false })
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

function spareKey({ agy, home, model, tools, search = false, helper, conversation, scope = "", readPdf = false }) {
  return sha(stableJSON([agy, home, model ?? "", tools, helper ?? "", conversation ?? "", scope, Boolean(readPdf), Boolean(search)]))
}

// fitOf is what an agy was started with that a request has to ask the same
// of to go on in it, as spareKey has them: the model at its level, the
// tools, and whether agy's own search_web is on. A parked turn goes on only
// for a request that fits it; another model, level, search setting or set of
// tools (including a tool list that grew mid-turn, since the parked agy
// cannot call newly added tools) closes the parked turn and replays in a
// fresh agy.
export function fitOf(model, tools, search = false) {
  return sha(stableJSON(search ? [model ?? "", tools ?? [], true] : [model ?? "", tools ?? []]))
}

// stableJSON is JSON.stringify with every object's keys in sorted order, so
// the same tools and message history hash the same whichever order their
// keys came in. magpie hands a plugin the body as the client sent it, or
// re-encoded with its keys sorted when it lowers a group member's reply
// limit, and a parked turn or a spare keyed by JSON.stringify's order was
// lost when the order changed (plugins#3041). Arrays keep their order.
function stableJSON(value) {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
      : v)
}

async function takeSpare(key, signal = null) {
  const s = spares.get(key)
  if (!s) {
    const closing = closingSpares.get(key)
    if (closing) await raceAbort(closing, signal)
    return null
  }
  spares.delete(key)
  clearTimeout(s.timer)
  let a
  try {
    a = await raceAbort(s.started.catch(() => null), signal)
  } catch (error) {
    s.started.then((t) => t?.close?.(), () => {})
    throw error
  }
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
async function launch({ agy, home, model, tools = [], search = false, helper = magpieHelper(), conversation = null, place = null, scope = "", readPdf = false }) {
  if (!helper) throw new Failure(501, oldMagpie(TUI_HELPER_MAGPIE, "has a terminal for agy"))
  settleHome(home)
  mendHome(home)
  const withTools = tools.length > 0
  const allowSearch = Boolean(search)
  const clients = clientNames(tools)
  // the tools (by the name agy has them under) whose schema declares any
  // agy-stripped metadata parameter (toolSummary on every agy, and
  // explanation/toolAction/waitForPreviousTools on agy <= 1.5.29)
  const declaredStripped = new Map(tools.map((t) => {
    const props = t.inputSchema?.properties
    const keys = props && typeof props === "object" && !Array.isArray(props)
      ? AGY_STRIPPED_ARGS.filter((k) => Object.hasOwn(props, k))
      : []
    return [t.name, keys]
  }).filter(([, keys]) => keys.length > 0))
  const ws = folderAt(place?.ws, "agy-tui-")
  const pdfDir = readPdf ? path.join(ws, "attachments") : null
  // The instructions are ahead of the chat, so new words in them miss the
  // model's cache for all of it: a conversation that began without
  // RESTART_NOTE (its place, kept by an older version, doesn't say it has
  // it) goes on without, as long as it has its folder. In another one the
  // cache is lost anyway. The mark's name has no word a chat would: the
  // list is checked to keep none of a chat's words.
  const noticeNote = !place || place.noticeNote === true || ws !== place.ws
  // agy's default agent, never --agent: the instructions in AGENTS.md, agy's
  // bundled skills left out, and a PreToolUse hook that denies every call of
  // agy's own tools (what the old agent's `tools: []` did); with tools, the
  // caller's are let through; with PDFs, read_file is strictly scoped to
  // staged <sha256>.pdf files under pdfDir.
  let hookEnv
  let ownHome = null
  try {
    if (pdfDir) fs.mkdirSync(pdfDir, { recursive: true, mode: 0o700 })
    hookEnv = await writeDefaultAgentFiles(ws, {
      instructions: sessionInstructions(withTools, pdfDir, noticeNote, allowSearch),
      allowed: [...(withTools ? [MCP_FUNCTIONS] : []), ...(allowSearch ? ["search_web"] : [])],
      geminiDir: path.join(home, ".gemini"),
      pdfDir,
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
  const convsDir = path.join(home, ".gemini", "antigravity-cli", "conversations")
  // the message, once a request gives it (begin)
  let prompt = ""
  let before
  try { before = new Set(fs.readdirSync(brain)) } catch { before = new Set() }
  let convsBefore
  try { convsBefore = new Set(fs.readdirSync(convsDir).filter((n) => n.endsWith(".db")).map((n) => n.slice(0, -3))) } catch { convsBefore = new Set() }
  // agy's logs from before it starts: its own is the one it adds
  let logsBefore
  try { logsBefore = new Set(fs.readdirSync(path.join(home, ".gemini", "antigravity-cli", "log"))) } catch { logsBefore = new Set() }

  // the folder is trusted for this session only (never saved); the
  // caller's tools run without agy asking at its prompt
  // agy's own tools denied by rule too (AGY_DENIED), so none waits at its
  // prompt for an approval. A message typed while agy is busy joins the
  // turn (Send Immediately), never held until it ends: that is how a tool
  // result's images reach the model (the turn's steer); agy's default,
  // Queue, would hold them past the answer they are for
  const allowRules = [
    ...(withTools ? [`mcp(${MCP_SERVER}/*)`] : []),
    ...(pdfDir ? [`read_file(${permPath(pdfDir)})`] : []),
  ]
  const settings = {
    trustedWorkspaces: [ws],
    queuedMessages: "send-immediately",
    permissions: {
      ...(allowRules.length ? { allow: allowRules } : {}),
      deny: pdfDir ? pdfDenyRules(ws, pdfDir, home, ownHome) : AGY_DENIED,
    },
  }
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
  const helperEnv = { ...agyEnv(ownHome ?? home), ...hookEnv }
  const helperSpec = agySpawnSpec(helper, ["tui-helper"], process.platform, helperEnv)
  const child = spawn(helperSpec.file, helperSpec.args, { env: helperEnv, cwd: ws, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...helperSpec.options })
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
  // when agy's screen last changed while it was busy: its spinner, its
  // "Working…", its thinking timer. What agy draws is what it writes, and a
  // step that writes a large tool call, or thinks long, has nothing in
  // agy's store until it is whole (plugins#2611).
  let drawnAt = 0
  // latched once this step shows an upstream retry countdown so brief frames
  // between retry attempts cannot keep advancing drawnAt until real progress
  // arrives (onProgress / replyAll / turn end)
  let retryingScreen = false
  let retryingSince = 0
  let nonRetryBusySince = 0
  let eligibilitySince = 0
  let ended = null
  let errorLine = ""
  let fatalError = ""
  let stderr = ""
  let mcp = null
  let listed = false
  let onProgress = null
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
  // the messages steer has sent this agy, each one's files in a folder of
  // its own
  let steers = 0
  let found = null
  // a conversation carried on: where this turn's part of it starts, in its
  // transcript (from) and its store (stepBase); stepFrom advances past
  // earlier tool-call steps once replyAll() resumes the turn so a failure on
  // a later step can never be mistaken for an earlier step's text
  let from = null
  let stepFrom = null
  let stepBase = -1
  // whether stepBase is where this turn starts in the store (a carried-on
  // conversation's store that can't be read leaves it unknown)
  let storeBaselineKnown = true
  // the last step the store had when the request the turn answers now
  // began: a whole model step past it is one a cut-off turn leaves behind
  // (keepStopped); null when it isn't known
  let askedFrom = -1
  // Negative workspace cache: once a conversation's store names a different
  // workspace, never re-open its SQLite store or re-read its transcript.
  const notMine = new Set()
  // Any terminal may run beside another one typing the same first line,
  // scoped or not: two requests with no session header are as alike as
  // two callers' (rubbzha on X). The workspace in agy's store ties a new
  // conversation to its terminal; one it can't be read for yet is not
  // this terminal's, and is looked at again on the next look.
  const owns = (id) => {
    if (notMine.has(id)) return false
    const uri = conversationWorkspace(home, id)
    if (!uri) return false
    try {
      const dir = path.normalize(fileURLToPath(uri))
      const match = process.platform === "win32" ? dir.toLowerCase() === ws.toLowerCase() : dir === ws
      if (!match) {
        notMine.add(id)
        before.add(id)
      }
      return match
    } catch {
      return false
    }
  }
  const look = () => {
    const scopeFrom = stepFrom ?? from
    found = answerOf(brain, before, prompt, found?.id, scopeFrom, owns) ?? (scopeFrom ? { id: scopeFrom.id, answer: "" } : null)
    if (found?.id) {
      claimed.add(found.id)
      if (found.id !== from?.id) made.add(found.id)
      opened(found.id)
    }
  }
  // forgetOwned cleans up the conversation agy wrote for a turn that did not
  // keep it — including turns that failed, aborted, or ignored --conversation
  // before look() could identify found.id, matched via this terminal's unique ws.
  const forgetOwned = (knownId) => {
    const ids = new Set()
    if (CONVERSATION_ID.test(String(knownId ?? ""))) ids.add(knownId)
    try {
      for (const name of fs.readdirSync(convsDir)) {
        if (!name.endsWith(".db")) continue
        const cid = name.slice(0, -3)
        if (cid === activeConversation || convsBefore.has(cid) || ids.has(cid) || !CONVERSATION_ID.test(cid)) continue
        if (owns(cid)) ids.add(cid)
      }
    } catch {}
    for (const cid of ids) {
      if (cid !== knownId) {
        const list = keptByHome.get(home)
        if (list && [...list.values()].some((o) => o.id === cid)) continue
        if (holding.has(cid)) { pendingForget.set(cid, home); continue }
      }
      forget(brain, cid)
    }
  }
  // what the model has said so far, its text and its thinking, from agy's
  // conversation store (live.mjs), for a stream to send as it comes
  let live
  let activeConversation = conversation
  let checkedResume = false
  // agy asked whether to trust the folder as it started (booted)
  let trustAsked = false
  // the model steps a call of the client's came from: one after a step
  // not among them is agy trying again (liveReply's RETRIED). A call whose
  // step couldn't be read leaves that unknown, and none is marked
  const called = new Set()
  let stepsKnown = true
  const retried = () => (stepsKnown ? called : null)
  const publish = (reply) => {
    // a call's arguments being written grow the step and nothing else:
    // streamOf keeps its client hearing while they do, and progressAt
    // advances so streamIdleTimeout never interrupts a large tool call
    if (typeof reply?.bytes === "number" && reply.bytes > (live.bytes ?? 0)) {
      live.bytes = reply.bytes
      onProgress?.(false)
    }
    let grew = false
    for (const k of ["text", "thinking"]) {
      const v = reply?.[k]
      if (typeof v === "string" && v.length > live[k].length) { live[k] = v; grew = true }
    }
    if (grew) {
      onProgress?.(true)
      for (const fn of live.listeners) fn()
    }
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

  let buf = ""
  child.stdout.setEncoding("utf8").on("data", (d) => {
    buf += d
    let i
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      let o
      try { o = JSON.parse(line) } catch { continue }
      if (typeof o.screen === "string") {
        if (o.screen !== screen) {
          screen = o.screen
          // agy at work redraws (its spinner, its "Working…", its thinking
          // timer): that drawing is the turn's last progress (plugins#2611).
          // Upstream retry countdown redraws ("Model unavailable (attempt X/Y),
          // retrying in Ns...") are not model progress; once seen in a step,
          // latch retryingScreen until real progress arrives so frames between
          // retries cannot keep pushing the stream idle deadline to turnTimeout.
          if (screen.includes(BUSY)) {
            if (retryingDraw(screen)) {
              retryingScreen = true
              retryingSince ||= Date.now()
              nonRetryBusySince = 0
            } else if (retryingScreen) {
              nonRetryBusySince ||= Date.now()
              const rMs = retryTimeout()
              const recoverMs = rMs > 0 ? retryRecoverMs(rMs) : 3_000
              if (Date.now() - nonRetryBusySince >= recoverMs) {
                retryingScreen = false
                retryingSince = 0
                nonRetryBusySince = 0
                drawnAt = Date.now()
              }
            } else {
              drawnAt = Date.now()
            }
          } else {
            retryingScreen = false
            retryingSince = 0
            nonRetryBusySince = 0
          }
        }
        // since when agy's eligibility notice has been drawn (ineligible)
        if (!screen.includes(ELIGIBILITY_MARK)) eligibilitySince = 0
        else eligibilitySince ||= Date.now()
      }
      if (o.error) {
        errorLine = o.error
        // tui-helper runtime errors (failed write or dropped tool result) do
        // not exit the helper; surface them immediately instead of waiting out
        // the full turn timeout.
        if (/^(?:result|write):/.test(o.error)) fatalError = o.error
      }
      if (o.exit) ended = o.exit
      if (o.mcp) mcp = o.mcp
      if (o.listed) listed = true
      if (o.call?.id) {
        // what the model wrote before the call goes first
        pending.add(o.call.id)
        onProgress?.(false)
        if (!found?.id) look()
        if (found?.id && storeBaselineKnown) {
          const reply = liveReply(home, found.id, stepBase, retried())
          publish(reply)
          if (reply && reply.last >= 0) called.add(reply.last)
          else stepsKnown = false
        } else stepsKnown = false
        stop({ call: o.call })
      }
      if (o.dropped) pending.delete(o.dropped)
    }
    poke()
  })
  child.stderr.setEncoding("utf8").on("data", (d) => { stderr = (stderr + d).slice(-4000) })
  child.stdin.on("error", () => {})
  const closed = new Promise((resolve) => child.on("close", () => { ended ??= { code: -1, error: errorLine || lastLine(stderr) || "the terminal ended" }; poke(); resolve() }))
  child.on("error", (e) => { errorLine = e.message })
  // whether agy is held stopped (pause): any other line lets it run again
  let held = false
  const send = (v) => {
    held = !!v.pause
    try { child.stdin.write(JSON.stringify(v) + "\n") } catch {}
  }
  let cleaning
  const cleanup = () => cleaning ??= (async () => {
    send({ stop: true })
    try { child.stdin.end() } catch {}
    const late = setTimeout(() => { try { child.kill("SIGKILL") } catch {} }, 5000)
    await closed
    clearTimeout(late)
    // the links in it go, never what they point to
    await removeTempDir(ownHome)
    if (process.env.AGY_TUI_KEEP) return
    await removeTempDir(ws)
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
    const deadline = typeof ms === "function" ? ms : ((at) => () => ({ at, what, secs: Math.round(ms / 1000) }))(Date.now() + ms)
    const check = () => {
      const kind = answering ? "" : promptKind(screen)
      if (kind) return done(() => reject(Object.assign(new Failure(502, `agy ${ASKED[kind]}, which this plugin can't answer:\n${screenTail(screen, 12)}`), { asking: kind })))
      if (ok()) return done(resolve)
      if (sig?.aborted) return done(() => reject(new Failure(499, "the request was cancelled")))
      if (fatalError) return done(() => reject(new Failure(502, `agy terminal error during ${what}: ${fatalError}${screenTail(screen) ? `\n${screenTail(screen)}` : ""}`)))
      if (ended) return done(() => reject(new Failure(502, `agy ended ${what}: ${errorLine || ended.error || `exit ${ended.code}`}${screenTail(screen) ? `\n${screenTail(screen)}` : ""}`)))
      const limit = deadline()
      const at = typeof limit === "number" ? limit : limit.at
      if (Date.now() > at) {
        const label = (typeof limit === "object" && limit.what) || what
        const secs = (typeof limit === "object" && limit.secs) || Math.round((typeof ms === "function" ? turnTimeout() : ms) / 1000)
        const err = new Failure(504, `agy: no ${label} in ${secs}s${screenTail(screen) ? `:\n${screenTail(screen)}` : ""}`)
        if (typeof limit === "object" && limit.retryTimedOut) Object.assign(err, { retryTimedOut: true, retrySecs: secs })
        return done(() => reject(err))
      }
    }
    const tick = setInterval(check, 250)
    const done = (f) => { clearInterval(tick); waiters.delete(check); f() }
    waiters.add(check)
    check()
  })
  const ready = () => screen.includes(READY) && !screen.includes(BUSY)
  // agy's eligibility notice, what agy drew last, as the turn's failure
  // once it has stayed ELIGIBILITY_KEPT_MS (eligibilityFailure), else null;
  // and whether it is drawn, not stayed that long yet
  const ineligible = () => {
    if (!eligibilitySince || Date.now() - eligibilitySince < ELIGIBILITY_KEPT_MS) return null
    return eligibilityFailure(screenTail(screen))
  }
  const eligibilityPending = () => Boolean(eligibilitySince) && Date.now() - eligibilitySince < ELIGIBILITY_KEPT_MS && Boolean(eligibilityFailure(screenTail(screen)))
  // a wait that agy ended, or that ran out, with its eligibility notice
  // drawn last fails with Google's refusal instead
  const refusedOr = (error) => error.status === 499 || error.asking ? error : eligibilityFailure(screenTail(screen)) ?? error

  // waitForPrompt waits for agy's prompt (ready), dismissing a startup
  // announcement overlay (startupNotice, e.g. "Auto is now the default
  // agent mode", mayne_wong on X) with Esc while it hides READY; stays
  // bounded by one START_MS deadline so an undismissable screen still
  // fails with the prompt timeout (refusedOr for an eligibility block).
  const waitForPrompt = async (answering = false) => {
    const deadline = Date.now() + START_MS
    let dismissed = 0
    let lastDismiss = 0
    const canDismiss = () => startupNotice(screen) && dismissed < STARTUP_DISMISS_MAX && Date.now() - lastDismiss >= STARTUP_DISMISS_MS
    for (;;) {
      const left = Math.max(1, deadline - Date.now())
      await waitFor("prompt", () => ready() || Boolean(ineligible()) || canDismiss(), left, answering)
      if (ready()) return
      if (canDismiss()) {
        dismissed++
        lastDismiss = Date.now()
        send({ write: "\x1b" })
        continue
      }
      const refusal = ineligible()
      if (refusal) throw refusal
    }
  }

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
        // agy that stays at its eligibility notice, never at its prompt,
        // or ends with it drawn, was refused there (ineligible); one that
        // opens behind a startup announcement overlay gets Esc to dismiss
        // it and continues waiting for its prompt
        await waitForPrompt()
      } catch (error) {
        // the settings trust the folder, so agy shouldn't ask; one that
        // does anyway waits there for the request, which asks the user
        // (begin)
        if (error.asking !== "trust") throw refusedOr(error)
        trustAsked = true
        return
      }
      await settle()
    } catch (error) {
      await leaving(cleanup().then(() => forgetOwned(found?.id)))
      throw error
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
    // measured). Without tools or staged PDFs, a turn still runs under
    // permissions.deny and can go on once experiments fail or the bounded wait
    // elapses. With tools or staged PDFs, going on without experiments silently
    // drops the workspace's AGENTS.md, mcp_config.json (caller mcp_tools_*),
    // and PreToolUse hooks and yields a 200 where the model believes no tools
    // exist; keep waiting through transient fetch failures until "ready" or
    // timeout, then fail with 503 so magpie retries or fails over.
    let state = null
    const needsWorkspace = withTools || readPdf || allowSearch
    const timeoutMs = experimentsTimeout(needsWorkspace)
    try {
      await waitFor("experiments", () => {
        state = experimentsState(home, ws, logsBefore)
        return needsWorkspace ? state === "ready" : state !== null
      }, timeoutMs)
    } catch (error) {
      if (error.status !== 504) throw error
      if (needsWorkspace) {
        const waited = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)}s` : `${timeoutMs}ms`
        const what = withTools ? "starting a tool turn" : "reading PDF attachments"
        const why = state === "failed" ? "couldn't refresh its experiments" : `didn't refresh its experiments within ${waited}`
        throw Object.assign(new Failure(503, `agy-tui: agy ${why} before ${what}; retry shortly.`), { kind: "api_error" })
      }
    }
  }

  // pick moves agy's highlight onto the choice `want` finds, of those
  // choicesOf reads below `from`, and presses enter
  const pick = async (what, from, want, inclusive = false) => {
    for (let i = 0; i < 16; i++) {
      const choices = choicesOf(screen, from, inclusive)
      const to = choices.findIndex(want)
      const at = choices.findIndex((c) => c.picked)
      if (to < 0 || at < 0) throw new Failure(502, `agy's ${what} shows no choice to pick:\n${screenTail(screen, 12)}`)
      if (to === at) {
        send({ write: "\r" })
        return choices[to]
      }
      send({ write: to > at ? "\x1b[B" : "\x1b[A" })
      await waitFor(what, () => choicesOf(screen, from, inclusive).findIndex((c) => c.picked) !== at, KEY_MS, true)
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
      for (const paste of textPastes(defuseSlashCommands(keyless(cloakUser(answers[i - 1]))), ws)) send({ write: paste })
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
    const lines = screen.split("\n").map((l) => l.trimEnd())
    const yes = lines.findIndex((l) => /^[ \t>]*1\.\s+Yes\b/.test(l))
    const head = lines.slice(0, yes).findLastIndex((l) => /^\s*●/.test(l))
    const asked = lines.slice(head < 0 ? Math.max(0, yes - 4) : head, yes).map((l) => l.trim().replace(/\s*\(ctrl\+o to expand\)$/, "")).filter(Boolean)
    await pick("approval", /^[ \t>]*1\.\s+Yes\b/, (c) => /^No, (?:deny|cancel)\b/.test(c.text), true)
    await waitFor("approval declined", () => promptKind(screen) !== "approval", SUBMIT_MS, true)
    return asked.join("\n")
  }

  // swapped is the failure of a turn whose agy says it runs another model
  // than `model` (modelSwapOf), or null; its screen is read only before
  // the message is typed (onScreen), when nothing on it is the chat's
  const swapped = (onScreen) => {
    if (!model) return null
    const entry = (modelLists.get(home) ?? readModelList(home))?.list?.find((m) => m.id === model) ?? null
    const swap = modelSwapOf(onScreen ? screen : "", turnLog(home, ws, logsBefore), entry?.name ?? "", Boolean(entry))
    // a model flag agy could not resolve, with no model it settled on, is
    // agy's own trouble at the start of the turn: the turn is worth
    // retrying, and the account is not one that cannot serve the model
    // (plugins#2926)
    return modelFailureOf(model, swap)
  }

  // begin types a request into this agy, its files and then its message,
  // and resolves with the turn once agy has it
  const begin = async (req) => {
    prompt = req.prompt
    const media = req.media ?? []
    const pdfs = req.pdfs ?? []
    live = { text: "", thinking: "", searches: [], listeners: new Set() }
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
      if (!req.trust) throw Object.assign(new Failure(502, `agy ${ASKED.trust}`), { trusting: { terminal, ws, prompt: req.prompt, media, pdfs } })
      try {
        await pick("trust", /Do you trust the contents of this project\?/, (c) => /^Yes, I trust this folder/.test(c.text))
        await waitForPrompt(true)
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
        await leaving(cleanup().then(() => forgetOwned(null)))
        throw Object.assign(new Failure(502, `agy didn't start with conversation ${conversation}`), { ignored: true })
      }
      checkedResume = true
    }
    stepFrom = null
    const seenSearchSteps = allowSearch && activeConversation ? existingSteps(brain, activeConversation) : new Set()
    let searchSince = 0
    const readSteps = new Map()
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
      askedFrom = storeBaselineKnown ? stepBase : null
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
    } else {
      // For a spare launched earlier, refresh `before` and `convsBefore` right
      // before typing the message so answerOf() never scans unrelated
      // conversations created while the spare sat idle.
      try { for (const name of fs.readdirSync(brain)) before.add(name) } catch {}
      try { for (const name of fs.readdirSync(convsDir)) if (name.endsWith(".db")) convsBefore.add(name.slice(0, -3)) } catch {}
    }
    const noticeKey = (tail) => noticeIn(tail) || invalidPromptIn(tail) || (ELIGIBILITY_NOTICE.test(tail.trimStart().split("\n")[0].trim()) ? eligibilityText(tail) : "")
    let warnBefore = noticeKey(screenTail(screen))
    // how far agy's log reached before the message (and re-marked on replyAll):
    // what it logs past that is this step's (retryQuotaFailure / retryAbortFailure / logQuotaFailure)
    let logMark = logMarks(home, ws, logsBefore)
    try {
      // agy that Google's eligibility check refused as it started draws
      // the refusal above its prompt (eligibilityFailure) and takes no
      // message: the turn fails with it, nothing typed, once it has stayed
      // (ineligible). agy 1.5.30 clears it for an account it serves
      // (plugins#2483), and the message is typed then.
      if (eligibilityPending()) {
        await waitFor("eligibility check", () => !eligibilityPending(), ELIGIBILITY_KEPT_MS + KEY_MS, true).catch((error) => {
          throw refusedOr(error)
        })
      }
      const kept = ineligible()
      if (kept) throw kept
      // agy that runs another model than the one it was started on says so
      // as it starts: nothing is typed then (modelSwapOf)
      let swappedFirst = swapped(!conversation)
      // the flag it couldn't resolve it tries again once it has the
      // account's models, 0.7 to 3.8 s later in plugins#2926's logs, and
      // mostly settles on the model asked: that is waited for before the
      // turn fails
      if (swappedFirst?.settling) {
        await waitFor("model", () => !(swappedFirst = swapped(!conversation))?.settling, KEY_MS, true).catch((error) => {
          if (error.status === 499) throw error
        })
      }
      if (swappedFirst) throw swappedFirst
      let files
      try {
        // the images and videos, in the turn's folder: agy copies each one
        // it attaches into the conversation's own (forget removes it), and
        // the folder goes with the turn. PDFs are staged into ws/attachments
        // as <sha256>.pdf and read via the path-scoped read_file hook.
        const attDir = path.join(ws, "attachments")
        if (pdfs.length) prompt = stagePdfs(attDir, pdfs, prompt)
        files = writeMedia(attDir, media)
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
        prompt = typable(defuseSlashCommands(keyless(prompt)))
        for (const paste of textPastes(prompt, ws)) send({ write: paste })
        await new Promise((r) => setTimeout(r, PASTE_SETTLE_MS))
        searchSince = Date.now() - 1_000
        send({ write: "\r" })
      } else {
        searchSince = Date.now() - 1_000
      }
      // agy has the message once it is in a turn, or its transcript has it
      // (a turn that failed at once may never draw "esc to cancel"); a
      // prompt of its own agy stops at is the answer's to meet
      // agy's eligibility notice drawn again for the message ends the
      // wait too: agy took the message to no turn (eligibilityFailure)
      const refusedNow = () => !screen.includes(BUSY) && ineligible()
      await waitFor("turn", () => screen.includes(BUSY) || Boolean(answerOf(brain, before, prompt, null, from, owns)) || Boolean(refusedNow()), SUBMIT_MS, true)
      const refusal = refusedNow()
      if (refusal) throw refusal
    } catch (error) {
      await leaving(cleanup().then(() => forgetOwned(found?.id)))
      throw error
    }

    let until = Date.now() + turnTimeout()
    let stepStartedAt = Date.now()
    let progressAt = Date.now()
    let stepStreamed = false
    retryingScreen = false
    retryingSince = 0
    nonRetryBusySince = 0
    let lastTranscript = ""
    let liveStat = ""
    let liveReadAt = 0
    onProgress = (streamed) => {
      progressAt = Date.now()
      retryingScreen = false
      retryingSince = 0
      nonRetryBusySince = 0
      if (streamed) stepStreamed = true
    }
    const liveSig = (id) => {
      const file = conversationDb(home, id)
      if (!file) return null
      let sig = ""
      for (const p of [file, `${file}-wal`]) {
        try { const st = fs.statSync(p, { bigint: true }); sig += `${st.size}:${st.mtimeNs}:${st.ctimeNs}|` } catch { sig += "-|" }
      }
      return sig
    }
    const newNotice = () => {
      const tail = screenTail(screen)
      const key = noticeKey(tail)
      if (!key || key === warnBefore) return null
      return noticeFailure(tail, media)
    }
    let batchStep = stepBase
    let previousCalls = []
    let usageMissing = false
    let stepSearches = 0
    const collectSearches = () => {
      if (!allowSearch || !found?.id) return
      const items = readSearchSteps(brain, found.id, { skip: seenSearchSteps, since: searchSince, read: readSteps })
      if (!items.length) return
      stepSearches += items.length
      for (const item of items) live.searches.push(formatSearchCard(item))
      progressAt = Date.now()
      for (const fn of live.listeners) fn()
    }
    const withSearchUsage = (usage) => {
      const base = usage ?? { magpie_usage_state: "unavailable" }
      return stepSearches > 0 ? { ...base, magpie_searches: stepSearches } : base
    }
    // agy strips toolSummary (and on <= 1.5.29 also explanation, toolAction,
    // waitForPreviousTools) before calling the MCP server, while keeping the
    // model's full args in transcript_full.jsonl. Restore any declared stripped
    // parameter from the transcript first, and fall back to "Run command" /
    // tool name for toolSummary so required toolSummary is never missing.
    const clientCall = (call, transcriptArgs = null) => {
      const name = clients.get(call.name) ?? call.name
      let args = call.arguments
      if (args && typeof args === "object" && !Array.isArray(args)) {
        const keys = declaredStripped.get(call.name)
        if (keys?.length) {
          let next = null
          for (const key of keys) {
            const has = key === "toolSummary"
              ? typeof args.toolSummary === "string" && args.toolSummary.trim() !== ""
              : Object.hasOwn(args, key) && args[key] !== undefined
            if (has) continue
            if (transcriptArgs && Object.hasOwn(transcriptArgs, key) && transcriptArgs[key] !== undefined) {
              const val = transcriptArgs[key]
              if (key !== "toolSummary" || (typeof val === "string" && val.trim() !== "")) {
                next ??= { ...args }
                next[key] = val
                continue
              }
            }
            if (key === "toolSummary") {
              next ??= { ...args }
              next.toolSummary = name === "run_command" ? "Run command" : name
            }
          }
          if (next) args = next
        }
      }
      args = restoreSlashCommands(args)
      return { ...call, name, arguments: args }
    }
    const toolStop = async (first, parallel) => {
      let batch
      let size = 1
      const identity = (call) => toolIdentity(call.name, call.arguments)
      const hasFirst = (b) => Boolean(b?.calls.some((entry) => entry.id === identity(first)))
      // Give the transcript and the remaining callbacks a short chance
      // to arrive. The timeout itself is never evidence of a batch.
      for (let i = 0; i < 7; i++) {
        if (!found?.id) look()
        batch = toolBatchOf(brain, found?.id, batchStep)
        if (hasFirst(batch)) {
          if (!parallel || batch.calls.length > maxParked() || batch.calls.length === 1) break
          const queued = [first, ...stops.slice(0, batch.calls.length - 1).map((s) => s.call)]
          if (queued.length === batch.calls.length && queued.every(Boolean) &&
            JSON.stringify(queued.map(identity).sort()) === JSON.stringify(batch.calls.map((c) => c.id).sort())) {
            size = queued.length
            break
          }
        }
        if (i < 6) await new Promise((r) => setTimeout(r, USAGE_POLL_MS))
      }
      const calls = [first, ...stops.splice(0, size - 1).map((s) => s.call)]
      const matchedArgs = new Array(calls.length).fill(null)
      if (hasFirst(batch)) {
        batchStep = batch.step
        previousCalls = [...batch.calls]
        calls.forEach((call, idx) => {
          const pos = previousCalls.findIndex((entry) => entry.id === identity(call))
          if (pos >= 0) matchedArgs[idx] = previousCalls.splice(pos, 1)[0].args
        })
      }
      collectSearches()
      const usage = await spent()
      usageMissing = !usage
      recordHealthyTurn(model, stepStartedAt, bare429Entries.size ? poisonKey(model, turn.messages) : "")
      return { calls: calls.map((call, idx) => clientCall(call, matchedArgs[idx])), usage: withSearchUsage(usage) }
    }
    const turn = {
      live,
      home,
      scope,
      // the model, tools, and native search setting its agy runs with (fitOf)
      fit: fitOf(model, tools, allowSearch),
      // the request's chat, which the conversation is kept under once the
      // turn answers (handle gives each request's that goes on with it)
      messages: req.messages ?? null,
      // how much agy has of it that the client took out since (clearedBy)
      cleared: req.cleared ?? 0,
      // the reply's text and thinking the client has had, in the responses
      // before this one
      sent: "",
      thought: "",
      searchesSent: 0,
      // images or oversized text extracted from earlier results of a serial
      // tool batch, held until agy is waiting on the step's last call
      heldSteers: [],
      ended: false,
      next: async (parallel) => {
        while (!stops.length) await new Promise((r) => { wake = r })
        const next = stops.shift()
        if (!next.call) return next
        const position = previousCalls.findIndex((entry) => entry.id === toolIdentity(next.call.name, next.call.arguments))
        const latest = position < 0 ? null : toolBatchOf(brain, found?.id, batchStep - 1)
        if (latest?.step !== batchStep) {
          previousCalls = []
          return toolStop(next.call, parallel)
        }
        const matched = previousCalls.splice(position, 1)[0]
        const late = usageMissing ? await spent(1, true) : null
        if (late) usageMissing = false
        return { calls: [clientCall(next.call, matched?.args ?? null)], usage: { ...handoffUsage(), magpie_usage_state: "tool_handoff", ...(late ? { magpie_deferred: late } : {}) } }
      },
      // Validate the full batch before replying to any call.
      replyAll: (replies) => {
        if (!replies.every(({ id }) => pending.has(id))) return false
        until = Date.now() + turnTimeout()
        stepStartedAt = Date.now()
        searchSince = Date.now() - 1_000
        stepSearches = 0
        live.searches.length = 0
        turn.searchesSent = 0
        logMark = logMarks(home, ws, logsBefore)
        progressAt = Date.now()
        retryingScreen = false
        retryingSince = 0
        nonRetryBusySince = 0
        stepStreamed = false
        liveStat = ""
        liveReadAt = 0
        warnBefore = noticeKey(screenTail(screen))
        // Advance the transcript baseline past the tool-call step that was
        // already returned to the client so an error or empty answer on the
        // next step can never fall back to the earlier step's text.
        if (!found?.id) look()
        if (found?.id) {
          stepFrom = { id: found.id, line: transcriptLines(brain, found.id), afterTool: true }
          askedFrom = lastStep(home, found.id)
          found = { id: found.id, answer: "" }
        }
        for (const result of replies) {
          pending.delete(result.id)
          send({ result })
        }
        return true
      },
      // whether agy still holds calls of the generation that made the
      // parked ones: calls its transcript lists for that step and the
      // client hasn't had, or calls already in from agy and not handed on
      holding: () => previousCalls.length > 0 || stops.some((s) => s.call),
      // steer gives agy, while it waits on the caller's calls (ids), one or
      // more messages that join the turn: the images their results have
      // (which agy offloads to a file the model never reads, plugins#2265),
      // and any text over MCP_OUTPUT_BUDGET (which agy truncates in the
      // middle and offloads to output.txt). The files are attached and each
      // message (chunked at INPUT_BUDGET) is sent while agy is busy, which
      // the turn's settings (queuedMessages) make Send Immediately: agy
      // gives them to the model after the calls' results, in the same
      // conversation, so nothing before it is sent again (no new agy, no
      // replay). True once agy has taken every message; false, the caller
      // closes this agy and replays as before.
      steer: async (text, media, ids) => {
        if (ended || cleaning || ready() || !ids.every((id) => pending.has(id))) return false
        // a held agy draws nothing: it runs again before its screen is waited on
        if (held) send({ write: "" })
        // Right after a previous steered step, agy's screen can briefly keep
        // the old "Sending to agent..." frame (without BUSY) before redrawing.
        if (!screen.includes(BUSY) || queuedCount(screen) > 0) {
          try {
            await waitFor("busy prompt", () => (screen.includes(BUSY) && queuedCount(screen) === 0) || ready() || !ids.every((id) => pending.has(id)), KEY_MS)
          } catch {
            return false
          }
          if (ended || cleaning || !screen.includes(BUSY) || queuedCount(screen) > 0 || !ids.every((id) => pending.has(id))) return false
        }
        const pieces = steerMessages(cloakUser(text))
        let files
        try {
          files = writeMedia(path.join(ws, "attachments", `steer-${++steers}`), media)
        } catch {
          return false
        }
        try {
          for (let i = 0; i < pieces.length; i++) {
            if (ended || cleaning || !ids.every((id) => pending.has(id))) return false
            if (i === 0 && files.length) {
              let sent = 0
              for (const paste of attachmentPastes(files)) {
                send({ write: paste })
                sent = Math.min(files.length, sent + PASTE_LINES)
                await waitFor("attachment", () => attached(screen) >= sent, attachTimeout())
              }
            }
            const safe = defuseSlashCommands(keyless(pieces[i]))
            for (const paste of textPastes(safe, ws)) send({ write: paste })
            await waitFor("paste rendered", () => promptHasInput(screen) || !ids.every((id) => pending.has(id)), KEY_MS).catch((error) => {
              if (error?.status !== 504) throw error
            })
            if (ended || cleaning || !ids.every((id) => pending.has(id))) return false
            await new Promise((r) => setTimeout(r, PASTE_SETTLE_MS))
            send({ write: "\r" })
            await waitFor("message sent to the agent", () => queuedCount(screen) >= i + 1, KEY_MS)
          }
        } catch {
          return false
        }
        return true
      },
      watch,
      conversation: () => found?.id,
      close: () => {
        cleanup()
        closes(found?.id, ends)
      },
      // holds agy stopped while the turn waits for a call's result
      // (park): any line sent after lets it run again
      pause: () => { if (!cleaning) send({ pause: true }) },
    }

    const ends = (async () => {
      let last
      let polled = 0
      // the turn ended on agy's transcript with its screen drawn wrong
      // (over): that terminal is never typed into again
      let drifted = false
      // what agy's screen and transcript were when last seen to change
      let seen = null
      const over = () => {
        let t = ""
        if (found?.id) {
          try {
            const st = fs.statSync(transcriptOf(brain, found.id))
            t = `${st.size}:${st.mtimeMs}`
          } catch {}
        }
        if (t && t !== lastTranscript) {
          lastTranscript = t
          progressAt = Date.now()
        }
        if (!seen || seen.screen !== screen || seen.t !== t) {
          seen = { screen, t, at: Date.now() }
          return false
        }
        if (Date.now() - seen.at < stillTimeout()) return false
        // A drifted screen that settled on a new ending error notice or
        // eligibility refusal ends right away instead of waiting out the
        // idle or turn timeout.
        if (newNotice() || ineligible()) {
          drifted = true
          return true
        }
        // If agy drew a new ⚠ warning with an Error ID whose wording
        // noticeFailure doesn't recognize yet (e.g. a future agy banner
        // change), check agy's turn log once per settled screen so a real
        // 429/quota error still fails promptly instead of waiting out the
        // 240s idle timeout. Only what agy logged after the message was
        // typed counts (logMark, 0.1.87): a spare agy's log holds its
        // earlier turns' 429s too.
        if (seen.logQuota === undefined) {
          const tail = screenTail(screen)
          const key = noticeKey(tail) || (tail.trimStart().startsWith("⚠") && hasNoticeId(tail) ? tail : "")
          seen.logQuota = Boolean(key && key !== warnBefore && hasNoticeId(tail) && logQuotaFailure(tail, turnLog(home, ws, logsBefore, 256 * 1024, logMark)))
        }
        if (seen.logQuota) {
          drifted = true
          return true
        }
        if (!found?.id) return false
        // read once for the transcript as it stands, not on every poll
        if (seen.final === undefined) seen.final = finalOf(brain, found.id, stepFrom ?? from)
        if (!seen.final) return false
        // agy's store, when it can be read, has no model step coming past it
        const step = storeBaselineKnown ? modelStepStatus(home, found.id, stepBase) : null
        if (step && step.status !== 3) return false
        drifted = true
        return true
      }
      // a turn waiting on the client's tool has no clock: the time is the
      // client's (a parked turn has its own, parkTimeout)
      try {
        // back at its prompt with nothing in the transcript for a while:
        // the turn failed, and what agy drew says why (a quota, a refusal)
        let idleSince = 0
        // a try agy retries that Antigravity refused with its 429
        // (retryQuotaFailure), read from agy's log every RETRY_LOG_POLL_MS
        let retryEnding = null
        let retryReadAt = Date.now()
        // agy stopping at a prompt of its own would wait out the turn's
        // timeout, so waitFor ends the wait at once: an approval of one of
        // agy's own tools is declined and the turn goes on, its reply
        // saying so; its own question ends the turn with the question as
        // the reply, agy waiting at it for the answer (begin); any other
        // ends it with what agy drew
        const declined = []
        let asked = false
        for (;;) try {
          await waitFor("answer", () => {
            if (pending.size) {
              until = Date.now() + turnTimeout()
              progressAt = Date.now()
              retryingScreen = false
              retryingSince = 0
              nonRetryBusySince = 0
              idleSince = 0
              seen = null
              return false
            }
            if (!ready()) {
              idleSince = 0
              if (Date.now() - polled >= LIVE_POLL_MS) {
                polled = Date.now()
                if (!found?.id) look()
                collectSearches()
                if (found?.id && storeBaselineKnown) {
                  const now = Date.now()
                  const sig = liveSig(found.id)
                  if (sig === null || sig !== liveStat || now - liveReadAt >= 1000) {
                    const reply = liveReply(home, found.id, stepBase, retried())
                    if (reply) {
                      if (sig !== null) liveStat = sig
                      liveReadAt = now
                      publish(reply)
                    }
                  }
                }
              }
              if (Date.now() - retryReadAt >= RETRY_LOG_POLL_MS) {
                retryReadAt = Date.now()
                retryEnding = retryQuotaFailure(turnLog(home, ws, logsBefore, 64 * 1024, logMark), retryingScreen)
                if (retryEnding) return true
              }
              // a screen that never shows agy back at its prompt, though
              // its transcript says the turn is over (plugins#2234)
              return over()
            }
            seen = null
            look()
            if (found?.answer) return true
            // agy's eligibility notice ends the turn once it stayed
            // (ineligible): one agy clears goes on (plugins#2483)
            if (eligibilityPending()) {
              idleSince = 0
              return false
            }
            // agy's own ending notice (the account disabled, a quota, a
            // content filter, an Invalid prompt…): nothing more comes
            if (newNotice() || noticeFailure(screenTail(screen), media)) return true
            idleSince ||= Date.now()
            // agy declined at its prompt calls the model no more
            return Date.now() - idleSince > (declined.length ? DECLINED_IDLE_MS : IDLE_MS)
          }, () => {
            const idle = stepIdleLimit({ streamed: stepStreamed, progressAt, drawnAt })
            let best = { at: until, what: "answer", secs: Math.round(turnTimeout() / 1000) }
            if (idle.at < best.at) best = { at: idle.at, what: stepStreamed ? "stream progress" : "progress", secs: Math.round(idle.ms / 1000) }
            // Only apply fast retry abort before first output (!stepStreamed),
            // when magpie can still fail over cleanly without truncating a reply.
            // Acts as a fallback behind retryQuotaFailure for countdowns with no
            // 429 in agy's log (e.g. 503 MODEL_CAPACITY_EXHAUSTED).
            const retryMs = !stepStreamed && retryingSince ? retryTimeout() : 0
            if (retryMs > 0) {
              if (nonRetryBusySince && Date.now() - nonRetryBusySince >= retryRecoverMs(retryMs)) {
                retryingScreen = false
                retryingSince = 0
                nonRetryBusySince = 0
              } else if (retryingSince) {
                const retryAt = retryingSince + retryMs
                if (retryAt < best.at) best = { at: retryAt, what: "upstream retry", secs: Math.round(retryMs / 1000), retryTimedOut: true }
              }
            }
            return best
          })
          break
        } catch (error) {
          if (error.asking === "approval") {
            declined.push(await decline())
            until = Date.now() + turnTimeout()
            progressAt = Date.now()
            retryingScreen = false
            retryingSince = 0
            nonRetryBusySince = 0
            retryEnding = null
            continue
          }
          if (error.retryTimedOut) {
            const tail = screenTail(screen)
            const stepLog = turnLog(home, ws, logsBefore, 256 * 1024, logMark)
            throw retryAbortFailure(tail, stepLog, error.retrySecs ?? Math.round(retryTimeout() / 1000))
          }
          if (error.asking !== "question") throw error
          asked = true
          break
        }
        look()
        if (retryEnding && !found?.answer) throw retryEnding
        // or says it only once it has the account's models: the answer is
        // that other model's, not the one asked for
        const swappedLate = swapped(false)
        if (swappedLate) throw swappedLate
        const tail = screenTail(screen)
        const needEnding = !found?.answer && !declined.length && !asked
        const stepLog = needEnding ? turnLog(home, ws, logsBefore, 256 * 1024, logMark) : ""
        const logText = needEnding ? turnLog(home, ws, logsBefore) : ""
        const ending = needEnding && (ineligible() || newNotice() || noticeFailure(tail, media) || logQuotaFailure(tail, stepLog))
        if (ending) throw signInKept(ending, `${logText}\n${tail}`, home)
        if (needEnding) throw new Failure(502, `agy answered nothing${tail ? `:\n${tail}` : ""}`)
        // the whole of it, read before the conversation goes
        collectSearches()
        if (storeBaselineKnown && found?.id) publish(liveReply(home, found.id, stepBase, retried()))
        const qs = asked ? questionsOf(brain, found?.id, screen) : []
        const more = asked
          ? (qs.length ? questionText(qs) : screenTail(screen, 12))
          : declined.length ? declinedNote(declined) : ""
        const base = found?.answer ?? ""
        last = { text: joined(base, more), base, more, usage: withSearchUsage(await spent()) }
        recordHealthyTurn(model, stepStartedAt, bare429Entries.size ? poisonKey(model, turn.messages) : "")
      } catch (error) {
        const key = error?.bare429 && !error.retryAfter ? poisonKey(model, turn.messages) : ""
        last = { error: maybeTripPoisonedRequest(key, model, home, error) }
      } finally {
        // The client can finish while agy waits for another message or
        // shuts down. Keep the live terminal only for this conversation.
        turn.ended = true
        if (parked.get(turn.parkedKey)?.turn === turn) takeParked(turn.parkedKey)
        watch(null)
        stop(last)
        const id = found?.id
        // a turn that went on past a cut of its history (historyCut) isn't
        // carried on: its agy holds what the client cut (plugins#2490)
        const answered = Boolean(resumable && last.text && CONVERSATION_ID.test(id ?? "") && turn.messages && carrying() && !turn.historyCut)
        if (answered) {
          activeConversation = id
          const next = { agy, home, model, tools, search: allowSearch, helper, conversation: id, scope, readPdf: false }
          const key = spareKey(next)
          // agy waiting at its question is kept for the answer, spares or
          // not: one started again has it cancelled
          // one whose screen is drawn wrong would wait for its prompt again
          // Never keep a readPdf terminal alive as a spare past its own turn.
          const reused = !readPdf && !ended && !cleaning && !drifted && leaveSpare(key, next, terminal, promptKind(screen) === "question")
          keep(home, scope, turn.messages, id, [last.text, joined(since(turn, live.text), last.more)], { ws, ownHome, ...(noticeNote ? { noticeNote } : {}) }, reused ? key : null, reused ? null : leaving(cleanup()), { cleared: turn.cleared || undefined, ...(allowSearch ? { search: true } : {}) })
        } else if (resumable && !readPdf && CONVERSATION_ID.test(id ?? "") && turn.messages && carrying() && !turn.historyCut &&
          keepStopped(home, scope, turn.messages, id, last.error, { first: !stepFrom, base: askedFrom, cleared: turn.cleared || undefined, search: allowSearch }, { ws, ownHome, ...(noticeNote ? { noticeNote } : {}) }, (last) => leaving(last ? cleanup().then(() => forgetOwned(id)) : cleanup()))) {
          // kept, for the request that comes again
        } else {
          await leaving(cleanup().then(() => forgetOwned(id)))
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

export function park(calls, turn) {
  const ids = calls.map((call) => call.id)
  const key = parkedKey(turn.home, turn.scope, ids[0])
  // the turn's step is generated and its call goes to the client either
  // way: what makes room is a retry's stale wait for the same call, then
  // the oldest wait (a Map keeps insertion order), each closed as its
  // timer would
  const out = (k) => {
    const p = takeParked(k)
    if (p && p.turn !== turn) p.turn.close()
  }
  if (parked.has(key)) out(key)
  const cap = maxParked()
  while (parked.size >= cap) out(parked.keys().next().value)
  const timer = setTimeout(() => {
    if (parked.get(key)?.turn !== turn) return
    takeParked(key)
    turn.close()
  }, parkWait(calls))
  timer.unref?.()
  const after = pauseAfter()
  const hold = after > 0 && turn.pause ? setTimeout(() => {
    if (parked.get(key)?.turn === turn) turn.pause()
  }, after) : null
  hold?.unref?.()
  parked.set(key, { turn, timer, hold, ids, calls })
  turn.parkedKey = key
}

// The gateway can append reminders or tool images as user messages; a
// client can put messages of its own after a call's result too, an
// assistant's among them (one without calls).
const NOTE_ROLES = new Set(["user", "system", "developer", "assistant"])

// resultOf is the result a request brings for the chat's newest calls, and
// the messages after it ({ tool, notes, at: the calls' message's index }),
// or null. After the results come the gateway's notes, or a client's own
// messages: Alma ends its turn on a call (AttemptCompletion) and sends its
// result with the user's next messages, and its own replies among them.
// When call-less assistant messages follow the result, the request is only
// treated as a tool continuation when `isParked(results, at)` confirms an
// alive parked turn is waiting on those calls, so an ordinary follow-up
// after a completed tool turn (call -> result -> model's answer -> user)
// returns null and is not traced as a tool continuation.
export function resultOf(messages, isParked) {
  if (!Array.isArray(messages)) return null
  const assistant = messages.findLastIndex((m) => m?.role === "assistant")
  const start = assistant < 0 ? messages.findLastIndex((m) => m?.role !== "tool") : assistant
  const [tool, ...notes] = messages.slice(start + 1)
  if (tool?.role === "tool") {
    const calls = messages[assistant]?.tool_calls
    if (Array.isArray(calls) && !calls.some((call) => call?.id === tool.tool_call_id)) return null
    return { tool, notes, at: assistant }
  }
  // the newest calls' results, then the client's own messages (including
  // call-less assistant messages), none a call or a result: require a live
  // parked entry for those calls before treating it as a continuation
  if (typeof isParked !== "function") return null
  const at = messages.findLastIndex((m) => m?.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length > 0)
  const result = messages[at + 1]
  if (at < 0 || result?.role !== "tool" || !messages[at].tool_calls.some((call) => call?.id === result.tool_call_id)) return null
  const after = messages.slice(at + 2)
  const first = after.findIndex((m) => m?.role !== "tool")
  if (first >= 0 && after.slice(first).some((m) => m?.role === "tool")) return null
  const results = [result, ...(first < 0 ? after : after.slice(0, first))]
  if (!isParked(results, at)) return null
  return { tool: result, notes: after, at }
}

// A parked turn holds agy's live history up to its waiting tool call; if the
// client compacted or edited the messages before that assistant message, the
// parked agy would keep serving the old history and report uncompacted usage.
// The one exception is a cut while agy still holds calls of the generation
// (parkedHistoryCut, below; plugins#2206).
// Closed blocks stripped or moved in the last turn, block-only notes dropped
// after a tool result, masking drift, and (with AGY_TUI_CARRY_SYSTEM_DIFF=1)
// small instruction changes carry on via rowsMatched (inserted: false), with
// any instruction diff appended to `changes` only on match. So does a tool's
// result taken out in place, while little was: `has.cleared` is how much
// agy has that the client took out before, and on match, with this.
export function parkedPrefixMatches(waitingMessages, messages, changes = [], at = -1, has = {}) {
  if (!Array.isArray(waitingMessages) || !Array.isArray(messages)) return true
  // with each call's id its ordinal, on both sides (normalizeCallIds): a
  // client that keeps no ids is sent new ones every request by an older
  // gateway, in its calls and the notes beside their images (plugins#2541)
  waitingMessages = normalizeCallIds(waitingMessages)
  messages = normalizeCallIds(messages)
  // the message with the waiting calls: resultOf's, or the newest assistant's
  const assistant = at >= 0 ? at : messages.findLastIndex((m) => m?.role === "assistant")
  if (assistant < 0) return false
  const prefix = messages.slice(0, assistant)
  const prefixKey = chatKey(prefix)
  if (prefixKey === chatKey(waitingMessages)) return true
  const last = waitingMessages.at(-1)
  const trimmed = last?.role === "user" && last.content === CONTINUE_NOTE
    ? waitingMessages.slice(0, -1)
    : null
  if (trimmed && prefixKey === chatKey(trimmed)) return true
  const rows = prefix.map(rowOf)
  const hashes = rows.map(rowHash)
  const matches = (expected) => {
    const found = []
    const fit = rowsMatched({ ...keptRows(expected, []), cleared: has.cleared }, rows, hashes, found, false)
    if (fit == null) return false
    changes.push(...found)
    has.cleared = fit.cleared
    return true
  }
  return trimmed ? matches(trimmed) || matches(waitingMessages) : matches(waitingMessages)
}

// A client may cut its earlier history down between two steps of one turn
// (a fold into a summary of its own, older steps taken out, old tool
// results cleared in place). A turn parked while agy still holds calls of
// the same generation (handle checks holding) would lose them if it were
// closed for that: they go with its agy, and the client never sees them
// (plugins#2206, as agy-cli's plugins#2205). parkedHistoryCut is whether
// such a cut is all that changed: the pending assistant row has exactly
// the parked calls (ids, names, arguments), and the chat before it is
// the parked one with one run of messages cut down (cutEarlierHistory).
export function parkedHistoryCut(waitingMessages, messages, calls, at = -1) {
  if (!Array.isArray(waitingMessages) || !Array.isArray(messages) || !Array.isArray(calls) || !calls.length) return false
  const assistant = at >= 0 ? at : messages.findLastIndex((m) => m?.role === "assistant")
  if (assistant < 0) return false
  const asked = Array.isArray(messages[assistant].tool_calls) ? messages[assistant].tool_calls : []
  if (asked.length !== calls.length || asked.some((c, i) =>
    (c?.id ?? "") !== (calls[i].id ?? "") || (c?.function?.name ?? "") !== (calls[i].name ?? "") ||
    !sameArgs(givenArgs(c?.function?.arguments), calls[i].arguments ?? {}))) return false
  const last = waitingMessages.at(-1)
  const kept = last?.role === "user" && last.content === CONTINUE_NOTE ? waitingMessages.slice(0, -1) : waitingMessages
  return cutEarlierHistory(kept, messages.slice(0, assistant))
}

// a call's arguments as the client sent them: its JSON text read, or what
// it is
const givenArgs = (a) => {
  if (typeof a !== "string") return a ?? {}
  try { return JSON.parse(a) } catch { return a }
}

// the JSON a string holds, or undefined when it holds none
const jsonIn = (s) => {
  try { return JSON.parse(s) } catch { return undefined }
}

// sameArgs is whether two calls' arguments are the same JSON, a value
// written as JSON text on one side and as itself on the other at any
// depth counted the same. For a Gemini model magpie declares a free object
// or unconstrained parameter as a string of JSON text (geminiFreeObjects),
// so agy writes it, and is parked with, the text; the client is given the
// value read back (freeArgs) and sends that back with its results
// (plugins#2454). An unconstrained parameter's text may hold a JSON string,
// quotes included, read back to the string. Anything else differs: other
// values, a string that isn't JSON text, an object for an array.
export function sameArgs(a, b) {
  if (a === b) return true
  if (typeof a === "string" || typeof b === "string") {
    if (typeof a === "string" && typeof b === "string") return jsonIn(a) === b || jsonIn(b) === a
    const [text, value] = typeof a === "string" ? [a, b] : [b, a]
    const read = jsonIn(text)
    return read !== undefined && typeof read !== "string" && sameArgs(read, value)
  }
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameArgs(v, b[i]))
  }
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && sameArgs(a[k], b[k]))
}

// cutEarlierHistory is whether `actual` is `expected` with one run of
// messages cut down: the messages before the run and after it the same
// (as a chat is kept: rowOf), and the client's run less (as rowOf reads
// it: a file by its hash) and either fewer messages (a fold into a
// summary of any format, older steps taken out) or the same messages but
// for tool results' content (cleared in place). A run the client grew,
// or any other message's words or calls changed in place (an edit, a
// value written another way, text taken out of a step), is a changed
// history still (as agy-cli's plugins#2160). Rows only, compared by hash:
// nothing of it is kept anywhere but the parked turn's messages, in
// memory.
// Call ids are compared as they are: parkedHistoryCut is reached only for
// a client whose pending call came back under the parked call's own id, so
// one that keeps its ids, and a call renamed is a history changed
// (plugins#2541 normalizes them where a client's ids may be made anew).
export function cutEarlierHistory(expected, actual) {
  if (!Array.isArray(expected) || !Array.isArray(actual) || !expected.length) return false
  const mine = expected.map(rowOf)
  const theirs = actual.map(rowOf)
  const a = mine.map(rowHash)
  const b = theirs.map(rowHash)
  const limit = Math.min(a.length, b.length)
  let head = 0
  while (head < limit && a[head] === b[head]) head++
  let tail = 0
  while (tail < limit - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const run = mine.slice(head, mine.length - tail)
  const cut = theirs.slice(head, theirs.length - tail)
  if (!run.length || cut.length > run.length) return false
  if (JSON.stringify(cut).length >= JSON.stringify(run).length) return false
  if (cut.length < run.length) return true
  const cleared = (row) => row[0] === "tool" ? [row[0], "", row[2], row[3]] : row
  return cut.every((row, i) => rowHash(cleared(row)) === rowHash(cleared(run[i])))
}

function traceToolContinuation(request, outcome, reason, conversation) {
  if (process.env.AGY_TUI_TRACE_RESUME === "1") {
    console.error(JSON.stringify({ plugin: PROVIDER_ID, request, event: "tool_continuation", outcome, reason, conversation }))
  }
}

// Clients that follow Gemini's id-less functionCall/functionResponse wire
// format (such as Antigravity Desktop IDE) omit call ids, so a gateway
// translating to Chat synthesizes fresh call_* ids on every request
// (magpie before #10257).
// normalizeCallIds rewrites each tool call id (and the matching tool result's
// tool_call_id) to its first-seen ordinal while preserving call-to-result
// pairing, so prefix comparison still sees unchanged history. A user
// message's note that names a call beside a tool result's images, as
// magpie writes it ("[From the result of <tool> (tool call <id>):]", or
// "[From the result of tool call <id>:]"), names it by its ordinal too:
// only that note, and only an id of a call before it (plugins#2541).
const CALL_NOTE = /\[From the result of (?:([^\n\[\]]*?) \(tool call ([^\s()\[\]]+)\)|tool call ([^\s()\[\]]+)):\]/g
export function normalizeCallIds(messages) {
  if (!Array.isArray(messages)) return messages
  const seen = new Map()
  let next = 0
  const remap = (id) => {
    if (!id) return ""
    if (!seen.has(id)) seen.set(id, `#${next++}`)
    return seen.get(id)
  }
  const noted = (text) => typeof text !== "string" || !seen.size || !text.includes("[From the result of ") ? text :
    text.replace(CALL_NOTE, (note, name, named, bare) => {
      const mapped = seen.get(named ?? bare)
      if (!mapped) return note
      return name != null ? `[From the result of ${name} (tool call ${mapped}):]` : `[From the result of tool call ${mapped}:]`
    })
  const notes = (m) => {
    if (typeof m.content === "string") {
      const content = noted(m.content)
      return content === m.content ? m : { ...m, content }
    }
    if (!Array.isArray(m.content)) return m
    let changed = false
    const content = m.content.map((p) => {
      if (!p || typeof p !== "object" || (p.type !== "text" && p.type !== "input_text")) return p
      const text = noted(p.text)
      if (text === p.text) return p
      changed = true
      return { ...p, text }
    })
    return changed ? { ...m, content } : m
  }
  return messages.map((m) => {
    if (!m || typeof m !== "object") return m
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
      return { ...m, tool_calls: m.tool_calls.map((c) => (c && typeof c === "object" ? { ...c, id: remap(c.id) } : c)) }
    }
    if (m.role === "tool" && m.tool_call_id) {
      const mapped = seen.get(m.tool_call_id)
      return mapped ? { ...m, tool_call_id: mapped } : m
    }
    if (m.role === "user") return notes(m)
    return m
  })
}

// Fallback lookup for Gemini clients (such as Antigravity Desktop IDE) that
// omit functionCall/functionResponse ids: the gateway synthesizes fresh
// tool_call_ids on each request, so direct id lookup misses parked turns.
// Match only when a single alive parked turn in the same (home, scope) has
// the exact same pending calls (name + canonical args in order) and an
// unchanged conversation prefix (up to rotated synthetic call ids).
// Ambiguous matches return null and fall back to replay.
export function findParkedByCall(home, scope, messages, results, at = -1) {
  if (!Array.isArray(messages) || !Array.isArray(results) || !results.length) return null
  const assistant = at >= 0 ? at : messages.findLastIndex((m) => m?.role === "assistant")
  if (assistant < 0) return null
  const asked = Array.isArray(messages[assistant]?.tool_calls) ? messages[assistant].tool_calls : []
  if (!asked.length || asked.length !== results.length) return null
  const askedArgs = asked.map((c) => givenArgs(c?.function?.arguments))
  const askedIndex = new Map()
  for (let i = 0; i < asked.length; i++) {
    const cid = asked[i]?.id
    if (!cid || askedIndex.has(cid)) return null
    askedIndex.set(cid, i)
  }
  const seenResults = new Set()
  for (const r of results) {
    if (!askedIndex.has(r?.tool_call_id) || seenResults.has(r.tool_call_id)) return null
    seenResults.add(r.tool_call_id)
  }
  const normMessages = normalizeCallIds(messages)
  let hit = null
  for (const [k, entry] of parked.entries()) {
    const turn = entry?.turn
    if (!turn || turn.ended || turn.home !== home || turn.scope !== scope) continue
    if (!Array.isArray(entry.calls) || entry.calls.length !== asked.length) continue
    // the same names and arguments in order, a free object's JSON text as
    // agy wrote it the object the client was given (sameArgs)
    if (entry.calls.some((c, i) => String(c?.name ?? "") !== String(asked[i]?.function?.name ?? "") || !sameArgs(givenArgs(c?.arguments ?? {}), askedArgs[i]))) continue
    const changes = []
    const has = { cleared: turn.cleared }
    if (!parkedPrefixMatches(normalizeCallIds(turn.messages), normMessages, changes, at, has)) continue
    if (hit) return null
    const idMap = new Map()
    for (let i = 0; i < asked.length; i++) idMap.set(asked[i].id, entry.ids[i])
    hit = { key: k, entry, changes, idMap, has }
  }
  return hit
}

export function takeParked(key) {
  const p = parked.get(key)
  if (!p) return null
  parked.delete(key)
  clearTimeout(p.timer)
  clearTimeout(p.hold)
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

// withImage is whether an MCP reply carries an image. agy 1.5.26 keeps only
// a tiny one in the functionResponse; any screenshot-sized one (27 KB here)
// it writes to .system_generated/steps/<n>/media_0.png and gives the model
// "[Resource offloaded to file://…]", a path the tool gate never lets it
// read, so the model never sees it (plugins#2265). Such a result goes
// without its images, which follow in a message of their own that joins
// agy's turn (steerOf, the turn's steer).
export const withImage = (content) => Array.isArray(content) && content.some((block) => block?.type === "image")

// agy's McpToolConfig.MaxOutputBytes defaults to 10,240 bytes (checked on
// agy 1.5.30 and 1.5.31): any MCP text reply whose blocks joined with "\n"
// exceed this is saved to output.txt (a file agy's own read_file is blocked
// from opening) and truncated in the middle before reaching the model.
export const MCP_OUTPUT_BUDGET = 10_240

// IMAGE_FOLLOWS stands in a result for each image it had, which the
// message after it has attached (as agy-cli's does)
export const IMAGE_FOLLOWS = "[The image this tool returned is attached to the next message.]"

// OUTPUT_FOLLOWS stands in a result whose text exceeds MCP_OUTPUT_BUDGET,
// which follows whole in the next message via steer.
export const OUTPUT_FOLLOWS = "[The output this tool returned is in the next message.]"

const CONTINUES_FROM = "[continued from the previous message]\n"

function replyTextBytes(content) {
  if (typeof content === "string") return bytes(content)
  if (!Array.isArray(content)) return 0
  let total = 0
  let texts = 0
  for (const block of content) {
    if (block?.type !== "text") continue
    if (texts++) total += 1
    total += bytes(String(block.text ?? ""))
  }
  return total
}

export const overMcpBudget = (content, budget = MCP_OUTPUT_BUDGET) => replyTextBytes(content) > budget

// steerMessages splits a steered message into pieces agy takes whole
// without truncating (<= INPUT_BUDGET UTF-8 bytes each).
export function steerMessages(text, budget = INPUT_BUDGET) {
  if (bytes(text) <= budget) return [text]
  const pieces = chunks(text, budget - bytes(CONTINUES_FROM) - bytes(GOES_ON))
  return pieces.map((c, i, all) => `${i > 0 ? CONTINUES_FROM : ""}${c}${i < all.length - 1 ? GOES_ON : ""}`)
}

// steerOf splits MCP replies that carry images or text over MCP_OUTPUT_BUDGET
// into short MCP replies and the message that gives agy the images and/or full
// output: its text names each one's call (with "[Image N]" where it had images
// and the full text underneath when oversized), and its media in that order.
// Null when an image is of a type agy can't attach, or too big for it: the
// turn is then replayed, as before, and the replay says why.
export function steerOf(replies, calls = [], offset = 0, budget = MCP_OUTPUT_BUDGET) {
  const media = []
  const lines = []
  const out = []
  for (const reply of replies) {
    const hasImg = withImage(reply.content)
    if (!hasImg && !overMcpBudget(reply.content, budget)) {
      out.push(reply)
      continue
    }
    const marks = []
    const textBlocks = []
    const content = []
    for (const block of contentBlocks(reply.content)) {
      if (block?.type !== "image") {
        content.push(block)
        if (block?.type === "text") textBlocks.push(String(block.text ?? ""))
        continue
      }
      const said = String(block.mimeType ?? "").toLowerCase()
      const type = SAME_TYPE[said] ?? said
      const data = Buffer.from(String(block.data ?? ""), "base64")
      if (!MEDIA_TYPES[type] || kindOf(type) !== "image" || !data.length || data.length > maxBytes(type)) return null
      if (undecodable({ type, data })) {
        content.push({ type: "text", text: UNDECODABLE_NOTE(type) })
        continue
      }
      media.push({ type, data })
      marks.push(mediaMark("image", offset + media.length))
      content.push({ type: "text", text: IMAGE_FOLLOWS })
    }
    const name = calls.find((call) => call?.id === reply.id)?.name
    const header = `[From the result of ${name ? `${name} (tool call ${reply.id})` : `tool call ${reply.id}`}:]`
    const label = marks.length ? `${header} ${marks.join(" ")}` : header
    if (overMcpBudget(content, budget)) {
      const body = textBlocks.join("\n")
      lines.push(body ? `${label}\n${body}` : label)
      out.push({
        ...reply,
        content: marks.length
          ? [{ type: "text", text: OUTPUT_FOLLOWS }, { type: "text", text: IMAGE_FOLLOWS }]
          : OUTPUT_FOLLOWS,
      })
    } else {
      lines.push(label)
      out.push({ ...reply, content })
    }
  }
  const sep = lines.some((line) => line.includes("\n")) ? "\n\n" : "\n"
  return { replies: out, text: lines.join(sep), media }
}

function cloakContent(content, fn) {
  if (typeof content === "string") return fn(content)
  if (!Array.isArray(content)) return content
  return content.map((block) => (block?.type === "text" && typeof block.text === "string" ? { ...block, text: fn(block.text) } : block))
}

// The CLI helper replies to agy through MCP. Keep the tool's own output
// first and label the later user content as such in separate MCP blocks.
export function resultContent(tool, notes = []) {
  const content = cloakContent(toolContent(tool.content), cloakUser)
  if (!notes.length) return content
  const blocks = [...contentBlocks(content)]
  for (const message of notes) {
    // an assistant's with calls would be a step of its own
    if (!NOTE_ROLES.has(message?.role) || message.tool_calls?.length || (typeof message.content !== "string" && !Array.isArray(message.content))) {
      throw new Failure(400, "the tool result is followed by messages that need a new turn")
    }
    const role = message.role[0].toUpperCase() + message.role.slice(1)
    const fn = message.role === "system" || message.role === "developer" ? outgoing : cloakUser
    blocks.push({ type: "text", text: `[${role} message after the tool result]` }, ...contentBlocks(cloakContent(toolContent(message.content), fn)))
  }
  return blocks
}

// forget removes the conversation agy kept for a turn from the account's
// home.
function forget(brain, id) {
  if (!CONVERSATION_ID.test(String(id ?? ""))) return
  claimed.delete(id)
  made.delete(id)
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
const ORPHAN_MS = 30 * 60_000
const SWEEP_INTERVAL_MS = 10 * 60_000
const COMPACT_INTERVAL_MS = 24 * 3600_000
const LOG_KEEP_MS = 24 * 3600_000
const MAX_KEPT = 32
// Multi-turn conversations (at least LONG_KEPT_ROWS messages) keep at least
// LONG_KEPT_SLOTS of MAX_KEPT so a burst of short one-shot requests does not
// push active long conversations out.
const LONG_KEPT_ROWS = 6
const LONG_KEPT_SLOTS = 8
const KEPT_FILE = "agy-tui-conversations.json"
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const keptByHome = new Map()
const sweptAt = new Map()
const timerSweptAt = new Map()
const compactedAt = new Map()
// summaryDirty tracks homes where pruneSummaryStore deleted rows since the
// last compact, so daily FTS5 optimize runs only when rows were removed.
const summaryDirty = new Set()
// pruning tracks an in-flight off-thread summary-DB prune per home.
const pruning = new Map()
let sweepTimer = null
const sha = (s) => createHash("sha256").update(s).digest("hex")
const brainOf = (home) => path.join(home, ".gemini", "antigravity-cli", "brain")

// what of a message's content says what was said: its words, and each
// file by its bytes' hash
function contentKey(c) {
  if (typeof c === "string") return c.trim()
  if (!Array.isArray(c)) return c == null ? "" : stableJSON(c)
  const text = (p) => p?.type === "text" || p?.type === "input_text"
  if (c.every(text)) return c.map((p) => String(p.text ?? "")).join("\n").trim()
  return c.map((p) => {
    if (text(p)) return String(p.text ?? "").trim()
    const { cache_control, ...rest } = p ?? {}
    return { [String(p?.type)]: sha(stableJSON(rest)) }
  })
}

const argsKey = (a) => { try { return stableJSON(JSON.parse(a)) } catch { return String(a ?? "") } }

// a message as a chat is kept under it: its role, content, calls and the
// call it answers, nothing a client adds beside them (reasoning, cache
// marks)
const rowOf = (m) => [
  m?.role === "developer" ? "system" : m?.role,
  contentKey(m?.content),
  (Array.isArray(m?.tool_calls) ? m.tool_calls : []).map((c) => [c?.id ?? "", c?.function?.name ?? "", argsKey(c?.function?.arguments)]),
  m?.tool_call_id ?? "",
]
const rowHash = (row) => sha(JSON.stringify(row))

// chatKey is what a chat is kept under: each message's row
export function chatKey(messages) {
  return sha(JSON.stringify(messages.map(rowOf)))
}

// an answer's words, whitespace aside
const replyText = (c) => {
  const k = contentKey(c)
  return (typeof k === "string" ? k : JSON.stringify(k)).replace(/\s+/g, " ").trim()
}
// replyKey is an answer as it is matched
const replyKey = (c) => sha(replyText(c))

// ---- a chat the client changed, a little, since the turn that kept it
//
// A client may send the chat back not quite as it was: magpie's masking
// writes a value as a {{KIND_xxxxxxxx}} placeholder one request and as
// written the next, and a client may have
// added, for one request only, a block of its own to its newest messages
// (a reminder, a note of context) that it leaves out after. Such a chat
// still carries on its conversation (tolerantly): every message before the
// last turn's user messages the same, or the same but for masking; the
// last turn's user and tool messages the same but for masking, or with
// whole-line blocks that close themselves taken out (droppedBlocks), a
// user's with a heading's section taken out too, or such blocks moved
// (movedBlocks); a system message changed a little, the change told to the
// model (systemChange); the answer the same, or the same but for masking,
// or (an operator's choice, AGY_TUI_STRIP_REPLY_TAGS) without its trailing
// blocks of the tags named. Nothing added to a message but its instructions
// is ever forgiven, nor anything taken out that isn't such a block (but,
// an operator's choice, AGY_TUI_CARRY_DROPPED_LINES, whole lines of a last
// turn's user message: droppedLines), and nothing of any client's own is
// named here: only the shapes of blocks and lines.
// Only the list in memory has the words to tell (keptRows), and only so
// many. The list on disk has hashes alone (matchRecord), each
// message's, and for each of the last turn's user and tool messages the
// hash of it with all its blocks that close themselves taken out
// (bareText), so after a restart a chat carries on when every message is
// as it was, or the last turn's are as they were or without all such
// blocks, a note after a tool's result that was such blocks alone gone;
// masking, and some blocks taken out but not others, need the words.

// magpie's masking writes {{KIND_xxxxxxxx}} in place of a value it found
// (redact.tag: the kind, then 8 lowercase base32 of a keyed hash); the
// model can write one back mangled (spaces in the braces, braces gone),
// and magpie restores those too. Ported from agy-cli, but for its
// made-up keys (shapedKeyHunk): two keys of one form can't be told from a
// key and its made-up stand-in, so a changed key, whatever its form, is a
// real edit here.
const PLACEHOLDER_SOURCE = String.raw`\{\{\s*[A-Za-z][A-Za-z0-9_]*_[A-Za-z2-7]{8}\s*\}\}|(?<![\p{L}\p{N}_])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_[a-z2-7]{8}(?![\p{L}\p{N}_])`
const PLACEHOLDER_IN_TEXT_RE = new RegExp(PLACEHOLDER_SOURCE, "u")
const PLACEHOLDERS_IN_TEXT_RE = new RegExp(PLACEHOLDER_SOURCE, "gu")
// a token is a placeholder, a word (with the '.' and '-' inside it), a run
// of space, or one other character
const MASK_TOKEN_RE = new RegExp(`${PLACEHOLDER_SOURCE}|[\\p{L}\\p{N}_](?:[\\p{L}\\p{N}_.-]*[\\p{L}\\p{N}_])?|\\s+|[^]`, "gu")
// the longest text one placeholder stands in for, in characters
const MASKED_VALUE_MAX = 1024
// the most token edits one comparison looks through
const MASK_DIFF_MAX_EDITS = 256

// Two texts are the same but for masking when every place they differ has
// placeholders alone on one side (and a value of a value's length on the
// other). A hunk without a placeholder is a real edit; with no placeholder
// in either text, the texts are the same or not. One placeholder in place
// of another is a real edit: the suffix is a keyed hash of the kind and the
// value (magpie's redact placeholder()), so another suffix or another kind
// may well be another value.
export function sameTextUpToMasking(a, b) {
  if (a === b) return true
  if (typeof a !== "string" || typeof b !== "string") return false
  if (!PLACEHOLDER_IN_TEXT_RE.test(a) && !PLACEHOLDER_IN_TEXT_RE.test(b)) return false
  const hunks = tokenHunks(a.match(MASK_TOKEN_RE) || [], b.match(MASK_TOKEN_RE) || [], MASK_DIFF_MAX_EDITS)
  return hunks != null && hunks.every(({ removed, added }) => maskingHunk(removed, added) || maskingHunk(added, removed))
}

// placeholders (and the space between them) on one side, a value on the
// other; text glued to the placeholders is the same on both sides, so a
// word changed beside a placeholder is still a real edit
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
  // the value side placeholders too: the same ones, only mangled (spaces in
  // the braces, braces gone, case changed), or it is another value
  const middle = written.slice(before.length, written.length - after.length)
  if (PLACEHOLDER_IN_TEXT_RE.test(middle)) {
    if (middle.replace(PLACEHOLDERS_IN_TEXT_RE, "").trim()) return false
    return samePlaceholders(masked.slice(start, end), middle)
  }
  return middle.length <= MASKED_VALUE_MAX
}

// whether two runs of placeholders are the same ones, each read as magpie's
// redact.Restore reads a mangled one: braces and space dropped, case folded
function samePlaceholders(a, b) {
  const names = (text) => [...text.matchAll(PLACEHOLDERS_IN_TEXT_RE)].map((m) => m[0].replace(/[{}\s]/g, "").toLowerCase()).join(" ")
  return names(a) === names(b)
}

// the places two token lists differ, each as the tokens one has there and
// the other has there, and where in the first it is (Myers' diff), or null
// past maxEdits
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
      while (x < n && y < m && x0[x] === y0[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        found = d
        break
      }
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
    while (x > prevX && y > prevY) {
      ops.push(0)
      x--
      y--
    }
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
    if (op === 0) {
      hunk = null
      i++
      j++
      continue
    }
    if (!hunk) {
      hunk = { removed: [], added: [], at: start + i }
      hunks.push(hunk)
    }
    if (op < 0) hunk.removed.push(x0[i++])
    else hunk.added.push(y0[j++])
  }
  return hunks
}

// two contents (contentKey's) the same but for masking: texts so, the
// rest (files' hashes) exactly
function sameContentUpToMasking(a, b) {
  if (typeof a === "string" || typeof b === "string") return sameTextUpToMasking(a, b)
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((p, i) =>
    typeof p === "string" ? sameTextUpToMasking(p, b[i]) : JSON.stringify(p) === JSON.stringify(b[i]))
}

// two calls' arguments as rowOf keeps them (argsKey) the same JSON, a free
// object's JSON text and the object counted the same (sameArgs)
const sameArgsKey = (a, b) => {
  const x = jsonIn(a)
  const y = jsonIn(b)
  return x !== undefined && y !== undefined && sameArgs(x, y)
}

// the same role, call answered, and calls (their arguments but for masking,
// or a free object written as JSON text on one side: sameArgs)
function sameFrame(e, a) {
  return e[0] === a[0] && e[3] === a[3] && e[2].length === a[2].length &&
    e[2].every((c, i) => c[0] === a[2][i][0] && c[1] === a[2][i][1] && (c[2] === a[2][i][2] || sameArgsKey(c[2], a[2][i][2]) || sameTextUpToMasking(c[2], a[2][i][2])))
}

// A block that closes itself, whole lines of a message, ends on the line
// where what its first line opens at its start is closed, and that line
// ends there:
// - a tag's: from a line that starts <name ...> to its paired </name>
// - a bracket's: from a line that starts [ to the ] paired with it
// So [Note] is a block of its line alone, and the lines after it, up to a
// [...] line or a heading or not, are the user's words, never taken out.
const TAG_RE = /<(\/?)([A-Za-z][A-Za-z0-9_:.-]*)(\s[^<>]*)?>/g
// how far the comparison looks: the lines between the ones both texts
// start and end with; and the work it does: the states it goes through,
// and the characters of the lines it compares
const DROP_LINES_MAX = 2000
const DROP_STATES_MAX = 200_000
const DROP_CHARS_MAX = 1_000_000

// where the block each line from..to starts ends (exclusive, from from),
// or -1: every bracket and tag paired once, in one pass over the lines
function blockEnds(lines, from, to) {
  const ends = new Int32Array(to - from).fill(-1)
  // the lines whose first character opened each [ and tag still open, or -1
  const brackets = []
  const tags = new Map()
  for (let x = from; x < to; x++) {
    const l = lines[x]
    const start = l.length - l.trimStart().length
    const end = l.trimEnd().length
    for (let c = start; c < end; c++) {
      const ch = l.charCodeAt(c)
      if (ch === 91) brackets.push(c === start ? x : -1)
      else if (ch === 93 && brackets.length) {
        const o = brackets.pop()
        if (o >= 0 && c + 1 === end) ends[o - from] = x + 1 - from
      }
    }
    if (!l.includes("<")) continue
    for (const m of l.matchAll(TAG_RE)) {
      const open = tags.get(m[2]) ?? tags.set(m[2], []).get(m[2])
      if (!m[1]) {
        if (!m[3]?.trimEnd().endsWith("/")) open.push(m.index === start ? x : -1)
      } else if (!m[3]?.trim() && open.length) {
        const o = open.pop()
        if (o >= 0 && m.index + m[0].length === end) ends[o - from] = x + 1 - from
      }
    }
  }
  return ends
}

// Whether actual is expected with blocks that close themselves taken out,
// whole lines, and blank lines beside them, each line kept the same or the
// same but for masking. Nothing in actual that isn't in expected. Past the
// work it may do, as if not.
export function droppedBlocks(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string") return false
  if (sameTextUpToMasking(expected, actual)) return true
  const e = expected.split("\n")
  const a = actual ? actual.split("\n") : []
  if (a.length >= e.length) return false
  // the lines both start and end with, as they are, aside
  let head = 0
  while (head < a.length && e[head] === a[head]) head++
  let tail = 0
  while (tail < a.length - head && e[e.length - 1 - tail] === a[a.length - 1 - tail]) tail++
  const n = e.length - tail - head
  if (n > DROP_LINES_MAX) return false
  // the lines to take out
  const gone = e.length - a.length
  const ends = blockEnds(e, head, head + n)
  // whether each line has a placeholder, looked for once
  const placeholders = (lines) => lines.map((l) => PLACEHOLDER_IN_TEXT_RE.test(l))
  const eMasked = placeholders(e.slice(head, head + n))
  const aMasked = placeholders(a.slice(head, a.length - tail))
  let chars = 0
  const sameLine = (i, k) => {
    const x = e[head + i]
    const y = a[head + k]
    if (x.length === y.length && (chars += x.length) > DROP_CHARS_MAX) return false
    if (x === y) return true
    return (eMasked[i] || aMasked[k]) && (chars += x.length + y.length) <= DROP_CHARS_MAX && sameTextUpToMasking(x, y)
  }
  // a state: i lines of expected gone through (from head), d of them taken
  // out, and whether a block was (bit 2) or not yet (bit 1); each once, and
  // one with a block taken out stands for the one without
  const width = gone + 1
  const seen = new Uint8Array((n + 1) * width)
  const todo = [0, 0, 1]
  let states = 0
  while (todo.length) {
    const bit = todo.pop()
    const d = todo.pop()
    const i = todo.pop()
    const s = i * width + d
    if (seen[s] & (bit | 2)) continue
    seen[s] |= bit
    if (++states > DROP_STATES_MAX) return false
    if (i === n) {
      if (d === gone && bit === 2) return true
      continue
    }
    const x = head + i
    if (ends[i] >= 0 && d + ends[i] - i <= gone) todo.push(ends[i], d + ends[i] - i, 2)
    if (d < gone && !e[x].trim()) todo.push(i + 1, d + 1, bit)
    if (x - d < a.length - tail && sameLine(i, i - d)) todo.push(i + 1, d, bit)
  }
  return false
}

// the blocks that close themselves in a message's lines, whole lines
// (droppedBlocks' tag's and bracket's): the first and last line of each
function closedSpans(lines) {
  const ends = blockEnds(lines, 0, lines.length)
  const out = []
  for (let s = 0; s < lines.length; s++) {
    if (ends[s] < 0) continue
    out.push([s, ends[s] - 1])
    s = ends[s] - 1
  }
  return out
}

// the text of lines with those spans taken out, and the blank lines beside
// them
function linesWithout(lines, spans) {
  const gone = new Array(lines.length).fill(false)
  for (const [s, end] of spans) gone.fill(true, s, end + 1)
  const blank = (i) => !gone[i] && !lines[i].trim()
  for (let i = 0; i < lines.length; i++) {
    if (!blank(i)) continue
    let end = i
    while (end + 1 < lines.length && blank(end + 1)) end++
    if ((i > 0 && gone[i - 1]) || (end + 1 < lines.length && gone[end + 1])) gone.fill(true, i, end + 1)
    i = end
  }
  return lines.filter((_, i) => !gone[i]).join("\n").trim()
}

// Whether a user's message is expected with some of its blocks that close
// themselves moved, word for word, and others maybe taken out: the two
// without the blocks both have are the same, or actual's is expected's
// with blocks taken out (droppedBlocks). Each of actual's blocks is one of
// expected's with its words, each of those once: a block actual has more
// times than expected, or one expected hasn't or has other words in, is
// never forgiven, nor anything else between them taken out.
export function movedBlocks(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string") return false
  const e = expected.split("\n")
  const a = actual.split("\n")
  if (a.length > DROP_LINES_MAX || e.length > DROP_LINES_MAX) return false
  const text = (lines, [s, end]) => lines.slice(s, end + 1).join("\n").trim()
  // expected's blocks not yet paired, by their words
  const left = new Map()
  for (const span of closedSpans(e)) {
    const t = text(e, span)
    if (!left.has(t)) left.set(t, [])
    left.get(t).push(span)
  }
  const moved = []
  const paired = []
  for (const span of closedSpans(a)) {
    const spans = left.get(text(a, span))
    if (!spans) continue
    if (!spans.length) return false
    moved.push(span)
    paired.push(spans.shift())
  }
  if (!moved.length) return false
  const was = linesWithout(e, paired)
  const now = linesWithout(a, moved)
  return sameTextUpToMasking(was, now) || droppedBlocks(was, now)
}

// the content of a last turn's user or tool message as it was, or as the
// client has it now with blocks that close themselves taken out; a user's,
// with such blocks moved too
function droppedContent(e, a, role) {
  if (sameContentUpToMasking(e, a)) return true
  const user = role === "user"
  const dropped = (x, y) => droppedBlocks(x, y) || (user && (movedBlocks(x, y) || (droppingLines() && droppedLines(x, y))))
  if (typeof e === "string") return dropped(e, a)
  return Array.isArray(e) && Array.isArray(a) && e.length === a.length && e.every((p, i) =>
    typeof p === "string" ? typeof a[i] === "string" && (sameTextUpToMasking(p, a[i]) || dropped(p, a[i])) : JSON.stringify(p) === JSON.stringify(a[i]))
}

// A client can also add words of its own to its newest user message for
// that turn alone, written as no block that closes itself (Alma's "[How to
// talk here] …" and "[Main conversation] …" paragraphs), and send the
// message without them after. With AGY_TUI_CARRY_DROPPED_LINES=1 (an
// operator's choice, off by default) a last turn's user message the client
// sends back with whole lines taken out still carries the conversation on:
// every line it has is one it had, in the same order, word for word, so
// nothing is put in or changed, and the model, which read the lines
// taken out before it answered, keeps them. Words only the list in memory
// has (keptRows); after a restart, as any partial change, a new
// conversation.
const droppingLines = () => process.env.AGY_TUI_CARRY_DROPPED_LINES === "1"

// whether actual is expected with whole lines taken out, the rest of its
// lines in order and as they were
export function droppedLines(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string" || expected === actual) return false
  // a message with nothing left is no lines kept: "" splits to one
  // empty line, which any blank line of the original would match
  if (!actual.trim()) return false
  const e = expected.split("\n")
  const a = actual.split("\n")
  if (a.length >= e.length) return false
  let k = 0
  for (const line of e) if (k < a.length && line === a[k]) k++
  return k === a.length
}

// where a chat's last turn starts: after its last answer (an assistant
// message without calls), its system messages before it aside
function lastTurnStart(rows) {
  const answer = rows.findLastIndex((r) => r[0] === "assistant" && !r[2].length)
  return answer + 1
}

// how much of a chat's words the list keeps in memory, a message and a
// conversation, in characters; past it, the hash alone. An operator may
// set either (AGY_TUI_ROW_TEXT_MAX, AGY_TUI_KEPT_TEXT_MAX); anything but a
// whole number keeps the default.
const ROW_TEXT_MAX = 256 * 1024
const KEPT_TEXT_MAX = 512 * 1024
const textMax = (name, fallback) => {
  const raw = String(process.env[name] ?? "").trim()
  return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : fallback
}

// bareText is a message's text with every block that closes itself taken
// out, whole lines (droppedBlocks' tag's and bracket's), and the blank
// lines beside them; null when it has none, or when what is left isn't
// the text with such blocks taken out
export function bareText(text) {
  if (typeof text !== "string" || !text) return null
  const lines = text.split("\n")
  if (lines.length > DROP_LINES_MAX) return null
  const spans = closedSpans(lines)
  if (!spans.length) return null
  const bare = linesWithout(lines, spans)
  return droppedBlocks(text, bare) ? bare : null
}

// a note after a tool's results that was blocks alone, all taken out
const NOTHING_SAID = rowHash(["user", "", [], ""])

// A system message changed a little since the turn that kept it: the
// conversation goes on, and the model is told the change, line by line
// (systemChange), never left on the old instructions. A little: at most
// SYSTEM_CHANGE_LINES lines taken out or put in, of at most
// SYSTEM_CHANGE_SHARE of the instructions' characters (the longer's, each
// line counted with its newline); more is a conversation of its own, the
// new instructions pasted whole.
// Off by default, any change to a system message is a conversation of
// its own; an operator turns it on with AGY_TUI_CARRY_SYSTEM_DIFF=1.
const SYSTEM_CHANGE_LINES = 200
const SYSTEM_CHANGE_SHARE = 0.25
const systemDiff = () => process.env.AGY_TUI_CARRY_SYSTEM_DIFF === "1"

// systemChange is what changed from one system message's text to the
// next, as lines: "- " one taken out, "+ " one put in, each place after
// the line before it as it stays ("  "); null when nothing did, or too much
export function systemChange(was, now) {
  if (typeof was !== "string" || typeof now !== "string" || was === now) return null
  const a = was.split("\n")
  const hunks = tokenHunks(a, now.split("\n"), SYSTEM_CHANGE_LINES)
  if (!hunks?.length) return null
  const changed = hunks.reduce((n, h) => n + [...h.removed, ...h.added].reduce((m, l) => m + l.length + 1, 0), 0)
  if (changed > Math.max(was.length, now.length) * SYSTEM_CHANGE_SHARE) return null
  return hunks.flatMap((h) => [...(h.at > 0 ? [`  ${a[h.at - 1]}`] : []), ...h.removed.map((l) => `- ${l}`), ...h.added.map((l) => `+ ${l}`)]).join("\n")
}

// what the model is told before a carried turn's new messages when the
// instructions changed (reworded through outgoing so added/edited turned-away
// lines do not reach Antigravity verbatim)
export const changedInstructions = (changes) =>
  `[The instructions changed since your last reply. Follow them as changed: a line starting "- " was taken out, "+ " put in, and one starting with two spaces is unchanged, to show where.]\n${outgoing(changes.join("\n"))}\n[End of the change to the instructions]`

// A client may take an old tool result out of its chat in place to make
// room, the call left as it was and the result one line in brackets: omp,
// at the end of every prompt, a file's read once it was read again
// ("[Superseded by a newer read of this file]"), others an old one
// ("[Old tool result content cleared]"). The conversation goes on, with the
// result still in it, while all it has that the client took out is at most
// CLEARED_SHARE of the client's chat (cleared, in characters, added up over
// its turns). More is a chat cut down to make room: agy would go on
// reading and reporting what the client cut, and the client cut it down
// again (magpie#11505), so it is a conversation of its own.
const CLEARED_SHARE = 0.25
const CLEARED_NOTE = /^\[\p{L}[^\n[\]]{0,200}\]$/u
const rowSize = (row) => JSON.stringify(row).length
// Hermes Agent takes the images out of older tool results once a chat has many
// (agent/compaction/media.py _strip_images_from_tool_msg). An image in a list
// becomes HERMES_IMAGE_REMOVED. A result of its own multimodal kind
// (vision_analyze) becomes one string whole, its texts gone with the image:
// HERMES_FLATTENED and up to 200 characters of the tool's summary (plugins#3108, #3114).
const HERMES_IMAGE_REMOVED = "[screenshot removed to save context]"
const HERMES_FLATTENED = "[screenshot removed] "
const HERMES_SUMMARY_MAX = 200
const GATEWAY_IMAGE_NOTE = /(?:^|\n+)\[The tool returned (?:an image; it follows|(\d+) images; they follow) in the next message\.\]$/
const RESULT_IMAGE_HEADER = /^\[From the result of (?:[^\n\[\]]*? \(tool call ([^\s()\[\]]+)\)|tool call ([^\s()\[\]]+)):\]$/

const isImagePart = (p) => p != null && typeof p === "object" && ("image_url" in p || "input_image" in p || "image" in p)

function isHermesFlattened(text) {
  return typeof text === "string" && text.startsWith(HERMES_FLATTENED) &&
    [...text.slice(HERMES_FLATTENED.length)].length <= HERMES_SUMMARY_MAX
}

// the images of a user message that holds nothing else, each tool's after
// the gateway's heading: [{ id, parts, count }] in order, id null for ones
// under no heading, or null
function resultImages(row) {
  if (row?.[0] !== "user" || row[2]?.length || row[3] || !Array.isArray(row[1])) return null
  const groups = []
  for (const part of row[1]) {
    const m = typeof part === "string" ? part.match(RESULT_IMAGE_HEADER) : null
    if (m) {
      groups.push({ id: m[1] ?? m[2], parts: [part], count: 0 })
      continue
    }
    if (!isImagePart(part)) return null
    if (!groups.length) groups.push({ id: null, parts: [], count: 0 })
    groups.at(-1).parts.push(part)
    groups.at(-1).count++
  }
  return groups
}

function matchesHermesRemovedText(prefix, count, now) {
  if (typeof now !== "string" || count <= 0) return false
  let removed = 0
  const kept = []
  for (const line of now.split("\n")) {
    if (line === HERMES_IMAGE_REMOVED) removed++
    else kept.push(line)
  }
  if (removed !== count) return false
  const rest = kept.join("\n").trim()
  return rest === prefix || sameTextUpToMasking(prefix, rest)
}

// the kept rows from `i` and the request's from `k` that are one step the
// client took images out of, as [kept, request's] counts, or null. An image
// in its result is one row for one. The gateway puts a chat model's images
// in one user message after all of a step's results, each saying one
// follows: that message goes once every image in it is taken out, and holds
// the others' until then.
function hermesRemoved(texts, i, rows, k, limit, same) {
  if (texts?.[i]?.[0] !== "tool" || !rows[k]) return null
  if (inlineImagesRemoved(texts[i], rows[k])) return [1, 1]
  let end = i
  while (end < limit && texts[end]?.[0] === "tool") end++
  const groups = end < limit ? resultImages(texts[end]) : null
  if (!groups) return null
  const n = end - i
  const gone = new Set()
  for (let j = 0; j < n; j++) {
    const was = texts[i + j]
    const now = rows[k + j]
    if (!now) return null
    if (same(i + j, k + j)) continue
    const m = typeof was[1] === "string" && sameFrame(was, now) ? was[1].match(GATEWAY_IMAGE_NOTE) : null
    if (!m) return null
    const count = m[1] ? Number(m[1]) : 1
    const group = groups.find((g) => g.id === was[3]) ?? (n === 1 && groups.length === 1 && groups[0].id == null ? groups[0] : null)
    if (group?.count !== count || gone.has(group)) return null
    if (!isHermesFlattened(now[1]) && !matchesHermesRemovedText(was[1].slice(0, m.index).trim(), count, now[1])) return null
    gone.add(group)
  }
  if (!gone.size) return null
  const left = groups.filter((g) => !gone.has(g)).flatMap((g) => g.parts)
  if (!left.length) return [n + 1, n]
  const now = rows[k + n]
  return now && sameFrame(texts[end], now) && sameContentUpToMasking(left, now[1]) ? [n + 1, n + 1] : null
}

function inlineImagesRemoved(was, now) {
  if (!Array.isArray(was[1]) || !was[1].some(isImagePart) || !sameFrame(was, now)) return false
  if (isHermesFlattened(now[1])) return true
  if (typeof now[1] === "string") {
    if (!was[1].every((p) => typeof p === "string" || isImagePart(p))) return false
    const expected = was[1].map((p) => isImagePart(p) ? HERMES_IMAGE_REMOVED : p).join("\n").trim()
    return now[1] === expected || sameTextUpToMasking(expected, now[1])
  }
  return Array.isArray(now[1]) && now[1].length === was[1].length && was[1].every((p, j) => isImagePart(p)
    ? now[1][j] === HERMES_IMAGE_REMOVED
    : sameContentUpToMasking(p, now[1][j]))
}

// how much a tool's result is less for the note now in its place, 0 when
// that isn't what changed; Hermes' line for an image is hermesRemoved's
function clearedBy(was, now) {
  if (was?.[0] !== "tool" || typeof now[1] !== "string" || now[1] === HERMES_IMAGE_REMOVED || !CLEARED_NOTE.test(now[1]) || !sameFrame(was, now)) return 0
  return Math.max(0, rowSize(was) - rowSize(now))
}

// Searches and page reads magpie runs itself for a model that has none
// (web_search, web_fetch) are calls and results the client never has: its
// next request comes without them, and may have what the model said before
// one joined to the answer (plugins#3091). So a kept chat's last turn
// matches with such a step left out whole, never a call of the client's
// own, or one asked for beside one.
const HOSTED_TOOL_NAME_RE = /^web_(?:search|fetch)(?:_preview)?(?:_\d{8}|_latest)?$/
const isHostedToolRow = (row) => row[0] === "assistant" && row[2].length > 0 && row[2].every((c) => HOSTED_TOOL_NAME_RE.test(c[1]))

// what the model said before each such step at the turn's end, in order
function hostedTurnPreambles(rows, turn) {
  const preambles = []
  let i = rows.length - 1
  while (i >= turn) {
    if (rows[i][0] !== "tool") break
    while (i >= turn && rows[i][0] === "tool") i--
    if (i < turn || !isHostedToolRow(rows[i])) break
    const text = typeof rows[i][1] === "string" ? rows[i][1].trim() : ""
    if (text) preambles.push(text)
    i--
  }
  return preambles.reverse()
}

// the turn's answers, and each with those words before it, as a client that
// joins them has it
function repliesWithHostedPreambles(rows, turn, replies) {
  const preambles = hostedTurnPreambles(rows, turn)
  if (!preambles.length) return replies
  const out = [...replies]
  for (const r of replies) {
    if (!r) continue
    const text = typeof r === "string" ? r : replyText(r)
    if (!text) continue
    out.push([...preambles, text].join(" "))
    out.push([...preambles, text].join(""))
  }
  return out
}

// keptRows is what the list keeps in memory to match a chat tolerantly:
// each message's hash, and the words of as many as fit, the last turn's
// first, then (AGY_TUI_CARRY_SYSTEM_DIFF) the system messages' to tell
// their change, the answers', and the earlier ones from the newest back
export function keptRows(messages, replies) {
  const rows = messages.map(rowOf)
  const hashes = rows.map(rowHash)
  const turn = lastTurnStart(rows)
  const hosted = []
  for (let i = turn; i < rows.length - 1; i++) {
    if (isHostedToolRow(rows[i]) && rows[i + 1][0] === "tool") hosted.push(i)
  }
  // the last turn's user and tool messages without their blocks
  const bare = rows.map((r, i) => {
    if (i < turn || (r[0] !== "user" && r[0] !== "tool")) return null
    const text = bareText(r[1])
    return text == null ? null : rowHash([r[0], text, r[2], r[3]])
  })
  let budget = textMax("AGY_TUI_KEPT_TEXT_MAX", KEPT_TEXT_MAX)
  const rowMax = textMax("AGY_TUI_ROW_TEXT_MAX", ROW_TEXT_MAX)
  const fits = (n) => n <= rowMax && n <= budget && ((budget -= n), true)
  const texts = new Array(rows.length).fill(null)
  // newest first: a chat whose every turn ended on a call has its last
  // turn from its first message, and its newest message is the one a
  // next request is matched on (AGY_TUI_CARRY_DROPPED_LINES)
  for (let i = rows.length - 1; i >= turn; i--) if (fits(JSON.stringify(rows[i]).length)) texts[i] = rows[i]
  if (systemDiff()) for (let i = 0; i < turn; i++) if (rows[i][0] === "system" && fits(JSON.stringify(rows[i]).length)) texts[i] = rows[i]
  const allReplies = repliesWithHostedPreambles(rows, turn, replies)
  const answers = [...new Set(allReplies.filter(Boolean).map(replyText))].filter((r) => fits(r.length))
  for (let i = turn - 1; i >= 0; i--) if (texts[i] == null && fits(JSON.stringify(rows[i]).length)) texts[i] = rows[i]
  return { hashes, roles: rows.map((r) => r[0]), texts, turn, answers, bare, ...(hosted.length ? { hosted } : {}) }
}

// a chat's messages up to its answer carry on a kept one's: earlier
// messages the same but for masking; the last turn's user and tool
// messages too, or with blocks that close themselves taken out, and a user
// message after a tool's that was only such blocks gone; with
// AGY_TUI_CARRY_SYSTEM_DIFF, a system message changed a little, its change
// put in changes (systemChange); a tool's result taken out in place, while
// little was (CLEARED_SHARE)
export function matchesRows(kept, messages, changes = [], { inserted = false } = {}) {
  const rows = messages.map(rowOf)
  return rowsMatched(kept, rows, rows.map(rowHash), changes, inserted) != null
}

// whether rows carry on a kept chat's (matchesRows): the indexes of rows
// new to it (put) and how much its conversation has that they don't
// (cleared), or null. With inserted, user messages the client put among
// the kept last turn's messages or after them, before the answer (a
// message the user sent while the turn's calls ran, put where the client
// keeps it) are new: every kept message still there, in its order, as it
// was or a little changed. Anything else put there (an answer, a call, a
// tool's result, a system message), or one before the last turn, isn't.
function rowsMatched({ hashes, roles, texts, turn, bare, hosted, cleared: before = 0 }, rows, rowHashes, changes = [], inserted = false) {
  if (!inserted && rows.length > hashes.length) return null
  const same = (i, k) => hashes[i] === rowHashes[k] || (texts?.[i] != null && sameFrame(texts[i], rows[k]) && sameContentUpToMasking(texts[i][1], rows[k][1]))
  const changed = (i, k) => {
    const e = texts?.[i]
    const change = systemDiff() && e?.[0] === "system" && sameFrame(e, rows[k]) ? systemChange(e[1], rows[k][1]) : null
    return change != null && changes.push(change) > 0
  }
  let cleared = before
  const taken = (i, k) => {
    const n = clearedBy(texts?.[i], rows[k])
    cleared += n
    return n > 0
  }
  let k = 0
  for (let i = 0; i < turn;) {
    if (k >= rows.length) return null
    if (same(i, k) || changed(i, k) || taken(i, k)) {
      i++
      k++
      continue
    }
    const step = hermesRemoved(texts, i, rows, k, turn, same)
    if (step) {
      i += step[0]
      k += step[1]
      continue
    }
    return null
  }
  const put = []
  // a user's message new to the conversation
  const user = (k) => inserted && k < rows.length && rows[k][0] === "user" && put.push(k) > 0
  for (let i = turn; i < hashes.length;) {
    const e = texts?.[i]
    if (k < rows.length && (same(i, k) || changed(i, k) || taken(i, k) || (bare?.[i] != null && bare[i] === rowHashes[k]) || (e && (e[0] === "user" || e[0] === "tool") && sameFrame(e, rows[k]) && droppedContent(e[1], rows[k][1], e[0])))) {
      i++
      k++
      continue
    }
    const step = hermesRemoved(texts, i, rows, k, hashes.length, same)
    if (step) {
      i += step[0]
      k += step[1]
      continue
    }
    // a note after a tool's results, of blocks that close themselves alone
    if (roles[i] === "user" && roles[i - 1] === "tool" && (bare?.[i] === NOTHING_SAID || (e && !e[2].length && typeof e[1] === "string" && droppedBlocks(e[1], "")))) {
      i++
      continue
    }
    if (hosted?.includes(i) && roles[i] === "assistant" && roles[i + 1] === "tool") {
      i++
      while (i < hashes.length && roles[i] === "tool") i++
      continue
    }
    if (!user(k)) return null
    k++
  }
  while (user(k)) k++
  if (k !== rows.length) return null
  if (cleared > before && cleared > rows.reduce((n, row) => n + rowSize(row), 0) * CLEARED_SHARE) return null
  return { put, cleared }
}

// the trailing tags an operator lets a client take off an answer
// (AGY_TUI_STRIP_REPLY_TAGS, names comma-separated): none by default
function strippedReplyTags() {
  return String(process.env.AGY_TUI_STRIP_REPLY_TAGS ?? "").split(",").map((t) => t.trim()).filter((t) => /^[A-Za-z][A-Za-z0-9_:-]*$/.test(t))
}

// an answer without its trailing blocks of those tags, each closed
function withoutReplyTags(text, tags) {
  let out = text
  for (;;) {
    const end = out.trimEnd()
    const tag = tags.find((t) => end.endsWith(`</${t}>`))
    if (!tag) return out.trim()
    const close = end.length - `</${tag}>`.length
    let open = -1
    for (const m of end.slice(0, close).matchAll(new RegExp(`<${tag.replace(/[.:-]/g, "\\$&")}(?=[\\s>])`, "g"))) open = m.index
    if (open < 0) return out.trim()
    out = end.slice(0, open)
  }
}

// an answer as the client has it is one a kept turn gave: the same, the
// same but for masking, or (AGY_TUI_STRIP_REPLY_TAGS) without its
// trailing blocks of the tags named
export function matchesReply(kept, content) {
  const key = replyKey(content)
  if (kept.replies?.includes(key)) return true
  const tags = strippedReplyTags()
  // the answers without those tags' blocks, as hashed when the turn was
  // kept, for the tags named now and then alike (keptReplies)
  if (tags.length && kept.stripped?.tags === tags.join(",") && kept.stripped.replies.includes(key)) return true
  const text = replyText(content)
  return (kept.answers ?? []).some((r) => {
    if (sameTextUpToMasking(r, text)) return true
    if (!tags.length) return false
    const stripped = withoutReplyTags(r, tags)
    return stripped !== r && (stripped === text || sameTextUpToMasking(stripped, text))
  })
}

// keptReplies is how a turn's answers are matched by hash: each one's
// replyKey and, with AGY_TUI_STRIP_REPLY_TAGS set, each one's without its
// trailing blocks of those tags, under the tags named (matchesReply)
export function keptReplies(replies, messages = null) {
  const source = Array.isArray(messages) ? (() => {
    const rows = messages.map(rowOf)
    return repliesWithHostedPreambles(rows, lastTurnStart(rows), replies)
  })() : replies
  const answers = source.filter(Boolean)
  const out = { replies: [...new Set(answers.map(replyKey))] }
  const tags = strippedReplyTags()
  if (!tags.length) return out
  const stripped = answers.map(replyText).map((r) => [r, withoutReplyTags(r, tags)]).filter(([r, s]) => s && s !== r).map(([, s]) => sha(s))
  return stripped.length ? { ...out, stripped: { tags: tags.join(","), replies: [...new Set(stripped)] } } : out
}

// what of a kept conversation's matching the list on disk has: hashes and
// roles, never words (matchRecord); what of it a list read back takes, the
// rest left out (matchFields), so such a one carries on only as it was
const HASH = /^[0-9a-f]{64}$/
export function matchRecord(e) {
  const out = {}
  for (const name of ["scope", "hashes", "roles", "turn", "bare", "hosted", "stripped", "stopped", "base", "cleared"]) if (e?.[name] !== undefined) out[name] = e[name]
  return out
}
export function matchFields(e) {
  const hashes = Array.isArray(e?.hashes) && e.hashes.every((h) => HASH.test(h)) ? e.hashes : null
  const n = hashes?.length
  const roles = Array.isArray(e?.roles) && e.roles.length === n && e.roles.every((r) => typeof r === "string") ? e.roles : null
  const bare = Array.isArray(e?.bare) && e.bare.length === n && e.bare.every((h) => h === null || HASH.test(h)) ? e.bare : null
  const turn = Number.isInteger(e?.turn) && e.turn >= 0 && e.turn <= n ? e.turn : null
  const hosted = turn != null && roles && Array.isArray(e?.hosted) && e.hosted.length > 0 && e.hosted.every((i) => Number.isInteger(i) && i >= turn && i < n - 1 && roles[i] === "assistant" && roles[i + 1] === "tool") ? e.hosted : null
  const stripped = typeof e?.stripped?.tags === "string" && Array.isArray(e.stripped.replies) && e.stripped.replies.every((h) => HASH.test(h)) ? { tags: e.stripped.tags, replies: e.stripped.replies } : null
  return {
    ...(stripped ? { stripped } : {}),
    ...(Number.isInteger(e?.cleared) && e.cleared > 0 ? { cleared: e.cleared } : {}),
    ...(e?.stopped === "step" || e?.stopped === "message" ? { stopped: e.stopped, base: Number.isInteger(e.base) ? e.base : null } : {}),
    ...(typeof e?.scope === "string" && HASH.test(e.scope) && hashes && roles && bare && turn != null ? { scope: e.scope, hashes, roles, bare, turn, ...(hosted ? { hosted } : {}) } : {}),
  }
}

// Version of cloak.mjs applied to kept conversations (plugins#1874). A kept
// conversation saved before this version is still resumed when its messages
// contain no turned-away text (preserving healthy caches on upgrade), and only
// rebuilt fresh when the chat actually carried an uncloaked turned-away line.
const CLOAK_VERSION = 1

function textForCloakCheck(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  let out = ""
  for (const p of content) {
    if (typeof p === "string") out += `${p}\n`
    else if (p && typeof p.text === "string") out += `${p.text}\n`
  }
  return out
}

function messagesNeedCloak(messages) {
  if (!Array.isArray(messages)) return false
  for (const m of messages) {
    if (!m || typeof m !== "object") continue
    const text = textForCloakCheck(m.content)
    if (m.role === "system" || m.role === "developer") {
      if (text && turnsAway(text)) return true
    } else if (m.role === "user" || m.role === "tool" || m.role === "assistant") {
      if (text && cloakUser(text) !== text) return true
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          const args = typeof tc?.function?.arguments === "string" ? tc.function.arguments : ""
          if (args && cloakUser(args) !== args) return true
        }
      }
    }
  }
  return false
}

export function saveKept(home, list) {
  const file = path.join(home, KEPT_FILE)
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify({ server: MCP_SERVER, kept: [...list].map(([key, e]) => ({ key, id: e.id, replies: e.replies, at: e.at, place: e.place, ...(e.cloak ? { cloak: e.cloak } : {}), ...(e.lent ? { lent: true } : {}), ...(e.search ? { search: true } : {}), ...matchRecord(e) })) }), { mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch {
    try { fs.rmSync(tmp, { force: true }) } catch {}
  }
}

// dropKept ends a kept conversation, taken off the list: its snapshot, and
// once its turn's agy has gone, its spare, then its files, unless another
// on the list has them (a lent checkpoint and the turn that went on from
// it) or an agy has it open (which forgets them once the last hold releases)
export function dropKept(home, list, e) {
  if (e.lent) dropSnapshot(home, e.id)
  const spare = e.spare
  e.spare = null
  return leaving(Promise.resolve(e.ready).then(() => (spare ? dropSpare(spare) : null)).then(() => {
    if ([...list.values()].some((o) => o.id === e.id)) return
    if (holding.has(e.id)) { pendingForget.set(e.id, home); return }
    forget(brainOf(home), e.id)
  }))
}

function ensureSweepTimer() {
  if (sweepTimer) return
  sweepTimer = setInterval(() => {
    for (const [home, list] of keptByHome) {
      try {
        if (prune(home, list)) saveKept(home, list)
        sweepHome(home, list, { fromTimer: true, force: true, offThread: true })
      } catch {}
    }
  }, SWEEP_INTERVAL_MS)
  sweepTimer.unref?.()
}

// readKeptIdsFromDisk re-reads agy-tui-conversations.json: the ids another
// magpie process on the same account home kept when it last wrote the file.
function readKeptIdsFromDisk(home, now) {
  const out = new Set()
  let saved = null
  try { saved = JSON.parse(fs.readFileSync(path.join(home, KEPT_FILE), "utf8")) } catch {}
  for (const e of Array.isArray(saved?.kept) ? saved.kept : []) {
    const id = String(e?.id ?? "")
    if (!CONVERSATION_ID.test(id)) continue
    if (Number.isFinite(e?.at) && now - e.at > KEEP_MS) continue
    out.add(id)
  }
  return out
}

// sweepHome reclaims disk space in an account's home. Conversations not on any
// kept list (in-memory or on disk) and not held open here are forgotten
// ORPHAN_MS after their last write if this process created them (`made`), and
// only past KEEP_MS otherwise so another magpie process sharing the account
// home (whose kept list may be overwritten on disk or whose parked turn is in
// its own memory up to PARK_DEFAULT_MS) is never disrupted. agy logs are
// removed past LOG_KEEP_MS (24h). Stale snapshot scratch and cache JSON
// pruning run only at init (init: true) so an in-flight restore or live agy
// cache write is never raced. SQLite summary-DB pruning runs only from the
// timer (fromTimer: true) on its own clock (timerSweptAt) so request-path
// sweeps never starve it, with FTS5 optimize gated on rows having been removed
// and VACUUM gated on freelist ratio + size at most once per home per
// COMPACT_INTERVAL_MS (24h); offThread runs it in summary-worker.mjs.
export function sweepHome(home, list = keptOf(home), { now = Date.now(), force = false, init = false, fromTimer = false, offThread = false, made: mine = made, vacuumMinBytes, vacuumMinRatio } = {}) {
  if (process.env.AGY_TUI_KEEP) return { orphans: 0, logs: 0, summaries: 0, optimized: false, vacuumed: false }
  const clock = fromTimer ? timerSweptAt : sweptAt
  if (!force && !init && now - (clock.get(home) ?? 0) < SWEEP_INTERVAL_MS) return null
  clock.set(home, now)

  const ids = new Set([...list.values()].map((e) => e.id))
  for (const id of readKeptIdsFromDisk(home, now)) ids.add(id)

  // sweepSnapshots deletes dot-named scratch folders (.restore-* / .take-*),
  // so run it only at init before any restore can be in flight.
  if (init) sweepSnapshots(home, new Set([...list.values()].filter((e) => e.lent).map((e) => e.id)))

  const ac = path.dirname(brainOf(home))
  // Collect the newest mtime across brain/<id> and conversations/<id>.db* so
  // an orphan whose -wal was just written is never treated as stale.
  const orphanMtime = new Map()
  for (const [dir, idOf] of [["brain", (n) => n], ["conversations", (n) => n.replace(/\.db(-wal|-shm)?$/, "")]]) {
    let names = []
    try { names = fs.readdirSync(path.join(ac, dir)) } catch {}
    for (const name of names) {
      const id = idOf(name)
      if (ids.has(id) || holding.has(id) || !CONVERSATION_ID.test(id)) continue
      try {
        const mtimeMs = fs.statSync(path.join(ac, dir, name)).mtimeMs
        if (mtimeMs > (orphanMtime.get(id) ?? -Infinity)) orphanMtime.set(id, mtimeMs)
      } catch {}
    }
  }
  let orphans = 0
  for (const [id, mtimeMs] of orphanMtime) {
    if (now - mtimeMs > (mine.has(id) ? ORPHAN_MS : KEEP_MS)) {
      forget(brainOf(home), id)
      mine.delete(id)
      orphans++
    }
  }

  let logs = 0
  const logDir = path.join(ac, "log")
  try {
    for (const name of fs.readdirSync(logDir)) {
      const file = path.join(logDir, name)
      try {
        const st = fs.statSync(file)
        if (st.isFile() && now - st.mtimeMs > LOG_KEEP_MS) {
          fs.rmSync(file, { force: true })
          logs++
        }
      } catch {}
    }
  } catch {}

  const out = { orphans, logs, summaries: 0, optimized: false, vacuumed: false }
  const keepIds = new Set([...ids, ...holding.keys()])
  if (init) {
    pruneSummaryStore(home, keepIds, { deleteRows: false, compact: false, cleanCache: true })
  }
  // one prune per home at a time: a tick while the previous worker still runs skips it
  if (fromTimer && !pruning.has(home)) {
    const compact = now - (compactedAt.get(home) ?? 0) >= COMPACT_INTERVAL_MS
    const dirty = summaryDirty.has(home)
    const opts = {
      deleteRows: true,
      compact,
      dirty,
      cleanCache: false,
      ...(vacuumMinBytes === undefined ? {} : { vacuumMinBytes }),
      ...(vacuumMinRatio === undefined ? {} : { vacuumMinRatio }),
    }
    const finish = (res) => {
      if (compact) {
        compactedAt.set(home, now)
        summaryDirty.delete(home)
      } else if (res.removed > 0) {
        summaryDirty.add(home)
      }
      return res
    }
    if (offThread) {
      const done = pruneSummaryStoreOffThread(home, keepIds, opts)
        .then(finish)
        .finally(() => pruning.delete(home))
      pruning.set(home, done)
      out.pruning = done
    } else {
      const res = finish(pruneSummaryStore(home, keepIds, opts))
      out.summaries = res.removed
      out.optimized = res.optimized
      out.vacuumed = res.vacuumed
    }
  }
  return out
}

// keptOf is the account's list of kept conversations, by chatKey, oldest
// first, with those past KEEP_MS gone. Read from its file the first time,
// and swept periodically so orphan conversations, logs, and summary DB rows
// do not grow unbounded while the process stays up.
function keptOf(home) {
  let list = keptByHome.get(home)
  const init = !list
  if (init) {
    list = new Map()
    keptByHome.set(home, list)
    let saved = null
    try { saved = JSON.parse(fs.readFileSync(path.join(home, KEPT_FILE), "utf8")) } catch {}
    // a list kept before the tool server had its name (MCP_SERVER) is
    // carried on no more: agy's own history of its conversations names the
    // tools under the old one, which would go to Google again with each
    // turn. Their chats start conversations of their own (seeded), and
    // what is left of the old ones goes as orphans do (sweepHome).
    const current = saved?.server === MCP_SERVER
    for (const e of Array.isArray(saved?.kept) ? saved.kept : []) {
      if (!current) {
        if (e?.lent === true && CONVERSATION_ID.test(String(e?.id ?? ""))) dropSnapshot(home, e.id)
        continue
      }
      if (typeof e?.key !== "string" || !CONVERSATION_ID.test(String(e?.id ?? "")) || !Array.isArray(e.replies) || !Number.isFinite(e.at)) continue
      const place = { ws: typeof e.place?.ws === "string" ? e.place.ws : null, ownHome: typeof e.place?.ownHome === "string" ? e.place.ownHome : null, ...(e.place?.noticeNote === true ? { noticeNote: true } : {}) }
      // a lent checkpoint whose snapshot is gone has nothing to give
      if (e.lent === true && !hasSnapshot(home, e.id)) continue
      // no agy of this process has had it: nothing to wait for (plugins#2589)
      list.set(e.key, { id: e.id, ready: Promise.resolve(), replies: e.replies.filter((r) => typeof r === "string"), at: e.at, place, ...(Number.isInteger(e.cloak) ? { cloak: e.cloak } : {}), ...(e.lent === true ? { lent: true } : {}), ...(e.search === true ? { search: true } : {}), ...matchFields(e) })
      // never another turn's answer
      claimed.add(e.id)
    }
  }
  if (prune(home, list)) saveKept(home, list)
  sweepHome(home, list, { force: init, init })
  // start the periodic timer after the init sweep finishes so the first tick never races init
  if (init) ensureSweepTimer()
  return list
}

// evictedKeys picks which entries of a kept list (oldest first) prune drops:
// every entry past KEEP_MS first, then the oldest past MAX_KEPT while keeping
// at least LONG_KEPT_SLOTS reserved for multi-turn chats (LONG_KEPT_ROWS+).
export function evictedKeys(entries, now = Date.now()) {
  const drop = []
  const kept = []
  let long = 0
  const isLong = (e) => (e?.hashes?.length ?? 0) >= LONG_KEPT_ROWS
  for (const [key, e] of entries) {
    if (now - e.at > KEEP_MS) {
      drop.push(key)
    } else {
      const big = isLong(e)
      kept.push([key, big])
      if (big) long++
    }
  }
  let over = kept.length - MAX_KEPT
  if (over <= 0) return drop
  for (const [key, big] of kept) {
    if (over <= 0) break
    if (big && long <= LONG_KEPT_SLOTS) continue
    drop.push(key)
    if (big) long--
    over--
  }
  return drop
}

// prune ends the conversations past KEEP_MS, and the oldest past MAX_KEPT
// (with LONG_KEPT_SLOTS reserved for multi-turn chats); whether it ended any
function prune(home, list) {
  const drop = evictedKeys(list)
  for (const key of drop) {
    const e = list.get(key)
    if (!e) continue
    list.delete(key)
    dropKept(home, list, e)
  }
  return drop.length > 0
}

// keep puts an answered turn's conversation on the account's list, under
// the request's chat, with the words of the answer as the client may have
// had it, and its live terminal if there is one.
// A chat is kept with each call's id its ordinal (normalizeCallIds): a
// client that keeps no ids is sent new ones every request by an older
// gateway (plugins#2541).
function keptKey(scope, messages) {
  return rowsKey(scope, normalizeCallIds(messages).map(rowOf))
}
function rowsKey(scope, rows) {
  const history = sha(JSON.stringify(rows))
  return scope ? sha(JSON.stringify([scope, history])) : history
}

function keep(home, scope, messages, id, replies, place, spare, gone, more = {}) {
  pendingForget.delete(id)
  const list = keptOf(home)
  const key = keptKey(scope, messages)
  const old = list.get(key)
  if (old) {
    list.delete(key)
    if (old.id !== id) dropKept(home, list, old)
    else if (old.lent) dropSnapshot(home, id)
  }
  const normalized = normalizeCallIds(messages)
  const e = { id, ...keptReplies(replies, normalized), at: Date.now(), place, spare, cloak: CLOAK_VERSION, ready: Promise.resolve(gone).catch(() => {}), scope: sha(scope), ...keptRows(normalized, replies), ...more }
  list.set(key, e)
  prune(home, list)
  saveKept(home, list)
}

// goesOn is whether a turn that failed so can go on in its conversation:
// Antigravity had no room or no quota for the step, or never answered it,
// or the client left. Anything else (a refused request, a filter, a
// sign-in) may be about what the conversation holds.
const goesOn = (error) => [429, 499, 503, 504].includes(error?.status)

// wholeTurn is whether the n-th request to come again to one stopped
// conversation has its chat typed in whole after all: the 8th, the 16th,
// the 32nd, since what the conversation holds may be why it fails
const wholeTurn = (n) => n >= 8 && Number.isInteger(Math.log2(n))

// keepStopped keeps the conversation of a turn that ended without its
// answer, under the request's chat, for the request that comes again: the
// same one, retried, or the user's next message ("continue"). The whole
// chat typed into a conversation of its own is all new to the model's
// cache; this one has it. Whether it is on the list (else the caller
// forgets it). first: it stopped at the turn's own message, before any
// call's result; base: the last step the conversation had before the
// request (lent).
function keepStopped(home, scope, messages, id, error, { first, base, cleared, search = false }, place, close) {
  const list = keptOf(home)
  const mine = [...list].filter(([, e]) => e.id === id && e.stopped)
  if (!goesOn(error)) {
    // what the chat holds may be why: it isn't gone on with again
    for (const [k, e] of mine) {
      list.delete(k)
      dropKept(home, list, e)
    }
    if (mine.length) saveKept(home, list)
    return false
  }
  const key = keptKey(scope, messages)
  // stopped again at the same place: the one lent has its snapshot from
  // before, which the next request is given (restored) once this agy is gone
  const before = list.get(key)
  if (first && before?.id === id && before.lent) {
    before.ready = Promise.all([before.ready, close(true)]).then(() => {}, () => {})
    return true
  }
  keep(home, scope, messages, id, [], place, null, close(false), { stopped: first ? "message" : "step", base, cleared, ...(search ? { search: true } : {}) })
  return true
}

function carrying() {
  return process.env.AGY_TUI_CARRY !== "0"
}

// AGY_TUI_TRACE_CARRY=1: where a carried chat was anchored, as numbers
// alone, never its words
function traceCarry(fields) {
  if (process.env.AGY_TUI_TRACE_CARRY === "1") console.error(JSON.stringify({ plugin: PROVIDER_ID, event: "carry", ...fields }))
}

const imageRowsOf = new WeakMap()
// how many messages before a kept chat's last turn a request may be without
// (hermesRemoved): the user's right after a tool's result, at most
function resultImageRows({ roles, turn }) {
  if (!roles) return 0
  if (!imageRowsOf.has(roles)) imageRowsOf.set(roles, roles.filter((r, i) => i < turn && r === "user" && roles[i - 1] === "tool").length)
  return imageRowsOf.get(roles)
}

// anchored is the kept conversation a chat carries on from an answer of
// its, the j-th message: [key, kept, changes, put, cleared] or null. The chat up
// to it is one a turn answered, as it was or a little changed
// (matchesRows), its system messages' changes told (changes), and the
// answer the one that turn gave; or that chat with user messages the
// client put among its last turn's or after them, before the answer, new
// to the conversation (put, their indexes; a chat matched whole is taken
// first). One being claimed now is the other
// request's. An answer with another after it (older) carries on only a conversation still
// where that answer left it, never one put back from its snapshot (lent):
// that answer's conversation went on in another chat since, whose next
// turn would lose it.
function anchored(list, scope, messages, views, j, older, search = false) {
  const answer = messages[j]
  // one without hashes (read back from an older list) only as it was, at
  // the newest answer; native search_web capability must match the session
  const fits = (o) => Boolean(o.search) === Boolean(search) && (!older || !o.lent) && (o.hashes ? o.turn - resultImageRows(o) <= j : !older)
  const entries = [...list].filter(([, o]) => !o.claiming && fits(o))
  if (!entries.length) return null
  // the chat's key, only when one could be kept under it: a long chat's
  // is long to work out
  if (entries.some(([, o]) => !o.hashes || o.hashes.length === j)) {
    for (const [rows] of views) {
      const key = rowsKey(scope, rows.slice(0, j))
      const e = list.get(key)
      if (e && !e.claiming && fits(e) && e.replies.includes(replyKey(answer.content))) return [key, e, [], [], e.cleared ?? 0]
    }
  }
  // or the chat a little changed since (tolerantly), the newest first
  const scoped = sha(scope)
  const before = views.map(([rows, hashes]) => [rows.slice(0, j), hashes.slice(0, j)])
  let first = null
  for (const [k, o] of entries.reverse()) {
    if (!o.hashes || o.scope !== scoped) continue
    for (const [rows, hashes] of before) {
      const changes = []
      const fit = rowsMatched(o, rows, hashes, changes, true)
      if (!fit || !matchesReply(o, answer.content)) continue
      if (!fit.put.length) return [k, o, changes, fit.put, fit.cleared]
      first ??= [k, o, changes, fit.put, fit.cleared]
      break
    }
  }
  return first
}

// stoppedAt is the kept conversation whose turn ended without its answer
// (keepStopped) at the j-th message, the chat up to it as that turn had
// it: [key, kept, changes, put, cleared] as anchored has it, or null. What comes
// after it is new to the conversation; when nothing does, the request is
// the one that failed, come again: one that failed at its own message is
// left to the answer before it, which is put back and sent it again.
function stoppedAt(list, scope, messages, views, j, older, search = false) {
  const scoped = sha(scope)
  for (const [k, o] of [...list].reverse()) {
    if (!o.stopped || !o.hashes || o.scope !== scoped || o.claiming || (older && o.lent) || Boolean(o.search) !== Boolean(search)) continue
    if (o.stopped === "message" && j === messages.length - 1) continue
    for (const [rows, hashes] of views) {
      const changes = []
      const fit = rowsMatched(o, rows.slice(0, j + 1), hashes.slice(0, j + 1), changes)
      if (!fit) continue
      o.asked = (o.asked ?? 0) + 1
      return wholeTurn(o.asked) ? null : [k, o, changes, [], fit.cleared]
    }
  }
  return null
}

// cutShort is whether a conversation whose turn was cut off (keepStopped)
// can be gone on with, once that turn's agy is gone. One with a whole step
// of the model's past the turn's start holds a message or a call the
// client may never have had, or has had and sends again: it is taken off
// the list, as one that can't be read is, and its files go, unless an
// answer before it is kept there, which is put back as it was (restored).
async function cutShort(home, list, key, e, signal) {
  // its snapshot is from when it was found so
  if (e.lent) return true
  e.claiming = true
  try {
    await raceAbort(e.ready, signal)
  } finally {
    e.claiming = false
  }
  if (finishedStep(home, e.id, e.base) === false) return true
  if (list.get(key) !== e) return false
  list.delete(key)
  dropKept(home, list, e)
  saveKept(home, list)
  return false
}

// carriedOn is the kept conversation a request's chat carries on, and
// the prompt of its new messages ({ id, prompt, media, place, release }),
// or null. The chat carries on from the newest of its answers (an
// assistant's message without calls) that a turn gave (anchored), the chat
// before it as that turn had it: every message after that answer is new to
// the conversation, the user's or any other the client put in between
// (another model's answer, a tool's result, a note of its own), and goes
// in one message, after the change to the instructions if they changed;
// so do, first, user messages the client put among the last turn's
// messages or after them, before that answer (anchored).
// A system message after it is a conversation of its own.
// The conversation counts as open (holding) until release() is called,
// once its agy has it.
export async function carriedOn(home, messages, { agy, model, tools, search = false, scope = "", signal = null }) {
  if (!carrying() || !Array.isArray(messages)) return null
  if (signal?.aborted) throw new Failure(499, "the request was cancelled")
  const list = keptOf(home)
  if (!list.size) return null
  // the chat as it is kept, each call's id its ordinal (keep), and as a
  // list from before that has it, the ids as they were (plugins#2541)
  const views = [normalizeCallIds(messages), messages].map((m) => {
    const rows = m.map(rowOf)
    return [rows, rows.map(rowHash)]
  })
  if (JSON.stringify(views[0][1]) === JSON.stringify(views[1][1])) views.pop()
  let found = null
  let older = false
  let at = messages.length
  while (!found && --at >= 0) {
    const m = messages[at]
    if (m?.role === "system" || m?.role === "developer") break
    if (m?.role !== "assistant") {
      do found = stoppedAt(list, scope, messages, views, at, older, search)
      while (found && !(await cutShort(home, list, found[0], found[1], signal)))
      continue
    }
    if (!(Array.isArray(m.tool_calls) && m.tool_calls.length)) found = anchored(list, scope, messages, views, at, older, search)
    older = true
  }
  if (!found) {
    traceCarry({ messages: messages.length, anchor: -1 })
    return null
  }
  const [key, e, changes, put, cleared] = found
  if (e.cloak !== CLOAK_VERSION && (changes.length > 0 || messagesNeedCloak(messages.slice(0, at)))) {
    traceCarry({ messages: messages.length, anchor: at, skipped: "uncloaked_kept" })
    return null
  }
  traceCarry({ messages: messages.length, anchor: at, inserted: put.length, changes: changes.length, cleared })
  let turn
  try {
    const fresh = [...put.map((i) => messages[i]), ...messages.slice(at + 1)]
    turn = turnOf(fresh.length ? fresh : [{ role: "user", content: GO_ON_NOTE }], Infinity)
  } catch {
    return null
  }
  const prompt = changes.length ? `${changedInstructions(changes)}\n\n${turn.prompt}` : turn.prompt
  const { media, pdfs = [] } = turn
  if (bytes(prompt) > INPUT_BUDGET) return null
  e.claiming = true
  try {
    const id = e.lent
      ? await restored(home, list, key, e, signal)
      : await lent(home, list, key, e, { agy, model, tools, search, scope, signal, readPdf: Boolean(pdfs.length) })
    if (signal?.aborted) throw new Failure(499, "the request was cancelled")
    // open from here, before anything else can come between
    return id ? { id, prompt, media, pdfs, place: e.place ?? null, cleared, release: hold(id) } : null
  } finally {
    e.claiming = false
  }
}

// lent carries a kept conversation on in place, and keeps its checkpoint
// lent with a snapshot of it as it is (snapshot.mjs): its id, or null.
// The checkpoint lent before it, the one this conversation went on from,
// is the past now and goes. With no snapshot (too large, or one that
// couldn't be taken), the checkpoint is taken off the list, as before.
async function lent(home, list, key, e, { agy, model, tools, search = false, scope, signal = null, readPdf = false }) {
  if (signal?.aborted) throw new Failure(499, "the request was cancelled")
  // the agy of the turn that kept it gone, and its spare, when it isn't
  // one this request takes, before another agy opens the conversation
  await raceAbort(e.ready, signal)
  for (const [k, o] of list) {
    if (k === key || o.id !== e.id || !o.lent) continue
    list.delete(k)
    dropKept(home, list, o)
  }
  const spare = e.spare
  e.spare = null
  if (spare && (readPdf || spare !== spareKey({ agy, home, model, tools, search, helper: magpieHelper(), conversation: e.id, scope, readPdf }))) {
    await raceAbort(dropSpare(spare), signal)
  }
  if (!fs.existsSync(path.join(brainOf(home), e.id))) {
    if (list.get(key) === e) list.delete(key)
    saveKept(home, list)
    forget(brainOf(home), e.id)
    return null
  }
  let snapshotted = false
  if (list.get(key) === e) {
    const snapPromise = takeSnapshotOffThread(home, e.id)
    try {
      snapshotted = await raceAbort(snapPromise, signal)
    } catch (error) {
      e.ready = Promise.all([e.ready, snapPromise]).then(() => {}, () => {})
      throw error
    }
  }
  if (list.get(key) === e && snapshotted) {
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
async function restored(home, list, key, e, signal = null) {
  if (signal?.aborted) throw new Failure(499, "the request was cancelled")
  const id = e.id
  const since = () => [...list].filter(([k, o]) => k !== key && o.id === id)
  // their turns' agys gone first, all but the ones left waiting (spares),
  // and one closed that the list doesn't have
  await raceAbort(Promise.all([...(closing.get(id) ?? [])]), signal)
  await raceAbort(Promise.all([e.ready, ...since().map(([, o]) => o.ready)]), signal)
  const stagePromise = stageSnapshotOffThread(home, id)
  let stage
  try {
    stage = await raceAbort(stagePromise, signal)
  } catch (error) {
    e.ready = Promise.all([e.ready, stagePromise]).then(() => {}, () => {})
    stagePromise.then((s) => dropStage(s), () => {})
    throw error
  }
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
  try {
    await raceAbort(Promise.all(waiting.map(dropSpare)), signal)
  } catch (error) {
    dropStage(stage)
    throw error
  }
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

function jsonError(status, message, headers = {}, type = "agy_tui_error", more = {}) {
  return new Response(JSON.stringify({ error: { message, type, ...more } }), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  })
}

// failureResponse is a turn's failure as a reply that isn't a stream: its
// status, headers and kind, and a quota's reset (limited) as
// resets_in_seconds in the error too, as a stream's error has it. magpie
// trusts a Retry-After an hour at most and reads the reset from the body
// for as long as it says, so with the header alone a model whose quota
// was out till tomorrow was rested an hour, and the account first in the
// order was asked for it again every hour (CNYellowMaster on X).
function failureResponse(error) {
  return jsonError(error.status ?? 502, error.message, error.headers, error.kind, error.retryAfter ? { resets_in_seconds: error.retryAfter } : {})
}

const ACP_CLIENT_INFO = { name: "agy-tui", version: "1" }

// Shared failure classification for one-shot agy ACP sessions (image.mjs),
// built from the same refusal, busy, credit and quota wording that agy-tui's
// own turn handling uses. Account-state classifications (signed-out, disabled,
// verify, refusal) inspect ONLY ACP errors, stderr and agy.log — never model
// replyText — so prose quoting "Please sign in" (even prefixed with "⚠"/"⚠️")
// can never mark a healthy account as expired or disabled.
export function classifyAgyFailure(detail, home = "") {
  const isStructured = detail && typeof detail === "object"
  const replyText = isStructured ? String(detail.replyText ?? "") : ""
  const systemText = isStructured
    ? [detail.errMessage, detail.stderrTail, detail.logTail].filter(Boolean).join("\n")
    : String(detail ?? "")
  const stripped = (line) => line.replace(LOG_HEAD, "").replace(/^⚠\uFE0F?\s*/, "").replace(EXECUTOR_PREFIX, "")
  const systemLines = systemText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const replyLines = replyText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (!systemText && !replyText) return null

  if (/\b(?:authentication required|not (?:logged|signed) in|please (?:log|sign) in|invalid_grant)\b/i.test(systemText) || /Authentication expired\. Please log back in\b/i.test(systemText)) {
    if (stalledRenewal(systemText, home)) {
      return {
        status: 503,
        code: "api_error",
        message: `agy-tui: ${RENEWAL_STALLED} Retry shortly.`,
        headers: { "X-Magpie-Sign-In": "kept" },
        noRetry: false,
      }
    }
    return {
      status: 401,
      code: "authentication_error",
      message: "agy-tui: Antigravity is not signed in: sign in again in magpie, or run `agy` in a terminal",
      headers: { "X-Magpie-Sign-In": "expired" },
      signIn: "expired",
      noRetry: true,
    }
  }
  if (systemLines.some((l) => DISABLED_NOTICE.test(`⚠ ${stripped(l)}`)) || /This service has been disabled in this account for violation of Terms of Service/i.test(systemText)) {
    return { status: 403, code: "permission_error", message: `agy-tui: ${ACCOUNT_DISABLED_REFUSED}`, noRetry: true }
  }
  if (systemLines.some((l) => CONTENT_SAFETY_NOTICE.test(`⚠ ${stripped(l)}`)) || /A response attempt was blocked by content safety filters\b/i.test(systemText)) {
    return {
      status: 400,
      code: "content_filter",
      message: "agy-tui: A response attempt was blocked by content safety filters — Google's content safety filters refused this request; sent again unchanged it is refused again, so change what was refused or start a new request",
      noRetry: true,
    }
  }
  if (systemLines.some((l) => VERIFY_NOTICE.test(`⚠ ${stripped(l)}`)) || /\bverification required\b/i.test(systemText)) {
    return { status: 403, code: "permission_error", message: `agy-tui: ${verifyRefused(verifyLinkIn(systemText), { request: true })}`, noRetry: true }
  }
  const refused = googleRefusal(systemText)
  if (refused) {
    return { status: 403, code: "permission_error", message: `agy-tui: ${refused}`, noRetry: true }
  }
  if (
    systemLines.some((l) => CREDITS_NOTICE.test(`⚠ ${stripped(l)}`)) ||
    /Your AI credits balance is too low to continue\b/i.test(systemText) ||
    replyLines.some((l) => CREDITS_NOTICE.test(`⚠ ${stripped(l)}`))
  ) {
    return {
      status: 429,
      code: "rate_limit_error",
      message: "agy-tui: Antigravity AI credits balance is too low to continue",
      noRetry: true,
    }
  }
  if (
    systemLines.some((l) => BUSY_NOTICE.test(`⚠ ${stripped(l)}`)) ||
    /Our servers are experiencing high traffic right now\b/i.test(systemText) ||
    /\bUNAVAILABLE\s*\(code 503\)|\bcode 503\b/i.test(systemText) ||
    replyLines.some((l) => BUSY_NOTICE.test(`⚠ ${stripped(l)}`))
  ) {
    return {
      status: 503,
      code: "overloaded_error",
      message: "agy-tui: Antigravity has no capacity for this model now (503). Retry shortly.",
      noRetry: false,
    }
  }
  const systemQuotaLine = systemLines.find((l) => {
    const core = stripped(l)
    return QUOTA_NOTICE.test(`⚠ ${core}`) || LOG_QUOTA_SIGNAL.test(core) || QUOTA_DETAIL.test(core) || /You have exhausted your capacity|quota will reset after/i.test(core)
  })
  const replyQuotaLine = !systemQuotaLine
    ? replyLines.find((l) => QUOTA_NOTICE.test(`⚠ ${stripped(l)}`))
    : undefined
  const quotaLine = systemQuotaLine || replyQuotaLine
  const quotaText = systemQuotaLine || QUOTA_DETAIL.test(systemText) || LOG_QUOTA_SIGNAL.test(systemText) || /You have exhausted your capacity|quota will reset after/i.test(systemText)
    ? systemText
    : replyQuotaLine || ""
  if (quotaLine || quotaText) {
    const core = quotaLine ? stripped(quotaLine) : ""
    const reset = resetSeconds(quotaText)
    if (!reset && isBareResourceExhausted(quotaText)) {
      return {
        status: 429,
        code: "rate_limit_error",
        message: "agy-tui: Antigravity rate limited (RESOURCE_EXHAUSTED, no reset given)",
        noRetry: false,
      }
    }
    const base = core
      ? `agy-tui: Antigravity quota reached: ${core}`
      : "agy-tui: Antigravity quota or rate limit reached (429)"
    const msg = thirdPartyWhy(base, core || quotaText)
    return {
      status: 429,
      code: "rate_limit_error",
      message: msg,
      ...(reset ? { headers: { "Retry-After": String(reset) }, retryAfter: reset } : {}),
      noRetry: false,
    }
  }
  return null
}

function imageJsonError(status, message, code, { headers, noRetry = false, retryAfter } = {}) {
  const mergedHeaders = {
    ...(noRetry ? { "x-should-retry": "false" } : {}),
    ...(headers ?? {}),
  }
  const type = code || (status === 400 ? "invalid_request_error" : status === 401 ? "authentication_error" : status === 403 ? "permission_error" : status === 429 ? "rate_limit_error" : "agy_tui_error")
  return jsonError(status, message, mergedHeaders, type, retryAfter ? { resets_in_seconds: retryAfter } : {})
}

const toolCallOf = (call, index) => ({ ...(index === undefined ? {} : { index }), id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(restoreSlashCommands(call.arguments ?? {})) } })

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
  turn.searchesSent = turn.live.searches?.length ?? 0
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
  if (choice === "none" || choice?.type === "none" || isHostedSearchTool(choice)) return new Set()
  const selected = choice?.type === "function" ? choice.function?.name ?? choice.name : null
  return new Set(list.filter((e) => !isHostedSearchTool(e)).map((e) => (e?.function ?? e)?.name).filter((n) => typeof n === "string" && (!selected || n === selected)))
}

// summarizedOf is the client tool names whose schema declares or requires
// toolSummary, for restoring missing toolSummary on textCalls too.
function summarizedOf(body) {
  const list = Array.isArray(body?.tools) ? body.tools : []
  const choice = body?.tool_choice
  if (choice === "none" || choice?.type === "none" || isHostedSearchTool(choice)) return new Set()
  const selected = choice?.type === "function" ? choice.function?.name ?? choice.name : null
  const out = new Set()
  for (const entry of list) {
    if (isHostedSearchTool(entry)) continue
    const fn = entry?.function ?? entry
    const name = fn?.name
    if (typeof name !== "string" || (selected && name !== selected)) continue
    const params = fn?.parameters
    const props = params?.properties
    if ((props && typeof props === "object" && !Array.isArray(props) && Object.hasOwn(props, "toolSummary")) ||
      (Array.isArray(params?.required) && params.required.includes("toolSummary"))) {
      out.add(name)
    }
  }
  return out
}

// textCalls is a reply that ends in calls written as text, as the text
// before them and the calls ({ text, calls }); null when it doesn't, or
// when one of those lines is not a call of an offered tool
export function textCalls(text, offered, parallel = true, summarized = new Set()) {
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
    if (summarized?.has(m[1]) && (typeof args.toolSummary !== "string" || args.toolSummary.trim() === "")) {
      args = { ...args, toolSummary: m[1] === "run_command" ? "Run command" : m[1] }
    }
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
async function answered(id, model, turn, parallel, offered = new Set(), summarized = new Set()) {
  const s = await turn.next(parallel)
  if (s.error) throw s.error
  const thinking = since(turn, turn.live.thinking, turn.thought)
  const reasoning = thinking ? { reasoning_content: thinking } : {}
  if (s.calls) {
    const text = since(turn, turn.live.text)
    stopped(turn, s.calls)
    return completion(id, model, { content: text || null, ...reasoning, tool_calls: s.calls.map((call) => toolCallOf(call)) }, "tool_calls", s.usage)
  }
  const said = (turn.sent && since(turn, turn.live.text)) || (s.base ?? s.text)
  const written = s.more ? null : textCalls(said, offered, parallel, summarized)
  if (written) return completion(id, model, { content: written.text || null, ...reasoning, tool_calls: written.calls.map((call) => toolCallOf(call)) }, "tool_calls", s.usage)
  return completion(id, model, { content: s.more ? joined(said, s.more) : said, ...reasoning }, "stop", s.usage)
}

// keepEvery is how long a stream goes quiet before streamOf says it is
// working (AGY_TUI_KEEPALIVE_MS, 15s by default)
function keepEvery() {
  const n = Number(process.env.AGY_TUI_KEEPALIVE_MS)
  return Number.isFinite(n) && n > 0 ? n : 15_000
}

// streamOf sends the turn's reply up to its next stop as agy's model
// writes it (turn.live), each piece once; at the end, what the store has
// whole, or, with nothing read from it, the transcript's answer; at a call,
// the call.
export function streamOf(id, model, turn, parallel = true, offered = new Set(), summarized = new Set(), searchCards = false) {
  const { live } = turn
  const enc = new TextEncoder()
  const created = Math.floor(Date.now() / 1000)
  const chunk = (delta, finish = null, usage = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`
  const searchChunk = (card) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [], magpie_search: card })}\n\n`
  let keep
  let listen
  let quiet = 0
  let settled = false
  const halt = () => {
    clearInterval(keep)
    if (listen) live.listeners.delete(listen)
  }
  return new ReadableStream({
    async start(c) {
      let sent = ""
      let thought = ""
      // the store's bytes as of the last thing the client heard: what grows
      // past them with no word is a call's arguments being written
      let pulsed = live.bytes ?? 0
      const flushSearches = () => {
        if (!searchCards || !Array.isArray(live.searches)) return
        let idx = Number.isInteger(turn.searchesSent) ? turn.searchesSent : 0
        while (idx < live.searches.length) {
          try { c.enqueue(enc.encode(searchChunk(live.searches[idx]))) } catch { return }
          idx++
          turn.searchesSent = idx
          quiet = Date.now()
          pulsed = live.bytes ?? 0
        }
      }
      // only what continues what was sent: agy writing a reply over is
      // left to the end. The thinking goes as it comes, as
      // reasoning_content, so a model that thinks a while before its first
      // word shows it from the first thought
      // what may be a call written as text waits for the reply's end
      // (textCalls), unless whole is said
      const send = (whole = false) => {
        flushSearches()
        const think = since(turn, live.thinking, turn.thought)
        if (think.length > thought.length && think.startsWith(thought)) {
          try { c.enqueue(enc.encode(chunk({ reasoning_content: think.slice(thought.length) }))) } catch { return }
          thought = think
          quiet = Date.now()
          pulsed = live.bytes ?? 0
        }
        let full = since(turn, live.text)
        if (!whole && offered.size) full = full.slice(0, heldFrom(full))
        if (full.length <= sent.length || !full.startsWith(sent)) return
        try { c.enqueue(enc.encode(chunk({ content: full.slice(sent.length) }))) } catch { return }
        sent = full
        quiet = Date.now()
        pulsed = live.bytes ?? 0
      }
      c.enqueue(enc.encode(chunk({ role: "assistant", content: "" })))
      quiet = Date.now()
      listen = send
      live.listeners.add(listen)
      send()
      // the turn may take minutes before its first word: a comment now
      // and then keeps the connection from looking dead. While the model
      // writes a call's arguments, which can take minutes with no word
      // (live.bytes grows, its text doesn't), an empty delta goes instead:
      // a client that times out on events and skips comments hears it,
      // and it is nothing a model is sent (Blues on Discord, plugins#2530)
      const every = keepEvery()
      keep = setInterval(() => {
        if (Date.now() - quiet < every) return
        const bytes = live.bytes ?? 0
        try { c.enqueue(enc.encode(bytes > pulsed ? chunk({}) : ": working\n\n")) } catch {}
        pulsed = bytes
        quiet = Date.now()
      }, Math.min(5_000, Math.max(50, Math.floor(every / 3))))
      try {
        const s = await turn.next(parallel)
        settled = true
        halt()
        if (s.error) throw s.error
        const written = s.calls || s.more ? null : textCalls(since(turn, live.text) || (s.base ?? s.text), offered, parallel, summarized)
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
      } catch (error) {
        settled = true
        // a failure of a kind magpie reads (the account refused, a quota
        // with its reset, a content filter) names its status, as agy-cli's
        // streamErrorOf does, for magpie to read it as that; preserve status
        // on generic failures too (e.g. 504 timeout, 502 helper error).
        const refusal = error.kind
          ? { type: error.kind, status: error.status, ...(error.noRetry ? { noRetry: true } : {}), ...(error.retryAfter ? { resets_in_seconds: error.retryAfter } : {}) }
          : { type: "agy_tui_error", ...(error.status ? { status: error.status } : {}) }
        try { c.enqueue(enc.encode(`data: ${JSON.stringify({ error: { message: error.message, ...refusal } })}\n\n`)) } catch {}
      } finally {
        halt()
      }
      try {
        c.enqueue(enc.encode("data: [DONE]\n\n"))
        c.close()
      } catch {}
    },
    cancel() {
      halt()
      if (!settled && !turn.ended && !turn.parkedKey) turn.close?.()
    },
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
    live: { text: "", thinking: "", searches: [], listeners: new Set() },
    sent: "",
    thought: "",
    searchesSent: 0,
    next: async () => ({ text, base: text, usage: { magpie_usage_state: "unavailable" } }),
    watch() {},
    close() {},
  }
}

function respond(id, model, turn, body, searchCards = false) {
  const parallel = body.parallel_tool_calls !== false
  const offered = offeredOf(body)
  const summarized = summarizedOf(body)
  if (body.stream) return new Response(streamOf(id, model, turn, parallel, offered, summarized, searchCards), { status: 200, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } })
  return answered(id, model, turn, parallel, offered, summarized).then(
    (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
    (error) => failureResponse(error),
  )
}

export async function handle(home, input, init = {}, { chatSearches = false, searchCards = false } = {}) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url || ""
  const imgKind = imageRoute(url)
  if (!imgKind && !/\/chat\/completions(?:$|[?#])/.test(url)) return jsonError(404, `agy-tui serves chat completions and images, not ${url}`)
  if (imgKind) {
    const imgHeaders = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined) ?? {})
    const imgCaller = imgHeaders.get("x-magpie-caller-id") ?? ""
    if (process.env.AGY_TUI_REQUIRE_CALLER === "1" && !imgCaller) {
      return jsonError(403, "agy-tui shared mode requires an authenticated Magpie gateway caller key")
    }
    if (!home) return jsonError(401, "agy-tui: no account; sign in again", { "X-Magpie-Sign-In": "expired" })
    if (!signedIn(home)) return jsonError(401, "agy-tui: the account's agy is signed out; sign in again", { "X-Magpie-Sign-In": "expired" })
    return handleImageFetch(imgKind, input, init, {
      resolveAgy: async () => {
        const { agy, why: noAgy } = await agyOrInstall()
        if (!agy) return { response: jsonError(503, noAgy) }
        const refusal = await agyRefusal(agy)
        if (refusal) return { response: jsonError(503, refusal) }
        settleHome(home)
        return { agyPath: agy }
      },
      home,
      env: agyEnv(home),
      agyTooOld,
      clientInfo: ACP_CLIENT_INFO,
      noDefaultCustomizationsArgs,
      telemetryArgs,
      classifyAgyFailure: (detail) => classifyAgyFailure(detail, home),
      jsonError: imageJsonError,
    })
  }
  let body
  try {
    const raw = init.body != null ? (typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body)) : await input.text()
    body = JSON.parse(raw)
  } catch {
    return jsonError(400, "the request is not JSON")
  }
  const signal = init.signal ?? input?.signal
  const id = `chatcmpl-${randomBytes(12).toString("hex")}`
  const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined) ?? {})
  const caller = headers.get("x-magpie-caller-id") ?? ""
  const session = headers.get("x-magpie-session") || headers.get("x-magpie-conversation") || ""
  const subagent = headers.get("x-magpie-subagent") ?? ""
  if (process.env.AGY_TUI_REQUIRE_CALLER === "1" && !caller) {
    return jsonError(403, "agy-tui shared mode requires an authenticated Magpie gateway caller key")
  }
  const scope = caller || session || subagent ? sha(JSON.stringify([caller, session, subagent])) : ""
  if (!home) return jsonError(401, "agy-tui: no account; sign in again", { "X-Magpie-Sign-In": "expired" })
  if (!signedIn(home)) return jsonError(401, "agy-tui: the account's agy is signed out; sign in again", { "X-Magpie-Sign-In": "expired" })
  const model = String(body.model ?? "")
  if (model === IMAGE_MODEL_ID || model.endsWith(`/${IMAGE_MODEL_ID}`)) {
    return jsonError(400, `agy-tui: ${IMAGE_MODEL_ID} is an image-only model; use /images/generations or /images/edits`, { "x-should-retry": "false" }, "invalid_request_error")
  }
  // the level of a model listed with its levels as variants, as the
  // agent asked (efforts.mjs); a level's own id is run as it is
  const said = headers.get("x-magpie-effort") ?? ""
  const kept = modelLists.get(home) ?? readModelList(home)
  const agyModel = agyModelOf(model, kept?.list, body, said)
  // a model the account's own list doesn't have is one agy would swap for
  // its default and answer with (modelSwapOf); the list as its file has it
  // now, so a list taken away is no reason to refuse
  const unlisted = kept && unlistedModel(agyModel, readModelList(home))
  if (unlisted) return failureResponse(modelUnserved(model, unlisted))
  const nativeSearch = chatSearches && nativeSearchOn() && chatRequestsSearch(body)
  const poisoned = checkPoisonedRequest(agyModel, body.messages)
  if (poisoned) return jsonError(poisoned.status, poisoned.message, poisoned.headers, poisoned.kind)
  // Chat translation can put a user message immediately after a tool result.
  let fallback = null
  const hasParked = (results, at) => {
    if (results.some((message) => {
      const entry = parked.get(parkedKey(home, scope, message.tool_call_id))
      return Boolean(entry?.turn && !entry.turn.ended)
    })) return true
    fallback = findParkedByCall(home, scope, body.messages, results, at)
    return Boolean(fallback)
  }
  const continuation = resultOf(body.messages, hasParked)
  if (continuation) {
    const { tool: result, notes, at } = continuation
    const noteAt = notes.findIndex((message) => message?.role !== "tool")
    const results = [result, ...(noteAt < 0 ? notes : notes.slice(0, noteAt))]
    const keys = results.map((message) => parkedKey(home, scope, message.tool_call_id))
    let key = keys.find((candidate) => parked.has(candidate))
    let entry = key && parked.get(key)
    if (!entry) {
      fallback ??= findParkedByCall(home, scope, body.messages, results, at)
      if (fallback) {
        key = fallback.key
        entry = fallback.entry
      }
    }
    const waiting = entry?.turn
    // the request's model (at its level) and tools are the parked agy's, or
    // it isn't the one to go on in: the turn is replayed in an agy started
    // for them, its answer not the old model's under the new one's name
    let fits = false
    if (waiting && !waiting.ended) {
      try {
        fits = waiting.fit === fitOf(agyModel, mcpToolsOf(body, { nativeSearch }), nativeSearch)
      } catch {
        // tools the request can't have: the replay below says why
      }
    }
    if (waiting && !waiting.ended && !fits) {
      takeParked(key)
      traceToolContinuation(id, "replay", "model_or_tools_changed")
    } else if (waiting && !waiting.ended) {
      // a cut is taken only while agy holds more of the generation: with
      // nothing held, a compacted chat starts over from the client's
      // history, so the usage is the compacted chat's (#1991)
      const changes = fallback ? fallback.changes : []
      const has = fallback ? fallback.has : { cleared: waiting.cleared }
      const same = fallback ? true : parkedPrefixMatches(waiting.messages, body.messages, changes, at, has)
      const cut = !same && waiting.holding?.() === true && parkedHistoryCut(waiting.messages, body.messages, entry.calls, at)
      // the last of the calls it held is answered: its next step would be
      // the model reading all the client cut, and reporting it (below)
      const over = waiting.historyCut === true && waiting.holding?.() !== true
      const prefixMatches = (same || cut) && !over
      const idOf = (cid) => (fallback ? fallback.idMap.get(cid) : cid)
      let replies
      let imaged = false
      let oversized = false
      if (prefixMatches) {
        try {
          if (results.length === entry.ids.length && entry.ids.every((id) => results.some((message) => idOf(message.tool_call_id) === id))) {
            const trailing = [
              ...(changes.length ? [{ role: "system", content: changedInstructions(changes) }] : []),
              ...notes.slice(results.length - 1),
            ]
            replies = results.map((message, i) => ({
              id: idOf(message.tool_call_id),
              content: resultContent(message, i === results.length - 1 ? trailing : []),
              isError: message.is_error === true,
            }))
            if (replies.some((reply) => withImage(reply.content))) imaged = true
            if (replies.some((reply) => overMcpBudget(reply.content))) oversized = true
          }
        } catch {
          // A fresh prompt can carry content the MCP reply cannot, such as video.
        }
      }
      takeParked(key)
      const heldSteers = waiting.heldSteers ?? []
      const hasHeldSteer = heldSteers.length > 0
      const hasHeldImage = heldSteers.some((item) => item.media.length > 0)
      const holdingMore = waiting.holding?.() === true
      let steeredNow = false
      let heldSteerNow = false
      if (replies && (imaged || oversized || hasHeldSteer)) {
        // images (which agy offloads to a file the model never reads,
        // plugins#2265) and text over MCP_OUTPUT_BUDGET (which agy truncates
        // in the middle and offloads to output.txt) go to agy in a message
        // that joins its turn, the MCP results carrying short placeholders
        // instead (steer): the conversation goes on in the agy that has it,
        // nothing before sent again. While agy still holds later calls of
        // the same step (serial MCP calls handed over one by one), hold them
        // until the step's last call so Send Immediately does not interrupt
        // agy before the later calls finish. One that can't is replayed in a
        // new agy, as before.
        const offset = heldSteers.reduce((n, item) => n + item.media.length, 0)
        const steered = (imaged || oversized) ? steerOf(replies, entry.calls, offset) : { replies, text: "", media: [] }
        if (!steered) {
          replies = undefined
        } else if (holdingMore) {
          if (steered.text || steered.media.length) {
            waiting.heldSteers = [...heldSteers, { text: steered.text, media: steered.media }]
            heldSteerNow = true
          }
          replies = steered.replies
        } else {
          const parts = [...heldSteers, ...(steered.text || steered.media.length ? [{ text: steered.text, media: steered.media }] : [])]
          const texts = parts.map((p) => p.text).filter(Boolean)
          const text = texts.join(texts.some((t) => t.includes("\n")) ? "\n\n" : "\n")
          const media = parts.flatMap((p) => p.media)
          waiting.watch(signal)
          if (await waiting.steer(text, media, steered.replies.map((r) => r.id))) {
            waiting.heldSteers = []
            replies = steered.replies
            steeredNow = true
          } else {
            waiting.watch(null)
            if (signal?.aborted) {
              waiting.close()
              return jsonError(499, "the request was cancelled")
            }
            replies = undefined
          }
        }
      }
      if (replies && waiting.replyAll(replies)) {
        waiting.messages = body.messages
        waiting.cleared = has.cleared
        // agy still has the history the client cut, and would report all
        // of it again: it goes on for the calls it holds alone. The request
        // with the last one's result starts over from the client's history
        // (over), as any other compacted chat does (#1991), or the client
        // sees its fold undone and folds again, every step (magpie#11505,
        // plugins#2490, as agy-cli's).
        if (cut) waiting.historyCut = true
        waiting.watch(signal)
        const steerTag = imaged || hasHeldImage ? "image" : "output"
        traceToolContinuation(id, "resumed", cut ? "history_cut" : steeredNow ? `${steerTag}_steered` : heldSteerNow ? `${steerTag}_held` : fallback ? "unnamed_call" : undefined, waiting.conversation())
        return respond(id, model, waiting, body, searchCards)
      }
      traceToolContinuation(
        id,
        "replay",
        !prefixMatches
          ? over ? "history_cut" : "history_changed"
          : replies
            ? "tool_call_no_longer_pending"
            : imaged || hasHeldImage
              ? "image_result"
              : oversized || hasHeldSteer
                ? "large_output"
                : "unsupported_or_incomplete_tool_results",
      )
    } else {
      traceToolContinuation(id, "replay", "no_matching_parked_turn")
    }
    waiting?.close()
  }
  const { agy, why: noAgy } = await agyOrInstall()
  if (!agy) return jsonError(503, noAgy)
  const refusal = await agyRefusal(agy)
  if (refusal) return jsonError(503, refusal)
  let turn
  let carried = null
  let messages = null
  let release = null
  try {
    const tools = mcpToolsOf(body, { nativeSearch })
    messages = continued(body.messages)
    const trust = trustedNext(home, scope, messages)
    if (trust && !trust.yes) {
      trust.terminal.close()
      return respond(id, model, told(NOT_TRUSTED), body, searchCards)
    }
    if (trust) return respond(id, model, await trust.terminal.begin({ prompt: trust.prompt, media: trust.media, pdfs: trust.pdfs, signal, messages, trust: true }), body, searchCards)
    const resumable = (await agyHelp(agy)).includes("--conversation")
    let paste = null
    const rebuild = () => {
      try {
        paste = turnOf(messages)
      } catch (error) {
        if (!error.long || !resumable || process.env.AGY_TUI_SEED === "0") throw error
      }
      if (resumable && (!paste || paste.cut) && process.env.AGY_TUI_SEED !== "0") {
        const seeded = seedOf(home, messages)
        if (seeded) return seeded
      }
      paste ??= turnOf(messages)
      return null
    }
    const start = async (c) => {
      const { prompt, media, pdfs = [] } = c ?? paste
      // agy attaches a video for any model, but only Gemini's see one;
      // similarly only Gemini models accept read_file's multimodal document return
      if (media.some((m) => kindOf(m.type) === "video") && !/^gemini-/.test(model)) throw unfit(`${model || "this model"} takes no video; a Gemini model does`)
      if (pdfs.length && !/^gemini-/.test(model)) {
        const kinds = new Set(pdfs.map((d) => kindOf(d.type)))
        throw unfit(`${model || "this model"} takes no ${kinds.has("pdf") ? "PDF" : kinds.has("office") ? "Office documents" : "audio"}; a Gemini model does`)
      }
      return startTurn({ agy, home, model: agyModel, prompt, media, pdfs, tools, search: nativeSearch, signal, conversation: c?.id ?? null, place: c?.place ?? null, cleared: c?.cleared ?? 0, messages, scope })
    }
    // Reject non-Gemini PDF/Office requests before carriedOn()/rebuild() can
    // consume a kept session checkpoint or write a seeded conversation store.
    const currentDoc = !/^gemini-/.test(model) ? currentStagedDocKind(messages) : null
    if (currentDoc) {
      throw unfit(`${model || "this model"} takes no ${{ office: "Office documents", audio: "audio" }[currentDoc] ?? "PDF"}; a Gemini model does`)
    }
    // Local state is an optimization. A different worker can start from
    // the request history alone, even if agy has lost a retained session.
    carried = resumable ? await carriedOn(home, messages, { agy, model: agyModel, tools, search: nativeSearch, scope, signal }) : null
    release = carried?.release ?? null
    carried ??= rebuild()
    for (;;) {
      try {
        turn = await start(carried)
        break
      } catch (error) {
        if (!carried || !error.ignored) throw error
        const previous = carried
        carried = null
        forget(brainOf(home), previous.id)
        // Rebuild once from the full request if the old session vanished.
        // If agy also ignores a newly seeded store, use the prompt it takes.
        if (!previous.seeded) carried = rebuild()
        else paste ??= turnOf(messages)
      }
    }
  } catch (error) {
    if (error.trusting) return respond(id, model, told(holdTrusting(home, scope, messages, error.trusting)), body, searchCards)
    // a conversation taken for a turn that never began is in a state
    // nothing knows
    if (carried) forget(brainOf(home), carried.id)
    return failureResponse(error)
  } finally {
    // its agy has it open now, or never will
    release?.()
  }
  return respond(id, model, turn, body, searchCards)
}

// ---- the plugin

// modelEntry is a model of foldModels': one agy lists at several levels
// has them as its variants, and says the ids it was listed by before
// (former), so magpie keeps a pick, group or agent setting of one as the
// model's and still sends it here under that id. A variant sends its level
// as reasoning_effort, for OpenCode, which says no X-Magpie-Effort.
export function modelEntry(m, env = process.env) {
  const caps = {
    // a model with levels says it thinks in its capabilities, where the
    // host reads a models hook's: reasoning beside the variants alone read
    // as a model that doesn't, with no level to pick in the agent
    // (lijiho96940561 on X, dsh)
    ...(m.variants?.length ? { reasoning: true } : {}),
    // Gemini's and Claude's see the images agy attaches, as agy-cli says,
    // and Gemini's the videos and staged PDF/Office documents and audio too
    ...(/^(?:gemini-|claude-)/.test(m.id) ? { attachment: true, input: { text: true, image: true, video: m.id.startsWith("gemini-"), audio: m.id.startsWith("gemini-"), pdf: m.id.startsWith("gemini-"), office: m.id.startsWith("gemini-") }, output: { text: true } } : {}),
  }
  return {
    id: m.id,
    name: m.name,
    npm: NPM,
    api: { id: m.id, url: "agy-tui://local", npm: NPM },
    limit: { context: contextOf(m.id, env), output: 65_536 },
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
        let listed
        try {
          listed = await listModels(agy, account.home)
          saveModelList(account.home, listed.list, listed)
        } catch (error) {
          return fail(`agy signed in, but ${error.message}`)
        }
        const email = storedEmail(account.home)
        const plan = tierPlan(listed.tier, listed.tierName)
        return {
          type: "success",
          key: `agy-tui:${account.id}`,
          metadata: { agyHome: account.id, ...(email ? { email } : {}), ...(plan ? { plan } : {}) },
        }
      },
    }
  })
}

export const AgyTuiPlugin = async ({ client, magpie } = {}) => {
  const chatSearches = () => magpie?.askedOnlySearches === true && magpie?.chatSearches === true && nativeSearchOn()
  const searchCards = magpie?.searchCards === true
  // the copy of agy the plugin installed (agyOrInstall, auth.cli) stays at
  // the version Antigravity's manifest names, as agy-cli's does
  if (installOnNeed) keepAgyCurrent(() => lookForAgy())
  // Backfill local account metadata into plugin-auth.json without asking
  // Google: email from tokenFile(home) (accounts before 0.1.72) and plan
  // from the tier last saved in magpie-models.json (0.1.82+).
  const rememberAccount = async (auth, home, keptOverride = null) => {
    if (!auth || !home || typeof client?.auth?.set !== "function") return
    const md = auth.metadata && typeof auth.metadata === "object" && !Array.isArray(auth.metadata) ? auth.metadata : {}
    const patch = {}
    if (![auth.accountId, md.email, auth.email].some((v) => typeof v === "string" && v.trim() !== "")) {
      const email = storedEmail(home)
      if (email) patch.email = email
    }
    const kept = keptOverride ?? modelLists.get(home) ?? readModelList(home)
    const plan = tierPlan(kept?.tier, kept?.tierName)
    const currentPlan = typeof md.plan === "string" ? md.plan.trim() : ""
    if (plan && plan !== currentPlan) patch.plan = plan
    if (!Object.keys(patch).length) return
    try {
      await client.auth.set({ path: { id: PROVIDER_ID }, body: { ...auth, metadata: { ...md, ...patch } } })
    } catch {}
  }
  return {
    auth: {
      provider: PROVIDER_ID,
      // magpie's settle() hook (OpenCode ignores it): two sign-ins for the
      // same Google email are one account, case-insensitively, including
      // older sign-ins whose email is only in tokenFile(home) yet.
      same: (a, b) => {
        const ea = emailOfAuth(a)
        const eb = emailOfAuth(b)
        return ea && eb ? ea.toLowerCase() === eb.toLowerCase() : undefined
      },
      // Magpie's hook for the CLI a plugin runs through (OpenCode ignores
      // it): a sign-in on a machine without agy (magpie in Docker,
      // tmr11235 on X) installs it first, into the plugin's own folder
      // (install.mjs), and the sign-in shows it installing. An agy too old
      // for the plugin counts as not installed: the install brings it up
      // (freshenAgy), as agy-cli's does.
      cli: {
        name: "Antigravity CLI",
        manual: AGY_INSTALL,
        installed: async () => {
          const agy = lookForAgy()
          return agy !== null && !(await outdatedAgy(agy))
        },
        install: async ({ signal, progress } = {}) => {
          const found = lookForAgy()
          if (found) await freshenAgy(found, { signal, copy: !namedAgy(found), progress })
          else await installAgy({ signal, progress })
          if (!lookForAgy()) throw new Error("agy was installed, but the plugin can't run it")
        },
      },
      methods: [
        {
          // agy's own Google sign-in (`agy acp --login`), in the account's
          // home: magpie opens its link and takes the code the page shows
          type: "oauth",
          label: "Sign in with Google",
          labels: { zh: "使用 Google 登录", "zh-TW": "使用 Google 登入", ja: "Google でサインイン" },
          authorize: async () => {
            const { agy, why } = await agyOrInstall()
            if (!agy) return { type: "failed", error: why }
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
      usage: async (getAuth, _provider, { signal, asked } = {}) => {
        const auth = typeof getAuth === "function" ? await getAuth() : getAuth
        const home = homeOfAuth(auth)
        if (!home || !signedIn(home)) return { windows: [], error: "agy-tui: the account's agy is signed out; sign in again", signIn: "expired" }
        await rememberAccount(auth, home)
        const { agy, why } = await agyOrInstall()
        if (!agy) return { windows: [], error: why, signIn: "kept" }
        const version = await agyVersion(agy)
        if (!agyHasUsageSubcommand(version)) {
          return { windows: [], error: `${version ? `agy ${version}` : "this agy"} has no \`agy usage\`, which came in agy ${USAGE_SUBCOMMAND_AGY_VERSION} and is how the quota is read: update agy (agy update)`, signIn: "kept" }
        }
        let kept = modelLists.get(home) ?? readModelList(home)
        const reply = await readUsage(agy, home, { env: agyEnv(home), list: kept?.list ?? [], signal })
        const fallbackPlan = typeof auth?.metadata?.plan === "string" ? auth.metadata.plan.trim() : ""
        // Existing accounts signed in before 0.1.82 have no tier saved yet:
        // when the user explicitly refreshes quota (asked) and `agy usage`
        // succeeded, probe `agy acp` once to backfill the plan; never on an
        // eligibility refusal (plugins#1824) and never again once known.
        if (asked && !reply.error && !kept?.tier && !fallbackPlan && !tierProbed.has(home) && !signal?.aborted) {
          tierProbed.add(home)
          const probe = await probeAcpSession(agy, home, { timeoutMs: 8_000, signal })
          if (probe.tier) {
            const list = kept?.list?.length ? kept.list : probe.models
            if (list.length) {
              saveModelList(home, list, probe)
              kept = modelLists.get(home) ?? kept
            } else {
              kept = { ...(kept ?? {}), tier: probe.tier, tierName: probe.tierName }
            }
            await rememberAccount(auth, home, kept)
          }
        }
        return withTierPlan(reply, kept, fallbackPlan)
      },
      loader: async (getAuth) => {
        const auth = typeof getAuth === "function" ? await getAuth() : getAuth
        const home = homeOfAuth(auth)
        if (home) await rememberAccount(auth, home)
        return {
          baseURL: "agy-tui://local",
          apiKey: "agy-tui",
          fetch: (input, init) => handle(home, input, init, { chatSearches: chatSearches(), searchCards }),
        }
      },
    },
    config: async (cfg) => {
      cfg.provider ??= {}
      const was = cfg.provider[PROVIDER_ID] ?? {}
      cfg.provider[PROVIDER_ID] = { npm: NPM, ...was, name: was.name || PROVIDER_NAME, ...(chatSearches() ? { searches: true } : {}) }
    },
    provider: {
      id: PROVIDER_ID,
      npm: NPM,
      localModels: true,
      models: async (_given, ctx) => {
        const home = homeOfAuth(ctx?.auth)
        const local = ctx?.local === true
        const agy = local ? null : lookForAgy()
        // a local read that has nothing to read says it fell back, so the
        // host keeps the list it has instead of taking an empty one
        const fellBack = () => {
          const out = {}
          out[Symbol.for("magpie.fellBack")] = true
          return out
        }
        try {
          if (!home) return local ? fellBack() : {}
          if (!local && !agy) return {}
          const list = await cachedModels(agy, home, { refresh: !local && ctx?.refresh === true, local })
          if (!list) return fellBack()
          const out = {}
          for (const m of foldModels(list.filter((m) => m.id !== IMAGE_MODEL_ID)).models) out[m.id] = modelEntry(m)
          out[IMAGE_MODEL_ID] = imageModelEntry(PROVIDER_ID)
          return out
        } finally {
          if (home && !local) await rememberAccount(ctx?.auth, home)
        }
      },
    },
  }
}

export default { id: PROVIDER_ID, server: AgyTuiPlugin }
