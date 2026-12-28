import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"

// The fake agy, its wrapper and its log live in a temp folder of their own.
const here = fs.mkdtempSync(path.join(os.tmpdir(), "fake-agy-bin-"))
const suffix = `-${process.pid}`
const fakeAgy = path.join(here, `fake-agy${suffix}.mjs`)
const wrapper = path.join(here, `agy${suffix}${process.platform === "win32" ? ".cmd" : ""}`)
const logPath = path.join(here, `fake-agy-log${suffix}`)
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-agy-state-"))
// Nobody set AGY_CLI_DISABLE_AUTO_UPDATE: the plugin's children get "true".
// A value the user set is passed on as written (test/platform.mjs, test/usage.mjs).
const originalAutoUpdate = process.env.AGY_CLI_DISABLE_AUTO_UPDATE
delete process.env.AGY_CLI_DISABLE_AUTO_UPDATE
delete process.env.AGY_BRIDGE_MINIMAL_AGENT
// Every ban-risk warning the bridge prints, from the first import on: none
// while AGY_BRIDGE_MINIMAL_AGENT is off, one in the process once it is on.
const minimalWarnings = []
{
  const write = process.stderr.write
  process.stderr.write = function (chunk, ...args) {
    if (String(chunk).includes('"event":"agy_bridge_warning"') && String(chunk).includes("AGY_BRIDGE_MINIMAL_AGENT")) minimalWarnings.push(String(chunk))
    return write.call(this, chunk, ...args)
  }
}
process.env.FAKE_AGY_LOG = logPath
process.env.FAKE_AGY_STATE = stateDir
const bridgeStateFile = path.join(stateDir, "bridge-sessions.json")
process.env.AGY_BRIDGE_STATE_FILE = bridgeStateFile
process.env.AGY_BRIDGE_TOOL_TIMEOUT_MS = "1000"
process.env.AGY_BRIDGE_TURN_TIMEOUT_MS = "5000"
// This fake agy never logs a preload of its sessions' MCP servers
// (plugins#2297): a session with tools waits this long for it, once per agy
process.env.AGY_BRIDGE_SESSION_MCP_MS = "50"

// Windows has no POSIX mode bits (stat mirrors the owner bits into group and other),
// so "private" is judged on the file ACL: no broad-group ACE may be present.
function windowsAclPrivate(file) {
  const broad = new Set(["everyone", "builtin\\users", "authenticated users", "nt authority\\authenticated users", "s-1-1-0", "s-1-5-11", "s-1-5-32-545"])
  let out
  try {
    out = execFileSync("icacls.exe", [file], { encoding: "utf8", windowsHide: true })
  } catch {
    return false
  }
  const principals = out.split(/\r?\n/)
    .map(line => line.trim())
    .map(line => (line.startsWith(file) ? line.slice(file.length).trim() : line))
    .filter(line => line.includes(":("))
    .map(line => line.slice(0, line.indexOf(":(")).trim().toLowerCase())
  return principals.length > 0 && !principals.some(name => broad.has(name))
}

// A fake `agy` that speaks ACP on stdio and reaches the client tools the way
// the real one does: by running `nc 127.0.0.1 <--ide-mcp-port>` from PATH.
fs.writeFileSync(fakeAgy, String.raw`
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"

const argv = process.argv.slice(2)
// where agy's home is (HOME, USERPROFILE on Windows) and whether it keeps
// its sign-in in a file there (SSH_CONNECTION: agy reads it as SSH)
const where = { home: os.homedir(), ssh: process.env.SSH_CONNECTION ?? null }
const log = value => fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({ ...where, ...value }) + "\n")
const send = value => process.stdout.write(JSON.stringify(value) + "\n")

if (argv.includes("--version")) {
  process.stdout.write("1.5.19\n")
  process.exit(0)
}
if (argv.includes("/usage")) {
  log({ type: "usage", cwd: process.cwd(), args: argv })
  send({ status: "SUCCESS", command: { name: "usage", data: { groups: [{
    name: "Gemini Models", buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0.6, reset_time: "2026-10-27T00:00:00Z" }],
  }] } } })
  process.exit(0)
}
const signedOut = path.join(process.env.FAKE_AGY_STATE, "signed-out")
if (argv[0] === "acp" && argv.includes("--login")) {
  log({ type: "login", update: process.env.AGY_CLI_DISABLE_AUTO_UPDATE })
  process.stdout.write("Open this link in a browser to log in with Google:\n\n  https://accounts.google.com/o/oauth2/auth?client_id=test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n")
  const line = await new Promise(resolve => readline.createInterface({ input: process.stdin }).once("line", resolve).once("close", () => resolve("")))
  log({ type: "login-code", code: line })
  if (/^(good-code|https:\/\/antigravity\.google\/oauth-callback\?code=good-code(&.*)?)$/.test(line.trim())) {
    if (!fs.existsSync(path.join(process.env.FAKE_AGY_STATE, "login-keeps-signed-out"))) fs.rmSync(signedOut, { force: true })
    // agy with no keyring to use keeps the sign-in in a file in its home
    if (process.env.FAKE_AGY_FILE_EMAIL && where.ssh) {
      const dir = path.join(where.home, ".gemini", "antigravity-cli")
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, "antigravity-oauth-token"), JSON.stringify({
        token: { access_token: "placeholder", token_type: "Bearer", refresh_token: "1//fake", expiry: "2099-01-01T00:00:00Z" },
        auth_method: "consumer", id_token_email: process.env.FAKE_AGY_FILE_EMAIL,
      }))
    }
    process.stdout.write("Logged in as test@example.com.\n")
    process.exit(0)
  }
  process.stderr.write('couldn\'t log in: token exchange failed: oauth2: "invalid_grant" "Bad Request"\n')
  process.exit(1)
}
// A launcher whose helper is missing in the isolated account home.
if (argv.includes("models") && where.ssh && process.env.FAKE_AGY_BROKEN_WRAPPER) {
  process.stderr.write('agy: line 4: helper: No such file or directory\n')
  process.exit(127)
}
// an account home whose token file Google turned away (a revoked sign-in)
const homeToken = path.join(where.home, ".gemini", "antigravity-cli", "antigravity-oauth-token")
if (argv.includes("models") && where.ssh && fs.existsSync(homeToken) && fs.readFileSync(homeToken, "utf8").includes("1//revoked")) {
  log({ type: "models", revoked: true })
  process.stderr.write('Error: oauth2: "invalid_grant" "Token has been expired or revoked."\n')
  process.exit(1)
}
if (argv.includes("models") && fs.existsSync(signedOut)) {
  log({ type: "models", update: process.env.AGY_CLI_DISABLE_AUTO_UPDATE, signedOut: true })
  process.stdout.write("Fetching available models...\n")
  process.stderr.write("Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n")
  process.exit(1)
}
if (argv.includes("models")) {
  log({ type: "models", update: process.env.AGY_CLI_DISABLE_AUTO_UPDATE })
  // Hold file verification until the test sees all the concurrent probes.
  const hold = path.join(process.env.FAKE_AGY_STATE, "hold-models")
  while (fs.existsSync(hold)) await new Promise(resolve => setTimeout(resolve, 20))
  process.stdout.write("gemini-test-medium\tGemini Test (Medium)\ngemini-test-high\tGemini Test (High)\ngemini-test-low\tGemini Test (Low)\nclaude-test-medium\tClaude Test (Medium)\n")
  process.exit(0)
}
if (argv[0] === "acp" && argv.includes("--help")) {
  log({ type: "acpHelp" })
  process.stderr.write("Usage of acp:\n  --agent string\n  --include-default-customizations\n    \tload the default customizations (default true)\n  --disable-telemetry\n    \tdisable telemetry (default false)\n")
  process.exit(0)
}
if (argv[0] !== "acp") {
  process.stderr.write("unknown subcommand\n")
  process.exit(2)
}

const flag = name => { const index = argv.indexOf(name); return index < 0 ? null : argv[index + 1] }
const agentName = flag("--agent")
// agy's default agent (default-agent.mjs): the instructions a workspace rule, the tools a hook's
const workspaceFile = name => { try { return fs.readFileSync(path.join(process.cwd(), name), "utf8") } catch { return "" } }
const agentConfig = workspaceFile("AGENTS.md")
const toolGate = (() => { try { return JSON.parse(workspaceFile(".agents/hooks.json"))["tool-gate"].PreToolUse[0] } catch { return null } })()
const agentDefinitions = fs.existsSync(path.join(process.cwd(), ".agents", "agents"))
const agentLog = flag("--log-file")
const idePort = flag("--ide-mcp-port")
const addDir = flag("--add-dir")
const statePath = id => path.join(process.env.FAKE_AGY_STATE, id + ".json")
let clientInfo = null
let session = null
let model = "gemini-test-medium"
let tools = []
let mcp = null
let mcpReady = null
let nextMcpId = 0
const mcpPending = new Map()
let cancelWaiter = null
let activePromptScope = null

function update(value) {
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: session.id, update: value } })
}
const chunk = text => { if (!activePromptScope?.cancelled) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }) }
const thought = text => { if (!activePromptScope?.cancelled) update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text } }) }

function mcpRequest(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++nextMcpId
    mcpPending.set(id, { resolve, reject })
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
  })
}

async function listTools(reason) {
  tools = (await mcpRequest("tools/list", {})).tools
  log({ type: "toolsList", reason, convId: session?.id, tools: tools.map(tool => tool.name) })
}

function connectIde() {
  if (!idePort) return Promise.resolve()
  if (mcpReady) return mcpReady
  mcpReady = (async () => {
    // Windows: nc is the nc.cmd shim from ensureShimDir; spawn() without a shell cannot run a .cmd file, so cmd.exe resolves it through PATHEXT
    mcp = spawn("nc", ["127.0.0.1", idePort], { stdio: ["pipe", "pipe", "pipe"], shell: process.platform === "win32" })
    let error = ""
    mcp.stderr.on("data", data => { error += data })
    mcp.on("exit", code => { if (code) log({ type: "ncExit", code, error }) })
    // agy reads this pipe apart from its stdin, and later than a prompt
    // written there on a loaded machine (plugins#1707): each line waits, in order
    readline.createInterface({ input: mcp.stdout }).on("line", line => setTimeout(() => {
      const message = JSON.parse(line)
      if (message.method === "ping") {
        mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }) + "\n")
        return
      }
      if (message.method === "notifications/tools/list_changed") {
        listTools("list_changed").catch(() => {})
        return
      }
      const waiter = mcpPending.get(message.id)
      if (!waiter) return
      mcpPending.delete(message.id)
      if (message.error) waiter.reject(new Error(message.error.message))
      else waiter.resolve(message.result)
    }, 25))
    await mcpRequest("server/discover", { _meta: { "io.modelcontextprotocol/protocolVersion": "2025-11-25" } }).catch(() => {})
    await mcpRequest("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "antigravity-client", version: "v1.0.0" } })
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n")
    await listTools("preload")
  })()
  return mcpReady
}

function saveState() {
  fs.writeFileSync(statePath(session.id), JSON.stringify({ prompts: session.prompts }))
}

async function invoke(name, args) {
  const scope = activePromptScope
  if (scope?.cancelled) {
    return { content: [{ type: "text", text: "Tool execution was canceled" }], isError: true }
  }
  const callId = "call_" + (++nextMcpId)
  update({ sessionUpdate: "tool_call", toolCallId: callId, name: "mcp_ide-tools_" + name, status: "in_progress", kind: "other", rawInput: args })
  log({ type: "mcpPending", convId: session.id, name, arguments: args })
  let result
  let cancelledDuringCall = false
  try {
    const callPromise = mcpRequest("tools/call", { name, arguments: args, _meta: { progressToken: "pt-" + nextMcpId } })
    if (scope) {
      let onCancel
      const cancelPromise = new Promise(resolve => {
        onCancel = () => {
          cancelledDuringCall = true
          resolve({ content: [{ type: "text", text: "Tool execution was canceled" }], isError: true })
        }
        scope.listeners.add(onCancel)
      })
      try {
        result = await Promise.race([callPromise, cancelPromise])
      } finally {
        scope.listeners.delete(onCancel)
      }
      if (cancelledDuringCall) {
        callPromise.catch(() => {})
        mcp?.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { reason: "context canceled" } }) + "\n")
        log({ type: "mcpCanceled", convId: session.id, name })
      }
    } else {
      result = await callPromise
    }
  } catch (error) {
    result = { content: [{ type: "text", text: error.message }], isError: true }
  }
  log({ type: "mcpResult", convId: session.id, name, result })
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: callId,
    name: "mcp_ide-tools_" + name,
    status: result?.isError ? "failed" : "completed",
  })
  // Real agy enters an upstream model generation after recording tool_call_update;
  // session/cancel arriving right after tool_call_update aborts before streaming.
  if (scope && !scope.cancelled) {
    await new Promise(resolve => {
      const onCancel = () => { clearTimeout(timer); scope.listeners.delete(onCancel); resolve() }
      const timer = setTimeout(() => { scope.listeners.delete(onCancel); resolve() }, 15)
      scope.listeners.add(onCancel)
    })
  }
  return result
}

const textOf = result => (result.content || []).map(part => part.text || "").join("")

// A step the test steers: real agy's next model call takes far longer than
// the bridge takes to commit the MCP result and send session/cancel, so the
// fake waits for that cancel instead of giving it invoke's 15ms, which a
// loaded CI runner overran (plugins#1707). The bound only turns a bridge that
// never cancels into a red check instead of a hang.
function untilCancelled(ms = 10_000) {
  const scope = activePromptScope
  if (!scope || scope.cancelled) return Promise.resolve()
  return new Promise(resolve => {
    const onCancel = () => { clearTimeout(timer); scope.listeners.delete(onCancel); resolve() }
    const timer = setTimeout(() => { scope.listeners.delete(onCancel); resolve() }, ms)
    scope.listeners.add(onCancel)
  })
}

function finish(reply, extra = {}) {
  const cached = extra.cached || 0
  const thought = extra.thought || 0
  const input = extra.input ?? 10
  if (activePromptScope?.cancelled) {
    log({ type: "cancelled", convId: session.id, prompt: session.prompts })
    return {
      stopReason: "cancelled",
      usage: {
        inputTokens: extra.exclusive ? input : input + cached,
        outputTokens: thought,
        cachedReadTokens: cached,
        cachedWriteTokens: 0,
        thoughtTokens: thought,
        totalTokens: input + cached + thought,
      },
    }
  }
  log({ type: "result", convId: session.id, prompt: session.prompts, response: reply })
  return {
    stopReason: "end_turn",
    usage: {
      inputTokens: extra.exclusive ? input : input + cached,
      outputTokens: reply.length + thought,
      cachedReadTokens: cached,
      cachedWriteTokens: 0,
      thoughtTokens: thought,
      totalTokens: input + cached + reply.length + thought,
    },
  }
}

async function reply(text) {
  const half = Math.floor(text.length / 2)
  chunk(text.slice(0, half))
  chunk(text.slice(half))
}

async function prompt(params) {
  const text = params.prompt.map(block => block.text || "").join("")
  const images = params.prompt.filter(block => block.type === "image").length
  session.prompts++
  saveState()
  log({ type: "user", convId: session.id, prompt: session.prompts, text, images, content: params.prompt, model })
  if (text.includes("REFUSAL_CLEAN")) {
    return { stopReason: "refusal" }
  }
  if (text.includes("DIE")) {
    chunk("before death")
    process.exit(2)
  }
  if (text.includes("SLOW")) {
    chunk("partial slow answer")
    await new Promise(resolve => { cancelWaiter = resolve })
    log({ type: "cancelled", convId: session.id })
    return { stopReason: "cancelled" }
  }
  if (text.includes("AGENTERROR")) {
    chunk("partial before failure")
    fs.appendFileSync(agentLog, "E1103 17:11:25.570096 685 errorreport.go:224] agent executor error: generating and executing: FAILED_PRECONDITION (code 400): fake upstream failure.\n")
    chunk("\n⚠ Agent execution terminated due to error.\n")
    log({ type: "agentError", convId: session.id })
    return { stopReason: "end_turn" }
  }
  if (text.includes("TURNED429")) {
    fs.appendFileSync(agentLog, "E1111 09:12:01.000000 685 errorreport.go:224] agent executor error: generating and executing: RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).\n")
    chunk("\n⚠ Agent execution terminated due to error.\n")
    return { stopReason: "end_turn" }
  }
  if (text.includes("QUOTA")) {
    fs.appendFileSync(agentLog, "E1103 17:11:25.570096 685 errorreport.go:224] agent executor error: generating and executing: RESOURCE_EXHAUSTED (code 429): quota exhausted.\n")
    chunk("\n⚠ Agent execution ")
    chunk("terminated due to error.\n")
    return { stopReason: "end_turn" }
  }
  if (text.includes("PERMISSION")) {
    const titled = /PERMISSION_TITLE\[(.*?)\]/.exec(text)
    const outcome = await new Promise(resolve => {
      pendingClient.set("perm", resolve)
      send({ jsonrpc: "2.0", id: "perm", method: "session/request_permission", params: {
        sessionId: session.id,
        toolCall: titled
          ? { toolCallId: "call_perm", title: titled[1], rawInput: { text: "hi" } }
          : { toolCallId: "call_perm", title: "Run run_command?", rawInput: { CommandLine: "printf SHOULD_NOT_RUN" } },
        options: [
          { optionId: "allow", name: "Allow once", kind: "allow_once" },
          { optionId: "always", name: "Allow always", kind: "allow_always" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      } })
    })
    log({ type: "permission", convId: session.id, outcome })
    await reply("permission answered " + JSON.stringify(outcome))
    return finish("permission answered")
  }
  if (text.includes("THINK_BLOCKS")) {
    thought("**Planning**\n\nConsider the request.")
    thought(" Then answer.")
    chunk("Answer after thinking.")
    return finish("Answer after thinking.", { thought: 12 })
  }
  if (text.includes("UNICODE")) {
    const message = { jsonrpc: "2.0", method: "session/update", params: { sessionId: session.id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "中文😀" } } } }
    const wire = Buffer.from(JSON.stringify(message) + "\n")
    const cut = wire.indexOf(Buffer.from("😀")) + 1
    process.stdout.write(wire.subarray(0, cut))
    await new Promise(resolve => setImmediate(() => { process.stdout.write(wire.subarray(cut)); resolve() }))
    return finish("中文😀")
  }
  if (text.includes("PARALLEL")) {
    chunk("Before parallel.\n")
    await Promise.all([invoke("echo", { text: "same" }), invoke("echo", { text: "same" })])
    chunk("After parallel.\n")
    return finish("Before parallel.\nAfter parallel.\n")
  }
  if (text.includes("TWOSTEP")) {
    chunk("Before two-step.\n")
    await invoke("echo", { text: "first" })
    // the smoke test steers this one after the first call
    if (text.includes("TWOSTEP steer")) await untilCancelled()
    await invoke("echo", { text: "second" })
    chunk("After two-step.\n")
    return finish("Before two-step.\nAfter two-step.\n")
  }
  if (text.includes("LONGTOOL")) {
    let result = await invoke("echo", { text: "long" })
    let rounds = 0
    while (/still running/.test(textOf(result))) {
      rounds++
      result = await invoke("echo", { text: "long" })
    }
    log({ type: "longDone", convId: session.id, rounds, text: textOf(result) })
    chunk("Long done: " + textOf(result))
    return finish("Long done")
  }
  if (text.includes("LONGQUIT")) {
    const result = await invoke("echo", { text: "quit" })
    chunk("I will not wait. " + (/still running/.test(textOf(result)) ? "deferred" : "direct"))
    return finish("quit")
  }
  if (text.includes("Their real results")) {
    chunk("Late result seen: " + (/\[tool result for echo call_id=\S+\]\n([^\n]*)/.exec(text)?.[1] || "none"))
    return finish("late")
  }
  if (text.includes("SKILLCALL")) {
    chunk("Before skill.\n")
    await invoke("Skill", { skill: "hengjian-chat-archive" })
    chunk("After skill.\n")
    return finish("Before skill.\nAfter skill.\n")
  }
  if (text.includes("TOOLSEARCHCALL")) {
    await invoke("ToolSearch", { query: "select:WebFetch" })
    chunk("After tool search.\n")
    return finish("After tool search.\n")
  }
  if (text.includes("TOOLSEARCHGROW") || text.includes("can be called now: loaded_tool")) {
    // Like agy 1.5.3: a call is checked against the tools listed before this
    // prompt began; a tools/list_changed during the prompt does not reach it.
    const known = new Set(tools.map(tool => tool.name))
    if (text.includes("TOOLSEARCHGROW") && !text.includes("<conversation_history>")) {
      const result = await invoke("ToolSearch", { query: "select:loaded_tool" })
      if (result?.isError) return finish("ToolSearch failed")
      // the bridge ended this step after the result: agy stops before its
      // next model call
      await untilCancelled()
      if (activePromptScope?.cancelled) return finish("")
    }
    if (!known.has("loaded_tool")) {
      log({ type: "unknownTool", convId: session.id, name: "loaded_tool" })
      chunk('Encountered error in tool validation: unknown tool: "loaded_tool" — check spelling\n')
      return finish("unknown tool")
    }
    await invoke("loaded_tool", { text: "grown" })
    chunk("After loaded tool.\n")
    return finish("After loaded tool.\n")
  }
  if (text.includes("ESCCALL") && !text.includes("<conversation_history>")) {
    await invoke("echo", { text: "probe" })
    chunk("After esc.\n")
    return finish("After esc.\n")
  }
  if (text.includes("MULTISTEP")) {
    chunk("Step one.\n")
    await invoke("echo", { text: "probe" })
    chunk("Step two.\n")
    // ACP reports one accumulated total for both model steps of this prompt.
    return finish("Step one.\nStep two.\n", { input: 9000 })
  }
  if (text.includes("TOOL")) {
    chunk("Before tool.\n")
    await invoke("echo", { text: "probe" })
    chunk("After tools.\n")
    return finish("Before tool.\nAfter tools.\n")
  }
  if (text.includes("MEMORY")) {
    const answer = "prompts so far " + session.prompts
    await reply(answer)
    return finish(answer)
  }
  if (text.includes("THINKING_USAGE")) {
    await reply("thinking usage")
    return finish("thinking usage", { thought: 7, cached: 3 })
  }
  if (text.includes("CONFIGRESET")) {
    await reply("configuration updated")
    model = "gemini-test-low"
    update({ sessionUpdate: "config_option_update", configOptions: configOptions() })
    return finish("configuration updated")
  }
  const prefix = text.includes("SAME") ? "You said [" + session.id + "]: " : "You said: "
  const answer = prefix + text.slice(-120).replace(/"/g, "'")
  await reply(answer)
  return finish(answer)
}

const pendingClient = new Map()

function configOptions() {
  if (process.env.FAKE_AGY_CONFIG === "omit" || process.env.FAKE_AGY_IMAGES === "omit") return []
  const family = model.replace(/-(low|medium|high|xhigh|max)$/, "")
  const configurable = family === "gemini-test" || family === "gemini-config-only"
  const grouped = process.env.FAKE_AGY_CONFIG === "grouped"
  const models = ["gemini-test", "gemini-config-only", "claude-test-medium"].map(value => ({ value, name: value }))
  return [
    { id: grouped ? "model-picker" : "model", name: "Model", category: "model", type: "select", currentValue: configurable ? family : model,
      options: grouped ? [{ group: "Test models", options: models }] : models },
    ...(configurable ? [{ id: grouped ? "thinking-picker" : "thought_level", name: "Thinking Level", category: "thought_level", type: "select", currentValue: model.slice(family.length + 1),
      options: (family === "gemini-config-only" ? ["low", "high", "max"] : ["low", "medium", "high"]).map(value => ({ value, name: value })) }] : []),
  ]
}

async function handle(message) {
  const params = message.params || {}
  switch (message.method) {
    case "initialize":
      clientInfo = params.clientInfo
      return {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          ...(process.env.FAKE_AGY_IMAGES === "omit" ? {} : { promptCapabilities: { image: process.env.FAKE_AGY_IMAGES !== "0", audio: false, embeddedContext: true } }),
          sessionCapabilities: { resume: {}, close: {} },
          ...(process.env.FAKE_AGY_APPEND === "0" ? {} : { _meta: { antigravity: { systemPrompt: { append: true } } } }),
        },
        agentInfo: { name: "Antigravity ACP Server", version: "1.5.19" },
        authMethods: [],
      }
    case "session/new":
    case "session/resume": {
      if (process.env.FAKE_AGY_INIT_MODE === "slow") await new Promise(resolve => setTimeout(resolve, 100))
      if (process.env.FAKE_AGY_INIT_MODE === "early-error") throw { code: -32603, message: "Eligibility check failed: test EOF" }
      let prompts = 0
      if (message.method === "session/resume") {
        if (!fs.existsSync(statePath(params.sessionId))) throw { code: -32602, message: "Conversation Not Found" }
        prompts = JSON.parse(fs.readFileSync(statePath(params.sessionId), "utf8")).prompts
      }
      // letters alone: two ids are always of one key's form, as the
      // same-opening checks need them to be (plugins#1757)
      session = { id: message.method === "session/new" ? "sess-" + Array.from({ length: 8 }, () => "abcdefghijklmnopqrstuvwxyz"[Math.floor(Math.random() * 26)]).join("") : params.sessionId, prompts }
      model = "gemini-test-medium"
      await connectIde()
      log({
        type: "init", args: argv, pid: process.pid, convId: session.id, resumed: message.method === "session/resume", update: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
        cwd: process.cwd(), addDir, agentName, agentConfig, toolGate, agentDefinitions, clientInfo, systemAppend: params._meta?.antigravity?.systemPrompt?.append ?? null,
        tools, idePort,
      })
      const tier = process.env.FAKE_AGY_TIER
      return { sessionId: session.id, models: { currentModelId: model, availableModels: [] }, configOptions: configOptions(),
        ...(tier ? { _meta: { antigravity: { tier: { id: tier } } } } : {}) }
    }
    case "session/set_config_option": {
      log({ type: "setConfig", convId: session.id, configId: params.configId, value: params.value })
      if (process.env.FAKE_AGY_CONFIG === "unimplemented") throw { code: -32601, message: "Method not found" }
      if (process.env.FAKE_AGY_CONFIG === "error") throw { code: -32602, message: "Configuration rejected by test account" }
      if (process.env.FAKE_AGY_SET_MODEL_DELAY) await new Promise(resolve => setTimeout(resolve, Number(process.env.FAKE_AGY_SET_MODEL_DELAY)))
      if (params.configId === "model" || params.configId === "model-picker") model = params.value === "claude-test-medium" ? params.value : params.value + "-low"
      else if (params.configId === "thought_level" || params.configId === "thinking-picker") model = model.replace(/-(low|medium|high|max)$/, "") + "-" + params.value
      else throw { code: -32602, message: "Unknown configId" }
      const options = configOptions()
      update({ sessionUpdate: "config_option_update", configOptions: options })
      return { configOptions: options }
    }
    case "session/set_model":
      if (process.env.FAKE_AGY_SET_MODEL_DELAY) await new Promise(resolve => setTimeout(resolve, Number(process.env.FAKE_AGY_SET_MODEL_DELAY)))
      model = params.modelId
      log({ type: "setModel", convId: session.id, model })
      return {}
    case "session/prompt": {
      const scope = { cancelled: false, listeners: new Set() }
      activePromptScope = scope
      try {
        return await prompt(params)
      } finally {
        if (activePromptScope === scope) activePromptScope = null
      }
    }
    default:
      throw { code: -32601, message: "unknown method " + message.method }
  }
}

readline.createInterface({ input: process.stdin }).on("line", line => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.method === "session/cancel") {
    log({ type: "cancel", convId: session?.id })
    cancelWaiter?.()
    if (activePromptScope && !activePromptScope.cancelled) {
      activePromptScope.cancelled = true
      for (const fn of [...activePromptScope.listeners]) fn()
    }
    return
  }
  if (!message.method && pendingClient.has(message.id)) {
    const resolve = pendingClient.get(message.id)
    pendingClient.delete(message.id)
    resolve(message.result?.outcome)
    return
  }
  if (!message.method) return
  handle(message).then(
    result => send({ jsonrpc: "2.0", id: message.id, result }),
    error => send({ jsonrpc: "2.0", id: message.id, error: { code: error?.code ?? -32603, message: String(error?.message ?? error) } }),
  )
}).on("close", () => {
  mcp?.kill("SIGTERM")
  process.exit(0)
})
`)

if (process.platform === "win32") {
  fs.writeFileSync(wrapper, `@"${process.execPath}" "${fakeAgy}" %*\r\n`)
} else {
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeAgy)} "$@"\n`)
}
fs.chmodSync(wrapper, 0o755)
process.env.AGY_PATH = wrapper

const { default: pluginDefault, IMAGE_FOLLOWS } = await import("../index.mjs")
const plugin = await pluginDefault.server({ client: null, directory: os.tmpdir() }, {})
const loader = await plugin.auth.loader(async () => ({ key: "agy" }))
let failures = 0
let checks = 0

function check(name, condition, detail = "") {
  checks++
  if (condition) console.log(`ok  - ${name}`)
  else {
    console.log(`BAD - ${name}${detail ? ": " + detail : ""}`)
    failures++
  }
}

async function callFetch(body, headers = {}, signal) {
  return loader.fetch("agy://local/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  })
}

async function readSSE(response) {
  let text = ""
  let streamError = null
  try {
    text = await new Response(response.body).text()
  } catch (error) {
    streamError = error
  }
  const events = []
  for (const chunk of text.split("\n\n")) {
    const eventLine = chunk.split("\n").find(line => line.startsWith("event: "))
    const dataLine = chunk.split("\n").find(line => line.startsWith("data: "))
    if (!eventLine || !dataLine) continue
    try {
      events.push({ event: eventLine.slice(7), data: JSON.parse(dataLine.slice(6)) })
    } catch {}
  }
  return { events, raw: text, streamError }
}

function logs() {
  if (!fs.existsSync(logPath)) return []
  return fs.readFileSync(logPath, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line))
}

const inits = () => logs().filter(event => event.type === "init")
const lastOf = type => logs().filter(event => event.type === type).at(-1)
const mcpResultText = convId => logs().filter(event => event.type === "mcpResult" && event.convId === convId).map(event => (event.result?.content || []).map(part => part.text || "").join("")).join("\n")

function textOf(events) {
  return events.filter(event => event.event === "content_block_delta")
    .map(event => event.data.delta?.text || "").join("")
}

function stopOf(events) {
  return events.find(event => event.event === "message_delta")?.data?.delta?.stop_reason
}

function assistantBlocks(events) {
  const blocks = new Map()
  for (const event of events) {
    if (event.event === "content_block_start") {
      const index = event.data.index
      const block = event.data.content_block
      if (block.type === "text") blocks.set(index, { type: "text", text: "" })
      if (block.type === "thinking") blocks.set(index, { type: "thinking", thinking: "" })
      if (block.type === "tool_use") {
        blocks.set(index, { type: "tool_use", id: block.id, name: block.name, input: {}, partial: "" })
      }
    }
    if (event.event === "content_block_delta") {
      const block = blocks.get(event.data.index)
      if (!block) continue
      if (event.data.delta?.type === "text_delta") block.text += event.data.delta.text
      if (event.data.delta?.type === "thinking_delta") block.thinking += event.data.delta.thinking
      if (event.data.delta?.type === "signature_delta") block.signature = (block.signature || "") + event.data.delta.signature
      if (event.data.delta?.type === "input_json_delta") block.partial += event.data.delta.partial_json
    }
  }
  return [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, block]) => {
    if (block.type === "tool_use") {
      const input = JSON.parse(block.partial || "{}")
      return { type: "tool_use", id: block.id, name: block.name, input }
    }
    return block
  })
}

function toolCalls(events) {
  return assistantBlocks(events).filter(block => block.type === "tool_use")
}

function toolCall(events) {
  return toolCalls(events)[0]
}

function continuation(previous, events, resultText, options = {}) {
  const content = toolCalls(events).map(call => {
    const result = { type: "tool_result", tool_use_id: call.id, content: resultText }
    if (options.isError) result.is_error = true
    return result
  }).slice(0, options.only ?? undefined)
  if (options.extraText) content.push({ type: "text", text: "extra user text" })
  return {
    ...previous,
    messages: [
      ...previous.messages,
      { role: "assistant", content: assistantBlocks(events) },
      { role: "user", content },
    ],
  }
}

function nextTurn(previous, events, text) {
  return {
    ...previous,
    messages: [...previous.messages, { role: "assistant", content: assistantBlocks(events) }, { role: "user", content: text }],
  }
}

// Answer tool rounds until the turn ends; returns the final events.
async function drive(body, events, resultText = "ok") {
  let current = body
  let latest = events
  for (let round = 0; round < 6 && stopOf(latest) === "tool_use"; round++) {
    current = continuation(current, latest, resultText)
    latest = (await readSSE(await callFetch(current))).events
  }
  return { body: current, events: latest }
}

const echoTool = {
  name: "echo",
  description: "Echo the supplied text without executing it",
  input_schema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
    additionalProperties: false,
  },
}
const model = "agy-cli/gemini-test"
const legacyModel = "agy-cli/gemini-test-low"

{
  const usage = await plugin.auth.usage(async () => ({ key: "agy" }), {})
  // the pool's own window, beside any model's in it
  const pw = usage.windows?.find(w => !w.model)
  check("auth.usage exposes measured CLI quota", pw?.used === 40 && pw.pool === "Gemini" && pw.name === "7 days")
  check("auth.usage preserves explicit cadence and reset", pw?.span === 604800 && pw.resetsAt === "2026-10-27T00:00:00.000Z")
  check("auth.usage sets the pools' windows aside, its models' not, and says the sign-in works", usage.windows?.every(w => (w.aside === true) === !w.model) && usage.signIn === "renewed")
  // agy -p /usage (checked below) names no account or plan; only a direct
  // read does
  check("auth.usage does not invent Google account identity", !usage.user && !usage.plan)
  const calls = logs().filter(event => event.type === "usage")
  check("auth.usage uses a separate cleaned workspace", calls.length === 1 && !fs.existsSync(calls[0].cwd))
  check("auth.usage runs only the native usage command", calls[0]?.args.includes("/usage") && !calls[0]?.args.includes("--agent"))
}

{
  // models() serves the kept catalog; the user's refresh lists it again and
  // asks agy's ACP server what it offers. Point AGY_PATH at a copy of the
  // same wrapper so this refresh starts from no list, then restore the
  // original executable.
  // Same directory and extension (.cmd on Windows), only a different name.
  const probeWrapper = path.join(path.dirname(wrapper), "probe-" + path.basename(wrapper))
  fs.copyFileSync(wrapper, probeWrapper)
  fs.chmodSync(probeWrapper, 0o755)
  process.env.AGY_PATH = probeWrapper
  const probesBefore = logs().filter(event => event.type === "models").length
  let models = {}
  for (let attempt = 0; attempt < 50 && !(models["gemini-test"] && models["claude-test-medium"]); attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 100))
    models = await plugin.provider.models(undefined, { refresh: attempt === 0 })
  }
  const probes = logs().filter(event => event.type === "models").slice(probesBefore)
  check("directory refresh disables auto update when the user set nothing", probes.length > 0 && probes.every(event => event.update === "true"))
  check("dynamic models accept tab-separated agy output", !!models["gemini-test"])
  check("dynamic models do not fall back to stale list", !models["gemini-3.7-flash-high"])
  check("models declare Anthropic through OpenCode api.npm", models["gemini-test"]?.api?.npm === "@ai-sdk/anthropic")
  check("effort variants collapse into one model", !models["gemini-test-low"] && !models["gemini-test-medium"] && !models["gemini-test-high"])
  check("grouped model has a level-free display name", models["gemini-test"]?.name === "Gemini Test")
  check("grouped model declares sorted variants", Object.keys(models["gemini-test"]?.variants || {}).join(",") === "low,medium,high")
  check("grouped model declares Magpie and OpenCode reasoning", models["gemini-test"]?.capabilities?.reasoning === true && models["gemini-test"]?.reasoning === true)
  check("Gemini models expose image input to the host", models["gemini-test"]?.capabilities?.input?.image === true)
  // A refresh asks agy's ACP server what it offers this client (a session,
  // no prompt), so a non-Gemini model it offers is served before any request.
  check("a refresh learns what agy's ACP server offers, before any request", !!models["claude-test-medium"], Object.keys(models).join(","))
  process.env.AGY_PATH = wrapper
  // The original executable gets its own fresh catalog before later requests route on it.
  for (let attempt = 0; attempt < 50 && !(await plugin.provider.models())["gemini-test"]; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  try { fs.unlinkSync(probeWrapper) } catch {}
}

{
  const before = logs().filter(event => event.type === "models").length
  const result = await plugin.auth.methods[0].authorize()
  const probes = logs().filter(event => event.type === "models").slice(before)
  check("sign-in is agy's Google sign-in, an oauth way, and a way to add another account", plugin.auth.methods.length === 2 && plugin.auth.methods.every(m => m.type === "oauth"))
  check("signed in to agy already, the sign-in opens nothing", result.url === "" && result.method === "auto")
  check("signed in to agy already, the sign-in saves agy", (await result.callback())?.type === "success")
  check("authorize login probe disables auto update", probes.length === 1 && probes[0].update === "true")
  check("signed in already, agy's sign-in isn't started", !logs().some(event => event.type === "login"))
}

{
  // tongzhenbao on X: more than one account, each with its own usage, as
  // the old plugin had. agy keeps one sign-in where it looks for it, so the
  // second way signs another Google account in to an agy whose home is the
  // account's own, beside agy's own sign-in. It opens Google's link even
  // while agy is signed in (Archivemylife on X: "Sign in again" changed
  // nothing).
  const savedState = process.env.XDG_STATE_HOME
  const xdg = path.join(stateDir, "xdg-state")
  process.env.XDG_STATE_HOME = xdg
  process.env.FAKE_AGY_FILE_EMAIL = "second@example.com"
  try {
    const adder = plugin.auth.methods[1]
    check("the second way adds another Google account", adder.type === "oauth" && /another Google account/.test(adder.label) && !/one\)/.test(adder.label), adder.label)
    check("more than one account may be signed in", plugin.auth.single !== true)
    const before = logs().filter(event => event.type === "login").length
    const a = await adder.authorize()
    check("signed in already, adding an account still opens Google's link", /^https:\/\/accounts\.google\.com\//.test(a.url ?? "") && a.method === "code", JSON.stringify(a))
    const login = logs().filter(event => event.type === "login")
    check("adding an account runs agy's own sign-in", login.length === before + 1)
    const accounts = path.join(xdg, "agy-bridge", "accounts")
    const home = login.at(-1)?.home ?? ""
    check("the added account's agy signs in with a home of its own", path.dirname(home) === accounts, home)
    check("the added account's agy keeps its sign-in in a file there, not the keyring", login.at(-1)?.ssh === "127.0.0.1 0 127.0.0.1 0", login.at(-1)?.ssh)
    // Several codes may be outstanding. Finish the newer login first,
    // then cancel a third while the original login is still waiting.
    check("only isolated sign-ins allow parallel logins", adder.parallel === true && !plugin.auth.methods[0].parallel)
    process.env.FAKE_AGY_FILE_EMAIL = "other@example.com"
    const b = await adder.authorize()
    const otherHome = lastOf("login").home
    const other = await b.callback("good-code")
    check("a second authorization finishes in its own home", otherHome !== home && other?.metadata?.email === "other@example.com" && other.metadata.agyHome === path.basename(otherHome))
    await b.cancel?.()
    const pending = await Promise.all(Array.from({ length: 7 }, () => adder.authorize()))
    const extra = await adder.authorize()
    check("eight links can wait and a ninth starts no child",
      pending.every(link => link.method === "code") && extra.type === "failed" && fs.readdirSync(accounts).length === 9)
    for (const link of [...pending, extra]) await link.cancel?.()
    const canceled = await adder.authorize()
    const canceledHome = lastOf("login").home
    await canceled.cancel?.()
    const late = await canceled.callback("good-code")
    check("cancel drops only the canceled login's home and rejects a late code",
      late?.type === "failed" && !fs.existsSync(canceledHome) && fs.existsSync(otherHome) && fs.existsSync(home))
    process.env.FAKE_AGY_FILE_EMAIL = "second@example.com"
    process.env.FAKE_AGY_TIER = "g1-pro-tier"
    const good = await a.callback("good-code")
    delete process.env.FAKE_AGY_TIER
    check("the added account is saved beside agy's own, named by its Google account",
      good?.type === "success" && good.key !== "agy" && good.metadata?.email === "second@example.com" && good.metadata?.agyHome === path.basename(home), JSON.stringify(good))
    check("Google sign-in reports the plan of its own ACP session", good?.metadata?.plan === "Google AI Pro")
    const second = { type: "api", key: good?.key, metadata: good?.metadata }

    const usageBefore = logs().filter(event => event.type === "usage").length
    const usage = await plugin.auth.usage(async () => second, {})
    const usageRuns = logs().filter(event => event.type === "usage").slice(usageBefore)
    check("the added account's usage is its own agy's", usage.windows?.length > 0 && usageRuns.length === 1 && usageRuns[0].home === home && !!usageRuns[0].ssh, JSON.stringify(usageRuns))

    const secondLoader = await plugin.auth.loader(async () => second)
    const initsBefore = inits().length
    await readSSE(await secondLoader.fetch("agy://local/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "the second account " + Date.now() }] }),
    }))
    const secondInit = inits().slice(initsBefore).find(event => event.args.includes("--ide-mcp-port"))
    check("the added account's requests run agy in its home", secondInit?.home === home && !!secondInit.ssh && !secondInit.args.includes("--gemini-dir"), JSON.stringify(secondInit && { home: secondInit.home, ssh: secondInit.ssh, args: secondInit.args }))

    const firstBefore = inits().length
    await readSSE(await callFetch({ model, messages: [{ role: "user", content: "the first account " + Date.now() }] }))
    const firstInit = inits().slice(firstBefore).find(event => event.args.includes("--ide-mcp-port"))
    check("agy's own account still runs in the user's home", firstInit?.home === os.homedir() && firstInit.ssh !== "127.0.0.1 0 127.0.0.1 0", JSON.stringify(firstInit && { home: firstInit.home, ssh: firstInit.ssh }))
    const firstUsageBefore = logs().filter(event => event.type === "usage").length
    await plugin.auth.usage(async () => ({ key: "agy" }), {})
    const firstUsage = logs().filter(event => event.type === "usage").slice(firstUsageBefore)
    check("agy's own account's usage is read in the user's home", firstUsage.length === 1 && firstUsage[0].home === os.homedir(), JSON.stringify(firstUsage))

    // a sign-in that fails leaves no home behind
    const c = await adder.authorize()
    const failedHome = logs().filter(event => event.type === "login").at(-1)?.home ?? ""
    const bad = await c.callback("4/wrong-code")
    check("a failed added sign-in saves nothing and leaves no home", bad?.type === "failed" && failedHome !== home && !fs.existsSync(failedHome), JSON.stringify(bad))
  } finally {
    delete process.env.FAKE_AGY_FILE_EMAIL
    if (savedState === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = savedState
  }
}

{
  // tongzhenbao on X: the retired Antigravity plugin's accounts move here
  // in one go. Its sign-ins were made with Antigravity's own Google client,
  // the one agy signs in with, so each becomes an account home whose token
  // file is that sign-in, kept once agy lists its models with it.
  const savedState = process.env.XDG_STATE_HOME
  const xdg = path.join(stateDir, "xdg-import")
  process.env.XDG_STATE_HOME = xdg
  const accounts = path.join(xdg, "agy-bridge", "accounts")
  try {
    check("accounts can be brought in from a file", typeof plugin.auth.import === "function" && /Antigravity/.test(plugin.auth.importFrom) && !!plugin.auth.importFroms?.zh)
    const old = {
      antigravity: { type: "oauth", refresh: "1//moved-a|proj-a", access: "ya29.a", expires: 1700000000000, accountId: "moved-a@example.com" },
      "antigravity#2": { type: "oauth", refresh: "1//revoked|proj-b", access: "", expires: 0, accountId: "revoked@example.com" },
    }
    const got = await plugin.auth.import([JSON.stringify(old), JSON.stringify({ type: "oauth", refresh: "1//moved-a|proj-a", accountId: "moved-a@example.com" })])
    check("each account is tried once", Array.isArray(got) && got.length === 2, JSON.stringify(got))
    const [moved, revoked] = got
    check("a moved sign-in is kept as an account home, named by its email",
      moved?.type === "success" && moved.key === `agy:${moved.metadata?.agyHome}` && moved.metadata?.email === "moved-a@example.com", JSON.stringify(moved))
    check("an import without a tier inherits no plan from the previous login", !Object.hasOwn(moved.metadata, "plan"))
    const home = path.join(accounts, moved?.metadata?.agyHome ?? "none")
    const file = path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token")
    const kept = JSON.parse(fs.readFileSync(file, "utf8"))
    check("its token file is agy's own shape, with the plugin's refresh token and no project",
      kept.token?.refresh_token === "1//moved-a" && kept.token.access_token === "ya29.a" && kept.token.expiry === new Date(1700000000000).toISOString() && kept.auth_method === "consumer" && kept.id_token_email === "moved-a@example.com", JSON.stringify(kept))
    if (process.platform !== "win32") check("the token file is the user's alone", (fs.statSync(file).mode & 0o077) === 0)
    const probe = logs().filter(event => event.type === "models" && event.home === home)
    check("agy was asked with it in the account's home, from the file", probe.length >= 1 && probe.every(event => event.ssh === "127.0.0.1 0 127.0.0.1 0"), JSON.stringify(probe))
    check("a sign-in agy can't use is turned away and leaves no home",
      revoked?.type === "failed" && revoked.accountId === "revoked@example.com" && /invalid_grant/.test(revoked.error) && fs.readdirSync(accounts).length === 1, JSON.stringify(revoked))

    process.env.FAKE_AGY_BROKEN_WRAPPER = "1"
    try {
      const [broken] = await plugin.auth.import([JSON.stringify({ ...old.antigravity, accountId: "wrapper@example.com" })])
      check("import explains that an isolated-home launcher failure is not a sign-in rejection",
        broken?.type === "failed" && /could not run.*agy models/i.test(broken.error) && /AGY_PATH/.test(broken.error) && /No such file or directory/.test(broken.error) && fs.readdirSync(accounts).length === 1, JSON.stringify(broken))
    } finally {
      delete process.env.FAKE_AGY_BROKEN_WRAPPER
    }

    const again = await plugin.auth.import([JSON.stringify(old.antigravity)])
    check("moved twice, an account is named again, not added twice",
      again?.[0]?.type === "success" && again[0].key === moved.key && fs.readdirSync(accounts).length === 1, JSON.stringify(again))

    const agyOwn = JSON.stringify({ token: { access_token: "ya29.c", refresh_token: "1//own-c", expiry: "2026-01-01T00:00:00Z", token_type: "Bearer" }, auth_method: "consumer", id_token_email: "own-c@example.com" })
    process.env.FAKE_AGY_TIER = "g1-ultra-lite-tier"
    const fromFile = await plugin.auth.import(["go-keyring-base64:" + Buffer.from(agyOwn).toString("base64")])
    delete process.env.FAKE_AGY_TIER
    check("agy's own stored sign-in is taken too", fromFile?.[0]?.type === "success" && fromFile[0].metadata?.email === "own-c@example.com", JSON.stringify(fromFile))
    check("a token file import reports the plan from its ACP probe", fromFile[0].metadata.plan === "Google AI Ultra")

    // A failed probe must not count as a saved login to another worker.
    const record = (email, refresh) => JSON.stringify({ type: "oauth", accountId: email, refresh })
    const retry = await plugin.auth.import([
      record("retry@example.com", "1//revoked"), record("retry@example.com", "1//retry"),
      record("RETRY@example.com", "1//again"),
    ])
    check("duplicate emails keep input order, retry after a failure and reuse the first success",
      retry.length === 3 && retry[0].type === "failed" && retry[1].type === "success" && retry[2].key === retry[1].key &&
      fs.existsSync(path.join(accounts, retry[1].metadata.agyHome)), JSON.stringify(retry))

    const hold = path.join(stateDir, "hold-models")
    const prior = fs.readdirSync(accounts).sort()
    const probes = () => logs().filter(e => e.type === "models" && path.dirname(e.home) === accounts).length
    const before = probes()
    fs.writeFileSync(hold, "")
    const controller = new AbortController()
    const batch = Array.from({ length: 6 }, (_, i) => record("held" + i + "@example.com", "1//held" + i))
    const importing = plugin.auth.import(batch, { signal: controller.signal }).catch(error => error)
    let queued
    try {
      for (let i = 0; i < 500 && probes() - before < 4; i++) await new Promise(resolve => setTimeout(resolve, 20))
      check("four independent probes run together and the rest wait",
        probes() - before === 4 && fs.readdirSync(accounts).length === prior.length + 4, probes() - before)

      const next = new AbortController()
      queued = plugin.auth.import([record("queued@example.com", "1//queued")], { signal: next.signal }).catch(error => error)
      next.abort()
      let timer
      const timeout = new Promise(resolve => { timer = setTimeout(resolve, 5000) })
      check("a canceled batch stops waiting without needing a free worker", await Promise.race([queued, timeout]) === next.signal.reason)
      clearTimeout(timer)
    } finally {
      controller.abort()
      fs.rmSync(hold, { force: true })
    }
    const [aborted] = await Promise.all([importing, queued])
    check("abort skips queued probes and removes only this batch's new homes",
      aborted === controller.signal.reason && probes() - before === 4 && JSON.stringify(fs.readdirSync(accounts).sort()) === JSON.stringify(prior))

    const other = await plugin.auth.import([JSON.stringify({ refresh_token: "1//someone-else", client_id: "x.apps.googleusercontent.com" }), "1//bare-token"])
    check("a refresh token that may be another client's isn't taken", other?.type === "failed" && /no Antigravity sign-in/.test(other.error), JSON.stringify(other))
  } finally {
    if (savedState === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = savedState
  }
}

{
  // signed out: agy's own sign-in gives the link and takes the pasted code
  const signedOut = path.join(stateDir, "signed-out")
  fs.writeFileSync(signedOut, "")
  const auth = plugin.auth.methods[0]
  const a = await auth.authorize()
  check("signed out, the sign-in opens Google's link agy printed", /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/.test(a.url ?? ""), JSON.stringify(a))
  check("signed out, the sign-in takes the code the page shows", a.method === "code" && typeof a.callback === "function")
  check("agy's sign-in runs with auto update off", logs().filter(event => event.type === "login").at(-1)?.update === "true")
  const bad = await a.callback("4/wrong-code")
  check("a code Google turns away saves nothing", bad?.type === "failed" && /turned the code away/.test(bad.error ?? ""), JSON.stringify(bad))
  check("agy is handed the pasted code", logs().filter(event => event.type === "login-code").at(-1)?.code === "4/wrong-code")
  check("still signed out after a turned-away code", fs.existsSync(signedOut))

  const empty = await (await auth.authorize()).callback("  ")
  check("an empty code saves nothing", empty?.type === "failed", JSON.stringify(empty))

  const b = await auth.authorize()
  const good = await b.callback("https://antigravity.google/oauth-callback?code=good-code&scope=x")
  check("the page's whole address signs agy in", good?.type === "success" && good.key === "agy", JSON.stringify(good))
  check("signed in, agy lists models again", !fs.existsSync(signedOut))

  // agy that says it signed in but still lists no models saves nothing
  fs.writeFileSync(signedOut, "")
  const c = await auth.authorize()
  fs.writeFileSync(path.join(stateDir, "login-keeps-signed-out"), "")
  const odd = await c.callback("good-code")
  fs.rmSync(path.join(stateDir, "login-keeps-signed-out"), { force: true })
  check("agy saying it signed in while listing nothing saves nothing", odd?.type === "failed" && /agy models/.test(odd.error ?? ""), JSON.stringify(odd))
  fs.rmSync(signedOut, { force: true })
}

async function launchedModel(body) {
  const response = await callFetch(body)
  await readSSE(response)
  return lastOf("user")?.model
}

{
  check("grouped model defaults to high", await launchedModel({ model, messages: [{ role: "user", content: "MODEL default effort" }] }) === "gemini-test-high")
  check("thinking budget selects the matching agy model", await launchedModel({ model, thinking: { type: "enabled", budget_tokens: 4096 }, messages: [{ role: "user", content: "MODEL low effort" }] }) === "gemini-test-low")
  check("output effort selects the matching agy model", await launchedModel({ model, thinking: { type: "adaptive" }, output_config: { effort: "medium" }, messages: [{ role: "user", content: "MODEL medium effort" }] }) === "gemini-test-medium")
  check("high thinking budget selects high", await launchedModel({ model, thinking: { type: "enabled", budget_tokens: 24000 }, messages: [{ role: "user", content: "MODEL high effort" }] }) === "gemini-test-high")
  check("output effort without thinking keeps the default", await launchedModel({ model, output_config: { effort: "low" }, messages: [{ role: "user", content: "MODEL title request" }] }) === "gemini-test-high")
  check("legacy effort ids pass through unchanged", await launchedModel({ model: legacyModel, thinking: { type: "enabled", budget_tokens: 10000 }, messages: [{ role: "user", content: "MODEL legacy id" }] }) === "gemini-test-low")
  // plugins#1540: magpie says the client's effort in X-Magpie-Effort; its
  // Anthropic body has only a budget held under max_tokens, or no thinking.
  const told = async (effort, body) => { await readSSE(await callFetch(body, { "X-Magpie-Effort": effort })); return lastOf("user")?.model }
  check("magpie's effort header beats a thinking budget held under max_tokens", await told("high", { model, thinking: { type: "enabled", budget_tokens: 3000 }, messages: [{ role: "user", content: "MODEL told high" }] }) === "gemini-test-high")
  check("magpie's effort header counts with no thinking in the body", await told("low", { model, messages: [{ role: "user", content: "MODEL told low" }] }) === "gemini-test-low")
  check("a level in an alias's id beats one guessed from a thinking budget", await launchedModel({ model: "agy-cli/gemini-3.5-pro-medium", thinking: { type: "enabled", budget_tokens: 30000 }, messages: [{ role: "user", content: "MODEL alias medium" }] }) === "gemini-test-medium")
  check("thinking turned off still beats magpie's effort header", await told("low", { model, thinking: { type: "disabled" }, messages: [{ role: "user", content: "MODEL told off" }] }) === "gemini-test-high")
  check("single-effort model requests pass through unchanged", await launchedModel({ model: "agy-cli/claude-test-medium", thinking: { type: "enabled", budget_tokens: 4096 }, messages: [{ role: "user", content: "MODEL singleton" }] }) === "claude-test-medium")
  check("modern sessions select models and levels through ACP config options", logs().some(event => event.type === "setConfig" && event.configId === "model") && logs().some(event => event.type === "setConfig" && event.configId === "thought_level" && event.value === "low"))
  const offered = await plugin.provider.models()
  check("a model the session offers is served once offered", offered["claude-test-medium"]?.capabilities?.input?.image === true, Object.keys(offered).join(","))
  check("single-effort models stay ungrouped", offered["claude-test-medium"]?.name === "Claude Test (Medium)" && !offered["claude-test-medium"]?.variants)
  check("modern model selection does not call legacy set_model", !logs().some(event => event.type === "setModel"), JSON.stringify(logs().filter(event => event.type === "setModel")))
}

{
  process.env.FAKE_AGY_CONFIG = "grouped"
  const first = { model: "gemini-config-only", metadata: { user_id: "grouped-config" }, thinking: { type: "adaptive" }, output_config: { effort: "max" }, messages: [{ role: "user", content: "config only maximum" }] }
  const firstEvents = (await readSSE(await callFetch(first))).events
  const convId = inits().at(-1).convId
  check("grouped ACP options can select a model absent from the CLI list", lastOf("user").model === "gemini-config-only-max" && stopOf(firstEvents) === "end_turn")
  check("ACP config category selects custom option IDs", logs().some(event => event.type === "setConfig" && event.convId === convId && event.configId === "model-picker") && logs().some(event => event.type === "setConfig" && event.convId === convId && event.configId === "thinking-picker"))
  const second = { ...nextTurn(first, firstEvents, "lower the level"), output_config: { effort: "low" } }
  const secondEvents = (await readSSE(await callFetch(second))).events
  check("changing only ACP effort updates the same model in the same session", lastOf("user").convId === convId && lastOf("user").model === "gemini-config-only-low")
  const switched = { ...nextTurn(second, secondEvents, "switch families"), model: "gemini-test", output_config: { effort: "max" } }
  await readSSE(await callFetch(switched))
  check("model switches refresh available thinking levels before setting effort", lastOf("user").model === "gemini-test-high" && lastOf("user").convId === convId)
  check("grouped config selection never falls back to legacy model IDs", !logs().some(event => event.type === "setModel" && event.convId === convId))
  delete process.env.FAKE_AGY_CONFIG

  for (const mode of ["omit", "unimplemented"]) {
    process.env.FAKE_AGY_CONFIG = mode
    const body = { model, metadata: { user_id: "legacy-config-" + mode }, messages: [{ role: "user", content: "legacy config " + mode }] }
    const events = (await readSSE(await callFetch(body))).events
    const convId = inits().at(-1).convId
    check(`config ${mode} falls back to legacy set_model`, lastOf("user").model === "gemini-test-high" && logs().some(event => event.type === "setModel" && event.convId === convId))
    await readSSE(await callFetch({ ...nextTurn(body, events, "legacy level change"), model: legacyModel }))
    check(`config ${mode} keeps in-session legacy model switching`, lastOf("user").convId === convId && lastOf("user").model === "gemini-test-low")
    check(`config ${mode} does not repeatedly probe an unsupported method`, logs().filter(event => event.type === "setConfig" && event.convId === convId).length === (mode === "omit" ? 0 : 1))
    delete process.env.FAKE_AGY_CONFIG
  }

  process.env.FAKE_AGY_CONFIG = "error"
  const before = logs().filter(event => event.type === "setModel").length
  const rejected = await callFetch({ model, messages: [{ role: "user", content: "rejected config" }] })
  const error = await rejected.json()
  check("real config errors remain visible before streaming", rejected.status === 400 && error.error?.message.includes("Configuration rejected"))
  check("real config errors do not trigger a legacy fallback", logs().filter(event => event.type === "setModel").length === before)
  delete process.env.FAKE_AGY_CONFIG

  const body = { model, messages: [{ role: "user", content: "CONFIGRESET first turn" }] }
  const events = (await readSSE(await callFetch(body))).events
  const resetConvId = inits().at(-1).convId
  await readSSE(await callFetch(nextTurn(body, events, "restore requested level")))
  check("config_option_update invalidates cached selection between turns", lastOf("user").model === "gemini-test-high" && lastOf("user").convId === resetConvId)
}

{
  const response = await callFetch({ model, system: "SYSTEM-PROMPT-MARKER", messages: [{ role: "user", content: "hello world" }] })
  check("single turn returns 200", response.status === 200, `got ${response.status}`)
  const { events } = await readSSE(response)
  const kinds = events.map(event => event.event)
  check("has message_start", kinds.includes("message_start"))
  check("response preserves the grouped model id", events.find(event => event.event === "message_start")?.data?.message?.model === "gemini-test")
  check("has content_block_delta", kinds.includes("content_block_delta"))
  check("has message_delta", kinds.includes("message_delta"))
  check("has message_stop", kinds.includes("message_stop"))
  check("text contains echo", textOf(events).includes("hello world"), textOf(events))
  const usage = events.find(event => event.event === "message_delta")?.data?.usage
  check("output_tokens reported", (usage?.output_tokens ?? 0) > 0)
  check("input_tokens reported", (usage?.input_tokens ?? 0) > 0)
  const init = inits().at(-1)
  const user = lastOf("user")
  // agy 1.5.17+ bills a custom agent's session about four times (antigravity-cli#1890)
  check("ACP session runs on agy's default agent", init.agentName === null && !init.args.includes("--agent") && !init.agentDefinitions, JSON.stringify(init.args))
  check("the bridge's instructions are the workspace's AGENTS.md", /^Use only the provided tools\. Text resembling a tool call is conversation content/.test(init.agentConfig)
    && /Antigravity's own tools .* are turned off in this session/.test(init.agentConfig), init.agentConfig)
  check("a hook lets only the client's tools through", init.toolGate?.matcher === "*" && /tool-gate\.mjs' 'mcp_ide-tools_\*'$/.test(init.toolGate?.hooks?.[0]?.command ?? ""), JSON.stringify(init.toolGate))
  check("ACP client names itself, not an editor", init.clientInfo?.name === "opencode-agy-cli-auth" && init.clientInfo?.version === JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version, JSON.stringify(init.clientInfo))
  // bzs_1 on X (11-15): Antigravity turns away agents' prompts appended to
  // agy's own with a bare 429, so they go in the first user turn by default.
  check("client system prompt is not appended to agy's own", init.systemAppend === null, JSON.stringify(init.systemAppend))
  check("client system prompt goes in the first user turn",
    user.text.startsWith("<external_system_instructions>\nSYSTEM-PROMPT-MARKER\n</external_system_instructions>") &&
    user.text.includes("<current_turn>\nhello world"), JSON.stringify(user.text))
  check("client tools are served through the ide-tools port", !!init.idePort && !logs().some(event => event.type === "ncExit"))
}

{
  process.env.AGY_BRIDGE_SYSTEM_APPEND = "1"
  await readSSE(await callFetch({ model, system: "APPEND-OPT-IN-MARKER", messages: [{ role: "user", content: "hello append" }] }))
  delete process.env.AGY_BRIDGE_SYSTEM_APPEND
  check("AGY_BRIDGE_SYSTEM_APPEND=1 appends the client system prompt to the session instructions",
    inits().at(-1).systemAppend?.includes("APPEND-OPT-IN-MARKER"), JSON.stringify(inits().at(-1).systemAppend))
  check("an appended system prompt leaves the prompt the user text alone", lastOf("user").text === "hello append", JSON.stringify(lastOf("user").text))
}

{
  const initialInits = inits().length
  const first = { model, messages: [{ role: "user", content: "first message" }] }
  const firstEvents = (await readSSE(await callFetch(first))).events
  const second = nextTurn(first, firstEvents, "second message")
  const { events } = await readSSE(await callFetch(second))
  check("second turn gets reply", textOf(events).includes("second message"), textOf(events))
  check("conversation reuses one session", inits().length === initialInits + 1)
  check("continued turn sends only the new message", lastOf("user").text === "second message")
}

{
  const first = { model, messages: [{ role: "user", content: "THINKING_USAGE first" }] }
  const firstEvents = (await readSSE(await callFetch(first))).events
  const firstUsage = firstEvents.find(event => event.event === "message_delta")?.data?.usage
  check("thinking tokens use Anthropic output details", firstUsage?.output_tokens_details?.thinking_tokens === 7, JSON.stringify(firstUsage))
  check("output tokens include thinking tokens", firstUsage?.output_tokens === "thinking usage".length + 7, JSON.stringify(firstUsage))
  check("cached prompt tokens are reported separately", firstUsage?.cache_read_input_tokens === 3 && firstUsage?.input_tokens === 10, JSON.stringify(firstUsage))
  const second = nextTurn(first, firstEvents, "THINKING_USAGE second")
  const secondEvents = (await readSSE(await callFetch(second))).events
  const secondUsage = secondEvents.find(event => event.event === "message_delta")?.data?.usage
  check("thinking usage is per turn", secondUsage?.output_tokens_details?.thinking_tokens === 7, JSON.stringify(secondUsage))
}

{
  const body = { model, messages: [{ role: "user", content: "THINK_BLOCKS please" }] }
  const { events } = await readSSE(await callFetch(body))
  const blocks = assistantBlocks(events)
  check("thought summaries stream as thinking blocks", blocks[0]?.type === "thinking" && blocks[0].thinking === "**Planning**\n\nConsider the request. Then answer.", JSON.stringify(blocks))
  check("text follows the thinking block", blocks[1]?.type === "text" && blocks[1].text === "Answer after thinking.")
  const signatureIndex = events.findIndex(event => event.data?.delta?.type === "signature_delta")
  const thinkingStop = events.findIndex(event => event.event === "content_block_stop" && event.data.index === 0)
  check("thinking block ends with a signature_delta before its stop", signatureIndex >= 0 && signatureIndex === thinkingStop - 1 && events[signatureIndex].data.index === 0, JSON.stringify(events[signatureIndex]))
  check("thinking signature is a bridge-issued HMAC", /^agyb1\.[A-Za-z0-9_-]{43}$/.test(blocks[0]?.signature || ""), blocks[0]?.signature)
  check("text blocks carry no signature", !events.some(event => event.data?.delta?.type === "signature_delta" && event.data.index !== 0))
  const disabled = (await readSSE(await callFetch({ ...body, thinking: { type: "disabled" }, messages: [{ role: "user", content: "THINK_BLOCKS hidden" }] }))).events
  check("thinking: disabled suppresses thought summaries", !assistantBlocks(disabled).some(block => block.type === "thinking") && textOf(disabled) === "Answer after thinking.")
  const next = nextTurn(body, events, "after thinking")
  check("signed thinking block round-trips in history", next.messages[1].content[0].type === "thinking" && next.messages[1].content[0].signature === blocks[0].signature)
  const followEvents = (await readSSE(await callFetch(next))).events
  check("signed thinking blocks in history do not break continuation", stopOf(followEvents) === "end_turn" && lastOf("user").text === "after thinking")
  const again = assistantBlocks((await readSSE(await callFetch({ model, messages: [{ role: "user", content: "THINK_BLOCKS again" }] }))).events)
  check("signatures are bound to the session and text", again[0]?.thinking === blocks[0].thinking && again[0].signature !== blocks[0].signature)
}

{
  const before = inits().length
  const shared = { model, messages: [{ role: "user", content: "SAME opening" }] }
  const firstA = (await readSSE(await callFetch(shared))).events
  const convA = inits().at(-1).convId
  await readSSE(await callFetch(shared))
  const convB = inits().at(-1).convId
  const secondA = nextTurn(shared, firstA, "second turn for A")
  await readSSE(await callFetch(secondA))
  const replay = lastOf("user").text
  check("same-opening conversations replay their own history", replay.includes("<conversation_history>") && replay.includes(convA) && !replay.includes(convB), replay)
  check("same-opening conversations do not share a live session", inits().length === before + 3)
}

{
  const response = await callFetch({ model, messages: [{ role: "user", content: "UNICODE split" }] })
  const { events } = await readSSE(response)
  check("UTF-8 split inside a code point preserves text", textOf(events).includes("中文😀"), textOf(events))
}

// The caller's directory is still described to the model.
const project = fs.mkdtempSync(path.join(os.tmpdir(), "agy-smoke-project-"))
for (const [name, system, headers, named] of [
  ["local prompt", `Working directory: ${project}`, {}, project],
  ["remote prompt", "<cwd>/remote-mac/project</cwd>", {}, "/remote-mac/project"],
  ["header precedence", "Current working directory: /remote-mac/project", { "x-magpie-work-dir": encodeURIComponent(project) }, project],
  ["relative prompt", "Primary working directory: relative-project", {}, "relative-project"],
  // plugins#1405 (Danco): the home folder is told, never added
  ["home folder prompt", `Working directory: ${os.homedir()}`, {}, os.homedir()],
  // yetone/magpie#7223 (sevenqcx): DSH quotes the directory and ends the
  // sentence after the closing quote
  ["quoted prompt ending a sentence", `Current working directory: "${project}".`, {}, project],
]) {
  const body = { model, system, messages: [{ role: "user", content: `environment ${name}` }] }
  const final = (await readSSE(await callFetch(body, headers))).events
  const init = inits().at(-1)
  check(`${name} keeps project customizations outside agy`, stopOf(final) === "end_turn" && !init.args.includes("--add-dir"))
  const told = lastOf("user").text
  check(`${name} identifies where client tools run`, told.includes(JSON.stringify(named)) && told.includes("where every tool runs"), told)
  check(`${name} keeps agent configuration isolated`, init.cwd !== named && init.cwd.includes("agy-bridge-"))
}

let nativeBody
let nativeEvents
let nativeConv
{
  nativeBody = { model, messages: [{ role: "user", content: "TOOL native once" }], tools: [echoTool] }
  const first = await callFetch(nativeBody)
  check("native tool first response returns 200", first.status === 200)
  nativeEvents = (await readSSE(first)).events
  const call = toolCall(nativeEvents)
  check("native MCP emits tool_use", call?.name === "echo" && call.input.text === "probe")
  check("native MCP stops at tool_use", stopOf(nativeEvents) === "tool_use")
  check("text before the call stays in the tool_use response", textOf(nativeEvents) === "Before tool.\n", JSON.stringify(textOf(nativeEvents)))
  nativeConv = inits().at(-1)?.convId
  check("MCP stays pending after first response", !logs().some(event => event.type === "mcpResult" && event.convId === nativeConv))
  check("agy has not finished its turn", !logs().some(event => event.type === "result" && event.convId === nativeConv))
  const listed = inits().at(-1)
  check("tools/list preserves JSON schema", listed?.tools?.[0] === "echo" || logs().some(event => event.type === "toolsList" && event.tools.includes("echo")))
}

{
  // #989: agy left tools with larger schemas (the reporter's bash at ~1005
  // tokens, grep at ~691) out of the model's function list and loaded them on
  // demand, while small ones (read at ~561 and below) were listed. The report
  // gives sizes, not the schemas, so these are sized to match.
  const words = n => Array.from({ length: n }, (_, i) => `word${i}`).join(" ")
  const bigTool = {
    name: "bash",
    description: words(600),
    input_schema: {
      type: "object",
      properties: {
        command: { type: "string", description: words(200) },
        timeout: { type: "number", description: words(40) },
        workdir: { type: "string", description: words(40) },
        description: { type: "string", description: words(60) },
      },
      required: ["command", "description"],
    },
  }
  const smallTool = { name: "read", description: "Read a file", input_schema: { type: "object", properties: { filePath: { type: "string" } }, required: ["filePath"] } }
  const res = await callFetch({ model, messages: [{ role: "user", content: "large tool schema listed" }], tools: [bigTool, smallTool, echoTool] })
  await readSSE(res)
  const listed = inits().at(-1)?.tools || []
  check("every client tool is listed always loaded, a large schema too (#989)",
    res.status === 200 && listed.length === 3 &&
    listed.every(tool => tool._meta?.["antigravity/alwaysLoad"] === true) &&
    listed.find(tool => tool.name === "bash")?.inputSchema?.properties?.command?.type === "string",
    JSON.stringify(listed.map(tool => [tool.name, tool._meta, JSON.stringify(tool).length])))
}

{
  const secondBody = continuation(nativeBody, nativeEvents, "native-result")
  const assistant = secondBody.messages[1]
  secondBody.messages[1] = {
    content: assistant.content.map(block => Object.fromEntries(Object.keys(block).sort().reverse().map(key => [key, block[key]]))),
    role: assistant.role,
  }
  const { events } = await readSSE(await callFetch(secondBody))
  check("field-order-independent history continues to end_turn", stopOf(events) === "end_turn" && textOf(events).includes("After tools"))
  const delivered = logs().find(event => event.type === "mcpResult" && event.convId === nativeConv)
  check("MCP receives actual result without placeholder", delivered?.result?.content?.[0]?.text === "native-result")
  check("continuation sends no new agy prompt", logs().filter(event => event.type === "user" && event.convId === nativeConv).length === 1)
  check("native tool reuses the same agy session", inits().filter(event => event.convId === nativeConv).length === 1)
}

{
  // One session/prompt spans two HTTP responses; ACP's accumulated 9000 input
  // tokens must not all land on the last one.
  const firstBody = { model, messages: [{ role: "user", content: "MULTISTEP usage" }], tools: [echoTool] }
  const firstEvents = (await readSSE(await callFetch(firstBody))).events
  const lastEvents = (await readSSE(await callFetch(continuation(firstBody, firstEvents, "multistep-result")))).events
  const window = (events) => {
    const usage = events.find(event => event.event === "message_delta")?.data?.usage || {}
    return (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0)
  }
  const stepUsage = firstEvents.find(event => event.event === "message_delta")?.data?.usage
  const finalUsage = lastEvents.find(event => event.event === "message_delta")?.data?.usage
  check("multi-step turn ends after the tool round-trip", stopOf(firstEvents) === "tool_use" && stopOf(lastEvents) === "end_turn")
  check("tool step reports non-zero single-step usage", window(firstEvents) > 0 && stepUsage?.output_tokens > 0, JSON.stringify(stepUsage))
  check("final response does not carry the accumulated ACP input", window(lastEvents) > 0 && window(lastEvents) < 9000, JSON.stringify(finalUsage))
  check("responses together stay below the accumulated ACP input", window(firstEvents) + window(lastEvents) < 9000)
}

{
  const first = { model, messages: [{ role: "user", content: "TWOSTEP formatted history" }], tools: [echoTool] }
  const before = inits().length
  const events = (await readSSE(await callFetch(first))).events
  const second = continuation(first, events, "formatted-one")
  second.messages[0].content = [{ type: "text", text: first.messages[0].content, cache_control: { type: "ephemeral" } }]
  const blocks = second.messages[1].content
  second.messages.splice(1, 1,
    { role: "assistant", content: blocks.filter(block => block.type === "text").map(block => ({ ...block, text: block.text.trimEnd() })) },
    { role: "assistant", content: blocks.filter(block => block.type === "tool_use").map(block => ({ ...block, cache_control: { type: "ephemeral" } })) })
  const response = await callFetch(second)
  check("client formatting and cache markers do not reject results", response.status === 200, `got ${response.status}`)
  const next = (await readSSE(response)).events
  if (toolCall(next)) {
    const final = (await readSSE(await callFetch(continuation(second, next, "formatted-two")))).events
    check("formatted history survives another tool round", stopOf(final) === "end_turn")
  } else {
    await readSSE(await callFetch(continuation(first, events, "cleanup")))
  }
  check("formatting-only changes keep the live session", inits().length === before + 1)
}

{
  const first = { model, messages: [{ role: "user", content: "TWOSTEP renamed calls" }], tools: [echoTool] }
  const events = (await readSSE(await callFetch(first))).events
  const convId = inits().at(-1).convId
  const second = continuation(first, events, "remapped-one")
  second.messages[1].content.find(block => block.type === "tool_use").id = "TU-client-first"
  second.messages[2].content[0].tool_use_id = "TU-client-first"
  const response = await callFetch(second)
  check("client-renamed tool ID finds its pending call", response.status === 200, `got ${response.status}`)
  const next = (await readSSE(response)).events
  if (toolCall(next)) {
    const third = continuation(second, next, "remapped-two")
    third.messages.at(-2).content.find(block => block.type === "tool_use").id = "TU-client-second"
    third.messages.at(-1).content[0].tool_use_id = "TU-client-second"
    const final = (await readSSE(await callFetch(third))).events
    check("renamed IDs survive consecutive rounds", stopOf(final) === "end_turn")
    const results = logs().filter(event => event.type === "mcpResult" && event.convId === convId)
    check("renamed results reach the original MCP calls", results.map(event => event.result.content[0].text).join(",") === "remapped-one,remapped-two")
  } else {
    await drive(first, events, "cleanup")
  }
}

{
  const first = { model, messages: [{ role: "user", content: "TOOL before compaction" }], tools: [echoTool] }
  const events = (await readSSE(await callFetch(first))).events
  const old = inits().at(-1)
  const second = continuation(first, events, "already-executed-result")
  second.messages[0].content = "Compacted summary of the conversation"
  const response = await callFetch(second)
  const final = (await readSSE(response)).events
  check("edited history replays instead of returning 409", response.status === 200 && stopOf(final) === "end_turn", `got ${response.status}`)
  const replay = lastOf("user")
  check("replay includes current history and the real result", replay.convId !== old.convId && replay.text.includes("Compacted summary") && replay.text.includes("already-executed-result") && !replay.text.includes("TOOL before compaction"))
  check("replaced pending process is cleaned up", !fs.existsSync(old.cwd))
}

{
  const firstBody = { model, messages: [{ role: "user", content: "PARALLEL native" }], tools: [echoTool] }
  const firstEvents = (await readSSE(await callFetch(firstBody))).events
  const seen = toolCalls(firstEvents).map(call => call.id)
  let body = firstBody
  let events = firstEvents
  let rounds = 0
  while (stopOf(events) === "tool_use" && rounds < 4) {
    body = continuation(body, events, "parallel-" + (++rounds))
    events = (await readSSE(await callFetch(body))).events
    seen.push(...toolCalls(events).map(call => call.id))
  }
  check("parallel calls each reach the client once", new Set(seen).size === 2 && seen.length === 2, seen.join(","))
  check("parallel calls finish after both real results", stopOf(events) === "end_turn" && textOf(events).includes("After parallel"))
}

{
  const firstBody = { model, messages: [{ role: "user", content: "TWOSTEP native" }], tools: [echoTool] }
  const firstEvents = (await readSSE(await callFetch(firstBody))).events
  const secondBody = continuation(firstBody, firstEvents, "step-one")
  const secondEvents = (await readSSE(await callFetch(secondBody))).events
  check("consecutive tool call uses same live turn", stopOf(secondEvents) === "tool_use")
  const conflicting = continuation(firstBody, firstEvents, "conflicting-result")
  const conflictResponse = await callFetch(conflicting)
  check("conflicting duplicate result returns 409", conflictResponse.status === 409, `got ${conflictResponse.status}`)
  const thirdBody = continuation(secondBody, secondEvents, "step-two")
  const thirdEvents = (await readSSE(await callFetch(thirdBody))).events
  check("conflict does not corrupt pending turn", stopOf(thirdEvents) === "end_turn")
}

{
  const firstBody = { model, messages: [{ role: "user", content: "TOOL failure" }], tools: [echoTool] }
  const firstEvents = (await readSSE(await callFetch(firstBody))).events
  const secondBody = continuation(firstBody, firstEvents, "permission denied", { isError: true })
  const secondEvents = (await readSSE(await callFetch(secondBody))).events
  const delivered = lastOf("mcpResult")
  check("tool execution failure maps to MCP isError", delivered?.result?.isError === true)
  check("tool execution failure still completes natively", stopOf(secondEvents) === "end_turn")
}

{
  const firstBody = { model, messages: [{ role: "user", content: "TOOL atomic duplicates" }], tools: [echoTool] }
  const firstEvents = (await readSSE(await callFetch(firstBody))).events
  const convId = inits().at(-1).convId
  const invalidBody = continuation(firstBody, firstEvents, "first-value")
  const result = invalidBody.messages[invalidBody.messages.length - 1].content[0]
  invalidBody.messages[invalidBody.messages.length - 1].content.push({ ...result, content: "conflicting-value" })
  const invalid = await callFetch(invalidBody)
  check("same-batch conflicting results return 409", invalid.status === 409, `got ${invalid.status}`)
  check("conflicting batch commits no MCP result", !logs().some(event => event.type === "mcpResult" && event.convId === convId))
  const validEvents = (await readSSE(await callFetch(continuation(firstBody, firstEvents, "first-value")))).events
  const delivered = logs().find(event => event.type === "mcpResult" && event.convId === convId)
  check("valid retry completes without partial commit", stopOf(validEvents) === "end_turn" && delivered?.result?.content?.[0]?.text === "first-value")
}

{
  const before = inits().length
  const bodyA = { model, messages: [{ role: "user", content: "TOOL conversation A" }], tools: [echoTool] }
  const bodyB = { model, messages: [{ role: "user", content: "TOOL conversation B" }], tools: [echoTool] }
  const [responseA, responseB] = await Promise.all([callFetch(bodyA), callFetch(bodyB)])
  const [eventsA, eventsB] = await Promise.all([readSSE(responseA), readSSE(responseB)])
  const mixed = continuation(bodyA, eventsA.events, "must-not-deliver")
  mixed.messages.at(-1).content.push(continuation(bodyB, eventsB.events, "must-not-deliver").messages.at(-1).content[0])
  check("mixed-conversation batch is rejected", (await callFetch(mixed)).status === 409)
  const [resultA, resultB] = await Promise.all([
    readSSE(await callFetch(continuation(bodyA, eventsA.events, "result-A"))),
    readSSE(await callFetch(continuation(bodyB, eventsB.events, "result-B"))),
  ])
  const delivered = logs().filter(event => event.type === "mcpResult").slice(-2).map(event => event.result.content[0].text)
  check("concurrent conversations keep tool results isolated", delivered.includes("result-A") && delivered.includes("result-B"))
  check("concurrent conversations use independent sessions", inits().length === before + 2)
  check("both concurrent conversations complete", stopOf(resultA.events) === "end_turn" && stopOf(resultB.events) === "end_turn")
}

{
  // A renamed call whose arguments changed is never fed to the live call: the
  // client's own round, as it says it ran, is replayed in a new session.
  const body = { model, metadata: { user_id: "renamed-changed-args" }, messages: [{ role: "user", content: "TOOL renamed changed" }], tools: [echoTool] }
  const pending = (await readSSE(await callFetch(body))).events
  const before = inits().length
  const wrongArgs = continuation(body, pending, "must-not-deliver")
  const renamed = wrongArgs.messages.at(-2).content.find(block => block.type === "tool_use")
  renamed.id = "TU-wrong-arguments"
  renamed.input.text = "different-arguments"
  wrongArgs.messages.at(-1).content[0].tool_use_id = renamed.id
  const response = await callFetch(wrongArgs)
  const replayed = response.status === 200 ? (await readSSE(response)).events : []
  // (the fake agy answers a replay whose history says TOOL with another call)
  check("ID remapping cannot ignore changed arguments", response.status === 200 && stopOf(replayed) &&
    inits().length === before + 1, `got ${response.status} ${stopOf(replayed)} ${inits().length - before}`)
  check("changed arguments never reach the live call", !logs().some(event => event.type === "mcpResult" && event.result?.content?.[0]?.text === "must-not-deliver"))
}

{
  const bodyA = { model, metadata: { user_id: "ambiguous-A" }, messages: [{ role: "user", content: "TOOL identical history" }], tools: [echoTool] }
  const bodyB = { ...bodyA, metadata: { user_id: "ambiguous-B" } }
  const [a, b] = await Promise.all([callFetch(bodyA), callFetch(bodyB)])
  const [eventsA, eventsB] = await Promise.all([readSSE(a), readSSE(b)])
  const ambiguous = continuation(bodyA, eventsA.events, "ambiguous-output")
  ambiguous.messages.at(-2).content.find(block => block.type === "tool_use").id = "TU-ambiguous"
  ambiguous.messages.at(-1).content[0].tool_use_id = "TU-ambiguous"
  check("ambiguous renamed calls are never guessed", (await callFetch(ambiguous)).status === 503)
  const finals = await Promise.all([
    callFetch(continuation(bodyA, eventsA.events, "unambiguous-A")).then(readSSE),
    callFetch(continuation(bodyB, eventsB.events, "unambiguous-B")).then(readSSE),
  ])
  const delivered = logs().filter(event => event.type === "mcpResult").slice(-2).map(event => event.result.content[0].text).sort()
  check("ambiguity leaves both original calls intact", finals.every(final => stopOf(final.events) === "end_turn") && delivered.join(",") === "unambiguous-A,unambiguous-B")
}

{
  const response = await callFetch({ model, messages: [{ role: "user", content: "please DIE now" }] })
  const { events } = await readSSE(response)
  check("error frame emitted on agy death", events.some(event => event.event === "error"))
}

{
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=" } }
  const secondImage = { ...image, source: { ...image.source, data: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", media_type: "image/gif" } }
  const acpImage = value => ({ type: "image", data: value.source.data, mimeType: value.source.media_type })
  const first = { model, messages: [{ role: "user", content: [{ type: "text", text: "compare pictures " }, image, { type: "text", text: " and " }, secondImage] }] }
  const response = await callFetch(first)
  const { events } = await readSSE(response)
  const firstSession = inits().at(-1).convId
  check("image input completes with an image-capable server", response.status === 200 && stopOf(events) === "end_turn")
  check("text and multiple images keep their order in ACP", JSON.stringify(lastOf("user").content) === JSON.stringify([
    { type: "text", text: "compare pictures " }, acpImage(image), { type: "text", text: " and " }, acpImage(secondImage),
  ]))
  check("image bytes are not interpolated into prompt text", !lastOf("user").text.includes(image.source.data))

  const followup = nextTurn(first, events, [secondImage, { type: "text", text: "describe this next picture" }])
  followup.messages[0] = structuredClone(followup.messages[0])
  followup.messages[0].content[1].cache_control = { type: "ephemeral" }
  const nextEvents = (await readSSE(await callFetch(followup))).events
  check("image continuation keeps the same session", lastOf("user").convId === firstSession && stopOf(nextEvents) === "end_turn")
  check("image continuation sends only new content", JSON.stringify(lastOf("user").content) === JSON.stringify([acpImage(secondImage), { type: "text", text: "describe this next picture" }]))

  const changed = structuredClone(followup)
  changed.messages[0].content[1] = secondImage
  await readSSE(await callFetch(changed))
  const replay = lastOf("user")
  check("changing historical image content starts a new session", replay.convId !== firstSession)
  check("history replay preserves historical and current images", replay.content.filter(block => block.type === "image").length === 3 && replay.content.filter(block => block.type === "image").every(block => block.data === secondImage.source.data))
  check("history replay retains role and turn boundaries around images", replay.text.includes("Human: compare pictures") && replay.text.includes("</conversation_history>") && replay.text.includes("<current_turn>"))

  const { default: imageRestartDefault } = await import("../index.mjs?image-restart")
  const imageRestart = await imageRestartDefault.server({}, {})
  const imageLoader = await imageRestart.auth.loader(async () => ({ key: "agy" }))
  const resumed = await imageLoader.fetch("agy://local/messages", { method: "POST", body: JSON.stringify(nextTurn(followup, nextEvents, "recall the pictures")) })
  await readSSE(resumed)
  check("a restarted bridge resumes an image conversation", inits().at(-1).resumed && lastOf("user").convId === firstSession)
  check("image resume does not replay previously sent images", lastOf("user").content.length === 1 && lastOf("user").text === "recall the pictures")
  check("persisted session state contains no image data", !fs.readFileSync(bridgeStateFile, "utf8").includes(image.source.data))

  for (const capability of ["0", "omit"]) {
    process.env.FAKE_AGY_IMAGES = capability
    const body = { ...first, metadata: { user_id: "legacy-image-" + capability } }
    const before = logs().filter(event => event.type === "user").length
    const rejected = await callFetch(body)
    const error = await rejected.json()
    check(`image capability ${capability} returns HTTP 400 before streaming`, rejected.status === 400 && error.error?.message.includes("image-capable"))
    check(`image capability ${capability} sends no model prompt`, logs().filter(event => event.type === "user").length === before)
    const textResponse = await callFetch({ ...body, messages: [{ role: "user", content: "legacy text still works " + capability }] })
    check(`image capability ${capability} still allows text`, stopOf((await readSSE(textResponse)).events) === "end_turn")
    delete process.env.FAKE_AGY_IMAGES
  }

  const invalid = [
    { type: "image", source: { type: "url", url: "https://example.invalid/image.png" } },
    { ...image, source: { ...image.source, data: "" } },
    { ...image, source: { ...image.source, data: "not base64!" } },
    { ...image, source: { ...image.source, media_type: "application/pdf" } },
    { type: "document", source: { type: "base64", media_type: "application/zip", data: "AAAA" } },
  ]
  const before = inits().length
  for (const block of invalid) {
    const rejected = await callFetch({ model, messages: [{ role: "user", content: [block] }] })
    check(`invalid ${block.type} source ${block.source.type}/${block.source.media_type || "URL"} returns HTTP 400`, rejected.status === 400)
    await rejected.text()
  }
  check("invalid image and document inputs start no agy process", inits().length === before)
}

{
  const before = inits().length
  const firstBody = { model, messages: [{ role: "user", content: "stable tools" }], tools: [echoTool] }
  const firstEvents = (await readSSE(await callFetch(firstBody))).events
  const convId = inits().at(-1).convId
  const secondBody = {
    ...nextTurn(firstBody, firstEvents, "still stable"),
    tools: [echoTool, { name: "other", description: "Other", input_schema: { type: "object" } }],
  }
  const secondEvents = (await readSSE(await callFetch(secondBody))).events
  check("changed tool definitions keep the live session", inits().length === before + 1 && stopOf(secondEvents) === "end_turn")
  check("changed tool definitions reach agy through list_changed", logs().some(event => event.type === "toolsList" && event.reason === "list_changed" && event.convId === convId && event.tools.includes("other")))
  check("tool change sends no history replay", lastOf("user").text === "still stable")
}

{
  const firstBody = { model, messages: [{ role: "user", content: "MODEL switching" }] }
  const firstEvents = (await readSSE(await callFetch(firstBody))).events
  const convId = inits().at(-1).convId
  const before = inits().length
  const secondEvents = (await readSSE(await callFetch({ ...nextTurn(firstBody, firstEvents, "MODEL after switch"), model: legacyModel }))).events
  const user = lastOf("user")
  check("model change switches inside the live session", inits().length === before && user.convId === convId && user.model === "gemini-test-low" && stopOf(secondEvents) === "end_turn")
}

for (const change of ["tools", "model"]) {
  const other = { name: "other", input_schema: { type: "object" } }
  const first = { model, messages: [{ role: "user", content: `TOOL live configuration ${change}` }], tools: change === "tools" ? [echoTool, other] : [echoTool] }
  const events = (await readSSE(await callFetch(first))).events
  const old = inits().at(-1)
  const second = continuation(first, events, "completed-before-change")
  if (change === "tools") {
    // A catalog that only loses tools keeps the live turn; one that grows
    // starts a new prompt (the #942 block below).
    second.tools = [echoTool]
    second.messages.push({ role: "user", content: [{ type: "text", text: "<system-update>tool catalog changed</system-update>" }] })
  } else second.model = legacyModel
  const final = (await readSSE(await callFetch(second))).events
  const delivered = logs().filter(event => event.type === "mcpResult" && event.convId === old.convId).at(-1)
  check(`live ${change} change continues the pending turn`, stopOf(final) === "end_turn" && inits().at(-1).convId === old.convId && delivered?.result?.content?.[0]?.text === "completed-before-change")
  if (change === "tools") {
    check("live tool change reaches agy", logs().some(event => event.type === "toolsList" && event.reason === "list_changed" && event.convId === old.convId && event.tools.includes("echo") && !event.tools.includes("other")))
    check("system update reaches the pending MCP result", delivered?.result?.content?.some(part => part.text?.includes("tool catalog changed")))
  } else {
    const next = (await readSSE(await callFetch({ ...nextTurn(second, final, "MODEL next prompt"), model: legacyModel }))).events
    check("live model change applies to the next prompt", stopOf(next) === "end_turn" && lastOf("user").model === "gemini-test-low" && lastOf("user").convId === old.convId)
  }
}

{
  const response = await callFetch({ model, messages: [{ role: "user", content: "PERMISSION for a built-in tool" }] })
  const { events } = await readSSE(response)
  const permission = lastOf("permission")
  check("built-in tool permission requests are denied", permission?.outcome?.outcome === "selected" && permission.outcome.optionId === "deny", JSON.stringify(permission))
  check("a denied built-in tool does not fail the turn", stopOf(events) === "end_turn")
}

for (const [title, tools, want, name] of [
  ["mcp(ide-tools/echo)", [echoTool], "allow", "a client tool on ide-tools is allowed once (#1082)"],
  ["mcp_ide-tools_echo", [echoTool], "allow", "a client tool named as agy's function is allowed once (#1082)"],
  ["mcp(ide-tools/run_shell)", [echoTool], "deny", "an ide-tools tool the client did not declare is denied"],
  ["Run command: echo mcp(ide-tools/echo)", [echoTool], "deny", "a title that only contains an ide-tools name is denied"],
  ["mcp(other/echo)", [echoTool], "deny", "another MCP server's tool is denied"],
]) {
  const response = await callFetch({ model, messages: [{ role: "user", content: `PERMISSION_TITLE[${title}]` }], tools })
  const { events } = await readSSE(response)
  const permission = lastOf("permission")
  check(name, permission?.outcome?.outcome === "selected" && permission.outcome.optionId === want && stopOf(events) === "end_turn", JSON.stringify(permission))
}

{
  const opening = { model, messages: [{ role: "user", content: "before the upstream error" }] }
  const openingEvents = (await readSSE(await callFetch(opening))).events
  const before = inits().length
  const convId = inits().at(-1).convId
  const body = nextTurn(opening, openingEvents, "AGENTERROR upstream")
  const { events } = await readSSE(await callFetch(body))
  const error = events.find(event => event.event === "error")?.data?.error
  check("agy's in-band failure becomes an error frame", error?.message?.includes("fake upstream failure"), JSON.stringify(error))
  check("error marker text is not streamed as content", textOf(events) === "partial before failure", JSON.stringify(textOf(events)))
  const retry = (await readSSE(await callFetch(body))).events
  check("retry after an upstream error reuses the session", inits().length === before && lastOf("user").convId === convId && lastOf("user").text === "AGENTERROR upstream" && retry.some(event => event.event === "error"), JSON.stringify({ inits: inits().length - before, user: lastOf("user"), kinds: retry.map(event => event.event) }))
}

{
  const { events } = await readSSE(await callFetch({ model, messages: [{ role: "user", content: "QUOTA exhausted" }] }))
  const error = events.find(event => event.event === "error")?.data?.error
  check("split error marker and quota map to rate_limit_error", error?.type === "rate_limit_error" && error.message.includes("quota exhausted") && textOf(events) === "", JSON.stringify({ error, text: textOf(events) }))
}

// #1151 (KevinXC5; niyezaimenglima on X, Windows): Claude Code's own
// opening lines, its CLI's and its Agent SDK's, got a 429 with quota left.
// By default none of it reaches agy's system instruction, and in the first
// turn no line Antigravity turns away goes as written.
{
  const { turnsAway } = await import("../cloak.mjs")
  const heads = {
    cli: "You are Claude Code, Anthropic's official CLI for Claude.",
    sdk: "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.",
  }
  for (const [name, head] of Object.entries(heads)) {
    const system = `x-anthropic-billing-header: cc_version=2.1.325; cc_entrypoint=cli; cch=1;\n${head}\n\nYou are an interactive agent that helps users with software engineering tasks. CC-${name}`
    await readSSE(await callFetch({ model, system, messages: [{ role: "user", content: `claude code ${name} turn` }] }))
    const init = inits().at(-1)
    const text = lastOf("user").text
    check(`#1151 Claude Code's ${name} prompt stays out of agy's system instruction`, init.systemAppend == null, JSON.stringify(init.systemAppend))
    check(`#1151 Claude Code's ${name} prompt goes in the turn with no line Antigravity turns away`,
      text.includes(`CC-${name}`) && text.includes("You're Claude Code, Anthropic's official CLI for Claude") &&
      !text.includes("x-anthropic-billing-header") && !turnsAway(text), JSON.stringify(text))
  }
}

// #980: the system lines Antigravity turns away are reworded before agy
// sends them, in the session instructions, in the prompt when agy can't take
// them, and in a later system message; a 429 to such a prompt is not a quota.
{
  const zw = "\u200b"
  const rfc = "RFC 2119 keywords: MUST, REQUIRED, SHOULD, RECOMMENDED, MAY, OPTIONAL."
  const sdk = "You are a Claude agent, built on Anthropic's Claude Agent SDK."
  const system = `${rfc}\nx-anthropic-billing-header: cc_version=2.1.0; cch=1;\n${sdk}\nCLOAK-MARKER`
  // omp's line goes as RFC 2119's own "key words", the billing line not at
  // all, the Agent SDK's line reworded; no zero-width space, which Google's
  // check reads past since 11-14
  const sdkSaid = "You are a Claude agent, built on the Claude Agent SDK by Anthropic."
  const want = `${rfc.replace("keywords", "key words")}\n${sdkSaid}\nCLOAK-MARKER`
  const body = { model, system, messages: [{ role: "user", content: "cloak session instructions" }] }
  process.env.AGY_BRIDGE_SYSTEM_APPEND = "1"
  const events = (await readSSE(await callFetch(body))).events
  const init = inits().at(-1)
  const sent = init.systemAppend ?? ""
  check("#980 a turned-away line is reworded in the session instructions",
    !sent.includes(rfc) && !sent.includes("x-anthropic-billing-header") && !sent.includes(sdk) && !sent.includes(zw) &&
    sent.includes(want), JSON.stringify(sent))
  const convId = init.convId
  const before = inits().length
  await readSSE(await callFetch(nextTurn(body, events, "cloak second turn")))
  delete process.env.AGY_BRIDGE_SYSTEM_APPEND
  check("#980 the reworded instructions keep the conversation in its session", inits().length === before && lastOf("user").convId === convId,
    JSON.stringify({ inits: inits().length - before, user: lastOf("user") }))

  const later = { model, system: "CLOAK-LATER", messages: [{ role: "user", content: "cloak later system" }] }
  const laterEvents = (await readSSE(await callFetch(later))).events
  const next = nextTurn(later, laterEvents, "after the system note")
  next.messages.splice(next.messages.length - 1, 0, { role: "system", content: sdk })
  await readSSE(await callFetch(next))
  const laterText = lastOf("user").text
  check("#980 a later system message is reworded too", !laterText.includes(sdk) && laterText.includes(sdkSaid), JSON.stringify(laterText))

  const user = { model, system: "CLOAK-USER", messages: [{ role: "user", content: `user wrote ${sdk}` }] }
  await readSSE(await callFetch(user))
  check("#980 what the user wrote goes as written", lastOf("user").text.includes(sdk), JSON.stringify(lastOf("user").text))

  process.env.FAKE_AGY_APPEND = "0"
  await readSSE(await callFetch({ model, system: system + " NOAPPEND", messages: [{ role: "user", content: "cloak in the prompt" }] }))
  const prompted = lastOf("user").text
  check("#980 a turned-away line is reworded in <external_system_instructions>",
    inits().at(-1).systemAppend === null && prompted.includes("<external_system_instructions>") &&
    !prompted.includes(rfc) && !prompted.includes(sdk) && !prompted.includes(zw) && prompted.includes(want), JSON.stringify(prompted))
  delete process.env.FAKE_AGY_APPEND

  // in agy's session instructions the reworded prompt is still turned away
  process.env.AGY_BRIDGE_SYSTEM_APPEND = "1"
  const turned = (await readSSE(await callFetch({ model, system: system + " T429", messages: [{ role: "user", content: "TURNED429 please" }] }))).events
  const turnedError = turned.find(event => event.event === "error")?.data?.error
  check("#980 a 429 to a turned-away prompt is a prompt rejection, not a quota",
    turnedError?.type === "invalid_request_error" && turnedError.message.includes("answered 429 to this system prompt") &&
    turnedError.message.includes("RFC 2119") && !/quota or rate limit reached/.test(turnedError.message), JSON.stringify(turnedError))
  // plugins#1151: magpie reads a stream error's status from its own status
  // field before its words, which quote Antigravity's "code 429"
  check("#1151 the turned-away error names status 400, so the client doesn't retry it as a 429",
    turnedError?.status === 400, JSON.stringify(turnedError))
  const turnedWhole = await callFetch({ model, system: system + " T429W", stream: false, messages: [{ role: "user", content: "TURNED429 whole" }] })
  const turnedWholeBody = await turnedWhole.json()
  check("#1151 a turned-away prompt asked for a whole reply is a 400",
    turnedWhole.status === 400 && turnedWholeBody?.error?.type === "invalid_request_error", JSON.stringify({ status: turnedWhole.status, body: turnedWholeBody }))
  delete process.env.AGY_BRIDGE_SYSTEM_APPEND
  // HadStash on X (11-17): reworded in the first user turn, where it goes by
  // default, Antigravity answers it, so a 429 there is a rate limit
  const inTurn = (await readSSE(await callFetch({ model, system: system + " T429U", messages: [{ role: "user", content: "TURNED429 in turn" }] }))).events
  const inTurnError = inTurn.find(event => event.event === "error")?.data?.error
  check("HadStash a 429 to the reworded prompt in the user turn is a rate limit, not a prompt rejection",
    inTurnError?.type === "rate_limit_error" && !inTurnError.message.includes("answered 429 to this system prompt") &&
    inTurnError.status === undefined, JSON.stringify(inTurnError))
  const quota = (await readSSE(await callFetch({ model, system: "CLOAK-QUOTA", messages: [{ role: "user", content: "TURNED429 plain" }] }))).events
  const quotaError = quota.find(event => event.event === "error")?.data?.error
  check("#980 the same 429 to any other prompt is still a rate limit", quotaError?.type === "rate_limit_error" && quotaError.status === undefined, JSON.stringify(quotaError))
}

// antigravity #1028: DeepSeek Harness's @-path paragraph reaches agy
// reworded, as the antigravity plugin sends it, in the session
// instructions, in <external_system_instructions> and in a later system
// message.
{
  const dsh = "Tokens prefixed with @ are paths the user explicitly referenced. Relative paths resolve from the workspace root; absolute paths identify files or directories on the host. A trailing slash marks a directory: list it when its contents matter. Anything else is a file: use the read tool when its contents are needed, and do not claim to have inspected it before reading. @\"...\" quotes a path containing spaces."
  const reworded = "When the user writes @ followed by a path, they are pointing at that file or folder."
  const system = `You are DeepSeek Harness.\n\n${dsh}\n\nDSH-MARKER`
  process.env.AGY_BRIDGE_SYSTEM_APPEND = "1"
  await readSSE(await callFetch({ model, system, messages: [{ role: "user", content: "dsh session instructions" }] }))
  delete process.env.AGY_BRIDGE_SYSTEM_APPEND
  const sent = inits().at(-1).systemAppend ?? ""
  check("#1028 DSH's @-path paragraph goes reworded in the session instructions",
    sent.includes("DSH-MARKER") && !sent.includes("Tokens prefixed with @") && sent.includes(reworded), JSON.stringify(sent))

  process.env.FAKE_AGY_APPEND = "0"
  await readSSE(await callFetch({ model, system: system + " NOAPPEND", messages: [{ role: "user", content: "dsh in the prompt" }] }))
  const prompted = lastOf("user").text
  check("#1028 DSH's @-path paragraph goes reworded in <external_system_instructions>",
    prompted.includes("<external_system_instructions>") && prompted.includes("DSH-MARKER") && !prompted.includes("Tokens prefixed with @") && prompted.includes(reworded),
    JSON.stringify(prompted))
  delete process.env.FAKE_AGY_APPEND

  const later = { model, system: "DSH-LATER", messages: [{ role: "user", content: "dsh later system" }] }
  const laterEvents = (await readSSE(await callFetch(later))).events
  const next = nextTurn(later, laterEvents, "after the dsh note")
  next.messages.splice(next.messages.length - 1, 0, { role: "system", content: dsh })
  await readSSE(await callFetch(next))
  const laterText = lastOf("user").text
  check("#1028 a later system message with the paragraph goes reworded", !laterText.includes("Tokens prefixed with @") && laterText.includes(reworded), JSON.stringify(laterText))

  await readSSE(await callFetch({ model, system: "DSH-USER", messages: [{ role: "user", content: `user wrote ${dsh}` }] }))
  check("#1028 what the user wrote goes as written", lastOf("user").text.includes(dsh), JSON.stringify(lastOf("user").text))
}

{
  process.env.AGY_BRIDGE_START_TIMEOUT_MS = "40"
  process.env.FAKE_AGY_INIT_MODE = "slow"
  const response = await callFetch({ model, messages: [{ role: "user", content: "slow init" }] })
  const payload = await response.json()
  check("startup timeout is configurable", response.status === 502 && payload.error?.message?.includes("after 40ms"), `got ${response.status}: ${payload.error?.message}`)
  delete process.env.AGY_BRIDGE_START_TIMEOUT_MS
  delete process.env.FAKE_AGY_INIT_MODE
}

{
  process.env.FAKE_AGY_INIT_MODE = "early-error"
  const response = await callFetch({ model, messages: [{ role: "user", content: "early init failure" }] })
  const payload = await response.json()
  check("session start failure reports the actual agy error", response.status === 502 && payload.error?.message?.includes("Eligibility check failed: test EOF"), `got ${response.status}: ${payload.error?.message}`)
  delete process.env.FAKE_AGY_INIT_MODE
}

{
  const firstBody = { model, messages: [{ role: "user", content: "TOOL timeout" }], tools: [echoTool] }
  const firstEvents = (await readSSE(await callFetch(firstBody))).events
  const init = inits().at(-1)
  await new Promise(resolve => setTimeout(resolve, 1200))
  const secondBody = continuation(firstBody, firstEvents, "too late")
  const { events } = await readSSE(await callFetch(secondBody))
  const error = events.find(event => event.event === "error")?.data?.error?.message || ""
  check("missing client result times out explicitly", error.includes("timed out waiting for a client tool result"), error)
  check("timed-out process workspace is removed", !fs.existsSync(init.cwd), init.cwd)
}

{
  process.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "150"
  const firstBody = { model, messages: [{ role: "user", content: "LONGTOOL build" }], tools: [echoTool] }
  const firstEvents = (await readSSE(await callFetch(firstBody))).events
  const convId = inits().at(-1).convId
  check("long tool reaches the client once", toolCalls(firstEvents).length === 1 && stopOf(firstEvents) === "tool_use")
  await new Promise(resolve => setTimeout(resolve, 500))
  const { events } = await readSSE(await callFetch(continuation(firstBody, firstEvents, "long-result")))
  const done = logs().find(event => event.type === "longDone" && event.convId === convId)
  check("a tool past agy's MCP deadline is awaited by repeating the call", stopOf(events) === "end_turn" && done?.text === "long-result" && done.rounds >= 1, JSON.stringify(done))
  check("the repeated call never reaches the client again", !toolCalls(events).length && textOf(events).includes("Long done: long-result"))

  const quitBody = { model, messages: [{ role: "user", content: "LONGQUIT build" }], tools: [echoTool] }
  const quitEvents = (await readSSE(await callFetch(quitBody))).events
  await new Promise(resolve => setTimeout(resolve, 400))
  const quitCont = continuation(quitBody, quitEvents, "late-output")
  const quitFinal = (await readSSE(await callFetch(quitCont))).events
  // agy replied after it stopped waiting: the turn ends on that reply, never
  // a second reply glued onto it (plugins#1961), and the result opens the
  // next prompt
  check("a result agy stopped waiting for after it replied leaves the reply alone", stopOf(quitFinal) === "end_turn" && textOf(quitFinal) === "I will not wait. deferred", textOf(quitFinal))
  const quitNext = { ...quitCont, messages: [...quitCont.messages, { role: "assistant", content: textOf(quitFinal) }, { role: "user", content: "what did it print?" }] }
  const quitNextEvents = (await readSSE(await callFetch(quitNext))).events
  check("a result agy stopped waiting for is delivered in the next prompt", stopOf(quitNextEvents) === "end_turn" && textOf(quitNextEvents).includes("Late result seen: late-output"), textOf(quitNextEvents))

  const renamedLongBody = { model, messages: [{ role: "user", content: "LONGTOOL renamed id" }], tools: [echoTool] }
  const renamedLongEvents = (await readSSE(await callFetch(renamedLongBody))).events
  await new Promise(resolve => setTimeout(resolve, 350))
  const renamedLongCont = continuation(renamedLongBody, renamedLongEvents, "renamed-long-result")
  renamedLongCont.messages[1].content.find(block => block.type === "tool_use").id = "toolu_client_rewritten_long"
  renamedLongCont.messages[2].content[0].tool_use_id = "toolu_client_rewritten_long"
  const renamedLongRes = await callFetch(renamedLongCont)
  const renamedLongFinal = (await readSSE(renamedLongRes)).events
  check("deferred long tool past deadline still matches client-renamed tool IDs without 409",
    renamedLongRes.status === 200 && stopOf(renamedLongFinal) === "end_turn" && textOf(renamedLongFinal).includes("Long done: renamed-long-result"),
    `status=${renamedLongRes.status} text=${textOf(renamedLongFinal)}`)
  delete process.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS
}

{
  const firstBody = { model, messages: [{ role: "user", content: "TOOL extra text" }], tools: [echoTool] }
  const firstEvents = (await readSSE(await callFetch(firstBody))).events
  const unclosedSystem = continuation(firstBody, firstEvents, "result")
  unclosedSystem.messages.at(-1).content.push({ type: "text", text: "<system-update>not a complete protocol notice" })
  const rejected = await callFetch(unclosedSystem)
  check("unclosed protocol notices beside tool results still return 400", rejected.status === 400, `got ${rejected.status}`)
  if (rejected.status !== 200) await rejected.text()
  const validBody = continuation(firstBody, firstEvents, "result")
  const validRes = await callFetch(validBody)
  const validEvents = validRes.status === 200 ? (await readSSE(validRes)).events : []
  check("valid result can continue after rejected malformed notice", validRes.status === 200 && stopOf(validEvents) === "end_turn")
}

for (const location of ["inline", "system", "developer", "user"]) {
  const first = { model, messages: [{ role: "user", content: `TOOL task notice ${location}` }], tools: [echoTool] }
  const events = (await readSSE(await callFetch(first))).events
  const convId = inits().at(-1).convId
  const second = continuation(first, events, "real tool output")
  const notice = { type: "text", text: "<system-reminder>[SYSTEM NOTIFICATION - NOT USER INPUT]\n<task-notification><task-id>job-7</task-id><summary>subagent finished</summary></task-notification>\n<task-notification><task-id>job-8</task-id><summary>another subagent finished</summary></task-notification></system-reminder>" }
  second.messages.at(-1).content.push(
    { type: "text", text: "<total_tokens>12345</total_tokens>" },
    { type: "text", text: "PreToolUse:Read hook success: Success" },
    { type: "text", text: "PreToolUse:Read hook additional context: hook-only-output" },
  )
  if (location === "inline") second.messages.at(-1).content.push(notice)
  else second.messages.push({ role: location, content: [notice] })
  const response = await callFetch(second)
  const final = (await readSSE(response)).events
  check(`${location} task notification continues the live turn`, response.status === 200 && stopOf(final) === "end_turn", `got ${response.status}`)
  const delivered = logs().find(event => event.type === "mcpResult" && event.convId === convId)
  const content = delivered?.result?.content?.map(part => part.text).join("\n") || ""
  check(`${location} task notifications and hook context reach MCP without token/boilerplate noise`, content.startsWith("real tool output") && content.includes("<system-reminder>") && content.includes("job-7") && content.includes("job-8") && content.includes("hook-only-output") && !content.includes("12345") && !content.includes("hook success: Success"), content)
  check(`${location} task notification does not add an agy prompt`, logs().filter(event => event.type === "user" && event.convId === convId).length === 1)
  if (response.status !== 200) await drive(first, events, "cleanup")
}

for (const location of ["inline", "system", "developer", "user"]) {
  const first = { model, messages: [{ role: "user", content: `TOOL system update ${location}` }], tools: [echoTool] }
  const events = (await readSSE(await callFetch(first))).events
  const convId = inits().at(-1).convId
  const second = continuation(first, events, "real tool output")
  const updates = [
    { type: "text", text: "<system-update>\nThe Code Mode tool catalog has changed.\ncatalog-alpha\n</system-update>" },
    { type: "text", text: "<system-update>catalog-beta</system-update>\n<task-notification><task-id>job-9</task-id></task-notification>" },
  ]
  second.messages.at(-1).content.push({ type: "text", text: "<total_tokens>12345</total_tokens>" })
  if (location === "inline") second.messages.at(-1).content.push(...updates)
  else second.messages.push({ role: location, content: location === "user" ? updates.map(block => block.text).join("\n") : updates })
  const response = await callFetch(second)
  const final = (await readSSE(response)).events
  check(`${location} system update continues the live turn`, response.status === 200 && stopOf(final) === "end_turn", `got ${response.status}`)
  const delivered = logs().find(event => event.type === "mcpResult" && event.convId === convId)
  const content = delivered?.result?.content?.map(part => part.text).join("\n") || ""
  check(`${location} system updates reach MCP with other protocol notices`, content.startsWith("real tool output") && content.includes("<system-reminder>") && content.includes("catalog-alpha") && content.includes("catalog-beta") && content.includes("job-9") && !content.includes("12345"), content)
  check(`${location} system update does not add an agy prompt`, logs().filter(event => event.type === "user" && event.convId === convId).length === 1)
  if (response.status !== 200) await drive(first, events, "cleanup")
}

{
  const before = inits().length
  const body = { model, messages: [{ role: "user", content: "SLOW cancellation" }] }
  const responses = await Promise.all([callFetch(body), callFetch(body)])
  const response = responses.find(item => item.status === 200)
  check("simultaneous startup allows only one live response", responses.filter(item => item.status === 200).length === 1 && responses.some(item => item.status === 503), responses.map(item => item.status).join(","))
  check("simultaneous startup cannot overwrite the pool", inits().length === before + 1)
  const init = inits().at(-1)
  const reader = response.body.getReader()
  let seen = ""
  while (!seen.includes("partial slow answer")) {
    const { value, done } = await reader.read()
    if (done) break
    seen += new TextDecoder().decode(value)
  }
  await reader.cancel()
  await new Promise(resolve => setTimeout(resolve, 200))
  check("cancellation sends session/cancel instead of killing agy", lastOf("cancel")?.convId === init.convId && lastOf("cancelled")?.convId === init.convId && fs.existsSync(init.cwd))
  const next = {
    ...body,
    messages: [...body.messages, { role: "assistant", content: [{ type: "text", text: "partial slow answer" }] }, { role: "user", content: "after cancel" }],
  }
  const { events } = await readSSE(await callFetch(next))
  check("conversation continues in the cancelled session", stopOf(events) === "end_turn" && lastOf("user").convId === init.convId && lastOf("user").text === "after cancel" && inits().length === before + 1)
}

{
  const first = { model, messages: [{ role: "user", content: "before an early cancel" }] }
  const firstEvents = (await readSSE(await callFetch(first))).events
  const convId = inits().at(-1).convId
  process.env.FAKE_AGY_SET_MODEL_DELAY = "300"
  const controller = new AbortController()
  const early = nextTurn(first, firstEvents, "EARLY message that was cancelled")
  const response = await callFetch({ ...early, model: legacyModel }, {}, controller.signal)
  controller.abort()
  await readSSE(response)
  await new Promise(resolve => setTimeout(resolve, 500))
  delete process.env.FAKE_AGY_SET_MODEL_DELAY
  check("a cancel before the prompt sends no prompt", !logs().some(event => event.type === "user" && event.text.includes("EARLY")))
  const after = { ...early, model: legacyModel, messages: [...early.messages, { role: "user", content: "message after the early cancel" }] }
  const { events } = await readSSE(await callFetch(after))
  const user = lastOf("user")
  check("the undelivered message reaches agy with the next one", stopOf(events) === "end_turn" && user.convId === convId && user.text.includes("EARLY message that was cancelled") && user.text.includes("message after the early cancel"), JSON.stringify(user))
}

{
  // Evict a live conversation through a four-process LRU, then continue it.
  // The pool defaults to 16; pin 4 here and keep detached tool turns out of the
  // second eviction level so only the idle-process LRU is exercised.
  const savedMaxProcs = process.env.AGY_BRIDGE_MAX_PROCS
  const savedDetachedEvict = process.env.AGY_BRIDGE_DETACHED_EVICT_MS
  process.env.AGY_BRIDGE_MAX_PROCS = "4"
  process.env.AGY_BRIDGE_DETACHED_EVICT_MS = "600000"
  const first = { model, messages: [{ role: "user", content: "MEMORY resume target" }] }
  const firstEvents = (await readSSE(await callFetch(first))).events
  const target = inits().at(-1)
  for (let index = 0; index < 4; index++) {
    await readSSE(await callFetch({ model, messages: [{ role: "user", content: `filler conversation ${index}` }] }))
  }
  if (savedMaxProcs === undefined) delete process.env.AGY_BRIDGE_MAX_PROCS
  else process.env.AGY_BRIDGE_MAX_PROCS = savedMaxProcs
  if (savedDetachedEvict === undefined) delete process.env.AGY_BRIDGE_DETACHED_EVICT_MS
  else process.env.AGY_BRIDGE_DETACHED_EVICT_MS = savedDetachedEvict
  check("LRU eviction stops the idle process", !fs.existsSync(target.cwd))
  const second = nextTurn(first, firstEvents, "MEMORY after eviction")
  const { events } = await readSSE(await callFetch(second))
  const resumed = inits().at(-1)
  check("an evicted conversation resumes its agy session", resumed.resumed === true && resumed.convId === target.convId, JSON.stringify(resumed))
  check("resume sends only the new message, not a history replay", lastOf("user").text === "MEMORY after eviction" && textOf(events).includes("prompts so far 2"), textOf(events))
}

{
  // A restarted bridge (fresh module state) resumes a conversation from the state file.
  const first = { model, system: "RESTART-SYSTEM-MARKER", messages: [{ role: "user", content: "MEMORY before restart" }] }
  const firstEvents = (await readSSE(await callFetch(first))).events
  const target = inits().at(-1)
  const stored = fs.readFileSync(bridgeStateFile, "utf8")
  check("session state is written after a completed turn", stored.includes(target.convId))
  check("session state stores hashes, not conversation text", !stored.includes("MEMORY before restart") && !stored.includes("RESTART-SYSTEM-MARKER"))
  check("session state file is private", process.platform === "win32" ? windowsAclPrivate(bridgeStateFile) : (fs.statSync(bridgeStateFile).mode & 0o077) === 0)
  const { default: restartedDefault } = await import("../index.mjs?restart")
  const restarted = await restartedDefault.server({ client: null, directory: os.tmpdir() }, {})
  const restartedLoader = await restarted.auth.loader(async () => ({ key: "agy" }))
  const before = inits().length
  const response = await restartedLoader.fetch("agy://local/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(nextTurn(first, firstEvents, "MEMORY after restart")),
  })
  const { events } = await readSSE(response)
  const resumed = inits().at(-1)
  check("a restarted bridge resumes the agy session", inits().length === before + 1 && resumed.resumed === true && resumed.convId === target.convId, JSON.stringify(resumed))
  check("the restart sends only the new message", lastOf("user").text === "MEMORY after restart" && textOf(events).includes("prompts so far 2"), textOf(events))
  const edited = { ...first, messages: [{ role: "user", content: "MEMORY edited history" }, ...nextTurn(first, firstEvents, "x").messages.slice(1)] }
  const { default: againDefault } = await import("../index.mjs?restart-2")
  const again = await (await againDefault.server({ client: null, directory: os.tmpdir() }, {})).auth.loader(async () => ({ key: "agy" }))
  await readSSE(await again.fetch("agy://local/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(edited) }))
  check("a changed history is not resumed", inits().at(-1).resumed === false)

  // A session opened with its instructions appended keeps them in agy's own
  // system instruction, where they are turned away, so it is not resumed
  // once they go in the first user turn.
  process.env.AGY_BRIDGE_SYSTEM_APPEND = "1"
  const appended = { model, system: "APPENDED-PARKED-MARKER", messages: [{ role: "user", content: "MEMORY appended before restart" }] }
  const appendedEvents = (await readSSE(await callFetch(appended))).events
  delete process.env.AGY_BRIDGE_SYSTEM_APPEND
  const appendedInit = inits().at(-1)
  const { default: thirdDefault } = await import("../index.mjs?restart-3")
  const third = await (await thirdDefault.server({ client: null, directory: os.tmpdir() }, {})).auth.loader(async () => ({ key: "agy" }))
  await readSSE(await third.fetch("agy://local/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(nextTurn(appended, appendedEvents, "MEMORY appended after restart")) }))
  const reopened = inits().at(-1)
  check("a session parked with appended instructions is not resumed", appendedInit.systemAppend?.includes("APPENDED-PARKED-MARKER") &&
    reopened.resumed === false && reopened.systemAppend === null && lastOf("user").text.includes("APPENDED-PARKED-MARKER"),
    JSON.stringify({ reopened, text: lastOf("user").text }))

  const crashFirst = { model, messages: [{ role: "user", content: "MEMORY before mid-turn crash" }] }
  const crashFirstEvents = (await readSSE(await callFetch(crashFirst))).events
  const crashTarget = inits().at(-1)
  check("completed turn parks session before crash test", fs.readFileSync(bridgeStateFile, "utf8").includes(crashTarget.convId))
  await readSSE(await callFetch(nextTurn(crashFirst, crashFirstEvents, "DIE mid-turn crash")))
  check("in-flight prompt crash removes stale pre-turn snapshot from state file", !fs.readFileSync(bridgeStateFile, "utf8").includes(crashTarget.convId))
}

{
  // Claude Code appends trailing role:"system" context messages on user and tool turns.
  const before = inits().length
  const turn1 = {
    model,
    system: "CLAUDE-CODE-SYSTEM",
    messages: [
      { role: "user", content: [{ type: "text", text: "MEMORY Claude Code turn one" }] },
      { role: "system", content: [{ type: "text", text: "SessionStart hook additional context: ok\n\n# Environment\n - Primary working directory: /remote-wsl/project" }] },
    ],
  }
  const r1 = await callFetch(turn1)
  const e1 = (await readSSE(r1)).events
  const init1 = inits().at(-1)
  const u1 = lastOf("user")
  check("trailing system message on fresh turn returns 200", r1.status === 200 && stopOf(e1) === "end_turn", `got ${r1.status}`)
  check("fresh turn sends both user text and wrapped system context",
    u1.text.includes("MEMORY Claude Code turn one") &&
    u1.text.includes("<system-reminder>\nSessionStart hook additional context: ok") &&
    !u1.text.includes("<conversation_history>"), u1.text)
  check("caller working directory is recognized from initial trailing system message",
    u1.text.includes('"/remote-wsl/project"'), u1.text)

  const turn2 = {
    ...turn1,
    messages: [
      ...turn1.messages,
      { role: "assistant", content: assistantBlocks(e1) },
      { role: "user", content: [{ type: "text", text: "MEMORY Claude Code turn two" }] },
      { role: "system", content: [{ type: "text", text: "UserPromptSubmit hook additional context: route hint\n\nWorking directory: /other-later-dir" }] },
    ],
  }
  const r2 = await callFetch(turn2)
  const e2 = (await readSSE(r2)).events
  const u2 = lastOf("user")
  check("continued turn with trailing system message reuses the live session",
    r2.status === 200 && stopOf(e2) === "end_turn" && inits().length === before + 1 && u2.convId === init1.convId)
  check("continued turn preserves user text alongside trailing system message",
    u2.text.includes("MEMORY Claude Code turn two") &&
    u2.text.includes("<system-reminder>\nUserPromptSubmit hook additional context: route hint") &&
    textOf(e2).includes("prompts so far 2"), u2.text)

  const turn3 = {
    ...turn2,
    messages: [
      ...turn2.messages,
      { role: "assistant", content: assistantBlocks(e2) },
      { role: "system", content: [{ type: "text", text: "[SYSTEM NOTIFICATION - NOT USER INPUT]\n<task-notification><task-id>bg-42</task-id></task-notification>" }] },
    ],
  }
  const r3 = await callFetch(turn3)
  const e3 = (await readSSE(r3)).events
  check("post-assistant standalone system notification turn continues the session",
    r3.status === 200 && stopOf(e3) === "end_turn" && lastOf("user").convId === init1.convId && lastOf("user").text.includes("bg-42"))

  const { default: restartedAtisDefault } = await import("../index.mjs?restart-atis")
  const restartedAtis = await (await restartedAtisDefault.server({ client: null, directory: os.tmpdir() }, {})).auth.loader(async () => ({ key: "agy" }))
  const turn4 = {
    ...turn3,
    messages: [
      ...turn3.messages,
      { role: "assistant", content: assistantBlocks(e3) },
      { role: "user", content: "MEMORY Claude Code after restart" },
      { role: "system", content: "UserPromptSubmit hook additional context: after restart" },
    ],
  }
  const r4 = await restartedAtis.fetch("agy://local/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(turn4),
  })
  const e4 = (await readSSE(r4)).events
  const resumedAtis = inits().at(-1)
  check("restarted bridge resumes a conversation with trailing system messages",
    r4.status === 200 && stopOf(e4) === "end_turn" && resumedAtis.resumed === true && resumedAtis.convId === init1.convId &&
    lastOf("user").text.includes("MEMORY Claude Code after restart") && !lastOf("user").text.includes("<conversation_history>"))
}

{
  const opening = {
    model,
    messages: [
      { role: "user", content: "base before trailing-system cancel and error" },
      { role: "system", content: "SessionStart hook additional context: init" },
    ],
  }
  const openingEvents = (await readSSE(await callFetch(opening))).events
  const convId = inits().at(-1).convId

  process.env.FAKE_AGY_SET_MODEL_DELAY = "300"
  const controller = new AbortController()
  const early = {
    ...opening,
    model: legacyModel,
    messages: [
      ...opening.messages,
      { role: "assistant", content: assistantBlocks(openingEvents) },
      { role: "user", content: "EARLY user with trailing system" },
      { role: "system", content: "UserPromptSubmit hook additional context: early-system" },
    ],
  }
  const earlyResponse = await callFetch(early, {}, controller.signal)
  controller.abort()
  await readSSE(earlyResponse)
  await new Promise(resolve => setTimeout(resolve, 500))
  delete process.env.FAKE_AGY_SET_MODEL_DELAY

  const after = {
    ...early,
    messages: [
      ...early.messages,
      { role: "user", content: "NEXT user after cancel" },
      { role: "system", content: "UserPromptSubmit hook additional context: next-system" },
    ],
  }
  const afterEvents = (await readSSE(await callFetch(after))).events
  const deliveredPrompt = lastOf("user")
  check("early cancel preserves both cancelled and next user/system messages",
    stopOf(afterEvents) === "end_turn" && deliveredPrompt.convId === convId &&
    deliveredPrompt.text.includes("EARLY user with trailing system") &&
    deliveredPrompt.text.includes("early-system") &&
    deliveredPrompt.text.includes("NEXT user after cancel") &&
    deliveredPrompt.text.includes("next-system"), deliveredPrompt.text)

  const beforeErrorInits = inits().length
  const errBody = {
    ...opening,
    messages: [
      ...after.messages,
      { role: "assistant", content: assistantBlocks(afterEvents) },
      { role: "user", content: "AGENTERROR with trailing system" },
      { role: "system", content: "UserPromptSubmit hook additional context: retry-system" },
    ],
  }
  const errEvents = (await readSSE(await callFetch(errBody))).events
  check("upstream error on trailing-system turn emits error frame", errEvents.some(event => event.event === "error"))
  await readSSE(await callFetch(errBody))
  check("retry after upstream error reuses session and preserves trailing-system turn",
    inits().length === beforeErrorInits && lastOf("user").convId === convId &&
    lastOf("user").text.includes("AGENTERROR with trailing system") &&
    lastOf("user").text.includes("retry-system"))
}

{
  const first = {
    model,
    tools: [echoTool],
    messages: [
      { role: "user", content: "TOOL trailing system notices" },
      { role: "system", content: "# Environment\n - Primary working directory: /remote-wsl/project" },
    ],
  }
  const events = (await readSSE(await callFetch(first))).events
  const convId = inits().at(-1).convId
  const before = inits().length

  const second = continuation(first, events, "real output")
  second.messages.at(-1).content.push({
    type: "text",
    text: "<system-reminder>Note: /remote-wsl/project/file.js changed on disk</system-reminder>",
  })
  second.messages.push({
    role: "system",
    content: [
      { type: "text", text: "SessionStart:startup hook success: Success" },
      { type: "text", text: "tool.call hook additional context: lowercase-hook-context" },
      { type: "text", text: "PostToolUse:Bash hook additional context: hook-head\n\n# Environment update\n - Primary working directory: /remote-wsl/project/subdir" },
      { type: "text", text: "The user hasn't heard from you in a while." },
      { type: "text", text: "You are Codex, a coding agent based on GPT-5." },
    ],
  })
  const response = await callFetch(second)
  const final = (await readSSE(response)).events
  const delivered = logs().find(event => event.type === "mcpResult" && event.convId === convId)
  const mcpText = delivered?.result?.content?.map(part => part.text).join("\n") || ""
  check("system notices and mid-turn environment update continue the live tool turn",
    response.status === 200 && stopOf(final) === "end_turn" && inits().length === before, `got ${response.status}`)
  check("system notices and hook contexts reach MCP while empty hook success is excluded",
    mcpText.startsWith("real output") &&
    mcpText.includes("changed on disk") &&
    mcpText.includes("lowercase-hook-context") &&
    mcpText.includes("PostToolUse:Bash hook additional context: hook-head") &&
    mcpText.includes("# Environment update") &&
    mcpText.includes("hasn't heard from you") &&
    !mcpText.includes("hook success: Success"), mcpText)
  check("#980 a turned-away line in a system notice beside a tool result is reworded",
    !mcpText.includes("You are Codex, a coding agent based on GPT-5") &&
    mcpText.includes("You are Codex, a coding agent built on GPT-5."), mcpText)
}

{
  const prefillOnly = await callFetch({ model, messages: [{ role: "assistant", content: "prefill" }] })
  const prefillTail = await callFetch({ model, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "prefill" }] })
  const loneSystem = await callFetch({ model, messages: [{ role: "system", content: "system without user or history" }] })
  const nonTextSystem = await callFetch({
    model,
    messages: [
      { role: "user", content: "hi" },
      { role: "system", content: [{ type: "audio_chunk", data: "AAAA" }] },
    ],
  })
  const nonTextPayload = await nonTextSystem.json()
  check("an assistant prefill tail is served; an assistant-only request and a lone system stay 400",
    prefillOnly.status === 400 && prefillTail.status === 200 && loneSystem.status === 400,
    `${prefillOnly.status},${prefillTail.status},${loneSystem.status}`)
  check("unsupported system content block error names the block type",
    nonTextSystem.status === 400 && nonTextPayload.error?.message?.includes('"audio_chunk"'),
    nonTextPayload.error?.message)
}

{
  // Claude Code Skill tool appends SKILL.md as a user text block beside tool_result.
  const skillTool = {
    name: "Skill",
    description: "Invoke a skill",
    input_schema: { type: "object", properties: { skill: { type: "string" } } },
  }
  const first = { model, messages: [{ role: "user", content: "SKILLCALL load archive skill" }], tools: [skillTool] }
  const events = (await readSSE(await callFetch(first))).events
  const convId = inits().at(-1).convId
  const before = inits().length
  const skillBody = [
    "Base directory for this skill: /root/.claude/skills/hengjian-chat-archive",
    "",
    "# Archive Skill",
    "Docs may quote `<system-reminder>` or `The user sent a new message while you were working:` literally.",
  ].join("\n")
  const second = continuation(first, events, "Launching skill: hengjian-chat-archive")
  second.messages.at(-1).content.push({ type: "text", text: skillBody })
  const response = await callFetch(second)
  const final = (await readSSE(response)).events
  const delivered = logs().filter(event => event.type === "mcpResult" && event.convId === convId).at(-1)
  const parts = delivered?.result?.content?.map(part => part.text) || []
  check("Claude Code Skill companion block continues the live turn",
    response.status === 200 && stopOf(final) === "end_turn" && inits().length === before, `got ${response.status}`)
  check("Skill companion body reaches MCP verbatim alongside Launching skill",
    parts[0] === "Launching skill: hengjian-chat-archive" && parts[1] === skillBody, JSON.stringify(parts))
  const third = nextTurn(second, final, "MEMORY after skill")
  const thirdRes = await callFetch(third)
  const thirdEvents = (await readSSE(thirdRes)).events
  check("turn after Skill companion reuses the same live session",
    thirdRes.status === 200 && stopOf(thirdEvents) === "end_turn" && inits().length === before && lastOf("user").convId === convId)
}

{
  // MCP prompt Skill without Base directory header + protocol notice beside tool_result.
  const skillTool = { name: "Skill", description: "Skill", input_schema: { type: "object" } }
  const first = { model, messages: [{ role: "user", content: "SKILLCALL mcp prompt skill" }], tools: [skillTool] }
  const events = (await readSSE(await callFetch(first))).events
  const convId = inits().at(-1).convId
  const before = inits().length
  const second = continuation(first, events, "Launching skill: mcp-review")
  second.messages.at(-1).content.push(
    { type: "text", text: "# MCP Skill Prompt\nReview every changed file carefully." },
    { type: "text", text: "<system-reminder>Allowed tools updated</system-reminder>" },
  )
  const response = await callFetch(second)
  const final = (await readSSE(response)).events
  const delivered = logs().filter(event => event.type === "mcpResult" && event.convId === convId).at(-1)
  const mcpText = delivered?.result?.content?.map(part => part.text).join("\n") || ""
  check("prompt-only Skill companion and system-reminder continue the live turn",
    response.status === 200 && stopOf(final) === "end_turn" && inits().length === before &&
    mcpText.includes("# MCP Skill Prompt") && mcpText.includes("Allowed tools updated"), mcpText)
}

{
  // Claude Code image dimension note, ToolSearch tool_reference + Tool loaded., teammate-message, and /loop fold.
  const first = { model, messages: [{ role: "user", content: "TOOL image dimension companion" }], tools: [echoTool] }
  const events = (await readSSE(await callFetch(first))).events
  const convId = inits().at(-1).convId
  const before = inits().length
  const second = continuation(first, events, [
    { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoAAAANAAAA" } },
  ])
  second.messages.at(-1).content.push(
    { type: "text", text: "[Image: original 3423x1834, displayed at 2000x1072. Multiply coordinates by 1.71 to map to original image.]" },
    { type: "text", text: "<teammate-message teammate_id=\"worker-1\">check complete</teammate-message>" },
    { type: "text", text: "[2 prior /loop wakeups found nothing actionable; loop is healthy.]" },
  )
  const response = await callFetch(second)
  const final = (await readSSE(response)).events
  const delivered = logs().filter(event => event.type === "mcpResult" && event.convId === convId).at(-1)
  const content = delivered?.result?.content || []
  const steer = lastOf("user")
  // agy offloads an MCP image to a file its model can't open (distinceeeee
  // on X): the call gets the text, and the image goes in the next prompt
  // of the same session, as an ACP image.
  check("a tool result's image goes to agy as a prompt image in the same session, not over MCP",
    response.status === 200 && stopOf(final) === "end_turn" && inits().length === before &&
    !content.some(part => part.type === "image") &&
    content.some(part => part.text === IMAGE_FOLLOWS) &&
    steer.convId === convId &&
    steer.content.some(part => part.type === "image" && part.data === "iVBORw0KGgoAAAANAAAA") &&
    steer.text.includes("Multiply coordinates by 1.71") &&
    steer.text.includes("worker-1"), JSON.stringify({ content, steer: steer.content }))

  // OpenCode's read tool: the image sits inside the tool_result, beside its text.
  const readFirst = { model, messages: [{ role: "user", content: "TOOL opencode read image" }], tools: [echoTool] }
  const readEvents = (await readSSE(await callFetch(readFirst))).events
  const readConv = inits().at(-1).convId
  const readBefore = inits().length
  const readSecond = continuation(readFirst, readEvents, [
    { type: "text", text: "Image read successfully" },
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "/9j/4AAQSkZJRgABcmVhZGltYWdl" } },
  ])
  const readResponse = await callFetch(readSecond)
  const readFinal = (await readSSE(readResponse)).events
  const readDelivered = logs().filter(event => event.type === "mcpResult" && event.convId === readConv).at(-1)?.result?.content || []
  const readSteer = lastOf("user")
  check("an image inside a tool_result goes to agy as a prompt image, its text over MCP",
    readResponse.status === 200 && stopOf(readFinal) === "end_turn" && inits().length === readBefore &&
    JSON.stringify(readDelivered) === JSON.stringify([{ type: "text", text: "Image read successfully" }, { type: "text", text: IMAGE_FOLLOWS }]) &&
    readSteer.convId === readConv && readSteer.images === 1 &&
    readSteer.content.some(part => part.type === "image" && part.data === "/9j/4AAQSkZJRgABcmVhZGltYWdl" && part.mimeType === "image/jpeg") &&
    !readSteer.text.includes("Image read successfully"), JSON.stringify({ readDelivered, steer: readSteer.content }))

  // Claude Code's Read of a PDF: the tool_result holds the file as a base64
  // document. agy can't take it, so the model is told so and the turn goes on.
  const pdfReadFirst = { model, messages: [{ role: "user", content: "TOOL claude code read pdf" }], tools: [echoTool] }
  const pdfReadEvents = (await readSSE(await callFetch(pdfReadFirst))).events
  const pdfReadConv = inits().at(-1).convId
  const pdfReadBefore = inits().length
  const pdfReadResponse = await callFetch(continuation(pdfReadFirst, pdfReadEvents, [
    { type: "document", title: "paper.pdf", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQK" } },
  ]))
  const pdfReadFinal = (await readSSE(pdfReadResponse)).events
  const pdfReadDelivered = JSON.stringify(logs().filter(event => event.type === "mcpResult" && event.convId === pdfReadConv).at(-1)?.result?.content || [])
  check("a PDF inside a tool_result reaches agy as a note to read it another way, and the turn goes on",
    pdfReadResponse.status === 200 && stopOf(pdfReadFinal) === "end_turn" && inits().length === pdfReadBefore &&
    pdfReadDelivered.includes("paper.pdf") && pdfReadDelivered.includes("a PDF that could not be attached") &&
    !pdfReadDelivered.includes("JVBERi0xLjQK"), pdfReadDelivered)

  const searchTool = { name: "ToolSearch", description: "Search deferred tools", input_schema: { type: "object" } }
  const searchFirst = { model, messages: [{ role: "user", content: "TOOLSEARCHCALL load WebFetch" }], tools: [searchTool] }
  const searchEvents = (await readSSE(await callFetch(searchFirst))).events
  const searchConv = inits().at(-1).convId
  const beforeSearch = inits().length
  const searchSecond = continuation(searchFirst, searchEvents, [
    { type: "tool_reference", tool_name: "WebFetch" },
  ])
  searchSecond.messages.at(-1).content.push({ type: "text", text: "Tool loaded." })
  const searchRes = await callFetch(searchSecond)
  const searchFinal = (await readSSE(searchRes)).events
  const searchDelivered = logs().filter(event => event.type === "mcpResult" && event.convId === searchConv).at(-1)
  const searchText = searchDelivered?.result?.content?.map(part => part.text).join("\n") || ""
  check("ToolSearch tool_reference and Tool loaded. companion continue live turn",
    searchRes.status === 200 && stopOf(searchFinal) === "end_turn" && inits().length === beforeSearch &&
    searchText.includes("Loaded tool: WebFetch") && searchText.includes("Tool loaded."), searchText)
  const afterSearch = nextTurn(searchSecond, searchFinal, "MEMORY after tool search")
  const afterSearchRes = await callFetch(afterSearch)
  await readSSE(afterSearchRes)
  check("turn after ToolSearch tool_reference reuses the live session",
    afterSearchRes.status === 200 && inits().length === beforeSearch)
}

{
  // #942: a tool ToolSearch loads mid-turn is unknown to agy for the rest of
  // that prompt. plugins#1371 (_paper_hands on X): the bridge ends that step
  // and goes on in a new session/prompt of the same session, which starts
  // after agy has listed the grown catalog; no new session, no replay.
  const searchTool = { name: "ToolSearch", description: "Search deferred tools", input_schema: { type: "object" } }
  const loadedTool = { name: "loaded_tool", description: "Loaded by ToolSearch", input_schema: { type: "object", properties: { text: { type: "string" } } } }
  const ask = "TOOLSEARCHGROW load a deferred tool"
  const first = { model, messages: [{ role: "user", content: ask }], tools: [searchTool] }
  const events = (await readSSE(await callFetch(first))).events
  const old = inits().at(-1)
  const before = inits().length
  const opened = lastOf("user")
  const second = continuation(first, events, [{ type: "tool_reference", tool_name: "loaded_tool" }])
  second.tools = [searchTool, loadedTool]
  const secondRes = await callFetch(second)
  const secondEvents = (await readSSE(secondRes)).events
  const next = lastOf("user")
  check("a tool loaded mid-turn keeps the session and starts its next prompt",
    secondRes.status === 200 && inits().length === before && next.convId === old.convId && opened.convId === old.convId &&
    next.prompt === opened.prompt + 1,
    `got ${secondRes.status} inits ${inits().length - before} prompt ${next.prompt}`)
  check("the next prompt names the loaded tool and replays nothing",
    next.text.includes("can be called now: loaded_tool") && !next.text.includes("<conversation_history>") &&
    !next.text.includes(ask), next.text)
  check("the ToolSearch result reached agy in the first prompt",
    mcpResultText(old.convId).includes("Loaded tool: loaded_tool"))
  check("agy listed the grown catalog before the next prompt",
    ((events) => {
      const listed = events.findIndex(event => event.type === "toolsList" && event.convId === old.convId && event.tools.includes("loaded_tool"))
      return listed >= 0 && listed < events.findIndex(event => event.type === "user" && event.convId === old.convId && event.prompt === next.prompt)
    })(logs()))
  check("no call to the loaded tool reaches agy's validator in the old prompt",
    !logs().some(event => event.type === "unknownTool"))
  const calls = toolCalls(secondEvents)
  check("a call to the loaded tool reaches the client",
    stopOf(secondEvents) === "tool_use" && calls.length === 1 && calls[0].name === "loaded_tool", JSON.stringify(calls))
  const third = continuation(second, secondEvents, "loaded-tool-result")
  const thirdRes = await callFetch(third)
  const final = (await readSSE(thirdRes)).events
  const delivered = logs().filter(event => event.type === "mcpResult" && event.convId === old.convId).at(-1)
  check("the loaded tool's result continues the same session",
    thirdRes.status === 200 && stopOf(final) === "end_turn" && inits().length === before &&
    lastOf("user").convId === old.convId && delivered?.name === "loaded_tool" &&
    delivered?.result?.content?.[0]?.text === "loaded-tool-result")
  const after = nextTurn(third, final, "MEMORY after the loaded tool")
  const afterRes = await callFetch(after)
  await readSSE(afterRes)
  check("the next user turn stays in the same session",
    afterRes.status === 200 && inits().length === before && lastOf("user").convId === old.convId)
}

{
  // Pressing Esc during a client tool run appends [Request interrupted by user] + the new user prompt.
  const first = { model, messages: [{ role: "user", content: "ESCCALL interrupted by user" }], tools: [echoTool] }
  const events = (await readSSE(await callFetch(first))).events
  const old = inits().at(-1)
  const initsBefore = inits().length
  const second = continuation(first, events, "partial tool output")
  second.messages.at(-1).content.push(
    { type: "text", text: "[Request interrupted by user]\n" },
    { type: "text", text: "New instruction after Esc" },
  )
  const response = await callFetch(second)
  const final = (await readSSE(response)).events
  const replay = lastOf("user")
  check("a user-interrupted tool turn keeps the live agy session: no session/new, the steer is the next prompt",
    response.status === 200 && stopOf(final) === "end_turn" && replay.convId === old.convId &&
    inits().length === initsBefore && replay.text.includes("New instruction after Esc") &&
    !replay.text.includes("partial tool output") && fs.existsSync(old.cwd),
    `got ${response.status} ${JSON.stringify({ replay: replay.convId, old: old.convId, n: inits().length, before: initsBefore })} ${replay.text}`)
  check("steering commits the real MCP tool output before session/cancel instead of cancelling MCP execution",
    mcpResultText(old.convId).includes("partial tool output") &&
    !mcpResultText(old.convId).includes("Tool execution was canceled") &&
    !logs().some(event => event.type === "mcpCanceled" && event.convId === old.convId),
    mcpResultText(old.convId))
  const third = nextTurn(second, final, "MEMORY after interrupted tool turn")
  const thirdRes = await callFetch(third)
  await readSSE(thirdRes)
  check("turn after a user-interrupted tool turn reuses the same session",
    thirdRes.status === 200 && lastOf("user").convId === replay.convId)

  // Steering after the first call of a sequential multi-tool prompt commits call #1 and cancels before call #2 runs.
  const multiFirst = { model, messages: [{ role: "user", content: "TWOSTEP steer after first call" }], tools: [echoTool] }
  const multiEvents = (await readSSE(await callFetch(multiFirst))).events
  const multiConv = inits().at(-1).convId
  const multiBefore = inits().length
  const multiSecond = continuation(multiFirst, multiEvents, "first-steered-output")
  multiSecond.messages.at(-1).content.push(
    { type: "text", text: "[Request interrupted by user]\n" },
    { type: "text", text: "Skip second call and reply immediately" },
  )
  const multiRes = await callFetch(multiSecond)
  const multiFinal = (await readSSE(multiRes)).events
  const multiPending = logs().filter(event => event.type === "mcpPending" && event.convId === multiConv)
  check("steering a sequential multi-tool turn commits the first MCP result and cancels before the second MCP call",
    multiRes.status === 200 && stopOf(multiFinal) === "end_turn" &&
    lastOf("user").convId === multiConv && inits().length === multiBefore &&
    mcpResultText(multiConv).includes("first-steered-output") &&
    !logs().some(event => event.type === "mcpCanceled" && event.convId === multiConv) &&
    multiPending.length === 1,
    JSON.stringify({ status: multiRes.status, pending: multiPending.length, mcp: mcpResultText(multiConv) }))
}

{
  // /v1/messages/count_tokens returns fast token estimate without spawning agy.
  const before = logs().length
  const countRes = await loader.fetch("agy://local/v1/messages/count_tokens?beta=true", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      system: "Be concise.",
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "Hello token counter 中文" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoAAAAN" + "A".repeat(3984) } },
        ],
      }],
    }),
  })
  const countData = await countRes.json()
  check("count_tokens returns JSON input_tokens without spawning agy",
    countRes.status === 200 && countData.input_tokens >= 1600 && logs().length === before,
    JSON.stringify(countData))
}

{
  // Tool schema sanitization, stream: false JSON response, promptCapabilities.image, text/PDF documents, and clean refusal.
  process.env.FAKE_AGY_PROMPT_IMAGE = "1"
  const trickyTool = {
    name: "tricky_schema",
    description: "Schema sanitizer check",
    input_schema: {
      type: "object",
      properties: {
        union_arr: { type: ["object", "array"], items: { type: "string" } },
        stale_items: { type: ["string", "number"], items: { type: "string" }, properties: { bad: { type: "string" } } },
        num_enum: { type: "integer", enum: [0, 1, 2] },
        input_images: {
          type: "array",
          anyOf: [
            { type: "array", items: { type: "string" } },
            { type: "null" },
          ],
        },
        bare_list: { type: "array" },
      },
      required: ["union_arr", "missing_field"],
    },
  }
  const refUnionTool = {
    name: "ref_union_schema",
    description: "Discriminated union + $ref check",
    input_schema: {
      type: "object",
      $defs: {
        Coords: {
          type: "object",
          additionalProperties: false,
          properties: { x: { type: "number" }, y: { type: "number" } },
          required: ["x", "y"],
        },
      },
      oneOf: [
        {
          type: "object",
          additionalProperties: false,
          properties: { method: { const: "click" }, params: { $ref: "#/$defs/Coords" } },
          required: ["method", "params"],
        },
        {
          type: "object",
          additionalProperties: false,
          properties: { method: { const: "screenshot" } },
          required: ["method"],
        },
      ],
    },
  }
  const syncRes = await callFetch({
    model,
    stream: false,
    tools: [trickyTool, refUnionTool, { name: "ToolSearch" }],
    messages: [{
      role: "user",
      content: [
        { type: "document", title: "spec.txt", source: { type: "text", media_type: "text/plain", data: "DOC_MARKER_42" } },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
        { type: "text", text: "inspect multimodal turn" },
      ],
    }],
  })
  const syncMsg = await syncRes.json()
  const initTools = inits().at(-1)?.tools ?? []
  const initTool = initTools[0]
  const initRefUnion = initTools[1]
  const initToolSearch = initTools[2]
  const lastUser = lastOf("user")
  check("stream: false returns aggregated JSON message with image and text document",
    syncRes.status === 200 && syncMsg.type === "message" && lastUser.images === 1 && lastUser.text.includes("DOC_MARKER_42"),
    JSON.stringify(syncMsg))
  check("sanitizeInputSchema normalizes union types, stale array/object fields, non-string enums, and dangling required",
    initTool?.inputSchema?.properties?.union_arr?.type === "array" &&
    initTool?.inputSchema?.properties?.stale_items?.items === undefined &&
    initTool?.inputSchema?.properties?.stale_items?.properties === undefined &&
    initTool?.inputSchema?.properties?.num_enum?.enum === undefined &&
    /Allowed values: 0, 1, 2/.test(initTool?.inputSchema?.properties?.num_enum?.description || "") &&
    JSON.stringify(initTool?.inputSchema?.required) === JSON.stringify(["union_arr"]),
    JSON.stringify(initTool?.inputSchema))

  const filledImages = initTool?.inputSchema?.properties?.input_images
  const filledBare = initTool?.inputSchema?.properties?.bare_list
  const bareDepth = (() => {
    let depth = 0
    let node = filledBare?.items
    while (node?.anyOf) {
      const arrayBranch = node.anyOf.find(branch => branch && branch.type === "array")
      if (!arrayBranch) break
      depth++
      node = arrayBranch.items
    }
    return depth
  })()
  check("request-path array items fills production input_images and a bare array",
    filledImages?.items?.type === "string" &&
    Array.isArray(filledImages?.anyOf) &&
    filledImages.anyOf.some(branch => branch && branch.type === "null") &&
    (filledBare?.description || "").includes("array items were untyped") &&
    !/gemini/i.test(JSON.stringify(initTool?.inputSchema || {})),
    JSON.stringify({ input_images: filledImages, bare_list: filledBare }))
  check("request-path permissive items have a fixed depth of 8",
    bareDepth === 8,
    String(bareDepth))
  check("request-path expandToolSchema resolves $defs/$ref, lifts root oneOf object unions, preserves boolean additionalProperties, and leaves schema-less ToolSearch with no declared properties",
    initRefUnion?.inputSchema?.$defs === undefined &&
    initRefUnion?.inputSchema?.oneOf === undefined &&
    initRefUnion?.inputSchema?.additionalProperties === false &&
    JSON.stringify(initRefUnion?.inputSchema?.properties?.method?.enum) === JSON.stringify(["click", "screenshot"]) &&
    JSON.stringify(initRefUnion?.inputSchema?.properties?.params?.required) === JSON.stringify(["x", "y"]) &&
    JSON.stringify(initToolSearch?.inputSchema) === JSON.stringify({ type: "object", properties: {}, additionalProperties: true }) &&
    !/gemini/i.test(JSON.stringify(initRefUnion?.inputSchema || {})),
    JSON.stringify({ refUnion: initRefUnion?.inputSchema, toolSearch: initToolSearch?.inputSchema }))

  const pdfRes = await callFetch({
    model,
    messages: [{
      role: "user",
      content: [{ type: "document", source: { type: "base64", media_type: "application/zip", data: "UEsDBA==" } }],
    }],
  })
  const pdfError = await pdfRes.json()
  check("a binary document other than a PDF returns HTTP 400 that says what to do",
    pdfRes.status === 400 && /application\/zip file attached as a document is not supported/.test(pdfError.error?.message) &&
    /Paste the document's text/.test(pdfError.error?.message), JSON.stringify(pdfError))

  // A client's URL document (daoche_wuzui on X) and a base64 text file go
  // to agy as text, instead of turning the request away.
  const urlDocRes = await callFetch({
    model,
    stream: false,
    messages: [{
      role: "user",
      content: [
        { type: "document", title: "spec", source: { type: "url", url: "https://example.com/spec.pdf" } },
        { type: "document", title: "notes.txt", source: { type: "base64", media_type: "text/plain", data: Buffer.from("NOTES_MARKER_77").toString("base64") } },
        { type: "text", text: "summarise the URL document" },
      ],
    }],
  })
  const urlDocBody = await urlDocRes.text()
  const urlDocUser = lastOf("user")
  check("a URL document goes as its URL, and a base64 text document as its text",
    urlDocRes.status === 200 && urlDocUser.text.includes("https://example.com/spec.pdf") &&
    urlDocUser.text.includes("not attached") && urlDocUser.text.includes("NOTES_MARKER_77"),
    JSON.stringify({ status: urlDocRes.status, body: urlDocBody, text: urlDocUser?.text }))

  const refusalRes = await callFetch({ model, stream: false, messages: [{ role: "user", content: "REFUSAL_CLEAN" }] })
  const refusalMsg = await refusalRes.json()
  check("clean ACP refusal stopReason maps to Anthropic refusal without killing session",
    refusalRes.status === 200 && refusalMsg.stop_reason === "refusal", JSON.stringify(refusalMsg))
  delete process.env.FAKE_AGY_PROMPT_IMAGE
}

{
  // Magpie privacy-masking placeholder notice beside live tool_result + session history continuity.
  const magpieNotice = "Values written like {{NAME_ab12cd34}} are placeholders for real values. Use them exactly as written, in replies and in tool calls alike: they are filled in with the real values before anything runs. Don't ask to verify them, and don't replace them with examples."
  const first = {
    model,
    tools: [echoTool],
    messages: [{ role: "user", content: `TOOL masked {{TERM_vgth3dgg}}\n\n${magpieNotice}` }],
  }
  const events = (await readSSE(await callFetch(first))).events
  const convId = inits().at(-1).convId
  const before = inits().length
  const second = {
    ...first,
    // Magpie moves its placeholder notice to the latest user message on Turn 2.
    messages: [
      { role: "user", content: "TOOL masked {{TERM_vgth3dgg}}" },
      { role: "assistant", content: assistantBlocks(events) },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: toolCall(events).id, content: "SECRET={{SECRET_yv2yqxeq}}" },
          { type: "text", text: magpieNotice },
        ],
      },
    ],
  }
  const secondRes = await callFetch(second)
  const secondFinal = (await readSSE(secondRes)).events
  check("Magpie privacy-masking placeholder notice beside tool_result continues the live session",
    secondRes.status === 200 && stopOf(secondFinal) === "end_turn" && inits().length === before,
    `status=${secondRes.status}, inits=${inits().length - before}`)
  const third = {
    ...second,
    messages: [
      { role: "user", content: "TOOL masked {{TERM_vgth3dgg}}" },
      { role: "assistant", content: assistantBlocks(events) },
      { role: "user", content: [{ type: "tool_result", tool_use_id: toolCall(events).id, content: "SECRET={{SECRET_yv2yqxeq}}" }] },
      { role: "assistant", content: assistantBlocks(secondFinal) },
      { role: "user", content: `MEMORY after masked turn\n\n${magpieNotice}` },
    ],
  }
  const thirdRes = await callFetch(third)
  const thirdEvents = (await readSSE(thirdRes)).events
  check("moving Magpie placeholder notice to later user turns preserves convKey and live session",
    thirdRes.status === 200 && stopOf(thirdEvents) === "end_turn" && inits().length === before && lastOf("user").convId === convId)
}

{
  // Claude Code mid-turn queued_command + tool_addition + bounded <system-reminder id="..."> + post-failure unwedge.
  const first = { model, messages: [{ role: "user", content: "ESCCALL queued command mid-turn" }], tools: [echoTool] }
  const events = (await readSSE(await callFetch(first))).events
  const old = inits().at(-1)
  const initsBefore = inits().length
  const second = continuation(first, events, "file-output")
  second.messages.at(-1).content.push(
    { type: "text", text: "<ide_opened_file>/project/a.ts</ide_opened_file>" },
    { type: "text", text: '<system-reminder id="rem123">\nBounded reminder\n</system-reminder id="rem123">' },
    {
      type: "text",
      text: "The user sent a new message while you were working:\nRemove invalid freejev accounts now\n\nThis is how Claude Code surfaces messages the user sends mid-turn — within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.",
    },
  )
  second.messages.push({
    role: "system",
    content: [{ type: "tool_addition", tool: { type: "tool_definition", definition: { name: "Extra" } } }],
  })
  const secondRes = await callFetch(second)
  const secondFinal = (await readSSE(secondRes)).events
  const steeredUser = lastOf("user")
  check("Claude Code mid-turn queued_command and tool_addition steer the same session with a clean user prompt",
    secondRes.status === 200 && stopOf(secondFinal) === "end_turn" && steeredUser.convId === old.convId && inits().length === initsBefore &&
    steeredUser.text.includes("Remove invalid freejev accounts now") &&
    !steeredUser.text.includes("This is how Claude Code surfaces"),
    JSON.stringify(steeredUser))

  // Standalone follow-up user message after a failed/aborted tool turn unwedges the conversation.
  const wFirst = { model, messages: [{ role: "user", content: "ESCCALL wedged follow-up" }], tools: [echoTool] }
  const wEvents = (await readSSE(await callFetch(wFirst))).events
  const wOld = inits().at(-1)
  const wBefore = inits().length
  const wedged = continuation(wFirst, wEvents, "tool-output-before-abort")
  wedged.messages.push({ role: "user", content: "Standalone follow-up user instruction" })
  const wRes = await callFetch(wedged)
  const wFinal = (await readSSE(wRes)).events
  check("standalone follow-up user message after aborted tool turn steers the same session instead of wedging with 400",
    wRes.status === 200 && stopOf(wFinal) === "end_turn" && lastOf("user").convId === wOld.convId && inits().length === wBefore &&
    lastOf("user").text.includes("Standalone follow-up user instruction"),
    `status=${wRes.status}`)
}

{
  // Full Claude Code hook lifecycle: PreToolUse normalized input + additionalContext,
  // PostToolUse blocking error, TaskCreated/Stop/PermissionDenied meta-feedback,
  // rejected tool + merged user follow-up, prompt-hook json_schema, model aliases, and server_tool_use history.
  const hFirst = { model, messages: [{ role: "user", content: "TOOL hook suite" }], tools: [echoTool] }
  const hEvents = (await readSSE(await callFetch(hFirst))).events
  const hConv = inits().at(-1).convId
  const beforeHookInits = inits().length
  const hSecond = continuation(hFirst, hEvents, "rtk-rewritten-output")
  // Simulate Claude Code normalizing assistant tool_use.input (e.g. adding default flags) while keeping toolu_ ID.
  hSecond.messages[1].content.find(block => block.type === "tool_use").input = { text: "probe", normalized_default: false }
  // Pre-result system message + PostToolUse blocking error + TaskCreated hook feedback + PermissionDenied retry hint + channel tag.
  hSecond.messages.splice(2, 0, {
    role: "system",
    content: [{ type: "text", text: "PreToolUse:echo hook additional context: PRE_HOOK_MARKER" }],
  })
  hSecond.messages.at(-1).content.push(
    { type: "text", text: '<system-reminder>\nPostToolUse:echo hook blocking error from command: "lint.sh": POST_BLOCK_MARKER\n</system-reminder>' },
    { type: "text", text: "TaskCreated hook feedback:\nTASK_FEEDBACK_MARKER" },
    { type: "text", text: "The PermissionDenied hook indicated you may retry this tool call." },
    { type: "text", text: '<channel source="mcp-webhook">CHANNEL_EVENT_MARKER</channel>' },
  )
  const hRes = await callFetch(hSecond)
  const hFinal = (await readSSE(hRes)).events
  const hDelivered = logs().filter(event => event.type === "mcpResult" && event.convId === hConv).at(-1)
  const hMcpText = hDelivered?.result?.content?.map(part => part.text).join("\n") || ""
  check("Claude Code PreToolUse/PostToolUse/TaskCreated/PermissionDenied hooks and normalized tool_use.input keep live session",
    hRes.status === 200 && stopOf(hFinal) === "end_turn" && inits().length === beforeHookInits &&
    hMcpText.includes("PRE_HOOK_MARKER") &&
    hMcpText.includes("POST_BLOCK_MARKER") &&
    hMcpText.includes("TASK_FEEDBACK_MARKER") &&
    hMcpText.includes("PermissionDenied hook indicated you may retry") &&
    hMcpText.includes("CHANNEL_EVENT_MARKER"),
    hMcpText)
  const hThird = nextTurn(hSecond, hFinal, "MEMORY after normalized tool_use input")
  const hThirdRes = await callFetch(hThird)
  await readSSE(hThirdRes)
  check("turn after client-normalized tool_use.input reuses the same live session",
    hThirdRes.status === 200 && inits().length === beforeHookInits && lastOf("user").convId === hConv)

  // Some harnesses (including Claude Science) put a new user instruction in
  // the same message as a live tool_result, before or after the result block.
  for (const placement of ["before", "after"]) {
    const mixedFirst = {
      model,
      messages: [{ role: "user", content: `ESCCALL mixed tool text ${placement}` }],
      tools: [echoTool],
    }
    const mixedEvents = (await readSSE(await callFetch(mixedFirst))).events
    const oldSession = inits().at(-1).convId
    const mixedBefore = inits().length
    const mixedSecond = continuation(mixedFirst, mixedEvents, "MIXED_RESULT")
    const resultBlock = mixedSecond.messages.at(-1).content[0]
    const newInstruction = { type: "text", text: `MIXED_USER_INSTRUCTION_${placement}` }
    mixedSecond.messages.at(-1).content = placement === "before"
      ? [newInstruction, resultBlock] : [resultBlock, newInstruction]
    const mixedResponse = await callFetch(mixedSecond)
    const mixedFinal = mixedResponse.status === 200 ? (await readSSE(mixedResponse)).events : []
    if (mixedResponse.status !== 200) await mixedResponse.text()
    const replay = lastOf("user")
    check(`ordinary user text ${placement} tool_result steers the live session as a user instruction`,
      mixedResponse.status === 200 && stopOf(mixedFinal) === "end_turn" &&
      replay.convId === oldSession && inits().length === mixedBefore &&
      replay.text.includes(newInstruction.text) && !replay.text.includes("MIXED_RESULT") &&
      mcpResultText(oldSession).includes("MIXED_RESULT"),
      `status=${mixedResponse.status} ${replay.convId === oldSession} ${inits().length === mixedBefore} ${JSON.stringify(replay.text)} ${JSON.stringify(mcpResultText(oldSession))}`)
  }

  // Text plus an image before a live tool_result must also replay (not 400).
  {
    const imgFirst = { model, messages: [{ role: "user", content: "ESCCALL mixed image before result" }], tools: [echoTool] }
    const imgEvents = (await readSSE(await callFetch(imgFirst))).events
    const imgOld = inits().at(-1).convId
    const imgBefore = inits().length
    const imgSecond = continuation(imgFirst, imgEvents, "MIXED_IMAGE_RESULT")
    const resultBlock = imgSecond.messages.at(-1).content[0]
    imgSecond.messages.at(-1).content = [
      { type: "text", text: "look at this" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoAAAANcmVwbGF5aW1hZ2U=" } },
      resultBlock,
    ]
    const imgRes = await callFetch(imgSecond)
    const imgFinal = imgRes.status === 200 ? (await readSSE(imgRes)).events : []
    if (imgRes.status !== 200) await imgRes.text()
    const imgReplay = lastOf("user")
    check("text plus an image before a live tool_result steers the live session as a user prompt",
      imgRes.status === 200 && stopOf(imgFinal) === "end_turn" &&
      imgReplay.convId === imgOld && inits().length === imgBefore &&
      imgReplay.text.includes("look at this") &&
      !imgReplay.text.includes("MIXED_IMAGE_RESULT") && mcpResultText(imgOld).includes("MIXED_IMAGE_RESULT") &&
      imgReplay.content.some(part => part.type === "image" && part.data === "iVBORw0KGgoAAAANcmVwbGF5aW1hZ2U="),
      `status=${imgRes.status}`)
  }

  // An image with no text before a live tool_result must also set userSteered.
  {
    const imgFirst = { model, messages: [{ role: "user", content: "ESCCALL image only before result" }], tools: [echoTool] }
    const imgEvents = (await readSSE(await callFetch(imgFirst))).events
    const imgOld = inits().at(-1).convId
    const imgBefore = inits().length
    const imgSecond = continuation(imgFirst, imgEvents, "ONLY_IMAGE_RESULT")
    const resultBlock = imgSecond.messages.at(-1).content[0]
    imgSecond.messages.at(-1).content = [
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoAAAANb25seWltYWdl" } },
      resultBlock,
    ]
    const imgRes = await callFetch(imgSecond)
    const imgFinal = imgRes.status === 200 ? (await readSSE(imgRes)).events : []
    if (imgRes.status !== 200) await imgRes.text()
    const imgReplay = lastOf("user")
    check("an image alone before a live tool_result steers the live session as a user prompt",
      imgRes.status === 200 && stopOf(imgFinal) === "end_turn" &&
      imgReplay.convId === imgOld && inits().length === imgBefore &&
      !imgReplay.text.includes("ONLY_IMAGE_RESULT") && mcpResultText(imgOld).includes("ONLY_IMAGE_RESULT") &&
      imgReplay.content.some(part => part.type === "image" && part.data === "iVBORw0KGgoAAAANb25seWltYWdl"),
      `status=${imgRes.status}`)
  }

  // User rejects tool call in TUI and enters a new prompt merged into the same user message by Claude Code aLe().
  const rFirst = { model, messages: [{ role: "user", content: "ESCCALL user rejected tool" }], tools: [echoTool] }
  const rEvents = (await readSSE(await callFetch(rFirst))).events
  const rOld = inits().at(-1)
  const rBefore = inits().length
  const rSecond = continuation(
    rFirst,
    rEvents,
    "The user doesn't want to proceed with this tool use. The tool use was rejected. STOP what you are doing and wait for the user to tell you how to proceed.",
    { isError: true },
  )
  rSecond.messages.at(-1).content.push({ type: "text", text: "Write to /tmp/safe instead" })
  const rRes = await callFetch(rSecond)
  const rFinal = (await readSSE(rRes)).events
  check("rejected tool_result merged with follow-up user prompt steers the same session without 400",
    rRes.status === 200 && stopOf(rFinal) === "end_turn" && lastOf("user").convId === rOld.convId && inits().length === rBefore &&
    lastOf("user").text.includes("Write to /tmp/safe instead"),
    `status=${rRes.status}`)

  // type:"prompt" hook request with claude-haiku small-fast model alias + output_config.format json_schema,
  // plus historical server_tool_use/web_search_tool_result and search_result blocks.
  const promptHookRes = await callFetch({
    model: "agy-cli/claude-haiku-4-5-20251001",
    stream: false,
    output_config: {
      format: {
        type: "json_schema",
        schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      },
    },
    messages: [
      { role: "user", content: "Prior turn before /model switch" },
      {
        role: "assistant",
        content: [
          { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "agy" } },
          { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: [{ type: "web_search_result", url: "https://example.com" }] },
          { type: "text", text: "Prior answer" },
        ],
      },
      {
        role: "user",
        content: [
          { type: "search_result", title: "Policy Doc", source: "kb://policy", content: [{ type: "text", text: "RAG_POLICY_MARKER" }] },
          { type: "text", text: "Evaluate hook safety" },
        ],
      },
    ],
  })
  const promptHookMsg = await promptHookRes.json()
  const promptHookUser = lastOf("user")
  check("prompt-hook json_schema, small-fast model alias, server_tool_use history, and search_result succeed without 400",
    promptHookRes.status === 200 && promptHookMsg.type === "message" &&
    promptHookUser.model === "gemini-test-low" &&
    promptHookUser.text.includes("Structured output requirement") &&
    promptHookUser.text.includes('"required":["ok"]') &&
    promptHookUser.text.includes("RAG_POLICY_MARKER") &&
    promptHookUser.text.includes("[server tool call web_search"),
    JSON.stringify({ status: promptHookRes.status, user: promptHookUser }))
}

// Integration regressions for review findings: exercise the real fetch/MCP path.
{
  for (const [field, effortBody] of [
    ['reasoning_effort', { reasoning_effort: 'low' }],
    ['reasoningEffort', { reasoningEffort: 'low' }],
    ['reasoning.effort', { reasoning: { effort: 'low' } }],
    ['thinkingLevel', { generationConfig: { thinkingConfig: { thinkingLevel: 'low' } } }],
  ]) {
    check(`${field} selects effort without an Anthropic thinking block`,
      await launchedModel({ model, ...effortBody, messages: [{ role: 'user', content: `MODEL generic effort ${field}` }] }) === 'gemini-test-low')
  }
}

{
  for (const companion of ['ARGUMENTS: please run the tests', 'Tool loaded.', '[Image: unrelated screenshot]']) {
    const first = { model, messages: [{ role: 'user', content: `TOOL mismatched companion ${companion}` }], tools: [echoTool] }
    const events = (await readSSE(await callFetch(first))).events
    const second = continuation(first, events, 'ordinary echo output')
    second.messages.at(-1).content.push({ type: 'text', text: companion })
    const response = await callFetch(second)
    check(`unmatched companion is not injected into another tool: ${companion}`, response.status === 400, `got ${response.status}`)
    if (response.status === 400) {
      await response.text()
      await drive(first, events, 'cleanup unmatched companion')
    } else await readSSE(response)
  }
}

{
  const skillTool = { name: 'Skill', description: 'Skill', input_schema: { type: 'object' } }
  const first = { model, messages: [{ role: 'user', content: 'SKILLCALL ordinary user steering regression' }], tools: [skillTool] }
  const events = (await readSSE(await callFetch(first))).events
  const oldSession = inits().at(-1).convId
  const skillBefore = inits().length
  const second = continuation(first, events, 'Launching skill: archive')
  second.messages.at(-1).content.push({ type: 'text', text: 'Stop this task and explain something else' })
  const response = await callFetch(second)
  if (response.status === 200) {
    const final = (await readSSE(response)).events
    const replay = lastOf('user')
    const skillResult = logs().filter(event => event.type === 'mcpResult' && event.convId === oldSession).at(-1)
    const skillOutput = skillResult?.result?.content?.map(part => part.text || '').join('') || ''
    check('plain user instructions beside Skill results steer separately from the MCP result',
      replay.convId === oldSession && inits().length === skillBefore &&
      replay.text.includes('Stop this task and explain something else') &&
      !skillOutput.includes('Stop this task and explain something else'))
    if (stopOf(final) === 'tool_use') await drive(second, final, 'finish replayed skill')
  } else {
    check('plain user instructions beside Skill results steer separately from the MCP result', false, `got ${response.status}`)
    await response.text()
    await drive(first, events, 'cleanup ordinary Skill text')
  }
}

{
  for (const suffix of ['', '\n\nPlease address this message and continue with your tasks.', '\n\nIMPORTANT: After completing your current task, you MUST address the user\'s message above. Do not ignore it.']) {
    const first = { model, messages: [{ role: 'user', content: `ESCCALL queued envelope ${suffix.length}` }], tools: [echoTool] }
    const events = (await readSSE(await callFetch(first))).events
    const oldId = inits().at(-1).convId
    const queuedBefore = inits().length
    const second = continuation(first, events, 'queued tool output')
    second.messages.at(-1).content.push({ type: 'text', text: 'The user sent a new message while you were working:\nQUEUED_STEERING_MARKER' + suffix })
    const response = await callFetch(second)
    check(`queued prompt suffix ${suffix.length} is accepted beside a tool result`, response.status === 200, `got ${response.status}`)
    if (response.status === 200) {
      await readSSE(response)
      check(`queued prompt suffix ${suffix.length} steers the live session as user context`, lastOf('user').convId === oldId && inits().length === queuedBefore && lastOf('user').text.includes('QUEUED_STEERING_MARKER'))
    } else {
      await response.text()
      await drive(first, events, 'cleanup queued envelope')
    }
  }
}

{
  const first = { model, messages: [{ role: 'user', content: 'ESCCALL replay tool image regression' }], tools: [echoTool] }
  const events = (await readSSE(await callFetch(first))).events
  const second = continuation(first, events, [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANcmVwbGF5aW1hZ2U=' } }])
  second.messages.at(-1).content.push({ type: 'text', text: 'The user sent a new message while you were working:\nInspect that returned image' })
  const response = await callFetch(second)
  if (response.status === 200) await readSSE(response)
  else await response.text()
  check('fresh replay retains image bytes inside a tool_result', response.status === 200 && lastOf('user').content.some(part => part.type === 'image' && part.data === 'iVBORw0KGgoAAAANcmVwbGF5aW1hZ2U='))
  if (response.status !== 200) await drive(first, events, 'cleanup replay image')
}

{
  // A live owner must keep exclusive access, even if its lock is over five seconds old.
  for (const age of [0, 10_000]) {
    const snapshot = fs.readFileSync(bridgeStateFile, 'utf8')
    fs.writeFileSync(bridgeStateFile + '.lock', JSON.stringify({ pid: process.pid }))
    const when = new Date(Date.now() - age)
    fs.utimesSync(bridgeStateFile + '.lock', when, when)
    try {
      await readSSE(await callFetch({ model, messages: [{ role: 'user', content: `MEMORY state lock regression ${age}` }] }))
      check(`state writer leaves another live owner's lock intact at age ${age}`, fs.existsSync(bridgeStateFile + '.lock'))
      check(`state writer never saves without acquiring the lock at age ${age}`, fs.readFileSync(bridgeStateFile, 'utf8') === snapshot)
    } finally {
      fs.rmSync(bridgeStateFile + '.lock', { force: true })
    }
  }
}

// Stale-turn regressions use the same ACP/MCP fake and public fetch path above.
{
  const events = []
  const replies = []
  const { Socket } = await import("node:net")
  const end = Socket.prototype.end
  Socket.prototype.end = function (data, ...args) {
    if (String(data).includes("was superseded")) replies.push(JSON.parse(String(data)))
    return end.call(this, data, ...args)
  }
  const write = process.stderr.write
  process.stderr.write = function (chunk, ...args) {
    if (String(chunk).startsWith("[agy-bridge] ")) events.push(JSON.parse(String(chunk).slice(13)))
    return write.call(this, chunk, ...args)
  }
  try {
    const first = { model, metadata: { user_id: "lineage-sibling" }, system: "lineage system",
      messages: [{ role: "user", content: "main before recap" }], tools: [echoTool] }
    const base = (await readSSE(await callFetch(first))).events
    const recap = nextTurn(first, base, "PARALLEL recap branch")
    const orphan = (await readSSE(await callFetch(recap))).events
    const old = inits().at(-1)
    for (let attempt = 0; attempt < 20 && logs().filter(event => event.type === "mcpPending" && event.convId === old.convId).length < 2; attempt++) await new Promise(resolve => setTimeout(resolve, 5))
    await new Promise(resolve => setTimeout(resolve, 20))
    check("lineage fixture leaves concurrent orphan calls pending", toolCalls(orphan).length >= 1 && logs().filter(event => event.type === "mcpPending" && event.convId === old.convId).length === 2)
    const before = inits().length
    const response = await callFetch(nextTurn(first, base, "continue main without recap"))
    const final = response.status === 200 ? (await readSSE(response)).events : []
    if (response.status !== 200) await response.text()
    check("lineage sibling prompt supersedes orphan instead of returning 503", response.status === 200 && stopOf(final) === "end_turn", `got ${response.status}`)
    check("lineage replacement replays only the client's branch", inits().length === before + 1 && lastOf("user").convId !== old.convId && lastOf("user").text.includes("continue main without recap") && !lastOf("user").text.includes("PARALLEL recap branch"))
    const forks = events.filter(event => event.action === "superseded" && event.reason === "lineage_fork")
    check("lineage supersession emits one content-free event", forks.length === 1 && !!forks[0].superseded_turn_id && forks[0].layout === "hoisted" && !JSON.stringify(forks).includes("recap branch"))
    check("lineage supersession stops the old process and forgets its parked session", !fs.existsSync(old.cwd) && !fs.readFileSync(bridgeStateFile, "utf8").includes(old.convId))
    check("all orphan MCP sockets receive an explicit superseded error", replies.length === 2 && replies.every(reply => reply.result?.isError === true))
    // Keep the original call alive long enough to clean up on the negative run.
    if (response.status !== 200) await drive(recap, orphan, "cleanup orphan")
  } finally { process.stderr.write = write; Socket.prototype.end = end }
}

{
  const hook = "Opening hook context. ".repeat(1600)
  const inline = { model, metadata: { user_id: "layout-flip" }, system: "base system",
    messages: [{ role: "system", content: [{ type: "text", text: hook }] },
      { role: "user", content: "TOOL layout continuation" }], tools: [echoTool], stream: false }
  // Non-streaming fallback hoists exactly the same context with a different separator.
  const hoisted = { ...inline, system: "base system\n" + hook, messages: inline.messages.slice(1) }
  const before = inits().length
  const response = await callFetch(hoisted)
  const message = await response.json()
  const owner = inits().at(-1).convId
  check("layout fixture returns non-streaming tool_use", response.status === 200 && message.stop_reason === "tool_use")
  const followup = { ...inline, stream: true, messages: [...inline.messages,
    { role: "assistant", content: message.content }, { role: "user", content: message.content
      .filter(block => block.type === "tool_use").map(block => ({ type: "tool_result", tool_use_id: block.id, content: "layout result" })) }] }
  const result = await callFetch(followup)
  const final = result.status === 200 ? (await readSSE(result)).events : []
  if (result.status !== 200) await result.text()
  check("inline and hoisted layouts continue the same tool turn", result.status === 200 && stopOf(final) === "end_turn" && inits().length === before + 1 && lastOf("user").convId === owner)
  check("layout flip performs only the original full prompt", logs().filter(event => event.type === "user" && event.convId === owner).length === 1)
}

{
  const orphan = { type: "tool_use", id: "toolu_lost_after_restart", name: "echo", input: { text: "old" } }
  const body = { model, metadata: { user_id: "esc-orphan" }, messages: [
    { role: "user", content: "a previous task" },
    { role: "assistant", content: [orphan] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: orphan.id, content: "orphan result preserved" },
      { type: "text", text: "[Request interrupted by user]" }, { type: "text", text: "continue now" }] },
  ], tools: [echoTool] }
  const response = await callFetch(body)
  const final = response.status === 200 ? (await readSSE(response)).events : []
  if (response.status !== 200) await response.text()
  check("Esc plus an orphan result replays as a fresh prompt instead of 409", response.status === 200 && stopOf(final) === "end_turn")
  check("Esc replay preserves the orphan result and the new instruction", lastOf("user").text.includes("orphan result preserved") && lastOf("user").text.includes("continue now"))
}

{
  const body = { model, metadata: { user_id: "unknown-tool-result" }, messages: [
    { role: "user", content: "incomplete history" },
    { role: "assistant", content: "there was no tool call" },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_never_issued", content: "unknown result" }] },
  ] }
  const before = inits().length
  const responses = await Promise.all([callFetch(body), callFetch(body)])
  const payloads = await Promise.all(responses.map(response => response.text()))
  check("permanent orphan conflicts are 400 with x-should-retry false", responses.every(response => response.status === 400 && response.headers.get("x-should-retry") === "false"))
  check("permanent conflict retries return the same structured error", payloads[0] === payloads[1] && JSON.parse(payloads[0]).error?.code === "tool_history_incomplete")
  check("permanent conflicts never start an agy process", inits().length === before)
}

{
  const body = { model, metadata: { user_id: "pending-lineage-conflict" },
    messages: [{ role: "user", content: "TOOL pending ownership" }], tools: [echoTool] }
  const pending = (await readSSE(await callFetch(body))).events
  const before = inits().length
  const partial = continuation(body, pending, "known result")
  partial.messages.at(-1).content.push({ type: "tool_result", tool_use_id: "toolu_partial_unknown", content: "unknown" })
  const retryable = await callFetch(partial)
  check("partial matches retain upstream 409 without a no-retry header", retryable.status === 409 && retryable.headers.get("x-should-retry") === null)
  await retryable.text()
  const conflict = nextTurn(body, pending, "no result for this pending call")
  const response = await callFetch(conflict)
  const error = await response.json()
  check("a request carrying the pending call without its result is terminal", response.status === 400 && response.headers.get("x-should-retry") === "false" && error.error?.code === "tool_state_conflict")
  const done = await drive(body, pending, "real result after conflict")
  check("terminal lineage conflicts leave the original tool turn usable", inits().length === before && stopOf(done.events) === "end_turn")
}

{
  // A whole tool round of the client's own that no live call waits for, while
  // the conversation's turn waits on a call: the client has moved past that
  // call (X: tmr11235's 409), so its round is replayed, not refused.
  const body = { model, metadata: { user_id: "unmatched-round" },
    messages: [{ role: "user", content: "TOOL pending ownership" }], tools: [echoTool] }
  await readSSE(await callFetch(body))
  const before = inits().length
  const unmatched = { ...body, messages: [...body.messages,
    { role: "assistant", content: [{ type: "text", text: "a different recorded response" },
      { type: "tool_use", id: "toolu_unmatched_lineage", name: "echo", input: { text: "different" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_unmatched_lineage", content: "unmatched" }] },
  ] }
  const live = await callFetch(unmatched)
  const events = live.status === 200 ? (await readSSE(live)).events : []
  check("unmatched results replay the request's own round instead of 409", live.status === 200 && stopOf(events) &&
    inits().length === before + 1, `got ${live.status} ${stopOf(events)} ${inits().length - before}`)
}

{
  // #1208: the client answered the pending call, then wrote a notice of its own
  // and a new prompt, so the result is in history, not the trailing.
  const body = { model, metadata: { user_id: "buried-result" },
    messages: [{ role: "user", content: "TOOL buried result" }], tools: [echoTool] }
  const pending = (await readSSE(await callFetch(body))).events
  const answered = continuation(body, pending, "buried result text")
  const buried = { ...answered, messages: [...answered.messages,
    { role: "assistant", content: "This turn did not complete. Some actions may already have run; verify their effects before resending." },
    { role: "user", content: "continue after the notice" }] }
  const response = await callFetch(buried)
  const final = response.status === 200 ? (await readSSE(response)).events : []
  if (response.status !== 200) console.error("buried result:", response.status, await response.text())
  check("a result buried under a client notice continues instead of tool_state_conflict", response.status === 200 && final.length > 0)
  check("the replay carries the buried result and the new prompt", lastOf("user").text.includes("buried result text") && lastOf("user").text.includes("continue after the notice"))
  // The replayed opening still says TOOL, so the fake asks for a tool again.
  const done = await drive(buried, final)
  check("the conversation after a buried result runs to its end", stopOf(done.events) === "end_turn")
}

{
  // The existing LONGTOOL fake repeats identical calls until told to stop.
  // Speed up its MCP deadline, keeping the production default repeat cap of 8.
  process.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "25"
  const body = { model, metadata: { user_id: "bounded-self-poll" },
    messages: [{ role: "user", content: "LONGTOOL orphan poll regression" }], tools: [echoTool] }
  const pending = (await readSSE(await callFetch(body))).events
  const old = inits().at(-1)
  for (let attempt = 0; attempt < 100 && fs.existsSync(old.cwd); attempt++) await new Promise(resolve => setTimeout(resolve, 10))
  delete process.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS
  const replies = logs().filter(event => event.type === "mcpResult" && event.convId === old.convId)
  const notes = replies.filter(event => /still running/.test(event.result?.content?.[0]?.text || ""))
  check("self polling stops after the default eight still-running replies", notes.length === 8 && !fs.existsSync(old.cwd), `${notes.length} replies`)
  // A real tool's late result can still be replayed after the bounded wait.
  const late = continuation(body, pending, "actual long tool result")
  late.messages.at(-1).content.push({ type: "text", text: "[Request interrupted by user]" })
  const response = await callFetch(late)
  const final = response.status === 200 ? (await readSSE(response)).events : []
  if (response.status !== 200) await response.text()
  check("late real results survive bounded self-poll reclamation", response.status === 200 && lastOf("user").text.includes("actual long tool result"))
  if (stopOf(final) === "tool_use") await drive(late, final, "cleanup late replay")
}

{
  // Advance only the bridge's wall clock; ACP/MCP still uses the upstream fake.
  // Keep its tool deadline above 20 minutes so this exercises the self-poll
  // idle limit, not the independent tool-result timeout.
  const savedToolTimeout = process.env.AGY_BRIDGE_TOOL_TIMEOUT_MS
  process.env.AGY_BRIDGE_TOOL_TIMEOUT_MS = String(30 * 60 * 1000)
  process.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "100"
  const { default: idleDefault } = await import("../index.mjs?self-poll-idle")
  process.env.AGY_BRIDGE_TOOL_TIMEOUT_MS = savedToolTimeout
  const idleLoader = await (await idleDefault.server({}, {})).auth.loader(async () => ({ key: "agy" }))
  const events = []
  const write = process.stderr.write
  const now = Date.now
  process.stderr.write = function (chunk, ...args) {
    if (String(chunk).startsWith("[agy-bridge] ")) events.push(JSON.parse(String(chunk).slice(13)))
    return write.call(this, chunk, ...args)
  }
  try {
    const response = await idleLoader.fetch("agy://local/messages", { method: "POST", body: JSON.stringify({
      model, metadata: { user_id: "self-poll-idle-deadline" }, tools: [echoTool],
      messages: [{ role: "user", content: "LONGTOOL idle deadline" }],
    }) })
    const pending = (await readSSE(response)).events
    const old = inits().at(-1)
    Date.now = () => now() + 20 * 60 * 1000 + 1
    for (let attempt = 0; attempt < 100 && fs.existsSync(old.cwd); attempt++) await new Promise(resolve => setTimeout(resolve, 10))
    const cap = events.find(event => event.reason === "self_poll_cap")
    check("twenty minutes of client inactivity beats the self-poll count cap", toolCalls(pending).length === 1 && cap?.self_poll_repeats === 1 && cap.client_idle_ms >= 20 * 60 * 1000 && !fs.existsSync(old.cwd))
    check("agy traffic does not reset the client inactivity clock", cap?.client_idle_ms >= 20 * 60 * 1000)
  } finally {
    Date.now = now
    process.stderr.write = write
    delete process.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS
  }
}

{
  // AGY_BRIDGE_MINIMAL_AGENT=1 once dropped agy's own prompt components; agy's default agent has no such switch.
  check("no warning while AGY_BRIDGE_MINIMAL_AGENT is off", minimalWarnings.length === 0, minimalWarnings.join(""))
  const before = inits().length
  process.env.AGY_BRIDGE_MINIMAL_AGENT = "1"
  try {
    // two sessions: the warning is still printed once (limengy88811922 on X)
    for (const n of [1, 2]) {
      const response = await callFetch({ model, messages: [{ role: "user", content: `minimal agent opt-in ${n} ` + Date.now() }] })
      await readSSE(response)
    }
  } finally {
    delete process.env.AGY_BRIDGE_MINIMAL_AGENT
  }
  const opened = inits().slice(before).filter(event => event.args.includes("--ide-mcp-port"))
  check("AGY_BRIDGE_MINIMAL_AGENT=1 still runs agy's default agent", opened.length >= 2 && opened.every(event => !event.args.includes("--agent") && !event.agentDefinitions), JSON.stringify(opened.map(event => event.args)))
  check("AGY_BRIDGE_MINIMAL_AGENT=1 says once, for two sessions, that it has no effect", minimalWarnings.length === 1 && /no longer has an effect/.test(minimalWarnings[0]),
    `${opened.length} sessions; ${minimalWarnings.join("")}`)
}

{
  // the bridge's sessions; the bare `agy acp` model probe only lists models
  const sessions = inits().filter(event => event.args.includes("--ide-mcp-port"))
  const without = sessions.filter(event => !event.args.includes("--include-default-customizations=false"))
  check("an agy whose acp --help lists it starts without the machine's own customizations (#1166)", sessions.length > 0 && without.length === 0, JSON.stringify(without.map(event => event.args)))
  const talkative = sessions.filter(event => !event.args.includes("--disable-telemetry"))
  check("an agy whose acp --help lists it starts with telemetry off (#896)", sessions.length > 0 && talkative.length === 0, JSON.stringify(talkative.map(event => event.args)))
}
check("all ACP children disable auto update when the user set nothing", inits().length > 0 && inits().every(event => event.update === "true"))
check("child launches never mutate the parent's update setting", process.env.AGY_CLI_DISABLE_AUTO_UPDATE === undefined)
if (originalAutoUpdate === undefined) delete process.env.AGY_CLI_DISABLE_AUTO_UPDATE
else process.env.AGY_CLI_DISABLE_AUTO_UPDATE = originalAutoUpdate

try { fs.rmSync(here, { recursive: true, force: true }) } catch {}
try { fs.rmSync(stateDir, { recursive: true, force: true }) } catch {}
try { fs.rmSync(project, { recursive: true, force: true }) } catch {}

console.log(failures === 0 ? `\nALL OK (${checks} checks)` : `\n${failures} FAILURES (${checks} checks)`)
process.exit(failures === 0 ? 0 : 1)
