// Standalone diagnostic. Never send a prompt, export credentials or install a CLI.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { inAccount, newProfile } from "../lib/accounts.mjs"
import {
  activeSessions, OpencodeAcpSession, reapAllSessionsSync, stopAllWorkers, workerPool,
} from "../lib/acp-session.mjs"
import { BRIDGE_INFO } from "../lib/bridge-info.mjs"
import { getHttpMcpStats } from "../lib/mcp-http.mjs"
import { findOpencodeCli, probeAuth, removeDirSafe, removeDirSyncSafe } from "../lib/opencode-cli.mjs"
import { ledgerPathOf } from "../lib/session-ledger.mjs"
import { measureStages } from "../lib/timing.mjs"

const flags = new Set(process.argv.slice(2))
const usage = "Usage: node scripts/doctor.mjs [--json] [--auth | --timings]"
if ((flags.has("--timings") && flags.has("--auth"))
  || [...flags].some(flag => !["--json", "--auth", "--timings", "--help"].includes(flag))) {
  console.error(usage)
  process.exit(2)
}
if (flags.has("--help")) {
  console.log(usage + "\n--auth also checks the default OpenCode login with auth list.\n--timings only summarizes timing logs from stdin.")
  process.exit(0)
}
if (flags.has("--timings")) {
  // Read local timing records without invoking the CLI.
  if (process.stdin.isTTY) {
    console.error("Pipe OPENCODE_ACP_TIMINGS=1 log lines to stdin.")
    process.exit(2)
  }
  const { summarizeTimings } = await import("./timings.mjs")
  const summary = await summarizeTimings(process.stdin)
  if (flags.has("--json")) {
    console.log(JSON.stringify(summary))
  } else {
    console.log("Sampled", summary.sampled, "of", summary.observed, "timing records")
    console.log("Session reuse", summary.reusePercent == null ? "unknown" : summary.reusePercent + "%")
    console.log("Time to first event in ms")
    console.table(summary.timeToFirstEventMs)
    if (summary.sampled) console.table(summary.stagesMs)
  }
} else {
  await diagnose()
}

// This script runs in its own process. Keep launch essentials, but never
// inherit provider keys, user configuration or tracing in the test worker.
function isolate(root) {
  const keep = new Set([
    "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "LANG", "LC_ALL",
    "OPENCODE_ACP_MCP_TRANSPORT", "OPENCODE_ACP_INIT_TIMEOUT_MS",
  ])
  for (const key of Object.keys(process.env)) {
    if (!keep.has(key.toUpperCase())) delete process.env[key]
  }
  Object.assign(process.env, {
    HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root,
    APPDATA: path.join(root, "roaming"), LOCALAPPDATA: path.join(root, "local"),
    XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data"),
    XDG_STATE_HOME: path.join(root, "state"), XDG_CACHE_HOME: path.join(root, "cache"),
    OPENCODE_ACP_STATE_DIR: path.join(root, "bridge"),
    OPENCODE_ACP_ACCOUNTS_DIR: path.join(root, "accounts"),
    OPENCODE_ACP_HISTORY_TTL_MS: "0", OPENCODE_ACP_STANDBY: "0", OPENCODE_ACP_NO_SYSTEM_PROXY: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  })
}

// Check access to the existing state directory or its closest parent without
// creating any files in the user's profile. A real write can still fail.
function stateAccessible() {
  let dir = path.dirname(ledgerPathOf())
  try {
    while (!fs.existsSync(dir)) {
      const parent = path.dirname(dir)
      if (parent === dir) return false
      dir = parent
    }
    fs.accessSync(dir, fs.constants.W_OK)
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

async function diagnose() {
  const result = {
    status: "failed", version: BRIDGE_INFO.version, cliVersion: null,
    auth: "skipped", transport: null, sharedWorker: false, toolsListed: 0, sessions: [],
    stateAccessible: stateAccessible(), warnings: [],
  }
  let root
  let stage = "find_cli"
  const sessions = []
  process.once("exit", () => {
    reapAllSessionsSync()
    if (root) removeDirSyncSafe(root)
  })
  process.once("SIGINT", () => process.exit(130))
  process.once("SIGTERM", () => process.exit(143))

  try {
    const cli = findOpencodeCli()
    if (!cli) throw new Error()
    const cliPath = path.resolve(cli)
    if (flags.has("--auth")) {
      stage = "auth"
      const auth = await probeAuth(cliPath, { standalone: true })
      result.auth = auth.error ? "unknown" : auth.signedIn ? "signed_in" : "signed_out"
    }
    stage = "workspace"
    root = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-google-ai-plan-doctor-"))
    isolate(root)
    const { id, dir } = newProfile()
    await inAccount({ profileId: id, dir }, async () => {
      for (let i = 0; i < 2; i++) {
        stage = "worker"
        const timer = measureStages()
        const session = new OpencodeAcpSession({
          cliPath, convKey: "doctor-" + i,
          tools: [{ name: "Check", description: "Diagnostic only", inputSchema: { type: "object", properties: {} } }],
        })
        sessions.push(session)
        await session.start({ mark(name) {
          timer.mark(name)
          stage = { worker: "initialize", initialize: "mcp", mcp: "session", session: "verify" }[name]
        } })
        result.sessions.push(timer.finish())
        const init = await session.worker.ensureReady()
        const version = init?.agentInfo?.version ?? init?.serverInfo?.version
        if (typeof version === "string" && /^v?\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) result.cliVersion = version
        result.transport = session.mcpTransport
      }
      const [first, second] = sessions
      result.sharedWorker = first.worker === second.worker && workerPool.size === 1 && first.worker.isAlive()
      result.toolsListed = sessions.filter(s => (s.httpMcpRoute ?? s.controlHost)?.toolsListed).length
      if (!result.sharedWorker || first.sessionId === second.sessionId || first.mcpTransport !== second.mcpTransport) throw new Error()
      if (result.transport === "http" && getHttpMcpStats().routes !== 2) throw new Error()
      stage = "tools_list"
      if (result.toolsListed !== 2) throw new Error()
      result.status = "ok"
    })
  } catch {
    // The CLI may include account identities or tokens in arbitrary errors.
    result.failedAt = stage
  } finally {
    const stopped = await Promise.allSettled(sessions.map(session => session.stop()))
    await stopAllWorkers()
    await removeDirSafe(root)
    const http = getHttpMcpStats()
    result.cleanedUp = stopped.every(s => s.status === "fulfilled")
      && !activeSessions.size && !workerPool.size && !http.routes && !http.listening
      && (!root || !fs.existsSync(root))
    if (!result.cleanedUp) {
      result.status = "failed"
      result.failedAt ??= "cleanup"
    } else {
      root = null
    }
  }

  if (!result.stateAccessible) result.warnings.push("Check write access to the bridge state directory.")
  if (result.auth === "signed_out") result.warnings.push("No default Google AI plan login was found.")
  if (result.auth === "unknown") result.warnings.push("OpenCode could not report the default login.")
  if (result.cliVersion) {
    const [major, minor, patch] = result.cliVersion.replace(/^v/, "").split(".").map(Number)
    if (major < 2 || (major === 2 && (minor < 6 || (minor === 6 && patch < 5)))) {
      result.warnings.push("Gemini Helium requires OpenCode 2.6.5 or newer.")
    }
  }
  if (result.failedAt === "find_cli") result.warnings.push("Install OpenCode or set OPENCODE_ACP_BIN to its executable.")
  if (result.failedAt === "tools_list") result.warnings.push("Try OPENCODE_ACP_MCP_TRANSPORT=stdio and check local MCP connectivity.")

  if (flags.has("--json")) {
    console.log(JSON.stringify(result))
  } else {
    console.log("Google AI Plan bridge", result.version, "—", result.status)
    console.log("OpenCode", result.cliVersion ?? "unknown", "· default login", result.auth)
    console.log("MCP", result.transport ?? "unknown", "· tools/list observed", result.toolsListed + "/2")
    console.log("Shared worker", result.sharedWorker, "· cleanup", result.cleanedUp)
    for (const [i, ms] of result.sessions.entries()) console.log("Session", i + 1, ms.total, "ms")
    if (result.failedAt) console.log("Failed at", result.failedAt)
    for (const warning of result.warnings) console.log(warning)
  }
  if (result.status !== "ok") process.exitCode = 1
}
