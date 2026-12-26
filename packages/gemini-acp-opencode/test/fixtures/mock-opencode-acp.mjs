import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"

const args = process.argv.slice(2)
const logFile = process.env.MOCK_ACP_LOG || ""

function recordLog(entry) {
  if (!logFile) return
  try {
    fs.appendFileSync(logFile, JSON.stringify({ at: Date.now(), pid: process.pid, ...entry }) + "\n")
  } catch {}
}

if (args[0] === "session" && args[1] === "delete" && args[2]) {
  recordLog({ event: "session_delete_cli", sessionId: args[2] })
  if (args[2] === "ses_not_found") {
    process.stderr.write(`Session not found: ${args[2]}\n`)
    process.exit(1)
  }
  if (args[2] === "ses_delete_fail") {
    process.stderr.write("database busy\n")
    process.exit(1)
  }
  process.exit(0)
}

function isIsolatedProfileDataDir(dataDir) {
  if (!dataDir) return false
  try {
    const parent = path.dirname(dataDir)
    return (
      fs.existsSync(path.join(parent, "state"))
      && fs.existsSync(path.join(parent, "config"))
      && fs.existsSync(path.join(parent, "cache"))
    )
  } catch {
    return false
  }
}

function authStorePath() {
  const dataDir = process.env.XDG_DATA_HOME || ""
  if (isIsolatedProfileDataDir(dataDir)) {
    return path.join(dataDir, "opencode", "mock-auth.json")
  }
  if (process.env.MOCK_ACP_AUTH_FILE) {
    return process.env.MOCK_ACP_AUTH_FILE
  }
  return ""
}

function defaultFallbackCredentials() {
  if (process.env.MOCK_ACP_SIGNED_OUT === "1") return []
  const email = process.env.MOCK_ACP_EMAIL || "test-user@example.com"
  const sub = process.env.MOCK_ACP_SUB || "sub-default-001"
  return [
    {
      id: "cred_mock_default",
      integrationID: "google-ai-plan",
      label: email,
      active: true,
      value: {
        type: "oauth",
        methodID: "google",
        refresh: "mock-refresh-default",
        access: "mock-access-default",
        expires: Date.now() + 3600_000,
        metadata: { email, sub },
      },
    },
  ]
}

function loadStoredCredentials() {
  const storePath = authStorePath()
  if (storePath) {
    if (!fs.existsSync(storePath)) return []
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return defaultFallbackCredentials()
}

function saveStoredCredentials(creds) {
  const storePath = authStorePath()
  if (!storePath) return
  fs.mkdirSync(path.dirname(storePath), { recursive: true })
  fs.writeFileSync(storePath, JSON.stringify(creds, null, 2))
}

function activeCredential() {
  const creds = loadStoredCredentials().filter(c => (c.integrationID || "google-ai-plan") === "google-ai-plan")
  return creds.find(c => c.active) || creds[0] || null
}

if (args[0] === "auth" && args[1] === "list") {
  recordLog({ event: "auth_list", standalone: args.includes("--standalone") })
  if (process.env.MOCK_ACP_AUTH_STDERR_FAIL === "1") {
    process.stderr.write("Fatal: keyring locked\n")
    process.exit(2)
  }
  const wantsJson = args.includes("--format") && args[args.indexOf("--format") + 1] === "json"
  if (wantsJson && process.env.MOCK_ACP_LEGACY_TEXT_AUTH === "1") {
    process.stderr.write("ERROR\n  Unrecognized flag: --format in command opencode auth list\n")
    process.exit(1)
  }
  const creds = loadStoredCredentials().filter(c => (c.integrationID || "google-ai-plan") === "google-ai-plan")
  if (wantsJson) {
    if (creds.length === 0) {
      process.stdout.write("[]\n")
      process.exit(0)
    }
    const json = [
      {
        id: "google-ai-plan",
        name: "Google AI plan",
        connections: creds.map(c => ({
          type: "credential",
          id: c.id || "cred_mock",
          label: c.label || c.value?.metadata?.email || "unknown",
          method: c.value?.type || "oauth",
        })),
      },
    ]
    process.stdout.write(JSON.stringify(json, null, 2) + "\n")
    process.exit(0)
  }
  if (creds.length === 0) {
    process.stdout.write("┌  Credentials\n│  No credentials stored\n└\n")
    process.exit(0)
  }
  const lines = creds.map(c => `│  ●  Google AI Plan (${c.label || c.value?.metadata?.email || "user@example.com"}) oauth stored`)
  process.stdout.write(`┌  Credentials\n${lines.join("\n")}\n└\n`)
  process.exit(0)
}

if (args[0] === "auth" && args[1] === "export") {
  if (process.env.MOCK_ACP_EXPORT_FAIL === "1") {
    process.stderr.write("ERROR: export unavailable\n")
    process.exit(1)
  }
  const creds = loadStoredCredentials().filter(c => (c.integrationID || "google-ai-plan") === "google-ai-plan")
  process.stdout.write(JSON.stringify(creds, null, 2) + "\n")
  process.exit(0)
}

if (args[0] === "auth" && args[1] === "import") {
  if (process.env.MOCK_ACP_IMPORT_FAIL === "1") {
    process.stderr.write("ERROR: import rejected\n")
    process.exit(1)
  }
  let body = ""
  process.stdin.setEncoding("utf8")
  process.stdin.on("data", chunk => { body += chunk })
  process.stdin.on("end", () => {
    try {
      const parsed = JSON.parse(body)
      const list = Array.isArray(parsed) ? parsed : [parsed]
      if (list.some(item => item?.value?.metadata?.mockImportFail === true)) {
        process.stderr.write("ERROR: simulated import failure for credential\n")
        process.exit(1)
      }
      saveStoredCredentials(list)
      process.stderr.write(`Imported ${list.length} credential\n`)
      process.exit(0)
    } catch (err) {
      process.stderr.write(`ERROR: invalid JSON: ${err.message}\n`)
      process.exit(1)
    }
  })
  await new Promise(() => {})
}

if (args[0] === "serve") {
  const expectedPw = process.env.OPENCODE_SERVER_PASSWORD || ""
  const expectedAuth = expectedPw ? `Basic ${Buffer.from(`opencode:${expectedPw}`).toString("base64")}` : ""
  const bootPollsRequired = Number(process.env.MOCK_OAUTH_BOOT_POLLS || 0)
  const pendingPollsRequired = Number(process.env.MOCK_OAUTH_PENDING_POLLS || 1)
  const oauthMode = process.env.MOCK_OAUTH_MODE === "code" ? "code" : "auto"
  const oauthOutcome = process.env.MOCK_OAUTH_OUTCOME || "complete"
  const oauthEmail = process.env.MOCK_OAUTH_EMAIL || "oauth-user@example.com"
  const oauthSub = process.env.MOCK_OAUTH_SUB || "sub-oauth-002"
  const oauthModels = process.env.MOCK_OAUTH_MODELS ? JSON.parse(process.env.MOCK_OAUTH_MODELS) : null

  let integrationPolls = 0
  let statusPolls = 0
  let activeAttemptId = ""

  const saveOAuthCred = () => {
    saveStoredCredentials([
      {
        id: `cred_oauth_${Date.now()}`,
        integrationID: "google-ai-plan",
        label: oauthEmail,
        active: true,
        value: {
          type: "oauth",
          methodID: "google",
          refresh: `mock-refresh-${oauthSub}`,
          access: `mock-access-${oauthSub}`,
          expires: Date.now() + 3600_000,
          metadata: {
            email: oauthEmail,
            sub: oauthSub,
            ...(oauthModels ? { mockModels: oauthModels } : {}),
          },
        },
      },
    ])
  }

  const server = http.createServer((req, res) => {
    if (expectedAuth && req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ _tag: "UnauthorizedError", message: "Authentication required" }))
      return
    }
    const url = new URL(req.url, "http://127.0.0.1")
    if (req.method === "GET" && url.pathname === "/api/integration") {
      integrationPolls++
      const ready = integrationPolls > bootPollsRequired && process.env.MOCK_OAUTH_NO_INTEGRATION !== "1"
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({
        data: ready
          ? [{ id: "google-ai-plan", name: "Google AI plan", methods: [{ id: "google", type: "oauth" }], connections: [] }]
          : [],
      }))
      return
    }
    if (req.method === "POST" && url.pathname === "/api/integration/google-ai-plan/connect/oauth") {
      if (process.env.MOCK_OAUTH_START_FAIL === "1") {
        res.writeHead(500, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ message: "Simulated OAuth start failure" }))
        return
      }
      activeAttemptId = `con_mock_${Date.now()}`
      statusPolls = 0
      const port = server.address().port
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({
        data: {
          attemptID: activeAttemptId,
          url: `https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A${port}%2Foauth2callback&state=mock`,
          instructions: oauthMode === "code" ? "Paste authorization code." : "Complete Google sign-in in your browser.",
          mode: oauthMode,
          time: { created: Date.now(), expires: Date.now() + 600_000 },
        },
      }))
      return
    }
    const statusMatch = /^\/api\/integration\/google-ai-plan\/connect\/oauth\/([^/]+)$/.exec(url.pathname)
    if (statusMatch && req.method === "GET") {
      statusPolls++
      const now = Date.now()
      if (oauthOutcome === "hang" || statusPolls <= pendingPollsRequired) {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ data: { status: "pending", time: { created: now, expires: now + 600_000 } } }))
        return
      }
      if (oauthOutcome === "failed") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ data: { status: "failed", message: "Google denied consent", time: { created: now, expires: now + 600_000 } } }))
        return
      }
      if (oauthOutcome === "expired") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ data: { status: "expired", time: { created: now, expires: now } } }))
        return
      }
      if (process.env.MOCK_OAUTH_SKIP_SAVE !== "1") {
        saveOAuthCred()
      }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ data: { status: "complete", time: { created: now, expires: now + 600_000 } } }))
      return
    }
    if (statusMatch && req.method === "DELETE") {
      recordLog({ event: "oauth_cancelled", attemptId: statusMatch[1] })
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    const completeMatch = /^\/api\/integration\/google-ai-plan\/connect\/oauth\/([^/]+)\/complete$/.exec(url.pathname)
    if (completeMatch && req.method === "POST") {
      let raw = ""
      req.on("data", chunk => { raw += chunk.toString("utf8") })
      req.on("end", () => {
        let parsed = {}
        try { parsed = JSON.parse(raw) } catch {}
        if (!parsed.code || parsed.code === "bad-code") {
          res.writeHead(400, { "Content-Type": "application/json" })
          res.end(JSON.stringify({ message: "invalid_grant: bad authorization code" }))
          return
        }
        if (process.env.MOCK_OAUTH_SKIP_SAVE !== "1") {
          saveOAuthCred()
        }
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
      })
      return
    }
    res.writeHead(404)
    res.end("not found")
  })

  server.listen(0, "127.0.0.1", () => {
    const addr = server.address()
    process.stdout.write(`opencode server listening on http://127.0.0.1:${addr.port}\n`)
  })
  await new Promise(() => {})
}

if (args[0] !== "acp") {
  process.stderr.write(`Unknown command: ${args.join(" ")}\n`)
  process.exit(1)
}

const DEFAULT_MODELS = [
  { value: "google-ai-plan/gemini-helium", name: "Google AI Ultra plan / Gemini Helium" },
  { value: "google-ai-plan/gemini-4-neon", name: "Google AI Plan / Gemini 4 Neon" },
  { value: "google-ai-plan/gemini-4-carbon", name: "Google AI Plan / Gemini 4 Carbon" },
  { value: "google-ai-plan/gemini-3.5-flash-lite", name: "Google AI Plan / Gemini 3.5 Flash Lite" },
  { value: "google-ai-plan/gemini-no-effort", name: "Google AI Plan / Gemini No Effort" },
  { value: "openai/gpt-5", name: "OpenAI / GPT-5" },
]

function modelsForCurrentAccount() {
  const cred = activeCredential()
  const custom = cred?.value?.metadata?.mockModels
  if (Array.isArray(custom) && custom.length > 0) return custom
  return DEFAULT_MODELS
}

function effortOptionsFor(modelValue, currentValue = "high") {
  if (modelValue.endsWith("gemini-no-effort")) {
    return null
  }
  if (modelValue.endsWith("gemini-helium")) {
    const opts = [
      { value: "minimal", name: "Minimal" },
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
      { value: "xhigh", name: "Extra High" },
    ]
    return {
      id: "effort",
      category: "thought_level",
      currentValue: opts.some(o => o.value === currentValue) ? currentValue : "high",
      options: opts,
    }
  }
  if (modelValue.endsWith("gemini-3.5-flash-lite")) {
    const opts = [
      { value: "minimal", name: "Minimal" },
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
    ]
    return {
      id: "effort",
      category: "thought_level",
      currentValue: opts.some(o => o.value === currentValue) ? currentValue : "high",
      options: opts,
    }
  }
  const opts = modelValue.endsWith("gemini-4-carbon")
    ? [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
      ]
    : [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra High" },
      ]
  return {
    id: "effort",
    category: "thought_level",
    currentValue: opts.some(o => o.value === currentValue) ? currentValue : "high",
    options: opts,
  }
}

function buildConfigOptions(modelValue, effortValue) {
  const list = [
    {
      id: "model",
      currentValue: modelValue,
      options: modelsForCurrentAccount(),
    },
  ]
  const effortOpt = effortOptionsFor(modelValue, effortValue)
  if (effortOpt) list.push(effortOpt)
  return list
}

let sessionCount = 0
let serverRpcSeq = 9000
const sessions = new Map()
const permWaiters = new Map()
const clientRpcWaiters = new Map()

function sendAcp(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n")
}

function createSessionState(sessionId, cwd = "") {
  let systemPrompt = ""
  if (cwd) {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(cwd, "opencode.json"), "utf8"))
      if (typeof cfg?.agent?.build?.prompt === "string") {
        systemPrompt = cfg.agent.build.prompt
      }
    } catch {}
  }
  const state = {
    sessionId,
    cwd,
    systemPrompt,
    model: "google-ai-plan/gemini-4-neon",
    effort: "high",
    mcpClient: null,
    latestTools: [],
    cancelWaiter: null,
  }
  sessions.set(sessionId, state)
  return state
}

function getSessionState(sessionId) {
  return sessions.get(sessionId) || null
}

function createStdioMcpClient(serverSpec, onToolsChanged) {
  const env = { ...process.env }
  for (const item of serverSpec.env || []) {
    env[item.name] = item.value
  }
  let mcpSeq = 1
  const mcpWaiters = new Map()
  let mcpBuf = ""
  const child = spawn(serverSpec.command, serverSpec.args || [], {
    env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })

  const rpc = (method, params = {}) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return Promise.reject(new Error("MCP server not started"))
    }
    const id = mcpSeq++
    return new Promise((resolve, reject) => {
      mcpWaiters.set(id, { resolve, reject })
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
    })
  }

  child.stdout.on("data", chunk => {
    mcpBuf += chunk.toString("utf8")
    let nl
    while ((nl = mcpBuf.indexOf("\n")) >= 0) {
      const line = mcpBuf.slice(0, nl).trim()
      mcpBuf = mcpBuf.slice(nl + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      if (Object.hasOwn(msg, "id") && !msg.method) {
        const w = mcpWaiters.get(msg.id)
        if (!w) continue
        mcpWaiters.delete(msg.id)
        if (msg.error) w.reject(new Error(msg.error.message || "MCP error"))
        else w.resolve(msg.result)
      } else if (msg.method === "notifications/tools/list_changed") {
        recordLog({ event: "mcp_tools_list_changed" })
        void onToolsChanged()
      }
    }
  })

  child.once("close", () => {
    for (const [, w] of mcpWaiters) {
      w.reject(new Error("MCP server closed"))
    }
    mcpWaiters.clear()
  })

  return {
    transport: "stdio",
    async init() {
      await rpc("initialize", { protocolVersion: "2025-11-25" })
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n")
    },
    rpc,
    async stop() {
      for (const [, w] of mcpWaiters) {
        w.reject(new Error("MCP server stopped"))
      }
      mcpWaiters.clear()
      if (child.exitCode !== null || child.signalCode !== null) return
      const closed = new Promise(resolve => child.once("close", resolve))
      try { child.stdin.end() } catch {}
      const killTimer = setTimeout(() => {
        try { child.kill() } catch {}
      }, 250)
      try {
        await closed
      } finally {
        clearTimeout(killTimer)
      }
    },
  }
}

function createHttpMcpClient(serverSpec, onToolsChanged) {
  const urlObj = new URL(serverSpec.url)
  const baseHeaders = {}
  for (const h of serverSpec.headers || []) {
    if (h?.name) baseHeaders[h.name] = h.value
  }
  let mcpSeq = 1
  let mcpSessionId = ""
  let sseReq = null
  let sseRes = null
  let stopped = false

  const httpRequest = (method, body = null, extraHeaders = {}) => new Promise((resolve, reject) => {
    const payload = body === null ? null : JSON.stringify(body)
    const headers = {
      ...baseHeaders,
      ...(mcpSessionId ? { "mcp-session-id": mcpSessionId } : {}),
      ...(payload !== null ? {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload, "utf8"),
      } : {}),
      ...extraHeaders,
    }
    const req = http.request({
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname + urlObj.search,
      method,
      headers,
    }, res => {
      const chunks = []
      res.on("data", c => chunks.push(c))
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8")
        resolve({ status: res.statusCode || 0, headers: res.headers, text })
      })
    })
    req.on("error", reject)
    if (payload !== null) req.write(payload)
    req.end()
  })

  const rpc = async (method, params = {}) => {
    if (stopped) throw new Error("HTTP MCP client stopped")
    const id = mcpSeq++
    const res = await httpRequest("POST", { jsonrpc: "2.0", id, method, params })
    if (res.headers["mcp-session-id"]) {
      mcpSessionId = String(res.headers["mcp-session-id"])
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP MCP ${method} failed (${res.status})`)
    }
    const parsed = JSON.parse(res.text)
    if (parsed.error) throw new Error(parsed.error.message || "MCP error")
    return parsed.result
  }

  const openSse = () => new Promise(resolve => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      resolve()
    }
    sseReq = http.request({
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname + urlObj.search,
      method: "GET",
      headers: {
        ...baseHeaders,
        Accept: "text/event-stream",
        ...(mcpSessionId ? { "mcp-session-id": mcpSessionId } : {}),
      },
    }, res => {
      sseRes = res
      let buf = ""
      res.setEncoding("utf8")
      res.on("data", chunk => {
        buf += chunk
        done()
        let idx
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          for (const line of block.split(/\r?\n/)) {
            if (!line.startsWith("data:")) continue
            const raw = line.slice(5).trim()
            if (!raw) continue
            try {
              const msg = JSON.parse(raw)
              if (msg.method === "notifications/tools/list_changed") {
                recordLog({ event: "mcp_tools_list_changed" })
                void onToolsChanged()
              }
            } catch {}
          }
        }
      })
      res.on("end", done)
      res.on("error", done)
      done()
    })
    sseReq.on("error", done)
    sseReq.end()
  })

  return {
    transport: "http",
    async init() {
      await rpc("initialize", { protocolVersion: "2025-11-25" })
      await httpRequest("POST", { jsonrpc: "2.0", method: "notifications/initialized" })
      await openSse()
    },
    rpc,
    async stop() {
      if (stopped) return
      stopped = true
      try { sseRes?.destroy() } catch {}
      try { sseReq?.destroy() } catch {}
      sseRes = null
      sseReq = null
      await httpRequest("DELETE").catch(() => {})
    },
  }
}

async function refreshSessionMcpTools(state) {
  if (!state?.mcpClient) return []
  const res = await state.mcpClient.rpc("tools/list", {})
  state.latestTools = Array.isArray(res?.tools) ? res.tools : []
  recordLog({ event: "mcp_tools_list", sessionId: state.sessionId, tools: state.latestTools.map(t => t.name) })
  return state.latestTools
}

async function startSessionMcp(state, serverSpec) {
  if (!serverSpec) return
  const onChanged = () => refreshSessionMcpTools(state).catch(() => {})
  const client = serverSpec.type === "http"
    ? createHttpMcpClient(serverSpec, onChanged)
    : createStdioMcpClient(serverSpec, onChanged)
  state.mcpClient = client
  await client.init()
  await refreshSessionMcpTools(state)
}

async function stopSessionMcp(state) {
  if (!state?.mcpClient) return
  const client = state.mcpClient
  state.mcpClient = null
  await client.stop().catch(() => {})
}

async function stopAllSessionMcps() {
  await Promise.allSettled([...sessions.values()].map(s => stopSessionMcp(s)))
}

function sendThought(sessionId, text) {
  sendAcp({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text },
      },
    },
  })
}

function sendText(sessionId, text) {
  sendAcp({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    },
  })
}

async function handlePrompt(id, params) {
  const sessionId = params.sessionId
  const state = getSessionState(sessionId) || createSessionState(sessionId)
  const parts = Array.isArray(params.prompt) ? params.prompt : []
  const promptText = parts.map(p => (p.type === "text" ? p.text : `[${p.type}:${p.mimeType || ""}]`)).join("\n")
  const activePromptText = promptText.includes("[Current Turn]\n")
    ? promptText.split("[Current Turn]\n").pop()
    : promptText
  recordLog({
    event: "session_prompt",
    sessionId,
    model: state.model,
    effort: state.effort,
    promptText,
    accountEmail: activeCredential()?.value?.metadata?.email || "",
    xdgDataHome: process.env.XDG_DATA_HOME || "",
    tools: state.latestTools.map(t => t.name),
    mcpTransport: state.mcpClient?.transport || "none",
  })

  if (activePromptText.includes("[TEST:SPLIT_UTF8]")) {
    const frame = Buffer.from(JSON.stringify({
      jsonrpc: "2.0", method: "session/update",
      params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "分段测试 🧰" } } },
    }) + "\n")
    const cut = frame.indexOf("段") + 1
    process.stdout.write(frame.subarray(0, cut))
    await new Promise(resolve => setTimeout(resolve, 20))
    process.stdout.write(frame.subarray(cut))
    sendAcp({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } })
    return
  }

  if (activePromptText.includes("[TEST:ECHO_SYSTEM]")) {
    sendText(sessionId, `SYS=${state.systemPrompt} SESSION=${sessionId} MODEL=${state.model}`)
    sendAcp({
      jsonrpc: "2.0",
      id,
      result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 10 } },
    })
    return
  }

  if (activePromptText.includes("[TEST:WHOAMI]")) {
    const cred = activeCredential()
    const email = cred?.value?.metadata?.email || cred?.label || "unknown"
    const sub = cred?.value?.metadata?.sub || ""
    const profile = process.env.XDG_DATA_HOME ? path.basename(path.dirname(process.env.XDG_DATA_HOME)) : "default"
    sendText(sessionId, `WHOAMI email=${email} sub=${sub} profile=${profile} model=${state.model}`)
    sendAcp({
      jsonrpc: "2.0",
      id,
      result: {
        stopReason: "end_turn",
        usage: { inputTokens: 12, outputTokens: 10 },
      },
    })
    return
  }

  if (activePromptText.includes("[TEST:CRASH_PRE_STREAM]")) {
    await stopAllSessionMcps()
    process.stderr.write("Simulated fatal pre-stream crash\n")
    process.exit(137)
  }

  if (activePromptText.includes("[TEST:CRASH_MID_STREAM]")) {
    sendText(sessionId, "Partial output before process crash...")
    await new Promise(r => setTimeout(r, 25))
    await stopAllSessionMcps()
    process.stderr.write("Simulated mid-stream crash\n")
    process.exit(139)
  }

  if (activePromptText.includes("[TEST:ERROR_401]")) {
    sendAcp({
      jsonrpc: "2.0",
      id,
      error: { code: -32000, message: "Authentication required: not logged in to Google AI plan" },
    })
    return
  }

  if (activePromptText.includes("[TEST:ERROR_429_RPC_DATA]")) {
    sendAcp({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32603,
        message: "Internal error",
        data: { message: "RESOURCE_EXHAUSTED: quota exceeded for model" },
      },
    })
    return
  }

  if (activePromptText.includes("[TEST:RETRY_NOTICE_ERROR]")) {
    sendAcp({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "session_info_update",
          _meta: {
            "opencode/retry": {
              message: "429 Too Many Requests: retry-after: 12",
            },
          },
        },
      },
    })
    await new Promise(r => setTimeout(r, 10))
    sendAcp({
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: "Internal error" },
    })
    return
  }

  if (activePromptText.includes("[TEST:ERROR_400]")) {
    sendAcp({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32602,
        message: "INVALID_ARGUMENT: context length exceeded",
      },
    })
    return
  }

  if (activePromptText.includes("[TEST:ACP_MONTHLY]") || activePromptText.includes("[TEST:ACP_BURST]")) {
    const monthly = activePromptText.includes("[TEST:ACP_MONTHLY]")
    sendAcp({ jsonrpc: "2.0", id, error: {
      code: -32003,
      message: monthly ? "You've reached your monthly Google AI Ultra allowance in third-party apps." : "Slow down",
      data: { service: "session", errorName: "provider.quota", status: monthly ? 402 : 429, retryAfterMs: monthly ? 15000 : 12001 },
    } })
    return
  }

  if (activePromptText.includes("[TEST:MONTHLY_MID_STREAM]")) {
    sendText(sessionId, "Partial output")
    sendAcp({ jsonrpc: "2.0", id, error: { code: -32000, message: "Monthly Google AI Ultra allowance reached. Resets in 2h 10m." } })
    return
  }

  if (activePromptText.includes("[TEST:ERROR_MID_STREAM]")) {
    sendText(sessionId, "Partial stream before failure...")
    await new Promise(r => setTimeout(r, 20))
    sendAcp({
      jsonrpc: "2.0",
      id,
      error: { code: -32000, message: "Service unavailable: 503 overloaded" },
    })
    return
  }

  if (activePromptText.includes("[TEST:MAX_TOKENS]")) {
    sendText(sessionId, "Truncated output hitting token ceiling")
    sendAcp({
      jsonrpc: "2.0",
      id,
      result: {
        stopReason: "max_tokens",
        usage: { inputTokens: 22, outputTokens: 64 },
      },
    })
    return
  }

  if (activePromptText.includes("[TEST:SLOW_CANCEL]") || activePromptText.includes("[TEST:SLOW_HOLD]")) {
    sendText(sessionId, "Starting long task...")
    await new Promise(resolve => {
      state.cancelWaiter = resolve
    })
    sendAcp({
      jsonrpc: "2.0",
      id,
      result: { stopReason: "cancelled" },
    })
    return
  }

  if (activePromptText.includes("[TEST:UNKNOWN_CLIENT_RPC]")) {
    const rpcId = ++serverRpcSeq
    const rpcResp = await new Promise(resolve => {
      clientRpcWaiters.set(rpcId, resolve)
      sendAcp({
        jsonrpc: "2.0",
        id: rpcId,
        method: "client/unsupported_feature",
        params: { foo: "bar" },
      })
    })
    sendText(sessionId, `CLIENT_RPC_ERR code=${rpcResp?.error?.code} msg=${rpcResp?.error?.message || ""}`)
    sendAcp({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } })
    return
  }

  if (activePromptText.includes("[TEST:PARALLEL_TOOLS]")) {
    sendThought(sessionId, "Planning parallel tool calls.")
    sendText(sessionId, "Reading two items.")
    const [resA, resB] = await Promise.all([
      state.mcpClient.rpc("tools/call", { name: "Read", arguments: { path: "a.png" } }),
      state.mcpClient.rpc("tools/call", { name: "Grep", arguments: { pattern: "foo" } }),
    ])
    recordLog({ event: "parallel_tool_results", sessionId, resA, resB })
    if (activePromptText.includes("[TEST:EXIT_AFTER_TOOLS]")) {
      sendText(sessionId, "Tools submitted")
      process.exit(1)
    }
    const hasImage = Array.isArray(resA?.content) && resA.content.some(c => c.type === "image")
    const combinedText = [
      ...(resA?.content || []).filter(c => c.type === "text").map(c => c.text),
      ...(resB?.content || []).filter(c => c.type === "text").map(c => c.text),
    ].join(" | ")
    sendText(sessionId, `TOOLS_DONE image=${hasImage} bError=${!!resB?.isError} text=${combinedText}`)
    sendAcp({
      jsonrpc: "2.0",
      id,
      result: {
        stopReason: "end_turn",
        usage: { inputTokens: 120, outputTokens: 45 },
      },
    })
    return
  }

  if (activePromptText.includes("[TEST:STAGGERED_TOOLS]")) {
    sendText(sessionId, "Calling staggered tools.")
    const p1 = state.mcpClient.rpc("tools/call", { name: "FirstTool", arguments: { step: 1 } })
    // Wait > TOOL_BATCH_WINDOW_MS (30ms) so FirstTool flushes and turn.sse becomes null
    await new Promise(r => setTimeout(r, 70))
    const p2 = state.mcpClient.rpc("tools/call", { name: "SecondTool", arguments: { step: 2 } })
    const [r1, r2] = await Promise.all([p1, p2])
    const t1 = r1?.content?.[0]?.text || ""
    const t2 = r2?.content?.[0]?.text || ""
    sendText(sessionId, `STAGGERED_DONE r1=${t1} r2=${t2}`)
    sendAcp({
      jsonrpc: "2.0",
      id,
      result: { stopReason: "end_turn" },
    })
    return
  }

  if (activePromptText.includes("[TEST:PERMISSION_CHECK]")) {
    const askPerm = params => {
      const permId = ++serverRpcSeq
      return new Promise(resolve => {
        permWaiters.set(permId, resolve)
        sendAcp({
          jsonrpc: "2.0",
          id: permId,
          method: "session/request_permission",
          params: { sessionId, ...params },
        })
      })
    }
    const [rAllowed, rBash, rColon, rEmpty] = await Promise.all([
      askPerm({
        toolCall: { name: "bridge_AllowedTool" },
        options: [
          { optionId: "allow", kind: "allow_once" },
          { optionId: "deny", kind: "reject_once" },
        ],
      }),
      askPerm({
        toolCall: { name: "bash" },
        options: [
          { optionId: "allow", kind: "allow_once" },
          { optionId: "deny", kind: "reject_once" },
        ],
      }),
      askPerm({
        toolCall: { title: "bridge:AllowedTool" },
        options: [
          { optionId: "always", kind: "allow_always" },
          { optionId: "never", kind: "reject_always" },
        ],
      }),
      askPerm({
        permission: "unknown_perm",
        options: [],
      }),
    ])
    sendText(
      sessionId,
      `PERM allowed=${rAllowed?.outcome?.optionId} bash=${rBash?.outcome?.optionId} colon=${rColon?.outcome?.optionId} empty=${rEmpty?.outcome?.outcome}`,
    )
    sendAcp({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } })
    return
  }

  // Default simple response echoing model, effort, tools, and prompt
  sendThought(sessionId, `Thinking on ${state.model} at ${state.effort}.`)
  sendText(
    sessionId,
    `ECHO model=${state.model} effort=${state.effort} tools=[${state.latestTools.map(t => t.name).join(",")}] prompt=${promptText}`,
  )
  sendAcp({
    jsonrpc: "2.0",
    id,
    result: {
      stopReason: "end_turn",
      usage: { inputTokens: 30, outputTokens: 15 },
    },
  })
}

async function handleAcpMessage(msg) {
  if (Object.hasOwn(msg, "id") && !msg.method && permWaiters.has(msg.id)) {
    const resolve = permWaiters.get(msg.id)
    permWaiters.delete(msg.id)
    resolve(msg.result)
    return
  }

  if (Object.hasOwn(msg, "id") && !msg.method && clientRpcWaiters.has(msg.id)) {
    const resolve = clientRpcWaiters.get(msg.id)
    clientRpcWaiters.delete(msg.id)
    resolve(msg)
    return
  }

  switch (msg.method) {
    case "initialize": {
      recordLog({ event: "acp_initialize" })
      if (process.env.MOCK_ACP_NOISY === "1") process.stdout.write("starting\nnull\n[]\n42\n")
      if (process.env.MOCK_ACP_INIT_HANG === "1") {
        recordLog({ event: "init_hang" })
        return
      }
      if (process.env.MOCK_ACP_CATALOG_FAIL === "1") {
        sendAcp({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32603, message: "Catalog probe failed" },
        })
        return
      }
      const httpMcp = process.env.MOCK_ACP_HTTP_MCP === "1"
      sendAcp({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: 1,
          serverInfo: { name: "mock-opencode-acp", version: "2.5.1" },
          ...(httpMcp ? {
            agentCapabilities: {
              mcpCapabilities: { http: true, sse: false },
              sessionCapabilities: { close: {}, delete: {} },
            },
          } : {}),
        },
      })
      return
    }
    case "session/new": {
      if (process.env.MOCK_ACP_NO_SESSION_ID === "1") {
        sendAcp({
          jsonrpc: "2.0",
          id: msg.id,
          result: { configOptions: [] },
        })
        return
      }
      if (process.env.MOCK_ACP_SIGNED_OUT === "1") {
        sendAcp({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            sessionId: "sess_signed_out",
            configOptions: [],
          },
        })
        return
      }
      const isolatedStore = authStorePath()
      if (isolatedStore && loadStoredCredentials().length === 0) {
        sendAcp({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            sessionId: "sess_isolated_signed_out",
            configOptions: [],
          },
        })
        return
      }
      sessionCount++
      const sessionId = `sess_mock_${process.pid}_${sessionCount}`
      const state = createSessionState(sessionId, msg.params?.cwd || "")
      const firstMcp = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers[0] : null
      recordLog({
        event: "session_new",
        sessionId,
        cwd: msg.params?.cwd,
        accountEmail: activeCredential()?.value?.metadata?.email || "",
        xdgDataHome: process.env.XDG_DATA_HOME || "",
        mcpCount: Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers.length : 0,
        mcpTransport: firstMcp ? (firstMcp.type === "http" ? "http" : "stdio") : "none",
        lightEnv: {
          OPENCODE_DISABLE_FILEWATCHER: process.env.OPENCODE_DISABLE_FILEWATCHER ?? null,
          OPENCODE_DISABLE_MODELS_FETCH: process.env.OPENCODE_DISABLE_MODELS_FETCH ?? null,
          OPENCODE_DISABLE_AUTOUPDATE: process.env.OPENCODE_DISABLE_AUTOUPDATE ?? null,
          OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: process.env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS ?? null,
        },
      })
      if (firstMcp && process.env.MOCK_ACP_SKIP_MCP !== "1") {
        await startSessionMcp(state, firstMcp)
      }
      const startDelayMs = Number(process.env.MOCK_ACP_START_DELAY_MS || 0)
      if (startDelayMs > 0) {
        await new Promise(r => setTimeout(r, startDelayMs))
      }
      recordLog({ event: "session_new_ready", sessionId })
      sendAcp({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          sessionId,
          configOptions: buildConfigOptions(state.model, state.effort),
        },
      })
      return
    }
    case "session/set_config_option": {
      const { sessionId, configId, value } = msg.params || {}
      const state = getSessionState(sessionId)
      if (configId === "model" && process.env.MOCK_ACP_HANG_MODEL && value?.includes(process.env.MOCK_ACP_HANG_MODEL)) {
        recordLog({ event: "model_hang", sessionId })
        return
      }
      if (
        configId === "model"
        && process.env.MOCK_ACP_FAIL_SET_MODEL
        && String(value || "").includes(process.env.MOCK_ACP_FAIL_SET_MODEL)
      ) {
        sendAcp({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32602, message: `INVALID_ARGUMENT: model ${value} rejected` },
        })
        return
      }
      const target = state || createSessionState(sessionId || "default")
      if (configId === "model") {
        target.model = value
        target.effort = "high"
      } else if (configId === "effort") {
        target.effort = value
      }
      recordLog({ event: "set_config_option", sessionId, configId, value, currentModel: target.model, currentEffort: target.effort })
      sendAcp({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          configOptions: buildConfigOptions(target.model, target.effort),
        },
      })
      return
    }
    case "session/prompt":
      void handlePrompt(msg.id, msg.params || {}).catch(err => {
        sendAcp({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32000, message: err?.message || "Prompt failed" },
        })
      })
      return
    case "session/cancel": {
      const sid = msg.params?.sessionId
      const state = getSessionState(sid)
      recordLog({ event: "session_cancel", sessionId: sid })
      if (state?.cancelWaiter && process.env.MOCK_ACP_WEDGED_CANCEL !== "1") {
        const w = state.cancelWaiter
        state.cancelWaiter = null
        w()
      }
      sendAcp({ jsonrpc: "2.0", id: msg.id, result: {} })
      return
    }
    case "session/close": {
      const sid = msg.params?.sessionId
      const state = getSessionState(sid)
      recordLog({ event: "session_close", sessionId: sid })
      if (state) {
        await stopSessionMcp(state)
      }
      sendAcp({ jsonrpc: "2.0", id: msg.id, result: {} })
      return
    }
    case "session/delete": {
      const sid = msg.params?.sessionId
      const state = getSessionState(sid)
      recordLog({ event: "session_delete", sessionId: sid })
      if (state) {
        await stopSessionMcp(state)
        sessions.delete(sid)
      }
      sendAcp({ jsonrpc: "2.0", id: msg.id, result: {} })
      return
    }
    default:
      if (Object.hasOwn(msg, "id")) {
        sendAcp({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: `Unknown method ${msg.method}` },
        })
      }
  }
}

let inBuf = ""
process.stdin.on("data", chunk => {
  inBuf += chunk.toString("utf8")
  let nl
  while ((nl = inBuf.indexOf("\n")) >= 0) {
    const line = inBuf.slice(0, nl).trim()
    inBuf = inBuf.slice(nl + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      continue
    }
    void handleAcpMessage(msg).catch(err => {
      if (Object.hasOwn(msg, "id")) {
        sendAcp({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32603, message: err?.message || "Internal mock error" },
        })
      }
    })
  }
})

process.stdin.on("close", async () => {
  await stopAllSessionMcps()
  process.exit(0)
})
