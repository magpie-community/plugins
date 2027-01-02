import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { Readable } from "node:stream"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { BRIDGE_INFO } from "../lib/bridge-info.mjs"
import { TIMING_PREFIX } from "../lib/timing.mjs"
import { summarizeTimings } from "../scripts/timings.mjs"
import { MOCK_ACP_PATH, readJsonl, ROOT_DIR, withTempDir } from "./helpers/test-utils.mjs"

const run = promisify(execFile)
const doctor = path.join(ROOT_DIR, "scripts", "doctor.mjs")

test("timing summary counts only session starts for reuse and drops untrusted log fields", () => {
  const line = (kind, total) => "unrelated secret " + TIMING_PREFIX + " " + JSON.stringify({
    kind, ms: { total, queue: 5, private_label: 1234, account: "sensitive", mcp: -2 },
  })
  const input = [line("spawn", 100), line("reuse", 30), line("reuse", 50), line("tool", 20),
    line("private", 15), line("tool", -1), TIMING_PREFIX + " INVALID", "other log entry"].join("\r\n")
  const output = execFileSync(process.execPath, [doctor, "--timings", "--json"], {
    encoding: "utf8", input, windowsHide: true, timeout: 10_000,
    env: { ...process.env, OPENCODE_ACP_BIN: MOCK_ACP_PATH },
  })
  assert.doesNotMatch(output, /secret|private|sensitive|invalid/i)
  assert.deepEqual(JSON.parse(output), {
    observed: 4, sampled: 4, reusePercent: 66.7,
    timeToFirstEventMs: {
      spawn: { count: 1, p50: 100, p95: 100 },
      reuse: { count: 2, p50: 30, p95: 50 },
      tool: { count: 1, p50: 20, p95: 20 },
    },
    stagesMs: { queue: { count: 4, p50: 5, p95: 5 } },
  })
})

test("timing summaries use a bounded recent sample, including empty and tool-only logs", async () => {
  const empty = await summarizeTimings(Readable.from([]))
  assert.equal(empty.sampled, 0)
  assert.equal(empty.reusePercent, null)
  const input = Array.from({ length: 1100 }, (_, total) => TIMING_PREFIX + " " + JSON.stringify({ kind: "tool", ms: { total } }) + "\n")
  const summary = await summarizeTimings(Readable.from(input))
  assert.equal(summary.observed, 1100)
  assert.equal(summary.sampled, 1024)
  assert.equal(summary.reusePercent, null)
  assert.deepEqual(summary.timeToFirstEventMs.tool, { count: 1024, p50: 587, p95: 1048 })
})

async function check({ args = [], mock = {}, transport = "auto", exit = 0 } = {}) {
  return withTempDir("acp-doctor-test-", async dir => {
    const log = path.join(dir, "mock.jsonl")
    const shim = path.join(dir, "mock.mjs")
    // The isolated ACP process must not inherit the caller's keys or config.
    // Provision fake credentials only in its newly created temporary profile.
    fs.writeFileSync(shim, `
      import fs from "node:fs"
      import path from "node:path"
      const env = process.env
      Object.assign(env, ${JSON.stringify({ MOCK_ACP_LOG: log, MOCK_ACP_HTTP_MCP: "1", ...mock })})
      fs.appendFileSync(env.MOCK_ACP_LOG, JSON.stringify({ event: "command", args: process.argv.slice(2) }) + "\\n")
      if (process.argv[2] === "acp") {
        if (env.GEMINI_API_KEY || env.OPENCODE_CONFIG || !env.HOME?.includes("magpie-google-ai-plan-doctor-")) {
          throw new Error("Unexpected sensitive environment")
        }
        const store = path.join(env.XDG_DATA_HOME, "opencode")
        fs.mkdirSync(store, { recursive: true })
        fs.writeFileSync(path.join(store, "mock-auth.json"), JSON.stringify([{ id: "private_id" }]))
        process.stderr.write("secret-token test-user@example.com")
      }
      await import(${JSON.stringify(pathToFileURL(MOCK_ACP_PATH).href)})
    `)
    const { stdout, stderr, code } = await run(process.execPath, [doctor, "--json", ...args], {
      windowsHide: true, timeout: 20_000,
      env: {
        ...process.env, OPENCODE_ACP_BIN: shim, OPENCODE_ACP_MCP_TRANSPORT: transport,
        OPENCODE_ACP_INIT_TIMEOUT_MS: "5000", OPENCODE_CONFIG: "private_config",
        GEMINI_API_KEY: "secret-token", XDG_DATA_HOME: path.join(dir, "default"),
        OPENCODE_ACP_ACCOUNTS_DIR: path.join(dir, "original"), OPENCODE_ACP_STATE_DIR: path.join(dir, "state"),
        TEMP: dir, TMP: dir, TMPDIR: dir,
      },
    }).catch(err => err)
    assert.equal(code ?? 0, exit, stdout + stderr)
    assert.equal(stderr, "")
    assert.doesNotMatch(stdout, /secret-token|private_|test-user|@|mock\.mjs|mock-refresh|acp-doctor-test-/)
    const result = JSON.parse(stdout)
    const events = readJsonl(log)
    assert.equal(result.cleanedUp, true)
    assert.equal(result.version, BRIDGE_INFO.version)
    assert.equal(result.status, exit === 0 ? "ok" : "failed")
    assert.equal(events.some(e => e.event === "session_prompt"), false)
    assert.deepEqual(events.filter(e => e.event === "command").map(e => e.args),
      args.includes("--auth") ? [["auth", "list", "--format", "json", "--standalone"], ["acp"]] : [["acp"]])
    assert.deepEqual(fs.readdirSync(dir).sort(), ["mock.jsonl", "mock.mjs"])
    return { result, events }
  })
}

test("doctor verifies two isolated MCP handshakes with no auth or prompt and cleans up", { timeout: 30_000 }, async () => {
  const { result, events } = await check()
  assert.equal(result.auth, "skipped")
  assert.equal(result.cliVersion, "2.5.1")
  assert.equal(result.stateAccessible, true)
  assert.ok(result.warnings.some(w => w.includes("2.6.5")))
  assert.equal(result.transport, "http")
  assert.equal(result.sharedWorker, true)
  assert.equal(result.toolsListed, 2)
  assert.equal(result.sessions.length, 2)
  for (const timing of result.sessions) {
    assert.deepEqual(Object.keys(timing), ["worker", "initialize", "mcp", "session", "total"])
    assert.ok(Object.values(timing).every(ms => Number.isFinite(ms) && ms >= 0))
  }
  assert.equal(events.filter(e => e.event === "session_new").length, 2)
  assert.equal(events.filter(e => e.event === "session_delete").length, 2)
})

test("doctor checks default login only on request and supports stdio", { timeout: 30_000 }, async () => {
  const { result } = await check({ args: ["--auth"], transport: "stdio" })
  assert.equal(result.auth, "signed_in")
  assert.equal(result.transport, "stdio")
  assert.equal(result.toolsListed, 2)
})

test("doctor redacts CLI failures, distinguishes auth errors, and removes failed workspaces", { timeout: 30_000 }, async () => {
  const { result } = await check({
    args: ["--auth"], mock: { MOCK_ACP_AUTH_STDERR_FAIL: "1", MOCK_ACP_CATALOG_FAIL: "1" }, exit: 1,
  })
  assert.equal(result.auth, "unknown")
  assert.equal(result.failedAt, "initialize")
})

test("doctor detects a CLI that opens sessions but ignores MCP", { timeout: 30_000 }, async () => {
  const { result } = await check({ mock: { MOCK_ACP_SKIP_MCP: "1" }, exit: 1 })
  assert.equal(result.toolsListed, 0)
  assert.equal(result.failedAt, "tools_list")
})
