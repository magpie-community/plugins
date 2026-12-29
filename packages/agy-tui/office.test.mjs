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
  handle,
  modelEntry,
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
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
const DOC_MIME = "application/msword"
const XLS_MIME = "application/vnd.ms-excel"
const PPT_MIME = "application/vnd.ms-powerpoint"
const ODT_MIME = "application/vnd.oasis.opendocument.text"
const ODS_MIME = "application/vnd.oasis.opendocument.spreadsheet"
const ODP_MIME = "application/vnd.oasis.opendocument.presentation"

const SAMPLE_PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n")
const SAMPLE_PDF_B64 = SAMPLE_PDF.toString("base64")
const SAMPLE_ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00])
const SAMPLE_ZIP_B64 = SAMPLE_ZIP.toString("base64")
const SAMPLE_ZIP_SHA = createHash("sha256").update(SAMPLE_ZIP).digest("hex")
const SAMPLE_OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00])
const SAMPLE_OLE_B64 = SAMPLE_OLE.toString("base64")
const SAMPLE_OLE_SHA = createHash("sha256").update(SAMPLE_OLE).digest("hex")

function runGate(args, payload) {
  const res = spawnSync(process.execPath, [TOOL_GATE_PATH, ...args], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  })
  expect(res.status).toBe(0)
  return JSON.parse(res.stdout)
}

describe("tool-gate.mjs Office path & options sandboxing", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-office-gate-")))
  const ws = path.join(tmp, "ws")
  const att = path.join(ws, "attachments")
  const validXlsx = path.join(att, `${SAMPLE_ZIP_SHA}.xlsx`)
  const validDocx = path.join(att, `${SAMPLE_ZIP_SHA}.docx`)
  const validPptx = path.join(att, `${SAMPLE_ZIP_SHA}.pptx`)
  const validDoc = path.join(att, `${SAMPLE_OLE_SHA}.doc`)
  const validXls = path.join(att, `${SAMPLE_OLE_SHA}.xls`)
  const validPpt = path.join(att, `${SAMPLE_OLE_SHA}.ppt`)
  const validOdt = path.join(att, `${SAMPLE_ZIP_SHA}.odt`)
  const validOds = path.join(att, `${SAMPLE_ZIP_SHA}.ods`)
  const validOdp = path.join(att, `${SAMPLE_ZIP_SHA}.odp`)
  const disallowedZip = path.join(att, `${SAMPLE_ZIP_SHA}.zip`)
  const disallowedTxt = path.join(att, `${SAMPLE_ZIP_SHA}.txt`)
  const secretFile = path.join(ws, "secret.txt")
  const symlinkXlsx = path.join(att, `${"c".repeat(64)}.xlsx`)

  beforeAll(() => {
    fs.mkdirSync(att, { recursive: true, mode: 0o700 })
    for (const f of [validXlsx, validDocx, validPptx, validOdt, validOds, validOdp, disallowedZip, disallowedTxt]) {
      fs.writeFileSync(f, SAMPLE_ZIP, { mode: 0o600 })
    }
    for (const f of [validDoc, validXls, validPpt]) {
      fs.writeFileSync(f, SAMPLE_OLE, { mode: 0o600 })
    }
    fs.writeFileSync(secretFile, "SECRET\n", { mode: 0o600 })
    if (!isWin) fs.symlinkSync(secretFile, symlinkXlsx)
  })

  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  test("allows read_file on staged Office files with valid DocumentOptions and SpreadsheetOptions", () => {
    const allowedCalls = [
      {
        name: "read_file",
        args: {
          Path: validXlsx,
          SpreadsheetOptions: { ContentLayers: ["data", "formulas"], SheetIndex: 2, VisibleCells: "A1:Z76", MediaResolution: "medium" },
        },
      },
      {
        name: "read_file",
        args: {
          Path: validDocx,
          DocumentOptions: { StartPage: 1, EndPage: 10, ContentLayers: ["page_text", "page_image"], MediaResolution: "high" },
        },
      },
      {
        name: "read_file",
        args: {
          Path: validPptx,
          DocumentOptions: { StartPage: 2, EndPage: 2, ContentLayers: ["page_text"] },
        },
      },
      { name: "read_file", args: { Path: validDoc, DocumentOptions: { StartPage: 1, EndPage: 5 } } },
      { name: "read_file", args: { Path: validXls, SpreadsheetOptions: { SheetIndex: 1 } } },
      { name: "read_file", args: { Path: validPpt, DocumentOptions: { ContentLayers: ["page_text"] } } },
      { name: "read_file", args: { Path: validOdt, DocumentOptions: { ContentLayers: ["page_text"] } } },
      { name: "read_file", args: { Path: validOds, SpreadsheetOptions: { ContentLayers: ["data"] } } },
      { name: "read_file", args: { Path: validOdp, DocumentOptions: { ContentLayers: ["page_image"] } } },
    ]
    for (const toolCall of allowedCalls) {
      const res = runGate([`--pdf-dir=${att}`], { hookEventName: "PreToolUse", toolCall })
      expect(res).toEqual({ decision: "allow" })
    }
  })

  test("blocks disallowed extensions, symlinks, option-type mismatches, bounds, and malformed options", () => {
    const deniedCalls = [
      // Unlisted extensions even with valid sha256 names
      { name: "read_file", args: { Path: disallowedZip } },
      { name: "read_file", args: { Path: disallowedTxt } },
      // UNC path rejection
      { name: "read_file", args: { Path: `\\\\evil.example\\share\\${SAMPLE_ZIP_SHA}.xlsx` } },
      // Mutual exclusion and extension-vs-option mismatch
      { name: "read_file", args: { Path: validXlsx, DocumentOptions: { StartPage: 1 }, SpreadsheetOptions: { SheetIndex: 1 } } },
      { name: "read_file", args: { Path: validXlsx, DocumentOptions: { StartPage: 1 } } },
      { name: "read_file", args: { Path: validOds, DocumentOptions: { StartPage: 1 } } },
      { name: "read_file", args: { Path: validDocx, SpreadsheetOptions: { SheetIndex: 1 } } },
      { name: "read_file", args: { Path: validPptx, SpreadsheetOptions: { SheetIndex: 1 } } },
      // Unknown keys / smuggled paths / invalid bounds inside DocumentOptions or SpreadsheetOptions
      { name: "read_file", args: { Path: validDocx, DocumentOptions: { Path: secretFile } } },
      { name: "read_file", args: { Path: validXlsx, SpreadsheetOptions: { FilePath: secretFile } } },
      { name: "read_file", args: { Path: validDocx, DocumentOptions: { StartPage: 0 } } },
      { name: "read_file", args: { Path: validDocx, DocumentOptions: { StartPage: 10001 } } },
      { name: "read_file", args: { Path: validDocx, DocumentOptions: { StartPage: 5, EndPage: 3 } } },
      { name: "read_file", args: { Path: validDocx, DocumentOptions: { StartPage: "1" } } },
      { name: "read_file", args: { Path: validDocx, DocumentOptions: { ContentLayers: [] } } },
      { name: "read_file", args: { Path: validDocx, DocumentOptions: { ContentLayers: ["data"] } } },
      { name: "read_file", args: { Path: validDocx, DocumentOptions: { MediaResolution: "ultra" } } },
      { name: "read_file", args: { Path: validDocx, DocumentOptions: { StartPage: 1, startpage: 2 } } },
      { name: "read_file", args: { Path: validDocx, DocumentOptions: ["not", "an", "object"] } },
      { name: "read_file", args: { Path: validXlsx, SpreadsheetOptions: { SheetIndex: 0 } } },
      { name: "read_file", args: { Path: validXlsx, SpreadsheetOptions: { SheetIndex: 1001 } } },
      { name: "read_file", args: { Path: validXlsx, SpreadsheetOptions: { VisibleCells: "../secret" } } },
      { name: "read_file", args: { Path: validXlsx, SpreadsheetOptions: { VisibleCells: "A1\nB2" } } },
      { name: "read_file", args: { Path: validXlsx, SpreadsheetOptions: { VisibleCells: "A".repeat(129) } } },
      { name: "read_file", args: { Path: validXlsx, SpreadsheetOptions: { ContentLayers: ["page_text"] } } },
      { name: "read_file", args: { Path: validXlsx, SpreadsheetOptions: { ContentLayers: ["data", "formulas", "visual", "extra"] } } },
      { name: "read_file", args: { Path: validXlsx, SpreadsheetOptions: { SheetIndex: 1, sheetindex: 2 } } },
      // Top-level case smuggling
      { name: "read_file", args: { Path: validXlsx, spreadsheetoptions: {} } },
    ]
    if (!isWin) deniedCalls.push({ name: "read_file", args: { Path: symlinkXlsx } })
    for (const toolCall of deniedCalls) {
      const res = runGate([`--pdf-dir=${att}`], { hookEventName: "PreToolUse", toolCall })
      expect(res.decision).toBe("deny")
    }
  })
})

describe("turnOf, stagePdfs, and earlierMedia for Office documents", () => {
  test("extracts inline Office docs across Chat file, Responses input_file, and AI SDK file shapes", () => {
    const shapes = [
      {
        part: { type: "file", file: { filename: "sales [Q4]\n.xlsx", file_data: `data:${XLSX_MIME};base64,${SAMPLE_ZIP_B64}` } },
        wantMime: XLSX_MIME,
        wantExt: "xlsx",
        wantSha: SAMPLE_ZIP_SHA,
      },
      {
        part: { type: "input_file", filename: "memo.docx", file_data: `data:${DOCX_MIME};base64,${SAMPLE_ZIP_B64}` },
        wantMime: DOCX_MIME,
        wantExt: "docx",
        wantSha: SAMPLE_ZIP_SHA,
      },
      {
        part: { type: "file", data: SAMPLE_ZIP_B64, mediaType: PPTX_MIME, filename: "deck.pptx" },
        wantMime: PPTX_MIME,
        wantExt: "pptx",
        wantSha: SAMPLE_ZIP_SHA,
      },
      {
        part: { type: "file", file: { filename: "legacy.doc", file_data: SAMPLE_OLE_B64 } },
        wantMime: DOC_MIME,
        wantExt: "doc",
        wantSha: SAMPLE_OLE_SHA,
      },
      {
        part: { type: "file", file: { filename: "legacy.xls", file_data: SAMPLE_OLE_B64 } },
        wantMime: XLS_MIME,
        wantExt: "xls",
        wantSha: SAMPLE_OLE_SHA,
      },
      {
        part: { type: "file", file: { filename: "legacy.ppt", file_data: SAMPLE_OLE_B64 } },
        wantMime: PPT_MIME,
        wantExt: "ppt",
        wantSha: SAMPLE_OLE_SHA,
      },
      {
        part: { type: "file", file: { filename: "notes.odt", file_data: `data:${ODT_MIME};base64,${SAMPLE_ZIP_B64}` } },
        wantMime: ODT_MIME,
        wantExt: "odt",
        wantSha: SAMPLE_ZIP_SHA,
      },
      {
        part: { type: "file", file: { filename: "calc.ods", file_data: `data:${ODS_MIME};base64,${SAMPLE_ZIP_B64}` } },
        wantMime: ODS_MIME,
        wantExt: "ods",
        wantSha: SAMPLE_ZIP_SHA,
      },
      {
        part: { type: "file", file: { filename: "slides.odp", file_data: `data:${ODP_MIME};base64,${SAMPLE_ZIP_B64}` } },
        wantMime: ODP_MIME,
        wantExt: "odp",
        wantSha: SAMPLE_ZIP_SHA,
      },
    ]
    for (const s of shapes) {
      const t = turnOf([{ role: "user", content: [{ type: "text", text: "Analyze." }, s.part] }])
      expect(t.media).toEqual([])
      expect(t.pdfs).toHaveLength(1)
      expect(t.pdfs[0].type).toBe(s.wantMime)
      expect(t.pdfs[0].ext).toBe(s.wantExt)
      expect(t.pdfs[0].hash).toBe(s.wantSha)
      expect(t.prompt).toContain(t.pdfs[0].placeholder)
    }

    const sanitized = turnOf([{ role: "user", content: [shapes[0].part] }])
    expect(sanitized.pdfs[0].filename).toBe("sales Q4.xlsx")
  })

  test("rejects malformed Office bytes, URL-only Office files, oversized files, and >10 mixed docs", () => {
    const fakeZipB64 = Buffer.from("not a zip file").toString("base64")
    const fakeOleB64 = Buffer.from("not an ole file").toString("base64")
    expect(() => turnOf([{ role: "user", content: [{ type: "file", file: { filename: "bad.xlsx", file_data: `data:${XLSX_MIME};base64,${fakeZipB64}` } }] }])).toThrow(/Office document that can't be read/)
    expect(() => turnOf([{ role: "user", content: [{ type: "file", file: { filename: "bad.xls", file_data: `data:${XLS_MIME};base64,${fakeOleB64}` } }] }])).toThrow(/Office document that can't be read/)
    // ZIP bytes pretending to be legacy OLE .xls must be rejected
    expect(() => turnOf([{ role: "user", content: [{ type: "file", file: { filename: "wrong.xls", file_data: `data:${XLS_MIME};base64,${SAMPLE_ZIP_B64}` } }] }])).toThrow(/Office document that can't be read/)
    // URL-only Office file is refused with shape-refused
    try {
      turnOf([{ role: "user", content: [{ type: "file", file: { filename: "sheet.xlsx", file_data: "https://example.com/sheet.xlsx" } }] }])
      expect.unreachable("should refuse URL-only Office file")
    } catch (err) {
      expect(err.status).toBe(400)
      expect(err.headers?.["X-Magpie-Shape-Refused"]).toBe("1")
    }
    // Plain application/zip is still refused
    try {
      turnOf([{ role: "user", content: [{ type: "file", file: { filename: "archive.zip", file_data: `data:application/zip;base64,${SAMPLE_ZIP_B64}` } }] }])
      expect.unreachable("should refuse plain application/zip")
    } catch (err) {
      expect(err.status).toBe(400)
      expect(err.headers?.["X-Magpie-Shape-Refused"]).toBe("1")
    }
    // Shared cap across PDF + Office documents (max 10 total)
    const mixed = [
      ...Array.from({ length: 5 }, (_, i) => ({ type: "file", file: { filename: `p${i}.pdf`, file_data: `data:application/pdf;base64,${SAMPLE_PDF_B64}` } })),
      ...Array.from({ length: PDF_MAX_COUNT - 5 + 1 }, (_, i) => ({ type: "file", file: { filename: `s${i}.xlsx`, file_data: `data:${XLSX_MIME};base64,${SAMPLE_ZIP_B64}` } })),
    ]
    expect(() => turnOf([{ role: "user", content: mixed }])).toThrow(/too many documents/)
    // System message Office doc is refused
    expect(() => turnOf([
      { role: "system", content: [{ type: "file", file: { filename: "s.xlsx", file_data: `data:${XLSX_MIME};base64,${SAMPLE_ZIP_B64}` } }] },
      { role: "user", content: "hi" },
    ])).toThrow()
    // Oversized Office file (>20 MB) is refused
    const oversized = Buffer.alloc(PDF_MAX_BYTES + 1)
    SAMPLE_ZIP.copy(oversized, 0)
    expect(() => turnOf([{ role: "user", content: [{ type: "file", file: { filename: "big.xlsx", file_data: `data:${XLSX_MIME};base64,${oversized.toString("base64")}` } }] }])).toThrow(/20 MB/)
  })

  test("skips earlier-turn Office files (even malformed/URL-only) without decoding or re-staging", () => {
    const t = turnOf([
      {
        role: "user",
        content: [
          { type: "text", text: "Old spreadsheet." },
          { type: "file", file: { filename: "old.xlsx", file_data: `data:${XLSX_MIME};base64,${Buffer.from("corrupt").toString("base64")}` } },
          { type: "file", file: { filename: "link.docx", file_data: "https://example.com/link.docx" } },
        ],
      },
      { role: "assistant", content: "Noted." },
      { role: "user", content: "Follow-up question." },
    ])
    expect(t.pdfs).toBeUndefined()
    expect(t.prompt).toContain("[an earlier Office document, not attached again]")
    expect(t.prompt).not.toContain("__MAGPIE_PDF_")
  })

  test("stagePdfs writes <sha256>.<ext> atomically with descriptive prompt instructions", () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-stage-office-")))
    const att = path.join(tmp, "attachments")
    try {
      const t = turnOf([{
        role: "user",
        content: [
          { type: "text", text: "Compare." },
          { type: "file", file: { filename: "budget.xlsx", file_data: `data:${XLSX_MIME};base64,${SAMPLE_ZIP_B64}` } },
          { type: "file", file: { filename: "brief.docx", file_data: `data:${DOCX_MIME};base64,${SAMPLE_ZIP_B64}` } },
        ],
      }])
      const out = stagePdfs(att, t.pdfs, t.prompt)
      const xlsxFile = path.join(att, `${SAMPLE_ZIP_SHA}.xlsx`)
      const docxFile = path.join(att, `${SAMPLE_ZIP_SHA}.docx`)
      expect(fs.existsSync(xlsxFile)).toBe(true)
      expect(fs.existsSync(docxFile)).toBe(true)
      expect(fs.readFileSync(xlsxFile).equals(SAMPLE_ZIP)).toBe(true)
      expect(out).toContain(`[The user attached an Excel spreadsheet (budget.xlsx): ${xlsxFile}. Read it with read_file before answering.]`)
      expect(out).toContain(`[The user attached a Word document (brief.docx): ${docxFile}. Read it with read_file before answering.]`)
      expect(out).not.toContain("__MAGPIE_PDF_")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("seedSteps strips Office placeholders from persisted DB steps", () => {
    const huge = "x".repeat(2000)
    const seeded = seedSteps([{
      role: "user",
      content: [
        { type: "file", file: { filename: "sheet.xlsx", file_data: `data:${XLSX_MIME};base64,${SAMPLE_ZIP_B64}` } },
        { type: "text", text: huge },
      ],
    }], 500)
    expect(seeded.pdfs).toHaveLength(1)
    expect(seeded.steps.length).toBeGreaterThan(0)
    for (const step of seeded.steps) {
      expect(step.text).not.toContain("__MAGPIE_PDF_")
    }
    expect(seeded.steps[0].text).toContain("[an attached document, provided in the current message]")
  })

  test("keeps image media separate from staged Office docs and enforces shared doc cap across tool results", () => {
    const pngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64")
    const t = turnOf([{
      role: "user",
      content: [
        { type: "text", text: "Compare image and sheet." },
        { type: "image_url", image_url: { url: `data:image/png;base64,${pngB64}` } },
        { type: "file", file: { filename: "sheet.xlsx", file_data: `data:${XLSX_MIME};base64,${SAMPLE_ZIP_B64}` } },
      ],
    }])
    expect(t.media).toHaveLength(1)
    expect(t.media[0].type).toBe("image/png")
    expect(t.pdfs).toHaveLength(1)
    expect(t.pdfs[0].ext).toBe("xlsx")
    expect(t.prompt).toContain("[Image 1]")
    expect(t.prompt).toContain(t.pdfs[0].placeholder)

    // Shared 10-doc limit spans multiple tool results in the newest turn
    const toolMsgs = Array.from({ length: PDF_MAX_COUNT + 1 }, (_, i) => ({
      role: "tool",
      tool_call_id: `call_${i}`,
      content: [{ type: "file", file: { filename: `t${i}.xlsx`, file_data: `data:${XLSX_MIME};base64,${SAMPLE_ZIP_B64}` } }],
    }))
    expect(() => turnOf([
      { role: "user", content: "fetch" },
      { role: "assistant", tool_calls: toolMsgs.map((m) => ({ id: m.tool_call_id, type: "function", function: { name: "get", arguments: "{}" } })) },
      ...toolMsgs,
    ])).toThrow(/too many documents/)
  })

  test("modelEntry advertises capabilities.input.office only for Gemini models", () => {
    expect(Object.keys(OFFICE_TYPES).length).toBe(9)
    expect(modelEntry({ id: "gemini-4-neon", name: "Gemini 4 Neon" }).capabilities.input.office).toBe(true)
    expect(modelEntry({ id: "claude-opus-5-5", name: "Claude Opus 5.5" }).capabilities.input.office).toBe(false)
  })
})

describe.skipIf(isWin)("Office staging & least-privilege isolation with fake-agy", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-office-e2e-")))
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
    fs.writeFileSync(agy, `#!/bin/sh\n[ "$1" = "--version" ] && echo 1.6.4 && exit 0\n[ "$1" = "--help" ] && echo "--conversation --settings" && exit 0\nexit 0\n`, { mode: 0o755 })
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

  test("rejects Claude Office requests with 400 X-Magpie-Shape-Refused without launching agy", async () => {
    fs.rmSync(record, { force: true })
    const res = await handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "claude-opus-5-5",
        messages: [{ role: "user", content: [{ type: "text", text: "Read." }, { type: "file", file: { filename: "a.xlsx", file_data: `data:${XLSX_MIME};base64,${SAMPLE_ZIP_B64}` } }] }],
      }),
    })
    expect(res.status).toBe(400)
    expect(res.headers.get("X-Magpie-Shape-Refused")).toBe("1")
    expect(await res.text()).toMatch(/takes no Office documents; a Gemini model does/)
    expect(fs.existsSync(record)).toBe(false)
  })

  test("stages Office docs on Gemini with read_file scoped to attachments and revokes on turn 2", async () => {
    const prevCarry = process.env.AGY_TUI_CARRY
    const prevSpares = process.env.AGY_TUI_SPARES
    process.env.AGY_TUI_CARRY = "1"
    process.env.AGY_TUI_SPARES = "1"
    try {
      const m1 = [{ role: "user", content: [{ type: "text", text: "Check sheet." }, { type: "file", file: { filename: "data.xlsx", file_data: `data:${XLSX_MIME};base64,${SAMPLE_ZIP_B64}` } }] }]
      fs.rmSync(record, { force: true })
      const r1 = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon", messages: m1 }),
      })
      expect(r1.status).toBe(200)
      const rec1 = JSON.parse(fs.readFileSync(record, "utf8"))
      const settings1 = JSON.parse(rec1.args[rec1.args.indexOf("--settings") + 1])
      const expectedAtt = path.join(rec1.dir, "attachments")
      expect(settings1.permissions.allow).toEqual([`read_file(${expectedAtt})`])
      expect(settings1.permissions.deny).toEqual(expect.arrayContaining([
        ...AGY_DENIED_WITH_PDF,
        `read_file(${path.join(rec1.dir, ".agents")})`,
        `read_file(${path.join(rec1.dir, "AGENTS.md")})`,
      ]))
      expect(settings1.permissions.deny).not.toContain("read_file(*)")
      expect(rec1.hooks).toContain(`--pdf-dir=${expectedAtt}`)
      const a1 = (await r1.json()).choices[0].message

      // Turn 2: plain follow-up re-locks read_file(*)
      fs.rmSync(record, { force: true })
      const r2 = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon", messages: [...m1, a1, { role: "user", content: "Summarize." }] }),
      })
      expect(r2.status).toBe(200)
      const rec2 = JSON.parse(fs.readFileSync(record, "utf8"))
      const settings2 = JSON.parse(rec2.args[rec2.args.indexOf("--settings") + 1])
      expect(settings2.permissions).toEqual({ deny: AGY_DENIED })
      expect(rec2.hooks).not.toContain("--pdf-dir=")
    } finally {
      await settled()
      process.env.AGY_TUI_CARRY = prevCarry
      process.env.AGY_TUI_SPARES = prevSpares
    }
  }, 30_000)
})
