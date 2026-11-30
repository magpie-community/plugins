// A stand-in for `magpie tui-helper` (internal/tuihelper) in front of a fake
// agy: it speaks the helper's JSON lines, records what it was asked to start
// and the turn's folder as agy would find it (FAKE_TUI_RECORD), runs the
// folder's PreToolUse hook on a run_command call as agy would, attaches a
// paste of image and video paths as agy 1.5.19 does (FAKE_TUI_NO_MEDIA: takes it for
// text), and answers a typed message in agy's transcript the way agy 1.5
// writes it, recording the message and what was attached
// (FAKE_TUI_RECORD.turn).
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"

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
    const logs = path.join(process.env.HOME, ".gemini", "antigravity-cli", "brain", "fake-conversation", ".system_generated", "logs")
    fs.mkdirSync(logs, { recursive: true })
    fs.writeFileSync(path.join(logs, "transcript_full.jsonl"), [
      { type: "USER_INPUT", content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>${media.length ? `\n<ADDITIONAL_METADATA>\nThe user has uploaded ${media.length} image(s)\n</ADDITIONAL_METADATA>` : ""}` },
      { type: "PLANNER_RESPONSE", content: "the fake's answer" },
    ].map((r) => JSON.stringify(r)).join("\n") + "\n")
    setTimeout(() => out({ screen: `> ${prompt}\nthe fake's answer\n  ${READY}` }), 300)
  } else if (m.stop) {
    out({ exit: { code: 0 } })
    process.exit(0)
  }
})
rl.on("close", () => process.exit(0))
