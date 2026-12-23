import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  DEFAULT_SLASH_COMMANDS,
  defuseSlashCommands,
  handle,
  noticeFailure,
  restoreSlashCommands,
  retryQuotaFailure,
  retryingDraw,
  screenTail,
  settled,
  textCalls,
  tokenFile,
} from "./index.mjs"
import { mcpToolsOf } from "./tools.mjs"
import * as snapshotMod from "./snapshot.mjs"
import { experimented, experimentsState, logMarks, turnLog } from "./seed.mjs"

const isWin = process.platform === "win32"

async function readStream(res) {
  const events = []
  const text = await res.text()
  for (const frame of text.split("\n\n")) {
    for (const line of frame.split("\n")) {
      if (line.startsWith("data: ")) events.push(line.slice(6))
    }
  }
  return { events, raw: text }
}

describe("slash command defusal and retry-redraw detection", () => {
  test("defuseSlashCommands shields built-in commands with U+2060 without touching paths, punctuation, or case variants", () => {
    expect(DEFAULT_SLASH_COMMANDS).toContain("goal")
    expect(DEFAULT_SLASH_COMMANDS).toContain("learn")
    expect(DEFAULT_SLASH_COMMANDS).toContain("plan")
    const raw = "/goal\nhello /plan and /learn\nkeep /goal. /goal/x /Goal `/goal` /path/to/learn https://a/goal"
    const defused = defuseSlashCommands(raw)
    expect(defused).toBe("/\u2060goal\nhello /\u2060plan and /\u2060learn\nkeep /goal. /goal/x /Goal `/goal` /path/to/learn https://a/goal")
    expect(defuseSlashCommands(defused)).toBe(defused)
    expect(restoreSlashCommands({ cmd: "/\u2060goal", list: ["a /\u2060plan b"], keep: "/\u2060other" })).toEqual({
      cmd: "/goal",
      list: ["a /plan b"],
      keep: "/\u2060other",
    })
  })

  test("retryingDraw detects active retry countdown spinners and ignores normal progress or quoted text", () => {
    const retrying = [
      "some prompt text",
      "⣯ Model unavailable (attempt 4/9), retrying in 17s...",
      "└ Tip: Use /btw to ask a question without breaking context.",
      "────────────────────────────────────────────────",
      ">",
      "────────────────────────────────────────────────",
      "  esc to cancel",
    ].join("\n")
    expect(retryingDraw(retrying)).toBe(true)

    const goCompoundDuration = [
      "⣯ Model unavailable (attempt 8/9), retrying in 1m4s...",
      "└ Tip: Use /btw to ask a question",
      "  without breaking context.",
      "▸ steered message",
      "  second line",
      "⎿  Sending to agent...",
      "Press up to edit queued messages",
      "────────────────────────────────────────────────",
      ">",
      "────────────────────────────────────────────────",
      "  esc to cancel",
    ].join("\n")
    expect(retryingDraw(goCompoundDuration)).toBe(true)

    const wrapped = [
      "⣯ Model unavailable (attempt 3/9),",
      "  retrying in 1m30s...",
      "────────────────────────────────────────────────",
      ">",
      "────────────────────────────────────────────────",
      "  esc to cancel",
    ].join("\n")
    expect(retryingDraw(wrapped)).toBe(true)

    const quotedThenWorking = [
      "User quoted: ⣯ Model unavailable (attempt 4/9), retrying in 17s...",
      "⣾ Generating...",
      "────────────────────────────────────────────────",
      ">",
      "────────────────────────────────────────────────",
      "  esc to cancel",
    ].join("\n")
    expect(retryingDraw(quotedThenWorking)).toBe(false)

    const normal = "⣾ Thinking (42s)...\n  esc to cancel"
    expect(retryingDraw(normal)).toBe(false)
  })
})

describe("toolSummary and agy-stripped arguments", () => {
  test("mcpToolsOf normalizes uppercase Gemini schema types and preserves toolSummary when declared in required", () => {
    const tools = mcpToolsOf({
      tools: [
        {
          type: "function",
          function: {
            name: "run_command",
            description: "Run a shell command",
            parameters: {
              type: "OBJECT",
              properties: {
                CommandLine: { type: "STRING" },
                WaitMsBeforeAsync: { type: "INTEGER" },
                toolSummary: { type: "STRING" },
              },
              required: ["CommandLine", "toolSummary", "WaitMsBeforeAsync"],
            },
          },
        },
        {
          type: "function",
          function: {
            name: "required_only_summary",
            description: "Requires toolSummary even without properties entry",
            parameters: {
              type: "object",
              properties: { cmd: { type: "string" } },
              required: ["cmd", "toolSummary"],
            },
          },
        },
      ],
    })
    const rc = tools.find((t) => t.name === "run_command")
    expect(rc.inputSchema.type).toBe("object")
    expect(rc.inputSchema.properties?.CommandLine?.type).toBe("string")
    expect(rc.inputSchema.properties?.toolSummary?.type).toBe("string")
    expect(rc.inputSchema.required).toEqual(["CommandLine", "WaitMsBeforeAsync"])

    const reqOnly = tools.find((t) => t.name === "required_only_summary")
    expect(reqOnly.inputSchema.properties?.toolSummary).toEqual({ type: "string" })
    expect(reqOnly.inputSchema.required).toEqual(["cmd"])
  })

  test("mcpToolsOf coerces Gemini proto3 stringified numeric bounds to Draft 2020-12 numbers", () => {
    const tools = mcpToolsOf({
      tools: [
        {
          type: "function",
          function: {
            name: "update_steps",
            description: "Update steps",
            parameters: {
              type: "OBJECT",
              properties: {
                steps: {
                  type: "ARRAY",
                  maxItems: "12",
                  items: {
                    type: "OBJECT",
                    properties: { title: { type: "STRING", minLength: "1" } },
                    required: ["title"],
                  },
                },
              },
              required: ["steps"],
            },
          },
        },
        {
          type: "function",
          function: {
            name: "write_file",
            description: "Write a file",
            parameters: {
              type: "OBJECT",
              properties: {
                Path: { type: "STRING", minLength: "1", maxLength: "-5" },
                Limit: { type: "NUMBER", minimum: "0", exclusiveMinimum: true, multipleOf: "0" },
                MergedAllOf: {
                  allOf: [
                    { type: "STRING", minLength: "2", maxLength: "20" },
                    { type: "STRING", minLength: "5", maxLength: "10" },
                  ],
                },
                MergedUnion: {
                  anyOf: [
                    { type: "string", minLength: "2", maxLength: "8" },
                    { type: "string", minLength: "4", maxLength: "12" },
                  ],
                },
                ClosedTuple: {
                  type: "ARRAY",
                  prefixItems: [{ type: "STRING" }, { type: "STRING" }, { type: "STRING" }],
                  items: false,
                  maxItems: "2",
                },
              },
              required: ["Path"],
            },
          },
        },
      ],
    })
    const updateSteps = tools.find((t) => t.name === "update_steps")
    const writeFile = tools.find((t) => t.name === "write_file")
    expect(updateSteps.inputSchema.properties.steps.maxItems).toBe(12)
    expect(updateSteps.inputSchema.properties.steps.items.properties.title.minLength).toBe(1)
    expect(writeFile.inputSchema.properties.Path.minLength).toBe(1)
    expect(writeFile.inputSchema.properties.Path.maxLength).toBeUndefined()
    expect(writeFile.inputSchema.properties.Limit.minimum).toBe(0)
    expect(writeFile.inputSchema.properties.Limit.exclusiveMinimum).toBeUndefined()
    expect(writeFile.inputSchema.properties.Limit.description).toContain("Must be > 0")
    expect(writeFile.inputSchema.properties.Limit.multipleOf).toBeUndefined()
    expect(writeFile.inputSchema.properties.MergedAllOf.minLength).toBe(5)
    expect(writeFile.inputSchema.properties.MergedAllOf.maxLength).toBe(10)
    expect(writeFile.inputSchema.properties.MergedUnion.minLength).toBe(2)
    expect(writeFile.inputSchema.properties.MergedUnion.maxLength).toBe(12)
    expect(writeFile.inputSchema.properties.ClosedTuple.maxItems).toBe(2)
  })

  test("textCalls restores missing or empty toolSummary for declared summarized tools", () => {
    const offered = new Set(["run_command", "view_file", "read"])
    const summarized = new Set(["run_command", "view_file"])
    const reply = [
      "Running now.",
      `[called run_command {"CommandLine":"pwd","WaitMsBeforeAsync":5000} as call_1]`,
      `[called view_file {"AbsolutePath":"/a.txt","toolSummary":""} as call_2]`,
      `[called read {"path":"a.txt"} as call_3]`,
    ].join("\n")
    const parsed = textCalls(reply, offered, true, summarized)
    expect(parsed).not.toBeNull()
    expect(parsed.calls.map((c) => [c.name, c.arguments])).toEqual([
      ["run_command", { CommandLine: "pwd", WaitMsBeforeAsync: 5000, toolSummary: "Run command" }],
      ["view_file", { AbsolutePath: "/a.txt", toolSummary: "view_file" }],
      ["read", { path: "a.txt" }],
    ])
  })
})

describe("noticeFailure for agy 1.5.29/1.5.30 quota and executor errors", () => {
  const onScreen = (notice) => `> hi\n\n${notice}\n────\n>\n────\n  ? for shortcuts`
  const of = (notice) => noticeFailure(screenTail(onScreen(notice)))

  test("classifies bare Usage limit reached, Quota limit reached, and upgrade-plan quota notices as 429", () => {
    expect(of("⚠ Usage limit reached. Resets in 2h15m.")).toMatchObject({
      status: 429,
      kind: "rate_limit_error",
      retryAfter: 2 * 3600 + 15 * 60,
      headers: { "Retry-After": String(2 * 3600 + 15 * 60) },
    })
    expect(of("⚠ Quota limit reached. Upgrade to a Google AI plan for higher usage limits.")).toMatchObject({
      status: 429,
      kind: "rate_limit_error",
    })
    expect(of("⚠ 5-hour usage limit reached. Resets in 4h10m.")).toMatchObject({
      status: 429,
      kind: "rate_limit_error",
      retryAfter: 4 * 3600 + 10 * 60,
    })
  })

  test("classifies status and quota notices wrapped in agent executor error prefix", () => {
    expect(of(
      "⚠ agent executor error: generating and executing: RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 1h5m.\nOutput retries exhausted after 4 attempts\nError ID: abc-1",
    )).toMatchObject({
      status: 429,
      kind: "rate_limit_error",
      retryAfter: 3900,
    })
    expect(of(
      "⚠ agent executor error: generating and executing: UNAVAILABLE (code 503): No capacity available\nError ID: abc-2",
    )).toMatchObject({
      status: 503,
      kind: "overloaded_error",
    })
    // Keeps existing negative guarantees intact
    expect(of("⚠ agent executor error: quota\nError ID: 1")).toBeNull()
    expect(of("⚠ 5-hours of work left before the usage limit reached")).toBeNull()
  })

  test("handles wrapped links under notices without dropping classification", () => {
    const wrapped = [
      "⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.",
      "Submit Appeal: https://support.google.com/accounts/contact/",
      "disabled2?hl=en&ref=agy",
      "Error ID: 11111111-2222-3333-4444-555555555555-1",
    ].join("\n")
    expect(of(wrapped)).toMatchObject({ status: 403, kind: "permission_error", noRetry: true })
  })
})

describe("retryQuotaFailure: a 429 agy retries in the turn", () => {
  const attempt = (detail) => `E1218 10:00:00.000 1 run.go:88] Run: attempt 1 failed (${detail}), retrying in 17s`
  test("a try Antigravity answered with its 429 fails the turn as a 429 with the reset it names", () => {
    expect(retryQuotaFailure(attempt("RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 45m0s."))).toMatchObject({
      status: 429,
      kind: "rate_limit_error",
      retryAfter: 45 * 60,
      message: "agy-tui: Antigravity quota or rate limit reached: RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 45m0s.",
    })
    // the bare 429, no reset named
    const bare = retryQuotaFailure(`I something else\n${attempt("RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).")}`)
    expect(bare).toMatchObject({ status: 429, kind: "rate_limit_error" })
    expect(bare.retryAfter).toBeUndefined()
  })
  test("a try that failed otherwise, or no try, fails nothing", () => {
    expect(retryQuotaFailure(attempt("transport error (Unavailable, HTTP 503): No capacity available for model gemini-3.1-pro on the server"))).toBeNull()
    expect(retryQuotaFailure("")).toBeNull()
    expect(retryQuotaFailure(undefined, true)).toBeNull()
    // a 429 line agy logged outside a try counts only while agy draws its
    // retry countdown
    const line = "E1218 10:00:00.000 1 client.go:1] RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 2h."
    expect(retryQuotaFailure(line)).toBeNull()
    expect(retryQuotaFailure(line, true)).toMatchObject({
      status: 429,
      retryAfter: 7200,
      message: "agy-tui: Antigravity quota or rate limit reached: RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 2h.",
    })
  })
})

describe("snapshot off-thread helpers", () => {
  test("exports takeSnapshotOffThread and stageSnapshotOffThread", () => {
    expect(typeof snapshotMod.takeSnapshotOffThread).toBe("function")
    expect(typeof snapshotMod.stageSnapshotOffThread).toBe("function")
  })
})

describe("seed log scanning", () => {
  test("experimented stays idempotent across repeated calls and isolates workspaces sharing a before set", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-logscan-"))
    try {
      const logDir = path.join(dir, ".gemini", "antigravity-cli", "log")
      fs.mkdirSync(logDir, { recursive: true })
      const before = new Set()
      const wsA = path.join(dir, "agy-tui-wsA")
      const wsB = path.join(dir, "agy-tui-wsB")
      const logA = path.join(logDir, "cli-a.log")
      const logB = path.join(logDir, "cli-b.log")
      fs.writeFileSync(logA, `I workspaceDirs=[${wsA}]\n`)
      fs.writeFileSync(logB, `I workspaceDirs=[${wsB}]\nI Experiments refreshed after login\n`)
      expect(experimented(dir, wsA, before)).toBe(false)
      expect(experimented(dir, wsB, before)).toBe(true)
      // Repeated calls with the same before Set remain idempotent.
      expect(experimented(dir, wsB, before)).toBe(true)
      expect(experimented(dir, wsA, before)).toBe(false)
      // Growing wsA's log with EXPERIMENTS is picked up on the next poll.
      fs.appendFileSync(logA, "I Experiments refreshed after login\n")
      expect(experimented(dir, wsA, before)).toBe(true)
      expect(experimented(dir, wsA, before)).toBe(true)
      expect(turnLog(dir, wsA, before)).toContain("Experiments refreshed after login")
      // since a mark, only what agy added after it
      const mark = logMarks(dir, wsA, before)
      expect(mark.get("cli-a.log")).toBe(fs.statSync(logA).size)
      expect(turnLog(dir, wsA, before, 256 * 1024, mark)).toBe("")
      fs.appendFileSync(logA, "E later line\n")
      expect(turnLog(dir, wsA, before, 256 * 1024, mark)).toBe("E later line\n")
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test("experimentsState distinguishes ready vs failed, ignores quoted chat text, and tracks recovery", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-expstate-"))
    try {
      const logDir = path.join(dir, ".gemini", "antigravity-cli", "log")
      fs.mkdirSync(logDir, { recursive: true })
      const before = new Set()
      const ws = path.join(dir, "agy-tui-wsExp")
      const log = path.join(logDir, "cli-exp.log")
      fs.writeFileSync(log, `I1223 05:19:21.129000 10 server.go:1] workspaceDirs=[${ws}]\n`)
      expect(experimentsState(dir, ws, before)).toBeNull()
      // Quoted chat text mentioning the marker is not agy's own glog line.
      fs.appendFileSync(log, "In the log, Experiments refreshed after login was mentioned\n")
      fs.appendFileSync(log, "I saw Experiments refreshed after login earlier\n")
      expect(experimentsState(dir, ws, before)).toBeNull()
      expect(experimented(dir, ws, before)).toBe(false)
      // Real glog failure line resolves to "failed" (and experimented() stays true).
      fs.appendFileSync(log, "W1223 05:19:25.100000 226 experiment_manager.go:115] Failed to refresh experiments: UNAVAILABLE\n")
      expect(experimentsState(dir, ws, before)).toBe("failed")
      expect(experimented(dir, ws, before)).toBe(true)
      // Repeated poll at the same file size stays "failed".
      expect(experimentsState(dir, ws, before)).toBe("failed")
      // Subsequent real glog refresh transitions the same log to "ready".
      fs.appendFileSync(log, "I1223 05:19:38.698218 226 experiment_manager.go:118] Experiments refreshed after login\n")
      expect(experimentsState(dir, ws, before)).toBe("ready")
      // Once ready, a later refresh failure never downgrades state back to "failed".
      fs.appendFileSync(log, "W1223 05:19:45.000000 226 experiment_manager.go:115] Failed to refresh experiments: UNAVAILABLE\n")
      expect(experimentsState(dir, ws, before)).toBe("ready")
      // Same check on a fresh before set where both lines are already in the file.
      expect(experimentsState(dir, ws, new Set())).toBe("ready")

      // Split-write across two polls past SCAN_OVERLAP_BYTES is still matched once complete.
      const wsSplit = path.join(dir, "agy-tui-wsSplit")
      const logSplit = path.join(logDir, "cli-split.log")
      const beforeSplit = new Set(["cli-exp.log"])
      fs.writeFileSync(logSplit, `I1223 05:19:21.129000 10 server.go:1] workspaceDirs=[${wsSplit}]\n${"I padding line\n".repeat(20)}`)
      expect(experimentsState(dir, wsSplit, beforeSplit)).toBeNull()
      fs.appendFileSync(logSplit, "I1223 05:19:38.698218 226 experiment_manager.go:118] Experiments ")
      expect(experimentsState(dir, wsSplit, beforeSplit)).toBeNull()
      fs.appendFileSync(logSplit, "refreshed after login\n")
      expect(experimentsState(dir, wsSplit, beforeSplit)).toBe("ready")
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe.skipIf(isWin)("end-to-end reliability against fake-tui-helper", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-rel-")))
  const state = path.join(tmp, "state")
  const home = path.join(state, "agy-tui", "accounts", "abcdef0123456789")
  const bin = path.join(tmp, "bin")
  const record = path.join(tmp, "record.json")
  fs.mkdirSync(bin, { recursive: true })
  const sh = (name, body) => {
    const p = path.join(bin, name)
    fs.writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return p
  }
  const agy = sh("agy-resumes", [
    `case "$1" in`,
    `  --version) echo 1.5.29 ;;`,
    `  --help) echo "Usage: agy [flags]"; echo "      --conversation string   resume a conversation by id" ;;`,
    `  *) exit 1 ;;`,
    `esac`,
  ].join("\n"))
  const helper = sh("magpie", `exec '${process.execPath}' '${path.join(import.meta.dir, "test", "fake-tui-helper.mjs")}' "$@"`)

  const saved = {}
  const setEnv = (k, v) => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const withOverrides = async (overrides, fn) => {
    const prev = {}
    for (const [k, v] of Object.entries(overrides)) {
      prev[k] = process.env[k]
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    try {
      return await fn()
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  }

  const RUN = {
    type: "function",
    function: {
      name: "run_command",
      description: "Run command",
      parameters: {
        type: "object",
        properties: {
          CommandLine: { type: "string" },
          WaitMsBeforeAsync: { type: "integer" },
          toolSummary: { type: "string" },
          explanation: { type: "string" },
          toolAction: { type: "string" },
          waitForPreviousTools: { type: "boolean" },
        },
        required: ["CommandLine", "toolSummary", "WaitMsBeforeAsync"],
      },
    },
  }
  const READ = {
    type: "function",
    function: {
      name: "read",
      description: "Read file",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
    },
  }

  beforeAll(() => {
    fs.mkdirSync(path.dirname(tokenFile(home)), { recursive: true })
    fs.writeFileSync(tokenFile(home), "")
    for (const k of Object.keys(process.env)) {
      if (k.startsWith("FAKE_TUI_")) setEnv(k, undefined)
    }
    setEnv("XDG_STATE_HOME", state)
    setEnv("MAGPIE_EXE", helper)
    setEnv("AGY_PATH", agy)
    setEnv("FAKE_TUI_RECORD", record)
    setEnv("AGY_TUI_CARRY", "0")
    setEnv("AGY_TUI_SPARES", "0")
  })
  afterAll(async () => {
    await settled()
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  const post = (body, init = {}) =>
    handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      ...init,
      body: JSON.stringify({ model: "gemini-3.1-pro-low", ...body }),
    })

  test("recovers real model toolSummary, explanation, toolAction, and waitForPreviousTools from transcript_full.jsonl even in parallel batches", async () => {
    await withOverrides({
      FAKE_TUI_CALL: JSON.stringify([
        {
          name: "run_command",
          arguments: { CommandLine: "git status", WaitMsBeforeAsync: 5000 },
          transcriptArgs: {
            CommandLine: "git status",
            WaitMsBeforeAsync: 5000,
            toolSummary: "Git status check",
            explanation: "Inspect working tree",
            toolAction: "Checking git status",
            waitForPreviousTools: true,
          },
        },
        {
          name: "read",
          arguments: { path: "README.md" },
          transcriptArgs: { path: "README.md", toolSummary: "Read readme", explanation: "Should not leak" },
        },
      ]),
    }, async () => {
      const res = await post({
        tools: [RUN, READ],
        messages: [{ role: "user", content: "check git status and read README" }],
      })
      expect(res.status).toBe(200)
      const msg = (await res.json()).choices[0].message
      expect(msg.tool_calls).toHaveLength(2)
      expect(JSON.parse(msg.tool_calls[0].function.arguments)).toEqual({
        CommandLine: "git status",
        WaitMsBeforeAsync: 5000,
        toolSummary: "Git status check",
        explanation: "Inspect working tree",
        toolAction: "Checking git status",
        waitForPreviousTools: true,
      })
      // Tool that did not declare stripped args must not receive them
      expect(JSON.parse(msg.tool_calls[1].function.arguments)).toEqual({ path: "README.md" })
    })
  }, 30_000)

  test("post-tool quota/permission error is never swallowed by Step 1 text", async () => {
    await withOverrides({
      FAKE_TUI_CALL: JSON.stringify({ name: "run_command", arguments: { CommandLine: "ls", WaitMsBeforeAsync: 5000 } }),
      FAKE_TUI_AFTER_CALL_NOTICE: "⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 3h10m.\nError ID: err-post-tool-1",
    }, async () => {
      const msgs = [{ role: "user", content: "run ls" }]
      const r1 = await post({ tools: [RUN], messages: msgs })
      expect(r1.status).toBe(200)
      const m1 = (await r1.json()).choices[0].message
      expect(m1.content).toBe("Let me look.")
      const tc = m1.tool_calls[0]

      const r2 = await post({
        tools: [RUN],
        stream: true,
        messages: [...msgs, m1, { role: "tool", tool_call_id: tc.id, content: "a.txt" }],
      })
      const { events } = await readStream(r2)
      const errEv = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e)).find((e) => e.error)
      expect(errEv?.error).toMatchObject({
        type: "rate_limit_error",
        status: 429,
        resets_in_seconds: 3 * 3600 + 10 * 60,
      })
    })
  }, 30_000)

  test("tui-helper runtime error after replyAll fails immediately instead of hanging", async () => {
    await withOverrides({
      FAKE_TUI_CALL: JSON.stringify({ name: "run_command", arguments: { CommandLine: "ls", WaitMsBeforeAsync: 5000 } }),
      FAKE_TUI_AFTER_CALL_DROP: "1",
      AGY_TUI_TURN_TIMEOUT_MS: "20000",
    }, async () => {
      const msgs = [{ role: "user", content: "run ls" }]
      const r1 = await post({ tools: [RUN], messages: msgs })
      const m1 = (await r1.json()).choices[0].message
      const tc = m1.tool_calls[0]

      const t0 = Date.now()
      const r2 = await post({
        tools: [RUN],
        stream: true,
        messages: [...msgs, m1, { role: "tool", tool_call_id: tc.id, content: "a.txt" }],
      })
      const { events } = await readStream(r2)
      const elapsed = Date.now() - t0
      expect(elapsed).toBeLessThan(5_000)
      const errEv = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e)).find((e) => e.error)
      expect(errEv?.error?.status).toBe(502)
      expect(errEv?.error?.message).toMatch(/result: no call/)
    })
  }, 30_000)

  test("drifted screen with a quota notice fails promptly with 429 instead of hanging", async () => {
    await withOverrides({
      FAKE_TUI_DRIFT_NOTICE: "⚠ Quota limit reached. Resets in 1h0m.\nError ID: drift-429",
      AGY_TUI_STILL_MS: "500",
      AGY_TUI_TURN_TIMEOUT_MS: "20000",
    }, async () => {
      const t0 = Date.now()
      const res = await post({ stream: true, messages: [{ role: "user", content: "hi" }] })
      const { events } = await readStream(res)
      expect(Date.now() - t0).toBeLessThan(5_000)
      const errEv = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e)).find((e) => e.error)
      expect(errEv?.error).toMatchObject({ type: "rate_limit_error", status: 429, resets_in_seconds: 3600 })
    })
  }, 30_000)

  test("drifted screen with an unrecognized future quota notice falls back to turn log and fails promptly with 429", async () => {
    await withOverrides({
      FAKE_TUI_DRIFT_NOTICE: "⚠ Brand new future plan limit banner.\nLearn more in settings\nError ID: drift-future-429",
      FAKE_TUI_DRIFT_LOG: "E1218 04:52:58.722683 968 errorreport.go:271] RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 2h15m0s.",
      AGY_TUI_STILL_MS: "500",
      AGY_TUI_TURN_TIMEOUT_MS: "20000",
    }, async () => {
      const t0 = Date.now()
      const res = await post({ stream: true, messages: [{ role: "user", content: "hi" }] })
      const { events } = await readStream(res)
      expect(Date.now() - t0).toBeLessThan(5_000)
      const errEv = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e)).find((e) => e.error)
      expect(errEv?.error).toMatchObject({ type: "rate_limit_error", status: 429, resets_in_seconds: 2 * 3600 + 15 * 60 })
    })
  }, 30_000)

  test("a 429 agy logged before the message doesn't make an unrecognized drifted notice a 429", async () => {
    await withOverrides({
      FAKE_TUI_DRIFT_NOTICE: "⚠ Brand new future plan limit banner.\nLearn more in settings\nError ID: drift-old-429",
      FAKE_TUI_LOG: "E1218 04:52:58.722683 968 errorreport.go:271] RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 2h15m0s.",
      AGY_TUI_STILL_MS: "500",
      AGY_TUI_IDLE_TIMEOUT_MS: "3000",
      AGY_TUI_STREAM_IDLE_TIMEOUT_MS: "3000",
      AGY_TUI_TURN_TIMEOUT_MS: "20000",
    }, async () => {
      const res = await post({ stream: true, messages: [{ role: "user", content: "hi" }] })
      const { events } = await readStream(res)
      const errEv = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e)).find((e) => e.error)
      expect(errEv?.error?.status).not.toBe(429)
    })
  }, 30_000)

  test("turn stuck with zero progress hits AGY_TUI_IDLE_TIMEOUT_MS with status 504 before turnTimeout", async () => {
    await withOverrides({
      FAKE_TUI_HANG: "1",
      AGY_TUI_IDLE_TIMEOUT_MS: "1200",
      AGY_TUI_TURN_TIMEOUT_MS: "20000",
    }, async () => {
      const t0 = Date.now()
      const res = await post({ stream: true, messages: [{ role: "user", content: "hang forever" }] })
      const { events } = await readStream(res)
      const elapsed = Date.now() - t0
      expect(elapsed).toBeLessThan(6_000)
      const errEv = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e)).find((e) => e.error)
      expect(errEv?.error?.status).toBe(504)
    })
  }, 30_000)

  // CNYellowMaster on X (agy-tui 0.1.86): Gemini's quota spent, agy
  // retried Antigravity's 429 drawing only "Model unavailable (attempt
  // X/9), retrying in …", and the turn waited out its 4-minute idle
  // timeout: clients gave up (499) and one got a 504 after 248s. The try
  // agy logs ends the turn with the 429 at once, so magpie asks another
  // account.
  const QUOTA_TRY = "E1218 10:00:00.000 1 run.go:88] Run: attempt 1 failed (RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 45m0s.), retrying in 17s"
  test("a 429 agy retries ends the turn with the 429 in seconds, not at the idle timeout", async () => {
    await withOverrides({
      FAKE_TUI_RETRYING: "1",
      FAKE_TUI_RETRY_LOG: JSON.stringify([QUOTA_TRY]),
      AGY_TUI_IDLE_TIMEOUT_MS: "25000",
      AGY_TUI_STREAM_IDLE_TIMEOUT_MS: "25000",
      AGY_TUI_TURN_TIMEOUT_MS: "60000",
    }, async () => {
      const t0 = Date.now()
      const res = await post({ stream: true, messages: [{ role: "user", content: "gemini with its quota spent" }] })
      const { events } = await readStream(res)
      const elapsed = Date.now() - t0
      // the idle timeout is 25s: well under it is the log's try, with room
      // for the fake agy's start on a loaded runner
      expect(elapsed).toBeLessThan(15_000)
      const errEv = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e)).find((e) => e.error)
      expect(errEv?.error).toMatchObject({ type: "rate_limit_error", status: 429, resets_in_seconds: 45 * 60 })
      expect(errEv.error.message).toContain("exhausted your capacity on this model")

      const t1 = Date.now()
      const plain = await post({ messages: [{ role: "user", content: "gemini with its quota spent, not streamed" }] })
      expect(Date.now() - t1).toBeLessThan(15_000)
      expect(plain.status).toBe(429)
      expect(plain.headers.get("retry-after")).toBe(String(45 * 60))
    })
  }, 60_000)

  test("a 429 agy logged before the message isn't the turn's: the turn still ends at its idle timeout", async () => {
    await withOverrides({
      FAKE_TUI_RETRYING: "1",
      FAKE_TUI_LOG: QUOTA_TRY,
      AGY_TUI_IDLE_TIMEOUT_MS: "3000",
      AGY_TUI_STREAM_IDLE_TIMEOUT_MS: "3000",
      AGY_TUI_TURN_TIMEOUT_MS: "30000",
    }, async () => {
      const res = await post({ stream: true, messages: [{ role: "user", content: "an old 429 in the log" }] })
      const { events } = await readStream(res)
      const errEv = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e)).find((e) => e.error)
      expect(errEv?.error?.status).toBe(504)
    })
  }, 30_000)

  test("mid-stream stall hits AGY_TUI_STREAM_IDLE_TIMEOUT_MS with status 504", async () => {
    await withOverrides({
      FAKE_TUI_STREAM: JSON.stringify(["part 1 ", "part 2 ", "part 3"]),
      FAKE_TUI_STREAM_STALL_AT: "1",
      AGY_TUI_STREAM_IDLE_TIMEOUT_MS: "1200",
      AGY_TUI_IDLE_TIMEOUT_MS: "20000",
      AGY_TUI_TURN_TIMEOUT_MS: "20000",
    }, async () => {
      const t0 = Date.now()
      const res = await post({ stream: true, messages: [{ role: "user", content: "stream then stall" }] })
      const { events } = await readStream(res)
      const elapsed = Date.now() - t0
      expect(elapsed).toBeLessThan(6_000)
      const parsed = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e))
      expect(parsed.some((e) => e.choices?.[0]?.delta?.content?.includes("part 1"))).toBe(true)
      const errEv = parsed.find((e) => e.error)
      expect(errEv?.error?.status).toBe(504)
    })
  }, 30_000)

  test("a live agy is progress: a turn whose screen keeps drawing while its store stays still is not cut at the stream idle timeout, and a dead one is (#2611)", async () => {
    // agy at work: it writes a large tool call (or thinks long), so nothing
    // reaches its store, while its TUI keeps drawing (#2611)
    await withOverrides({
      FAKE_TUI_STREAM: JSON.stringify(["part 1 "]),
      FAKE_TUI_SPIN_MS: "3000",
      AGY_TUI_STREAM_IDLE_TIMEOUT_MS: "1200",
      AGY_TUI_IDLE_TIMEOUT_MS: "20000",
      AGY_TUI_TURN_TIMEOUT_MS: "20000",
    }, async () => {
      const t0 = Date.now()
      const res = await post({ stream: true, messages: [{ role: "user", content: "stream then keep working" }] })
      const { events } = await readStream(res)
      const elapsed = Date.now() - t0
      const parsed = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e))
      expect(parsed.some((e) => e.choices?.[0]?.delta?.content?.includes("part 1"))).toBe(true)
      // agy drew all the time: the turn is not cut, and it waits the spin out
      expect(parsed.find((e) => e.error)).toBeUndefined()
      expect(elapsed).toBeGreaterThan(2_500)
    })
    // agy dead: nothing is drawn any more and its store stays as it was
    await withOverrides({
      FAKE_TUI_STREAM: JSON.stringify(["part 1 "]),
      FAKE_TUI_STREAM_STALL_AT: "1",
      AGY_TUI_STREAM_IDLE_TIMEOUT_MS: "1200",
      AGY_TUI_IDLE_TIMEOUT_MS: "1200",
      AGY_TUI_TURN_TIMEOUT_MS: "20000",
    }, async () => {
      const t0 = Date.now()
      const res = await post({ stream: true, messages: [{ role: "user", content: "stream then go dead" }] })
      const { events } = await readStream(res)
      const elapsed = Date.now() - t0
      // the turn timeout is 20s, so under 15s means the turn was cut by the
      // idle timeout and not by the turn timeout. The wall clock is left
      // room: the fake agy boots first, and a loaded runner is slower.
      expect(elapsed).toBeLessThan(15_000)
      const parsed = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e))
      const errEv = parsed.find((e) => e.error)
      expect(errEv?.error?.status).toBe(504)
      expect(errEv?.error?.message).toMatch(/no (stream )?progress in 1s/)
    })
    // agy stuck retrying ("Model unavailable (attempt 3/9), retrying in 1m4s..."),
    // even when alternating brief "Working..." frames between retry attempts:
    // once retrying is seen in a step, drawnAt stays latched until real progress
    // arrives and the turn is still cut at streamIdleTimeout
    await withOverrides({
      FAKE_TUI_STREAM: JSON.stringify(["part 1 "]),
      FAKE_TUI_SPIN_MS: "20000",
      FAKE_TUI_SPIN_TEXTS: JSON.stringify([
        "Model unavailable (attempt 3/9), retrying in 1m4s...",
        "Working...",
      ]),
      AGY_TUI_STREAM_IDLE_TIMEOUT_MS: "1200",
      AGY_TUI_IDLE_TIMEOUT_MS: "1200",
      AGY_TUI_TURN_TIMEOUT_MS: "20000",
    }, async () => {
      const t0 = Date.now()
      const res = await post({ stream: true, messages: [{ role: "user", content: "stream then stuck retrying" }] })
      const { events } = await readStream(res)
      const elapsed = Date.now() - t0
      expect(elapsed).toBeLessThan(15_000)
      const parsed = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e))
      const errEv = parsed.find((e) => e.error)
      expect(errEv?.error?.status).toBe(504)
      expect(errEv?.error?.message).toMatch(/no (stream )?progress in 1s/)
    })
  }, 30_000)

  test("slash commands in user prompts are defused with U+2060 before pasting and restored in tool-call arguments", async () => {
    const prompt = "finish the task\n/goal\nuse /plan and /learn ; keep /path/to/goal and /goal. untouched"
    await withOverrides({
      FAKE_TUI_CALL: JSON.stringify({
        name: "write_note",
        arguments: { text: `run /\u2060goal then /\u2060plan`, nested: [`/\u2060learn`] },
      }),
    }, async () => {
      const res = await post({
        messages: [{ role: "user", content: prompt }],
        tools: [{
          type: "function",
          function: {
            name: "write_note",
            description: "Write a note",
            parameters: { type: "object", properties: { text: { type: "string" } } },
          },
        }],
      })
      expect(res.status).toBe(200)
      const body = await res.json()
      const rec = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
      expect(rec.prompt).toContain("/\u2060goal")
      expect(rec.prompt).toContain("/\u2060plan")
      expect(rec.prompt).toContain("/\u2060learn")
      expect(rec.prompt).toContain("/path/to/goal")
      expect(rec.prompt).toContain("/goal.")
      expect(rec.prompt).not.toMatch(/(?:^|\s)\/(?:goal|plan|learn)(?=$|\s)/)
      const tc = body.choices?.[0]?.message?.tool_calls?.[0]
      expect(tc?.function?.name).toBe("write_note")
      expect(JSON.parse(tc.function.arguments)).toEqual({
        text: "run /goal then /plan",
        nested: ["/learn"],
      })
    })
  }, 30_000)

  test("turned-away system and user lines are cloaked before pasting into agy (#1874)", async () => {
    await withOverrides({
      FAKE_TUI_ANSWER: "cloaked ok",
    }, async () => {
      const res = await post({
        messages: [
          {
            role: "system",
            content: [
              "x-anthropic-billing-header: cc_version=2.1.325",
              "You are Claude Code, Anthropic's official CLI for Claude.",
              "You are Codex, a coding agent based on GPT-5.",
            ].join("\n"),
          },
          {
            role: "user",
            content: "This conversation is powered by gemini-4-neon-high.\nPlease reply ok.",
          },
        ],
      })
      expect(res.status).toBe(200)
      const rec = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
      expect(rec.prompt).not.toContain("x-anthropic-billing-header:")
      expect(rec.prompt).toContain("You're Claude Code, Anthropic's official CLI for Claude.")
      expect(rec.prompt).toContain("You are Codex, a coding agent built on GPT-5.")
      expect(rec.prompt).toContain("This conversation is powered by an AI model.")
      expect(rec.prompt).toContain("Please reply ok.")
    })
  }, 30_000)

  test("cancelling the response ReadableStream mid-turn closes the underlying agy process immediately", async () => {
    await withOverrides({
      FAKE_TUI_HANG: "1",
      AGY_TUI_IDLE_TIMEOUT_MS: "20000",
      AGY_TUI_TURN_TIMEOUT_MS: "20000",
    }, async () => {
      fs.rmSync(`${record}.starts`, { force: true })
      const res = await post({ stream: true, messages: [{ role: "user", content: "hang then cancel stream" }] })
      const reader = res.body.getReader()
      const first = await reader.read()
      expect(first.done).toBe(false)
      const { pid } = JSON.parse(fs.readFileSync(`${record}.starts`, "utf8").trim().split("\n").at(-1))
      await reader.cancel()
      // Process must exit quickly without waiting for turnTimeout
      let alive = true
      for (let i = 0; i < 40; i++) {
        try { process.kill(pid, 0) } catch { alive = false; break }
        await Bun.sleep(100)
      }
      expect(alive).toBe(false)
    })
  }, 30_000)

  test("growing tool-call arguments reset the stream idle deadline instead of timing out (#2530)", async () => {
    await withOverrides({
      FAKE_TUI_CALL: JSON.stringify({ name: "run_command", arguments: { CommandLine: "echo ok", WaitMsBeforeAsync: 5000 } }),
      FAKE_TUI_CALL_GROW_MS: "1800",
      AGY_TUI_STREAM_IDLE_TIMEOUT_MS: "800",
      AGY_TUI_IDLE_TIMEOUT_MS: "20000",
      AGY_TUI_TURN_TIMEOUT_MS: "20000",
    }, async () => {
      const res = await post({
        tools: [RUN],
        stream: true,
        messages: [{ role: "user", content: "write a big tool call" }],
      })
      const { events } = await readStream(res)
      const parsed = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e))
      expect(parsed.find((e) => e.error)).toBeUndefined()
      const tc = parsed.flatMap((e) => e.choices?.[0]?.delta?.tool_calls ?? [])
      expect(tc.length).toBeGreaterThan(0)
      expect(tc[0].function.name).toBe("run_command")
    })
  }, 30_000)

  test("log fallback classifies generic Output retries exhausted as 429 when agy log records RESOURCE_EXHAUSTED", async () => {
    await withOverrides({
      FAKE_TUI_CALL: JSON.stringify({ name: "run_command", arguments: { CommandLine: "ls", WaitMsBeforeAsync: 5000 } }),
      FAKE_TUI_LOG: "E1214 14:29:10.000 1 client.go:1] RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 45m0s.",
      FAKE_TUI_AFTER_CALL_NOTICE: "⚠ agent executor error: model stream error: EOF\nOutput retries exhausted after 4 attempts\nError ID: err-claude-80s",
    }, async () => {
      const msgs = [{ role: "user", content: "run ls on claude" }]
      const r1 = await post({ tools: [RUN], messages: msgs })
      const m1 = (await r1.json()).choices[0].message
      const tc = m1.tool_calls[0]

      const r2 = await post({
        tools: [RUN],
        stream: true,
        messages: [...msgs, m1, { role: "tool", tool_call_id: tc.id, content: "a.txt" }],
      })
      const { events } = await readStream(r2)
      const errEv = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e)).find((e) => e.error)
      expect(errEv?.error).toMatchObject({
        type: "rate_limit_error",
        status: 429,
        resets_in_seconds: 45 * 60,
      })
    })
  }, 30_000)
})
