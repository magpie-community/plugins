#!/usr/bin/env node
// A stand-in for Mistral's vibe-acp, for the tests: the Agent Client
// Protocol as vibe-acp 3.2.0 speaks it (shapes taken from a real
// vibe-acp's initialize, session/new, session/update and
// session/request_permission), with no model behind it. The last line of
// each prompt says what to do:
//
//   SAY <text>            answer with the text
//   TOOL <name> <json>    call tools.mcp_<server>.<name>(json) through the MCP
//                         server in session/new or VIBE_MCP_SERVERS, asking first,
//                         and answer "RESULT: <the tool's text>"
//   ON_REPLAY TOOL <name> <json>
//                         in an earlier message, call this tool when a
//                         new prompt replays that message with a tool result
//   ASKBASH               ask to run bash, and answer what was chosen
//   CALL <tool>           what the model reads after a call of that tool, by
//                         its full name (file_system.bash, mcp_host.bash):
//                         the reason of the hook in VIBE_HOME/hooks.toml that
//                         denies it, "tool_denied" for a tool that isn't
//                         enabled, else "ran"
//   LIMIT                 fail as an exhausted Vibe allowance
//   SLOW [<text>]         emit text and wait for session/cancel
//   CACHE <in> <read> <write>
//                         answer "cached", reporting that much input,
//                         of it read from and written to the prompt cache
//
// As vibe-acp 3.2.0 does, each model call adds its tokens to the session's
// running totals and sends them in a usage_update (_meta promptTokens,
// completionTokens, cachedTokens), and session/prompt's usage is the
// turn's: the totals' growth since it began. TOOL makes two calls, one
// that calls the tool (1000 in, 600 of it cached, 20 out) and one that
// answers (1100 in, 1000 cached, 4 out); every other answer one call of
// 10 in and 3 out. With VIBE_BRIDGE_STUB_LATE_USAGE set, the tool call's
// usage_update comes only once the tool's question is answered.
//
// As vibe-acp 3.2.0 does, a session keeps its user messages, each with
// an id, and echoes each prompt as a user_message_chunk with that id only
// to the client named mistral-vibe-vscode (vibe/acp/agent.py prompt).
// _rewind/to {sessionId, messageId} drops that user message and all after
// it, in place, as vibe-acp's rewind/to extension does; an id that isn't a
// user message of the session is an error, and with
// VIBE_BRIDGE_STUB_NO_REWIND set there is no such method. A prompt's log entry says how
// many user messages the session held before it (history).
//
// Each message in and out is appended to VIBE_BRIDGE_STUB_LOG as JSON.
//
// With the key "exit-key" it exits at session/new without answering, as a
// vibe-acp that dies while it starts.
//
// VIBE_BRIDGE_STUB_CATALOG names a file holding the account's model
// catalog ({models: [...]}, Mistral's /model-catalog body). As vibe-acp
// 3.2.0 does, the first session/new without a catalog cached in VIBE_HOME
// offers the two built-in models, and the catalog is written to
// VIBE_HOME/model_catalog_cache.json VIBE_BRIDGE_STUB_CATALOG_MS later,
// with no config_option_update unless VIBE_BRIDGE_STUB_CATALOG_NOTIFY is
// set. From then on its models are offered instead of the built-in ones.
//
// With VIBE_BRIDGE_STUB_MEDIUM_ONLY set it reads no catalog in VIBE_HOME
// and offers Mistral Medium 3.5 alone, as the vibe-acp in gandli's error
// did (one set by VIBE_ACP_PATH that is older, or one whose catalog Mistral
// filters for the account).
//
// As vibe-acp 3.2.0 does, a session/prompt for a session whose last
// prompt has no answer yet is refused: _run_turn's "A turn is already
// running" (vibe/app_server/session.py), which prompt() answers as an
// internal error, -32603 (vibe/acp/agent.py).
//
// With VIBE_BRIDGE_STUB_TOOL_WRITE set, TOOL's answer reports that many
// tokens written to the prompt cache.
//
// A model it doesn't have is refused as Vibe refuses it
// (vibe/app_server/_config_write.py, raised to ACP as InvalidRequestError).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"

if (process.argv.includes("--version")) {
  process.stdout.write(`vibe-acp ${process.env.VIBE_BRIDGE_STUB_VERSION || "3.2.0"}\n`)
  process.exit(0)
}

// refused is what a call of a tool gives the model, by the pre_tool hooks of
// VIBE_HOME and the enabled tools. As vibe-acp 3.2.0 does, a hook's match is
// a glob or "re:" pattern over the tool's full name, its last part and the
// name with "_" for ".", whatever the case (_hook_matcher.py); its command is
// a shell line run in the session's folder, and one that fails is passed over
// (_foreign_hooks.py).
function refused(tool, cwd) {
  let toml = ""
  try {
    toml = fs.readFileSync(path.join(process.env.VIBE_HOME || ".", "hooks.toml"), "utf8")
  } catch {}
  const names = [tool, tool.split(".").at(-1), tool.replaceAll(".", "_")]
  for (const block of toml.split("[[hooks]]").slice(1)) {
    const field = (k) => new RegExp(`^${k} = (?:"([^"]*)"|'([^']*)')$`, "m").exec(block)?.slice(1).find((v) => v !== undefined)
    const match = field("match") ?? "*"
    const re = match.startsWith("re:") ? new RegExp(`^(?:${match.slice(3)})$`, "i")
      : new RegExp("^" + match.replace(/[.+^${}()|\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".") + "$", "i")
    if (field("type") !== "pre_tool" || !names.some((n) => re.test(n))) continue
    const run = spawnSync(field("command"), { cwd, shell: true, encoding: "utf8", input: JSON.stringify({ hook_event_name: "pre_tool", cwd, tool_name: tool }) })
    if (run.status !== 0) continue
    if (run.stdout.length > 8191) continue // more than findstr reads
    const said = JSON.parse(run.stdout)
    if (said.decision === "deny") return said.reason
  }
  return tool.startsWith("mcp_") ? "ran" : "tool_denied"
}

const LOG = process.env.VIBE_BRIDGE_STUB_LOG || ""
const log = (entry) => {
  if (LOG) fs.appendFileSync(LOG, JSON.stringify({ pid: process.pid, ...entry }) + "\n")
}
log({ kind: "start", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(VIBE_|MISTRAL_)/.test(k) || /^(TMPDIR|TEMP|TMP)$/.test(k))), cwd: process.cwd() })

const busy = new Map() // a prompt's request id → its session, until it is answered
const send = (m) => {
  if (m.id !== undefined && (m.result || m.error)) busy.delete(m.id)
  process.stdout.write(JSON.stringify(m) + "\n")
}
let nextId = 1000
const waiting = new Map()
const ask = (method, params) => new Promise((resolve) => {
  const id = ++nextId
  waiting.set(id, resolve)
  send({ jsonrpc: "2.0", id, method, params })
})
const update = (sessionId, u) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } })

const OLD = !!process.env.VIBE_BRIDGE_STUB_MEDIUM_ONLY
const MODELS = [
  { value: "mistral-medium-3.5", name: "Mistral Medium 3.5", description: "mistral-vibe-cli-latest", _meta: { thinking_levels: ["off", "high"] } },
  { value: "mistral-large-4-0", name: "Mistral Large 4", description: "mistral-large-4-0", _meta: { thinking_levels: ["low", "medium", "high"] } },
].filter((m) => !OLD || m.value === "mistral-medium-3.5")

// The account's catalog, as Vibe keeps it (keyed_json_cache.py), under
// the key's principal (sha256, 32 hex digits).
const CATALOG = process.env.VIBE_BRIDGE_STUB_CATALOG || ""
const CACHE = path.join(process.env.VIBE_HOME || ".", "model_catalog_cache.json")
const principal = createHash("sha256").update(process.env.MISTRAL_API_KEY || "").digest("hex").slice(0, 32)
let catalog = null // the catalog's models as model options, once there is one
let aliases = new Map() // a catalog alias → its model's id
function loadCatalog() {
  if (OLD) return
  try {
    const payload = JSON.parse(fs.readFileSync(CACHE, "utf8"))[principal]?.payload
    if (!payload) return
    // vibe/core/config/layers/model_catalog.py and acp/utils.py
    const kept = payload.models.filter((e) => e.requires == null && (e.provider == null || e.provider === "mistral") && e.capabilities?.function_calling)
    catalog = kept.map((e) => ({ value: e.id, name: e.label, description: e.id,
      _meta: { thinking_levels: (e.parameters?.reasoning ?? ["off"]).map((l) => (l === "none" ? "off" : l)) } }))
    aliases = new Map(kept.flatMap((e) => (e.aliases || []).map((a) => [a, e.id])))
  } catch {}
}
loadCatalog()
let fetching = false
function fetchCatalog(sessionId) {
  if (OLD || !CATALOG || catalog || fetching) return
  fetching = true
  setTimeout(() => {
    let entries = {}
    try { entries = JSON.parse(fs.readFileSync(CACHE, "utf8")) } catch {}
    entries[principal] = { stored_at_timestamp: Math.floor(Date.now() / 1000), payload: JSON.parse(fs.readFileSync(CATALOG, "utf8")) }
    fs.writeFileSync(CACHE + ".tmp", JSON.stringify(entries))
    fs.renameSync(CACHE + ".tmp", CACHE)
    loadCatalog()
    log({ kind: "catalog", models: catalog.map((m) => m.value) })
    if (process.env.VIBE_BRIDGE_STUB_CATALOG_NOTIFY) {
      const s = sessions.get(sessionId)
      if (s) update(sessionId, { sessionUpdate: "config_option_update", configOptions: configOf(s) })
    }
  }, Number(process.env.VIBE_BRIDGE_STUB_CATALOG_MS || 0)).unref?.()
}
const models = () => catalog ?? MODELS

const sessions = new Map()
let client = "" // the clientInfo name initialize was given
function configOf(s) {
  const model = models().find((m) => m.value === s.model) ?? MODELS.find((m) => m.value === s.model)
  return [
    { id: "mode", name: "Session Mode", category: "mode", type: "select", currentValue: s.mode, options: [
      { value: "ask", name: "Ask" }, { value: "accept-edits", name: "Accept Edits" }, { value: "auto-approve", name: "Auto Approve" }] },
    { id: "model", name: "Model", category: "model", type: "select", currentValue: s.model, options: models() },
    { id: "thinking", name: "Thinking", category: "thought_level", type: "select", currentValue: s.thinking,
      options: model._meta.thinking_levels.map((v) => ({ value: v, name: v })) },
  ]
}

// Model the Vibe registry's lookup by server name within one process.
const globalMcpConfig = JSON.parse(process.env.VIBE_MCP_SERVERS || "[]").find((s) => s.name === "host")
let globalMcp = null
const sessionMcp = new Map()
function startMcp(conf, env, cwd) {
  const child = spawn(conf.command, conf.args || [], { cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] })
  let buf = ""
  let id = 0
  const pending = new Map()
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (c) => {
    buf += c
    let nl
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      const m = JSON.parse(line)
      pending.get(m.id)?.(m)
      pending.delete(m.id)
    }
  })
  const call = (method, params) => new Promise((resolve) => {
    const n = ++id
    pending.set(n, resolve)
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n")
  })
  const mcp = { name: conf.name, child, call, tools: null, users: 0 }
  mcp.ready = (async () => {
    await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-vibe", version: "0" } })
    const r = await call("tools/list", {})
    mcp.tools = r.result?.tools ?? []
    log({ kind: "tools", tools: mcp.tools.map((t) => t.name) })
  })()
  return mcp
}

async function prompt(id, p) {
  const s = sessions.get(p.sessionId)
  const server = s.mcp ?? globalMcp
  const namespace = "mcp_" + server?.name
  const text = (p.prompt || []).filter((b) => b.type === "text").map((b) => b.text).join("\n")
  log({ kind: "prompt", sessionId: p.sessionId, text, images: (p.prompt || []).filter((b) => b.type === "image").length, model: s.model, thinking: s.thinking, mode: s.mode, history: s.history.length, mcpName: server?.name })
  const messageId = randomUUID()
  s.history.push(messageId)
  if (client === "mistral-vibe-vscode") update(p.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text }, messageId })
  const last = text.trim().split("\n").filter((l) => l.trim()).pop() || ""
  s.used ??= { prompt: 0, completion: 0, cached: 0 }
  const start = { ...s.used }
  // a model call: its tokens added to the session's totals, which Vibe
  // sends in a usage_update (vibe/acp/agent.py _send_usage_update)
  const step = (prompt, completion, cached = 0) => {
    s.used.prompt += prompt
    s.used.completion += completion
    s.used.cached += cached
  }
  const meter = () => update(p.sessionId, { sessionUpdate: "usage_update", used: s.used.prompt, size: 262144,
    _meta: { steps: 1, promptTokens: s.used.prompt, completionTokens: s.used.completion, cachedTokens: s.used.cached, totalTokens: s.used.prompt + s.used.completion } })
  // the turn's end, its usage what the totals grew by since it began
  // (vibe/acp/agent.py _usage)
  const done = (call = [10, 3, 0], write = 0) => {
    step(...call)
    meter()
    const inputTokens = s.used.prompt - start.prompt
    const outputTokens = s.used.completion - start.completion
    const cached = s.used.cached - start.cached
    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: { totalTokens: inputTokens + outputTokens, inputTokens, outputTokens, ...(cached ? { cachedReadTokens: cached } : {}), ...(write ? { cachedWriteTokens: write } : {}) } } })
  }
  s.cancel = null
  if (last.startsWith("SAY ")) {
    update(p.sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking it over" } })
    const words = last.slice(4).split(/(?<= )/)
    for (const w of words) update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: w } })
    return done()
  }
  const cache = /^CACHE (\d+) (\d+) (\d+)$/.exec(last)
  if (cache) {
    const [input, read, write] = cache.slice(1).map(Number)
    update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "cached" } })
    return send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: {
      totalTokens: input + 2, inputTokens: input, outputTokens: 2,
      cachedReadTokens: read, cachedWriteTokens: write,
    } } })
  }
  if (last === "LIMIT") {
    return send({ jsonrpc: "2.0", id, error: { code: -31001, message: "You're out of Vibe allowance.", data: { reason: "usage_limit", resetAt: new Date(Date.now() + 3600_000).toISOString() } } })
  }
  if (last === "SLOW" || last.startsWith("SLOW ")) {
    s.cancel = () => send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } })
    update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: last.slice(5) || "working" } })
    return
  }
  if (last.startsWith("CALL ")) {
    update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: refused(last.slice(5).trim(), s.cwd) } })
    return done()
  }
  if (last === "ASKBASH") {
    const callId = "effect-" + randomUUID()
    update(p.sessionId, { sessionUpdate: "tool_call", toolCallId: callId, title: "bash", kind: "execute", status: "pending", rawInput: { command: "ls" }, _meta: { tool_name: "bash" } })
    const answer = await ask("session/request_permission", { sessionId: p.sessionId, toolCall: { toolCallId: callId }, options: OPTIONS })
    log({ kind: "permission", tool: "bash", answer })
    update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `bash: ${answer.outcome?.optionId ?? answer.outcome?.outcome}` } })
    return done()
  }
  // TWO name {a} {b} ms: one program that runs two calls at once, the
  // second's notice coming ms after the first's (Promise.all over a
  // runtime slower to reach its second call than the bridge's batch)
  const two = /^TWO (\S+) (\{[^}]*\}) (\{[^}]*\}) (\d+)$/.exec(last)
  if (two) {
    await server.ready
    const safe = two[1].replace(/[^A-Za-z0-9_$]/g, "_")
    const full = `${namespace}.${safe}`
    const runId = "effect-" + randomUUID()
    update(p.sessionId, { sessionUpdate: "tool_call", toolCallId: runId, title: "run_typescript", kind: "other", status: "in_progress", rawInput: { code: "two" }, _meta: { tool_name: "run_typescript", effect_kind: "tool" } })
    step(1000, 20, 600)
    meter()
    const one = async (args, wait) => {
      if (wait) await new Promise((r) => setTimeout(r, wait))
      const callId = "effect-" + randomUUID()
      update(p.sessionId, { sessionUpdate: "tool_call", toolCallId: callId, title: full, kind: "other", status: "in_progress", rawInput: JSON.parse(args), _meta: { tool_name: full, effect_kind: "tool" } })
      const answer = await ask("session/request_permission", { sessionId: p.sessionId, toolCall: { toolCallId: callId }, options: OPTIONS })
      log({ kind: "permission", tool: safe, answer })
      if (answer.outcome?.optionId !== "allow_once") return "DENIED"
      const r = await server.call("tools/call", { name: safe, arguments: JSON.parse(args) })
      const out = (r.result?.content || []).map((c) => c.type === "text" ? c.text : `[${c.type}]`).join("")
      log({ kind: "tool-result", tool: safe, result: r.result })
      return out + (r.result?.isError ? " (error)" : "")
    }
    const outs = await Promise.all([one(two[2], 0), one(two[3], Number(two[4]))])
    update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `RESULTS: ${outs.join(" | ")}` } })
    return done([1100, 4, 1000])
  }
  // A replay includes the client's result. Follow the earlier instruction
  // instead of repeating the tool call that produced that result.
  const tool = /^\[tool result \(/m.test(text)
    ? /^ON_REPLAY (TOOL .+)$/m.exec(text)?.[1] ?? last
    : last
  const m = /^TOOL (\S+) (.*)$/.exec(tool)
  if (m) {
    await server.ready
    const safe = m[1].replace(/[^A-Za-z0-9_$]/g, "_")
    if (!server.tools.some((t) => t.name === safe)) {
      update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `TOOL NOT LISTED: ${safe}` } })
      return done()
    }
    const args = JSON.parse(m[2])
    const full = `${namespace}.${safe}`
    const runId = "effect-" + randomUUID()
    update(p.sessionId, { sessionUpdate: "tool_call", toolCallId: runId, title: "run_typescript", kind: "other", status: "in_progress", rawInput: { code: `return await tools.${full}(${m[2]})` }, _meta: { tool_name: "run_typescript", effect_kind: "tool" } })
    const callId = "effect-" + randomUUID()
    update(p.sessionId, { sessionUpdate: "tool_call", toolCallId: callId, title: full, kind: "other", status: "in_progress", rawInput: args, _meta: { tool_name: full, effect_kind: "tool" } })
    // the call that made the program: its stats come with its tool calls
    step(1000, 20, 600)
    const late = !!process.env.VIBE_BRIDGE_STUB_LATE_USAGE
    if (!late) meter()
    const answer = await ask("session/request_permission", { sessionId: p.sessionId, toolCall: { toolCallId: callId }, options: OPTIONS })
    if (late) meter()
    log({ kind: "permission", tool: safe, answer })
    if (answer.outcome?.optionId !== "allow_once") {
      update(p.sessionId, { sessionUpdate: "tool_call_update", toolCallId: callId, status: "failed", rawOutput: { type: "failure", content: "denied" } })
      if (s.cancelled) return send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } })
      update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "DENIED" } })
      return done()
    }
    const r = await server.call("tools/call", { name: safe, arguments: args })
    const out = (r.result?.content || []).map((c) => c.type === "text" ? c.text : `[${c.type}]`).join("")
    log({ kind: "tool-result", tool: safe, result: r.result })
    update(p.sessionId, { sessionUpdate: "tool_call_update", toolCallId: callId, status: "completed", rawOutput: { type: "success", content: out } })
    update(p.sessionId, { sessionUpdate: "tool_call_update", toolCallId: runId, status: "completed", rawOutput: { type: "success", content: out } })
    update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `RESULT: ${out}${r.result?.isError ? " (error)" : ""}` } })
    return done([1100, 4, 1000], Number(process.env.VIBE_BRIDGE_STUB_TOOL_WRITE) || 0)
  }
  update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } })
  done()
}

const OPTIONS = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  { optionId: "allow_always", name: "Allow for this session", kind: "allow_always" },
  { optionId: "allow_always_permanent", name: "Always allow", kind: "allow_always" },
  { optionId: "reject_once", name: "Deny", kind: "reject_once" },
]

async function handle(m) {
  if (m.id !== undefined && m.method === undefined) {
    waiting.get(m.id)?.(m.result ?? {})
    waiting.delete(m.id)
    return
  }
  log({ kind: "in", method: m.method, params: m.params })
  const p = m.params || {}
  switch (m.method) {
    case "initialize":
      client = String(p.clientInfo?.name || "")
      return send({ jsonrpc: "2.0", id: m.id, result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: false, embeddedContext: true }, mcpCapabilities: { http: true, sse: false }, sessionCapabilities: { list: {}, fork: {}, close: {} } },
        authMethods: [{ id: "browser-auth", name: "Sign in" }],
        agentInfo: { name: "@mistralai/mistral-vibe", title: "Mistral Vibe", version: process.env.VIBE_BRIDGE_STUB_VERSION || "3.2.0" },
      } })
    case "session/new": {
      if (process.env.MISTRAL_API_KEY === "exit-key") process.exit(3)
      if (process.env.MISTRAL_API_KEY === "bad-key") {
        return send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } })
      }
      const sessionId = randomUUID()
      if (process.env.VIBE_SESSION_LOGGING__ENABLED === "false") {
        const base = process.env.TMPDIR || process.env.TEMP || process.env.TMP || os.tmpdir()
        const dir = fs.mkdtempSync(path.join(base, "vibe-session-logging-disabled-"))
        fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ sessionId }))
      }
      const first = models()[0]
      const s = { model: first.value, thinking: first._meta.thinking_levels.at(-1), mode: "accept-edits", history: [], cwd: p.cwd }
      sessions.set(sessionId, s)
      const host = p.mcpServers?.find((conf) => conf.command)
      if (host) {
        let mcp = sessionMcp.get(host.name)
        if (!mcp) {
          const env = Object.fromEntries(host.env.map(({ name, value }) => [name, value]))
          mcp = startMcp(host, env, p.cwd)
          sessionMcp.set(host.name, mcp)
        }
        mcp.users++
        s.mcp = mcp
      } else if (globalMcpConfig) {
        globalMcp ??= startMcp(globalMcpConfig, globalMcpConfig.env)
      }
      // Discovery leaves the ACP connection free to receive other requests.
      if (s.mcp) await s.mcp.ready
      log({ kind: "session/new-reply", sessionId })
      send({ jsonrpc: "2.0", id: m.id, result: { sessionId, modes: { currentModeId: s.mode, availableModes: [] }, configOptions: configOf(s) } })
      return fetchCatalog(sessionId)
    }
    case "session/set_config_option": {
      const s = sessions.get(p.sessionId)
      if (!s) return send({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "no such session" } })
      if (p.configId === "model") {
        // the app server resolves the name, a catalog alias included
        const model = models().find((x) => x.value === (aliases.get(p.value) ?? p.value))
        if (!model) {
          const available = models().map((x) => x.value).sort().join(", ")
          return send({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: `Unknown model: ${p.value}. Available: ${available}` } })
        }
        s.model = model.value
        if (!model._meta.thinking_levels.includes(s.thinking)) s.thinking = model._meta.thinking_levels.at(-1)
      } else if (p.configId === "thinking") s.thinking = p.value
      else if (p.configId === "mode") s.mode = p.value
      return send({ jsonrpc: "2.0", id: m.id, result: { configOptions: configOf(s) } })
    }
    case "session/close": {
      if (process.env.VIBE_BRIDGE_STUB_HOLD_SESSION_CLOSE) return
      const mcp = sessions.get(p.sessionId)?.mcp
      if (mcp && --mcp.users === 0) {
        mcp.child.kill()
        sessionMcp.delete(mcp.name)
      }
      sessions.delete(p.sessionId)
      return send({ jsonrpc: "2.0", id: m.id, result: {} })
    }
    case "session/prompt":
      if ([...busy.values()].includes(p.sessionId)) return send({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "A turn is already running" } })
      busy.set(m.id, p.sessionId)
      return prompt(m.id, p)
    case "_rewind/to": {
      // a vibe-acp without the extension
      if (process.env.VIBE_BRIDGE_STUB_NO_REWIND) return send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } })
      const s = sessions.get(p.sessionId)
      const at = s ? s.history.indexOf(p.messageId) : -1
      if (at < 0) return send({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: `Rewindable history entry not found: ${p.messageId}` } })
      s.history.length = at
      return send({ jsonrpc: "2.0", id: m.id, result: { messageContent: "", restoreErrors: [], restoredPaths: [] } })
    }
    case "session/cancel": {
      const s = sessions.get(p.sessionId)
      if (s) {
        s.cancelled = true
        s.cancel?.()
      }
      return
    }
    default:
      if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } })
  }
}

let buf = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim()
    buf = buf.slice(nl + 1)
    if (line) handle(JSON.parse(line))
  }
})
process.stdin.on("end", () => {
  globalMcp?.child.kill()
  for (const mcp of sessionMcp.values()) mcp.child.kill()
  process.exit(0)
})
