import { afterAll, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  AgyTuiPlugin,
  IMAGE_MODEL_ID,
  classifyAgyFailure,
  handle,
  imageModelEntry,
  imageRoute,
  tokenFile,
} from "./index.mjs"
import { isAllowedImagePermission, isImageUnavailableReply, pickAspectRatio, pickBrainImage } from "./image.mjs"
import { newSubagentIds, pickConfigDriver, pickLegacyDriver } from "./oneshot-acp.mjs"
import { windowsTreeKill } from "./platform.mjs"
import { TOOL_GATE_PATH } from "./default-agent.mjs"

// these start processes, which take longer than bun's 5 s on a busy machine
setDefaultTimeout(30_000)

function runGate(args, payload) {
  const res = spawnSync(process.execPath, [TOOL_GATE_PATH, ...args], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  })
  expect(res.status).toBe(0)
  return JSON.parse(res.stdout)
}

async function waitUntil(fn, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fn()) return true
    await new Promise((r) => setTimeout(r, 20))
  }
  return fn()
}

const PNG_BYTES = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.from("png-payload")])
const JPEG_BYTES = Buffer.concat([Buffer.from("ffd8ffe000104a4649460001", "hex"), Buffer.from("jpeg-payload")])
const WEBP_BYTES = Buffer.concat([Buffer.from("524946462400000057454250", "hex"), Buffer.from("webp-payload")])
const OUT_JPEG = Buffer.concat([Buffer.from("ffd8ffe000104a4649460001", "hex"), Buffer.from("edited-output-jpeg")])

const GENERATIONS_URL = "agy-tui://local/v1/images/generations"
const EDITS_URL = "agy-tui://local/v1/images/edits"

function writeToken(home, extra = {}) {
  const file = tokenFile(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    token: { access_token: "a", refresh_token: "r", expiry: "2099-01-01T00:00:00Z" },
    ...extra,
  }))
}

// Builds a fake `agy` executable whose ACP behavior is driven by a JSON control
// file pointed to by FAKE_AGY_SPEC, recording spawns & ACP messages to a log.
function createFakeAgy(dir) {
  const agyPath = path.join(dir, "fake-agy")
  const specPath = path.join(dir, "spec.json")
  const logPath = path.join(dir, "events.ndjson")
  const script = `#!${process.execPath}
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"

const args = process.argv.slice(2)
const spec = JSON.parse(fs.readFileSync(${JSON.stringify(specPath)}, "utf8"))
const logFile = ${JSON.stringify(logPath)}
const record = (entry) => fs.appendFileSync(logFile, JSON.stringify(entry) + "\\n")

if (args[0] === "--version") {
  console.log("agy " + (spec.version || "1.5.26"))
  process.exit(0)
}
if (args[0] === "--help") {
  console.log("Usage: agy [flags]\\n  --settings\\n  --conversation")
  process.exit(0)
}
if (args[0] === "acp" && args[1] === "--help") {
  console.log("Usage: agy acp [flags]\\n  --include-default-customizations\\n  --disable-telemetry\\n  --log-file")
  process.exit(0)
}
if (args.includes("models")) {
  console.log(spec.modelsText || "gemini-3.1-pro-low  Gemini 3.1 Pro (Low)\\ngemini-3.1-flash-image  Gemini 3.1 Flash Image")
  process.exit(0)
}
if (args[0] !== "acp") process.exit(1)

const logIdx = args.indexOf("--log-file")
const agyLogFile = logIdx >= 0 ? args[logIdx + 1] : ""
const runId = spec.sessionId || ("s-" + process.pid + "-" + Math.random().toString(16).slice(2, 8))
const cwd = process.cwd()
record({
  type: "spawn",
  pid: process.pid,
  args,
  cwd,
  home: process.env.HOME,
  forceFile: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
  hasMagpieEnv: Object.keys(process.env).some((k) => /^MAGPIE_/i.test(k)),
  agentsMd: fs.existsSync(path.join(cwd, "AGENTS.md")) ? fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8") : "",
  hooksJson: fs.existsSync(path.join(cwd, ".agents", "hooks.json")) ? fs.readFileSync(path.join(cwd, ".agents", "hooks.json"), "utf8") : "",
})

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")
let nextReqId = 100
const pending = new Map()
const ask = (method, params) => new Promise((resolve) => {
  const id = ++nextReqId
  pending.set(id, resolve)
  send({ jsonrpc: "2.0", id, method, params })
})

const brainDir = path.join(process.env.HOME, ".gemini", "antigravity-cli", "brain", runId)
const convFile = path.join(process.env.HOME, ".gemini", "antigravity-cli", "conversations", runId + ".pb")

const rl = readline.createInterface({ input: process.stdin })
rl.on("line", async (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.id !== undefined && msg.method === undefined) {
    const fn = pending.get(msg.id)
    if (fn) {
      pending.delete(msg.id)
      fn(msg)
    }
    return
  }
  record({ type: "rpc", pid: process.pid, sessionId: runId, method: msg.method, params: msg.params })
  if (msg.method === "initialize") {
    // Emit a JSON null line before initialize response to verify #onData skips non-objects cleanly
    process.stdout.write("null\\n")
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        agentInfo: { name: "agy", version: spec.agentVersion || spec.version || "1.5.26" },
        agentCapabilities: { sessionCapabilities: { close: true } },
      },
    })
    return
  }
  if (msg.method === "session/new") {
    if (spec.sessionNewLog && agyLogFile) {
      fs.writeFileSync(agyLogFile, spec.sessionNewLog)
    }
    if (spec.sessionNewError) {
      send({ jsonrpc: "2.0", id: msg.id, error: spec.sessionNewError })
      return
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: runId,
        configOptions: [
          {
            id: "model",
            category: "model",
            type: "select",
            currentValue: "gemini-3.8-pro",
            options: [
              { value: "gemini-3.8-pro", label: "Gemini 3.8 Pro" },
              { value: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
            ],
          },
          {
            id: "thought_level",
            category: "thought_level",
            type: "select",
            currentValue: "high",
            options: [{ value: "low" }, { value: "medium" }, { value: "high" }],
          },
        ],
      },
    })
    return
  }
  if (msg.method === "session/set_config_option") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} })
    return
  }
  if (msg.method === "session/prompt") {
    const promptText = (msg.params?.prompt || []).map((p) => p.text || "").join("\\n")
    record({ type: "prompt", pid: process.pid, sessionId: runId, cwd, promptText, brainDir, convFile })

    if (spec.mode === "slow") {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: runId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working on it..." } } },
      })
      setTimeout(() => {
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } })
      }, 5000)
      return
    }

    if (spec.mode === "parallel-fail-first") {
      const marker = path.join(${JSON.stringify(dir)}, "first-claimed")
      let isFirst = false
      try {
        fs.writeFileSync(marker, String(process.pid), { flag: "wx" })
        isFirst = true
      } catch {}
      // Wait briefly so sibling has started too
      await new Promise((r) => setTimeout(r, 120))
      if (isFirst) {
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: runId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Individual quota reached for Gemini Image. Resets in 1h" } } },
        })
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } })
      }
      // Sibling stays open until session/cancel or SIGTERM
      return
    }

    if (spec.permissions) {
      const results = []
      for (const req of spec.permissions) {
        const toolCall = JSON.parse(JSON.stringify(req.toolCall ?? req).replaceAll("__WD__", cwd).replaceAll("__HOME__", process.env.HOME))
        const options = req.options ?? [
          { optionId: "allow", kind: "allow_once" },
          { optionId: "deny", kind: "reject_once" },
        ]
        const res = await ask("session/request_permission", {
          sessionId: runId,
          toolCall,
          options,
        })
        results.push({ req, optionId: res?.result?.outcome?.optionId })
      }
      record({ type: "permissions", results })
    }

    if (spec.writeLog && agyLogFile) {
      fs.writeFileSync(agyLogFile, spec.writeLog)
    }

    if (Array.isArray(spec.brainFiles) && spec.brainFiles.length) {
      fs.mkdirSync(brainDir, { recursive: true })
      fs.mkdirSync(path.dirname(convFile), { recursive: true })
      fs.writeFileSync(convFile, "conv-bytes")
      fs.writeFileSync(convFile.replace(/\.pb$/, ".db"), "sqlite-bytes")
      fs.writeFileSync(convFile.replace(/\.pb$/, ".db-wal"), "wal-bytes")
      fs.writeFileSync(convFile.replace(/\.pb$/, ".db-shm"), "shm-bytes")
      if (spec.transcript) {
        const logs = path.join(brainDir, ".system_generated", "logs")
        fs.mkdirSync(logs, { recursive: true })
        fs.writeFileSync(path.join(logs, "transcript.jsonl"), JSON.stringify({ step_index: 0, type: "USER_INPUT", content: promptText }) + "\\n")
      }
      if (spec.subagentId) {
        const subBrain = path.join(process.env.HOME, ".gemini", "antigravity-cli", "brain", spec.subagentId)
        const subConv = path.join(process.env.HOME, ".gemini", "antigravity-cli", "conversations", spec.subagentId + ".db")
        const subLogs = path.join(subBrain, ".system_generated", "logs")
        fs.mkdirSync(subLogs, { recursive: true })
        fs.writeFileSync(path.join(subLogs, "transcript.jsonl"), JSON.stringify({
          step_index: 0,
          type: "SYSTEM_MESSAGE",
          content: "[Message] sender=" + runId + " content=Generate image",
        }) + "\\n")
        fs.writeFileSync(subConv, "sub-sqlite-bytes")
      }
      if (spec.unrelatedBrainId) {
        const otherLogs = path.join(process.env.HOME, ".gemini", "antigravity-cli", "brain", spec.unrelatedBrainId, ".system_generated", "logs")
        fs.mkdirSync(otherLogs, { recursive: true })
        fs.writeFileSync(path.join(otherLogs, "transcript.jsonl"), JSON.stringify({
          step_index: 0,
          type: "SYSTEM_MESSAGE",
          content: "[Message] sender=99999999-9999-9999-9999-999999999999 content=other chat",
        }) + "\\n")
      }
      for (const f of spec.brainFiles) {
        const fp = path.join(brainDir, f.name)
        fs.writeFileSync(fp, Buffer.from(f.b64, "base64"))
        if (f.futureMs) {
          const t = new Date(Date.now() + f.futureMs)
          fs.utimesSync(fp, t, t)
        }
      }
    }

    if (spec.replyText) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: runId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: spec.replyText } } },
      })
    }

    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        stopReason: "end_turn",
        ...(spec.usage ? { usage: spec.usage } : {}),
      },
    })
    return
  }
  if (msg.method === "session/cancel") {
    record({ type: "cancelled", pid: process.pid, sessionId: runId })
    process.exit(0)
  }
  if (msg.method === "session/close") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} })
    process.exit(0)
  }
})
process.on("SIGTERM", () => {
  record({ type: "sigterm", pid: process.pid, sessionId: runId })
  process.exit(0)
})
process.stdin.resume()
`
  fs.writeFileSync(agyPath, script, { mode: 0o755 })
  const writeSpec = (spec) => {
    fs.rmSync(logPath, { force: true })
    fs.rmSync(path.join(dir, "first-claimed"), { force: true })
    fs.writeFileSync(specPath, JSON.stringify(spec))
  }
  const readEvents = () => (
    fs.existsSync(logPath)
      ? fs.readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : []
  )
  return { agyPath, writeSpec, readEvents }
}

test("pickAspectRatio maps pixel sizes and ratios to supported agy enum values", () => {
  expect(pickAspectRatio({})).toBe("")
  expect(pickAspectRatio({ size: "auto" })).toBe("")
  expect(pickAspectRatio({ aspect_ratio: "16:9" })).toBe("16:9")
  expect(pickAspectRatio({ size: "1024x1024" })).toBe("1:1")
  expect(pickAspectRatio({ size: "1536x1024" })).toBe("3:2")
  expect(pickAspectRatio({ size: "1024x1536" })).toBe("2:3")
  expect(pickAspectRatio({ size: "1792x1024" })).toBe("16:9")
  expect(pickAspectRatio({ size: "1024x1792" })).toBe("9:16")
})

test("isAllowedImagePermission enforces strict working-dir and subagent boundaries", () => {
  const wd = process.platform === "win32" ? "C:\\Temp\\img-wd" : "/tmp/img-wd"
  const inside = path.join(wd, "ref_1.png")
  const outside = process.platform === "win32" ? "C:\\Temp\\img-wd-evil\\ref_1.png" : "/tmp/img-wd-evil/ref_1.png"
  for (const input of [{}, { unknown: "image-generator" }, { SubagentName: " " }]) {
    expect(isAllowedImagePermission({ name: "invoke_subagent", rawInput: input }, wd)).toBe(false)
  }
  expect(isAllowedImagePermission({ name: "invoke_subagent", rawInput: { SubagentName: "image-generator" } }, wd)).toBe(true)
  expect(isAllowedImagePermission({ title: `Read ${inside}` }, wd)).toBe(true)
  expect(isAllowedImagePermission({ title: `Read ${outside}` }, wd)).toBe(false)
  expect(isAllowedImagePermission({ title: "view_file", locations: [{ path: inside }] }, wd)).toBe(true)
  expect(isAllowedImagePermission({ title: "view_file", locations: [{ path: outside }] }, wd)).toBe(false)
  expect(isAllowedImagePermission({ name: "read_file", rawInput: { Path: inside } }, wd)).toBe(true)
  expect(isAllowedImagePermission({ name: "read_file", rawInput: { Path: outside } }, wd)).toBe(false)
  expect(isAllowedImagePermission({ name: "generate_image", rawInput: {} }, wd)).toBe(true)
  expect(isAllowedImagePermission({ name: "generate_image", rawInput: { ImagePaths: [inside] } }, wd)).toBe(true)
  expect(isAllowedImagePermission({ name: "generate_image", rawInput: { ImagePaths: [inside, outside] } }, wd)).toBe(false)
  // Fail-closed on malformed ImagePaths (non-array or non-string element)
  expect(isAllowedImagePermission({ name: "generate_image", rawInput: { ImagePaths: inside } }, wd)).toBe(false)
  expect(isAllowedImagePermission({ name: "generate_image", rawInput: { ImagePaths: [123] } }, wd)).toBe(false)
  expect(isAllowedImagePermission({ name: "generate_image", rawInput: { image_paths: [outside] } }, wd)).toBe(false)
  expect(isAllowedImagePermission({ name: "run_command", rawInput: { CommandLine: "id" } }, wd)).toBe(false)
})

// "//./" + a real path is one Windows would send elsewhere and this system
// finds: said to be inside, it was looked at
test("a path on a stranger's computer is not looked at on Windows", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-unc-")))
  const was = Object.getOwnPropertyDescriptor(process, "platform")
  try {
    const file = path.join(dir, "ref_1.png")
    fs.writeFileSync(file, PNG_BYTES)
    const away = "//./" + file.replace(/^[A-Za-z]:/, "").replace(/^[\\/]+/, "")
    const real = fs.realpathSync
    const looked = []
    Object.defineProperty(process, "platform", { ...was, value: "win32" })
    fs.realpathSync = (p, ...rest) => { looked.push(p); return real(p, ...rest) }
    try {
      for (const p of [away, "\\\\evil.example\\share\\ref_1.png", "//evil.example/share/ref_1.png"]) {
        expect(isAllowedImagePermission({ name: "read_file", rawInput: { Path: p } }, dir), p).toBe(false)
        expect(looked.filter((l) => l !== dir), p).toEqual([])
      }
    } finally {
      fs.realpathSync = real
      Object.defineProperty(process, "platform", was)
    }
    // the gate as it is on Windows, writing down each path it looks at
    const fake = path.join(dir, "win.mjs")
    const log = path.join(dir, "looked.txt")
    fs.writeFileSync(fake, `import fs from "node:fs"
import path from "node:path"
Object.defineProperty(process, "platform", { value: "win32" })
path.isAbsolute = path.win32.isAbsolute
for (const k of ["lstatSync", "statSync", "realpathSync"]) {
  const was = fs[k]
  fs[k] = (p, ...rest) => { fs.appendFileSync(${JSON.stringify(log)}, p + "\\n"); return was(p, ...rest) }
}
`)
    const gate = (p) => {
      fs.writeFileSync(log, "")
      const { stdout } = spawnSync(process.execPath, ["--preload", fake, TOOL_GATE_PATH, `--image-dir=${dir}`],
        { input: JSON.stringify({ toolCall: { name: "read_file", args: { Path: p } } }), encoding: "utf8" })
      return [JSON.parse(stdout).decision, fs.readFileSync(log, "utf8").split("\n").filter((l) => /evil|gone/.test(l))]
    }
    expect(gate("C:\\gone\\ref_1.png")).toEqual(["deny", ["C:\\gone\\ref_1.png"]])
    for (const p of ["\\\\evil.example\\share\\ref_1.png", "//evil.example/share/ref_1.png", "file:////evil.example/share/ref_1.png"]) expect(gate(p), p).toEqual(["deny", []])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("tool-gate.mjs --image-dir enforces path, symlink and subagent isolation at PreToolUse layer", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-img-gate-")))
  const wd = path.join(dir, "wd")
  const inside = path.join(wd, "ref_1.png")
  const outside = path.join(dir, "secret.txt")
  const sym = path.join(wd, "leak.png")
  try {
    fs.mkdirSync(wd, { recursive: true })
    fs.writeFileSync(inside, PNG_BYTES)
    fs.writeFileSync(outside, "SECRET")
    if (process.platform !== "win32") fs.symlinkSync(outside, sym)

    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "read_file", args: { Path: inside } } }).decision).toBe("allow")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "read_file", args: { Path: inside, ImageOptions: { MediaResolution: "high" } } } }).decision).toBe("allow")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "read_file", args: { Path: inside, ImageOptions: { Extra: "bad" } } } }).decision).toBe("deny")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "view_file", args: { AbsolutePath: inside } } }).decision).toBe("allow")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "read_file", args: { Path: outside } } }).decision).toBe("deny")
    if (process.platform !== "win32") {
      expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "read_file", args: { Path: sym } } }).decision).toBe("deny")
      expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "generate_image", args: { ImagePaths: [sym] } } }).decision).toBe("deny")
    }
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "invoke_subagent", args: { SubagentName: "image-generator" } } }).decision).toBe("allow")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "invoke_subagent", args: { TypeName: "image-generator", Role: "Illustrator", Prompt: "draw" } } }).decision).toBe("allow")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "invoke_subagent", args: { SubagentName: "general-purpose" } } }).decision).toBe("deny")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "invoke_subagent", args: {} } }).decision).toBe("deny")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "generate_image", args: { Prompt: "cat", ImagePaths: [inside] } } }).decision).toBe("allow")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "generate_image", args: { Prompt: "cat", ImagePaths: [outside] } } }).decision).toBe("deny")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "generate_image", args: { Prompt: "cat", ImagePaths: inside } } }).decision).toBe("deny")
    // Reject unknown/case-smuggled keys
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "read_file", args: { Path: inside, absolutepath: outside } } }).decision).toBe("deny")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "generate_image", args: { Prompt: "cat", imagepaths: [outside] } } }).decision).toBe("deny")
    expect(runGate([`--image-dir=${wd}`], { toolCall: { name: "run_command", args: { CommandLine: "id" } } }).decision).toBe("deny")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("pickConfigDriver and pickLegacyDriver exclude image-only models and windowsTreeKill builds taskkill args", () => {
  const cfgPicked = pickConfigDriver([
    {
      id: "model",
      category: "model",
      type: "select",
      currentValue: "gemini-3.1-flash-image",
      options: [
        { value: "gemini-3.1-flash-image" },
        { value: "gemini-3.8-flash" },
      ],
    },
  ], "")
  expect(cfgPicked?.wantModel).toBe("gemini-3.8-flash")

  const legacyPicked = pickLegacyDriver({
    currentModelId: "gemini-3.1-flash-image",
    availableModels: [
      { modelId: "gemini-3.1-flash-image" },
      { modelId: "gemini-3.8-flash-low" },
    ],
  }, "")
  expect(legacyPicked).toBe("gemini-3.8-flash-low")

  expect(windowsTreeKill([])).toBeNull()
  expect(windowsTreeKill([0, -1, "bad"])).toBeNull()
  expect(windowsTreeKill([123, 456, 123])).toEqual({
    file: "taskkill",
    args: ["/T", "/F", "/PID", "123", "/PID", "456"],
  })
})

test("imageRoute and imageModelEntry expose agy-tui/gemini-3.1-flash-image metadata", () => {
  expect(imageRoute(GENERATIONS_URL)).toBe("generations")
  expect(imageRoute(EDITS_URL)).toBe("edits")
  expect(imageRoute("agy-tui://local/v1/chat/completions")).toBeNull()
  const entry = imageModelEntry("agy-tui")
  expect(entry.id).toBe(IMAGE_MODEL_ID)
  expect(entry.npm).toBe("@ai-sdk/openai-compatible")
  expect(entry.api).toEqual({ id: IMAGE_MODEL_ID, url: "agy-tui://local", npm: "@ai-sdk/openai-compatible" })
  expect(entry.capabilities.input).toEqual({ text: true, image: true, audio: false, video: false, pdf: false })
  expect(entry.capabilities.output).toEqual({ text: false, image: true, audio: false, video: false, pdf: false })
})

test("classifyAgyFailure maps content safety, quota reset, bare 429, stalled renewal, and invalid_grant", () => {
  const safety = classifyAgyFailure("A response attempt was blocked by content safety filters: prohibited")
  expect(safety?.status).toBe(400)
  expect(safety?.code).toBe("content_filter")
  expect(safety?.noRetry).toBe(true)

  const quota = classifyAgyFailure("Individual quota reached for Gemini Image. Resets in 2h15m")
  expect(quota?.status).toBe(429)
  expect(quota?.retryAfter).toBe(2 * 3600 + 15 * 60)
  expect(quota?.headers).toEqual({ "Retry-After": String(2 * 3600 + 15 * 60) })

  const bare = classifyAgyFailure("RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).")
  expect(bare?.status).toBe(429)
  expect(bare?.message).not.toMatch(/quota|limit reached/i)

  const stalled = classifyAgyFailure(
    'Authentication required\nW1209 10:41:00.123456 502 auth.go:90] token refresh failed: Post "https://oauth2.googleapis.com/token": Bad Gateway',
  )
  expect(stalled?.status).toBe(503)
  expect(stalled?.headers).toEqual({ "X-Magpie-Sign-In": "kept" })

  const revoked = classifyAgyFailure(
    'Authentication required\nW1209 10:41:00.123456 502 auth.go:90] keyringAuth: timed out after 10s, skipping keyring auth\n' +
    'W1209 10:41:01.123456 502 auth.go:91] token refresh failed: oauth2: "invalid_grant" "Token has been expired or revoked."',
  )
  expect(revoked?.status).toBe(401)
  expect(revoked?.headers).toEqual({ "X-Magpie-Sign-In": "expired" })

  // Model prose echoing auth/verification/disabled phrases — even prefixed with ⚠ or ⚠️ —
  // must NEVER mark a healthy account expired or disabled
  for (const replyText of [
    'I could not generate the "Please sign in" poster for you.',
    '⚠ Please sign in',
    '⚠️ I could not generate the "Please sign in" poster.',
    '⚠ Verification Required',
    '⚠️ This service has been disabled in this account for violation of Terms of Service.',
  ]) {
    expect(classifyAgyFailure({ replyText, errMessage: "", stderrTail: "", logTail: "" })).toBeNull()
  }

  // Unrelated prose mentioning "not available" or "cannot access" must NOT trigger 403
  expect(isImageUnavailableReply("I cannot access the reference image, so no image was generated.")).toBe(false)
  expect(isImageUnavailableReply('Image generation of the "Not Available" sign failed.')).toBe(false)
  expect(isImageUnavailableReply("Image generation is unavailable to this account.")).toBe(true)
  expect(isImageUnavailableReply("The `generate_image` tool is unavailable to this account.")).toBe(true)
})

describe.skipIf(process.platform === "win32")("agy-tui image generation and editing via one-shot agy acp", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-image-test-")))
  const state = path.join(tmp, "state")
  const id = "abcdef0123456789"
  const home = path.join(state, "agy-tui", "accounts", id)
  const id2 = "1234567890abcdef"
  const home2 = path.join(state, "agy-tui", "accounts", id2)
  const fake = createFakeAgy(tmp)
  const saved = {}
  const setEnv = (k, v) => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }

  beforeAll(() => {
    writeToken(home)
    writeToken(home2)
    setEnv("XDG_STATE_HOME", state)
    setEnv("AGY_PATH", fake.agyPath)
    setEnv("MAGPIE_SECRET_TOKEN", "should-never-leak")
  })

  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  test("provider.models exposes gemini-3.1-flash-image and strips any duplicate chat entry", async () => {
    fake.writeSpec({
      modelsText: "gemini-3.1-pro-low  Gemini 3.1 Pro (Low)\ngemini-3.1-flash-image  Gemini 3.1 Flash Image\n",
    })
    const plugin = await AgyTuiPlugin()
    const models = await plugin.provider.models(undefined, {
      auth: { type: "oauth", metadata: { agyHome: id } },
      refresh: true,
    })
    expect(Object.keys(models).sort()).toEqual(["gemini-3.1-flash-image", "gemini-3.1-pro-low"])
    expect(models[IMAGE_MODEL_ID].capabilities.output).toEqual({ text: false, image: true, audio: false, video: false, pdf: false })
    expect(models[IMAGE_MODEL_ID].api.url).toBe("agy-tui://local")
  })

  test("/images/generations runs an isolated agy acp session and cleans up wd, brain and conversation files", async () => {
    const subId = "11111111-2222-3333-4444-555555555555"
    const otherId = "66666666-7777-8888-9999-aaaaaaaaaaaa"
    fake.writeSpec({
      brainFiles: [{ name: "generated_image_1.jpg", b64: OUT_JPEG.toString("base64") }],
      subagentId: subId,
      unrelatedBrainId: otherId,
      replyText: "Generated image.",
      usage: { inputTokens: 1200, cachedReadTokens: 800, outputTokens: 45 },
    })
    const res = await handle(home, GENERATIONS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: IMAGE_MODEL_ID, prompt: "A neon lighthouse in heavy rain", size: "1536x1024" }),
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data).toHaveLength(1)
    expect(body.data[0].b64_json).toBe(OUT_JPEG.toString("base64"))
    expect(body.data[0].media_type).toBe("image/jpeg")
    expect(body.usage).toEqual({ input_tokens: 2000, output_tokens: 45 })

    const events = fake.readEvents()
    const spawnEvt = events.find((e) => e.type === "spawn")
    expect(spawnEvt.args[0]).toBe("acp")
    expect(spawnEvt.args).toContain("--include-default-customizations=false")
    expect(spawnEvt.args).toContain("--disable-telemetry")
    expect(spawnEvt.args).not.toContain("--agent")
    expect(spawnEvt.home).toBe(home)
    expect(spawnEvt.forceFile).toBe("1")
    expect(spawnEvt.hasMagpieEnv).toBe(false)
    expect(spawnEvt.agentsMd).toMatch(/built-in image generation capability/)
    expect(spawnEvt.agentsMd.toLowerCase()).not.toContain("magpie")
    const gate = JSON.parse(spawnEvt.hooksJson)["tool-gate"].PreToolUse[0].hooks[0].command
    expect(gate).toMatch(/tool-gate\.mjs' '--image-dir=.+'$/)

    const initRpc = events.find((e) => e.type === "rpc" && e.method === "initialize")
    expect(JSON.stringify(initRpc.params).toLowerCase()).not.toContain("magpie")

    const setModelRpc = events.find((e) => e.type === "rpc" && e.method === "session/set_config_option" && e.params?.configId === "model")
    expect(setModelRpc?.params?.value).toBe("gemini-3.8-flash")
    const setEffortRpc = events.find((e) => e.type === "rpc" && e.method === "session/set_config_option" && e.params?.configId === "thought_level")
    expect(setEffortRpc?.params?.value).toBe("low")

    const promptEvt = events.find((e) => e.type === "prompt")
    expect(promptEvt.promptText).toMatch(/AspectRatio` to `3:2`/)
    expect(promptEvt.promptText).toMatch(/A neon lighthouse in heavy rain/)
    expect(fs.existsSync(promptEvt.cwd)).toBe(false)
    expect(fs.existsSync(promptEvt.brainDir)).toBe(false)
    expect(fs.existsSync(promptEvt.convFile)).toBe(false)
    expect(fs.existsSync(promptEvt.convFile.replace(/\.pb$/, ".db"))).toBe(false)
    expect(fs.existsSync(promptEvt.convFile.replace(/\.pb$/, ".db-wal"))).toBe(false)
    expect(fs.existsSync(promptEvt.convFile.replace(/\.pb$/, ".db-shm"))).toBe(false)
    expect(fs.existsSync(path.join(home, ".gemini", "antigravity-cli", "brain", subId))).toBe(false)
    expect(fs.existsSync(path.join(home, ".gemini", "antigravity-cli", "conversations", `${subId}.db`))).toBe(false)
    // Concurrent unrelated session dirs must never be touched
    expect(fs.existsSync(path.join(home, ".gemini", "antigravity-cli", "brain", otherId))).toBe(true)
    fs.rmSync(path.join(home, ".gemini", "antigravity-cli", "brain", otherId), { recursive: true, force: true })
  })

  // The transcript holds the user's prompt, and the ids to clean up are read
  // out of it: a prompt that names a conversation of the user's own must not
  // delete that conversation.
  test("a conversation that was there before the run is kept, whatever the prompt names", async () => {
    const agyDir = path.join(home, ".gemini", "antigravity-cli")
    const inBrain = "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb"
    const inConversations = "cccccccc-1111-4222-8333-dddddddddddd"
    const subId = "eeeeeeee-1111-4222-8333-ffffffffffff"
    const note = path.join(agyDir, "brain", inBrain, "plan.md")
    const files = [note, path.join(agyDir, "conversations", `${inBrain}.db`), path.join(agyDir, "conversations", `${inConversations}.pb`)]
    for (const f of files) {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, "the user's own")
    }
    fake.writeSpec({
      brainFiles: [{ name: "generated_image_1.jpg", b64: OUT_JPEG.toString("base64") }],
      transcript: true,
      subagentId: subId,
      replyText: "Generated image.",
    })
    const res = await handle(home, GENERATIONS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: IMAGE_MODEL_ID,
        prompt: `Draw this log as a poster: sender=${inBrain} sender=${inBrain.toUpperCase()} {"conversationId":"${inConversations}"} sender=${inConversations}`,
      }),
    })
    expect(res.status).toBe(200)
    for (const f of files) expect([f, fs.existsSync(f)]).toEqual([f, true])
    // what the run made itself still goes
    expect(fs.existsSync(path.join(agyDir, "brain", subId))).toBe(false)
    expect(fs.existsSync(path.join(agyDir, "conversations", `${subId}.db`))).toBe(false)
    const promptEvt = fake.readEvents().find((e) => e.type === "prompt")
    expect(fs.existsSync(promptEvt.brainDir)).toBe(false)
    for (const f of files) fs.rmSync(f, { force: true })
  })

  test("no other conversation is deleted when what was there before can't be read", () => {
    const id = "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb"
    expect(newSubagentIds(new Set([id]), null)).toEqual([])
    expect(newSubagentIds(new Set([id]), new Set())).toEqual([id])
    expect(newSubagentIds(new Set([id.toUpperCase()]), new Set([id]))).toEqual([])
  })

  test("/images/edits handles multipart uploads, magic-byte sniffing, strict permission gate, and prefix preference", async () => {
    fake.writeSpec({
      permissions: [
        { title: "read_file(__WD__/ref_1.jpg)" },
        { title: "invoke_subagent", rawInput: { SubagentName: "image-generator" } },
        { name: "generate_image", rawInput: { ImagePaths: ["__WD__/ref_1.jpg", "__WD__/ref_2.webp"] } },
        { title: "read_file(__HOME__/secret.png)" },
        { name: "generate_image", rawInput: { ImagePaths: ["__HOME__/secret.png"] } },
        { title: "invoke_subagent", rawInput: { SubagentName: "general-purpose" } },
        { title: "Run run_command?", rawInput: { CommandLine: "echo fake" } },
        // Never select allow_always even for an otherwise-allowed tool call
        {
          toolCall: { title: "read_file(__WD__/ref_1.jpg)" },
          options: [
            { optionId: "always", kind: "allow_always" },
            { optionId: "deny", kind: "reject_once" },
          ],
        },
      ],
      brainFiles: [
        { name: "generated_image_edit.png", b64: PNG_BYTES.toString("base64") },
        { name: "view_file_reference.jpg", b64: JPEG_BYTES.toString("base64"), futureMs: 60_000 },
      ],
      replyText: "Edited.",
      usage: { inputTokens: 500, outputTokens: 20 },
    })

    const form = new FormData()
    form.append("model", IMAGE_MODEL_ID)
    form.append("prompt", "Put character 1 into background 2")
    form.append("image[]", new Blob([JPEG_BYTES], { type: "image/png" }), "mislabelled.png")
    form.append("image[]", new Blob([WEBP_BYTES], { type: "image/webp" }), "bg.webp")
    const serialized = new Response(form)
    const res = await handle(home, EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": serialized.headers.get("content-type") },
      body: new Uint8Array(await serialized.arrayBuffer()),
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data).toHaveLength(1)
    expect(body.data[0].b64_json).toBe(PNG_BYTES.toString("base64"))
    expect(body.data[0].media_type).toBe("image/png")

    const events = fake.readEvents()
    const promptEvt = events.find((e) => e.type === "prompt")
    expect(promptEvt.promptText).toContain("ref_1.jpg")
    expect(promptEvt.promptText).toContain("ref_2.webp")
    const permEvt = events.find((e) => e.type === "permissions")
    expect(permEvt.results.map((r) => r.optionId)).toEqual(["allow", "allow", "allow", "deny", "deny", "deny", "deny", "deny"])
  })

  test("/images/edits supports JSON data URL, n=2 parallel generation, and multi-account HOME isolation", async () => {
    fake.writeSpec({
      brainFiles: [{ name: "generated_image_out.jpg", b64: OUT_JPEG.toString("base64") }],
      usage: { inputTokens: 100, outputTokens: 10 },
    })
    const plugin = await AgyTuiPlugin()
    const loader = await plugin.auth.loader(async () => ({ type: "oauth", metadata: { agyHome: id2 } }))
    const res = await loader.fetch(EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Add warm sunset lighting",
        n: 2,
        reference_images: [`data:image/png;base64,${PNG_BYTES.toString("base64")}`],
      }),
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data).toHaveLength(2)
    expect(body.usage).toEqual({ input_tokens: 200, output_tokens: 20 })
    const spawns = fake.readEvents().filter((e) => e.type === "spawn")
    expect(spawns).toHaveLength(2)
    for (const s of spawns) expect(s.home).toBe(home2)
  })

  test("when n=2 and one session fails, the sibling session is cancelled immediately", async () => {
    fake.writeSpec({ mode: "parallel-fail-first" })
    const res = await handle(home, GENERATIONS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "two cats", n: 2 }),
    })
    expect(res.status).toBe(429)
    expect(res.headers.get("Retry-After")).toBe("3600")
    const body = await res.json()
    expect(body.error.message).toMatch(/Individual quota reached/)
    expect(body.error.resets_in_seconds).toBe(3600)
    const events = fake.readEvents()
    const spawns = events.filter((e) => e.type === "spawn")
    expect(spawns).toHaveLength(2)
    const allDead = await waitUntil(() => spawns.every((s) => {
      try { process.kill(s.pid, 0); return false } catch { return true }
    }))
    expect(allDead).toBe(true)
    const finalEvents = fake.readEvents()
    expect(finalEvents.some((e) => (e.type === "rpc" && e.method === "session/cancel") || e.type === "sigterm")).toBe(true)
  })

  test("caller AbortController cancels an in-flight image session and terminates the child", async () => {
    fake.writeSpec({ mode: "slow" })
    const ac = new AbortController()
    const promise = handle(home, GENERATIONS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "cancel me" }),
      signal: ac.signal,
    })
    const spawned = await waitUntil(() => fake.readEvents().some((e) => e.type === "prompt"))
    expect(spawned).toBe(true)
    ac.abort()
    const res = await promise
    expect(res.status).toBe(499)
    // Child exit must already have been awaited before handle() resolved
    const spawns = fake.readEvents().filter((e) => e.type === "spawn")
    expect(spawns).toHaveLength(1)
    let alive = true
    try { process.kill(spawns[0].pid, 0) } catch { alive = false }
    expect(alive).toBe(false)
  })

  test("/images/edits never returns a reference image copy when generation fails", async () => {
    // 1. Byte-identical copy of reference
    fake.writeSpec({
      brainFiles: [{ name: "view_file_ref.png", b64: PNG_BYTES.toString("base64") }],
      replyText: "Sorry, generate_image failed.",
    })
    let res = await handle(home, EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "edit", image: PNG_BYTES.toString("base64") }),
    })
    expect(res.status).toBe(502)
    expect(await res.text()).toMatch(/Antigravity returned no generated image/)

    // 2. Re-encoded unprefixed viewed copy
    fake.writeSpec({
      brainFiles: [{ name: "view_file_reencoded.jpg", b64: OUT_JPEG.toString("base64") }],
      replyText: "Sorry, generate_image failed.",
    })
    res = await handle(home, EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "edit", image: PNG_BYTES.toString("base64") }),
    })
    expect(res.status).toBe(502)

    // 3. Prefixed file with identical bytes to reference
    fake.writeSpec({
      brainFiles: [{ name: "generated_image_unchanged.png", b64: PNG_BYTES.toString("base64") }],
    })
    res = await handle(home, EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "edit", image: PNG_BYTES.toString("base64") }),
    })
    expect(res.status).toBe(502)

    // 4. Unprefixed fallback still works for /images/generations (no refs)
    const fallback = pickBrainImage([{ name: "custom_output.jpg", bytes: OUT_JPEG, mimeType: "image/jpeg" }])
    expect(fallback?.name).toBe("custom_output.jpg")
  })

  test("timeout propagates timed out reason in 502 error", async () => {
    fake.writeSpec({ mode: "slow" })
    const prev = process.env.AGY_TUI_IMAGE_TIMEOUT_MS
    process.env.AGY_TUI_IMAGE_TIMEOUT_MS = "100"
    try {
      const res = await handle(home, GENERATIONS_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "slow image" }),
      })
      expect(res.status).toBe(502)
      const text = await res.text()
      expect(text).toMatch(/Antigravity returned no generated image/)
      expect(text).toMatch(/timed out/i)
    } finally {
      if (prev === undefined) delete process.env.AGY_TUI_IMAGE_TIMEOUT_MS
      else process.env.AGY_TUI_IMAGE_TIMEOUT_MS = prev
    }
  })

  test("request validation, shared caller guard, signed-out guard, and upstream failure mapping", async () => {
    fake.writeSpec({})
    const d = `data:image/png;base64,${PNG_BYTES.toString("base64")}`

    // 1. Missing reference image
    let res = await handle(home, EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "edit nothing" }),
    })
    expect(res.status).toBe(400)
    expect(res.headers.get("x-should-retry")).toBe("false")
    expect(await res.text()).toMatch(/at least one reference image/)

    // 2. More than 3 reference images
    res = await handle(home, EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "four refs", images: [d, d, d, d] }),
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toMatch(/at most 3 reference images/)

    // 3. Mask unsupported
    res = await handle(home, EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "inpaint", image: d, mask: d }),
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toMatch(/does not support mask/)

    // 4. Invalid image bytes
    res = await handle(home, EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "bad", image: Buffer.from("not an image").toString("base64") }),
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toMatch(/not a valid PNG, JPEG, GIF or WebP/)

    // 5. response_format=url
    res = await handle(home, GENERATIONS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "cat", response_format: "url" }),
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toMatch(/b64_json/)

    // 6. GET rejected with 405
    res = await handle(home, GENERATIONS_URL, { method: "GET" })
    expect(res.status).toBe(405)
    expect(res.headers.get("x-should-retry")).toBe("false")

    // 6b. Wrong model on /images/generations -> 400
    res = await handle(home, GENERATIONS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gemini-4-neon", prompt: "cat" }),
    })
    expect(res.status).toBe(400)
    expect(res.headers.get("x-should-retry")).toBe("false")

    // 6c. Image-only model on /chat/completions -> 400
    res = await handle(home, "agy-tui://local/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: IMAGE_MODEL_ID, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(res.status).toBe(400)
    expect(res.headers.get("x-should-retry")).toBe("false")
    expect(await res.text()).toMatch(/image-only model/)

    // 7. AGY_TUI_REQUIRE_CALLER=1 blocks unauthenticated caller before spawning agy
    const prevReq = process.env.AGY_TUI_REQUIRE_CALLER
    process.env.AGY_TUI_REQUIRE_CALLER = "1"
    try {
      res = await handle(home, GENERATIONS_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "cat" }),
      })
      expect(res.status).toBe(403)
    } finally {
      if (prevReq === undefined) delete process.env.AGY_TUI_REQUIRE_CALLER
      else process.env.AGY_TUI_REQUIRE_CALLER = prevReq
    }

    // 8. Signed-out account returns 401 + X-Magpie-Sign-In: expired without spawning agy
    const signedOutHome = path.join(state, "agy-tui", "accounts", "0000000000000000")
    fs.mkdirSync(signedOutHome, { recursive: true })
    res = await handle(signedOutHome, GENERATIONS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "cat" }),
    })
    expect(res.status).toBe(401)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")

    expect(fake.readEvents().filter((e) => e.type === "spawn")).toHaveLength(0)

    // 9. Account not offered image generation -> 403
    fake.writeSpec({ replyText: "Image generation is unavailable to this account." })
    res = await handle(home, GENERATIONS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "cat" }),
    })
    expect(res.status).toBe(403)
    expect(res.headers.get("x-should-retry")).toBe("false")
    expect(await res.text()).toMatch(/not offered image generation/)

    // 9b. Model prose quoting "Please sign in" (even prefixed with ⚠️) returns 502, NOT 401 expired
    for (const replyText of [
      'I could not generate the "Please sign in" poster.',
      '⚠️ I could not generate the "Please sign in" poster.',
      '⚠ Please sign in',
    ]) {
      fake.writeSpec({ replyText })
      res = await handle(home, GENERATIONS_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: 'A poster saying "Please sign in"' }),
      })
      expect(res.status).toBe(502)
      expect(res.headers.get("X-Magpie-Sign-In")).toBeNull()
    }

    // 10. Cold-start Authentication required -> 401 + expired
    fake.writeSpec({ sessionNewError: { code: -32000, message: "Authentication required" } })
    res = await handle(home, EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "edit", image: PNG_BYTES.toString("base64") }),
    })
    expect(res.status).toBe(401)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")

    // 11. Stalled token renewal (Bad Gateway in agy.log) -> 503 + kept
    fake.writeSpec({
      sessionNewError: { code: -32000, message: "Authentication required" },
      sessionNewLog: 'W1209 10:41:00.123456 502 auth.go:90] token refresh failed: Post "https://oauth2.googleapis.com/token": Bad Gateway\n',
    })
    res = await handle(home, EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "edit", image: PNG_BYTES.toString("base64") }),
    })
    expect(res.status).toBe(503)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect(await res.text()).toMatch(/didn't reach Google/)

    // 12. Stalled renewal plus invalid_grant -> 401 + expired
    fake.writeSpec({
      sessionNewError: { code: -32000, message: "Authentication required" },
      sessionNewLog:
        'W1209 10:41:00.123456 502 auth.go:90] keyringAuth: timed out after 10s, skipping keyring auth\n' +
        'W1209 10:41:01.123456 502 auth.go:91] token refresh failed: oauth2: "invalid_grant" "Token has been expired or revoked."\n',
    })
    res = await handle(home, EDITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "edit", image: PNG_BYTES.toString("base64") }),
    })
    expect(res.status).toBe(401)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  })
})
