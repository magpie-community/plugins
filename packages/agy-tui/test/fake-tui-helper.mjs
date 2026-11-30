// A stand-in for `magpie tui-helper` (internal/tuihelper) in front of a fake
// agy: it speaks the helper's JSON lines, records what it was asked to start
// and the turn's folder as agy would find it (FAKE_TUI_RECORD), runs the
// folder's PreToolUse hook on a run_command call as agy would, attaches a
// paste of image and video paths as agy 1.5.19 does (FAKE_TUI_NO_MEDIA: takes it for
// text), and answers a typed message in agy's transcript the way agy 1.5
// writes it, recording the message and what was attached
// (FAKE_TUI_RECORD.turn). With FAKE_TUI_STREAM (the answer's pieces, a JSON
// array), it commits the reply to the conversation's store piece by piece
// as agy 1.5.20 does, status 8 while it comes and 3 once whole, before the
// transcript has it.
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

function hookDecision(dir) {
  let hooks
  try { hooks = JSON.parse(fs.readFileSync(path.join(dir, ".agents", "hooks.json"), "utf8")) } catch { return null }
  const decisions = []
  for (const set of Object.values(hooks)) {
    for (const entry of set.PreToolUse ?? []) {
      for (const h of entry.hooks ?? []) {
        const r = spawnSync("sh", ["-c", h.command], { cwd: dir, input: JSON.stringify({ hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "ls" } } }), encoding: "utf8" })
        try { decisions.push(JSON.parse(r.stdout)) } catch { decisions.push({ unreadable: r.stdout + r.stderr }) }
      }
    }
  }
  return decisions
}

// a PLANNER_RESPONSE step's payload as agy writes it: 1 step type, 4
// status, 20.1 the reply's text
function varint(n) {
  const out = []
  while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128) }
  out.push(n)
  return out
}
const field = (f, bytes) => [...varint(f * 8 + 2), ...varint(bytes.length), ...bytes]
const payload = (status, text) => Uint8Array.from([...varint(8), ...varint(15), ...varint(32), ...varint(status), ...field(20, field(1, [...new TextEncoder().encode(text)]))])

const rl = readline.createInterface({ input: process.stdin })
rl.on("line", (line) => {
  let m
  try { m = JSON.parse(line) } catch { return }
  if (m.start) {
    start = m.start
    const dir = m.start.dir
    const read = (rel) => { try { return fs.readFileSync(path.join(dir, rel), "utf8") } catch { return null } }
    fs.writeFileSync(process.env.FAKE_TUI_RECORD, JSON.stringify({
      path: m.start.path,
      dir,
      args: m.start.args,
      files: listing(dir),
      agentsMd: read("AGENTS.md"),
      skills: read(path.join(".agents", "skills.json")),
      hook: hookDecision(dir),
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
    fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.turn`, JSON.stringify({ prompt, media }))
    out({ screen: `> ${prompt}\n  ${BUSY}` })
    const ac = path.join(process.env.HOME, ".gemini", "antigravity-cli")
    const logs = path.join(ac, "brain", "fake-conversation", ".system_generated", "logs")
    fs.mkdirSync(logs, { recursive: true })
    const asked = { type: "USER_INPUT", content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>${media.length ? `\n<ADDITIONAL_METADATA>\nThe user has uploaded ${media.length} image(s)\n</ADDITIONAL_METADATA>` : ""}` }
    const pieces = process.env.FAKE_TUI_STREAM ? JSON.parse(process.env.FAKE_TUI_STREAM) : null
    const answer = pieces ? pieces.join("") : "the fake's answer"
    const finish = () => {
      fs.writeFileSync(path.join(logs, "transcript_full.jsonl"), [asked, { type: "PLANNER_RESPONSE", content: answer }].map((r) => JSON.stringify(r)).join("\n") + "\n")
      setTimeout(() => out({ screen: `> ${prompt}\n${answer}\n  ${READY}` }), 300)
    }
    if (!pieces) return finish()
    fs.writeFileSync(path.join(logs, "transcript_full.jsonl"), JSON.stringify(asked) + "\n")
    const { Database } = require("bun:sqlite")
    fs.mkdirSync(path.join(ac, "conversations"), { recursive: true })
    const db = new Database(path.join(ac, "conversations", "fake-conversation.db"))
    db.run("PRAGMA journal_mode = WAL")
    db.run("CREATE TABLE IF NOT EXISTS steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob)")
    db.run("INSERT INTO steps VALUES (0, 14, 3, ?)", [Uint8Array.from([8, 14])])
    let i = 0
    const next = () => {
      i++
      const text = pieces.slice(0, i).join("")
      db.run("INSERT OR REPLACE INTO steps VALUES (1, 15, ?, ?)", [i < pieces.length ? 8 : 3, payload(i < pieces.length ? 8 : 3, text)])
      out({ screen: `> ${prompt}\n${text}\n  ${BUSY}` })
      if (i < pieces.length) return setTimeout(next, Number(process.env.FAKE_TUI_STREAM_MS || 300))
      db.close()
      finish()
    }
    setTimeout(next, 100)
  } else if (m.stop) {
    out({ exit: { code: 0 } })
    process.exit(0)
  }
})
rl.on("close", () => process.exit(0))
