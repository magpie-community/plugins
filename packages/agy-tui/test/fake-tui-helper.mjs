// A stand-in for `magpie tui-helper` (internal/tuihelper) in front of a fake
// agy: it speaks the helper's JSON lines, records what it was asked to start
// and the turn's folder as agy would find it (FAKE_TUI_RECORD), runs the
// folder's PreToolUse hook on run_command (and on mcp_t_* when MCP is
// configured) and its magpie-stop PostInvocation hook, speaks Streamable HTTP
// to turnHome/.gemini/config/mcp_config.json (initialize, tools/list, and
// tools/call for FAKE_TUI_TOOL_CALLS), attaches pasted image/video paths as
// agy 1.5.19 does (FAKE_TUI_NO_MEDIA: takes them for text), optionally
// refreshes antigravity-oauth-token (FAKE_TUI_REFRESH_TOKEN), and answers in
// agy's transcript and SQLite store (FAKE_TUI_STREAM / FAKE_TUI_TOOL_CALLS).
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"

const require = createRequire(import.meta.url)
const READY = "? for shortcuts"
const BUSY = "esc to cancel"
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n")
let typed = ""
let start = null
let mcpUrl = null
const media = []

// mediaOf is the files a paste names, when it names nothing else: one path
// a line or quoted, each an image or a video that is there
function mediaOf(paste) {
  const lines = paste.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.replace(/^'(.*)'$|^"(.*)"$/, (_, a, b) => a ?? b))
  if (!lines.length || !lines.every((f) => path.isAbsolute(f) && /\.(png|jpe?g|gif|webp|bmp|tiff?|svg|mp4|mov|webm|avi)$/i.test(f) && fs.existsSync(f))) return null
  return lines
}

function listing(dir, base = dir) {
  const names = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    names.push(path.relative(base, p).split(path.sep).join("/") + (e.isDirectory() ? "/" : ""))
    if (e.isDirectory()) names.push(...listing(p, base))
  }
  return names.sort()
}

function runPreToolHook(dir, toolName, args = {}) {
  let hooks
  try { hooks = JSON.parse(fs.readFileSync(path.join(dir, ".agents", "hooks.json"), "utf8")) } catch { return null }
  const decisions = []
  for (const set of Object.values(hooks)) {
    for (const entry of set.PreToolUse ?? []) {
      for (const h of entry.hooks ?? []) {
        const r = spawnSync("sh", ["-c", h.command], { cwd: dir, input: JSON.stringify({ hookEventName: "PreToolUse", toolCall: { name: toolName, args } }), encoding: "utf8" })
        try { decisions.push(JSON.parse(r.stdout)) } catch { decisions.push({ unreadable: r.stdout + r.stderr }) }
      }
    }
  }
  return decisions
}

function runPostInvocationHooks(dir) {
  const file = path.join(dir, ".agents", "plugins", "magpie-stop", "hooks.json")
  let hooks
  try { hooks = JSON.parse(fs.readFileSync(file, "utf8")) } catch { return null }
  const results = []
  for (const set of Object.values(hooks)) {
    for (const h of set.PostInvocation ?? []) {
      const r = spawnSync("sh", ["-c", h.command], { cwd: path.dirname(file), input: JSON.stringify({ hookEventName: "PostInvocation", invocationNum: 0 }), encoding: "utf8" })
      try { results.push(JSON.parse(r.stdout)) } catch { results.push({ unreadable: r.stdout + r.stderr }) }
    }
  }
  return results
}

async function mcpPost(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

// a PLANNER_RESPONSE step's payload as agy writes it: 1 step type, 4 status,
// 20.1 the reply's text, repeated 20.7 tool calls (1 id, 2 name, 3 args JSON)
function varint(n) {
  const out = []
  while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128) }
  out.push(n)
  return out
}
const field = (f, bytes) => [...varint(f * 8 + 2), ...varint(bytes.length), ...bytes]
const enc = (s) => [...new TextEncoder().encode(s)]
function payload(status, text, toolCalls = []) {
  const f20 = []
  if (text) f20.push(...field(1, enc(text)))
  for (const tc of toolCalls) {
    const f7 = [
      ...(tc.id ? field(1, enc(tc.id)) : []),
      ...(tc.name ? field(2, enc(tc.name)) : []),
      ...(tc.arguments ? field(3, enc(tc.arguments)) : []),
    ]
    f20.push(...field(7, f7))
  }
  return Uint8Array.from([...varint(8), ...varint(15), ...varint(32), ...varint(status), ...field(20, f20)])
}

function parseSettings(args) {
  const idx = Array.isArray(args) ? args.indexOf("--settings") : -1
  if (idx < 0 || typeof args[idx + 1] !== "string") return null
  try { return JSON.parse(args[idx + 1]) } catch { return null }
}

async function handleLine(line) {
  let m
  try { m = JSON.parse(line) } catch { return }
  if (m.start) {
    start = m.start
    const dir = m.start.dir
    const read = (rel) => { try { return fs.readFileSync(path.join(dir, rel), "utf8") } catch { return null } }
    let mcpConfig = null
    try { mcpConfig = JSON.parse(fs.readFileSync(path.join(process.env.HOME, ".gemini", "config", "mcp_config.json"), "utf8")) } catch {}
    mcpUrl = mcpConfig?.mcpServers?.t?.url ?? null
    let mcpInit = null
    if (mcpUrl) {
      const discover = await mcpPost(mcpUrl, { jsonrpc: "2.0", id: 0, method: "server/discover" })
      const init = await mcpPost(mcpUrl, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } })
      const initialized = await mcpPost(mcpUrl, { jsonrpc: "2.0", method: "notifications/initialized" })
      const listed = await mcpPost(mcpUrl, { jsonrpc: "2.0", id: 2, method: "tools/list" })
      mcpInit = {
        discoverError: discover.body?.error?.code ?? null,
        serverInfo: init.body?.result?.serverInfo ?? null,
        initializedStatus: initialized.status,
        tools: listed.body?.result?.tools ?? [],
      }
    }
    fs.writeFileSync(process.env.FAKE_TUI_RECORD, JSON.stringify({
      path: m.start.path,
      dir,
      home: process.env.HOME,
      args: m.start.args,
      settings: parseSettings(m.start.args),
      files: listing(dir),
      agentsMd: read("AGENTS.md"),
      skills: read(path.join(".agents", "skills.json")),
      hook: runPreToolHook(dir, "run_command", { CommandLine: "ls" }),
      mcpHook: mcpUrl ? runPreToolHook(dir, "mcp_t_probe", {}) : null,
      postStopBefore: runPostInvocationHooks(dir),
      mcpConfig,
      mcpInit,
    }))
    out({ started: true })
    out({ screen: `agy\n────\n>\n────\n  ${READY}` })
  } else if (typeof m.write === "string") {
    if (m.write !== "\r") {
      const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(m.write)?.[1]
      const files = paste != null && !process.env.FAKE_TUI_NO_MEDIA ? mediaOf(paste) : null
      if (files) {
        for (const f of files) media.push({ name: path.basename(f), base64: fs.readFileSync(f).toString("base64") })
        out({ screen: `agy\n  ▸ 📎 ${media.length} media attached  (ctrl+o to expand)\n────\n>\n────\n  ${READY}` })
        return
      }
      typed += m.write
      if (paste != null) out({ screen: `agy\n────\n> ${typed.replace(/\x1b\[20[01]~/g, "")}\n────\n  ${READY}` })
      return
    }
    const prompt = typed.replace(/^\x1b\[200~/, "").replace(/\x1b\[201~$/, "")
    out({ screen: `> ${prompt}\n  ${BUSY}` })
    const ac = path.join(process.env.HOME, ".gemini", "antigravity-cli")
    if (process.env.FAKE_TUI_REFRESH_TOKEN) {
      fs.mkdirSync(ac, { recursive: true })
      fs.writeFileSync(path.join(ac, "antigravity-oauth-token"), process.env.FAKE_TUI_REFRESH_TOKEN, { mode: 0o600 })
    }
    const logs = path.join(ac, "brain", "fake-conversation", ".system_generated", "logs")
    fs.mkdirSync(logs, { recursive: true })
    const asked = { type: "USER_INPUT", content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>${media.length ? `\n<ADDITIONAL_METADATA>\nThe user has uploaded ${media.length} image(s)\n</ADDITIONAL_METADATA>` : ""}` }
    const pieces = process.env.FAKE_TUI_STREAM ? JSON.parse(process.env.FAKE_TUI_STREAM) : null
    const plannedCalls = process.env.FAKE_TUI_TOOL_CALLS ? JSON.parse(process.env.FAKE_TUI_TOOL_CALLS) : null
    const hasCustomText = process.env.FAKE_TUI_TEXT !== undefined
    const answer = pieces ? pieces.join("") : (hasCustomText ? process.env.FAKE_TUI_TEXT : (plannedCalls ? "" : "the fake's answer"))

    const executeToolCalls = async () => {
      if (!plannedCalls?.length || !mcpUrl) return { toolHookDecisions: null, postStopAfter: null, dbToolCalls: [] }
      const toolHookDecisions = []
      const dbToolCalls = []
      let rpcId = 10
      for (const tc of plannedCalls) {
        const prefixed = `mcp_t_${tc.name}`
        toolHookDecisions.push({ name: prefixed, decisions: runPreToolHook(start.dir, prefixed, tc.arguments ?? {}) })
        await mcpPost(mcpUrl, {
          jsonrpc: "2.0",
          id: rpcId++,
          method: "tools/call",
          params: { name: tc.name, arguments: tc.arguments ?? {} },
        })
        if (tc.id) {
          dbToolCalls.push({ id: tc.id, name: prefixed, arguments: JSON.stringify(tc.arguments ?? {}) })
        }
      }
      const postStopAfter = runPostInvocationHooks(start.dir)
      return { toolHookDecisions, postStopAfter, dbToolCalls }
    }

    const writeDbRow = (dbToolCalls, text) => {
      const { Database } = require("bun:sqlite")
      fs.mkdirSync(path.join(ac, "conversations"), { recursive: true })
      const db = new Database(path.join(ac, "conversations", "fake-conversation.db"))
      db.run("PRAGMA journal_mode = WAL")
      db.run("CREATE TABLE IF NOT EXISTS steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob)")
      db.run("INSERT OR REPLACE INTO steps VALUES (0, 14, 3, ?)", [Uint8Array.from([8, 14])])
      db.run("INSERT OR REPLACE INTO steps VALUES (1, 15, 3, ?)", [payload(3, text, dbToolCalls)])
      db.close()
    }

    const finish = async () => {
      const { toolHookDecisions, postStopAfter, dbToolCalls } = await executeToolCalls()
      if (dbToolCalls.length && !pieces) writeDbRow(dbToolCalls, answer)
      const planner = { type: "PLANNER_RESPONSE" }
      if (answer) planner.content = answer
      if (plannedCalls?.length) {
        planner.tool_calls = plannedCalls.map((tc) => ({ name: `mcp_t_${tc.name}`, args: tc.arguments ?? {} }))
      }
      fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.turn`, JSON.stringify({ prompt, media, toolHookDecisions, postStopAfter }))
      fs.writeFileSync(path.join(logs, "transcript_full.jsonl"), [asked, planner].map((r) => JSON.stringify(r)).join("\n") + "\n")
      setTimeout(() => out({ screen: `> ${prompt}\n${answer}\n  ${READY}` }), 150)
    }

    if (!pieces) {
      await finish()
      return
    }
    fs.writeFileSync(path.join(logs, "transcript_full.jsonl"), JSON.stringify(asked) + "\n")
    const { Database } = require("bun:sqlite")
    fs.mkdirSync(path.join(ac, "conversations"), { recursive: true })
    const db = new Database(path.join(ac, "conversations", "fake-conversation.db"))
    db.run("PRAGMA journal_mode = WAL")
    db.run("CREATE TABLE IF NOT EXISTS steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob)")
    db.run("INSERT INTO steps VALUES (0, 14, 3, ?)", [Uint8Array.from([8, 14])])
    const dbToolCalls = (plannedCalls ?? []).filter((tc) => tc.id).map((tc) => ({
      id: tc.id,
      name: `mcp_t_${tc.name}`,
      arguments: JSON.stringify(tc.arguments ?? {}),
    }))
    await new Promise((resolve) => {
      let i = 0
      const next = () => {
        i++
        const text = pieces.slice(0, i).join("")
        const done = i >= pieces.length
        db.run("INSERT OR REPLACE INTO steps VALUES (1, 15, ?, ?)", [done ? 3 : 8, payload(done ? 3 : 8, text, done ? dbToolCalls : [])])
        out({ screen: `> ${prompt}\n${text}\n  ${BUSY}` })
        if (!done) return setTimeout(next, Number(process.env.FAKE_TUI_STREAM_MS || 300))
        db.close()
        resolve()
      }
      setTimeout(next, 100)
    })
    await finish()
  } else if (m.stop) {
    out({ exit: { code: 0 } })
    process.exit(0)
  }
}

let chain = Promise.resolve()
const rl = readline.createInterface({ input: process.stdin })
rl.on("line", (line) => {
  chain = chain.then(() => handleLine(line)).catch((err) => {
    out({ error: String(err?.message ?? err) })
  })
})
rl.on("close", () => process.exit(0))
