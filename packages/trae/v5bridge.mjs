// Trae CN's agent-v5 chat: POST /api/agent/v5/generate, the channel the
// official Trae CN 3.4.44 client chats on. Trae CN answers 4011
// access_rejected [U002] to the legacy v3 endpoints (llm_utils_chat,
// create_agent_task) since 2026-12-26 (plugins#2998), while its own App,
// speaking v5 with an encrypted ("masticate") body, still answers 200.
//
// This module turns an OpenAI-style chat request into a v5/generate request,
// follows the v5 agent loop inside the stream (ToolSearch -> DeferExecuteTool
// for the client's declared tools; continuation requests carrying
// tool_results with the context_id + history_id_list the stream handed back),
// and yields the v3-style events the plugin's `parts()` already reads.
//
// Wire format captured from the official Trae CN 3.4.44 (20261222) client
// on this machine (2026-12-27): the body is AES-256-GCM sealed with the same
// BASE_KEY agentv3.mjs uses, first 8 key bytes XORed with an 8-byte salt sent
// hex as x-request-pin, 12-byte nonce, x-requested-at (unix seconds) as AAD,
// body = base64(nonce || ciphertext || tag). The v5 gateway does not need
// X-Helios / X-Medusa / X-Neptune; the version headers (3.4.44 / 20261222)
// do matter (a wrong one answers 500 code 5900000 "V5 request failed").

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative } from "node:path"
import { homedir } from "node:os"
import { fileURLToPath } from "node:url"
import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto"
import { flatten, offeredOf } from "./agentv3.mjs"

export const V5_PATH = "/api/agent/v5/generate"
// AGENT_PATH is the endpoint Trae's own client asks when v5/generate answers
// 4011 access_rejected [U002]: asking it is MAGPIE_TRAE_AGENT=1, off by
// default so nothing above changes. V5_PATH stays the v5 endpoint it was.
export const AGENT_PATH = "/api/agent/v3/create_agent_task"
export const V5_STOP_PATH = "/api/agent/v5/stop"
export const V5_CLIENT = { version: "3.4.44", code: "20261222" }
const BACKSLASH = String.fromCharCode(92)
const BASE_KEY = Buffer.from("6195f24ca4d430f8a4833de7db8dac37d148a084e7464a351ffa68585c16b955", "hex")
const TEMPLATE_TEXT = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "v5template.json"), "utf8")

// hidden (is_invisible_to_user) Trae CN entries that are only aliases of a
// visible model: asked by their own name, v5 never answers them; asked as
// the visible model, they work. Both show as "Seed-Code" in Trae's lists.
const V5_ALIAS = {
  Doubao_1_6: "Doubao-Seed-Code",
  "doubao-for-auto": "Doubao-Seed-Code",
}

// the plugin's effort names to the levels v5's options.reasoning_effort_level
// takes (the v3 names map 1:1 on max/xhigh, but v5 names the top "extra_high")
const LEVELS = {
  max: "extra_high", xhigh: "extra_high", extra_high: "extra_high",
  low: "light", light: "light", minimal: "light",
  medium: "high", high: "high", default: "high",
}
const levelOf = (effort) => LEVELS[String(effort ?? "").toLowerCase()] || "high"

// a round that makes no progress for this long — no text, reasoning, tool
// call, usage or completion, only progress_notice chatter or silence — is
// ended as an error (some legacy models, Doubao_1_6 / doubao-for-auto, stay
// on their progress_notice forever); MAGPIE_TRAE_V5_STALL_MS overrides
const STALL_MS = (() => {
  const n = Number(process.env.MAGPIE_TRAE_V5_STALL_MS)
  return Number.isFinite(n) && n > 0 ? n : 120000
})()
const PROGRESS = new Set(["output_text_delta", "reasoning_delta", "tool_call_delta", "request_completion", "error", "token_usage"])

export function sealV5(plain, { salt = randomBytes(8), nonce = randomBytes(12), at = Math.floor(Date.now() / 1000) } = {}) {
  const key = Buffer.from(BASE_KEY)
  for (let i = 0; i < 8; i++) key[i] ^= salt[i]
  const c = createCipheriv("aes-256-gcm", key, nonce)
  c.setAAD(Buffer.from(String(at), "ascii"))
  const ct = Buffer.concat([c.update(Buffer.from(plain, "utf8")), c.final()])
  return { body: Buffer.concat([nonce, ct, c.getAuthTag()]).toString("base64"), pin: Buffer.from(salt).toString("hex"), at: String(at) }
}

export function v5Headers(a, site, sealed) {
  const trace = randomBytes(16).toString("hex")
  const span = randomBytes(8).toString("hex")
  const { version, code } = V5_CLIENT
  return {
    "Content-Type": "application/json",
    Accept: "*/*",
    "User-Agent": "TraeClient/TTNet",
    Authorization: `Cloud-IDE-JWT ${a.token}`,
    "x-ide-token": a.token,
    "app-version": version,
    "package-type": "stable_cn",
    "x-app-id": site.appId,
    "x-app-version": version,
    "x-app-version-code": code,
    "x-ide-version": version,
    "x-ide-version-code": code,
    "x-ide-version-type": "stable",
    "x-device-id": String(a.deviceId ?? ""),
    "x-device-brand": String(site.brand || "All Series"),
    "x-device-cpu": "Intel",
    "x-device-type": "windows",
    "x-machine-id": String(a.machineId ?? ""),
    "x-os-version": "Windows 11 Pro",
    "x-user-region": "CN",
    "x-harness": "1",
    "x-bridge-transport": "aha",
    "x-agent-host-type": "0",
    "x-lgw-req-sdk-type": "3",
    "x-trae-exec-review-capability": "exec_review_v1",
    "x-custom-trace-id": trace,
    traceparent: `00-${trace}-${span}-01`,
    "x-flow-traceparent": `04-${trace}-${span}-01`,
    "x-request-id": "req_" + randomUUID(),
    "x-trae-request-id": "req_" + randomBytes(12).toString("hex"),
    "x-lscbd-aid": "787976",
    "x-ss-dp": "787976",
    "x-lscbd-platform": "windows",
    "x-ahanet-timeout": "86400",
    "x-tt-trace-id": `00-${trace}${span}-${trace}${span.slice(0, 6)}-01`,
    referer: "https://trae-api-cn.mchost.guru/api/agent/v5/generate",
    ...(sealed ? { "x-request-pin": sealed.pin, "x-requested-at": sealed.at, "x-requested-at-ms": String(Date.now()) } : {}),
  }
}

function beijingClock(now = new Date()) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    weekday: "long", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  })
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]))
  const hh = p.hour === "24" ? "00" : p.hour
  return { date: `${p.year}-${p.month}-${p.day}`, stamp: `${p.year}${p.month}${p.day} ${hh}:${p.minute}:${p.second}, ${p.weekday}` }
}

// plainPrompt is the text of a conversation flatten has nothing to read in
// (one of system messages alone), joined as it stands
function plainPrompt(messages) {
  if (!Array.isArray(messages)) return ""
  const text = (c) => {
    if (typeof c === "string") return c
    if (Array.isArray(c)) return c.map(text).filter(Boolean).join("\n")
    if (c && typeof c === "object") return String(c.text ?? c.content ?? "")
    return ""
  }
  const blocks = []
  for (const m of messages) {
    if (!m || typeof m !== "object") continue
    const role = String(m.role ?? "user")
    const body = text(m.content).trim()
    if (body) blocks.push(role === "system" || role === "developer" ? body : `${role === "assistant" ? "Assistant" : "User"}: ${body}`)
  }
  return blocks.join("\n\n")
}

// declaredTools are the tools the model may call (offeredOf), by name
const declaredTools = (req) => new Map(offeredOf(req ?? {}).map((fn) => [fn.name, {
  name: fn.name, description: String(fn.description ?? ""), parameters: fn.parameters ?? { type: "object", properties: {} },
}]))

// toolRule is the two-step tool protocol v5 expects, appended when the chat
// declares tools. v5 loads the declared tools on demand and refuses a call
// made by a bare tool name: no tool_call_delta is sent, only a "Tool's name
// X is not available in given tool list" result in the next history, and
// the turn ends finish_reason tool_calls. On a long flattened history full
// of earlier "[Assistant called tool ...]" records the model sometimes
// imitates that bare form and the client sees a turn with no tool call.
// Trae-mouth's native_v5 measured 5/5 failing turns like that before this
// rule and 6/6 working with it; the wording is adapted from it (Apache-2.0,
// THIRD_PARTY_NOTICES.md).
function toolRule(tools) {
  const first = [...tools.values()][0]
  const name = String(first?.name || "ToolName").trim() || "ToolName"
  const prop = Object.keys(first?.parameters?.properties ?? {})[0]
  const params = prop ? `{"${prop}":"..."}` : "{...}"
  return [
    "",
    "",
    "[Tool use in this session]",
    "The tools of this session are loaded on demand: to use any tool you call ToolSearch first and then DeferExecuteTool, in exactly this form:",
    '1. ToolSearch({"tool_names":["<ToolName>"]})',
    '2. DeferExecuteTool({"toolName":"<ToolName>","params":{<arguments of the tool>}})',
    `Example: for the tool named ${name}, call ToolSearch({"tool_names":["${name}"]}) and then DeferExecuteTool({"toolName":"${name}","params":${params}}).`,
    "Every tool call goes through ToolSearch first and then DeferExecuteTool, even when the conversation above shows earlier tool calls in another form. Never write a tool call as plain text, and never end your turn with only a description of what you intend to do. If the task needs a tool, finish this turn with the DeferExecuteTool call.",
  ].join("\n")
}

const imageKey = (image) => createHash("sha256").update(image.data).digest("hex")

// v5Images puts the pictures the conversation asks about in Trae's store with
// put (agentv3's uploadImage) and gives the id each got, by its content: the
// message names them by id. Throws when one didn't go up.
export async function v5Images(messages, put) {
  const flat = flatten(messages, { sees: true })
  const ids = new Map()
  await Promise.all((flat?.images ?? []).map(async (image) => { ids.set(imageKey(image), await put(image)) }))
  return ids
}

// readV5 is the conversation as v5's one message: its text, the system's part
// apart, and the ids of its pictures. When one of them has no id (it couldn't
// be uploaded, or is a link flatten can't place) none is sent, and the text
// says at each place that the model can't see it: never a picture that is
// silently gone.
function readV5(messages, sees, imageIds) {
  let flat = flatten(messages, { sees })
  let ids = (flat?.images ?? []).map((image) => imageIds?.get(imageKey(image)))
  if (!flat || ids.some((id) => !id)) {
    flat = flatten(messages, { sees: false })
    ids = []
  }
  return flat ? { system: flat.system, prompt: flat.prompt, ids } : { system: "", prompt: plainPrompt(messages), ids: [] }
}
const wholeOf = (r) => r.system ? `${r.system}\n\n${r.prompt}` : r.prompt

// v5 compacts a prompt past roughly 190k input tokens, and refuses with 4026
// "no consumed history prefix available for compaction" when the request has
// no server-side history to compact: this bridge always flattens the
// conversation into one user message with history_id_list [], so nothing is
// ever consumed. Measured on deepseek-v4.1-flash: 189,825 prompt tokens
// answered, 193,190 refused. Keep the flattened prompt under 180k tokens:
// oldest turns are dropped (the first one kept beside the newest when it
// fits), and when one message alone is over, its tail is kept beside the
// system's text (the tail of both when the system's takes half the budget).
// MAGPIE_TRAE_V5_INPUT_TOKENS overrides the budget.
const INPUT_TOKENS = (() => {
  const n = Number(process.env.MAGPIE_TRAE_V5_INPUT_TOKENS)
  return Number.isFinite(n) && n > 0 ? n : 180000
})()
// rough token count: CJK ~0.56 a char (340k CJK chars = 189,825 tokens),
// other text ~0.18 for prose but ~0.36 for code, JSON and tool output:
// one long session's 734,696 non-CJK chars came back as 266,585 prompt
// tokens (0.363 a char), while the old 0.2 let a fitted prompt reach 298k
// and end the stream. 0.4 leaves headroom under v5's compaction size
// (~190k tokens). Both rounded up.
const charCost = (c) => (c >= 0x2e80 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xffef) ? 0.6 : 0.4
function v5Tokens(text) {
  let n = 0
  for (let i = 0; i < text.length; i++) n += charCost(text.charCodeAt(i))
  return Math.ceil(n)
}

// tailOf is the end of text that fits in budget
function tailOf(text, budget) {
  let at = text.length
  for (let left = budget; at > 0; at--) {
    left -= charCost(text.charCodeAt(at - 1))
    if (left < 0) break
  }
  // not from the second half of a surrogate pair
  const c = text.charCodeAt(at)
  return text.slice(c >= 0xdc00 && c <= 0xdfff ? at + 1 : at)
}

const OMITTED = "[Earlier messages were omitted.]"
const CUT_START = "[The start of this message was omitted.]\n"

// fitV5 is readV5 within the budget. Every message is counted once, so a long
// conversation costs its length, not its square.
function fitV5(messages, sees, imageIds, tools, limit = INPUT_TOKENS) {
  const read = (list) => readV5(list, sees, imageIds)
  const all = read(messages)
  // tool schemas ride the request as mcp_tools; JSON is token-dense
  const toolText = tools.size ? JSON.stringify([...tools.values()]) : ""
  const budget = Math.max(limit - Math.ceil(toolText.length * 0.35) - 200, Math.ceil(limit / 4))
  if (v5Tokens(wholeOf(all)) <= budget || !Array.isArray(messages)) return all
  const msgs = messages.filter((m) => m && typeof m === "object")
  const isSys = (m) => /^(system|developer)$/i.test(String(m.role ?? ""))
  const sys = msgs.filter(isSys)
  const rest = msgs.filter((m) => !isSys(m))
  // a message read alone, and a little for what joins it to the others
  const cost = (m) => v5Tokens(wholeOf(readV5([m], false))) + 10
  const costs = rest.map(cost)
  let left = budget - sys.reduce((n, m) => n + cost(m), 0) - 10
  // the first message is the task itself: its room is set aside, unless it
  // would take the room of what was said last
  let first = rest.length > 1 && costs[0] <= left / 4
  if (first) left -= costs[0]
  let from = rest.length
  while (from > (first ? 1 : 0) && costs[from - 1] <= left) left -= costs[--from]
  if (rest.length && from === rest.length) from--
  const kept = () => read([
    ...sys,
    ...(from > (first ? 1 : 0) ? [{ role: "system", content: OMITTED }] : []),
    ...(first ? [rest[0]] : []),
    ...rest.slice(from),
  ])
  let out = kept()
  for (let over; (over = v5Tokens(wholeOf(out)) - budget) > 0 && (first || from < rest.length - 1); out = kept()) {
    if (from === rest.length - 1) first = false
    while (over > 0 && from < rest.length - 1) over -= costs[from++]
  }
  if (v5Tokens(wholeOf(out)) <= budget) return out
  const system = v5Tokens(out.system)
  if (out.system && system <= budget / 2) return { ...out, prompt: CUT_START + tailOf(out.prompt, budget - system - 20) }
  return { ...out, system: "", prompt: CUT_START + tailOf(wholeOf(out), budget - 20) }
}

// v5Request builds the sealed v5/generate request for the chat req asked of
// model (the config name, never its -max id) by account a. null when the
// conversation has nothing to ask. imageIds are v5Images' ids.
// Cross-turn continuation: v5 keeps a conversation server-side under a
// context_id + history_id_list, so a follow-up turn can send only what is new
// (tool results, or the next user message) instead of the whole transcript.
// The transcript already sent stops counting against the per-request input
// cap, which is what lets a long conversation go past it. State lives in
// memory for the plugin host's lifetime; a miss sends the whole transcript.
const V5_SESSION_TTL = 30 * 60 * 1000
const V5_SESSION_MAX = 64
const v5Sessions = new Map()

function v5SessionGet(key) {
  const st = v5Sessions.get(key)
  if (!st) return null
  if (Date.now() - st.at > V5_SESSION_TTL) { v5Sessions.delete(key); return null }
  return st
}

function v5SessionPut(key, st) {
  st.at = Date.now()
  v5Sessions.delete(key)
  v5Sessions.set(key, st)
  while (v5Sessions.size > V5_SESSION_MAX) v5Sessions.delete(v5Sessions.keys().next().value)
}

function v5Forget(key) {
  if (key) v5Sessions.delete(key)
}

function v5MsgText(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return content == null ? "" : String(content)
  return content.map((c) => (typeof c === "string" ? c : c && typeof c.text === "string" ? c.text : "")).filter(Boolean).join("\n")
}

// a message carrying a picture: a continuation sends text only, so a turn
// with one starts fresh instead
function v5HasImage(content) {
  if (!Array.isArray(content)) return false
  return content.some((p) => p && typeof p === "object" && (p.type === "image_url" || p.type === "image" || p.type === "input_image" || p.image_url || p.image_id))
}

// agentToolNote puts the caller's tools in the prompt. The body's own 109 names
// say what Trae could do; they say nothing about what the client in front of this
// proxy can run, and a model that cannot tell answers in prose instead of asking
// for a shell. Only the names a coding client actually declares are listed, since
// a caller can send 300 including every MCP tool.
const AGENT_NOTABLE = [
  "Shell", "Read", "Write", "Edit", "Glob", "Grep", "Task", "TodoWrite",
  "AskUserQuestion", "WebFetch", "WebSearch", "Delete",
]
const agentToolNote = (tools) => {
  if (!tools || !tools.size) return ""
  const have = []
  for (const name of AGENT_NOTABLE) {
    const as = callerToolOf(name, tools)
    if (as) have.push(as === name ? name : name + " (call it as " + as + ")")
  }
  if (!have.length) return ""
  return "\n\n[client tools]\n"
    + "You are driving a coding client. These tools run on the user's machine right now;"
    + " use them instead of describing the steps:\n"
    + have.map((x) => "- " + x).join("\n")
    + "\nCall one when the user asks for work, not only when asked to explain."
}

// ---------------------------------------------------------------- agent path
// Trae CN answers 4011 access_rejected [U002] on /api/agent/v5/generate while
// its own client chats on /api/agent/v3/create_agent_task with a flat 41-field
// body. This path builds that body.
//
// It carries the caller's words and the caller's pictures, and nothing else. A
// text file's bytes are gone before any plugin sees the request
// (magpie-community/plugins#3133), so attachments other than pictures are not
// attempted. A picture arrives as a real file here, is named in the prompt the
// way Trae's own client names one, and the model asks for it with Read; that
// Read runs on this host because the file is here, and a picture it returns goes
// up to Trae's store so the model can see it.

const AGENT_TEMPLATE_TEXT = () => {
  try {
    return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "agent_template.json"), "utf8")
  } catch {
    return ""
  }
}

const AGENT_TEMPLATE = (() => {
  const t = AGENT_TEMPLATE_TEXT()
  if (!t) return null
  try {
    return JSON.parse(t)
  } catch {
    return null
  }
})()

// MAGPIE_TRAE_AGENT=1 is what asks the agent endpoint; V5_PATH is a const and
// never names it
const AGENT_ACTIVE = () => !!AGENT_TEMPLATE && String(process.env.MAGPIE_TRAE_AGENT ?? "") === "1"

const AGENT_IDE_VERSION = process.env.MAGPIE_TRAE_IDE || "3.4.34"
const AGENT_MAX_MODE = 2
const AGENT_MAX_IMAGE_BYTES = 20 * 1024 * 1024
const AGENT_ROUNDS = Number(process.env.MAGPIE_TRAE_ROUNDS || 2)

// The endpoint answers up to about 130 K of prompt and refuses at 138 K; 110 K is
// where a turn still comes back whole. Read per call so a deployment can change it.
const AGENT_PROMPT_BYTES = 110_000
const agentPromptBytes = () => {
  const n = Number(process.env.MAGPIE_TRAE_AGENT_MAX_BYTES)
  return Number.isFinite(n) && n > 0 ? n : AGENT_PROMPT_BYTES
}

// Two turns of one conversation at the same time race for its history ids
const AGENT_TURN_TTL = 10 * 60 * 1000
const agentTurns = new Map()
const agentTurnStart = (key) => { if (key) agentTurns.set(key, Date.now()) }
const agentTurnEnd = (key) => { if (key) agentTurns.delete(key) }
const agentTurnRacing = (key) => {
  const at = agentTurns.get(key)
  if (!at) return false
  if (Date.now() - at < AGENT_TURN_TTL) return true
  agentTurns.delete(key)
  return false
}

// Trae's own tool names against the names a coding client declares. A match lets
// a call go to the caller instead of being answered here; without one the model
// hears "not available" and turns into a chat window.
const AGENT_TOOL_ALIAS = new Map([
  ["Shell", ["pwsh", "bash", "shell", "run_command", "terminal"]],
  ["Bash", ["pwsh", "bash", "shell", "run_command", "terminal"]],
  ["Read", ["read"]],
  ["Write", ["write"]],
  ["Edit", ["edit", "apply_patch", "str_replace"]],
  ["Glob", ["glob", "list_files"]],
  ["Grep", ["grep", "search"]],
  ["Delete", ["delete", "remove"]],
  ["Task", ["subagent", "agent"]],
  ["TodoWrite", ["todo_write", "todos"]],
  ["AskUserQuestion", ["ask_user_question"]],
  ["WebFetch", ["web_fetch"]],
  ["WebSearch", ["web_search"]],
])

// callerToolOf is the name the caller declared for a call the model made, or ""
const callerToolOf = (name, tools) => {
  const n = String(name ?? "")
  const all = tools instanceof Map ? tools : new Map([...(tools ?? [])].map((k) => [String(k), true]))
  if (!n || !all.size) return ""
  if (all.has(n)) return n
  const low = n.toLowerCase()
  for (const k of all.keys()) if (k.toLowerCase() === low) return k
  for (const alt of AGENT_TOOL_ALIAS.get(n) ?? []) if (all.has(alt)) return alt
  return ""
}

// Ten names that do nothing here: the server accepts the list down to ten and
// refuses fewer, and ten leaves the model with nothing worth calling.
// Read is here on purpose: a picture is a file on this host, and the model has to
// ask for it. The other nine are names that do nothing for a chat turn, which is
// what keeps the model from wandering; the server refuses fewer than ten.
const AGENT_QUIET_TOOLS = [
  "Read", "TodoWrite", "AskUserQuestion", "CreateTask", "CheckCommandStatus",
  "EnterPlanMode", "ExitPlanMode", "SwitchMode", "FetchRules", "SearchCodebase",
]

// ---- where pictures live ----------------------------------------------------
const AGENT_ATTACH_ROOT = () =>
  process.env.MAGPIE_TRAE_ATTACHMENTS || join(homedir(), ".trae-cn", "attachments")

// The body has to look like Trae's Windows client, so a path on another host is
// mapped into that shape and back when a Read arrives.
const AGENT_ON_WIN = process.platform === "win32"
const AGENT_WIN_ROOT = "c:" + BACKSLASH + "Users" + BACKSLASH + "user" + BACKSLASH
  + ".trae-cn" + BACKSLASH + "attachments"

const agentWirePath = (realPath) => {
  const real = String(realPath || "")
  if (AGENT_ON_WIN) return real
  let rel = real
  try {
    rel = relative(AGENT_ATTACH_ROOT(), real)
  } catch {
    return real
  }
  if (rel.startsWith("..")) return real
  return AGENT_WIN_ROOT + BACKSLASH + rel.split(/[\\/]/).filter(Boolean).join(BACKSLASH)
}

const agentRealPath = (anyPath) => {
  const s = String(anyPath || "").trim()
  if (!s) return s
  const norm = s.replace(/\\/g, "/")
  const marker = "/.trae-cn/attachments/"
  const i = norm.toLowerCase().lastIndexOf(marker)
  if (i >= 0) return join(AGENT_ATTACH_ROOT(), norm.slice(i + marker.length))
  const j = norm.toLowerCase().lastIndexOf("/attachments/")
  return j < 0 ? s : join(AGENT_ATTACH_ROOT(), norm.slice(j + "/attachments/".length))
}

// The task's own working tree is ~/.trae-cn: solo_agent reads its memory there
// every turn (memory/user_profile.md and friends), and refusing those made every
// turn end with no text at all. The bound is that tree, resolved on both sides,
// so ".." and a symlink out of it are still refused.
const AGENT_HOME_ROOT = () => process.env.MAGPIE_TRAE_HOME || join(homedir(), ".trae-cn")

const agentInside = (file) => {
  let real
  try {
    real = realpathSync(file)
  } catch {
    return false
  }
  let root
  try {
    root = realpathSync(AGENT_HOME_ROOT())
  } catch {
    try {
      root = realpathSync(AGENT_ATTACH_ROOT())
    } catch {
      return false
    }
  }
  const rel = relative(root, real)
  if (!rel) return true
  return !rel.startsWith("..") && !isAbsolute(rel)
}

// ---- pictures in the request ------------------------------------------------
// Only inline pictures: an OpenAI image_url part or an Anthropic image part. A
// remote URL would have to be fetched, which this path does not do.
const agentPictureParts = (messages) => {
  const out = []
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || !/^(user|tool)$/i.test(String(m.role ?? ""))) continue
    if (!Array.isArray(m.content)) continue
    for (const part of m.content) {
      if (!part || typeof part !== "object") continue
      const t = String(part.type ?? "").toLowerCase()
      if (t === "image_url") {
        const u = typeof part.image_url === "string" ? part.image_url : part.image_url?.url
        if (u) out.push({ value: String(u) })
      } else if (t === "image") {
        const src = part.source ?? {}
        if (String(src.type ?? "") === "base64" && src.data) {
          out.push({ value: String(src.data), mime: String(src.media_type ?? "image/png") })
        }
      }
    }
  }
  return out
}

const agentSavePictures = (pictures, conv, notes) => {
  const saved = []
  if (!pictures.length) return saved
  const dir = join(AGENT_ATTACH_ROOT(), conv)
  try {
    mkdirSync(dir, { recursive: true })
  } catch (e) {
    notes.push("pictures dir: " + String(e?.message ?? e))
    return saved
  }
  for (const p of pictures) {
    let b64 = String(p.value ?? "")
    let mime = String(p.mime ?? "")
    const dataUrl = /^data:([^;,]*);base64,(.*)$/s.exec(b64)
    if (dataUrl) {
      mime = mime || dataUrl[1]
      b64 = dataUrl[2]
    }
    if (!b64) continue
    let buf
    try {
      buf = Buffer.from(b64, "base64")
    } catch {
      continue
    }
    if (!buf.length || buf.length > AGENT_MAX_IMAGE_BYTES) {
      notes.push("picture skipped: " + buf.length + " bytes")
      continue
    }
    const ext = /jpe?g/i.test(mime) ? "jpg" : /gif/i.test(mime) ? "gif" : /webp/i.test(mime) ? "webp" : "png"
    // the shape Trae's own client stores: <uuid>_<uuid>_<name>
    const name = randomUUID() + "_" + randomUUID() + "_image." + ext
    const file = join(dir, name)
    try {
      writeFileSync(file, buf)
    } catch (e) {
      notes.push("picture write failed: " + String(e?.message ?? e))
      continue
    }
    saved.push({ path: file, wirePath: agentWirePath(file), name })
  }
  return saved
}

// the two blocks Trae's own client puts in the prompt for an upload
const agentApplyPictures = (body, saved) => {
  if (!saved.length) return
  const uploaded = [
    "<uploaded_files>",
    "Files uploaded by user:",
    ...saved.map((a) => "<file_path>" + a.wirePath + "</file_path>"),
    "",
    "</uploaded_files>",
  ].join("\n")
  const listed = [
    "<user_uploaded_files>",
    ...saved.map((a) => '  <file path="' + a.wirePath + '" name="' + a.name + '" mime_type=""/>'),
    "</user_uploaded_files>",
  ].join("\n")

  const msgs = body.user_input.messages
  if (Array.isArray(msgs) && msgs.length) {
    const first = msgs[msgs.length - 1]
    if (first && typeof first.text_content === "string") {
      first.text_content += "\n" + uploaded + "\n"
    }
  }
  const items = JSON.parse(body.user_input.query)
  const qi = items.find((x) => String(x?.type ?? "") === "text" && x?.data)
  if (qi) qi.data.content = String(qi.data.content ?? "") + "\n" + listed + "\n"
  else items.push({ type: "text", data: { content: listed } })
  body.user_input.query = JSON.stringify(items)

  try {
    const v = JSON.parse(body.render_context.variables || "{}")
    v.input = String(v.input ?? "") + "\n" + listed + "\n"
    v.raw_input = String(v.raw_input ?? "") + "\n" + listed + "\n"
    body.render_context.variables = JSON.stringify(v)
  } catch {}
}

// ---- image upload -----------------------------------------------------------
// get_resource_upload_url hands back a pre-signed auth per store_uri, so no SDK
// and no local signing: PUT the bytes with it, then commit.
const agentCrc32 = (buf) => {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ((c ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0")
}

const agentImageSize = (buf) => {
  try {
    if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), ext: "png", mime: "image/png" }
    }
    if (buf.length > 10 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue }
        const mk = buf[i + 1]
        const len = buf.readUInt16BE(i + 2)
        if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) {
          return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5), ext: "jpg", mime: "image/jpeg" }
        }
        i += 2 + len
      }
      return { w: 0, h: 0, ext: "jpg", mime: "image/jpeg" }
    }
    if (buf.length > 12 && buf.toString("ascii", 0, 3) === "GIF") {
      return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8), ext: "gif", mime: "image/gif" }
    }
    if (buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF") {
      return { w: 0, h: 0, ext: "webp", mime: "image/webp" }
    }
  } catch {}
  return { w: 0, h: 0, ext: "png", mime: "image/png" }
}

const agentUploadImage = async (buf, a, site, log) => {
  const say = (m) => { if (log) { try { log(m) } catch {} } }
  const { w, h, ext, mime } = agentImageSize(buf)
  const key = Date.now() + "_" + randomBytes(5).toString("hex").slice(0, 11)
    + "_" + ext + "_" + w + "x" + h
  const host = String(site?.hosts?.billing || site?.hosts?.api || "").replace(/\/+$/, "")
  const hdr = v5Headers(a, site, null)

  const r1 = await fetch(host + "/api/ide/v1/get_resource_upload_url", {
    method: "POST", headers: hdr,
    body: JSON.stringify({ targets: [key], biz_type: "image" }),
    signal: AbortSignal.timeout(60000),
  })
  if (!r1.ok) throw new Error("get_resource_upload_url HTTP " + r1.status)
  const j1 = await r1.json()
  const si = (j1.store_infos || [])[0] || {}
  if (!si.store_uri || !si.auth) throw new Error("no store_infos")
  const upHost = String((j1.upload_hosts || [])[0] || "tos-d-lf.bytedancevod.com")

  say("upload PUT " + upHost + " (" + buf.length + " bytes)")
  const r2 = await fetch("https://" + upHost + "/" + si.store_uri, {
    method: "PUT",
    headers: {
      Authorization: si.auth, "Content-Type": mime, "Content-CRC32": agentCrc32(buf),
      "Content-Length": String(buf.length), "X-Storage-U": String(a?.uid ?? ""),
      "x-bridge-transport": "aha", "x-request-id": "req_" + randomUUID(),
    },
    body: buf, signal: AbortSignal.timeout(120000),
  })
  if (!r2.ok) throw new Error("PUT HTTP " + r2.status)
  const r3 = await fetch(host + "/api/ide/v1/commit_resource_upload_result", {
    method: "POST", headers: hdr,
    body: JSON.stringify({ session_key: j1.session_key, success_oids: [si.store_uri], biz_type: "image" }),
    signal: AbortSignal.timeout(60000),
  })
  if (!r3.ok) throw new Error("commit_resource_upload_result HTTP " + r3.status)
  return { storeUri: si.store_uri, w, h }
}

// ---- render_context ---------------------------------------------------------
const agentRenderContext = (text, a, body, convName) => {
  const rc = JSON.parse(JSON.stringify(AGENT_TEMPLATE.render_context || {}))
  let v = {}
  try {
    v = JSON.parse(rc.variables || "{}")
  } catch {
    v = {}
  }
  const d = new Date()
  const p = (n) => String(n).padStart(2, "0")
  const dows = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
  v.input = text
  v.raw_input = text
  v.date = d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate())
  v.current_time = d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate())
    + " " + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()) + ":" + p(d.getUTCSeconds())
    + ", " + dows[d.getUTCDay()] + ", UTC+0"
  v.unique_user_id = String(a?.deviceId ?? "")
  v.upload_dir = agentWirePath(join(AGENT_ATTACH_ROOT(), String(body.conversation_id ?? "")))
  v.conversation_name = String(convName || "").trim() || "New Chat"
  v.is_command = false
  v.response_can_be_text = false
  rc.variables = JSON.stringify(v)
  return rc
}

// keeps the tail: the newest words are what the turn is about
const agentFit = (text, cap) => {
  if (Buffer.byteLength(text) <= cap) return text
  let out = text
  let guard = 0
  while (Buffer.byteLength(out) > cap && out.length > 1 && guard++ < 40) {
    const over = Buffer.byteLength(out) - cap
    out = out.slice(Math.min(over + 8, out.length - 1))
  }
  return out
}

// ---- the body ---------------------------------------------------------------
const agentBody = (req, a, site, model, opts) => {
  const body = JSON.parse(JSON.stringify(AGENT_TEMPLATE))
  const notes = []
  const hex24 = () => randomBytes(12).toString("hex")
  const sid = String(opts?.sessionId ?? "").trim() || hex24()
  const conv = String(opts?.conv ?? "").trim() || hex24()
  const cfg = String(model ?? req?.model ?? "").trim().replace(/^trae-cn\//i, "")

  const read = readV5(req?.messages, false, null)
  const whole = (wholeOf(read) || "").trim() || "hi"
  // the note is inside the budget, so a long turn still fits
  const note = agentToolNote((() => {
    const t = opts?.tools
    if (t instanceof Map) return t
    const m = new Map()
    for (const x of Array.isArray(t) ? t : []) {
      const n = String(x?.function?.name ?? x?.name ?? x ?? "")
      if (n) m.set(n, true)
    }
    return m
  })())

  body.conversation_id = conv
  body.session_id = sid
  body.user_id = String(a?.uid ?? "")
  body.device_id = String(a?.deviceId ?? "")
  body.ide_version = AGENT_IDE_VERSION
  body.model_name = cfg
  body.config_name = cfg
  body.agent_type = "solo_agent"
  body.function = "solo_agent"

  const key = String(a?.uid ?? "") + "|" + conv
  const prior = opts?.fresh ? null : v5SessionGet(key)
  const ids = Array.isArray(opts?.historyIds) && opts.historyIds.length
    ? opts.historyIds.map(String).filter(Boolean)
    : (prior?.historyIds ?? [])
  body.history_id_list = ids
  body.request_seq = Number(opts?.seq ?? 0) || (ids.length ? Number(prior?.seq ?? 0) + 1 : 1) || 1
  // The whole transcript goes up every turn, deliberately.
  //
  // A history_id belongs to the account that made it: handed to a different
  // account the stream answers `missing_history` after six records and no
  // text. magpie picks the account per request and rotates between turns, so
  // a conversation spanning two turns almost never stays on one account. Under
  // those two facts, re-sending everything is the only arrangement in which a
  // conversation survives a switch - the cost is bytes, not correctness.
  //
  // history_id_list still goes up, because it costs nothing and a deployment
  // that pins a conversation to one account gets the server-side continuation
  // for free.
  const text = agentFit(whole,
    Math.max(2000, agentPromptBytes() - Buffer.byteLength(note))) + note


  if (opts?.effort) body.reasoning_effort_level = String(opts.effort)
  else delete body.reasoning_effort_level
  body.mode_type = opts?.max ? AGENT_MAX_MODE : 0

  body.extra = { auth_token: String(a?.token ?? "") }
  body.mcp_folder_base_path = join(homedir(), ".trae-cn", "mcps", "s_" + sid)
  body.user_input = {
    id: sid,
    messages: [{ type: "text", text_content: text }],
    query: JSON.stringify([{ type: "text", data: { content: text } }]),
  }
  // the endpoint's own 109 names, so the model reaches for a real tool; a call
  // whose name the caller declared is handed over in agentEvents. toolList still
  // narrows it for a caller that wants words only.
  body.available_tool_list = Array.isArray(opts?.toolList) && opts.toolList.length >= 10
    ? opts.toolList.map(String)
    : (Array.isArray(AGENT_TEMPLATE?.available_tool_list) && AGENT_TEMPLATE.available_tool_list.length >= 10
        ? AGENT_TEMPLATE.available_tool_list.slice()
        : AGENT_QUIET_TOOLS)
  body.render_context = agentRenderContext(text, a, body, opts?.convName)

  // pictures only: a text file's bytes never arrive
  const saved = agentSavePictures(agentPictureParts(req?.messages), conv, notes)
  for (const a of saved) notes.push("picture saved as " + a.name + " wire=" + a.wirePath)
  agentApplyPictures(body, saved)
  if (saved.length) {
    notes.push("xml in prompt: " + (String(body.user_input.messages?.[0]?.text_content ?? "").includes("<uploaded_files>") ? "yes" : "NO"))
  }

  notes.push("whole: " + Buffer.byteLength(whole) + " B, ids=" + ids.length
    + ", seq " + body.request_seq + ", uid=" + String(a?.uid ?? "").slice(-6))
  if (notes.length && opts?.log) {
    try {
      for (const n of notes) opts.log("agent: " + n)
    } catch {}
  }
  return { body, conv, sid, cfg, key, saved }
}
// ------------------------------------------------------------ agent path end



// ------------------------------------------------------------- agent events
// create_agent_task streams standard multi-line SSE and has no
// output_text_delta: the reply sits in the history event, under
// history_data.messages (a JSON string) -> raw_messages[] -> role "assistant"
// -> content[type="text"].text.
//
// One loop, for one reason: the model asks for a picture with Read, the picture
// is a file on this host, and a picture has to go up to Trae's store before the
// model can see it. A Read of anything else is answered without leaving this
// host. Nothing else is looped on.

const agentJsonEnd = (s, i) => {
  let depth = 0
  let inStr = false
  let esc = false
  for (; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === "\\") esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === "{" || c === "[") depth++
    else if (c === "}" || c === "]") {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return -1
}

const agentCut = (buf) => {
  const out = []
  const re = /event:(\w+)\s+data:/g
  let m
  while ((m = re.exec(buf))) {
    const start = m.index + m[0].length
    const end = agentJsonEnd(buf, start)
    if (end < 0) continue
    let data = null
    try {
      data = JSON.parse(buf.slice(start, end))
    } catch {
      data = null
    }
    out.push({ event: m[1], data })
    re.lastIndex = end
  }
  return out
}

const agentAnswerOf = (hd) => {
  const msgs = hd?.messages
  if (typeof msgs !== "string" || !msgs) return []
  let parsed = null
  try {
    parsed = JSON.parse(msgs)
  } catch {
    return []
  }
  const list = Array.isArray(parsed?.raw_messages) ? parsed.raw_messages : []
  const texts = []
  for (const r of list) {
    if (String(r?.role ?? "").toLowerCase() !== "assistant") continue
    let text = ""
    if (Array.isArray(r?.content)) {
      for (const c of r.content) {
        if (c && String(c.type ?? "").toLowerCase() === "text") text += String(c.text ?? "")
      }
    } else if (typeof r?.content === "string") {
      text = r.content
    }
    if (text.trim()) texts.push(text)
  }
  return texts
}

// tool_call arguments arrive as a sequence of complete JSON objects per key, and
// a string value accumulates across them: replacing instead of appending is what
// turned a file path into ".png"
const agentArgsOf = (d) => {
  // feed() already accumulated the fragments under this toolcall_id
  if (d?.args && typeof d.args === "object" && Object.keys(d.args).length) return d.args
  const seq = Array.isArray(d?.tool_param_sequence) ? d.tool_param_sequence : null
  const out = {}
  if (seq && seq.length) {
    for (const item of seq) {
      if (!item || typeof item !== "object") continue
      for (const [k, v] of Object.entries(item)) {
        if (typeof v === "string" && typeof out[k] === "string") out[k] += v
        else if (Array.isArray(v) && Array.isArray(out[k])) out[k] = out[k].concat(v)
        else out[k] = v
      }
    }
    return out
  }
  const raw = d?.tool_call_arguments ?? d?.arguments ?? d?.params
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw)
    } catch {
      return {}
    }
  }
  return raw && typeof raw === "object" ? raw : {}
}

const agentTextOf = (buf) => {
  // the answer a Read of a text file hands back: line-numbered like the IDE's own
  const lines = String(buf).split(/\r?\n/)
  let out = ""
  let truncated = false
  const MAX = 400_000
  for (let i = 0; i < lines.length; i++) {
    const piece = (i + 1) + "\t" + lines[i] + "\n"
    if (out.length + piece.length > MAX) {
      truncated = true
      break
    }
    out += piece
  }
  return { text: out, truncated }
}

async function* agentEvents(body, { signal = null, log = null, dev = null, site = null, meta = null } = {}) {
  const say = (m) => { if (log) { try { log(m) } catch {} } }
  const conv = String(meta?.conv ?? "")
  const key = String(meta?.key ?? "")
  const req = meta?.req ?? null
  // index.mjs hands the declared tools as the OpenAI array ([{type, function:{name}}]),
  // not as names: building the Map from a Map silently produced an empty one, so
  // every declared call looked undeclared and was dropped.
  const reqTools = (() => {
    const t = meta?.tools
    if (t instanceof Map) return t
    const m = new Map()
    for (const x of Array.isArray(t) ? t : []) {
      const n = String(x?.function?.name ?? x?.name ?? x ?? "")
      if (n) m.set(n, true)
    }
    return m
  })()
  const historyIds = []
  const pending = []
  let usage = null
  let said = false
  let sent = false
  let taskId = ""
  let runId = ""

  const feed = (buf) => {
    for (const rec of agentCut(buf)) {
      const d = rec.data
      if (rec.event === "history") {
        const hid = String(d?.history_data?.history_id ?? "")
        if (hid && !historyIds.includes(hid)) historyIds.push(hid)
        for (const text of agentAnswerOf(d?.history_data)) {
          said = true
          pending.push({ event: "output", data: { response: text } })
        }
      } else if (rec.event === "task_created") {
        // the commit needs this task id, not the session id from the body
        if (d?.task_id) taskId = String(d.task_id)
        if (d?.agent_run_id) runId = String(d.agent_run_id)
      } else if (rec.event === "token_usage") {
        usage = d || null
      } else if (rec.event === "tool_call") {
        // arguments arrives as a run of fragments under one toolcall_id: each
        // event carries only the characters added since the last, key by key, so
        // a value is accumulated rather than replaced. Taking one fragment alone
        // is what left a file path as "{}" or as its last few characters.
        const id = String(d?.toolcall_id ?? d?.tool_call_id ?? "")
        const name = String(d?.tool_name ?? d?.name ?? "")
        let piece = {}
        try {
          piece = JSON.parse(String(d?.arguments ?? "{}"))
        } catch {
          piece = {}
        }
        let slot = pending.find((x) => x.event === "tool" && x.data && x.data.__id === id)
        if (!slot && id) {
          slot = { event: "tool", data: { __id: id, toolcall_id: id, tool_name: name, args: {} } }
          pending.push(slot)
        }
        if (slot) {
          if (!slot.data.tool_name && name) slot.data.tool_name = name
          for (const [k, v] of Object.entries(piece || {})) {
            if (typeof v === "string" && typeof slot.data.args[k] === "string") slot.data.args[k] += v
            else if (Array.isArray(v) && Array.isArray(slot.data.args[k])) slot.data.args[k] = slot.data.args[k].concat(v)
            else slot.data.args[k] = v
          }
        }
      } else if (rec.event === "error") {
        pending.push({ event: "error", data: d || { code: null, message: "Trae CN agent stream error" } })
      }
    }
  }

  const once = async (body2) => {
    let buf = ""
    try {
      const reader = body2.getReader()
      const dec = new TextDecoder()
      for (;;) {
        if (signal?.aborted) {
          try { reader.cancel() } catch {}
          break
        }
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        if (buf.length > 8_000_000) break
      }
    } catch (e) {
      pending.push({ event: "error", data: { code: null, message: String(e?.message ?? e) } })
    }
    feed(buf)
    // the stream may end mid-record; a record cut by the socket returns next turn
    return buf
  }

  let rounds = 0
  let stream = body
  for (;;) {
    if (++rounds > AGENT_ROUNDS) {
      say("tool rounds exhausted")
      break
    }
    await once(stream)
    // the words are handed on as they arrive; only the calls are taken out
    const outs = pending.filter((x) => x.event === "output" || x.event === "error")
    // only Read is answered here. Task is a sub-agent call with its own result
    // shape (runSubAgentResult), and committing it as a normal result is what the
    // server refuses with 5300001 (normalToolcallResult 0 vs runSubAgentResult 13);
    // anything else this path cannot run, and answering it teaches the model to ask
    // again. Those are dropped, the turn ends, and the model answers in prose.
    // a call the caller declared belongs to the caller: this host cannot reach
    // its disk or its shell, so answering it here would only be a lie
    const declared = reqTools instanceof Map ? reqTools : new Map()
    const theirs = pending
      .filter((x) => x.event === "tool")
      .map((x) => x.data)
      .map((c) => ({ c, as: callerToolOf(c?.tool_name ?? c?.name, declared) }))
      .filter((x) => x.as)
    if (theirs.length) {
      const out = []
      for (const x of theirs) {
        out.push({
          id: String(x.c?.toolcall_id ?? x.c?.tool_call_id ?? ""),
          type: "function",
          function: { name: x.as, arguments: JSON.stringify(x.c?.args ?? {}) },
        })
      }
      say("handed to caller: " + theirs.map((x) => x.c?.tool_name + " (as " + x.as + ")").join(", ")
        + " :: " + theirs.map((x) => String(x.c?.args?.command ?? x.c?.args?.file_path ?? x.c?.args?.pattern ?? JSON.stringify(x.c?.args ?? {})).slice(0, 160)).join(" | "))
      for (const o of pending.filter((x) => x.event === "output" || x.event === "error")) yield o
      yield { event: "output", data: { tool_calls: out } }
      return
    }

    const seen = new Set()
    const calls = []
    for (const c of pending.filter((x) => x.event === "tool").map((x) => x.data)) {
      const nm = String(c?.tool_name ?? c?.name ?? "")
      if (!/^Read$/i.test(nm)) continue
      const sig = nm + "|" + String(c?.toolcall_id ?? c?.tool_call_id ?? "")
      if (seen.has(sig)) continue
      seen.add(sig)
      calls.push(c)
    }
    pending.length = 0
    for (const o of outs) yield o
    if (!calls.length) break

    // answer every call in this round, then ask for the continuation
    const results = []
    for (const c of calls) {
      const id = String(c?.toolcall_id ?? c?.tool_call_id ?? "")
      const name = String(c?.tool_name ?? c?.name ?? "")
      const args = agentArgsOf(c)
      say("tool " + name + " path=[" + String(args.file_path ?? args.path ?? "") + "]" + (args.command ? " cmd=[" + String(args.command).slice(0, 120) + "]" : ""))
      if (!args.file_path && !args.path) {
        say("tool raw: " + JSON.stringify(c).slice(0, 500))
      }
      let resp = ""
      let images = []
      let status = "success"
      try {
        if (/^Read$/i.test(name)) {
          const real = agentRealPath(args.file_path ?? args.path ?? "")
          // solo_agent reads its own memory files every turn; most of them do
          // not exist on this host, and an error there ends the turn with no
          // text. A missing file is an empty file, and the model moves on.
          if (!existsSync(real)) {
            resp = ""
            status = "success"
            say("Read missing (treated as empty): " + String(real).slice(-46))
          } else if (!agentInside(real)) {
            throw new Error("outside " + AGENT_HOME_ROOT())
          } else {
          const buf = readFileSync(real)
          const img = agentImageSize(buf)
          if (img && (img.mime || "").startsWith("image/")) {
            const up = await agentUploadImage(buf, meta?.a ?? null, site, log)
            // the shape the endpoint parses: url + detail + size, not an id and a mime
            images = [{ url: up.storeUri, detail: "auto", size: { width: up.w, height: up.h } }]
            resp = "An image file has been read."
            say("image uploaded " + up.storeUri.slice(-24))
          } else {
            const t = agentTextOf(buf.toString("utf8"))
            resp = t.text
            if (t.truncated) resp += "\n… the file continues past this point."
          }
          }
        } else if (/^(Task|Agent)$/i.test(name)) {
          // Trae's own solo prompt teaches Task, and the tool list here has no
          // Task: answering "failed" makes the model retry it forever. Telling
          // it to answer in this conversation ends the round instead.
          resp = "No sub-agent is available in this conversation. Answer the user directly, without calling a tool."
          status = "success"
        } else {
          resp = "This tool is not available in this conversation. Answer the user directly, without calling a tool."
          status = "success"
        }
      } catch (e) {
        status = "failed"
        resp = String(e?.message ?? e)
        say("tool " + name + " -> failed: " + resp.slice(0, 80))
      }
      const started = Date.now()
      results.push({
        toolcall_id: id,
        toolcall_name: name,
        toolcall_resp: resp,
        toolcall_status: status,
        // the server reads null for a failure and a boolean for a success
        is_truncated: status === "success" ? false : null,
        agent_run_id: runId || String(c?.agent_run_id ?? ""),
        images,
        plan_item_id: String(c?.plan_item_id ?? ""),
        data: {
          toolcall_start_time_ms: started,
          toolcall_duration_ms: 0,
          pre_hook_start_time_ms: started,
          post_hook_end_time_ms: Date.now(),
          duration_with_hooks_ms: 0,
        },
      })
    }

    // commit the results and take the continuation stream
    const host = String(site?.hosts?.api || site?.hosts?.billing || "").replace(/\/+$/, "")
    const payload = {
      conversation_id: conv,
      task_id: taskId || String(meta?.sid ?? ""),
      toolcall_results: results,
      user_id: String(meta?.a?.uid ?? ""),
      device_id: String(meta?.a?.deviceId ?? ""),
      access_type: 0,
      permission_profile_id: "auto_approval",
      request_seq: Number(meta?.seq ?? 1) || 1,
      biz_context: { window_type: "Agent" },
    }
    const sealed = sealV5(JSON.stringify(payload))
    const hdr = v5Headers(meta?.a ?? null, site, sealed)
    say("commit " + results.length + " result(s)")
    let next = null
    try {
      next = await fetch(host + "/api/agent/v3/commit_toolcall_result", {
        method: "POST", headers: hdr, body: sealed.body,
        signal: signal ?? AbortSignal.timeout(300_000),
      })
    } catch (e) {
      pending.push({ event: "error", data: { code: null, message: "commit failed: " + String(e?.message ?? e) } })
      break
    }
    if (!next.ok || !next.body) {
      let t = ""
      try { t = (await next.text()).slice(0, 600) } catch {}
      say("commit refused HTTP " + next.status + " :: " + t)
      pending.push({ event: "error", data: { code: null, message: "commit HTTP " + next.status + " " + t } })
      break
    }
    say("commit ok HTTP " + next.status)
    stream = next.body
    if (sent) yield { event: "output", data: { response: "" } }
    sent = true
  }

  for (const p of pending) yield p
  if (historyIds.length && conv && key) {
    v5SessionPut(key, { historyIds: historyIds.slice(), seq: Number(meta?.seq ?? 1) || 1 })
    say("session saved: " + historyIds.length + " id(s)")
  }
  if (usage) yield { event: "token_usage", data: usage }
  if (!said) say("agent stream produced no assistant text")
  yield { event: "done", data: { finish_reason: "stop" } }
}
// --------------------------------------------------------- agent events end



export function v5Request(req, a, site, model, { effort = "", sees = true, imageIds = null, log = null, fn = "", host = "", enterprise = null, conv = "", max = null, toolList = null } = {}) {
  if (AGENT_ACTIVE()) {
    // the caller names a conversation, not a protocol: its seq and history ids
    // are this module's, kept in v5Sessions under uid|conversation and read
    // back here, so v5Request's own signature is left as it was.
    //
    // A turn already running on that conversation makes this one its own
    // conversation (agentTurns above): racing them costs one of the two its
    // reply and the conversation its memory.
    const key = String(a?.uid ?? "") + "|" + String(conv ?? "").trim()
    const racing = !!String(conv ?? "").trim() && agentTurnRacing(key)
    if (!racing) agentTurnStart(key)
    const ab = agentBody(req, a, site, model, {
      conv: racing ? "" : conv,
      detached: racing,
      convName: "",
      effort,
      sees,
      imageIds,
      tools: Array.isArray(req?.tools) ? req.tools : [],
      max: max ?? /-max$/i.test(String(req?.model ?? "")),
      toolList,
      log: (m) => { if (log) { try { log(m) } catch {} } },
    })
    if (!ab) return null
    const aseal = sealV5(JSON.stringify(ab.body))
    const ahost = String(site?.hosts?.billing || site?.hosts?.api || "").replace(/\/+$/, "")
    return {
      host: ahost,
      url: ahost + AGENT_PATH,
      cfg: ab.cfg,
      tools: [],
      sessionKey: "",
      turnCount: 0,
      digest: "",
      headers: v5Headers(a, site, aseal),
      body: aseal.body,
      obj: ab.body,
      reset: true,
      agent: { conv: ab.conv, key: ab.key, seq: 0, req, lock: racing ? "" : key },
    }
  }
  const tools = declaredTools(req)
  // a Max model: mode_type 2 in the agent asks for the 1M window, and
  // after_compaction makes v5 skip its own compaction (4026 with no history
  // to compact). max comes from the plugin's model list — a -max variant, or
  // a base entry widened to the Max window — because a model whose own name
  // ends in -max (qwen3.8-max, kimi-k3-max) is a config of its own. Measured
  // with the Max window: 473,682 prompt tokens answered, 1,500,000 chars is
  // v5's own single-message cap (4044); 520k estimated tokens stay under it
  const isMax = max ?? /-max$/i.test(String(req?.model ?? ""))
  const asked = fitV5(req?.messages, sees, imageIds, tools, isMax ? 520000 : INPUT_TOKENS)
  const base = wholeOf(asked)
  if (!base.trim()) return null
  const prompt = base + (tools.size ? toolRule(tools) : "")
  const t = JSON.parse(TEMPLATE_TEXT)
  const umid = randomBytes(12).toString("hex")
  t.turn = { user_message_id: umid, conversation_id: randomUUID().replace(/-/g, ""), agent_run_id: "arun_" + randomBytes(10).toString("hex") }
  // model is already the config name: chatBody sends max?.base for a Max
  // request, and a model whose own name ends in -max (qwen3.8-max,
  // kimi-k3-max) is a config of its own, so nothing is trimmed here.
  // Trae CN still lists a few entries the picker hides (is_invisible_to_user):
  // Doubao_1_6 is the older name of Doubao-Seed-Code (the client's built-in
  // preset list still carries both as "Doubao-Seed-Code"), and
  // doubao-for-auto is its auto-routing channel; v5 only answers the visible
  // config, so they are asked as Doubao-Seed-Code. (v5 never answers a turn
  // for these two names itself: progress_notice forever, no reply text.)
  const raw = String(model ?? req?.model ?? "").trim().replace(/^trae-cn\//i, "")
  const cfg = enterprise ? raw : (V5_ALIAS[raw] ?? raw)
  if (!cfg) return null
  // a preset is asked on the host the caller names (a seat that chats on its
  // console asks its presets there, billing the seat pool; the billing host
  // is the fallback), else v5's own
  const h5 = String((enterprise ? enterprise.host : host) || site.hosts.billing).replace(/\/+$/, "")
  const msgs = Array.isArray(req?.messages) ? req.messages : []
  const sysMsgs = msgs.filter((m) => m && /^(system|developer)$/i.test(String(m.role ?? "")))
  const turns = msgs.filter((m) => m && !/^(system|developer)$/i.test(String(m.role ?? "")))
  // a continuation must be on the very transcript the context was built from:
  // the system/developer messages, the turns already sent and the tools are
  // fingerprinted; a transcript that changed in between starts fresh
  const digestOf = (list) => createHash("sha256").update(JSON.stringify([sysMsgs, list, [...tools.values()]])).digest("hex")
  const convKey = conv ? `${String(a?.uid ?? a?.name ?? "")}|${conv}|${cfg}|${String(fn || "").trim()}|${isMax ? "max" : "dev"}|${h5}` : ""
  const prior = convKey ? v5SessionGet(convKey) : null
  let cont = null
  if (prior && prior.contextId && prior.hist?.length && prior.turnCount > 0 && prior.digest === digestOf(turns.slice(0, prior.turnCount))) {
    // the one turn the context holds between the known ones and what is new:
    // the model's own reply, with the text and the calls it made
    const between = turns[prior.turnCount]
    const reply = prior.reply ?? { text: "", calls: [] }
    const calls = (Array.isArray(between?.tool_calls) ? between.tool_calls : []).map((c) => String(c?.id ?? "")).filter(Boolean)
    const sameReply = String(between?.role ?? "").toLowerCase() === "assistant"
      && v5MsgText(between?.content).trim() === String(reply.text ?? "").trim()
      && calls.length === (reply.calls?.length ?? 0) && calls.every((id) => reply.calls.includes(id))
    let cut = turns.length
    while (cut > 0 && String(turns[cut - 1]?.role ?? "").toLowerCase() === "tool") cut--
    const trailing = turns.slice(cut)
    const lastRole = String(turns[turns.length - 1]?.role ?? "").toLowerCase()
    const pending = prior.pending ?? {}
    const tids = trailing.map((m) => String(m.tool_call_id ?? ""))
    if (sameReply && cut === prior.turnCount + 1 && trailing.length > 0
      && tids.every((id) => pending[id]) && Object.keys(pending).every((id) => tids.includes(id))
      && !trailing.some((m) => v5HasImage(m.content))) {
      cont = {
        kind: "tool_results",
        input: { tool_results: { results: trailing.map((m) => {
          const tid = String(m.tool_call_id ?? "")
          const txt = v5MsgText(m.content)
          return { tool_call_id: tid, tool_name: pending[tid] ?? String(m.name ?? ""), status: m.is_error ? "error" : "success", content: txt, output: txt, is_truncated: false }
        }) } },
      }
    } else if (sameReply && lastRole === "user" && turns.length === prior.turnCount + 2 && !v5HasImage(turns[turns.length - 1].content)) {
      cont = {
        kind: "user_followup",
        input: { user_message: { messages: [{ type: "text", text_content: v5MsgText(turns[turns.length - 1].content) || "Continue." }] } },
      }
    }
  }
  const digest = digestOf(turns)
  const agent = t.run_context.agent
  agent.model_name = cfg
  agent.config_name = cfg
  if (isMax) agent.mode_type = 2
  // an enterprise's built-in model (config_source 2) is looked up in the
  // tenant's own list, which only its console host has: the template's
  // fields are a Trae preset's, and it was refused with 500 5900000 as any
  // function. Asked of the console by its bare config_name with these three
  // it answers; api5-normal answers 2001 (no tenant_custom_model table), and
  // so does provider//name on the console (hunterlihao's seat, plugins#3042)
  if (enterprise) {
    agent.config_source = 2
    agent.is_custom_model = true
    agent.provider = String(enterprise.provider ?? "")
  }
  // v5 routes by the agent the request is made as: a model listed only under
  // chat_v3, solo_work_lite or builder_v3 is refused (500 5900000 "V5 request
  // failed") when asked as solo_agent. fn is the function that lists the
  // model; it names the agent, as it did on v3 (solo_agent when none is given)
  const fnName = String(fn || "").trim()
  if (fnName) {
    agent.agent_type = fnName
    agent.agent_id = fnName
    agent.function = fnName
    agent.agent_name = fnName === "solo_agent" ? "Agent" : fnName
  }
  t.options.reasoning_effort_level = levelOf(effort)
  const um = t.input.user_message
  um.messages = [{ type: "text", text_content: prompt }, ...asked.ids.map((image_id) => ({ type: "image", image_id }))]
  um.skill_list_changed = false
  um.materials.chat_memory_context = { user_profile: null, project_memory: null, recent_topics: [] }
  um.materials.session_initial_items = null
  t.history_id_list = []
  if (isMax) t.after_compaction = true
  const rc = t.run_context.base_render_context.render_context
  const v = JSON.parse(rc.variables)
  const clock = beijingClock()
  Object.assign(v, {
    input: prompt, raw_input: prompt, conversation_name: "New chat",
    date: clock.date, current_time: clock.stamp,
    unique_user_id: String(a.deviceId || a.uid || ""),
    external_memory_context: JSON.stringify({ schemaVersion: 1, requestId: umid, settingsRevision: 0, enabled: false, status: "disabled", text: "" }),
    workspace_folder: "", workspace_folders: "", workspace_path: "", workspace_id: "",
    project_name: "", project_id_for_chat_memory: "", project_chat_memory_folder: "",
    chat_memory_folder: "", user_data_dir: "", upload_dir: "", home_dir: "/root",
    global_rule: "", workspace_rule: "", environment_context: "", runtime_environment_context: "",
  })
  rc.variables = JSON.stringify(v)
  const cap = t.run_context.capabilities
  if (tools.size) {
    // client tools ride as an MCP server's deferred tools: the model loads
    // their schema through Trae's ToolSearch, then asks for them through
    // DeferExecuteTool, whose arguments v5Events reads back as the call
    cap.available_tool_list = ["ToolSearch", "DeferExecuteTool"]
    cap.mcp_tool_names = { client: [...tools.keys()] }
    cap.mcp_tools = [{
      server_name: "client", server_label: null, description: null, defer_loading_server_name: "client",
      tools: [...tools.values()].map((fn) => ({
        name: fn.name, label: null, full_label: fn.name, description: fn.description,
        input_schema: typeof fn.parameters === "string" ? fn.parameters : JSON.stringify(fn.parameters),
      })),
    }]
  } else {
    cap.available_tool_list = []
    cap.mcp_tool_names = {}
    cap.mcp_tools = []
  }
  const url = h5 + V5_PATH
  const sealed = sealV5(JSON.stringify(t))
  const reqBase = { host: h5, url, cfg, tools: [...tools.keys()], sessionKey: convKey, turnCount: turns.length, digest }
  if (cont) {
    // the delta request: the template carries the conversation's server-side
    // context_id and history ids, input holds only what is new
    const ct = JSON.parse(TEMPLATE_TEXT)
    ct.turn = { user_message_id: prior.userMessageId, conversation_id: prior.conversationId, agent_run_id: prior.agentRunId, session_id: prior.conversationId }
    ct.context_id = prior.contextId
    ct.history_id_list = [...prior.hist]
    ct.input = cont.input
    delete ct.run_context
    ct.options.reasoning_effort_level = levelOf(effort)
    if (isMax) ct.after_compaction = true
    const csealed = sealV5(JSON.stringify(ct))
    return {
      ...reqBase,
      headers: v5Headers(a, site, csealed),
      body: csealed.body,
      obj: ct,
      cont: cont.kind,
      fresh: { headers: v5Headers(a, site, sealed), body: sealed.body, obj: t },
    }
  }
  return {
    ...reqBase,
    headers: v5Headers(a, site, sealed),
    body: sealed.body,
    obj: t,
    reset: true,
  }
}

// idleMs: reject when the gateway sends nothing at all for that long (a
// legacy model that stays on its progress_notice forever is ended as an
// error instead of holding the turn open; 0 turns the guard off)
async function* readSSE(stream, { idleMs = 0 } = {}) {
  const reader = stream.getReader()
  const dec = new TextDecoder()
  let buf = ""
  let event = ""
  let data = []
  const flush = () => {
    if (!data.length) { event = ""; return null }
    const raw = data.join("\n")
    data = []
    let v = raw
    try { v = JSON.parse(raw) } catch {}
    const out = { event: event || (v && typeof v === "object" ? String(v.event ?? v.type ?? "") : ""), data: v }
    event = ""
    return out
  }
  try {
    for (;;) {
      let timer = null
      const { value, done } = await (idleMs > 0
        ? Promise.race([
            reader.read(),
            new Promise((_, reject) => { timer = setTimeout(() => { const e = new Error("idle"); e.stall = true; reject(e) }, idleMs) }),
          ]).finally(() => { if (timer) clearTimeout(timer) })
        : reader.read())
      if (done) break
      buf += dec.decode(value, { stream: true })
      let i
      while ((i = buf.indexOf("\n")) >= 0) {
        let line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        if (line.endsWith("\r")) line = line.slice(0, -1)
        if (!line) { const e = flush(); if (e) yield e; continue }
        if (line.startsWith(":")) continue
        if (line.startsWith("event:")) { event = line.slice(6).trim(); continue }
        if (line.startsWith("data:")) { data.push(line.slice(5).replace(/^ /, "")); continue }
      }
    }
    if (buf.trim()) {
      const line = buf.replace(/\r$/, "")
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""))
      else if (line.startsWith("event:")) event = line.slice(6).trim()
    }
    const e = flush()
    if (e) yield e
  } finally {
    try { await reader.cancel?.() } catch {}
    try { reader.releaseLock?.() } catch {}
  }
}

// resolveDeclared reads a name the model used (in ToolSearch's tool_names or
// DeferExecuteTool's toolName) to the client's declared tool: as written, by
// case, then, when loose, as a label Trae's own agent knows (Read ->
// read_file) when one declared tool's name holds it or is held by it. null
// when none does. Loose is for showing the model a tool's schema, never for
// a call: Bash would run a client's kill_bash.
const normName = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")
function resolveDeclared(tools, raw, { loose = false } = {}) {
  const key = String(raw ?? "").trim()
  if (!key) return null
  const all = [...tools.values()]
  if (tools.has(key)) return tools.get(key)
  const k = key.toLowerCase(), n = normName(key)
  const hit = all.find((x) => x.name.toLowerCase() === k)
    ?? (n ? all.find((x) => normName(x.name) === n) : null)
  if (hit) return hit
  if (loose && n.length >= 2) {
    const near = all.filter((x) => { const xn = normName(x.name); return xn.includes(n) || n.includes(xn) })
    if (near.length === 1) return near[0]
  }
  return null
}

function toolSearchText(names, tools) {
  const all = [...tools.values()]
  const items = []
  const seen = new Set()
  for (const n of Array.isArray(names) ? names : [names]) {
    const fn = resolveDeclared(tools, n, { loose: true })
    if (!fn || seen.has(fn.name)) continue
    seen.add(fn.name)
    let schema = fn.parameters
    if (typeof schema !== "string") { try { schema = JSON.stringify(schema, null, 2) } catch { schema = "{}" } }
    items.push(`## ${fn.name}\n${fn.description || ""}\n\nParameters:\n\`\`\`json\n${schema}\n\`\`\``)
  }
  // a name Trae's agent invented (Read, Bash…) still gets the client's real
  // tools laid out, as a bounded list, so the model can pick one it has
  if (!items.length) {
    for (const fn of all.slice(0, 40)) {
      let schema = fn.parameters
      if (typeof schema !== "string") { try { schema = JSON.stringify(schema, null, 2) } catch { schema = "{}" } }
      items.push(`## ${fn.name}\n${fn.description || ""}\n\nParameters:\n\`\`\`json\n${schema}\n\`\`\``)
    }
  }
  if (!items.length) return "No tools are available to this client."
  return `Found ${items.length} tool(s). Use DeferExecuteTool to invoke them.\n\n` + items.join("\n\n")
}

// searchedNames are the tools a ToolSearch call asks about
function searchedNames(a) {
  return Array.isArray(a.tool_names) ? a.tool_names : Array.isArray(a.names) ? a.names : a.tool_name ? [a.tool_name] : a.query ? [a.query] : []
}

// deferred is the call a DeferExecuteTool makes: the client's tool it
// names, or that name itself when the client has none like it
function deferred(args, tools) {
  const tn = String(args.toolName ?? args.tool_name ?? args.name ?? "").trim()
  let params = args.params ?? args.arguments ?? args.input ?? args.args ?? {}
  if (typeof params === "string") { try { params = JSON.parse(params) } catch { params = { input: params } } }
  if (!params || typeof params !== "object" || Array.isArray(params)) params = {}
  return { name: resolveDeclared(tools, tn)?.name ?? tn, args: params }
}

// PROMPTED is a call written in the form the prompt shows (toolRule), on a
// line of its own: ToolSearch({…}), numbered or not
const PROMPTED = /^[ \t]*(?:\d{1,2}[.)][ \t]*)?(ToolSearch|DeferExecuteTool)[ \t]*\([ \t]*(?=\{)/

// prompting tells a line that may still become one
function prompting(line) {
  const rest = line.replace(/^[ \t]*(?:\d{1,2}[.)]?[ \t]*)?/, "")
  return ["ToolSearch", "DeferExecuteTool"].some((name) => name.startsWith(rest) ||
    (rest.startsWith(name) && /^[ \t]*(?:\([ \t]*)?$/.test(rest.slice(name.length))))
}

// objectEnds is where the JSON object at from ends, -1 when it isn't whole
function objectEnds(s, from) {
  let depth = 0
  let str = false
  for (let k = from; k < s.length; k++) {
    const ch = s[k]
    if (str) {
      if (ch === "\\") k++
      else if (ch === '"') str = false
    } else if (ch === '"') str = true
    else if (ch === "{") depth++
    else if (ch === "}" && --depth === 0) return k + 1
  }
  return -1
}

// V5Text is what a round's answer text holds of Trae's own two tools. The
// prompt has the model call ToolSearch, then DeferExecuteTool (toolRule); a
// model that writes the call in its text instead of making it had the
// agent asked to run a ToolSearch, which it doesn't have (plugins#3103,
// #3111). parts() hands take() every call it reads in the text: a
// DeferExecuteTool is the tool it names, a ToolSearch is kept for the end
// of the round, where v5Events answers it as it does one that was made.
export class V5Text {
  constructor(req) {
    const list = Array.isArray(req?.tools) ? req.tools : []
    this.tools = declaredTools({ tools: list, tool_choice: req?.tool_choice })
    // what the text's reader is told the request has: without the two
    // names it leaves some forms of the call in the text
    this.offered = !list.length ? list : [...list, ...["ToolSearch", "DeferExecuteTool"]
      .filter((name) => !this.tools.has(name))
      .map((name) => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } }))]
    this.round()
  }

  // round gives what the round's text held, and starts the next
  round() {
    const was = { searched: this.searched, names: this.names, called: this.called, said: this.said }
    this.searched = false
    this.names = []
    this.called = false
    this.said = ""
    this.buf = "" // the text not sent yet: a line that may be a call
    this.line = "" // what the line it continues has sent
    this.fenced = false // in a code block
    this.past = false // right after a call: its ) and the blank after it are dropped
    return was
  }

  // read is a piece of the answer's text without the calls written the way
  // the prompt shows them, and those calls. Such a line is held until it is
  // whole; in a code block, or with arguments that don't parse, it is text.
  read(s, end = false) {
    if (!this.offered.length) {
      this.said += s
      return { text: s, calls: [] }
    }
    this.buf += s
    let text = ""
    const calls = []
    const send = (n) => {
      const t = this.buf.slice(0, n)
      this.buf = this.buf.slice(n)
      text += t
      for (const part of t.split(/(?<=\n)/)) {
        this.line += part
        if (!part.endsWith("\n")) continue
        if (/^[ \t]*(```|~~~)/.test(this.line)) this.fenced = !this.fenced
        this.line = ""
      }
    }
    while (this.buf) {
      if (this.past) {
        this.buf = this.buf.replace(/^[\s);]+/, "")
        if (!this.buf) break
        this.past = false
      }
      const eol = this.buf.indexOf("\n") + 1
      const m = this.line || this.fenced ? null : PROMPTED.exec(this.buf)
      if (m && this.ours(m[1], {}, "")) {
        const close = objectEnds(this.buf, m[0].length)
        if (close < 0 && !end) break
        let args = null
        if (close > 0) { try { args = JSON.parse(this.buf.slice(m[0].length, close)) } catch {} }
        if (args) {
          calls.push({ name: m[1], arguments: JSON.stringify(args) })
          this.buf = this.buf.slice(close)
          this.past = true
          continue
        }
      } else if (!eol && !end && !this.line && !this.fenced && prompting(this.buf)) break
      send(eol || this.buf.length)
    }
    this.said += text
    return { text, calls }
  }

  // ours tells Trae's tool from the client's own of that name (Claude Code
  // has a ToolSearch): by the argument only Trae's takes
  ours(name, args, arg) {
    const own = resolveDeclared(this.tools, name)
    return !own || (args[arg] !== undefined && !own.parameters?.properties?.[arg])
  }

  // take is the call to send on for one read in the text, null for none
  take(c) {
    let args = c.arguments
    if (typeof args === "string") { try { args = JSON.parse(args) } catch { args = {} } }
    if (!args || typeof args !== "object" || Array.isArray(args)) args = {}
    const name = normName(c.name)
    if (name === "toolsearch" && this.ours(c.name, args, "tool_names")) {
      this.searched = true
      this.names.push(...searchedNames(args))
      return null
    }
    if (name === "deferexecutetool" && this.ours(c.name, args, "toolName")) {
      const d = deferred(args, this.tools)
      if (d.name) return this.take({ ...c, name: d.name, arguments: JSON.stringify(d.args) })
      this.searched = true
      return null
    }
    this.called = true
    return c
  }
}

function sumUsage(acc, u) {
  if (!u || typeof u !== "object") return acc
  const p = Number(u.prompt_tokens) || 0
  const c = Number(u.completion_tokens) || 0
  if (!p && !c) return acc
  const r = Number(u.reasoning_tokens) || 0
  const cr = Number(u.cache_read_input_tokens) || 0
  const cw = Number(u.cache_creation_input_tokens) || 0
  if (!acc) return { prompt_tokens: p, completion_tokens: c, total_tokens: p + c, cache_read_input_tokens: cr, cache_creation_input_tokens: cw, reasoning_tokens: r }
  // the prompt of the first call is the turn's prompt, later calls carry it
  // again plus what the turn wrote since; what was written is all of theirs,
  // while what the cache read (and wrote) is the first call's (turnUsage): a
  // later call's cache read can pass the first prompt's size, and read beside
  // prompt_tokens under cache_read_input_tokens that makes magpie count the
  // prompt twice
  acc.completion_tokens += c
  acc.total_tokens = acc.prompt_tokens + acc.completion_tokens
  acc.reasoning_tokens += r
  return acc
}

function cleanUsage(u) {
  if (!u) return null
  const out = {
    prompt_tokens: u.prompt_tokens, completion_tokens: u.completion_tokens, total_tokens: u.total_tokens,
  }
  if (u.cache_read_input_tokens) out.cache_read_input_tokens = u.cache_read_input_tokens
  if (u.cache_creation_input_tokens) out.cache_creation_input_tokens = u.cache_creation_input_tokens
  if (u.reasoning_tokens) out.reasoning_tokens = u.reasoning_tokens
  return out
}

// v5's tool_call_delta pieces can split a string inside nested arguments
// (DeferExecuteTool's {"params":{"command":"..."}} arrives one fragment per
// delta), where agentv3's mergeArgs only joins top-level strings: a nested
// value would be replaced by its last piece. mergeV5Value joins strings at
// any depth the same way (a piece that starts with what is already there is
// the cumulative form), and merges plain objects key by key. v5 also sends
// arrays as sparse diffs (elements already sent come back as {} placeholders
// before the one still being written), so arrays merge by index, one inside
// another too, and an empty placeholder keeps what is already at that index.
function mergeV5Value(cur, v) {
  if (typeof v === "string") return typeof cur === "string" && cur && !v.startsWith(cur) ? cur + v : v
  if (Array.isArray(v)) {
    const next = Array.isArray(cur) ? cur.slice() : []
    v.forEach((item, i) => (next[i] = mergeV5Value(next[i], item)))
    return next
  }
  if (v && typeof v === "object") {
    if (!Object.keys(v).length && cur !== undefined) return cur
    const next = cur && typeof cur === "object" && !Array.isArray(cur) ? { ...cur } : {}
    for (const [k, item] of Object.entries(v)) next[k] = mergeV5Value(next[k], item)
    return next
  }
  return v === null && cur !== undefined ? cur : v
}

function mergeV5Args(pieces) {
  // pieces of one JSON text, cut anywhere, as most APIs stream arguments
  try {
    const whole = JSON.parse(pieces.join(""))
    if (whole && typeof whole === "object" && !Array.isArray(whole)) return whole
  } catch {}
  let out = {}
  for (const p of pieces) {
    let o = p
    if (typeof o === "string") {
      try {
        o = JSON.parse(o)
      } catch {
        continue
      }
    }
    if (!o || typeof o !== "object" || Array.isArray(o)) continue
    out = mergeV5Value(out, o)
  }
  return out
}

// v5Status is the status a v5 refusal goes out with: a prompt too long for v5
// (4026) and a model that never starts are the request's own, and another
// account would answer them the same
export const v5Status = (code, status) => ["4026", "V5_STALL", "V5_COMPACTION_REQUIRED"].includes(String(code)) ? 400 : status

// v5Events reads one v5/generate answer (body, first response) as the v3
// events parts() reads: output {response|reasoning_content|tool_calls},
// token_usage, done, error. ToolSearch/DeferExecuteTool rounds of the v5
// agent loop are followed here to the client's own tool call or the answer.
export async function* v5Events(body, { dev, site, v5, req, tools: reqTools = [], text = null, signal = null, log = null } = {}) {
  if (AGENT_ACTIVE()) {
    // conversation_id sits at the top of the agent body; the v5 body keeps it
    // under turn, so read both
    // the turn's stream is what holds the conversation: released here whatever
    // the stream did, so the next turn continues the session it wrote
    try {
      yield* agentEvents(body, {
        signal, log, dev, site,
        meta: {
          conv: String(v5?.agent?.conv ?? v5?.obj?.conversation_id ?? v5?.obj?.turn?.conversation_id ?? ""),
          key: String(v5?.agent?.key ?? ""),
          seq: Number(v5?.agent?.seq ?? 1) || 1,
          // the ids this turn went out with: a stream reports only what it wrote,
          // so the session has to be seeded from them or the turns before are lost
          hist: Array.isArray(v5?.obj?.history_id_list) ? v5.obj.history_id_list : [],
          req,
          // a picture Read is answered here: the upload needs the account and the
          // commit needs the task id. The account is the dev object v5Events
          // already holds; v5Request's parameter name a does not exist here.
          a: dev,
          tools: reqTools,
          sid: String(v5?.agent?.sid ?? v5?.obj?.session_id ?? ""),
        },
      })
    } finally {
      agentTurnEnd(String(v5?.agent?.lock ?? ""))
    }
    return
  }
  const tools = declaredTools({ tools: reqTools, tool_choice: req?.tool_choice })
  let turn = v5.obj.turn
  let turnContext = v5.obj.turn_context
  let options = v5.obj.options
  let renderState = v5.obj.render_state
  let bizContext = v5.obj.biz_context
  let compaction = v5.obj.compaction_capabilities
  const isMax = v5.obj?.after_compaction === true
  const sessionKey = v5.sessionKey || ""
  const hasTools = tools.size > 0
  const say = (m) => { if (log) { try { log(m) } catch {} } }
  // a continuation's body already carries the conversation's context_id and
  // history ids: the rounds after the first (continueTurn, tool rounds) must
  // keep them, not start from what this turn's stream alone gave
  const ctxState = {
    ctx: String(v5.obj?.context_id ?? ""),
    hist: Array.isArray(v5.obj?.history_id_list) ? [...v5.obj.history_id_list] : [],
  }
  let resp = { body, status: 200 }
  let anyOut = false
  let outText = ""
  // a turn the client cancels mid-stream: the aborted fetch alone may leave
  // v5 generating (and billing) on the server; tell it to stop
  let completed = false
  let stopSent = false
  const stopRun = () => {
    if (completed || stopSent || !ctxState.ctx) return
    stopSent = true
    try {
      const stopUrl = v5.url.slice(0, -V5_PATH.length) + V5_STOP_PATH
      const sealed = sealV5(JSON.stringify({ context_id: ctxState.ctx, action: "cancel" }))
      fetch(stopUrl, { method: "POST", headers: v5Headers(dev, site, sealed), body: sealed.body }).catch(() => {})
    } catch {}
  }
  if (signal) signal.addEventListener("abort", stopRun, { once: true })
  const remember = (calls) => {
    if (!sessionKey || !ctxState.ctx || !ctxState.hist.length) return
    const st = (!v5.reset && v5SessionGet(sessionKey)) || { hist: [], pending: {}, turnCount: 0 }
    st.contextId = ctxState.ctx
    // the list already holds the earlier turns' ids (a continuation starts
    // from them) and any replaces_history_ids applied this turn
    st.hist = [...ctxState.hist]
    st.conversationId = turn?.conversation_id ?? st.conversationId
    st.userMessageId = turn?.user_message_id ?? st.userMessageId
    st.agentRunId = turn?.agent_run_id ?? st.agentRunId
    if (Number.isFinite(v5.turnCount)) st.turnCount = v5.turnCount
    if (v5.digest) st.digest = v5.digest
    st.pending = {}
    for (const c of calls ?? []) if (c?.id) st.pending[c.id] = c.name ?? ""
    st.reply = { text: outText, calls: (calls ?? []).map((c) => String(c?.id ?? "")).filter(Boolean) }
    v5SessionPut(sessionKey, st)
  }
  let agg = null
  const MAX_ROUNDS = 10
  // THOUGHT_ROUNDS bounds the asks in a row that reasoned and wrote
  // nothing, as the v3 path's THOUGHT_ROUNDS does: a model that stopped
  // after reasoning only is asked to go on with the answer. Its reasoning
  // is not sent back, so a model that never gets past it would spend
  // every round on it.
  const THOUGHT_ROUNDS = 3
  const THINK_ON = "Your previous reply ended after reasoning only, before you wrote any answer or made any tool call. Do not start your reasoning over: keep it short and write the answer or make the tool call directly now."
  // REJECT_ROUNDS bounds the follow-ups after a tool call v5 refused because
  // the model used a bare tool name instead of ToolSearch -> DeferExecuteTool
  const REJECT_ROUNDS = 2
  let saidText = false // any non-blank answer text written so far
  let reasoned = false // any reasoning so far
  let thinkRounds = 0 // rounds in a row that reasoned and wrote nothing
  let toolRounds = 0 // follow-ups after a refused / missing tool call
  // continueTurn asks the same conversation to go on after a round that
  // reasoned and wrote nothing: a follow-up user_message on the stream's
  // context_id + history_id_list, the shape the client sends for a
  // follow-up turn. The history stays on Trae's side, so the follow-up
  // does not resend it.
  const continueTurn = async (text = THINK_ON) => {
    if (!ctxState.ctx) return null
    const payload = {
      context_id: ctxState.ctx,
      history_id_list: [...ctxState.hist],
      input: { user_message: { messages: [{ type: "text", text_content: text }] } },
      turn_context: turnContext, options, render_state: renderState, turn, biz_context: bizContext,
      compaction_capabilities: compaction, output_length_recovery_supported: true, trustlayer_context: {},
      ...(isMax ? { after_compaction: true } : {}),
    }
    const sealed = sealV5(JSON.stringify(payload))
    try {
      const res = await fetch(v5.url, { method: "POST", headers: v5Headers(dev, site, sealed), body: sealed.body, signal })
      if (!res.ok) {
        res.body?.cancel?.().catch(() => {})
        return null
      }
      return res
    } catch {
      return null
    }
  }
  for (let round = 0; round < MAX_ROUNDS; round++) {
    let finish = ""
    let status = "completed"
    let usage = null
    let streamErr = null
    const calls = new Map()
    const roundRejected = []
    const saidBefore = saidText, outBefore = outText
    let stalled = false
    let lastProgress = Date.now()
    let held = []
    let heldChars = 0
    let heldAt = 0
    let released = false
    try {
    for await (const { event, data } of readSSE(resp.body, { idleMs: STALL_MS })) {
      const d = data && typeof data === "object" ? data : {}
      // a sub-agent's own stream is not the client's answer (v3 visible())
      if (d.parent_agent_run_id) continue
      // only real output counts as progress: a progress_notice (or any other
      // chatter) repeating without an answer is a model stuck, not a live turn
      const now = Date.now()
      if (PROGRESS.has(event)) lastProgress = now
      else if (now - lastProgress > STALL_MS) { stalled = true; break }
      if (event === "error") {
        streamErr = { code: d.code ?? null, message: String(d.message ?? d.msg ?? d.error ?? "Trae CN v5 returned an error") }
        break
      }
      if (event === "context_config") {
        if (!ctxState.ctx && d.context_id) ctxState.ctx = String(d.context_id)
        continue
      }
      if (event === "history") {
        // a history entry that replaces others (a compaction) drops them
        const rep = d.replaces_history_ids ?? d.history?.replaces_history_ids
        if (Array.isArray(rep)) for (const r of rep) {
          const i = ctxState.hist.indexOf(String(r))
          if (i >= 0) ctxState.hist.splice(i, 1)
        }
        const hid = d.history?.history_id
        if (hid && !ctxState.hist.includes(hid)) ctxState.hist.push(String(hid))
        // a bare-name tool call v5 refused: the refusal rides that call's
        // history entry, with the tool's name as its source
        const src = String(d.history?.source ?? "").trim()
        const said = typeof d.history?.messages === "string" ? d.history.messages : JSON.stringify(d.history?.messages ?? "")
        if (src && !roundRejected.includes(src) && /not available in given tool list/i.test(said)) {
          roundRejected.push(src)
        }
        continue
      }
      // text and reasoning stream on as they arrive (a reader waiting on
      // the first token gets it at once, not at the end of the turn)
      if (event === "reasoning_delta") {
        // A discovery round (the model asking ToolSearch for the client's
        // tool schemas) is Trae's own step, not the client's answer: its
        // reasoning is held until the round shows what it is and dropped
        // when the round only searched, as the v3 path's visible() does. A
        // long or slow stream goes out at once so a real answer still streams.
        const piece = typeof d.delta === "string" ? d.delta : ""
        if (piece) {
          reasoned = true
          if (!hasTools || released) { anyOut = true; yield { event: "output", data: { reasoning_content: piece } } }
          else {
            if (!held.length) heldAt = Date.now()
            held.push(piece)
            heldChars += piece.length
            if (heldChars >= 4096 || Date.now() - heldAt >= 2000) {
              released = true
              for (const s of held) { anyOut = true; yield { event: "output", data: { reasoning_content: s } } }
              held = []
            }
          }
        }
        continue
      }
      if (event === "output_text_delta") {
        if (typeof d.delta === "string" && d.delta) {
          if (d.delta.trim()) saidText = true
          outText += d.delta
          for (const s of held) { anyOut = true; yield { event: "output", data: { reasoning_content: s } } }
          held = []
          anyOut = true
          yield { event: "output", data: { response: d.delta } }
        }
        continue
      }
      if (event === "tool_call_delta") {
        const id = String(d.tool_call_id ?? d.id ?? d.index ?? "")
        const c = calls.get(id) ?? { id: String(d.tool_call_id ?? ""), name: "", pieces: [], target: "" }
        calls.set(id, c)
        if (d.tool_name) c.name = String(d.tool_name)
        if (d.execution_target) c.target = String(d.execution_target)
        if (typeof d.arguments_delta === "string" && d.arguments_delta) c.pieces.push(d.arguments_delta)
        continue
      }
      if (event === "token_usage") {
        usage = sumUsage(usage ?? null, d)
        continue
      }
      if (event === "request_completion") {
        status = String(d.status ?? status)
        // some models (DeepSeek-V4-Flash-Official, Doubao-Seed-Code,
        // doubao-seed-2.2-turbo) end with {"status":"completed"} and no
        // finish_reason at all: a completed turn is a stop, not a broken stream
        finish = String(d.finish_reason ?? d.stop_reason ?? "")
        if (!finish && status === "completed") finish = "stop"
        break
      }
    }
    } catch (e) {
      if (e?.stall) stalled = true
      else throw e
    }
    if (stalled) {
      // answered as a 400 (v5Status): a gateway asks a 5xx of another
      // account, which would just wait out another stall
      yield { event: "error", data: { code: "V5_STALL", message: `Trae CN v5 made no progress for ${Math.round(STALL_MS / 1000)}s (model ${v5.cfg ?? ""})` } }
      return
    }
    if (streamErr) {
      if (v5.cont && v5.fresh && !anyOut && round === 0) {
        // the server no longer knows this conversation's context (expired, or
        // dropped between turns): ask again with the whole transcript
        say(`continuation refused (${streamErr.code}); asking with the whole transcript`)
        v5Forget(sessionKey)
        try {
          const res = await fetch(v5.url, { method: "POST", headers: v5.fresh.headers, body: v5.fresh.body, signal })
          if (res.ok && res.body) {
            resp = res
            ctxState.ctx = ""
            ctxState.hist = []
            const fo = v5.fresh.obj ?? {}
            turn = fo.turn ?? turn
            turnContext = fo.turn_context ?? turnContext
            options = fo.options ?? options
            renderState = fo.render_state ?? renderState
            bizContext = fo.biz_context ?? bizContext
            compaction = fo.compaction_capabilities ?? compaction
            continue
          }
          res.body?.cancel?.().catch(() => {})
        } catch (e) {
          say(`fresh retry failed: ${e?.message ?? e}`)
        }
      }
      yield { event: "error", data: { code: streamErr.code, message: streamErr.message } }
      return
    }
    if (!finish) {
      // a request_completion whose status is not "completed" says why v5
      // stopped; keep it in the message instead of blaming a cut stream.
      // compaction_required: the context is full — drop it and answer 400
      // (v5Status) so the client compacts, rather than quietly retrying with
      // a truncated transcript
      const stopped = status && status !== "completed"
      if (stopped) v5Forget(sessionKey)
      yield {
        event: "error",
        data: stopped
          ? { code: `V5_${String(status).toUpperCase()}`, message: `Trae's v5 turn ended as ${status}` }
          : { code: null, message: "Trae's v5 stream ended before its turn did" },
      }
      return
    }
    agg = sumUsage(agg, usage)
    // the calls this round wrote in its text, once parts() has read it all
    if (text) yield { event: "v5_round", data: {} }
    const wrote = text?.round()
    const parsed = [...calls.values()].filter((c) => c.name).map((c) => {
      const args = mergeV5Args(c.pieces)
      // a search asked for through DeferExecuteTool is still Trae's own
      if (c.name === "DeferExecuteTool" && args && typeof args === "object") {
        const d = deferred(args, tools)
        if (normName(d.name) === "toolsearch" && !tools.has(d.name)) return { id: c.id, name: "ToolSearch", made: c.name, target: c.target, args: d.args }
      }
      return { id: c.id, name: c.name, target: c.target, args }
    })
    const isReal = (c) => {
      if (c.name === "DeferExecuteTool") return true
      if (c.name === "ToolSearch") return false
      return tools.has(c.name) || [...tools.keys()].some((n) => n.toLowerCase() === c.name.toLowerCase())
    }
    const real = parsed.filter(isReal)
    const searches = parsed.filter((c) => c.name === "ToolSearch")
    if (finish === "tool_calls" && searches.length && !real.length) {
      // Trae's own discovery step: answer ToolSearch with our schemas and
      // ask the next round with the result
      held = []
      const results = searches.map((c) => {
        const a = c.args && typeof c.args === "object" ? c.args : {}
        const names = searchedNames(a)
        return {
          tool_call_id: c.id || "call_" + randomBytes(8).toString("hex"),
          tool_name: c.made ?? "ToolSearch", status: "success",
          content: toolSearchText(names, tools), is_truncated: false,
        }
      })
      say(`round ${round + 1}: ToolSearch ${searches.map((c) => c.name).join(",")} -> ${results.length} result(s)`)
      if (!ctxState.ctx) {
        yield { event: "error", data: { code: null, message: "Trae's v5 stream gave no context_id for its continuation" } }
        return
      }
      const payload = {
        context_id: ctxState.ctx,
        history_id_list: [...ctxState.hist],
        input: { tool_results: { results, materials: { goal: { reason: 4 }, session_initial_items: null } } },
        turn_context: turnContext, options, render_state: renderState, turn, biz_context: bizContext,
        compaction_capabilities: compaction, output_length_recovery_supported: true, trustlayer_context: {},
        ...(isMax ? { after_compaction: true } : {}),
      }
      const sealed = sealV5(JSON.stringify(payload))
      let res
      try {
        res = await fetch(v5.url, { method: "POST", headers: v5Headers(dev, site, sealed), body: sealed.body, signal })
      } catch (e) {
        yield { event: "error", data: { code: null, message: `Trae CN v5 continuation failed: ${e?.message ?? e}` } }
        return
      }
      if (!res.ok) {
        const text = await res.text().catch(() => "")
        let code = null, message = text.slice(0, 300)
        try { const j = JSON.parse(text); code = j.code ?? null; message = j.message || message } catch {}
        yield { event: "error", data: { code, message: message || `HTTP ${res.status}` } }
        return
      }
      resp = res
      continue
    }
    if (finish === "tool_calls" && parsed.length && !real.length) {
      const names = parsed.map((c) => c.name).join(", ")
      yield { event: "error", data: { code: null, message: `Trae CN v5 called a tool this client did not declare: ${names}` } }
      return
    }
    // a ToolSearch written in the text: answer it on the same context, as
    // a made one is. Nothing of it went to the client, so a model that
    // keeps writing it and says nothing else ends as an error, for the
    // gateway to fail over on, not as an empty reply.
    if (wrote?.searched && !wrote.called && !real.length) {
      saidText = saidBefore || !!wrote.said.trim()
      outText = outBefore + wrote.said
      if (toolRounds < REJECT_ROUNDS) {
        toolRounds++
        const next = await continueTurn(`${toolSearchText(wrote.names, tools)}\n\nThis answers the ToolSearch call you wrote in the text of your reply. A call written as text is not run: make the next one as a real tool call, DeferExecuteTool with "toolName" and "params".`)
        if (next) {
          say(`round ${round + 1}: ToolSearch written as text, answered (${toolRounds}/${REJECT_ROUNDS})`)
          resp = next
          continue
        }
      }
      if (!saidText) {
        yield { event: "error", data: { code: null, message: "Trae CN's model wrote its own ToolSearch step as text and made no tool call" } }
        return
      }
    }
    // a bare-name tool call v5 refused (or a tool_calls finish with no call
    // parsed at all): the client would see a turn that stopped with no tool
    // call. Ask the same context to make the call through ToolSearch ->
    // DeferExecuteTool, as Trae-mouth's native_v5 retries with a reminder.
    // Only when the client has tools, or the model is told to use one that
    // isn't there; and a round that went on after the refusal to write its
    // answer and stop is an answer, not to be written a second time.
    if (!real.length && !wrote?.called && tools.size && (finish === "tool_calls" || (roundRejected.length && !saidText)) && toolRounds < REJECT_ROUNDS) {
      toolRounds++
      const named = roundRejected.slice(0, 3)
      const text = named.length
        ? `Your previous turn called the tool ${named.join(", ")} directly by its bare name and the call was refused. Every tool call in this session goes through ToolSearch first and then DeferExecuteTool. Make the call now in exactly that form: ToolSearch({"tool_names":["${named[0]}"]}) and then DeferExecuteTool({"toolName":"${named[0]}","params":{<arguments of the tool>}}).`
        : 'Your previous turn ended as a tool call turn without a tool call being made. Every tool call in this session goes through ToolSearch first and then DeferExecuteTool. If the task needs a tool, make the call now in exactly that form: ToolSearch({"tool_names":["<ToolName>"]}) and then DeferExecuteTool({"toolName":"<ToolName>","params":{<arguments of the tool>}}).'
      const next = await continueTurn(text)
      if (next) {
        say(`round ${round + 1}: tool call refused or missing, asking again (${toolRounds}/${REJECT_ROUNDS})`)
        resp = next
        continue
      }
    }
    // a round that reasoned and stopped with no answer text and no tool
    // call is not an answer (plugins#2961): ask the conversation to go on,
    // as the v3 path does with THINK_ON. A reply that still wrote nothing
    // after THOUGHT_ROUNDS, or one with no reasoning in it either, is left
    // empty as before, for the gateway to see and fail over on.
    if (!real.length && !saidText && reasoned && finish !== "tool_calls" && thinkRounds < THOUGHT_ROUNDS) {
      thinkRounds++
      const next = await continueTurn()
      if (next) {
        say(`round ${round + 1}: reasoning only, asking again (${thinkRounds}/${THOUGHT_ROUNDS})`)
        resp = next
        continue
      }
    }
    // text and reasoning were yielded as they arrived
    if (real.length) {
      for (const s of held) { anyOut = true; yield { event: "output", data: { reasoning_content: s } } }
      held = []
      const face = new Map()
      const tcs = real.map((c, i) => {
        let name = c.name
        let args = c.args && typeof c.args === "object" && !Array.isArray(c.args) ? c.args : {}
        if (name === "DeferExecuteTool") {
          const d = deferred(args, tools)
          name = d.name || name
          args = d.args
        } else {
          const declared = [...tools.values()].find((t) => t.name.toLowerCase() === name.toLowerCase())
          if (declared) name = declared.name
        }
        const id = c.id || "call_" + randomBytes(8).toString("hex")
        face.set(id, c.name)
        return { index: i, id, type: "function", function: { name, arguments: JSON.stringify(args) } }
      }).filter((c) => c.function.name && c.function.name !== "DeferExecuteTool")
      if (tcs.length) {
        yield { event: "output", data: { tool_calls: tcs } }
        const cu = cleanUsage(agg)
        if (cu) yield { event: "token_usage", data: cu }
        remember(tcs.map((c) => ({ id: c.id, name: face.get(c.id) ?? c.function.name })))
        completed = true
        yield { event: "done", data: { finish_reason: "tool_calls" } }
      } else {
        const cu = cleanUsage(agg)
        if (cu) yield { event: "token_usage", data: cu }
        remember([])
        completed = true
        yield { event: "done", data: { finish_reason: "stop" } }
      }
      return
    }
    for (const s of held) { anyOut = true; yield { event: "output", data: { reasoning_content: s } } }
    held = []
    const cu = cleanUsage(agg)
    if (cu) yield { event: "token_usage", data: cu }
    remember([])
    completed = true
    yield { event: "done", data: { finish_reason: finish || "stop" } }
    return
  }
  yield { event: "error", data: { code: null, message: "Trae CN v5 took too many tool-discovery rounds" } }
}
