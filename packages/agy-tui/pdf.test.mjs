import { afterAll, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  AGY_DENIED,
  AGY_DENIED_WITH_PDF,
  OFFICE_TYPES,
  PDF_MAX_BYTES,
  PDF_MAX_COUNT,
  PDF_TYPE,
  handle,
  modelEntry,
  pdfDenyRules,
  seedSteps,
  settled,
  stagePdfs,
  tokenFile,
  turnOf,
} from "./index.mjs"
import { TOOL_GATE_PATH } from "./default-agent.mjs"

// these start processes, which take longer than bun's 5 s on a busy machine
setDefaultTimeout(30_000)

const isWin = process.platform === "win32"
const SAMPLE_PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n")
const SAMPLE_B64 = SAMPLE_PDF.toString("base64")
const SAMPLE_SHA = createHash("sha256").update(SAMPLE_PDF).digest("hex")

function runGate(args, payload) {
  const res = spawnSync(process.execPath, [TOOL_GATE_PATH, ...args], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  })
  expect(res.status).toBe(0)
  return JSON.parse(res.stdout)
}

describe("tool-gate.mjs PDF path sandboxing", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-pdf-gate-")))
  const ws = path.join(tmp, "ws")
  const att = path.join(ws, "attachments")
  const validPdf = path.join(att, `${SAMPLE_SHA}.pdf`)
  const plainFile = path.join(att, "notes.pdf")
  const secretFile = path.join(ws, "secret.txt")
  const outsidePdf = path.join(tmp, `${SAMPLE_SHA}.pdf`)
  const symlinkPdf = path.join(att, `${"a".repeat(64)}.pdf`)
  const hardlinkPdf = path.join(att, `${"b".repeat(64)}.pdf`)
  const symlinkDir = path.join(ws, "symlink-att")

  beforeAll(() => {
    fs.mkdirSync(att, { recursive: true, mode: 0o700 })
    fs.writeFileSync(validPdf, SAMPLE_PDF, { mode: 0o600 })
    fs.writeFileSync(plainFile, SAMPLE_PDF, { mode: 0o600 })
    fs.writeFileSync(secretFile, "SECRET\n", { mode: 0o600 })
    fs.writeFileSync(outsidePdf, SAMPLE_PDF, { mode: 0o600 })
    if (!isWin) {
      fs.symlinkSync(secretFile, symlinkPdf)
      fs.linkSync(secretFile, hardlinkPdf)
      fs.symlinkSync(att, symlinkDir)
    }
  })

  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  test("allows read_file and view_file ONLY for regular <sha256>.pdf inside --pdf-dir", () => {
    const ok1 = runGate([`--pdf-dir=${att}`], {
      hookEventName: "PreToolUse",
      toolCall: { name: "read_file", args: { Path: validPdf, StartLine: 1, EndLine: 50, toolSummary: "Read attached PDF" } },
    })
    expect(ok1).toEqual({ decision: "allow" })

    const ok2 = runGate([`--pdf-dir=${att}`], {
      hookEventName: "PreToolUse",
      toolCall: { name: "view_file", args: { AbsolutePath: validPdf } },
    })
    expect(ok2).toEqual({ decision: "allow" })

    if (!isWin) {
      const okUri = runGate([`--pdf-dir=${att}`], {
        hookEventName: "PreToolUse",
        toolCall: { name: "read_file", args: { Path: `file://${validPdf}` } },
      })
      expect(okUri).toEqual({ decision: "allow" })
    }
  })

  test("denies read_file without --pdf-dir even for a valid staged PDF", () => {
    const res = runGate([], {
      hookEventName: "PreToolUse",
      toolCall: { name: "read_file", args: { Path: validPdf } },
    })
    expect(res.decision).toBe("deny")
  })

  test("blocks non-sha256 filenames, traversal, outside paths, symlinks, case-smuggling, and extra args", () => {
    const cases = [
      // Arbitrary filename inside attachments/
      { name: "read_file", args: { Path: plainFile } },
      // File in parent ws directory
      { name: "read_file", args: { Path: secretFile } },
      // File outside ws with matching sha256 filename
      { name: "read_file", args: { Path: outsidePdf } },
      // Path traversal
      { name: "read_file", args: { Path: `${att}/../secret.txt` } },
      { name: "read_file", args: { Path: `${att}/../${path.basename(outsidePdf)}` } },
      // Percent-encoded traversal & double-encoding via file://
      { name: "read_file", args: { Path: `file://${att}/..%2fsecret.txt` } },
      { name: "read_file", args: { Path: `file://${att}/%2e%2e/secret.txt` } },
      { name: "read_file", args: { Path: `file://${att}/%252e%252e/secret.txt` } },
      { name: "read_file", args: { Path: `file://evil.example${validPdf}` } },
      // Case-smuggling duplicate keys
      { name: "read_file", args: { Path: validPdf, path: secretFile } },
      // Unknown argument key
      { name: "read_file", args: { Path: validPdf, extra: true } },
      // Non-integer metadata
      { name: "read_file", args: { Path: validPdf, StartLine: "1" } },
      // Disallowed tools even with valid PDF path
      { name: "write_file", args: { Path: validPdf } },
      { name: "run_command", args: { CommandLine: `cat ${validPdf}` } },
    ]
    if (!isWin) {
      // Symlink and hardlink inside attachments/ pointing to secret.txt
      cases.push({ name: "read_file", args: { Path: symlinkPdf } })
      cases.push({ name: "read_file", args: { Path: hardlinkPdf } })
    }
    for (const toolCall of cases) {
      const res = runGate([`--pdf-dir=${att}`], { hookEventName: "PreToolUse", toolCall })
      expect(res.decision).toBe("deny")
    }
    if (!isWin) {
      // Symlinked --pdf-dir itself is rejected
      const resDir = runGate([`--pdf-dir=${symlinkDir}`], {
        hookEventName: "PreToolUse",
        toolCall: { name: "read_file", args: { Path: path.join(symlinkDir, `${SAMPLE_SHA}.pdf`) } },
      })
      expect(resDir.decision).toBe("deny")
    }
  })
})

describe("turnOf and stagePdfs for PDFs", () => {
  test("extracts inline PDFs from Chat file, Responses input_file, and AI SDK file shapes without polluting media", () => {
    const shapes = [
      { type: "file", file: { filename: "report [v1]\n.pdf", file_data: `data:application/pdf;base64,${SAMPLE_B64}` } },
      { type: "input_file", filename: "invoice.pdf", file_data: `data:application/pdf;base64,${SAMPLE_B64}` },
      { type: "file", data: SAMPLE_B64, mediaType: "application/pdf" },
    ]
    for (const part of shapes) {
      const t = turnOf([{ role: "user", content: [{ type: "text", text: "Summarize." }, part] }])
      expect(t.media).toEqual([])
      expect(t.pdfs).toHaveLength(1)
      expect(t.pdfs[0].type).toBe(PDF_TYPE)
      expect(t.pdfs[0].hash).toBe(SAMPLE_SHA)
      expect(t.prompt).toContain(t.pdfs[0].placeholder)
    }

    // Filename sanitization removes brackets/newlines/control chars
    const t0 = turnOf([{ role: "user", content: [{ type: "text", text: "Hi" }, shapes[0]] }])
    expect(t0.pdfs[0].filename).toBe("report v1.pdf")
    expect(t0.pdfs[0].filename).not.toMatch(/[\[\]\n\r]/)
  })

  test("rejects oversized PDFs and > PDF_MAX_COUNT PDFs in one message", () => {
    const big = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(PDF_MAX_BYTES)]).toString("base64")
    expect(() => turnOf([{ role: "user", content: [{ type: "file", file: { file_data: `data:application/pdf;base64,${big}` } }] }]))
      .toThrow(/agy takes up to 20 MB of one/)

    const many = Array.from({ length: PDF_MAX_COUNT + 1 }, () => ({
      type: "file",
      file: { file_data: `data:application/pdf;base64,${SAMPLE_B64}` },
    }))
    expect(() => turnOf([{ role: "user", content: many }])).toThrow(/too many PDFs/)
  })

  test("older turns' PDFs (including malformed, oversized, and URL-only) degrade without poisoning later turns", () => {
    const big = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(PDF_MAX_BYTES)]).toString("base64")
    for (const badPart of [
      { type: "file", file: { filename: "old.pdf", file_data: `data:application/pdf;base64,${SAMPLE_B64}` } },
      { type: "file", file: { filename: "spaced.pdf", file_data: `data: application/pdf;base64,${SAMPLE_B64}` } },
      { type: "file", file: { filename: "spaced-corrupt.pdf", file_data: "data: application/pdf;base64,bm90LWEtcGRm" } },
      { type: "file", file: { filename: "corrupt.pdf", file_data: "data:application/pdf;base64,bm90LWEtcGRm" } },
      { type: "file", file: { filename: "huge.pdf", file_data: `data:application/pdf;base64,${big}` } },
      { type: "file", file: { filename: "link.pdf", file_url: "https://example.invalid/doc.pdf" } },
    ]) {
      const t = turnOf([
        { role: "user", content: [{ type: "text", text: "read" }, badPart] },
        { role: "assistant", content: "Done." },
        { role: "user", content: "follow up" },
      ])
      expect(t.pdfs).toBeUndefined()
      expect(t.prompt).toContain("[an earlier PDF, not attached again]")
    }
  })

  test("stagePdfs treats $& / $$ in filename literally and seedSteps never leaks placeholders into persisted steps", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-stage-pdf-")))
    try {
      const t = turnOf([{ role: "user", content: [{ type: "text", text: "Check it." }, { type: "file", file: { filename: "q4$&$$.pdf", file_data: `data:application/pdf;base64,${SAMPLE_B64}` } }] }])
      const att = path.join(dir, "attachments")
      const finalPrompt = stagePdfs(att, t.pdfs, t.prompt)
      const staged = path.join(att, `${SAMPLE_SHA}.pdf`)
      expect(fs.existsSync(staged)).toBe(true)
      expect(Buffer.compare(fs.readFileSync(staged), SAMPLE_PDF)).toBe(0)
      expect(finalPrompt).not.toContain(t.pdfs[0].placeholder)
      expect(finalPrompt).toContain(`[The user attached a PDF (q4$&$$.pdf): ${staged}. Read it with read_file before answering.]`)

      // When a long message with a PDF is chunked by seedSteps, earlier steps never retain raw placeholders
      const longText = "x".repeat(500)
      const seeded = seedSteps([{
        role: "user",
        content: [
          { type: "file", file: { filename: "early.pdf", file_data: `data:application/pdf;base64,${SAMPLE_B64}` } },
          { type: "text", text: longText },
        ],
      }], 200)
      expect(seeded.pdfs).toHaveLength(1)
      expect(seeded.steps.length).toBeGreaterThan(0)
      for (const s of seeded.steps) {
        expect(s.text).not.toContain("__MAGPIE_PDF_")
      }
      const seededPrompt = stagePdfs(att, seeded.pdfs, seeded.prompt)
      expect(seededPrompt).toContain(staged)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test("pdfDenyRules uses official directory syntax without /* and never denies an ancestor of pdfDir", () => {
    const ws = "/tmp/agy-tui-abc123"
    const pdfDir = "/tmp/agy-tui-abc123/attachments"
    const rules = pdfDenyRules(ws, pdfDir, "/Users/tester/.local/state/magpie/acc", null, "darwin")
    expect(rules).toContain("write_file(*)")
    expect(rules).toContain("command(*)")
    expect(rules).toContain("execute_url(*)")
    expect(rules).toContain("read_file(/tmp/agy-tui-abc123/.agents)")
    expect(rules).toContain("read_file(/tmp/agy-tui-abc123/AGENTS.md)")
    expect(rules).toContain("read_file(/etc)")
    expect(rules.some((r) => r.includes("/*"))).toBe(false)
    // Windows strips drive letters and converts backslashes per Antigravity permissions.md,
    // and denies sensitive home subdirs + Windows system roots when %TEMP% lives under %USERPROFILE%
    const winRules = pdfDenyRules(
      "C:\\Users\\alice\\AppData\\Local\\Temp\\agy-tui-1",
      "C:\\Users\\alice\\AppData\\Local\\Temp\\agy-tui-1\\attachments",
      "C:\\Users\\alice\\state\\acc",
      null,
      "win32",
      "C:\\Users\\alice",
    )
    expect(winRules).toContain("read_file(/Users/alice/AppData/Local/Temp/agy-tui-1/.agents)")
    expect(winRules).toContain("read_file(/Users/alice/state/acc)")
    expect(winRules).toContain("read_file(/Users/alice/.ssh)")
    expect(winRules).toContain("read_file(/Users/alice/.aws)")
    expect(winRules).toContain("read_file(/Users/alice/AppData/Roaming)")
    expect(winRules).toContain("read_file(/Windows)")
    expect(winRules).not.toContain("read_file(/Users/alice)")

    // When pdfDir sits inside hostHome on POSIX (e.g. TMPDIR=~/tmp), corridor sibling entries are denied
    const simHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-simhome-")))
    try {
      const simWs = path.join(simHome, "tmp", "agy-tui-x")
      const simAtt = path.join(simWs, "attachments")
      fs.mkdirSync(simAtt, { recursive: true })
      fs.mkdirSync(path.join(simHome, "secrets"), { recursive: true })
      fs.mkdirSync(path.join(simHome, "tmp", "other-session"), { recursive: true })
      const corrRules = pdfDenyRules(simWs, simAtt, path.join(simHome, "acc"), null, process.platform, simHome)
      expect(corrRules).toContain(`read_file(${path.join(simHome, "secrets")})`)
      expect(corrRules).toContain(`read_file(${path.join(simHome, "tmp", "other-session")})`)
      expect(corrRules).toContain(`read_file(${path.join(simHome, ".ssh")})`)
      expect(corrRules).not.toContain(`read_file(${simHome})`)
      expect(corrRules).not.toContain(`read_file(${simAtt})`)
    } finally {
      fs.rmSync(simHome, { recursive: true, force: true })
    }
  })

  test("modelEntry advertises pdf=true for gemini-* and pdf=false for claude-*", () => {
    expect(modelEntry({ id: "gemini-4-neon", name: "Gemini 4 Neon" }).capabilities.input.pdf).toBe(true)
    expect(modelEntry({ id: "claude-opus-5-5", name: "Claude Opus 5.5" }).capabilities.input.pdf).toBe(false)
  })
})

describe.skipIf(isWin)("handle() end-to-end PDF staging and least-privilege permissions", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-pdf-e2e-"))
  const home = path.join(tmp, "home")
  const state = path.join(tmp, "state")
  const record = path.join(tmp, "record.json")
  const fakeScript = fileURLToPath(new URL("./test/fake-tui-helper.mjs", import.meta.url))
  const helper = path.join(tmp, "magpie")
  const agy = path.join(tmp, "agy")
  const saved = {}

  const setEnv = (k, v) => {
    if (!(k in saved)) saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }

  beforeAll(() => {
    fs.writeFileSync(helper, `#!/bin/sh\nexec '${process.execPath}' '${fakeScript}' "$@"\n`, { mode: 0o755 })
    fs.writeFileSync(agy, `#!/bin/sh\n[ "$1" = "--version" ] && echo 1.5.31 && exit 0\n[ "$1" = "--help" ] && echo "--conversation --settings" && exit 0\nexit 0\n`, { mode: 0o755 })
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

  test("refuses PDF for non-Gemini model with 400 X-Magpie-Shape-Refused before starting agy", async () => {
    fs.rmSync(record, { force: true })
    const res = await handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "claude-opus-5-5",
        messages: [{ role: "user", content: [{ type: "text", text: "Read." }, { type: "file", file: { filename: "a.pdf", file_data: `data:application/pdf;base64,${SAMPLE_B64}` } }] }],
      }),
    })
    expect(res.status).toBe(400)
    expect(res.headers.get("X-Magpie-Shape-Refused")).toBe("1")
    expect(await res.text()).toMatch(/takes no PDF; a Gemini model does/)
    expect(fs.existsSync(record)).toBe(false)
  })

  test("stages PDF for Gemini with scoped read_file allow + AGY_DENIED_WITH_PDF, and keeps normal turns fully locked", async () => {
    // 1. PDF turn on Gemini
    fs.rmSync(record, { force: true })
    const resPdf = await handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-neon",
        messages: [{ role: "user", content: [{ type: "text", text: "Summarize." }, { type: "file", file: { filename: "spec.pdf", file_data: `data:application/pdf;base64,${SAMPLE_B64}` } }] }],
      }),
    })
    expect(resPdf.status).toBe(200)
    const recPdf = JSON.parse(fs.readFileSync(record, "utf8"))
    const settingsPdf = JSON.parse(recPdf.args[recPdf.args.indexOf("--settings") + 1])
    const expectedAtt = path.join(recPdf.dir, "attachments")
    expect(settingsPdf.permissions.allow).toEqual([`read_file(${expectedAtt})`])
    expect(settingsPdf.permissions.deny).toEqual(expect.arrayContaining([
      ...AGY_DENIED_WITH_PDF,
      `read_file(${path.join(recPdf.dir, ".agents")})`,
      `read_file(${path.join(recPdf.dir, "AGENTS.md")})`,
    ]))
    expect(settingsPdf.permissions.deny).not.toContain("read_file(*)")
    // fake-tui-helper invokes the PreToolUse hook with run_command: must still be denied!
    expect(recPdf.hook[0].decision).toBe("deny")
    expect(recPdf.hooks).toContain(`--pdf-dir=${expectedAtt}`)
    expect(recPdf.agentsMd).toContain(`except read_file, which is enabled only to read the attached document files under ${expectedAtt}`)
    const replyPdf = await resPdf.json()
    expect(replyPdf.choices[0].message.content).toBe("the fake's answer")

    // without tools nothing is said of agy's restart notice; with the user's
    // tools the same document text says it isn't about them
    const readsOnly = `is turned off in this session except read_file, which is enabled only to read the attached document files under ${expectedAtt}. Read any attached document with read_file before answering.`
    expect(recPdf.agentsMd).toBe(`Answer in text. Every tool ${readsOnly}\n`)
    fs.rmSync(record, { force: true })
    const resTools = await handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-neon",
        messages: [{ role: "user", content: [{ type: "text", text: "Summarize, with tools." }, { type: "file", file: { filename: "spec.pdf", file_data: `data:application/pdf;base64,${SAMPLE_B64}` } }] }],
        tools: [{ type: "function", function: { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } } }],
      }),
    })
    expect(resTools.status).toBe(200)
    await resTools.text()
    const recTools = JSON.parse(fs.readFileSync(record, "utf8"))
    expect(recTools.agentsMd).toBe(`agy's own tools are turned off in this session except read_file, which is enabled only to read the attached document files under ${path.join(recTools.dir, "attachments")}. Read any attached document with read_file before answering. The user's tools are given to you as mcp_tools_<name>: each is the tool the conversation calls <name>, run on the user's computer. Call them when the task needs one. A notice that your subagents and background tasks have been stopped due to a server restart is about agy's own process only: the user's tools, and any work started with them, were not stopped by it, so don't stop or start any of that work again because of it.\n`)

    // 2. Normal text turn on Gemini: read_file(*) stays denied and no --pdf-dir
    fs.rmSync(record, { force: true })
    const resPlain = await handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-neon",
        messages: [{ role: "user", content: "Hello without PDF" }],
      }),
    })
    expect(resPlain.status).toBe(200)
    const recPlain = JSON.parse(fs.readFileSync(record, "utf8"))
    const settingsPlain = JSON.parse(recPlain.args[recPlain.args.indexOf("--settings") + 1])
    expect(settingsPlain.permissions).toEqual({ deny: AGY_DENIED })
    expect(recPlain.hooks).not.toContain("--pdf-dir=")
  }, 30_000)

  test("with AGY_TUI_CARRY=1 and AGY_TUI_SPARES=1, turn 2 after a PDF turn revokes read_file permission completely", async () => {
    const prevCarry = process.env.AGY_TUI_CARRY
    const prevSpares = process.env.AGY_TUI_SPARES
    process.env.AGY_TUI_CARRY = "1"
    process.env.AGY_TUI_SPARES = "1"
    try {
      const m1 = [{ role: "user", content: [{ type: "text", text: "Read report." }, { type: "file", file: { filename: "r.pdf", file_data: `data:application/pdf;base64,${SAMPLE_B64}` } }] }]
      fs.rmSync(record, { force: true })
      const r1 = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon", messages: m1 }),
      })
      expect(r1.status).toBe(200)
      const a1 = (await r1.json()).choices[0].message

      // Turn 2: ordinary follow-up on the same conversation must re-lock read_file(*)
      fs.rmSync(record, { force: true })
      const r2 = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon", messages: [...m1, a1, { role: "user", content: "Now summarize in 1 sentence." }] }),
      })
      expect(r2.status).toBe(200)
      const rec2 = JSON.parse(fs.readFileSync(record, "utf8"))
      expect(rec2.args).toContain("--conversation")
      const settings2 = JSON.parse(rec2.args[rec2.args.indexOf("--settings") + 1])
      expect(settings2.permissions).toEqual({ deny: AGY_DENIED })
      expect(rec2.hooks).not.toContain("--pdf-dir=")
    } finally {
      await settled()
      process.env.AGY_TUI_CARRY = prevCarry
      process.env.AGY_TUI_SPARES = prevSpares
    }
  }, 30_000)

  test("inline PDF turn without function tools fails with 503 when experiments do not refresh", async () => {
    const prevNoExp = process.env.FAKE_TUI_NO_EXPERIMENTS
    const prevExpMs = process.env.AGY_TUI_EXPERIMENTS_MS
    process.env.FAKE_TUI_NO_EXPERIMENTS = "1"
    process.env.AGY_TUI_EXPERIMENTS_MS = "300"
    try {
      const m1 = [{ role: "user", content: [{ type: "text", text: "Read report." }, { type: "file", file: { filename: "r.pdf", file_data: `data:application/pdf;base64,${SAMPLE_B64}` } }] }]
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon", messages: m1 }),
      })
      expect(res.status).toBe(503)
      expect((await res.json()).error?.message).toContain("before reading PDF attachments")
    } finally {
      await settled()
      if (prevNoExp === undefined) delete process.env.FAKE_TUI_NO_EXPERIMENTS
      else process.env.FAKE_TUI_NO_EXPERIMENTS = prevNoExp
      if (prevExpMs === undefined) delete process.env.AGY_TUI_EXPERIMENTS_MS
      else process.env.AGY_TUI_EXPERIMENTS_MS = prevExpMs
    }
  }, 30_000)
})
