#!/usr/bin/env node
// A stand-in for Mistral's vibe-acp, for the tests: the Agent Client
// Protocol as vibe-acp 3.2.0 speaks it (shapes taken from a real
// vibe-acp's initialize, session/new, session/update and
// session/request_permission), with no model behind it. The last line of
// each prompt says what to do:
//
//   SAY <text>            answer with the text
//   TOOL <name> <json>    call tools.mcp_host.<name>(json) through the MCP
//                         server in VIBE_MCP_SERVERS, asking first, and
//                         answer "RESULT: <the tool's text>"
//   ASKBASH               ask to run bash, and answer what was chosen
//   LIMIT                 fail as an exhausted Vibe allowance
//   SLOW                  wait for session/cancel
//   CACHE <in> <read> <write>
//                         answer "cached", reporting that much input,
//                         of it read from and written to the prompt cache
//
// Each message in and out is appended to VIBE_BRIDGE_STUB_LOG as JSON.
import fs from "node:fs"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"

const LOG = process.env.VIBE_BRIDGE_STUB_LOG || ""
const log = (entry) => {
  if (LOG) fs.appendFileSync(LOG, JSON.stringify({ pid: process.pid, ...entry }) + "\n")
}
log({ kind: "start", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(VIBE_|MISTRAL_)/.test(k))), cwd: process.cwd() })

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n")
let nextId = 1000
const waiting = new Map()
const ask = (method, params) => new Promise((resolve) => {
  const id = ++nextId
  waiting.set(id, resolve)
  send({ jsonrpc: "2.0", id, method, params })
})
const update = (sessionId, u) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } })

const MODELS = [
  { value: "mistral-medium-3.5", name: "Mistral Medium 3.5", description: "mistral-vibe-cli-latest", _meta: { thinking_levels: ["off", "high"] } },
  { value: "mistral-large-4-0", name: "Mistral Large 4", description: "mistral-large-4-0", _meta: { thinking_levels: ["low", "medium", "high"] } },
]

const sessions = new Map()
function configOf(s) {
  const model = MODELS.find((m) => m.value === s.model)
  return [
    { id: "mode", name: "Session Mode", category: "mode", type: "select", currentValue: s.mode, options: [
      { value: "ask", name: "Ask" }, { value: "accept-edits", name: "Accept Edits" }, { value: "auto-approve", name: "Auto Approve" }] },
    { id: "model", name: "Model", category: "model", type: "select", currentValue: s.model, options: MODELS },
    { id: "thinking", name: "Thinking", category: "thought_level", type: "select", currentValue: s.thinking,
      options: model._meta.thinking_levels.map((v) => ({ value: v, name: v })) },
  ]
}

// The MCP server Vibe starts for VIBE_MCP_SERVERS, spoken to over stdio.
let mcp = null
function startMcp() {
  if (mcp) return mcp
  const list = JSON.parse(process.env.VIBE_MCP_SERVERS || "[]")
  const conf = list.find((s) => s.name === "host")
  if (!conf) return null
  const child = spawn(conf.command, conf.args || [], { env: { ...process.env, ...(conf.env || {}) }, stdio: ["pipe", "pipe", "inherit"] })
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
  mcp = { child, call, tools: null }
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
  const text = (p.prompt || []).filter((b) => b.type === "text").map((b) => b.text).join("\n")
  log({ kind: "prompt", sessionId: p.sessionId, text, images: (p.prompt || []).filter((b) => b.type === "image").length, model: s.model, thinking: s.thinking, mode: s.mode })
  const last = text.trim().split("\n").filter((l) => l.trim()).pop() || ""
  const done = (outputTokens = 3) => send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: { totalTokens: 10 + outputTokens, inputTokens: 10, outputTokens } } })
  s.cancel = null
  if (last.startsWith("SAY ")) {
    update(p.sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking it over" } })
    const words = last.slice(4).split(/(?<= )/)
    for (const w of words) update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: w } })
    update(p.sessionId, { sessionUpdate: "usage_update", used: 13, size: 262144, _meta: { promptTokens: 10, completionTokens: 3 } })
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
  if (last === "SLOW") {
    s.cancel = () => send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } })
    update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "working" } })
    return
  }
  if (last === "ASKBASH") {
    const callId = "effect-" + randomUUID()
    update(p.sessionId, { sessionUpdate: "tool_call", toolCallId: callId, title: "bash", kind: "execute", status: "pending", rawInput: { command: "ls" }, _meta: { tool_name: "bash" } })
    const answer = await ask("session/request_permission", { sessionId: p.sessionId, toolCall: { toolCallId: callId }, options: OPTIONS })
    log({ kind: "permission", tool: "bash", answer })
    update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `bash: ${answer.outcome?.optionId ?? answer.outcome?.outcome}` } })
    return done()
  }
  const m = /^TOOL (\S+) (.*)$/.exec(last)
  if (m) {
    const server = startMcp()
    await server.ready
    const safe = m[1].replace(/[^A-Za-z0-9_$]/g, "_")
    const args = JSON.parse(m[2])
    const runId = "effect-" + randomUUID()
    update(p.sessionId, { sessionUpdate: "tool_call", toolCallId: runId, title: "run_typescript", kind: "other", status: "in_progress", rawInput: { code: `return await tools.mcp_host.${safe}(${m[2]})` }, _meta: { tool_name: "run_typescript", effect_kind: "tool" } })
    const callId = "effect-" + randomUUID()
    update(p.sessionId, { sessionUpdate: "tool_call", toolCallId: callId, title: `mcp_host.${safe}`, kind: "other", status: "in_progress", rawInput: args, _meta: { tool_name: `mcp_host.${safe}`, effect_kind: "tool" } })
    const answer = await ask("session/request_permission", { sessionId: p.sessionId, toolCall: { toolCallId: callId }, options: OPTIONS })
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
    return done()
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

function handle(m) {
  if (m.id !== undefined && m.method === undefined) {
    waiting.get(m.id)?.(m.result ?? {})
    waiting.delete(m.id)
    return
  }
  log({ kind: "in", method: m.method, params: m.params })
  const p = m.params || {}
  switch (m.method) {
    case "initialize":
      return send({ jsonrpc: "2.0", id: m.id, result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: false, embeddedContext: true }, mcpCapabilities: { http: true, sse: false }, sessionCapabilities: { list: {}, fork: {}, close: {} } },
        authMethods: [{ id: "browser-auth", name: "Sign in" }],
        agentInfo: { name: "@mistralai/mistral-vibe", title: "Mistral Vibe", version: "3.2.0" },
      } })
    case "session/new": {
      if (process.env.MISTRAL_API_KEY === "bad-key") {
        return send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } })
      }
      const sessionId = randomUUID()
      const s = { model: "mistral-medium-3.5", thinking: "high", mode: "accept-edits" }
      sessions.set(sessionId, s)
      if (process.env.VIBE_MCP_SERVERS) startMcp()
      return send({ jsonrpc: "2.0", id: m.id, result: { sessionId, modes: { currentModeId: s.mode, availableModes: [] }, configOptions: configOf(s) } })
    }
    case "session/set_config_option": {
      const s = sessions.get(p.sessionId)
      if (!s) return send({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "no such session" } })
      if (p.configId === "model") {
        const model = MODELS.find((x) => x.value === p.value)
        if (!model) return send({ jsonrpc: "2.0", id: m.id, error: { code: -31002, message: `invalid model ${p.value}` } })
        s.model = p.value
        if (!model._meta.thinking_levels.includes(s.thinking)) s.thinking = model._meta.thinking_levels.at(-1)
      } else if (p.configId === "thinking") s.thinking = p.value
      else if (p.configId === "mode") s.mode = p.value
      return send({ jsonrpc: "2.0", id: m.id, result: { configOptions: configOf(s) } })
    }
    case "session/close":
      sessions.delete(p.sessionId)
      return send({ jsonrpc: "2.0", id: m.id, result: {} })
    case "session/prompt":
      return prompt(m.id, p)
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
  mcp?.child.kill()
  process.exit(0)
})
