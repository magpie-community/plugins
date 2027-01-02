import { afterAll, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { AGY_DENIED, PDF_MAX_BYTES, handle, modelEntry, settled, stagePdfs, tokenFile, turnOf } from "./index.mjs"
import { TOOL_GATE_PATH } from "./default-agent.mjs"

setDefaultTimeout(30_000)
const isWin = process.platform === "win32"

// a real WAV: 0.1 s of 8 kHz 16-bit mono
function wavOf(samples = 800) {
  const b = Buffer.alloc(44 + samples * 2)
  b.write("RIFF", 0); b.writeUInt32LE(36 + samples * 2, 4); b.write("WAVEfmt ", 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24)
  b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write("data", 36); b.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) b.writeInt16LE(Math.round(8000 * Math.sin(i / 3)), 44 + i * 2)
  return b
}
const WAV = wavOf()
const B64 = WAV.toString("base64")
const SHA = createHash("sha256").update(WAV).digest("hex")
const PDF = Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64")
const chat = (part) => ({ type: "input_audio", input_audio: part })
const user = (...content) => [{ role: "user", content }]
const text = (t) => ({ type: "text", text: t })

describe("audio in a chat", () => {
  test("each shape of inline audio is staged whole and never typed in", () => {
    for (const part of [
      chat({ data: B64, format: "wav" }),
      chat({ data: `data:;base64,${B64}`, format: "wav" }),
      chat({ data: `data:audio/x-wav;base64,${B64}` }),
      { type: "input_audio", audio_url: `data:audio/wav;base64,${B64}` },
      { type: "file", file: { filename: "a.wav", file_data: `data:audio/wav;base64,${B64}` } },
      { type: "file", file: { filename: "a.wav", file_data: B64 } },
    ]) {
      const t = turnOf(user(text("What is said?"), part))
      expect(t.media).toHaveLength(0)
      expect(t.pdfs).toHaveLength(1)
      expect(t.pdfs[0]).toMatchObject({ type: "audio/wav", ext: "wav", hash: SHA })
      expect(t.pdfs[0].data.equals(WAV)).toBe(true)
      expect(t.prompt).not.toContain(B64.slice(0, 40))
    }
  })

  test("each type goes by its own extension, its bytes checked", () => {
    const pad = Buffer.alloc(32)
    const heads = {
      mp3: ["mp3", Buffer.from("ID3\x04")], mpeg: ["mp3", Buffer.from([0xff, 0xfb, 0x90, 0])], aac: ["aac", Buffer.from([0xff, 0xf1, 0x50, 0x80])],
      ogg: ["ogg", Buffer.from("OggS")], opus: ["opus", Buffer.from("OggS")], flac: ["flac", Buffer.from("fLaC")], m4a: ["m4a", Buffer.from("\0\0\0\x20ftypM4A ")],
    }
    for (const [format, [ext, head]] of Object.entries(heads)) {
      const data = Buffer.concat([head, pad]).toString("base64")
      expect(turnOf(user(chat({ data, format }))).pdfs[0].ext).toBe(ext)
      expect(() => turnOf(user(chat({ data: Buffer.from("this is no sound").toString("base64"), format })))).toThrow(/an audio file that can't be read$/)
    }
  })

  test("a link, an unknown type, nothing, too much and too many are refused with 400", () => {
    const status = (part) => { try { turnOf(user(...[part].flat())) } catch (e) { return [e.status, e.message, e.headers?.["X-Magpie-Shape-Refused"]] } }
    expect(status(chat({ data: "https://example.invalid/a.wav", format: "wav" }))).toEqual([400, expect.stringMatching(/not a link to it$/), "1"])
    expect(status(chat({ data: B64, format: "midi" }))).toEqual([400, expect.stringMatching(/audio \(midi\)$/), "1"])
    expect(status(chat({ data: "", format: "wav" }))[0]).toBe(400)
    expect(status(chat({ data: Buffer.concat([WAV, Buffer.alloc(PDF_MAX_BYTES)]).toString("base64"), format: "wav" }))).toEqual([400, expect.stringMatching(/up to 20 MB of one$/), "1"])
    expect(status(Array.from({ length: 11 }, () => chat({ data: B64, format: "wav" })))).toEqual([400, expect.stringMatching(/too many audio files in one message/), "1"])
  })

  test("an earlier turn's audio is a line, even one that can't be read", () => {
    const t = turnOf([
      ...user(chat({ data: "AAAA", format: "wav" }), text("one")),
      { role: "assistant", content: "ok" },
      ...user(text("two"), chat({ data: B64, format: "wav" })),
    ])
    expect(t.prompt).toContain("[an earlier audio file, not attached again]")
    expect(t.pdfs).toHaveLength(1)
  })

  test("stagePdfs writes audio and a PDF beside each other and names each", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-audio-")))
    try {
      const t = turnOf(user(chat({ data: B64, format: "wav" }), { type: "file", file: { filename: "b.pdf", file_data: `data:application/pdf;base64,${PDF}` } }))
      const prompt = stagePdfs(path.join(dir, "attachments"), t.pdfs, t.prompt)
      const file = path.join(dir, "attachments", `${SHA}.wav`)
      expect(fs.readFileSync(file).equals(WAV)).toBe(true)
      expect(prompt).toContain(`[The user attached an audio file: ${file}. Read it with read_file before answering.]`)
      expect(prompt).toContain("[The user attached a PDF (b.pdf): ")
      expect(prompt).not.toContain("__MAGPIE_PDF_")
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test("only Gemini models say they take audio", () => {
    expect(modelEntry({ id: "gemini-4-hydrogen", name: "G" }).capabilities.input.audio).toBe(true)
    expect(modelEntry({ id: "claude-opus-5-5", name: "C" }).capabilities.input.audio).toBe(false)
  })
})

describe("tool-gate.mjs with staged audio", () => {
  let tmp, dir, good
  beforeAll(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-audio-gate-")))
    dir = path.join(tmp, "attachments")
    good = path.join(dir, `${SHA}.wav`)
    fs.mkdirSync(dir)
    fs.writeFileSync(good, WAV)
    fs.writeFileSync(path.join(dir, "plain.wav"), WAV)
    fs.writeFileSync(path.join(dir, `${SHA}.pdf`), "%PDF-")
    fs.writeFileSync(path.join(tmp, `${SHA}.wav`), WAV)
    if (!isWin) fs.symlinkSync(path.join(tmp, `${SHA}.wav`), path.join(dir, `${"c".repeat(64)}.wav`))
  })
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const ask = (args, name = "read_file") => {
    const r = spawnSync(process.execPath, [TOOL_GATE_PATH, `--pdf-dir=${dir}`], { input: JSON.stringify({ toolCall: { name, args } }), encoding: "utf8" })
    expect(r.status).toBe(0)
    return JSON.parse(r.stdout).decision
  }
  test("the staged file is read, with a span of it or without", () => {
    expect(ask({ Path: good })).toBe("allow")
    for (const AudioOptions of [{}, { StartTime: "00:05", EndTime: "1:02:03.5" }, { StartTime: 0, EndTime: 12.5 }, { StartTime: "12.5s" }]) expect(ask({ Path: good, AudioOptions })).toBe("allow")
  })
  test("anything else is not", () => {
    for (const args of [
      { Path: path.join(dir, "plain.wav") }, { Path: path.join(tmp, `${SHA}.wav`) }, { Path: path.join(dir, `${"c".repeat(64)}.wav`) }, { Path: "/etc/passwd" },
      { Path: `${dir}/../${SHA}.wav` }, { Path: good, AudioOptions: { StartTime: "$(id)" } }, { Path: good, AudioOptions: { StartTime: -1 } },
      { Path: good, AudioOptions: { Path: "/etc/passwd" } }, { Path: good, AudioOptions: "x" }, { Path: good, DocumentOptions: { StartPage: 1 } },
      { Path: good, AudioOptions: {}, DocumentOptions: {} }, { Path: path.join(dir, `${SHA}.pdf`), AudioOptions: {} },
    ]) expect(ask(args)).toBe("deny")
    expect(ask({ Path: good }, "write_file")).toBe("deny")
  })
})

describe.skipIf(isWin)("handle() end to end with audio", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-audio-e2e-"))
  const home = path.join(tmp, "home")
  const record = path.join(tmp, "record.json")
  const saved = {}
  const set = (k, v) => { if (!(k in saved)) saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v }
  beforeAll(() => {
    const helper = path.join(tmp, "magpie")
    const agy = path.join(tmp, "agy")
    fs.writeFileSync(helper, `#!/bin/sh\nexec '${process.execPath}' '${fileURLToPath(new URL("./test/fake-tui-helper.mjs", import.meta.url))}' "$@"\n`, { mode: 0o755 })
    fs.writeFileSync(agy, `#!/bin/sh\n[ "$1" = "--version" ] && echo 1.6.6 && exit 0\n[ "$1" = "--help" ] && echo "--conversation --settings" && exit 0\nexit 0\n`, { mode: 0o755 })
    fs.mkdirSync(path.dirname(tokenFile(home)), { recursive: true })
    fs.writeFileSync(tokenFile(home), "")
    for (const k of Object.keys(process.env)) if (k.startsWith("FAKE_TUI_")) set(k, undefined)
    for (const [k, v] of Object.entries({ XDG_STATE_HOME: path.join(tmp, "state"), MAGPIE_EXE: helper, AGY_PATH: agy, FAKE_TUI_RECORD: record, AGY_TUI_CARRY: "0", AGY_TUI_SPARES: "0" })) set(k, v)
  })
  afterAll(async () => {
    await settled()
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  const post = (model, messages) => { fs.rmSync(record, { force: true }); return handle(home, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model, messages }) }) }

  test("a Gemini turn answers, with read_file let through for its folder alone; the next turn is locked again", async () => {
    const res = await post("gemini-4-hydrogen", user(text("What is said?"), chat({ data: B64, format: "wav" })))
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("the fake's answer")
    const rec = JSON.parse(fs.readFileSync(record, "utf8"))
    const att = path.join(rec.dir, "attachments")
    const { permissions } = JSON.parse(rec.args[rec.args.indexOf("--settings") + 1])
    expect(permissions.allow).toEqual([`read_file(${att})`])
    expect(permissions.deny).not.toContain("read_file(*)")
    expect(rec.hooks).toContain(`--pdf-dir=${att}`)
    expect(rec.hook[0].decision).toBe("deny")
    const typed = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
    expect(typed.prompt).toContain(`[The user attached an audio file: ${path.join(att, `${SHA}.wav`)}. Read it with read_file before answering.]`)
    expect(typed.media).toEqual([])
    const next = await post("gemini-4-hydrogen", user(text("hello")))
    expect(next.status).toBe(200)
    const plain = JSON.parse(fs.readFileSync(record, "utf8"))
    expect(JSON.parse(plain.args[plain.args.indexOf("--settings") + 1]).permissions).toEqual({ deny: AGY_DENIED })
  })
  test("a Claude model is refused before agy starts", async () => {
    const res = await post("claude-opus-5-5", user(chat({ data: B64, format: "wav" })))
    expect(res.status).toBe(400)
    expect(res.headers.get("X-Magpie-Shape-Refused")).toBe("1")
    expect((await res.json()).error.message).toMatch(/takes no audio; a Gemini model does$/)
    expect(fs.existsSync(record)).toBe(false)
  })
})
